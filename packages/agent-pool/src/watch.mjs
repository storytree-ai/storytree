import { spawn as spawnChild } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { pnpmCommand } from "./pnpm.mjs";
import { poolConfig, readCap } from "./pool-config.mjs";
import { LANE_RUN, storytreeCommand } from "./runner.mjs";
import { readBoxPace } from "./pace.mjs";
import { codeVersion, countEngines, holdRunner, isoStamp, readProcesses } from "./queue.mjs";
import { EXEMPTIONS_EVERY_MS, exemptionChanges, watchExemptions } from "./exemptions-watch.mjs";
import { raisedSince, readWait, recordFix, RELEASE_ARC, RELEASE_EVERY_MS, watchReleases } from "./release-watch.mjs";
import { HOME, lookOnGitHub, onMain, releasesOnGitHub, run } from "./watch-github.mjs";
import { adoptRequests, forget, handOver, hand, handThroughLibrary, libraryOf, missingIncrementLine, ownBranch, records, recordVerdict, repoOf, VERDICTS, versionPath, VIEW, wrongRepo } from "./watch-handoffs.mjs";
import { watchOnce } from "./watch-once.mjs";
import { startedDirectly } from "./started-directly.mjs";

export { HOME, ownPull, readPull, SETUP_ATTEMPTS, scanSetup, readScan, queueRemovals, queueOutcome, failedOnQueue, onMain, lookOnGitHub, reachOf, readFailures, jobFields, asRun, releasesOnGitHub } from "./watch-github.mjs";
export { ownBranch, wrongRepo, forget, handedOff, hand, handOver, handThroughLibrary, adoptRequests, VERDICTS, recordVerdict, libraryOf, repoOf } from "./watch-handoffs.mjs";
export { watchOnce };
export { FOLLOWERS } from "./release-watch.mjs";

export const WATCH_CODE = ["watch.mjs", "watch-github.mjs", "replaced-runs.mjs", "watch-handoffs.mjs", "watch-briefs.mjs", "watch-once.mjs", "release-watch.mjs", "exemptions-watch.mjs", "queue.mjs", "pace.mjs", "runner.mjs", "engine.mjs", "pool-config.mjs", "started-directly.mjs", "pnpm.mjs", "feed.mjs", "recovery.mjs"]
  .map((name) => `packages/agent-pool/src/${name}`).concat("packages/claude-code-mod/src/index.mjs");

export const MARKS = [/watch\.mjs run( |$)/];
const LOOP_MARKS = [/watch\.mjs watch( |$)/];

export const isFixSession = (args) => /agent-pool[\\/]src[\\/]runner\.mjs run /.test(args);
export const runnerStart = (runner, args) => ["--import", import.meta.resolve("tsx"), runner, ...args];
export const RESTART = 3;

export async function ensureWatcher({ pidFile, argsOf, spawn }) {
  const old = (await readFile(pidFile, "utf8").catch(() => "")).trim();
  const args = old ? await argsOf(old) : "";
  if (MARKS.some((mark) => mark.test(args))) return false;
  await writeFile(pidFile, `${await spawn()}\n`);
  return true;
}

async function argsOf(pid) {
  return (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0").join(" ").trim();
}

export function remoteCommand(config, args) {
  return ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", config.machine,
    `cd ${config.remoteCheckout} && node packages/agent-pool/src/watch.mjs ${args.join(" ")}`]];
}

async function markerAt(folder) {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const text = await readFile(join(at, ".storytree", "project.json"), "utf8")
      .catch(() => readFile(join(at, ".storytree.json"), "utf8")).catch(() => undefined);
    if (text !== undefined) { try { return { folder: at, name: JSON.parse(text).project }; } catch { return undefined; } }
    if (dirname(at) === at) return undefined;
  }
}

export async function projectOf({ cwd, repo, home }) {
  const here = await markerAt(cwd);
  if (!here?.name || here.name === (await markerAt(repo))?.name) return undefined;
  return { folder: here.folder, home };
}

export async function ownerOf({ increment, projects, home, has, repoOf }) {
  const others = projects.filter((one) => one.name !== "storytree" && one.checkout);
  if (!others.length || await has(increment)) return undefined;
  for (const one of others) {
    const project = { folder: one.checkout, home };
    if (!(await has(increment, project))) continue;
    return { ...project, name: one.name, repo: await repoOf(one.checkout), ...(one.checks ? { checks: one.checks } : {}), ...(one.review ? { review: one.review } : {}) };
  }
  return undefined;
}

