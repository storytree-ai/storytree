import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { policyRecord, policyStep, poolPolicyKinds } from "@storytree/agent-pool/kinds";

import { kimiHold, laneSettings } from "./engine.mjs";
import { blind, contextBrief, POOL_SESSION, incrementBody, laneContext, pickPlan, pickPool, planState, readOnly, surveyLibrary, surveyProjects, withLibrary } from "./feed.mjs";
import { codeVersion, composeBrief, countEngines, localBrief, holdRunner, isEngine, planRules, poolRules, processTable, projectPlanRules, projectReadOnlyRules, projectRules, reserveSlot, runningLanes, withLockFile, WINDOWS_PROCESSES } from "./queue.mjs";
export { planRules, poolRules };
import { claimHistory, cloudCounts, cloudOverflow, cloudSecrets, readPlugins, routeSince, whyRefused } from "./cloud.mjs";
import { pacedCollect, recordReport, reportBucket } from "./lane-reports.mjs";
import { CLAIM_REFUSED, RATE_LIMITED, recordLaneExit, refusals, runLane as runEngineLane, sessionName, sessionOf, SIGNALED, storytreeIn } from "./runner.mjs";
import { endLeftLane, endLeftLanes, laneRecord } from "./recovery.mjs";
import { capacityOf, describeReading, readBoxReading, roomOf } from "./pace.mjs";
import { FACTORY, poolConfig, readCap } from "./pool-config.mjs";
import { describeTestLine, heldNote, readTestLine, testLineGate } from "./test-line.mjs";
import { handedOff } from "./watch.mjs";

const run = promisify(execFile);
export const LIVE_CONFIG = ["projects", "sessions"];

export const RESTART = 3;
export const PUSH_URL = "git@github.com:storytree-ai/storytree.git";
const stamp = (now) => new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z");
export const LEAVE = "SIGUSR2";
export const NOT_STARTED = "not started";
export const DISPATCHER = /launch\.mjs pool( |$)/;

export function whyNotStart(found, id) {
  const one = found.increments.find((increment) => increment.id === id);
  if (!one || one.status === "closed") return "it is closed";
  if (one.arcState !== "active") return `its arc is ${one.arcState}`;
  return pickPool(found, { max: 0 }).skipped.find((skip) => skip.id === id)?.why;
}

async function recheckStart(testLine, one, survey) {
  const line = await testLine?.();
  if (line?.holds) return describeTestLine(line);
  return one.plan ? undefined : whyNotStart(await survey(), one.id);
}

const SSH_PUSH = /^git@github\.com(-[\w.-]+)?:storytree-ai\/storytree(\.git)?$/;

