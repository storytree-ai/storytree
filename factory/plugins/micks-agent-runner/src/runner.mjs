import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, homedir, hostname } from "node:os";
import { appendFile, open, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";

import { FUNCTION_HOOKS, PLUGIN_FOLDER, SESSION_FILE } from "@storytree/claude-code-mod";

import { recordLaneFailure, withLibrary } from "./feed.mjs";
import { appEnv, servicePath } from "./github-app.mjs";
import { claimsOf, CLAIM_REFUSED, endLane, handOverPull, installWorktree, moveClaims, openedBrief, openLane, pullsOn, refusalOf, sessionEnvironment, sessionName, makeTexts } from "./lane-session.mjs";
import { bothAnswer, checkoutProject, reserveCap, showStatus, storytreeCommand } from "./command.mjs";
import { appendResidue, askForToken, laneFailed, leaveResidue, recoveryRoots, releaseClaims } from "./recovery.mjs";
import { detectLimitHit, laneSettings, pickFixed, pickFresh, readLatestAllowance, readOptional } from "./engine.mjs";
import { newestSevenDayEvent, recordRateLimit as recordToLibrary } from "./rate-limit.mjs";
import { KIMI_UNSET, kimiHandOver, kimiRefused, kimiStart, kimiVariables, RATE_LIMITED } from "./kimi.mjs";
import { laneCpu, laneMemoryMax, poolConfig } from "./pool-config.mjs";
import { HOLDERS_EVERY_MS, killedOutOfMemory, LANE_RUN, laneScope, readHolders, reapLeftovers, scopeFolder } from "./scope.mjs";

export { bothAnswer, checkoutProject, refusals, storytreeCommand } from "./command.mjs";
export { RATE_LIMITED } from "./kimi.mjs";
export { CLAIM_REFUSED, endLane, installWorktree, moveClaims, openLane, sessionEnvironment, sessionName } from "./lane-session.mjs";
export { LANE_RUN, laneScope } from "./scope.mjs";

async function loginEnvironment(home, env, identity, kimi = false) {
  const login = { ...env };
  const names = [kimi ? "KIMI_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN"];
  if (names.some((name) => !login[name])) {
    const source = await readOptional(join(home, ".storytree", "secrets.json"));
    let secrets;
    try { secrets = source ? JSON.parse(source) : {}; }
    catch { throw new Error("Could not read lane login settings from secrets.json"); }
    for (const name of names) if (!login[name]) login[name] = secrets[name] ?? "";
  }
  for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "ANTHROPIC_API_KEY", ...(kimi ? [] : ["KIMI_API_KEY"])]) delete login[name];
  if (kimi && !login.KIMI_API_KEY.trim()) throw Object.assign(new Error("no Kimi key (KIMI_API_KEY, in the environment or ~/.storytree/secrets.json): the lane does not start"), { code: "lane-token" });
  if (!kimi && !login.CLAUDE_CODE_OAUTH_TOKEN.trim()) throw Object.assign(new Error("no lane token (CLAUDE_CODE_OAUTH_TOKEN, in the environment or ~/.storytree/secrets.json): the lane does not start"), { code: "lane-token" });
  login.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  if (identity) for (const [name, value] of Object.entries({ GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email })) login[name] ||= value;
  return login;
}
const run = promisify(execFile);

const MOD = ["--plugin-dir", PLUGIN_FOLDER];
const MOD_VARIABLES = [...Object.keys(FUNCTION_HOOKS), "CLAUDE_CODE_PLUGIN_DIRS", SESSION_FILE];
export const sessionManagement = () => import("@storytree/session-management");
export async function recordLaneExit(line, project) {
  const { openActivityLog } = await sessionManagement();
  return withLibrary(project, async (_library, storytree) => (await openActivityLog(storytree)).append(project, line));
}

const HARNESSES = { claude: "claude-code", codex: "codex", kimi: "claude-code" };
const sessionFile = (log) => `${log.replace(/\.log$/, "")}.session`;
const LANE_INCREMENT = "STORYTREE_LANE_INCREMENT";
const LONGEST_COMMAND = { BASH_MAX_TIMEOUT_MS: "43200000" };
function engineEnvironment(engine, login, log, increment, settings) {
  const { AGENT_POOL_CONFIG: _config, [LANE_INCREMENT]: _inherited, STORYTREE_MODEL: _model, ...lane } = login;
  if (increment) lane[LANE_INCREMENT] = increment;
  const model = settings?.models[engine];
  if (model) lane.STORYTREE_MODEL = model;
  if (engine === "claude") return { ...lane, ...FUNCTION_HOOKS, ...LONGEST_COMMAND, [SESSION_FILE]: sessionFile(log) };
  if (engine === "kimi") {
    for (const name of [...KIMI_UNSET, "KIMI_API_KEY"]) delete lane[name];
    return { ...lane, ...FUNCTION_HOOKS, ...LONGEST_COMMAND, [SESSION_FILE]: sessionFile(log), ...kimiVariables(settings, login.KIMI_API_KEY) };
  }
  const codex = { ...lane };
  for (const name of MOD_VARIABLES) delete codex[name];
  return codex;
}