export const homeOf = ({ env, home }) => env.STORYTREE_HOME || join(home, ".storytree", "0.3");


export function freeOf(env) {
  const free = { ...env };
  for (const name of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", LANE_RUN]) delete free[name];
  return free;
}

function watcherDoors(d) {
  const { config, env, platform, lanesDir, repo, dir, free, onBox, own, storytree, storytreeHome } = d;
  return {
    lanesDir, repo, dir, pidFile: join(dir, "watch.pid"), loopPidFile: join(dir, "watch-loop.pid"), argsOf,
    folders: { checkout: repo, lanes: lanesDir },
    log: join(lanesDir, "watch.runner.log"),
    limit: config.watcher.fixesPerRed, cap: config.watcher.fixesPerPullRequest, intervalMs: config.watcher.intervalMs, now: Date.now,
    session: env.CLAUDE_CODE_SESSION_ID?.trim() || env.CODEX_THREAD_ID?.trim() || "",
    storytree,
    project: () => projectOf({ cwd: process.cwd(), repo, home: storytreeHome }),
    holds: (increment) => storytree(["library", "read", increment, "--field", "title"]).then(() => true, () => false),
    ownerOf: (increment) => ownerOf({ increment, projects: config.projects, home: storytreeHome,
      has: (one, project) => storytree(["library", "read", one, "--field", "title"], project).then(() => true, () => false),
      repoOf: async (folder) => (await run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: folder })).stdout.trim() }),
    cutover: async (project) => (await storytree(["library", "read", "pr-cutover", "--field", "at"], project)).trim(),
    here: async (args) => (await d.exec(...storytreeCommand(args, platform), { maxBuffer: 16 * 1024 * 1024 })).stdout,
    ownBranchOf: async () => (await run("git", ["branch", "--show-current"])).stdout.trim().replace(/^(main|master)$/, ""),
    alive: async (pid) => isFixSession(await argsOf(pid)),
    room: async () => countEngines(await readProcesses({ run: d.exec, platform }))
      < await readCap({ lanesDir, sessions: config.sessions }),
    startWatcher: (log) => d.detached([own, "run"], log, repo),
    codeVersion: () => codeVersion({ repo, paths: WATCH_CODE, config: config.file }),
    loop: () => new Promise((ended) => {
      const child = spawnChild(process.execPath, [own, "watch"], { cwd: repo, env: free, stdio: "inherit" });
      child.once("error", () => ended(1));
      child.once("exit", (code) => ended(code ?? 1));
    }),
    onBox,
    remote: async (args) => {
      if (!config.machine) throw new Error(`the agent pool's configuration names no machine to hand over to (set "machine" and "machineCheckout" in ${config.file})`);
      return (await run(...remoteCommand(config, args), { timeout: 120_000 })).stdout;
    },
    sleep: (ms) => wait(ms),
  };
}