const GITHUB_REMOTE = /^(?:git@github\.com(?:-[\w.-]+)?:|ssh:\/\/git@github\.com(?:-[\w.-]+)?\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

export const githubRepository = (url) => {
  const found = GITHUB_REMOTE.exec(String(url).trim());
  return found === null ? undefined : `${found[1]}/${found[2]}`;
};

export async function prepareCheckout({ repo, project = "storytree", platform = process.platform, exec = (command, args, options) => run(command, args, options) }) {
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
  await exec("pnpm", ["install", "--frozen-lockfile", "--silent"], { cwd: repo, maxBuffer: 64 * 1024 * 1024, ...(platform === "win32" ? { shell: true } : {}) });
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

export async function laneOnce({ increment, project, brief, log, err, addDirs, repo, maxLanes, lock, count, reading, reserve, leases, slotKey, prepare, sleep, runLane, recheck, follow, lane, engine, leaving, track, keeping, now = Date.now, say }) {
  const dated = (message) => say(`${stamp(now)} ${message}`);
  let slot;
  await lock(async () => {
    if (leaving?.aborted) return;
    let seen = "";
    const max = async () => { const capacity = await maxLanes(); seen = reading ? describeReading(await reading(), reserve) : ""; return capacity; };
    try { slot = await reserveSlot({ leases, key: slotKey, max, count, sleep: untilLeaving(sleep, leaving), reason: `the pool's lane for ${increment}`, onWait: (running) => dated(`waiting for room (${running} engines running${seen ? `; ${seen}` : ""}) before ${increment}`) }); }
    catch (error) { dated(`not starting ${increment}: ${String(error.message).split("\n")[0]}`); return; }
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
    try { code = await runLane({ brief: brief.path, log, err, addDirs, cwd: repo, say, onSpawn: slot.release, leaving, track: tracked, ...(project ? { project } : {}), ...(follow ? { increment } : {}), ...(lane ? { lane } : {}), ...(engine ? { engine } : {}) }); }
    catch (error) { dated(`lane runner: ${error.message}; exit 75, which stops the dispatcher`); code = 75; }
    dated(`end ${increment} exit ${code}`);
    await record?.end(Boolean(leaving?.aborted) && [SIGNALED, 75, CLAIM_REFUSED, RATE_LIMITED].includes(code));
    return code === CLAIM_REFUSED ? NOT_STARTED : code;
  } finally { await slot.release(); }
}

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

function policyGate(policy, dated) {
  let unreachable = false;
  return async () => {
    try { await policy(); unreachable = false; }
    catch (error) {
      if (!unreachable) dated(`pool stopped: the library cannot be reached (${String(error.message).split("\n")[0]}); dispatching nothing until it answers (ADR-1455 D2)`);
      unreachable = true;
      throw error;
    }
  };
}

function pacer({ room, pace, dated }) {
  let paceKey = "clear";
  return async (engines, startable) => {
    let held, key, line, said;
    try {
      const look = await room();
      said = look?.said;
      if (look && look.room < 1) held = { hold: "pause", windows: ["room"], reason: `${engines} engines running; ${look.said}` };
      else if (startable) held = await pace();
      else return undefined;
    } catch (error) { key = "unread"; line = `box readings unread (${String(error.message).split("\n")[0]}): dispatching as usual`; }
    if (held) { key = `${held.hold} ${held.windows}`; line = `holding back dispatch: ${held.reason}`; }
    else if (!key) { key = "clear"; line = said ? `room open: ${said}` : "dispatching up to the cap"; }
    if (key !== paceKey) { paceKey = key; dated(line); }
    return held;
  };
}

function readingReporter(looked, dated) {
  let reported;
  return async (reading) => {
    const key = JSON.stringify(reading);
    if (key === reported) return;
    try { await looked(reading); reported = key; }
    catch (error) { dated(`pool reading not recorded (${String(error?.message).split("\n")[0]})`); }
  };
}

export async function runPool({ survey, maxLanes, count, launch, stopFile, lanes = async () => [], exists = async (path) => existsSync(path),
  plans = { load: async () => new Map(), save: async () => {} }, codeVersion = async () => undefined, refresh = async () => {}, pace = async () => undefined, room = async () => undefined,
  sleep = (ms, options) => wait(ms, undefined, options), intervalMs = 15 * 60_000, idleMs = 2 * 60_000, pollMs = 60_000, now = Date.now, say = console.log, machineOnly = false, cloud, alwaysOn = () => undefined, policy = async () => {}, looked = async () => {}, testLine = async () => undefined,
  leaving = new AbortController().signal, leaveMs = 180_000, engineRuns = async () => false, tidy = async () => {} }) {
  const dated = (message) => say(`${stamp(now)} ${message}`);
  const checkPolicy = policyGate(policy, dated);
  const attempts = new Map(), running = new Map(), starting = new Set(), refused = new Map(), engineOf = new Map(), pids = new Map();
  const planned = await plans.load();
  let ending, planning, changed, change = new Promise((go) => { changed = go; });
  const wake = () => { changed(); change = new Promise((go) => { changed = go; }); };
  const left = abortOf(leaving);
  const leave = () => leaveLanes({ running, pids, engineRuns, changes: () => change, sleep, leaveMs, dated });
  const version = () => Promise.resolve().then(codeVersion).catch(() => undefined);
  const began = await version();
  const codeChanged = async () => {
    const current = began && await version();
    if (!current || current === began) return false;
    ending ??= { code: RESTART, message: `dev loop code changed (${began} → ${current}): restarting` };
    return true;
  };
  const freshen = async () => {
    if (!began || starting.size) return false;
    try { await refresh(); }
    catch (error) { dated(`checkout update failed (${String(error.message).split("\n")[0]})`); }
    return codeChanged();
  };
  const start = (one) => {
    if (one.plan) planning = one.id;
    else attempts.set(one.id, { at: now() });
    starting.add(one.id);
    const on = alwaysOn();
    const engine = on && [...engineOf.values()].filter((name) => name === on.engine).length < on.lanes ? on.engine : undefined;
    engineOf.set(one.id, engine);
    const track = (facts) => {
      if ("pid" in facts) pids.set(one.id, facts.pid);
      if (leaving.aborted) wake();
    };
    running.set(one.id, (async () => {
      try {
        const code = await launch(one, { engineUp: () => starting.delete(one.id), track, engine, onEngine: (name) => engineOf.set(one.id, name), recheckSurvey: async () => { await checkPolicy(); return survey(); } });
        if (code === NOT_STARTED || code === RATE_LIMITED) attempts.delete(one.id);
        if (code === NOT_STARTED && one.plan) await rememberPlan({ plans, planned, arc: one.id, dated });
        if (code === SIGNALED) { attempts.delete(one.id); dated(`stopped by a signal: requeued ${one.id}`); }
        if (code === 75) ending ??= { code: 75, message: `pool stopped: engine failing at once on ${one.id}` };
      } catch (error) { ending ??= { error }; }
      finally { if (planning === one.id) planning = undefined; starting.delete(one.id); running.delete(one.id); engineOf.delete(one.id); pids.delete(one.id); wake(); }
    })());
  };
  const paced = pacer({ room, pace, dated });
  const lined = testLineGate(testLine, dated);
  const cloudLive = async (found) => (cloud ? cloud.live(found).catch((error) => { dated(`cloud lanes unread (${String(error.message).split("\n")[0]})`); return []; }) : []);
  const collect = pacedCollect(machineOnly ? undefined : cloud, { now, say: dated });
  const taken = async (more = []) => [...new Set([...running.keys(), ...await lanes().catch(() => []), ...more])];
  const readyCount = (found, held) => pickPool(found, { attempts, running: held, max: Infinity, machineOnly }).picks.length;
  let spilled = -Infinity;
  const spill = async (surveyed) => {
    if (!cloud || machineOnly || now() - spilled < idleMs || !await cloud.wants().catch(() => false)) return;
    spilled = now();
    try {
      const found = surveyed ?? await survey();
      const held = await taken();
      if (!leaving.aborted) await cloud.overflow(found, { attempts, running: held, leaving });
    } catch (error) { dated(`cloud overflow skipped (${String(error.message).split("\n")[0]})`); }
  };
  const noteRefusals = () => {
    for (const [id, attempt] of attempts) {
      if (attempt.refusedBy && refused.get(id) !== attempt.refusedBy) { refused.set(id, attempt.refusedBy); dated(`refused ${id}: claimed by live session ${attempt.refusedBy}; retried once that claim clears`); }
    }
  };
  const report = readingReporter(looked, dated);
  const pause = async (ms) => {
    const look = new AbortController();
    await Promise.race([change, left, Promise.resolve(sleep(ms, { signal: look.signal })).catch(() => {})]);
    look.abort();
  };
  for (;;) {
    if (leaving.aborted) return leave();
    if (!ending) await codeChanged();
    if (ending || await exists(stopFile)) {
      const last = ending ?? { code: 0, message: `stopped by ${stopFile.split(/[\\/]/).pop()}` };
      await Promise.race([Promise.all(running.values()), left]);
      if (leaving.aborted) continue;
      if (last.error) throw last.error;
      dated(last.message);
      return last.code;
    }
    try { await checkPolicy(); }
    catch {
      await pause(pollMs);
      continue;
    }
    await tidy();
    const cap = await maxLanes();
    const engines = await count();
    let free = cap - engines - starting.size;
    if ([await lined(), await paced(engines, free > 0)].some(Boolean)) free = 0;
    if (free <= 0) {
      let full;
      try { full = await survey(); await cloudLive(full); } catch {}
      if (full) await collect();
      await spill(full);
      if (full) await report({ ready: readyCount(full, await taken(cloud?.watching ? await cloud.watching().catch(() => []) : [])), free: 0 });
      noteRefusals();
      await pause(pollMs);
      continue;
    }
    if (await codeChanged()) continue;
    let found;
    try { found = await survey(); }
    catch (error) {
      dated(`library survey failed (${String(error.message).split("\n")[0]}); looking again in ${Math.round(intervalMs / 60_000)} min`);
      if (await freshen()) continue;
      await pause(intervalMs);
      continue;
    }
    const live = await taken(await cloudLive(found));
    await collect();
    const { picks, skipped } = pickPool(found, { attempts, running: live, max: free, machineOnly });
    await report({ ready: readyCount(found, live), free });
    if (leaving.aborted) continue;
    noteRefusals();
    if (!picks.length) {
      const arc = planning || machineOnly ? undefined : pickPlan(found, { planned, now: now() });
      if (arc) {
        await rememberPlan({ plans, planned, arc: arc.id, state: arc.state, dated });
        dated(`nothing ready: planning ${arc.id} (${arc.title})`);
        start({ id: arc.id, title: arc.title, plan: true, ...(arc.project ? { project: arc.project } : {}) });
        await pause(pollMs);
        continue;
      }
      if (await freshen()) continue;
      dated(`nothing ready for ${free} free slot${free === 1 ? "" : "s"} (${skipped.length} skipped); looking again in ${Math.round(idleMs / 60_000)} min`);
      await pause(idleMs);
      continue;
    }
    for (const one of picks) start(one);
    await pause(pollMs);
  }
}

const windows = process.platform === "win32";

async function processes() {
  if (windows) return processTable((await run(...WINDOWS_PROCESSES, { maxBuffer: 64 * 1024 * 1024 })).stdout);
  return (await run("ps", ["-eo", "pid=,ppid=,args="], { maxBuffer: 64 * 1024 * 1024 })).stdout;
}

export async function argsOf(pid, { strict = false, platform = process.platform, processes: list = processes } = {}) {
  const read = platform !== "linux"
    ? list().then((table) => table.split("\n").map((row) => row.trimStart()).find((row) => row.startsWith(`${pid} `))?.replace(/^\d+\s+\d+\s+/, "") ?? "")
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
    lanesDir, repo, laneRepo, addDirs, sessionsDir, stopAt, machineOnly: config.machineOnly, cloudConfig: config.cloud, secretsFile: join(home, ".storytree", "secrets.json"), reportKeyFile: join(home, ".config", "gcloud", "application_default_credentials.json"), briefPaths: { checkout: laneRepo, lanes: lanesDir }, briefsDir: config.briefsDir,
    configFile: config.file, machine: config.machine ?? hostname(), codeRepo: FACTORY, projects: () => poolConfig({ home, env }).projects,
    pin: () => readCap({ lanesDir, sessions: fresh().sessions }),
    reading: () => readBoxReading(),
    reserve: () => fresh().reserve,
    override: () => fresh().override,
    testLine: config.machineOnly ? undefined : () => readTestLine({ limit: fresh().testLine, env, home }),
    alwaysOn: () => { const { alwaysOn, inactive } = fresh(); return alwaysOn && !inactive.includes(alwaysOn.engine) ? alwaysOn : undefined; },
    count: async () => countEngines(await processes()),
    lanes: async () => runningLanes(await processes()),
    power: () => readPowerLine(), refusals: (cwd = repo) => refusals({ cwd, env }), kill: (pid) => process.kill(pid),
    lock: checkoutLock(join(lanesDir, "night-checkout.lock")),
    prepare: (checkout = repo, project) => prepareCheckout({ repo: checkout, project }),
    sleep: (ms, options) => wait(ms, undefined, options), argsOf, runLane: runEngineLane, exited: recordLaneExit, storytreeFor: (project, cwd) => storytreeIn({ project, cwd, env }), survey: surveyLibrary, body: (one) => incrementBody(one.id, one.project),
    laneContext: (one) => laneContext(one.id, one.project), now: Date.now,
  };
}

async function headroom(b) {
  const [pin, running, reading, reserve] = [await b.pin(), await b.count(), await b.reading(), await b.reserve()];
  const room = roomOf(reading, { reserve });
  return { running, cap: capacityOf({ pin, running, room }), reading: describeReading(reading, reserve) };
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
  const { running, cap, reading } = await headroom(b);
  const line = await b.testLine?.();
  const held = line?.holds ? { testLine: { waiting: line.waiting, limit: line.limit } } : {};
  (b.out ?? console.log)(JSON.stringify({ running, cap, room: Math.max(0, cap - running), reading, ...held, lanesDir: b.lanesDir, ready: work, plans }));
  return 0;
}

export async function main(args, box = {}) {
  const b = { ...boxDefaults({ home: box.home, env: box.env }), ...box };
  b.maxLanes ??= async () => (await headroom(b)).cap;
  if (args[0] === "slots") {
    const { running, cap, reading } = await headroom(b);
    (b.out ?? console.log)(`${running} engines running, room for ${Math.max(0, cap - running)} more (${reading})${await heldNote(b.testLine)}`);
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

async function rememberPlan({ plans, planned, arc, state, dated }) {
  if (state === undefined) planned.delete(arc);
  else planned.set(arc, state);
  try { await plans.save(planned); }
  catch (error) { dated(`planned arcs not saved (${String(error.message).split("\n")[0]}); a restart may plan ${arc} again`); }
}

export function planFile(path) {
  return {
    load: async () => new Map(Object.entries(JSON.parse(await readFile(path, "utf8").catch(() => "{}") || "{}"))),
    save: (planned) => writeFile(path, `${JSON.stringify(Object.fromEntries(planned), null, 2)}\n`),
  };
}

function boxCloud(b, { say, body }) {
  return cloudOverflow({ config: b.cloudConfig ?? { enabled: false, cap: 2 }, secrets: () => cloudSecrets(b.secretsFile), file: join(b.lanesDir, "pool-cloud.json"), now: b.now, say, body,
    plugins: b.plugins ?? ((one) => withLibrary(one.project ?? "storytree", (library) => readPlugins(library, one.id))),
    history: b.history ?? (async (lane) => {
      const { openActivityLog } = await import("@storytree/session-management");
      return withLibrary(lane.project ?? "storytree", async (_library, storytree) => claimHistory(await openActivityLog(storytree), lane.project ?? "storytree", lane.increment, lane.at));
    }),
    route: b.route ?? ((since) => routeSince(since, async (args) => (await run("journalctl", args, { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })).stdout)),
    beats: b.beats ?? (async (lane) => {
      const { openActivityLog } = await import("@storytree/session-management");
      return withLibrary(lane.project ?? "storytree", async (_library, storytree) => (await (await openActivityLog(storytree)).beats.ofIncrements(lane.project ?? "storytree", [lane.increment])).get(lane.increment));
    }),
    preps: b.preps ?? (async () => (await import("@storytree/arc-surface/question-prep")).liveCloudPreps(join(b.lanesDir, "question-prep"))),
    reports: { bucket: () => reportBucket({ keyFile: b.reportKeyFile, now: b.now }), record: (increment, text) => withLibrary("storytree", (library) => recordReport(library, increment, text)) } });
}

async function pool(b, leaving) {
  const L = b.lanesDir;
  const say = b.say ?? ((line) => appendFileSync(join(L, "pool.status"), `${line}\n`));
  const dated = (message) => say(`${stamp(b.now)} ${message}`);
  const runner = await holdRunner({ pidFile: join(L, "pool.pid"), pid: b.pid ?? process.pid, marks: [DISPATCHER], argsOf: b.argsOf });
  if (!runner.held) { dated(`dispatcher ${runner.by} is running: not starting`); return 1; }
  dated("dispatcher started");
  const bodyOf = async (one) => one.body ?? await b.body(one);
  const cloud = b.cloud ?? boxCloud(b, { say: dated, body: bodyOf });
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
    cloud, plans: planFile(join(L, "pool-planned.json")), sleep: b.sleep, now: b.now, say, alwaysOn: b.alwaysOn, testLine: b.testLine,
    looked: b.looked ?? (async (reading) => {
      const { openActivityLog } = await import("@storytree/session-management");
      return withLibrary("storytree", async (_library, storytree) => (await openActivityLog(storytree)).append("storytree", { session: POOL_SESSION, harness: "pool", source: "tool", kind: "pool-looked", ...reading }));
    }),
    policy: b.policy ?? policyStep({ read: async () => { (await import("@storytree/library")).useStoryKinds(poolPolicyKinds); return withLibrary("storytree", (library) => policyRecord(library, b.machine)); }, file: b.configFile, lanesDir: L }),
    room: async () => { const [reading, reserve] = [await b.reading(), await b.reserve()]; return { room: roomOf(reading, { reserve }), said: describeReading(reading, reserve) }; },
    pace: async () => (await kimiHold({ lanesDir: L, now: b.now() / 1000, override: b.override() })) ?? (b.machineOnly ? await startHold({ power: b.power, refusals: () => b.refusals() }) : undefined) ?? b.pace?.(),
    codeVersion: b.codeVersion ?? (() => codeVersion({ repo: b.codeRepo, config: b.configFile, live: LIVE_CONFIG })),
    refresh: () => b.lock(b.prepare),
    launch: async (one, { engineUp, track, engine, onEngine, recheckSurvey }) => {
      const at = new Date(b.now()).toISOString().replace(/[-:]|\.\d{3}Z$/g, "");
      const other = one.project && one.project !== "storytree" && projects.find((p) => p.name === one.project);
      let body = "";
      if (!one.plan) {
        try { body = await bodyOf(one); }
        catch (error) { dated(`${one.id} not started: its body is unread (${String(error.message).split("\n")[0]}); the next survey offers it again`); return NOT_STARTED; }
      }
      const looks = !one.plan && (readOnly(body) || blind(body));
      let context;
      if (!one.plan && !looks) {
        try { context = await b.laneContext(one); }
        catch (error) { dated(`${one.id} not started: its context is unread (${String(error.message).split("\n")[0]}); the next survey offers it again`); return NOT_STARTED; }
      }
      const role = !one.plan && blind(body) ? ` You are a blind reviewer: follow ${other ? "this brief's blind rules" : ".claude/agents/blind-reviewer.md"} (ADR-0950).` : "";
      const rules = one.plan ? () => (other ? projectPlanRules(other, b.briefsDir) : planRules(b.briefsDir))
        : !other ? () => (b.rules ?? poolRules)(body, b.briefsDir)
        : looks ? () => projectReadOnlyRules(other, b.briefsDir) : () => projectRules(other, b.briefsDir);
      const brief = one.plan
        ? { title: `Planning lane: ${one.id}`, intro: `Your arc: ${one.id} (${one.title}).`, notes: "", common: await rules() }
        : { title: `Pool lane: ${one.id}`, intro: `Your increment: ${one.id}.${role}`,
          notes: [await readFile(join(L, `pool-notes-${one.id}.md`), "utf8").catch(() => ""), context ? contextBrief(context) : ""].map((one) => one.trim()).filter(Boolean).join("\n\n"), common: await rules() };
      const lane = one.plan ? { name: sessionName(`Plan ${one.title || one.id}`) }
        : looks ? { name: sessionName(one.title || one.id), increment: one.id, worktree: false }
        : context ? { name: sessionName(context.title || one.title || one.id), increment: one.id } : undefined;
      const checkout = checkoutOf(one.project);
      return laneOnce({
        increment: one.id, project: one.project, addDirs: b.addDirs, repo: checkout ?? b.laneRepo ?? b.repo, maxLanes: b.maxLanes, lock: b.lock, count: b.count, reading: b.reading, reserve: await b.reserve(), leases: b.leases, slotKey: b.slotKey,
        prepare: checkout ? () => b.prepare(checkout, one.project) : () => b.prepare(),
        sleep: b.sleep, runLane: b.runLane, now: b.now, follow: !one.plan, leaving, track, keeping, ...(lane ? { lane } : {}), ...(engine ? { engine } : {}),
        recheck: () => recheckStart(b.testLine, one, recheckSurvey),
        say: (line) => { const said = /^\S+ engine (\w+) /.exec(line); if (said && !/ exit -?\d+$/.test(line)) { engineUp(); onEngine(said[1]); } say(line); },
        log: join(L, `pool-${one.id}-${at}.log`), err: join(L, `pool-${one.id}-${at}.err`),
        brief: { path: join(L, `pool-${one.id}-brief.md`), text: localBrief(composeBrief(brief), checkout ? { ...b.briefPaths, checkout, pool: b.briefPaths?.checkout } : b.briefPaths) },
      });
    },
  });
  dated("dispatcher ended");
  return code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    if (process.argv[2] === "pool") process.exit(code);
    process.exitCode = code;
  });
}