function argumentsFor(engine, brief, addDirs, resume, model) {
  const adds = [...addDirs.flatMap((directory) => ["--add-dir", directory]), ...(engine === "codex" ? [] : MOD)];
  const models = model ? ["--model", model] : [];
  if (resume) return engine === "codex"
    ? ["exec", "resume", resume, brief, ...models, "--dangerously-bypass-approvals-and-sandbox", "--dangerously-bypass-hook-trust", "--json"]
    : ["-p", brief, "--resume", resume, ...models, "--permission-mode", "bypassPermissions", ...adds, "--output-format", "stream-json", "--verbose"];
  return engine === "codex"
    ? ["exec", brief, ...models, "--sandbox", "danger-full-access", "--dangerously-bypass-hook-trust", ...adds, "--json"]
    : ["-p", brief, ...models, "--permission-mode", "bypassPermissions", ...adds, "--output-format", "stream-json", "--verbose"];
}

const LANE_CPU_WEIGHT = 20;

export const SIGNALED = 76;

export const OUT_OF_MEMORY = 77;

const LEFT = Symbol("the dispatcher is leaving");
const stayIfLeaving = (leaving) => { if (leaving?.aborted) throw LEFT; };

async function runEngineOnce(command, args, { cwd, env, log, err, watch, dated = () => {}, reap, onSpawn, track, leaving, onSession, memoryMax, cpu, weight, holdersEveryMs = HOLDERS_EVERY_MS }) {
  const output = await open(log, "w");
  let errors;
  try {
    errors = await open(err, "w");
    const mark = `${process.pid}-${randomUUID()}`;
    const scope = laneScope([...command, ...args], { unit: `storytree-lane-${mark}.scope`, memoryMax, cpu, weight, env });
    return await new Promise((done) => {
      stayIfLeaving(leaving);
      const child = spawn(scope.command[0], scope.command.slice(1), { cwd, env: { ...env, [LANE_RUN]: mark },
        detached: process.platform === "linux", stdio: ["ignore", output.fd, errors.fd] });
      if (child.pid) { onSpawn?.(); track?.({ pid: child.pid, log }); }
      let holders, reading, folder;
      const readScope = async () => {
        folder ??= await scopeFolder(child.pid, scope.unit);
        const read = folder && await readHolders(folder);
        if (read?.length) holders = { at: performance.now(), list: read };
        if (!closed && (!folder || read)) reading = setTimeout(readScope, holdersEveryMs);
      };
      if (scope.unit && child.pid) reading = setTimeout(readScope, 0);
      let interrupted = false;
      const forward = (signal) => { interrupted = true; child.kill(signal); };
      const interrupt = () => forward("SIGINT"), terminate = () => forward("SIGTERM");
      process.on("SIGINT", interrupt); process.on("SIGTERM", terminate);
      let failure, stalled = false, closed = false, timer;
      let told, listen;
      const hear = async () => {
        const text = await readOptional(log) ?? "";
        if (told) return;
        const id = /"(?:session_id|thread_id)":"([^"]+)"/.exec(text)?.[1];
        if (id) { told = Promise.resolve().then(() => onSession(id)).catch((error) => dated(`session ${id}'s start not recorded: ${String(error.message).split("\n")[0]}`)); return; }
        if (!closed) listen = setTimeout(hear, 100);
      };
      if (onSession) listen = setTimeout(hear, 0);
      if (watch) {
        let size = -1, quietSince = performance.now();
        const look = async () => {
          const grown = await stat(log).then((found) => found.size, () => 0);
          if (grown !== size) { size = grown; quietSince = performance.now(); }
          else if (performance.now() - quietSince >= watch.quietMs) {
            if (await watch.online()) quietSince = performance.now();
            else if (!closed) {
              stalled = true;
              child.kill("SIGTERM");
              setTimeout(() => child.kill("SIGKILL"), 30_000).unref();
              return;
            }
          }
          if (!closed) timer = setTimeout(look, watch.everyMs);
        };
        timer = setTimeout(look, watch.everyMs);
      }
      child.on("error", (error) => { failure = error; });
      child.on("close", async (code, signal) => {
        closed = true;
        if (child.pid) track?.({ pid: undefined });
        const ended = performance.now();
        clearTimeout(timer);
        clearTimeout(listen);
        clearTimeout(reading);
        if (onSession && !told) await hear();
        await told;
        process.off("SIGINT", interrupt); process.off("SIGTERM", terminate);
        if (failure) await errors.write(`${failure.message}\n`);
        if (child.pid) await reapLeftovers({ group: child.pid, mark, dated, reap });
        const oom = Boolean(scope.unit && await killedOutOfMemory(scope.unit, env));
        done({ code: failure ? 127 : code ?? 128 + (constants.signals[signal] ?? 1), interrupted, signaled: signal !== null, stalled, oom,
          ...(oom && holders ? { holders: { ...holders, msBefore: Math.round(ended - holders.at) } } : {}) });
      });
    });
  } finally { await output.close(); await errors?.close(); }
}

