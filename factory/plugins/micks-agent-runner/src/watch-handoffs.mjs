import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import { BOX_RUNNER } from "./pool-config.mjs";
import { writeWhole } from "./release-watch.mjs";

export const HOME = "storytree-ai/storytree";
export const HELD_DAYS = 3;
export const HELD_MS = HELD_DAYS * 86_400_000;

export function ownBranch(pr, view, home = HOME) {
  const own = view?.isCrossRepository === false && `${view.headRepositoryOwner?.login}/${view.headRepository?.name}` === home;
  if (!own || typeof view.headRefName !== "string" || !view.headRefName) {
    throw new Error(`not handed over: PR #${pr}'s head is not on ${home}, or GitHub did not say where it is; the watcher takes only this repository's pull requests`);
  }
  if (view.state && view.state !== "OPEN") {
    throw new Error(`not handed over: PR #${pr} on ${home} is ${view.state.toLowerCase()}, not open; a pull request on another repository is handed over with --repo <owner/name>, from an increment in that repository's library`);
  }
  return view.headRefName;
}

function missingIncrementLine({ pr, increment, branch, body }) {
  if (/(?:^|[/_-])increment[-_][0-9a-f]{12}(?![0-9a-f])/i.test(branch)) return undefined;
  const line = /^ *increment: (increment_[0-9a-f]{12})(?![0-9a-f])/im.exec(body ?? "");
  if (line?.[1].toLowerCase() === increment) return undefined;
  return `Write the line "Increment: ${increment}" in PR #${pr}'s body, above any other "Increment:" line, then push:`
    + " the branch names no increment, and CI reads the body as it stood at the last push.";
}

export function wrongRepo({ pr, increment, named, owner, ours }) {
  const home = owner?.repo ?? HOME;
  if (!named || named === home || (!owner && !ours)) return undefined;
  return `not handed over: ${increment} is in ${owner?.name ?? "storytree"}'s library, whose pull requests are on ${home}, and PR #${pr} is on ${named};`
    + ` the watcher would read PR #${pr} as ${home}'s. Plan the increment in the library of the repository its pull request is on, and hand that one over.`;
}

export const VIEW = ["--json", "headRefName,headRefOid,isCrossRepository,headRepository,headRepositoryOwner,state"];

export async function readOwnView(exec, pr, on = HOME) {
  const pull = JSON.parse((await exec("gh", ["api", `repos/${on}/pulls/${pr}`])).stdout);
  const source = pull.head?.repo;
  return {
    body: pull.body,
    headRefName: pull.head?.ref,
    headRefOid: pull.head?.sha,
    isCrossRepository: source?.full_name !== pull.base?.repo?.full_name,
    headRepository: { name: source?.name },
    headRepositoryOwner: { login: source?.owner?.login },
    state: pull.merged_at ? "MERGED" : String(pull.state).toUpperCase(),
  };
}

export const recordPath = (dir, pr) => join(dir, `${pr}.json`);
export const versionPath = (dir) => join(dir, "watch-loop.version");
export const save = (dir, record) => writeWhole(recordPath(dir, record.pr), `${JSON.stringify(record, null, 2)}\n`);

export async function records(dir) {
  const names = await readdir(dir).catch((error) => { if (error.code === "ENOENT") return []; throw error; });
  const found = [];
  for (const name of names.filter((name) => /^\d+\.json$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b))) {
    try { found.push(JSON.parse(await readFile(join(dir, name), "utf8"))); } catch { }
  }
  return found;
}

