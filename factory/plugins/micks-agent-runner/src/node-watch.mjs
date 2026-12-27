import { execFile } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

export const NODE_PIN = ".node-version";
export const NODE_ARC = "arc_e75e343c4afe";
export const NODE_EVERY_MS = 6 * 60 * 60_000;
export const RELEASES_URL = "https://nodejs.org/dist/index.json";
export const SCHEDULE_URL = "https://raw.githubusercontent.com/nodejs/Release/main/schedule.json";
const EOL_NOTICE_DAYS = 180;
const run = promisify(execFile);

export async function pinnedNode({ repo, ref = "origin/main", fetch = true }) {
  if (fetch) await run("git", ["fetch", "--quiet", "origin", "main"], { cwd: repo });
  try {
    return (await run("git", ["show", `${ref}:${NODE_PIN}`], { cwd: repo })).stdout.trim().replace(/^v/, "") || undefined;
  } catch {
    return undefined;
  }
}

export async function readJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

export function nodeLibrary({ storytree, dir }) {
  const flags = (record) => Object.entries(record).flatMap(([field, text]) => [`--${field}`, text]);
  return {
    has: async (kind, field, value) => !/^No \w+ records match/.test(await storytree(["library", "list", kind, "--where", `${field}=${value}`])),
    queue: async ({ arc, body, ...increment }) => {
      const file = join(dir, `node-bump-${Date.now()}.md`);
      await writeFile(file, body);
      try { await storytree(["arc", "increment", "new", "--arc", arc, ...flags(increment), "--body", `@${file}`]); }
      finally { await rm(file); }
    },
    tell: (fyi) => storytree(["fyi", "new", "--project", "storytree", "--by", "watcher", ...flags(fyi)]),
    raise: ({ arc, ...question }) => storytree(["question", "new", "--arc", arc, ...flags(question)]),
  };
}

const parts = (version) => version.replace(/^v/, "").split(".").map(Number);
const newer = (a, b) => { const [x, y] = [parts(a), parts(b)]; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

function bumpBody(pin, target, security) {
  return [
    `The box's watcher found, from ${RELEASES_URL}: ${security.map((r) => `${r.version} is a security release (${r.date})`).join("; ")}, on the line storytree pins (${NODE_PIN} holds ${pin}). ${target.version} is that line's newest release.`,
    "",
    "Contracts to make true:",
    `1. ${NODE_PIN} holds ${target.version.replace(/^v/, "")}, so every CI run takes it (each setup-node step reads the file).`,
    `2. The Node.js runtime the desktop app ships moves with it: packages/app-setup/src/deliver/runtime.ts's NODE_VERSION and its SHA-256 hashes, from https://nodejs.org/dist/${target.version}/SHASUMS256.txt.`,
    "",
    "Land it as a pull request like any other; the watcher queues no second bump while this one is on record.",
  ].join("\n");
}

export async function watchNode({ readPin, readReleases, readSchedule, today = () => new Date().toISOString().slice(0, 10), has, queue, tell, raise, say = () => {} }) {
  const pin = await readPin();
  if (!pin) return;
  const major = parts(pin)[0];
  const later = (await readReleases()).filter((r) => parts(r.version)[0] === major && newer(r.version, pin) > 0).sort((a, b) => newer(b.version, a.version));
  const security = later.filter((r) => r.security);
  if (security.length) {
    const target = later[0];
    const title = `Node.js ${target.version.replace(/^v/, "")} replaces the pinned ${pin}: a security release landed on its line`;
    if (!(await has("increment", "title", title))) {
      await queue({ arc: NODE_ARC, title, objective: `CI, every machine and the shipped app run Node.js ${target.version}, which carries the security fix the pin was missing`, body: bumpBody(pin, target, security) });
      say(`node: ${security.map((r) => r.version).join(", ")} on the pinned line ${security.length === 1 ? "carries" : "carry"} a security fix: queued the bump to ${target.version}`);
    }
  } else if (later.length) {
    const about = `node@${later[0].version}`;
    if (!(await has("fyi", "about", about))) {
      await tell({ title: `Node.js ${later[0].version} is out, with no security fix`, what: `Node.js ${later[0].version} (${later[0].date}) is newer than the pinned ${pin} (${NODE_PIN}) on its line, and it brings no security fix (no release since the pin is marked security), so no bump is queued. A security release on the line queues one on its own.`, about });
      say(`node: ${later[0].version} is newer than the pin, with no security fix: told the owner as an FYI`);
    }
  }
  const schedule = await readSchedule();
  const end = schedule[`v${major}`]?.end;
  if (!end || (Date.parse(end) - Date.parse(today())) / 86_400_000 > EOL_NOTICE_DAYS) return;
  const title = `Node.js ${major} reaches its end of life on ${end}: which line does storytree move to?`;
  if (await has("question", "title", title)) return;
  const next = Object.entries(schedule).map(([line, dates]) => ({ line: Number(line.slice(1)), ...dates }))
    .filter((line) => line.line > major && line.line % 2 === 0 && Date.parse(line.start) <= Date.parse(today())).sort((a, b) => b.line - a.line)[0];
  const to = next ? `Node.js ${next.line} (supported until ${next.end})` : "the newest even-numbered line";
  await raise({
    arc: NODE_ARC,
    title,
    stakes: `Storytree's own CI, every machine and the Node.js the desktop app ships all run the version ${NODE_PIN} pins, on the ${major} line. After ${end} that line gets no security fixes at all, so the watcher's security bumps stop with it. Moving to another major line can break code and tools, which is why it is yours to choose.`,
    statement: `Node.js ${major} ends on ${end}. Which line should storytree's pin move to, and when?`,
    context: `Raised by the box's watcher, which reads ${SCHEDULE_URL}, from ${EOL_NOTICE_DAYS} days before a pinned line's end. Its current pin is ${pin}.`,
    options: `A. Move to ${to} now: an increment moves ${NODE_PIN}, the engines floor, the shipped runtime and every machine, and the tests prove it. B. Stay on ${major} until nearer ${end}, and ask again later.`,
    recommendation: `A, non-binding: the move is easier to prove while the old line still gets fixes, and an even-numbered line is the one Node.js supports for longest.`,
  });
  say(`node: the pinned line ${major} ends on ${end}: asked the owner which line to move to`);
}