const PROBE = "Reply with the single word OK. Do not run any command or read any file.";

async function probeCodex(command, { cwd, env, log, model, timeoutMs = 180_000 }) {
  const output = await open(log, "w");
  try {
    await new Promise((done, fail) => {
      const child = spawn(command[0], [...command.slice(1), ...argumentsFor("codex", PROBE, [], undefined, model)], { cwd, env, stdio: ["ignore", output.fd, output.fd] });
      const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
      child.on("error", (error) => { clearTimeout(timer); fail(error); });
      child.on("close", () => { clearTimeout(timer); done(); });
    });
  } finally { await output.close(); }
}

const CARRY_ON = `Before anything else, find what it left: its worktree and branch for this increment (\`git worktree list\`),
commits and any pull request on that branch whose head is on this repository (\`gh pr list --head <branch> --state all --json number,state,isCrossRepository\`,
keeping only those with isCrossRepository false: a fork's pull request on a branch of the same name is never this lane's), and the last lines of its log.
Carry on from that work rather than starting again. If a claim is refused as held by that session, it has stopped:
a claim whose holder has gone idle is taken over by claiming it again, so retry once it reads idle; never build without the claim.`;

function handoverBrief(log, original) {
  return `# Handover: Codex's weekly allowance ran out mid-lane

A Codex lane on this box started the brief below and stopped when Codex's weekly allowance ran out (its log: ${log}).
You are Claude Code, carrying the same lane on (the pool switches its lanes to Claude when Codex's allowance is used up).
${CARRY_ON}

${original}`;
}

function reconnectBrief(logs, original) {
  return `# Handover: a lane lost its connection and its session could not be resumed

A lane on this machine started the brief below and lost its network connection; once the library and GitHub answered again,
its own session was resumed and ended with the work unfinished (its logs: ${logs.join(", ")}).
You are a fresh lane carrying the same work on (decision_5b03e773d46b D4).
${CARRY_ON}

${original}`;
}

const CONTINUE = "You ended your turn while your work was unfinished: continue. You left no report and pushed no branch for your increment."
  + " Pick up where you stopped, carry the brief you were given through to its end (a handed-over pull request and your report, or residue and a report), and never end a turn to wait for something you started.";
const continueText = (increment) => increment ? `${CONTINUE}\nYour increment: ${increment}` : CONTINUE;

async function remoteHeads(increment, cwd) {
  const { stdout } = await run("git", ["ls-remote", "--heads", "origin"], { cwd, maxBuffer: 64 * 1024 * 1024 });
  const mark = `increment-${increment.replace(/^increment_/, "")}`;
  const heads = {};
  for (const line of stdout.split("\n")) {
    const [sha, ref] = line.split("\t");
    if (ref?.includes(mark)) heads[ref.replace(/^refs\/heads\//, "")] = sha;
  }
  return heads;
}

async function traces({ increment, lanesDir, heads }) {
  const report = await stat(join(lanesDir, `pool-${increment}.report.md`)).then((found) => found.mtimeMs, () => null);
  return { report, heads: await heads(increment).catch(() => null) };
}

function leftSomething(before, after) {
  if (after.report !== null && after.report !== before.report) return true;
  if (!before.heads || !after.heads) return true;
  return Object.entries(after.heads).some(([name, sha]) => before.heads[name] !== sha);
}

export async function sessionOf(log) {
  return (await readOptional(sessionFile(log)))?.trim() || /"(?:session_id|thread_id)":"([^"]+)"/.exec(await readOptional(log) ?? "")?.[1];
}