export async function forget({ dir, now = Date.now }) {
  const names = (await readdir(dir).catch((error) => { if (error.code === "ENOENT") return []; throw error; }))
    .filter((name) => /^\d+\.json$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
  if (!names.length) return { prs: [] };
  const to = join(dir, `before-${new Date(now()).toISOString().replace(/[-:]|\.\d{3}/g, "")}`);
  await mkdir(to, { recursive: true });
  for (const name of names) await rename(join(dir, name), join(to, name));
  return { prs: names.map((name) => parseInt(name)), to };
}

export async function handedOff(dir) {
  return (await records(dir)).map((record) => ({ increment: record.increment,
    note: `PR #${record.pr} is with the pool's watcher${record.fixing ? ", and a fix session works it" : ""}` }));
}

export const libraryOf = (record) => (record.project?.repo ? record.project : undefined);
export const repoOf = (record) => record.project?.repo ?? HOME;

export async function hand({ dir, pr, increment, session, branch, keepOpen = false, refused = false, capability, holder, project, storytree: everywhere, disposition, withhold, startWatcher, now = Date.now }) {
  await mkdir(dir, { recursive: true });
  const storytree = (args) => everywhere(args, libraryOf({ project }));
  const old = (await records(dir)).find((record) => record.pr === pr);
  let closed = false;
  await storytree(["arc", "increment", "wait", increment, "--for", "event", "--note",
    `PR #${pr} is open and green and handed to the pool's watcher, which ${keepOpen ? "leaves this open (more pull requests are to come) on its merge" : "closes this on its merge"} or starts a fix session on a red.`,
    "--check-back", new Date(now() + HELD_MS).toISOString().slice(0, 10)])
    .catch((error) => { if (/ is closed, and waits for nothing/.test(error.message)) closed = true; else throw error; });
  if (closed && await disposition?.(increment, libraryOf({ project })) === "withdrawn") {
    await withhold(pr, repoOf({ project }));
    await rm(recordPath(dir, pr), { force: true });
    await storytree(["workspace", "let-go", String(pr), "--reason", `PR #${pr} is not watched: ${increment} closed withdrawn; released by the watcher`]);
    return { closed: true, withdrawn: true, held: `PR #${pr} is held with the hold label and left to the owner` };
  }
  const last = old?.fixes?.at(-1);
  if (refused && last) Object.assign(last, { refused: true, refusedAt: new Date(now()).toISOString() }, capability ? { capability } : {}, holder ? { holder } : {});
  const held = !session ? "no session id, so no claims are held for it"
    : !branch ? "its branch could not be read, so no claims are held for it"
    : (await storytree(["workspace", "hold", String(pr), "--holder", session, "--branch", branch, "--increment", increment])
      .catch((error) => `its claims could not be held (${error.message.split("\n")[0]}), so its close-out releases them`)).trim();
  await save(dir, { fixes: [], fixing: null, ...old, pr, increment, session, keepOpen, closed, ...(project ? { project } : {}), handedAt: new Date(now()).toISOString() });
  await startWatcher();
  return { closed, held };
}

export function remoteCommand(config, args) {
  const host = config.machineUser ? `${config.machineUser}@${config.machine}` : config.machine;
  return ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host,
    `cd ${config.remoteCheckout} && node ${BOX_RUNNER}/watch.mjs ${args.join(" ")}`]];
}

export async function handOver({ pr, increment, session, keepOpen = false, repo, onBox, local, remote, library }) {
  const fallback = `Wait for the merge yourself: watch \`gh pr checks ${pr}\` for MERGED, then close ${increment} with --disposition landed --pr ${pr}.`;
  if (!session) return { code: 1, lines: ["no session id (CLAUDE_CODE_SESSION_ID or CODEX_THREAD_ID): the watcher could not release this session's claims, so it is not handed over.", fallback] };
  const args = ["hand", String(pr), increment, "--session", session, ...(keepOpen ? ["--keep-open"] : []), ...(repo ? ["--repo", repo] : [])];
  if (onBox) return { code: await local(args) ?? 0, lines: [] };
  const last = (error) => error.message.trim().split("\n").at(-1);
  let unreached;
  try {
    return { code: 0, lines: [(await remote(args)).trim()].filter(Boolean) };
  } catch (error) {
    const refusal = `${error.stdout ?? ""}\n${error.message}`.split("\n").find((line) => line.startsWith("not handed over: "));
    if (refusal) return { code: 1, lines: [refusal] };
    unreached = `could not reach the pool's watcher over ssh: ${last(error)}`;
  }
  if (!library) return { code: 1, lines: [unreached, fallback] };
  try {
    return { code: 0, lines: [`${unreached}; handed over through the library instead.`, ...await library({ pr, increment, session, keepOpen })] };
  } catch (error) {
    return { code: 1, lines: [unreached, `could not hand it over through the library either: ${last(error)}`, fallback] };
  }
}

