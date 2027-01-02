import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

export const CLAIM_REFUSED = 78;

const NAME_LIMIT = 40;
export function sessionName(title) {
  const words = [...String(title).trim().replace(/\s+/g, " ")];
  return words.length <= NAME_LIMIT ? words.join("") : `${words.slice(0, NAME_LIMIT - 1).join("").trimEnd()}…`;
}

const SESSION_VARIABLES = { "claude-code": "CLAUDE_CODE_SESSION_ID", codex: "CODEX_THREAD_ID" };
const CALLER_VARIABLES = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID"];
export function sessionEnvironment(env, as, harness) {
  const own = { ...env };
  for (const name of CALLER_VARIABLES) delete own[name];
  own[SESSION_VARIABLES[harness] ?? "STORYTREE_SESSION_ID"] = as;
  return own;
}

export async function claimsOf({ as, storytree }) {
  const held = [];
  for (const line of (await storytree(["noticeboard"]).catch(() => "")).split("\n")) {
    const found = /^\s*- (increment|capability) (\S+)\s/.exec(line);
    if (found && line.includes(` ${as} `)) held.push({ kind: found[1], id: found[2] });
  }
  return held.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "increment" ? -1 : 1));
}

export const refusalOf = (error) => String(error?.stderr || error?.stdout || error?.message || "").trim();