const CUT_OFF = /^API Error: (?:Unable to connect to API|Connection dropped|Connection refused|Can't reach the API server|No internet route|Request timed out)|stream disconnected before completion|error sending request for url/;

async function lostConnection(logs) {
  return (await lastWords(logs)).some((text) => CUT_OFF.test(text.trim()));
}

async function lastWords({ log, err }) {
  const said = [];
  for (const line of (await readOptional(log)).trimEnd().split("\n").slice(-20)) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === "result" && event.is_error) said.push(String(event.result ?? ""));
    if (event.type === "error") said.push(String(event.message ?? ""));
    if (event.type === "turn.failed") said.push(String(event.error?.message ?? ""));
  }
  said.push(...(await readOptional(err)).trimEnd().split("\n").slice(-5));
  return said;
}

const OFFLINE = { ceilingMs: 12 * 3_600_000, pollMs: 60_000, quietMs: 15 * 60_000, everyMs: 60_000 };

async function holdForNetwork({ reachable, sleep, now, offline, leaving }) {
  const began = now();
  let interrupted = false;
  const stop = () => { interrupted = true; };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  try {
    for (;;) {
      if (interrupted || leaving?.aborted) return { interrupted: true };
      if (await reachable()) return { back: true, waited: now() - began };
      if (now() - began >= offline.ceilingMs) return { back: false };
      await sleep(offline.pollMs, { signal: leaving });
    }
  } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
}

const NOT_ENDED = [SIGNALED, 75, CLAIM_REFUSED, RATE_LIMITED];

async function laneOutOfMemory({ logs, holders, memoryMax, increment, project, began, day, failed, storytree, dated }) {
  dated(`lane killed out of memory (its scope's limit, ${memoryMax} bytes): exit ${OUT_OF_MEMORY}, recorded failed`);
  const MB = (bytes) => Math.round(bytes / 1024 ** 2);
  const held = holders ? `its largest processes by memory, read ${Math.round(holders.msBefore / 1000)} s before the lane ended: ${holders.list.map(({ pid, command, rss, swap }) =>
    `pid ${pid}, ${MB(rss)} MB resident${swap ? ` and ${MB(swap)} MB swapped` : ""}: ${command.length > 160 ? `${command.slice(0, 160)}…` : command}`).join("; ")}` : "no reading of its scope's processes was taken";
  dated(`out of memory: ${held}`);
  if (increment) await appendResidue({ increment, storytree, dated, residue: `Residue (lane runner, ${day}): a pool lane was killed out of memory at its scope's limit (${memoryMax} bytes, Agent runner 1.27); ${held} (1.31). Logs: ${logs.join(", ")}.` });
  if (increment) await laneFailed({ increment, project, why: `killed out of memory (its scope's limit, ${memoryMax} bytes)`, logs, lane: await sessionOf(logs.at(-1)), started: began, failed, storytree, day, dated });
  return OUT_OF_MEMORY;
}

async function endedLane({ code, from, result, ending, storytree, dated }) {
  if (result.signaled) { delete ending.end; return code; }
  await Promise.resolve(ending.end?.()).catch((error) => dated(`the lane's end not recorded: ${String(error.message).split("\n")[0]}`));
  const lane = await sessionOf(from);
  const released = await releaseClaims({ session: lane, reason: "the lane ended; released by the lane runner", storytree, dated });
  if (released.length) dated(`released ${lane}'s claims at the lane's end: ${released.join(", ")}`);
  return code;
}

export const storytreeIn = ({ project = "storytree", cwd, env = process.env, installed }) => async (args, as) =>
  (await run(...storytreeCommand(args, process.platform, project, installed), { cwd: as?.cwd ?? cwd, env: as ? sessionEnvironment(env, as.as, as.harness) : env, maxBuffer: 16 * 1024 * 1024 })).stdout;

async function noteRateLimit(log, record, dated) {
  try {
    const event = await newestSevenDayEvent(log);
    if (event) await record(event, { machine: hostname() });
  } catch (error) { dated(`rate limit not recorded: ${String(error.message).split("\n")[0]}`); }
}

async function noteExit({ log, engine, exited, dated }) {
  const session = await sessionOf(log);
  try { if (session) await exited({ session, harness: HARNESSES[engine], source: "tool", kind: "turn-ended", background: 0, exits: true }); }
  catch (error) { dated(`session ${session}'s exit not recorded: ${String(error.message).split("\n")[0]}`); }
}