function githubDoors({ repo, exec, storytree }) {
  return {
    disposition: async (increment, project) => {
      try { return JSON.parse(await storytree(["library", "read", increment, "--field", "outcome"], project)).disposition; } catch { return undefined; }
    },
    withhold: async (pr, on = HOME) => {
      await run("gh", ["pr", "edit", String(pr), "-R", on, "--add-label", "hold"], { cwd: repo });
      const { id } = JSON.parse((await run("gh", ["pr", "view", String(pr), "-R", on, "--json", "id"], { cwd: repo })).stdout);
      await run("gh", ["api", "graphql", "-f", `id=${id}`, "-f",
        "query=mutation($id: ID!) { dequeuePullRequest(input: {id: $id}) { mergeQueueEntry { position } } }"], { cwd: repo })
        .catch((error) => { if (!/not in the merge queue/i.test(`${error.stderr ?? ""}${error.message}`)) throw error; });
    },
    stateOf: async (pr, record) => (await run("gh", ["pr", "view", String(pr), "-R", repoOf(record), "--json", "state", "--jq", ".state"], { cwd: repo })).stdout.trim(),
    look: (pr, record) => lookOnGitHub(pr, { repo, since: record.fixes.at(-1)?.at ?? record.handedAt, home: repoOf(record),
      seen: new Set((record.queueReds ?? []).map((red) => red.at)) }),
    reached: async (sha, on = HOME) => onMain((await run("gh", ["api", `repos/${on}/compare/main...${sha}`, "--jq", ".status"], { cwd: repo })).stdout.trim()),
    viewOf: async (pr, on = HOME) => {
      if (!existsSync(repo)) throw new Error(`the shared checkout ${repo} is not on this machine; off the box, hand over with \`watch.mjs handover\``);
      return JSON.parse((await run("gh", ["pr", "view", String(pr), "-R", on, ...VIEW], { cwd: repo })).stdout);
    },
    ownViewOf: async (pr, on = HOME) => {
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
    },
    enqueue: (id, head) => run("gh", ["api", "graphql", "-f", `id=${id}`, "-f", `sha=${head}`, "-f",
      "query=mutation($id: ID!, $sha: GitObjectID!) { enqueuePullRequest(input: {pullRequestId: $id, expectedHeadOid: $sha}) { mergeQueueEntry { position } } }"], { cwd: repo }),
    refresh: async (pr, head, on = HOME) => {
      const behind = Number((await run("gh", ["api", `repos/${on}/compare/main...${head}`, "--jq", ".behind_by"], { cwd: repo })).stdout.trim());
      if (!(behind > 0)) throw new Error("its branch is up to date with main");
      await run("gh", ["api", "-X", "PUT", `repos/${on}/pulls/${pr}/update-branch`, "-f", `expected_head_sha=${head}`], { cwd: repo });
    },
    behind: async (head, on = HOME) => JSON.parse((await run("gh", ["api", `repos/${on}/compare/${head}...main`, "--jq", "{count: .ahead_by, subjects: [.commits[].commit.message | split(\"\\n\")[0]]}"], { cwd: repo })).stdout),
    rerun: (one) => run("gh", ["run", "rerun", String(one.id), "--failed", "-R", one.repo ?? HOME], { cwd: repo })
      .catch(() => run("gh", ["run", "rerun", String(one.id), "-R", one.repo ?? HOME], { cwd: repo })),
    tail: async (one) => (await run("gh", ["run", "view", String(one.id), "--log-failed"], { cwd: repo, maxBuffer: 64 * 1024 * 1024 }))
      .stdout.trimEnd().split("\n").slice(-30).join("\n"),
  };
}

function sessionDoors({ config, platform, exec, repo, dir, script, detached }) {
  return {
    startFix: async ({ pr, increment, n, brief, project }) => {
      const base = join(dir, `fix-${pr}-${n}`);
      await writeFile(`${base}-brief.md`, brief);
      const pid = detached(runnerStart(join(script, "..", "runner.mjs"), ["run", "--fix", `${pr}:${increment}:fix-${pr}-${n}`, `${base}-brief.md`, `${base}.log`, `${base}.err`,
        ...config.addDirs]), `${base}.runner.log`, project?.folder ?? repo);
      return { pid, log: `${base}.log` };
    },
    startedAs: async ({ name, since }) => {
      const base = join(dir, name);
      const log = await stat(`${base}.runner.log`).catch(() => undefined);
      if (!log || log.mtimeMs < Date.parse(since)) return undefined;
      const stdout = await readProcesses({ run: exec, platform });
      const line = stdout.split("\n").find((one) => isFixSession(one) && one.includes(`${base}-brief.md`));
      return { ...(line ? { pid: Number(line.trim().split(/\s+/)[0]) } : {}), log: `${base}.log` };
    },
    startReview: async ({ pr, n, brief, project }) => {
      const base = join(dir, `review-${pr}-${n}`);
      await writeFile(`${base}-brief.md`, brief);
      const pid = detached(runnerStart(join(script, "..", "runner.mjs"), ["run", `${base}-brief.md`, `${base}.log`, `${base}.err`,
        ...config.addDirs]), `${base}.runner.log`, project?.folder ?? repo);
      return { pid, log: `${base}.log` };
    },
    startReleaseFix: async ({ n, stamp = Date.now(), brief }) => {
      const base = join(dir, `release-fix-${stamp}-${n}`);
      await writeFile(`${base}-brief.md`, brief);
      const pid = detached(runnerStart(join(script, "..", "runner.mjs"), ["run", `${base}-brief.md`, `${base}.log`, `${base}.err`,
        ...config.addDirs]), `${base}.runner.log`, repo);
      return { pid, log: `${base}.log` };
    },
  };
}