const requestNote = ({ pr, session, keepOpen }) => `PR #${pr} is open and green and handed to the pool's watcher through the library by session ${session}${keepOpen ? ", to keep this open" : ""},`
  + ` which ${keepOpen ? "leaves this open (more pull requests are to come) on its merge" : "closes this on its merge"} or starts a fix session on a red.`;
const REQUEST = /^\s*- event\s+PR #(\d+) is open and green and handed to the [^,]*?watcher through the library by session ([^\s,]+)(, to keep this open)?, .* — (increment_\w+)\s/;

export async function handThroughLibrary({ pr, increment, session, branch, head, keepOpen = false, storytree, now = Date.now }) {
  if (!keepOpen) {
    try { await storytree(["health", "contracts", increment, "--commit", head]); }
    catch (error) { throw new Error(`not handed over: ${error.message.trim().split("\n").join("; ")}`); }
  }
  await storytree(["arc", "increment", "wait", increment, "--for", "event", "--note", requestNote({ pr, session, keepOpen }),
    "--check-back", new Date(now() + HELD_MS).toISOString().slice(0, 10)]);
  const held = !branch ? "its branch could not be read, so no claims are held for it, and its close-out releases them"
    : (await storytree(["workspace", "hold", String(pr), "--holder", session, "--branch", branch, "--increment", increment])
      .catch((error) => `its claims could not be held (${error.message.split("\n")[0]}), so its close-out releases them`)).trim();
  return [`PR #${pr}: ${increment} waits on it until it merges${keepOpen ? ", then stays open for its next pull request" : ""}; the box's watcher takes it at its next look.`,
    ...(held ? [held] : []),
    `Close out with: pnpm storytree session close-out --safe yes --why "PR #${pr} open and green, handed to the watcher"`];
}

export async function adoptRequests({ dir, storytree, viewOf, now = Date.now, say = () => {} }) {
  const known = new Map((await records(dir)).map((record) => [record.pr, record]));
  for (const line of (await storytree(["arc", "waits"])).split("\n")) {
    const found = REQUEST.exec(line);
    if (!found) continue;
    const [, pr, session, keepOpen, increment] = found;
    if (known.has(Number(pr))) {
      const old = known.get(Number(pr));
      if (!old || (old.session === session && Boolean(old.keepOpen) === Boolean(keepOpen))) continue;
      await save(dir, { ...old, session, keepOpen: Boolean(keepOpen), handedAt: new Date(now()).toISOString() });
      known.set(Number(pr), { ...old, session, keepOpen: Boolean(keepOpen) });
      say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} PR #${pr}: handed over again through the library by session ${session}${keepOpen ? `, to keep ${increment} open` : ""}`);
      continue;
    }
    const view = await viewOf(Number(pr)).catch(() => undefined);
    if (view === undefined) continue;
    try { ownBranch(pr, view); } catch (error) {
      await storytree(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr} is not watched (${error.message.replace(/^not handed over: /, "").split(";")[0]})`]).catch(() => "");
      await storytree(["workspace", "let-go", pr, "--reason", `PR #${pr} is not watched (${error.message.replace(/^not handed over: /, "").split(";")[0]}); released by the watcher`]).catch(() => "");
      known.set(Number(pr), null);
      say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} PR #${pr}: ${error.message}; ${increment} no longer waits on it`);
      continue;
    }
    await save(dir, { fixes: [], fixing: null, pr: Number(pr), increment, session, keepOpen: Boolean(keepOpen), closed: false, handedAt: new Date(now()).toISOString() });
    known.set(Number(pr), null);
    say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} PR #${pr}: handed over through the library by session ${session}; watching it for ${increment}`);
  }
}

export const VERDICTS = ["flake", "elsewhere", "fix", "owner"];

export async function recordVerdict({ dir, pr, kind, summary, queued, question }) {
  if (!VERDICTS.includes(kind)) throw new Error(`a verdict is one of ${VERDICTS.join(", ")}`);
  if (kind === "owner" && !question) throw new Error("an owner verdict names the question it raised (--question <id>)");
  const record = JSON.parse(await readFile(recordPath(dir, pr), "utf8").catch(() => "null"));
  const last = record?.fixes.at(-1);
  if (!(last?.review || (last && kind === "owner")) || last.verdict) throw new Error(`PR #${pr} has no review session waiting for its verdict`);
  last.verdict = { kind, summary: summary ?? "", ...(queued ? { queued } : {}), ...(question ? { question } : {}) };
  await save(dir, record);
}