export async function runLane(options) {
  const ending = {};
  const code = await driveLane(options, ending).catch((error) => {
    if (error !== LEFT) throw error;
    return SIGNALED;
  });
  if (!ending.end || NOT_ENDED.includes(code)) return code;
  await ending.end();
  return code;
}

async function driveLane({ brief, log, err, addDirs = [], cwd = process.cwd(), home = homedir(), env = process.env,
  commands = { codex: ["codex"], claude: ["claude"], kimi: ["claude"] }, now = Date.now, say = console.log, fetch = globalThis.fetch, increment, project = "storytree",
  heads = (id) => remoteHeads(id, cwd), engine, failed = (failure, where) => recordLaneFailure(failure, where), exited = (line) => recordLaneExit(line, project),
  storytree = storytreeIn({ project, cwd, env, installed: commands.storytree }),
  pulls = (branch) => pullsOn(branch, cwd), git = async (args, folder) => (await run("git", args, { cwd: folder })).stdout,
  handover = (pr, { as, harness }) => handOverPull({ pr, increment: lane.increment, as, harness, cwd, env }),
  install = (folder) => installWorktree(folder, env),
  recordRateLimit = recordToLibrary,
  reachable = () => bothAnswer({ cwd, env, project, installed: commands.storytree }), sleep = (ms, options) => wait(ms, undefined, options).catch(() => {}), offline: limits = {}, reap, holdersEveryMs, onSpawn, lane, weight = LANE_CPU_WEIGHT, leaving, track }, ending = {}) {
  const given = await readFile(brief, "utf8");
  if (!given.trim()) throw new Error(`brief ${brief} is empty`);
  let original = given;
  const settings = laneSettings({ home, env });
  const roots = await recoveryRoots({ cwd, env, home });
  const dated = (message) => say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} ${message}`);
  const signaled = () => { dated(`lane runner stopped by a signal: exit ${SIGNALED} so the runner keeps this lane queued`); return SIGNALED; };
  const outOfMemory = (logs) => laneOutOfMemory({ logs, holders: result.holders, memoryMax, increment, project, began, day, failed, storytree, dated });
  const ended = (code, from) => endedLane({ code, from, result, ending, storytree, dated });
  const memoryMax = await laneMemoryMax(settings);
  const cpu = await laneCpu(settings);
  let owner, fixRecorded;
  const take = (engine) => {
    if (!lane) return {};
    const folder = opened?.folder ?? cwd;
    const move = async (to, harness) => {
      const from = owner;
      if (from.session !== to) {
        await track?.({ session: to });
        await moveClaims({ from: from.session, fromHarness: from.harness, to, harness, name: lane.name, folder, storytree, dated });
      }
      if (lane.fix && !fixRecorded) {
        fixRecorded = true;
        await storytree(["workspace", "fix-started", lane.fix.pr, "--increment", lane.fix.increment, "--fix", lane.fix.key], { as: to, harness, cwd: folder })
          .catch((error) => dated(`fix ${lane.fix.key} not recorded as started: ${refusalOf(error).split("\n")[0]}`));
      }
      owner = { session: to, harness, claimed: from.claimed };
      if (from.claimed && !from.harness) await exited({ session: from.session, source: "tool", kind: "turn-ended", background: 0, exits: true }).catch(() => {});
    };
    if (engine !== "codex") {
      const to = owner.harness === HARNESSES.claude && !owner.ran ? owner.session : randomUUID();
      return { session: to, before: () => move(to, HARNESSES.claude) };
    }
    return { onSession: (id) => move(id, HARNESSES.codex) };
  };
  const runEngine = async (engine, args, options) => {
    stayIfLeaving(leaving);
    const taking = args.includes("--resume") || args[1] === "resume" ? {} : take(engine);
    await taking.before?.();
    if (taking.session) args = [...args.slice(0, 2), "--session-id", taking.session, ...args.slice(2)];
    const result = await runEngineOnce(commands[engine], args, { ...options, dated, reap, holdersEveryMs, onSpawn, track, leaving, memoryMax, cpu, weight, ...(taking.onSession ? { onSession: taking.onSession } : {}) });
    if (engine !== "codex") await noteRateLimit(options.log, recordRateLimit, dated);
    if (owner) owner.ran = true;
    if (owner?.claimed && !owner.harness) {
      for (const { id } of await claimsOf({ as: owner.session, storytree })) await storytree(["workspace", "release", id], { as: owner.session, cwd: opened?.folder ?? cwd }).catch(() => {});
    }
    await noteExit({ log: options.log, engine, exited, dated });
    return result;
  };
  const acting = await appEnv(env, { home }).catch((error) => {
    dated(`not starting: the lane cannot act on GitHub as automation's App: ${error.message}`);
    throw error;
  });
  const { overridden, fixed, kimi } = await pickFixed({ engine, settings, now: now() / 1000 });
  const loginFor = (kimiLane) => loginEnvironment(home, acting, settings.identity, kimiLane).catch(async (error) => {
    if (error.code === "lane-token") await askForToken({ lanesDir: settings.lanesDir, increment, storytree, dated, kimi: kimiLane });
    throw error;
  });
  let login = await loginFor(kimi);
  const laneIncrement = increment ?? lane?.increment;
  const refresh = () => probeCodex(commands.codex, { cwd, env: engineEnvironment("codex", login, log, laneIncrement), model: settings.models.codex, log: `${log.replace(/\.log$/, "")}.probe.log` });
  let picked = fixed ? { ...overridden, reading: null } : await pickFresh({ ...settings, now: now() / 1000, refresh });
  dated(`engine ${picked.engine} ${picked.reason}`);
  if (picked.engine === "kimi") {
    const start = await kimiStart({ home, settings, now, fetch, dated, picked, login, loginFor });
    if (start.held || start.refused) return start.held ? RATE_LIMITED : CLAIM_REFUSED;
    ({ picked, login } = start);
  }
  let opened;
  if (lane) {
    const first = randomUUID();
    const harness = picked.engine === "codex" ? undefined : HARNESSES[picked.engine];
    if (lane.increment) {
      await track?.({ session: first });
      opened = await openLane({ increment: lane.increment, name: lane.name, as: first, harness, cwd, storytree, dated, worktree: lane.worktree !== false });
      if (opened.refused) {
        dated(`not starting ${lane.increment}: its claim was refused at the start (${opened.refused})${opened.capability ? `; it waits on ${opened.capability}` : ""}: exit ${CLAIM_REFUSED}`);
        return CLAIM_REFUSED;
      }
      if (opened.folder) {
        opened.install = await install(opened.folder).catch((error) => ({ failed: refusalOf(error).split("\n")[0] }));
        if (opened.install.failed) dated(`${opened.folder} not installed: ${opened.install.failed}`);
      }
      original = `${openedBrief({ opened, name: lane.name, increment: lane.increment, look: lane.worktree === false })}${given}`;
    } else if (harness) {
      await storytree(["session", "name", lane.name], { as: first, harness }).catch((error) => dated(`session ${first} not named: ${refusalOf(error).split("\n")[0]}`));
    }
    owner = { session: first, harness, claimed: Boolean(lane.increment) };
    let closing;
    if (lane.increment && lane.worktree !== false) ending.end = () => (closing ??= owner.ran && owner.harness ? endLane({ increment: lane.increment, session: owner.session, harness: owner.harness,
      branch: opened.branch, folder: opened.folder, cwd, storytree, pulls, git, handover, dated }) : Promise.resolve());
  }
  original = `${await makeTexts(log)}${original}`;
  const began = new Date(now()).toISOString();
  const day = began.slice(0, 10);
  const before = increment ? await traces({ increment, lanesDir: settings.lanesDir, heads }) : null;
  const offline = { ...OFFLINE, ...limits };
  const watch = { quietMs: offline.quietMs, everyMs: offline.everyMs, online: reachable };
  let last = { engine: picked.engine, log, err };
  let started = now();
  let result = await runEngine(picked.engine, argumentsFor(picked.engine, original, addDirs, undefined, settings.models[picked.engine]), { cwd, env: engineEnvironment(picked.engine, login, log, laneIncrement, settings), log, err, watch });
  dated(`engine ${picked.engine} exit ${result.code}`);
  if (picked.engine === "codex" && !result.interrupted && await detectLimitHit({ ...settings, log, err,
    reading: await readLatestAllowance(settings.sessionsDir), now: now() / 1000 })) {
    const base = log.replace(/\.log$/, "");
    const handover = handoverBrief(log, original);
    await writeFile(`${base}.claude-brief.md`, handover);
    dated(`engine claude (Codex stopped on its usage limit; handing over, log ${base}.claude.log)`);
    last = { engine: "claude", log: `${base}.claude.log`, err: `${base}.claude.err` };
    started = now();
    result = await runEngine("claude", argumentsFor("claude", handover, addDirs, undefined, settings.models.claude), { cwd, env: engineEnvironment("claude", login, last.log, laneIncrement, settings), log: last.log, err: last.err, watch });
    dated(`engine claude exit ${result.code}`);
  }
  const handedOver = await kimiHandOver({ last, result, settings, original, carryOn: CARRY_ON, home, acting, now, fetch, dated, lastWords, loginEnvironment });
  if (handedOver) {
    last = handedOver.last;
    started = now();
    result = await runEngine("kimi", argumentsFor("kimi", handedOver.brief, addDirs, undefined, settings.models.kimi), { cwd, env: engineEnvironment("kimi", handedOver.login, last.log, laneIncrement, settings), log: last.log, err: last.err, watch });
    dated(`engine kimi exit ${result.code}`);
  }
  if (result.interrupted) return signaled();
  if (result.oom) return outOfMemory([last.log]);
  const refusedByKimi = (logs) => kimiRefused({ engine: last.engine, result, logs, settings, now, storytree, dated, lastWords, sessionOf, releaseClaims });
  if (await refusedByKimi(last)) return RATE_LIMITED;
  if (result.stalled || (result.code !== 0 && !result.signaled && await lostConnection(last))) {
    const session = await sessionOf(last.log);
    const base = last.log.replace(/\.log$/, "");
    const logs = [last.log];
    let why = result.stalled ? "its log stopped growing while the library and GitHub did not answer" : `it exited ${result.code} on a connection error`;
    for (let n = 1; ; n++) {
      const holding = `lane${increment ? ` on ${increment}` : ""} lost its connection (${why}): holding until the library and GitHub answer, for up to ${offline.ceilingMs / 3_600_000} h`;
      dated(holding);
      await appendFile(logs.at(-1), `\n${new Date(now()).toISOString()} lane runner: ${holding}\n`).catch(() => {});
      const held = await holdForNetwork({ reachable, sleep, now, offline, leaving });
      if (held.interrupted) return signaled();
      if (!held.back) {
        dated(`the library and GitHub did not answer within ${offline.ceilingMs / 3_600_000} h: exit 75 so the runner keeps this lane queued`);
        if (increment) await appendResidue({ increment, storytree, dated, residue: `Residue (lane runner, ${new Date(now()).toISOString().slice(0, 10)}): a pool lane lost its connection (${why}), and the library and GitHub did not answer within ${offline.ceilingMs / 3_600_000} h, so it was not resumed${session ? ` (its session ${session})` : ""}. Logs: ${logs.join(", ")}. Read the logs and any worktree it left before starting again.` });
        return 75;
      }
      if (!session) break;
      const resumed = { log: `${base}.reconnect${n > 1 ? `-${n}` : ""}.log`, err: `${base}.reconnect${n > 1 ? `-${n}` : ""}.err` };
      logs.push(resumed.log);
      dated(`connection back after ${Math.round(held.waited / 60_000)} min: resuming session ${session}, log ${resumed.log}`);
      started = now();
      result = await runEngine(last.engine, argumentsFor(last.engine, continueText(laneIncrement), addDirs, session, settings.models[last.engine]), { cwd, env: engineEnvironment(last.engine, login, resumed.log, laneIncrement, settings), ...resumed, watch });
      dated(`engine ${last.engine} exit ${result.code}`);
      if (result.interrupted) return signaled();
      if (result.oom) return outOfMemory(logs);
      if (await refusedByKimi(resumed)) return RATE_LIMITED;
      if (result.stalled || (result.code !== 0 && !result.signaled && await lostConnection(resumed))) {
        why = result.stalled ? "its log stopped growing while the library and GitHub did not answer" : `it exited ${result.code} on a connection error`;
        continue;
      }
      if (result.code === 0 && (!before || leftSomething(before, await traces({ increment, lanesDir: settings.lanesDir, heads })))) return ended(0, resumed.log);
      break;
    }
    stayIfLeaving(leaving);
    if (increment) await appendResidue({ increment, storytree, dated, residue: `Residue (lane runner, ${new Date(now()).toISOString().slice(0, 10)}): a pool lane lost its connection; ${session ? `its session ${session} was resumed once the library and GitHub answered and ended with the work unfinished` : "its session id was not in its log, so it could not be resumed"}, so a fresh lane carries it on from its worktree, branch, pull request and logs (${logs.join(", ")}).` });
    const fresh = { engine: last.engine, log: `${base}.fresh.log`, err: `${base}.fresh.err` };
    const brief = reconnectBrief(logs, original);
    await writeFile(`${base}.fresh-brief.md`, brief);
    dated(`handing the lane to a fresh ${fresh.engine} session, log ${fresh.log}`);
    last = fresh;
    started = now();
    result = await runEngine(fresh.engine, argumentsFor(fresh.engine, brief, addDirs, undefined, settings.models[fresh.engine]), { cwd, env: engineEnvironment(fresh.engine, login, fresh.log, laneIncrement, settings), log: fresh.log, err: fresh.err, watch });
    dated(`engine ${fresh.engine} exit ${result.code}`);
    if (result.interrupted) return signaled();
    if (result.oom) return outOfMemory([...logs, fresh.log]);
    if (await refusedByKimi(fresh)) return RATE_LIMITED;
  }
  if (before && result.code === 0 && !leftSomething(before, await traces({ increment, lanesDir: settings.lanesDir, heads }))) {
    const session = await sessionOf(last.log);
    const base = last.log.replace(/\.log$/, "");
    const resumed = { log: `${base}.resume.log`, err: `${base}.resume.err` };
    dated(`engine ${last.engine} exit 0 having left no report or push for ${increment}: ${session ? `resuming session ${session}` : "restarting"} once, log ${resumed.log}`);
    result = await runEngine(last.engine, argumentsFor(last.engine, session ? continueText(laneIncrement) : `${continueText(laneIncrement)}\n\n${original}`, addDirs, session, settings.models[last.engine]), { cwd, env: engineEnvironment(last.engine, login, resumed.log, laneIncrement, settings), ...resumed });
    dated(`engine ${last.engine} exit ${result.code}`);
    if (result.interrupted) return signaled();
    if (result.oom) return outOfMemory([last.log, resumed.log]);
    if (await refusedByKimi(resumed)) return RATE_LIMITED;
    if (!leftSomething(before, await traces({ increment, lanesDir: settings.lanesDir, heads }))) {
      if (result.signaled) await leaveResidue({ increment, session, logs: [last.log, resumed.log], storytree, day, dated });
      else await laneFailed({ increment, project, why: `exit 0 with no report and no push, twice (started, then resumed once; the resume exited ${result.code})`, logs: [last.log, resumed.log],
        lane: session, started: began, failed, storytree, day, dated, git, roots, recovery: true });
      return 1;
    }
    return ended(result.code, resumed.log);
  }
  const fastFail = Number(env.FAST_FAIL_S ?? 120);
  if (result.code !== 0 && (now() - started) / 1000 < fastFail) {
    dated(`engine failed within ${fastFail}s: exit 75 so the runner keeps this lane queued`);
    return 75;
  }
  if (before && result.code !== 0 && !result.signaled && !leftSomething(before, await traces({ increment, lanesDir: settings.lanesDir, heads }))) {
    await laneFailed({ increment, project, why: `exit ${result.code} with no report and no push`, logs: [last.log], lane: await sessionOf(last.log), started: began, failed, storytree, day, dated, git, roots, recovery: true });
    return result.code;
  }
  return ended(result.code, last.log);
}

