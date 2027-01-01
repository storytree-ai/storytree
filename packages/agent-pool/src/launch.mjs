import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";

import { laneSettings } from "./engine.mjs";
import { blind, incrementBody, pickPlan, pickPool, planState, readOnly, surveyLibrary, surveyProjects, withLibrary } from "./feed.mjs";
import { codeVersion, composeBrief, countEngines, localBrief, ENGINE_SLOTS, fileStamp, holdRunner, isEngine, isoStamp, readProcesses, reserveSlot, runningLanes, withLockFile } from "./queue.mjs";
import { claimHistory, cloudCounts, cloudOverflow, cloudSecrets, readPlugins, routeSince, whyRefused } from "./cloud.mjs";
import { recordLaneExit, refusals, runLane as runEngineLane, sessionOf, SIGNALED, storytreeIn } from "./runner.mjs";
import { endLeftLane, endLeftLanes, laneRecord } from "./recovery.mjs";
import { readBoxPace } from "./pace.mjs";
import { policyRecord, policyStep, poolPolicyKinds } from "./policy.mjs";
import { poolConfig, readCap } from "./pool-config.mjs";
import { handedOff } from "./watch.mjs";
import { pnpmCommand } from "./pnpm.mjs";
import { startedDirectly } from "./started-directly.mjs";

const run = promisify(execFile);
export const LIVE_CONFIG = ["projects", "sessions"];

export const RESTART = 3;
export const PUSH_URL = "git@github.com:storytree-ai/storytree.git";
const stamp = (now) => isoStamp(now());
export const LEAVE = "SIGUSR2";
export const NOT_STARTED = "not started";
export const DISPATCHER = /launch\.mjs pool( |$)/;

export function whyNotStart(found, id) {
  const one = found.increments.find((increment) => increment.id === id);
  if (!one || one.status === "closed") return "it is closed";
  if (one.arcState !== "active") return `its arc is ${one.arcState}`;
  return pickPool(found, { max: 0 }).skipped.find((skip) => skip.id === id)?.why;
}

const SSH_PUSH = /^git@github\.com(-[\w.-]+)?:storytree-ai\/storytree(\.git)?$/;