export async function handoverCommand(args, b, box, { out, keepOpen, named }, local) {
  const owner = await Promise.resolve().then(() => b.ownerOf(args[2])).catch(() => undefined);
  const wrong = named && wrongRepo({ pr: args[1], increment: args[2], named, owner, ours: !owner && await Promise.resolve().then(() => b.holds(args[2])).catch(() => false) });
  if (wrong) { out(wrong); return 1; }
  const on = named ?? owner?.repo;
  const view = await b.ownViewOf(Number(args[1]), on).catch(() => undefined);
  let branch;
  if (view !== undefined) {
    try { branch = ownBranch(args[1], view, on); } catch (error) { out(error.message); return 1; }
  }
  const { code, lines } = await handOver({ pr: Number(args[1]), increment: args[2], session: b.session, keepOpen, repo: named, onBox: b.onBox,
    local: (hand) => local(hand, box), remote: b.remote,
    library: async (request) => handThroughLibrary({ ...request, branch: branch ?? await b.ownBranchOf().catch(() => ""), head: view?.headRefOid, storytree: b.here, now: b.now }) });
  for (const line of lines) out(line);
  const missing = code === 0 && view !== undefined && (on ?? HOME) === HOME
    && missingIncrementLine({ pr: args[1], increment: args[2], branch, body: view.body });
  if (missing) out(missing);
  return code;
}

export async function handCommand(args, b, { out, keepOpen, refused, named }, ensureWatcher) {
  const at = args.indexOf("--session");
  const session = at > 0 ? args[at + 1] ?? "" : b.session;
  const holder = args.includes("--holder") ? args[args.indexOf("--holder") + 1] : undefined;
  const capability = args.includes("--capability") ? args[args.indexOf("--capability") + 1] : undefined;
  let view, branch;
  const project = await b.ownerOf(args[2]) ?? await b.project();
  const wrong = wrongRepo({ pr: args[1], increment: args[2], named, owner: project?.repo ? project : undefined, ours: true });
  if (wrong) { out(wrong); return 1; }
  try { view = await b.viewOf(Number(args[1]), project?.repo ?? HOME); } catch (error) {
    out(`not handed over: GitHub could not be asked about PR #${args[1]}: ${(error.stderr?.trim() || error.message).split("\n").join("; ")}`);
    return 1;
  }
  try { branch = ownBranch(args[1], view, project?.repo); } catch (error) { out(error.message); return 1; }
  if (!keepOpen) {
    try { await b.storytree(["health", "contracts", args[2], "--commit", view.headRefOid], libraryOf({ project })); }
    catch (error) { out(`not handed over: ${error.message.trim().split("\n").join("; ")}`); return 1; }
  }
  const { closed, held, withdrawn } = await hand({ dir: b.dir, pr: Number(args[1]), increment: args[2], session, branch, keepOpen, refused, capability, holder, project, storytree: b.storytree, now: b.now,
    disposition: b.disposition, withhold: b.withhold,
    startWatcher: () => ensureWatcher({ pidFile: b.pidFile, argsOf: b.argsOf, spawn: () => b.startWatcher(b.log) }) });
  if (withdrawn) {
    out(`PR #${args[1]} is not watched: ${args[2]} closed withdrawn, so the watcher neither fixes nor lands it; it carries the hold label and is left to the owner.`);
    return 0;
  }
  out(`PR #${args[1]} handed to the watcher (${join(b.dir, `${args[1]}.json`)}); `
    + (closed ? `${args[2]} had already closed, so the watcher watches and fixes it to its merge and closes nothing.`
      : `${args[2]} waits on it until it merges${keepOpen ? ", then stays open for its next pull request." : "."}`));
  if (held) out(held);
  out(`Close out with: pnpm storytree session close-out --safe yes --why "PR #${args[1]} open and green, handed to the watcher"`);
  return 0;
}