function releaseDoors({ repo, onBox, storytree, exec, pnpm }) {
  return {
    readReleases: onBox ? () => releasesOnGitHub({ repo }) : undefined,
    readExemptions: onBox ? () => exemptionChanges({ repo,
      openerOf: async (pr) => (await run("gh", ["pr", "view", pr, "--json", "author", "--jq", ".author.login"], { cwd: repo })).stdout.trim() }) : undefined,
    exemptionRecorded: async (about) => !/^No fyi records match/.test(await storytree(["library", "list", "fyi", "--where", `about=${about}`])),
    recordExemption: (fyi) => storytree(["fyi", "new", "--by", "watcher", "--project", "storytree", ...Object.entries(fyi).flatMap(([field, text]) => [`--${field}`, text])]),
    waitHolds: (id) => readWait(storytree, id, new Date().toISOString().slice(0, 10)),
    questionOpen: async (id) => !/, (settled|retired)\b/.test((await exec(...pnpm(["-s", "storytree", "question", "show", id]), { cwd: repo })).stdout.split("\n")[1] ?? ""),
    raise: async (question) => {
      const { stdout } = await exec(...pnpm(["-s", "storytree", "question", "new", "--arc", RELEASE_ARC,
        ...Object.entries(question).flatMap(([field, text]) => [`--${field}`, text])]), { cwd: repo });
      return /question_\w+/.exec(stdout)?.[0] ?? "a question";
    },
    raised: (asking) => raisedSince(storytree, asking),
    mergedAt: async (pr) => JSON.parse((await exec("gh", ["api", `repos/${HOME}/pulls/${pr}`], { cwd: repo })).stdout).merged_at ?? undefined,
  };
}

export function boxDefaults({ home = homedir(), env = process.env, platform = process.platform, exec = run, spawn = spawnChild, pnpm = pnpmCommand } = {}) {
  const config = poolConfig({ home, env });
  const { lanesDir, checkout: repo } = config;
  const dir = join(lanesDir, "watch");
  const free = freeOf(env);
  const detached = (args, log, cwd) => {
    const out = openSync(log, "a");
    const child = spawn(process.execPath, args, { cwd, env: free, detached: true, stdio: ["ignore", out, out] });
    child.unref();
    return child.pid;
  };
  const storytree = async (args, project) => (project
    ? await run(process.execPath, ["--import", import.meta.resolve("tsx"), join(repo, "packages", "cli", "src", "bins", "storytree.ts"), ...args],
      { cwd: project.folder, env: { ...env, STORYTREE_HOME: project.home }, maxBuffer: 16 * 1024 * 1024 })
    : await exec(...storytreeCommand(args, platform), { cwd: repo, maxBuffer: 16 * 1024 * 1024 })).stdout;
  const d = { config, env, platform, exec, pnpm, lanesDir, repo, dir, free, detached, storytree, script: fileURLToPath(import.meta.url),
    storytreeHome: homeOf({ env, home }), onBox: existsSync(join(lanesDir, "run-lane.sh")), own: join(repo, "packages", "agent-pool", "src", "watch.mjs") };
  return { ...watcherDoors(d), ...githubDoors(d), ...sessionDoors(d), ...releaseDoors(d) };
}

export function boxRoom({ engines, pace = readBoxPace, say }) {
  let said = "clear";
  return async () => {
    if (!(await engines())) return false;
    let held, key, line;
    try { held = await pace(); }
    catch (error) { key = "unread"; line = `box readings unread (${String(error.message).split("\n")[0]}): starting fix sessions as usual`; }
    if (held) { key = `${held.hold} ${held.windows}`; line = `holding back fix sessions: ${held.reason}`; }
    else if (!key) { key = "clear"; line = "box clear: starting fix sessions up to the cap"; }
    if (key !== said) { said = key; say(line); }
    return !held;
  };
}

async function handoverCommand(args, b, box, { out, keepOpen, named }) {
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
    local: (hand) => main(hand, box), remote: b.remote,
    library: async (request) => handThroughLibrary({ ...request, branch: branch ?? await b.ownBranchOf().catch(() => ""), head: view?.headRefOid, storytree: b.here, now: b.now }) });
  for (const line of lines) out(line);
  const missing = code === 0 && view !== undefined && (on ?? HOME) === HOME
    && missingIncrementLine({ pr: args[1], increment: args[2], branch, body: view.body });
  if (missing) out(missing);
  return code;
}