const GITHUB_REMOTE = /^(?:git@github\.com(?:-[\w.-]+)?:|ssh:\/\/git@github\.com(?:-[\w.-]+)?\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

export const githubRepository = (url) => {
  const match = GITHUB_REMOTE.exec(String(url).trim());
  return match === null ? undefined : `${match[1]}/${match[2]}`;
};

export async function prepareCheckout({ repo, project = "storytree", platform = process.platform, pnpm = (args) => pnpmCommand(args, { platform }), exec = (command, args, options) => run(command, args, options) }) {
  await exec("git", ["fetch", "-q", "origin"], { cwd: repo });
  await exec("git", ["merge", "-q", "--ff-only", "origin/main"], { cwd: repo });
  const read = (key) => exec("git", ["config", "--get", key], { cwd: repo }).then(({ stdout }) => String(stdout).trim(), () => "");
  const pushUrl = await read("remote.origin.pushurl");
  if (project !== "storytree") {
    const url = await read("remote.origin.url");
    const own = githubRepository(url);
    const ssh = (one) => one.startsWith("git@") && githubRepository(one) === own;
    if (own && !ssh(pushUrl) && !(!pushUrl && ssh(url))) await exec("git", ["config", "remote.origin.pushurl", `git@github.com:${own}.git`], { cwd: repo });
    return;
  }
  if (!SSH_PUSH.test(pushUrl)) await exec("git", ["config", "remote.origin.pushurl", PUSH_URL], { cwd: repo });
  await exec(...pnpm(["install", "--frozen-lockfile", "--silent"]), { cwd: repo, maxBuffer: 64 * 1024 * 1024, ...(platform === "win32" ? { shell: true } : {}) });
}

export const checkoutLock = (path, platform = process.platform) => (fn) => (platform === "win32" ? withLockFile(path, fn) : withFlock(path, fn));

export async function startHold({ power, refusals }) {
  const line = await Promise.resolve().then(power).catch(() => "");
  if (String(line).trim() === "Offline") return { hold: "pause", windows: ["power"], reason: "on battery: a lane starts only while the machine is plugged in" };
  const refused = await refusals();
  if (refused.length) return { hold: "pause", windows: ["network"], reason: `offline: ${refused.join("; ")}` };
  return undefined;
}

export async function readPowerLine({ platform = process.platform, exec = (command, args, options) => run(command, args, options) } = {}) {
  if (platform !== "win32") return "";
  const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Import-Module ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1'); Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus"], { timeout: 30_000 });
  return String(stdout).trim();
}

export async function withFlock(path, fn) {
  const holder = spawn("flock", [path, "sh", "-c", "echo locked; read _"], { stdio: ["pipe", "pipe", "inherit"] });
  await new Promise((locked, failed) => {
    holder.stdout.once("data", locked);
    holder.once("error", failed);
    holder.once("exit", (code) => failed(new Error(`flock exited ${code}`)));
  });
  try { return await fn(); }
  finally { holder.stdin.end(); }
}

export async function laneOnce({ increment, project, brief, log, err, addDirs, repo, maxLanes, lock, count, slots, prepare, sleep, runLane, recheck, follow, leaving, track, keeping, now = Date.now, say }) {
  const dated = (message) => say(`${stamp(now)} ${message}`);
  let slot;
  await lock(async () => {
    if (leaving?.aborted) return;
    try { slot = await reserveSlot({ dir: slots, max: maxLanes, count, sleep: untilLeaving(sleep, leaving), onWait: (running) => dated(`waiting for a slot (${running} engines running) before ${increment}`) }); }
    catch (error) { if (leaving?.aborted) return; throw error; }
    try { await prepare(); }
    catch (error) { dated(`checkout update failed before ${increment} (${error.message.split("\n")[0]}); the lane runs on the checkout as it is`); }
  });
  if (!slot) return NOT_STARTED;
  try {
    const unfit = recheck && await Promise.resolve().then(recheck).catch((error) => `library unread before its start (${String(error.message).split("\n")[0]})`);
    const why = leaving?.aborted ? "the dispatcher is leaving" : unfit;
    if (why) { dated(`not starting ${increment}: ${why}`); return NOT_STARTED; }
    await writeFile(brief.path, brief.text);
    dated(`start ${increment}`);
    const record = follow ? keeping?.({ increment, project: project ?? "storytree", cwd: repo, log }) : undefined;
    const tracked = (facts) => { track?.(facts); record?.keep(facts); };
    let code;
    try { code = await runLane({ brief: brief.path, log, err, addDirs, cwd: repo, say, onSpawn: slot.release, leaving, track: tracked, ...(project ? { project } : {}), ...(follow ? { increment } : {}) }); }
    catch (error) { dated(`lane runner: ${error.message}; exit 75, which stops the dispatcher`); code = 75; }
    dated(`end ${increment} exit ${code}`);
    await record?.end(Boolean(leaving?.aborted) && [SIGNALED, 75].includes(code));
    return code;
  } finally { await slot.release(); }
}

const firstLine = (error) => String(error.message).split("\n")[0];

const untilLeaving = (sleep, leaving) => async (ms) => {
  await Promise.resolve(sleep(ms, { signal: leaving })).catch(() => {});
  if (leaving?.aborted) throw new Error("the dispatcher is leaving");
};

async function unfinished({ running, pids, engineRuns }) {
  const ids = [];
  for (const id of running.keys()) if (!await engineRuns(pids.get(id))) ids.push(id);
  return ids;
}

async function leaveLanes({ running, pids, engineRuns, changes, sleep, leaveMs, dated }) {
  const timer = new AbortController();
  let late = false;
  const bound = Promise.resolve(sleep(leaveMs, { signal: timer.signal })).catch(() => {}).then(() => { late = true; });
  for (;;) {
    const changed = changes();
    if (late || !(await unfinished({ running, pids, engineRuns })).length) break;
    await Promise.race([changed, bound]);
  }
  timer.abort();
  if (running.size) dated(`leaving ${[...running.keys()].join(", ")} to the next dispatcher`);
  return 0;
}

const abortOf = (signal) => new Promise((go) => { if (signal.aborted) go(); else signal.addEventListener("abort", () => go(), { once: true }); });

async function whileListening(serve) {
  const own = new AbortController();
  const leave = () => own.abort();
  process.on(LEAVE, leave);
  try { return await serve(own.signal); }
  finally { process.off(LEAVE, leave); }
}

function laneKeeper({ lanesDir, mine, dated, ...ending }) {
  return (facts) => {
    const name = `${facts.increment}-${randomUUID()}`;
    const keep = (more) => laneRecord({ lanesDir, name, facts: Object.assign(facts, more), dated });
    mine.add(name);
    keep();
    return { keep, end: async (requeued) => {
      if (requeued) await endLeftLane({ lanesDir, name, facts, why: "the dispatcher is leaving: requeued", dated, ...ending });
      else laneRecord({ lanesDir, name, dated });
      mine.delete(name);
    } };
  };
}

function laneEndings(b, dated) {
  const mine = new Set();
  const engineRuns = async (pid) => Boolean(pid) && b.argsOf(pid, { strict: true }).then(isEngine, () => true);
  const ending = { lanesDir: b.lanesDir, mine, dated, sessionOf, storytreeFor: b.storytreeFor, exited: b.exited };
  return { engineRuns, keeping: laneKeeper(ending), tidy: () => endLeftLanes({ ...ending, engineRuns }) };
}

function armChange(pool) {
  pool.change = new Promise((go) => { pool.changed = go; });
}

function wakePool(pool) {
  pool.changed();
  armChange(pool);
}

async function watchCode({ codeVersion, refresh, pool, dated }) {
  const version = () => Promise.resolve().then(codeVersion).catch(() => undefined);
  const began = await version();
  const codeChanged = async () => {
    const current = began && await version();
    if (!current || current === began) return false;
    pool.ending ??= { code: RESTART, message: `dev loop code changed (${began} → ${current}): restarting` };
    return true;
  };
  const freshen = async () => {
    if (!began || pool.starting.size) return false;
    try { await refresh(); }
    catch (error) { dated(`checkout update failed (${firstLine(error)})`); }
    return codeChanged();
  };
  return { codeChanged, freshen };
}

function starter({ pool, launch, now, dated }) {
  return (one) => {
    if (one.plan) pool.planning = one.id;
    else pool.attempts.set(one.id, { at: now() });
    pool.starting.add(one.id);
    const track = (facts) => {
      if ("pid" in facts) pool.pids.set(one.id, facts.pid);
      if (pool.leaving.aborted) wakePool(pool);
    };
    pool.running.set(one.id, (async () => {
      try {
        const code = await launch(one, { engineUp: () => pool.starting.delete(one.id), track });
        if (code === NOT_STARTED) pool.attempts.delete(one.id);
        if (code === SIGNALED) { pool.attempts.delete(one.id); dated(`stopped by a signal: requeued ${one.id}`); }
        if (code === 75) pool.ending ??= { code: 75, message: `pool stopped: engine failing at once on ${one.id}` };
      } catch (error) { pool.ending ??= { error }; }
      finally { if (pool.planning === one.id) pool.planning = undefined; pool.starting.delete(one.id); pool.running.delete(one.id); pool.pids.delete(one.id); wakePool(pool); }
    })());
  };
}

function pacer({ pace, dated }) {
  let paceKey = "clear";
  return async () => {
    let held, key, line;
    try { held = await pace(); }
    catch (error) { key = "unread"; line = `box readings unread (${firstLine(error)}): dispatching as usual`; }
    if (held) { key = `${held.hold} ${held.windows}`; line = `holding back dispatch: ${held.reason}`; }
    else if (!key) { key = "clear"; line = "box clear: dispatching up to the cap"; }
    if (key !== paceKey) { paceKey = key; dated(line); }
    return held;
  };
}

function spiller({ cloud, cloudLive, machineOnly, idleMs, now, survey, lanes, pool, dated }) {
  let spilled = -Infinity;
  const wanted = () => cloud.wants().catch(() => false);
  const followed = async () => (await cloud.watching?.().catch(() => []))?.length > 0;
  return async () => {
    if (!cloud || machineOnly || now() - spilled < idleMs || !(await wanted() || await followed())) return;
    spilled = now();
    try {
      const found = await survey();
      await cloudLive(found);
      if (!await wanted()) return;
      const running = [...new Set([...pool.running.keys(), ...await lanes().catch(() => [])])];
      if (!pool.leaving.aborted) await cloud.overflow(found, { attempts: pool.attempts, running, leaving: pool.leaving });
    } catch (error) { dated(`cloud overflow skipped (${firstLine(error)})`); }
  };
}

async function pauseFor({ pool, sleep, ms }) {
  const look = new AbortController();
  await Promise.race([pool.change, pool.left, Promise.resolve(sleep(ms, { signal: look.signal })).catch(() => {})]);
  look.abort();
}

function noteRefusals({ pool, dated }) {
  for (const [id, attempt] of pool.attempts) {
    if (attempt.refusedBy && pool.refused.get(id) !== attempt.refusedBy) { pool.refused.set(id, attempt.refusedBy); dated(`refused ${id}: claimed by live session ${attempt.refusedBy}; retried once that claim clears`); }
  }
}

function idler({ pool, plans, machineOnly, now, dated, start, pause, freshen, pollMs, idleMs }) {
  return async ({ found, free, skipped }) => {
    const arc = pool.planning || machineOnly ? undefined : pickPlan(found, { planned: pool.planned, now: now() });
    if (arc) {
      pool.planned.set(arc.id, arc.state);
      try { await plans.save(pool.planned); }
      catch (error) { dated(`planned arcs not saved (${firstLine(error)}); a restart may plan ${arc.id} again`); }
      dated(`nothing ready: planning ${arc.id} (${arc.title})`);
      start({ id: arc.id, title: arc.title, plan: true, ...(arc.project ? { project: arc.project } : {}) });
      await pause(pollMs);
      return;
    }
    if (await freshen()) return;
    dated(`nothing ready for ${free} free slot${free === 1 ? "" : "s"} (${skipped.length} skipped); looking again in ${Math.round(idleMs / 60_000)} min`);
    await pause(idleMs);
  };
}

async function finishPool({ pool, stopFile, dated }) {
  const last = pool.ending ?? { code: 0, message: `stopped by ${stopFile.split(/[\\/]/).pop()}` };
  await Promise.race([Promise.all(pool.running.values()), pool.left]);
  if (pool.leaving.aborted) return pool.leave();
  if (last.error) throw last.error;
  dated(last.message);
  return last.code;
}

export async function runPool({ survey, maxLanes, count, launch, stopFile, lanes = async () => [], exists = async (path) => existsSync(path),
  plans = { load: async () => new Map(), save: async () => {} }, codeVersion = async () => undefined, refresh = async () => {}, pace = async () => undefined,
  sleep = (ms, options) => wait(ms, undefined, options), intervalMs = 15 * 60_000, idleMs = 2 * 60_000, pollMs = 60_000, now = Date.now, say = console.log, machineOnly = false, cloud, policy = async () => {},
  leaving = new AbortController().signal, leaveMs = 180_000, engineRuns = async () => false, tidy = async () => {} }) {
  const dated = (message) => say(`${stamp(now)} ${message}`);
  const pool = { attempts: new Map(), running: new Map(), starting: new Set(), refused: new Map(), pids: new Map(), leaving, left: abortOf(leaving), planned: await plans.load() };
  pool.leave = () => leaveLanes({ running: pool.running, pids: pool.pids, engineRuns, changes: () => pool.change, sleep, leaveMs, dated });
  armChange(pool);
  const { codeChanged, freshen } = await watchCode({ codeVersion, refresh, pool, dated });
  const start = starter({ pool, launch, now, dated });
  const paced = pacer({ pace, dated });
  const cloudLive = async (found) => (cloud ? cloud.live(found).catch((error) => { dated(`cloud lanes unread (${firstLine(error)})`); return []; }) : []);
  const spill = spiller({ cloud, cloudLive, machineOnly, idleMs, now, survey, lanes, pool, dated });
  const pause = (ms) => pauseFor({ pool, sleep, ms });
  const idle = idler({ pool, plans, machineOnly, now, dated, start, pause, freshen, pollMs, idleMs });
  let unreachable = false;
  for (;;) {
    if (leaving.aborted) return pool.leave();
    if (!pool.ending) await codeChanged();
    if (pool.ending || await exists(stopFile)) return finishPool({ pool, stopFile, dated });
    try { await policy(); unreachable = false; }
    catch (error) {
      if (!unreachable) dated(`pool stopped: the library cannot be reached (${firstLine(error)}); dispatching nothing until it answers (ADR-1455 D2)`);
      unreachable = true;
      await pause(pollMs);
      continue;
    }
    await tidy();
    const cap = await maxLanes();
    let free = cap - await count() - pool.starting.size;
    if (free > 0 && await paced()) free = 0;
    if (free <= 0) { await spill(); noteRefusals({ pool, dated }); await pause(pollMs); continue; }
    if (await codeChanged()) continue;
    let found;
    try { found = await survey(); }
    catch (error) {
      dated(`library survey failed (${firstLine(error)}); looking again in ${Math.round(intervalMs / 60_000)} min`);
      if (await freshen()) continue;
      await pause(intervalMs);
      continue;
    }
    const { picks, skipped } = pickPool(found, { attempts: pool.attempts, running: [...new Set([...pool.running.keys(), ...await lanes().catch(() => []), ...await cloudLive(found)])], max: free, machineOnly });
    if (leaving.aborted) continue;
    noteRefusals({ pool, dated });
    if (!picks.length) { await idle({ found, free, skipped }); continue; }
    for (const one of picks) start(one);
    await pause(pollMs);
  }
}

const RULE_FILES = {
  "pool-brief.md": new URL("./pool-brief.md", import.meta.url),
  "pool-brief-plan.md": new URL("./pool-brief-plan.md", import.meta.url),
  "pool-brief-project.md": new URL("./pool-brief-project.md", import.meta.url),
  "pool-brief-project-plan.md": new URL("./pool-brief-project-plan.md", import.meta.url),
  "pool-brief-project-read-only.md": new URL("./pool-brief-project-read-only.md", import.meta.url),
  "pool-brief-read-only.md": new URL("./pool-brief-read-only.md", import.meta.url),
};

async function rulesFile(name, briefsDir) {
  if (briefsDir) {
    const own = await readFile(join(briefsDir, name), "utf8").catch((error) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (own !== undefined) return own;
  }
  return readFile(RULE_FILES[name], "utf8");
}

export async function planRules(briefsDir) {
  return rulesFile("pool-brief-plan.md", briefsDir);
}

export async function poolRules(body, briefsDir) {
  return rulesFile(readOnly(body) || blind(body) ? "pool-brief-read-only.md" : "pool-brief.md", briefsDir);
}

export async function projectReadOnlyRules({ name }, briefsDir) {
  return (await rulesFile("pool-brief-project-read-only.md", briefsDir)).replaceAll("{project}", () => name);
}

export async function projectPlanRules({ name }, briefsDir) {
  return (await rulesFile("pool-brief-project-plan.md", briefsDir)).replaceAll("{project}", () => name);
}

export async function projectRules({ name, checks = [], review }, briefsDir) {
  const lines = checks.length ? checks.map((check) => `  - \`${check}\``).join("\n")
    : `  - This project's entry in the pool's configuration names no checks of its own: run the checks its CI runs, as its CI runs them, and say in your report which you ran.`;
  return (await rulesFile("pool-brief-project.md", briefsDir)).replaceAll("{project}", () => name).replaceAll("{checks}", () => lines)
    .replaceAll("{review}", () => review ?? "This project's entry in the pool's configuration names no review of its own: its checks above and its CI are the check, and your report says no review ran.");
}

const windows = process.platform === "win32";

async function processes() {
  return readProcesses({ run });
}

export async function argsOf(pid, { strict = false, windows: onWindows = windows, processes: list = processes } = {}) {
  const read = onWindows
    ? list().then((table) => table.split("\n").find((row) => row.startsWith(`${pid} `))?.replace(/^\d+ \d+ /, "") ?? "")
    : readFile(`/proc/${pid}/cmdline`, "utf8").then((text) => text.split("\0").join(" ").trim(), (error) => { if (error.code === "ENOENT") return ""; throw error; });
  return strict ? read : read.catch(() => "");
}

export function mainCheckout(checkout) {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return basename(common) === ".git" ? resolve(dirname(common)) : checkout;
  } catch { return checkout; }
}

function boxDefaults({ home = homedir(), env = process.env } = {}) {
  const config = poolConfig({ home, env });
  const { lanesDir, checkout: repo, addDirs } = config;
  const fresh = () => { try { return poolConfig({ home, env }); } catch { return config; } };
  const { sessionsDir, stopAt } = laneSettings({ home, env, config });
  const laneRepo = mainCheckout(repo);
  return {
    lanesDir, repo, laneRepo, addDirs, sessionsDir, stopAt, machineOnly: config.machineOnly, cloudConfig: config.cloud, secretsFile: join(home, ".storytree", "secrets.json"), briefPaths: { checkout: laneRepo, lanes: lanesDir }, briefsDir: config.briefsDir,
    configFile: config.file, machine: config.machine ?? hostname(), projects: () => poolConfig({ home, env }).projects,
    maxLanes: () => readCap({ lanesDir, sessions: fresh().sessions }),
    count: async () => countEngines(await processes()),
    lanes: async () => runningLanes(await processes()),
    power: () => readPowerLine(), refusals: (cwd = repo) => refusals({ cwd, env }), kill: (pid) => process.kill(pid),
    lock: checkoutLock(join(lanesDir, "night-checkout.lock")),
    prepare: (checkout = repo, project) => prepareCheckout({ repo: checkout, project }),
    sleep: (ms, options) => wait(ms, undefined, options), argsOf, runLane: runEngineLane, exited: recordLaneExit, storytreeFor: (project, cwd) => storytreeIn({ project, cwd, env }), survey: surveyLibrary, body: (one) => incrementBody(one.id, one.project), now: Date.now,
  };
}

async function ready(b, project, { drained }) {
  const projects = project ? [project] : b.projects().map((one) => one.name);
  const found = withHandOffs(await surveyProjects(projects, b.survey, { closedTitles: drained }), await handedOff(join(b.lanesDir, "watch")));
  const { picks } = pickPool(found, { max: Infinity, now: b.now() });
  const work = picks.map((one) => ({ id: one.id, title: one.title, ...(one.priority === undefined ? {} : { priority: one.priority }),
    ...(projects.length > 1 ? { project: one.project } : {}) }));
  const plans = [], offered = new Map();
  for (let arc = pickPlan(found, { planned: offered, now: b.now() }); arc; arc = pickPlan(found, { planned: offered, now: b.now() })) {
    offered.set(arc.id, arc.state);
    plans.push({ id: arc.id, title: arc.title, state: arc.state });
  }
  if (drained) for (const arc of (found.arcs ?? []).filter((one) => one.state === "closed" && !one.openQuestions)) plans.push({ id: arc.id, title: arc.title, state: planState(found, arc.id) });
  (b.out ?? console.log)(JSON.stringify({ running: await b.count(), cap: await b.maxLanes(), lanesDir: b.lanesDir, ready: work, plans }));
  return 0;
}

export async function main(args, box = {}) {
  const b = { ...boxDefaults({ home: box.home, env: box.env }), ...box };
  if (args[0] === "slots") {
    (b.out ?? console.log)(`${await b.count()} engines running, cap ${await b.maxLanes()}`);
    return 0;
  }
  if (args[0] === "pool") return b.leaving ? pool(b, b.leaving) : whileListening((leaving) => pool(b, leaving));
  if (args[0] === "ready") return ready(b, args[1], { drained: args.includes("--drained") });
  if (args[0] === "probe") return probe(b, args[1] ?? process.cwd());
  if (args[0] === "stop") return stop(b);
  if (args[0] === "cloud") return cloudReadout(b);
  (b.out ?? console.error)("usage: launch.mjs pool | slots | ready [project] [--drained] | probe [checkout] | stop | cloud");
  return 2;
}

async function probe(b, checkout) {
  const out = b.out ?? console.log;
  const refused = await b.refusals(checkout);
  for (const one of refused) out(`refused: ${one}`);
  if (!refused.length) out(`the library and GitHub answer from ${checkout}`);
  return refused.length ? 1 : 0;
}

async function cloudReadout(b) {
  const out = b.out ?? console.log;
  const ledger = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8").catch(() => "{}") || "{}");
  const config = b.cloudConfig ?? { enabled: false, cap: 2 };
  const refused = whyRefused(config);
  out(`cloud overflow ${config.enabled ? `on, cap ${config.cap}${refused ? `, refused: ${refused}` : ""}` : "off"}`);
  out(cloudCounts(ledger));
  for (const lane of ledger.lanes ?? []) out(`  ${lane.increment}  ${lane.state}  fired ${lane.at}  ${lane.url ?? lane.session}${lane.why ? `  (${lane.why})` : ""}`);
  return 0;
}

async function stop(b) {
  const out = b.out ?? console.log;
  const pid = (await readFile(join(b.lanesDir, "pool.pid"), "utf8").catch(() => "")).trim();
  if (!pid || !DISPATCHER.test(await b.argsOf(pid))) { out("no dispatcher is running"); return 0; }
  b.kill(Number(pid));
  out(`stopped dispatcher ${pid}`);
  return 0;
}

export function withHandOffs(found, handed) {
  const waitsFor = { ...found.holds.waitsFor };
  for (const { increment, note } of handed) waitsFor[increment] = [...(waitsFor[increment] ?? []), { releaser: "event", note, holds: true }];
  return { ...found, holds: { ...found.holds, waitsFor } };
}

export function planFile(path) {
  return {
    load: async () => new Map(Object.entries(JSON.parse(await readFile(path, "utf8").catch(() => "{}") || "{}"))),
    save: (planned) => writeFile(path, `${JSON.stringify(Object.fromEntries(planned), null, 2)}\n`),
  };
}

async function pool(b, leaving) {
  const L = b.lanesDir;
  const say = b.say ?? ((line) => appendFileSync(join(L, "pool.status"), `${line}\n`));
  const dated = (message) => say(`${stamp(b.now)} ${message}`);
  const runner = await holdRunner({ pidFile: join(L, "pool.pid"), pid: b.pid ?? process.pid, marks: [DISPATCHER], argsOf: b.argsOf });
  if (!runner.held) { dated(`dispatcher ${runner.by} is running: not starting`); return 1; }
  dated("dispatcher started");
  const bodyOf = async (one) => one.body ?? await b.body(one);
  const cloud = b.cloud ?? cloudOverflow({ config: b.cloudConfig ?? { enabled: false, cap: 2 }, secrets: () => cloudSecrets(b.secretsFile), file: join(L, "pool-cloud.json"), now: b.now, say: dated, body: bodyOf,
    plugins: b.plugins ?? ((one) => withLibrary(one.project ?? "storytree", (library) => readPlugins(library, one.id))),
    preps: b.preps ?? (async () => (await import("@storytree/arc-surface/question-prep")).liveCloudPreps(join(L, "question-prep"))),
    history: b.history ?? (async (lane) => {
      const { openActivityLog } = await import("@storytree/session-management");
      return withLibrary(lane.project ?? "storytree", async (_library, storytree) => claimHistory(await openActivityLog(storytree), lane.project ?? "storytree", lane.increment, lane.at));
    }),
    route: b.route ?? ((since) => routeSince(since, async (args) => (await run("journalctl", args, { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })).stdout)),
    beats: b.beats ?? (async (lane) => {
      const { openActivityLog } = await import("@storytree/session-management");
      return withLibrary(lane.project ?? "storytree", async (_library, storytree) => (await (await openActivityLog(storytree)).beats.ofIncrements(lane.project ?? "storytree", [lane.increment])).get(lane.increment));
    }) });
  let projects = b.projects();
  const survey = async () => {
    projects = b.projects();
    const also = cloud.watching ? await cloud.watching().catch(() => []) : [];
    return withHandOffs(await surveyProjects(projects.map((one) => one.name), b.survey, { also }), await handedOff(join(L, "watch")));
  };
  const checkoutOf = (name) => { const own = projects.find((one) => one.name === name)?.checkout; return own && mainCheckout(own); };
  const { engineRuns, keeping, tidy } = laneEndings(b, dated);
  const code = await runPool({
    leaving, leaveMs: b.leaveMs, engineRuns, tidy,
    survey, maxLanes: b.maxLanes, count: b.count, lanes: b.lanes, machineOnly: b.machineOnly, stopFile: join(L, "pool-stop"),
    cloud, plans: planFile(join(L, "pool-planned.json")), sleep: b.sleep, now: b.now, say,
    policy: b.policy ?? policyStep({ read: async () => { (await import("@storytree/library")).useStoryKinds(poolPolicyKinds); return withLibrary("storytree", (library) => policyRecord(library, b.machine)); }, file: b.configFile, lanesDir: L }),
    pace: async () => (b.machineOnly ? await startHold({ power: b.power, refusals: () => b.refusals() }) : undefined) ?? (b.pace ?? readBoxPace)(),
    codeVersion: b.codeVersion ?? (() => codeVersion({ repo: b.repo, config: b.configFile, live: LIVE_CONFIG })),
    refresh: () => b.lock(b.prepare),
    launch: async (one, { engineUp, track }) => {
      const at = fileStamp(b.now());
      const other = one.project && one.project !== "storytree" && projects.find((p) => p.name === one.project);
      let body = "";
      if (!one.plan) {
        try { body = await bodyOf(one); }
        catch (error) { dated(`${one.id} not started: its body is unread (${String(error.message).split("\n")[0]}); the next survey offers it again`); return NOT_STARTED; }
      }
      const looks = !one.plan && (readOnly(body) || blind(body));
      const role = !one.plan && blind(body) ? ` You are a blind reviewer: follow ${other ? "this brief's blind rules" : ".claude/agents/blind-reviewer.md"} (ADR-0950).` : "";
      const rules = one.plan ? () => (other ? projectPlanRules(other, b.briefsDir) : planRules(b.briefsDir))
        : !other ? () => (b.rules ?? poolRules)(body, b.briefsDir)
        : looks ? () => projectReadOnlyRules(other, b.briefsDir) : () => projectRules(other, b.briefsDir);
      const brief = one.plan
        ? { title: `Planning lane: ${one.id}`, intro: `Your arc: ${one.id} (${one.title}).`, notes: "", common: await rules() }
        : { title: `Pool lane: ${one.id}`, intro: `Your increment: ${one.id}.${role}${!other && b.briefPaths?.lanes ? ` Your lanes folder: ${b.briefPaths.lanes}.` : ""}`,
          notes: await readFile(join(L, `pool-notes-${one.id}.md`), "utf8").catch(() => ""), common: await rules() };
      const checkout = checkoutOf(one.project);
      return laneOnce({
        increment: one.id, project: one.project, addDirs: b.addDirs, repo: checkout ?? b.laneRepo ?? b.repo, maxLanes: b.maxLanes, lock: b.lock, count: b.count, slots: join(L, ENGINE_SLOTS),
        prepare: checkout ? () => b.prepare(checkout, one.project) : () => b.prepare(),
        sleep: b.sleep, runLane: b.runLane, now: b.now, follow: !one.plan, leaving, track, keeping,
        ...(one.plan ? {} : { recheck: async () => whyNotStart(await survey(), one.id) }),
        say: (line) => { if (/^\S+ engine \w+ /.test(line) && !/ exit -?\d+$/.test(line)) engineUp(); say(line); },
        log: join(L, `pool-${one.id}-${at}.log`), err: join(L, `pool-${one.id}-${at}.err`),
        brief: { path: join(L, `pool-${one.id}-brief.md`), text: localBrief(composeBrief(brief), checkout ? { ...b.briefPaths, checkout, pool: b.briefPaths?.checkout } : b.briefPaths) },
      });
    },
  });
  dated("dispatcher ended");
  return code;
}

if (startedDirectly(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    if (process.argv[2] === "pool") process.exit(code);
    process.exitCode = code;
  });
}