export async function openLane({ increment, name, as, harness, cwd, storytree, dated, worktree = true }) {
  const tell = (args, where = cwd) => storytree(args, { as, harness, cwd: where });
  const refused = (said) => {
    const capability = /\b(capability_\w+)(?:, on \S+ capabilities list,)? is held by/.exec(said)?.[1];
    return capability ?? (/ is held by | waits | is closed|isn't an increment|no increment/.test(said) ? "" : undefined);
  };
  let folder, branch, note, resumed, where = cwd;
  if (!worktree) {
    try { await tell(["workspace", "claim", increment, "--reason", name]); }
    catch (error) { return { refused: refusalOf(error).split("\n")[0] }; }
    note = "this lane writes no code";
  } else try {
    const made = await tell(["workspace", increment, "--reason", name]);
    folder = /^Made workspace (.+)$/m.exec(made)?.[1]?.trim();
    branch = /^Branch: (\S+),/m.exec(made)?.[1];
  } catch (error) {
    const said = refusalOf(error);
    const capability = refused(said);
    if (capability === undefined) {
      note = said.split("\n")[0];
      const stranded = /(?<![^\s,])([^\s,]+), \d+ commits? ahead of \S+, checked out at (.+?)(?:; |\. Carry it on|\n|$)/.exec(said);
      if (stranded) [, branch, folder] = stranded, resumed = true, where = folder;
      try { await tell(["workspace", "claim", increment, "--reason", name], where); }
      catch (again) { return { refused: refusalOf(again).split("\n")[0] }; }
    } else {
      if (capability) {
        try { await tell(["arc", "increment", "wait", increment, "--on", capability, "--reason", `${capability} was held when a pool lane started on ${increment}; it waits on that claim (ADR-1526 D6)`]); }
        catch (wait) { dated(`${increment} not set waiting on ${capability}: ${refusalOf(wait).split("\n")[0]}`); }
      }
      return { refused: said.split("\n")[0], ...(capability ? { capability } : {}) };
    }
  }
  try { await tell(["session", "name", name], where); }
  catch (error) { dated(`session ${as} not named: ${refusalOf(error).split("\n")[0]}`); }
  return { session: as, ...(folder ? { folder } : {}), ...(branch ? { branch } : {}), ...(resumed ? { resumed } : {}), ...(note ? { note } : {}) };
}

export async function moveClaims({ from, fromHarness, to, harness, name, folder, storytree, dated }) {
  const held = await claimsOf({ as: from, storytree });
  for (const { id } of held) {
    await storytree(["workspace", "release", id], { as: from, harness: fromHarness, cwd: folder }).catch((error) => dated(`${id} not released by ${from}: ${refusalOf(error).split("\n")[0]}`));
  }
  const as = { as: to, harness, cwd: folder };
  const increments = held.filter((one) => one.kind === "increment").map((one) => one.id);
  const capabilities = held.filter((one) => one.kind === "capability").map((one) => one.id);
  for (const id of increments) await storytree(["workspace", "claim", id, "--reason", name], as).catch((error) => dated(`${id} not claimed by ${to}: ${refusalOf(error).split("\n")[0]}`));
  if (capabilities.length) await storytree(["workspace", "claim", ...capabilities, "--reason", name], as).catch((error) => dated(`${capabilities.join(", ")} not claimed by ${to}: ${refusalOf(error).split("\n")[0]}`));
  await storytree(["session", "name", name], as).catch((error) => dated(`session ${to} not named: ${refusalOf(error).split("\n")[0]}`));
  if (held.length) dated(`claims moved from ${from} to ${to}: ${held.map((one) => one.id).join(", ")}`);
  return held.map((one) => one.id);
}

export async function installWorktree(folder, env) {
  if (!existsSync(join(folder, "pnpm-lock.yaml"))) return {};
  try {
    await run("pnpm", ["install", "--frozen-lockfile"], { cwd: folder, env, shell: process.platform === "win32", timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    return { installed: true };
  } catch (error) {
    const lines = refusalOf(error).split("\n").map((line) => line.trim()).filter(Boolean);
    return { failed: (lines.find((line) => /ERR_|ERROR/.test(line)) ?? lines.at(-1) ?? `exit ${error.code}`).slice(0, 300) };
  }
}

export function openedBrief({ opened, name, increment, look }) {
  const install = opened.install?.installed ? " Its packages are installed (pnpm install --frozen-lockfile)."
    : opened.install?.failed ? ` Its install failed (pnpm install --frozen-lockfile: ${opened.install.failed}): run \`pnpm install\` in it before your first test, typecheck or push.` : "";
  const where = opened.folder
    ? `Your worktree is ${opened.folder}, on branch ${opened.branch ?? "its own"}, ${opened.resumed ? "which holds earlier work: you resume it there" : "cut from freshly fetched origin/main"}.${install} You started in the main checkout (ADR-1229): switch into the worktree (EnterWorktree, or use that folder explicitly) and edit only there.`
    : `No worktree was made: ${opened.note ?? "the workspace was refused"}. ${look ? "Work from the checkout you started in." : "Carry on from that work's own branch or pull request."}`;
  return ["## Started for you by the lane runner", "",
    `Your session is named "${name}" and holds ${increment}${look ? "" : " and every capability in its queue-time prediction"} (a Codex session from its first event).${look ? "" : " The taking session still claims what it actually needs, including capabilities discovered mid-work."} ${where}`, "", ""].join("\n");
}

export const textsBrief = (folder) => `This run has a folder of its own, ${folder}: write any text you will publish (a pull request's body, library text) there, never in the shared /tmp.\n\n`;

export async function makeTexts(log) {
  const folder = resolve(`${log.replace(/\.log$/, "")}.texts`);
  await mkdir(folder, { recursive: true });
  return textsBrief(folder);
}

export async function pullsOn(branch, cwd) {
  const { stdout } = await run("gh", ["pr", "list", "--head", branch, "--state", "all", "--json", "number,state,isDraft,labels,isCrossRepository"], { cwd, maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function handOverPull({ pr, increment, as, harness, cwd, env }) {
  const watch = join(dirname(fileURLToPath(import.meta.url)), "watch.mjs");
  await run(process.execPath, ["--import", import.meta.resolve("tsx"), watch, "handover", String(pr), increment], { cwd, env: sessionEnvironment(env, as, harness), maxBuffer: 16 * 1024 * 1024 });
}

const handedOver = (waits, pr) => waits.some((wait) => wait?.releaser === "event" && new RegExp(`^PR #${pr} is open and green and handed to the pool's watcher\\b`).test(wait.note ?? ""));

export async function endLane({ increment, session, harness, branch, folder, cwd, storytree, pulls, git, handover, dated }) {
  const as = { as: session, harness, cwd: folder && existsSync(folder) ? folder : cwd };
  const first = (error) => String(error?.stderr || error?.message || error).trim().split("\n")[0];
  const read = [], against = [];
  let found = [];
  if (branch) {
    try { found = (await pulls(branch)).filter((one) => one.isCrossRepository === false); }
    catch (error) { against.push(`the pull requests on ${branch} could not be read (${first(error)})`); }
  }
  const waits = found.some((one) => one.state === "OPEN")
    ? await storytree(["library", "read", increment, "--field", "waitsFor"], as).then((text) => {
      const listed = JSON.parse(text.trim() || "[]");
      if (!Array.isArray(listed)) throw new Error(`not a list of waits: ${text.trim().slice(0, 60)}`);
      return listed;
    }).catch((error) => {
      if (/has no field "waitsFor"/.test(String(error?.stderr ?? ""))) return [];
      against.push(`${increment}'s waits could not be read (${first(error)}), so no pull request was handed over`);
      return undefined;
    }) : [];
  for (const one of found.sort((a, b) => a.number - b.number)) {
    const pr = `PR #${one.number}`;
    if (one.state === "MERGED") { read.push(`${pr} merged`); continue; }
    if (one.state !== "OPEN") continue;
    if (one.isDraft) { against.push(`${pr} is a draft`); continue; }
    if ((one.labels ?? []).some((label) => label.name === "hold")) { against.push(`${pr} is held (hold label)`); continue; }
    if (!waits) continue;
    if (handedOver(waits, one.number)) { read.push(`${pr} is with the watcher`); continue; }
    try {
      await handover(one.number, as);
      dated(`handed PR #${one.number} to the watcher for ${increment}: the lane left it un-handed`);
      read.push(`${pr} was left un-handed, so the runner handed it to the watcher`);
    } catch (error) { against.push(`${pr} is not with the watcher: its hand-over failed (${first(error)})`); }
  }
  if (branch && !found.length && !against.length) read.push(`no pull request on ${branch}`);
  if (folder && !existsSync(folder)) {
    try {
      if (!(await git(["branch", "--list", branch], cwd)).trim()) read.push("its worktree folder does not exist and it left no local branch");
      else {
        const unpushed = Number((await git(["rev-list", "--count", `refs/heads/${branch}`, "--not", "--remotes"], cwd)).trim());
        if (unpushed) against.push(`${unpushed} commit${unpushed === 1 ? "" : "s"} not pushed`);
        else read.push("its worktree folder is gone and its branch is pushed");
      }
    } catch (error) { against.push(`its branch ${branch} could not be read (${first(error)})`); }
  } else if (folder) {
    try {
      const changes = (await git(["status", "--porcelain"], folder)).split("\n").filter(Boolean).length;
      const unpushed = Number((await git(["rev-list", "--count", "HEAD", "--not", "--remotes"], folder)).trim());
      if (changes) against.push(`${changes} uncommitted change${changes === 1 ? "" : "s"} in its worktree`);
      if (unpushed) against.push(`${unpushed} commit${unpushed === 1 ? "" : "s"} not pushed`);
      if (!changes && !unpushed) read.push("its worktree is clean and pushed");
    } catch (error) { against.push(`its worktree could not be read (${first(error)})`); }
  } else read.push("it had no worktree of its own");
  await storytree(["processes", "clear"], as).catch(() => "");
  const runs = await storytree(["processes"], as).catch((error) => { against.push(`its runs could not be read (${first(error)})`); return undefined; });
  if (runs !== undefined) {
    if (/No recorded runs in this scope/.test(runs)) read.push("no run of its own is recorded");
    else against.push("runs of its own are still recorded");
  }
  const safe = against.length === 0;
  const why = `lane runner's reading at the lane's end: ${[...against, ...read].join("; ")}`;
  try {
    await storytree(["session", "close-out", "--safe", safe ? "yes" : "no", "--why", why], as);
    dated(`closed out ${session}: ${safe ? "safe" : "not safe"} (${why})`);
  } catch (error) { dated(`session ${session} not closed out: ${first(error)}`); }
  return { safe, why };
}