async function handCommand(args, b, { out, keepOpen, refused, named }) {
  const at = args.indexOf("--session");
  const session = at > 0 ? args[at + 1] ?? "" : b.session;
  const holder = args.includes("--holder") ? args[args.indexOf("--holder") + 1] : undefined;
  let view, branch;
  const project = await b.ownerOf(args[2]) ?? await b.project();
  const wrong = wrongRepo({ pr: args[1], increment: args[2], named, owner: project?.repo ? project : undefined, ours: true });
  if (wrong) { out(wrong); return 1; }
  try { view = await b.viewOf(Number(args[1]), project?.repo ?? HOME); } catch (error) {
    out(`not handed over: GitHub could not be asked about PR #${args[1]}: ${(error.stderr?.trim() || error.message).split("\n").join("; ")}`);
    return 1;
  }
  try { branch = ownBranch(args[1], view, project?.repo); } catch (error) { out(error.message); return 1; }
  if (!keepOpen && view.headRefOid !== undefined) {
    try { await b.storytree(["health", "contracts", args[2], "--commit", view.headRefOid], libraryOf({ project })); }
    catch (error) { out(`not handed over: ${error.message.trim().split("\n").join("; ")}`); return 1; }
  }
  const { closed, held, withdrawn } = await hand({ dir: b.dir, pr: Number(args[1]), increment: args[2], session, branch, keepOpen, refused, holder, project, storytree: b.storytree, now: b.now,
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

async function verdictCommand(args, b, out) {
  const flag = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  if (!VERDICTS.includes(args[2])) { out(`usage: watch.mjs verdict <pr> ${VERDICTS.join("|")} --summary <text> [--queued <increment>] [--question <id>]`); return 2; }
  try { await recordVerdict({ dir: b.dir, pr: Number(args[1]), kind: args[2], summary: flag("--summary"), queued: flag("--queued") ?? flag("--parked"), question: flag("--question") }); }
  catch (error) { out(error.message); return 1; }
  out(`PR #${args[1]}: verdict "${args[2]}" recorded; the watcher acts on it at its next look.`);
  return 0;
}

async function releaseFixCommand(args, b, out) {
  const recorded = await recordFix({ dir: b.dir, ...(args[1] === "--pr" ? { pr: Number(args[2]) } : { [args[1].slice(2)]: args[2] }) });
  out(recorded ? `Recorded ${args[2]} on the release stop: the watcher starts no other fix session while it is open.`
    : "No release stop is recorded: nothing to attach it to.");
  return recorded ? 0 : 1;
}

async function forgetCommand(b, out) {
  const { prs, to } = await forget({ dir: b.dir, now: b.now });
  out(prs.length ? `set aside ${prs.length} hand-off${prs.length === 1 ? "" : "s"} (${prs.map((pr) => `#${pr}`).join(", ")}) into ${to}` : "no hand-offs to set aside");
  return 0;
}

async function statusCommand(b, out) {
  const found = await records(b.dir);
  const pid = (await readFile(b.pidFile, "utf8").catch(() => "")).trim();
  const live = pid && MARKS[0].test(await b.argsOf(pid));
  out(`watcher: ${live ? `running (pid ${pid})` : "not running"}`);
  out(`log: ${b.log}`);
  const loopPid = (await readFile(b.loopPidFile, "utf8").catch(() => "")).trim();
  if (loopPid && LOOP_MARKS[0].test(await b.argsOf(loopPid))) {
    const [by, began] = (await readFile(versionPath(b.dir), "utf8").catch(() => "")).trim().split(" ");
    const current = await Promise.resolve().then(b.codeVersion).catch(() => undefined);
    out(`look loop: running (pid ${loopPid}) ${by !== loopPid || !began ? "on code of unknown version (it records none): restart the watcher"
      : began === current ? `on the checkout's code (${began})` : `on stale code: ${began}, while the checkout has ${current ?? "an unreadable version"}`}`);
  } else out("look loop: not running");
  for (const record of found) out(`PR #${record.pr}${record.project?.repo ? ` on ${record.project.repo}` : ""} ${record.increment}: handed ${record.handedAt}, ${record.fixes.length} fix sessions${record.fixing ? `, one running (pid ${record.fixing.pid})` : ""}`);
  if (!found.length) out("no hand-offs");
  return 0;
}

async function runCommand(b, say, dated) {
  const runner = await holdRunner({ pidFile: b.pidFile, pid: b.pid ?? process.pid, marks: MARKS, argsOf: b.argsOf });
  if (!runner.held) { say(`watcher ${runner.by} is running: not starting`); return 1; }
  for (;;) {
    const code = await b.loop();
    if (code === 1) { dated("watcher look loop would not start (another holds it): stopping"); return 1; }
    if (code === RESTART) continue;
    dated(`watcher look loop ended ${code}: starting it again in ${Math.round(b.intervalMs / 1000)} s`);
    await b.sleep(b.intervalMs);
  }
}

async function watchCommand(b, say, dated) {
  const loop = await holdRunner({ pidFile: b.loopPidFile, pid: b.pid ?? process.pid, marks: LOOP_MARKS, argsOf: b.argsOf });
  if (!loop.held) { say(`watcher look loop ${loop.by} is running: not starting`); return 1; }
  const version = () => Promise.resolve().then(b.codeVersion).catch(() => undefined);
  const began = await version();
  if (began) await writeFile(versionPath(b.dir), `${b.pid ?? process.pid} ${began}\n`);
  let releasesAt = 0, exemptionsAt = 0;
  const room = boxRoom({ engines: b.room, pace: b.pace, say: dated });
  for (;;) {
    const current = began && await version();
    if (current && current !== began) { dated(`dev loop code changed (${began} → ${current}): restarting`); return RESTART; }
    try { await adoptRequests({ ...b, say }); }
    catch (error) { dated(`reading the library's hand-overs failed: ${error.message.split("\n")[0]}`); }
    try { await watchOnce({ ...b, room, say }); }
    catch (error) { dated(`look failed: ${error.message.split("\n")[0]}`); }
    if (b.readReleases && b.now() - releasesAt >= RELEASE_EVERY_MS) {
      releasesAt = b.now();
      try { await watchReleases({ ...b, room, startFix: b.startReleaseFix, say }); }
      catch (error) { dated(`release look failed: ${error.message.split("\n")[0]}`); }
    }
    if (b.readExemptions && b.now() - exemptionsAt >= EXEMPTIONS_EVERY_MS) {
      exemptionsAt = b.now();
      try { await watchExemptions({ readExemptions: b.readExemptions, recorded: b.exemptionRecorded, record: b.recordExemption, say: dated }); }
      catch (error) { dated(`exemptions look failed: ${error.message.split("\n")[0]}`); }
    }
    await b.sleep(b.intervalMs);
  }
}

const USAGE = `usage: watch.mjs handover <pr> <increment> [--keep-open] [--repo <owner/name>] | hand <pr> <increment> [--session <id>] [--keep-open] [--repo <owner/name>] [--refused [--holder <session>]] | verdict <pr> ${VERDICTS.join("|")} --summary <text> | release-fix --pr <n> | --wait <increment> | --question <id> | forget | run | status`;

export async function main(args, box = {}) {
  const defaults = boxDefaults({ home: box.home, env: box.env, platform: box.platform, exec: box.exec });
  const b = { ...defaults, ...box };
  if (!box.readReleases && b.dir !== defaults.dir) b.readReleases = undefined;
  if (!box.readExemptions && b.dir !== defaults.dir) b.readExemptions = undefined;
  if (!box.ownerOf && b.dir !== defaults.dir) b.ownerOf = async () => undefined;
  if (!box.holds && b.dir !== defaults.dir) b.holds = async () => false;
  const out = b.out ?? console.log;
  const flags = { out, keepOpen: args.includes("--keep-open"), refused: args.includes("--refused"),
    named: args.includes("--repo") ? args[args.indexOf("--repo") + 1] ?? "" : undefined };
  if (flags.named !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(flags.named)) { out(`--repo takes a repository as <owner/name>, not "${flags.named}"`); return 2; }
  if (args[0] === "handover" && /^\d+$/.test(args[1] ?? "") && /^increment_\w+$/.test(args[2] ?? "")) return handoverCommand(args, b, box, flags);
  await mkdir(b.dir, { recursive: true });
  if (args[0] === "hand" && /^\d+$/.test(args[1] ?? "") && /^increment_\w+$/.test(args[2] ?? "")) return handCommand(args, b, flags);
  if (args[0] === "verdict" && /^\d+$/.test(args[1] ?? "")) return verdictCommand(args, b, out);
  if (args[0] === "release-fix" && /^--(pr|wait|question)$/.test(args[1] ?? "") && args[2]) return releaseFixCommand(args, b, out);
  if (args[0] === "forget") return forgetCommand(b, out);
  if (args[0] === "status") return statusCommand(b, out);
  if (args[0] !== "run" && args[0] !== "watch") { out(USAGE); return 2; }
  const say = b.say ?? ((line) => out(line));
  const dated = (message) => say(`${isoStamp(b.now())} ${message}`);
  return args[0] === "run" ? runCommand(b, say, dated) : watchCommand(b, say, dated);
}

if (startedDirectly(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