export async function main(args, options = {}) {
  const complain = options.say ?? console.error;
  try {
    if (args[0] === "status" || args.length === 0) { await showStatus(options); return 0; }
    let named, fix, manager = false;
    while (args[1] === "--name" || args[1] === "--fix" || args[1] === "--manager") {
      if (args[1] === "--manager") { manager = true; args = [args[0], ...args.slice(2)]; continue; }
      if (args[1] === "--name") named = sessionName(args[2] ?? "");
      else fix = (/^(\d+):([^:]+):([^:]+)$/.exec(args[2] ?? "") ?? []).slice(1);
      args = [args[0], ...args.slice(3)];
    }
    if (args[0] !== "run" || args.length < 4 || named === "" || fix?.length === 0) {
      complain("usage: runner.mjs run [--manager] [--name <title>] [--fix <pr>:<increment>:<key>] <brief-file> <log> <err> [add-dir ...] | status");
      return 2;
    }
    if (!options.env) Object.assign(process.env, servicePath(process.env, { config: poolConfig({ home: options.home, env: process.env }) }));
    const slot = manager ? { release: async () => {} } : await reserveCap({ ...options, brief: args[1] });
    const project = options.project ?? await checkoutProject(options.cwd ?? process.cwd());
    try { return await runLane({ ...options, project, brief: args[1], log: args[2], err: args[3], addDirs: args.slice(4), onSpawn: slot.release, ...(manager ? { weight: null } : {}), ...(named ? { lane: { name: named, ...(fix ? { fix: { pr: fix[0], increment: fix[1], key: fix[2] } } : {}) } } : {}) }); }
    finally { await slot.release(); }
  } catch (error) {
    complain(`lane runner: ${error.message}; exit 75 so the runner keeps this lane queued`);
    return 75;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
