import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SESSION_ENV, WATCHED_HARNESSES } from "@storytree/project-and-caller/caller";

import { parseJunit } from "./junit.mjs";

import { removeWhenFree, stopServersUnder, unitTempPrefix } from "./test-leftovers.mjs";
import { captureExit, treeRows, windowsProcesses, windowsThreads } from "./exit-capture.mjs";
import { storytreeHome as defaultHome } from "./whole-runs.mjs";

const LANE_VARIABLES = new Set([
  ...WATCHED_HARNESSES.flatMap((harness) => (harness.shellSession === undefined ? [] : [harness.shellSession])), SESSION_ENV,
  "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "STORYTREE_GITHUB_AS", "STORYTREE_LANE_RUN", "STORYTREE_LANE_INCREMENT",
  "STORYTREE_SESSION_FILE", "STORYTREE_FACTORY", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "ENABLE_CLAUDEAI_MCP_SERVERS", "AI_AGENT",
]);
const LANE_FAMILIES = /^(?:GIT_CONFIG_|CLAUDE|CODEX_|KIMI_|ANTHROPIC_)/;
const GH_WRAPPER = /(?:^|[\\/])plugins[\\/]micks-agent-runner[\\/]box[\\/]gh[\\/]?$/;

export function laneFreeEnv(env) {
  return Object.fromEntries(Object.entries(env)
    .filter(([name]) => !LANE_VARIABLES.has(name) && !LANE_FAMILIES.test(name))
    .map(([name, value]) => [name, name.toUpperCase() === "PATH" ? value?.split(path.delimiter).filter((folder) => !GH_WRAPPER.test(folder)).join(path.delimiter) : value]));
}

export const TEST_LIMIT_MS = 60_000;
export const UNIT_LIMIT_MS = 180_000;
const CLOUD_UNIT_LIMIT_MS = 810_000;
export const EXIT_GRACE_MS = 20_000;
export const CAPTURE_LIMIT_MS = 10_000;
export { windowsProcesses, windowsThreads };
export const UNIT_LIMIT_FLOOR_MS = 60_000;
export const UNIT_LIMIT_CEILING_MS = 900_000;
const BUSY_SHARE = 0.25;
export const DEADLINE_GRACE_MS = 30_000;
const LEARN_FROM_PASSES = 5;
const RECENT_PASSES = 20;
export const TIMING_ROWS_KEPT = 2 * RECENT_PASSES;
const TEST_LIMIT_FACTOR = 3;
const TRIM_TIMINGS_AT = 5_000;
const limitsFile = (home) => path.join(home, "test-limits.json");

const tsx = import.meta.resolve("tsx");
const checkout = fileURLToPath(new URL("../../..", import.meta.url));
const reporter = fileURLToPath(new URL("./test-running-reporter.mjs", import.meta.url));
let runs = 0;
const liveTemps = new Set();
process.on("exit", () => {
  for (const temp of liveTemps) stopServersUnder(temp);
});

function testGuard(args, testLimitMs) {
  const guard = ["--test-force-exit", "--single-threaded"];
  const givenLimit = args.find((arg) => arg.startsWith("--test-timeout="));
  if (givenLimit !== undefined) testLimitMs = Number(givenLimit.slice("--test-timeout=".length));
  else guard.push(`--test-timeout=${testLimitMs}`);
  const startsHidden = args.some((arg) => arg.startsWith("--test-reporter"));
  if (!startsHidden) {
    guard.push("--test-reporter=spec", "--test-reporter-destination=stdout", `--test-reporter=${pathToFileURL(reporter).href}`, "--test-reporter-destination=stderr");
  }
  return { guard, testLimitMs, startsHidden };
}

function prepareEvidence({ evidence, root, platform, env }) {
  if (evidence === undefined) return {};
  mkdirSync(evidence.directory, { recursive: true });
  const report = path.join(mkdtempSync(path.join(evidence.directory, "unit-")), "tests.xml");
  const provenance = {
    unit: evidence.unit,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    platform,
    run: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`,
  };
  return { report, provenance };
}

function childEnv(env) {
  const { NODE_TEST_CONTEXT: _, STORYTREE_TEST_EVIDENCE: _evidence, ...own } = env;
  return laneFreeEnv(own);
}

function makeUnitTemp() {
  const temp = mkdtempSync(path.join(tmpdir(), unitTempPrefix()));
  liveTemps.add(temp);
  const removeTemp = () => {
    liveTemps.delete(temp);
    const log = (message) => console.error(`test harness: ${message}`);
    stopServersUnder(temp, { log });
    void removeWhenFree(temp, { log: (message) => log(`the unit's temp folder: ${message}`) });
  };
  return { temp, removeTemp };
}

function holdOutput(child, hold) {
  const held = { text: "", closed: Promise.resolve() };
  if (!hold) return held;
  held.closed = Promise.race([new Promise((done) => child.once("close", done)), new Promise((done) => setTimeout(done, 5_000).unref())]);
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (held.text += chunk));
  return held;
}

function killAfterCapture({ child, root, report, runningFile, platform, exitHung, listProcesses, listThreads, captureLimitMs }) {
  if (platform !== "win32" || report === undefined || exitHung.length === 0) return killTree(child);
  captureExit({ child, root, readLines: () => readJsonLines(runningFile), exitHung, listProcesses, listThreads, limitMs: captureLimitMs, to: path.join(path.dirname(report), "exit-capture.json") }).finally(() => killTree(child));
}

function startDeadline({ child, root, report, runningFile, platform, exitGraceMs, captureLimitMs, listProcesses, listThreads }, unitLimitMs) {
  const state = { timedOut: false, running: [], idle: [] };
  const timer = setTimeout(() => {
    state.timedOut = true;
    state.running = stillRunning(runningFile);
    state.idle = endedNotExited(runningFile, Date.now() - exitGraceMs);
    killAfterCapture({ child, root, report, runningFile, platform, exitHung: state.idle, listProcesses, listThreads, captureLimitMs });
  }, unitLimitMs);
  return { state, timer };
}

function watchExit({ child, root, report, runningFile, started, platform, exitGraceMs, captureLimitMs, listProcesses, listThreads }) {
  const watch = { exitHung: [], unread: new Set(), quietSince: started, cpu: undefined, listing: false, listedAt: -Infinity, killing: false };
  const listEvery = Math.min(3_000, exitGraceMs / 4);
  const settle = (reading, at) => {
    if (reading !== undefined && (watch.cpu === undefined || cpuShare(watch.cpu, { reading, at }, platform) >= BUSY_SHARE)) watch.quietSince = Date.now();
    watch.cpu = reading === undefined ? undefined : { reading, at };
  };
  const readWindows = (now = Date.now()) => {
    if (watch.listing || now - watch.listedAt < listEvery) return;
    watch.listing = true;
    watch.listedAt = now;
    listProcesses().then((table) => {
      watch.listing = false;
      if (child.exitCode !== null || child.signalCode !== null) return;
      watch.rows = treeRows(table, child.pid);
      settle(new Map(watch.rows.map((row) => [row.pid, row.cpuMs])), now);
    }, () => {
      watch.listing = false;
    });
  };
  const kill = () => {
    if (platform !== "win32" || report === undefined) return killTree(child);
    watch.killing = true;
    killAfterCapture({ child, root, report, runningFile, platform, exitHung: watch.exitHung, listProcesses, listThreads, captureLimitMs });
  };
  const timer = setInterval(() => {
    if (watch.killing) return;
    const now = Date.now();
    if (endedNotExited(runningFile, now).length === 0) {
      watch.quietSince = now;
      watch.cpu = undefined;
      return;
    }
    if (platform !== "win32") {
      const tree = treeCpu(child.pid, platform);
      watch.rows = tree?.rows;
      settle(tree?.reading, now);
    } else if (endedNotExited(runningFile, now - listEvery).length > 0) readWindows();
    if (blockedOnChild(watch.rows, endedNotExited(runningFile, now), root, child.pid)) watch.quietSince = now;
    const unread = platform === "win32" && (watch.cpu === undefined || now - watch.cpu.at > exitGraceMs);
    for (const file of endedNotExited(runningFile, now)) {
      if (unread) watch.unread.add(file);
      else watch.unread.delete(file);
    }
    if (unread) return;
    if (now - watch.quietSince < exitGraceMs) return;
    watch.exitHung = endedNotExited(runningFile, now - exitGraceMs);
    if (watch.exitHung.length > 0) {
      watch.running = stillRunning(runningFile).filter(({ file, name }) => name !== undefined && !watch.exitHung.includes(file));
      kill();
    }
  }, Math.min(1_000, exitGraceMs / 2));
  return { watch, stop: () => clearInterval(timer) };
}

function collectExit({ code, root, runningFile, testLimitMs, exitGraceMs, exitHung, unread, idle, timedOut, running, unitLimitMs, started, startsHidden, cleanup }) {
  const tests = endedTests(runningFile, root, testLimitMs);
  const skipped = readJsonLines(runningFile).filter((entry) => entry.event === "end" && entry.skipped === true).length;
  const unloaded = failedUnloaded(runningFile, root);
  const skips = skippedTests(runningFile, root);
  const killedMidTest = new Set(running.filter(({ name }) => name !== undefined).map(({ file }) => file));
  const spared = slowExits(runningFile, exitGraceMs).filter(({ file }) => !exitHung.includes(file) && !killedMidTest.has(file)).map((entry) => (unread.has(entry.file) ? { ...entry, unread: true } : entry));
  cleanup();
  const result = { code: timedOut || exitHung.length > 0 ? 1 : (code ?? 1), ms: Date.now() - started, timedOut, running, idle, exitHung, spared, unitLimitMs, tests, skippedTests: skips, unloaded, skipped, startsHidden };
  return { result, spared };
}

function writeUnitResult({ report, provenance, root, result, spared }) {
  let xml = "";
  try { xml = readFileSync(report, "utf8"); } catch {}
  const results = xml.trimEnd().endsWith("</testsuites>") ? parseJunit(xml).map((test) => ({
    ...test, file: path.relative(root, test.file).replaceAll("\\", "/"),
  })) : [];
  writeFileSync(path.join(path.dirname(report), "result.json"), JSON.stringify({ ...provenance, code: result.code, results, spared: spared.map(({ file, seconds }) => ({ file: path.relative(root, file).replaceAll("\\", "/"), seconds })) }), { flag: "wx" });
}

export function runUnit({ root, files, env, args = [], evidence, testLimitMs = TEST_LIMIT_MS, unitLimitMs = UNIT_LIMIT_MS, exitGraceMs = EXIT_GRACE_MS, platform = process.platform, windowsProcesses: listProcesses = windowsProcesses, windowsThreads: listThreads = windowsThreads, captureLimitMs = CAPTURE_LIMIT_MS, hold = false, stdio = hold ? ["ignore", "pipe", "pipe"] : "inherit", onSpawn = () => {} }) {
  const runningFile = path.join(tmpdir(), `storytree-running-${process.pid}-${++runs}.jsonl`);
  rmSync(runningFile, { force: true });
  const guarded = testGuard(args, testLimitMs);
  const guard = guarded.guard;
  testLimitMs = guarded.testLimitMs;
  const { report, provenance } = prepareEvidence({ evidence, root, platform, env });
  if (report !== undefined) guard.push("--test-reporter=junit", `--test-reporter-destination=${report}`);
  const own = childEnv(env);
  const { temp, removeTemp } = makeUnitTemp();
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const options = args.filter((arg) => arg.startsWith("-"));
    const named = args.filter((arg) => !arg.startsWith("-"));
    const child = spawn(process.execPath, ["--import", tsx, "--test", ...guard, ...options, ...named, ...files], {
      cwd: root,
      env: { ...own, STORYTREE_TEST_RUNNING: runningFile, TMPDIR: temp, TMP: temp, TEMP: temp },
      stdio,
    });
    onSpawn(child);
    const held = holdOutput(child, hold);
    const deadline = startDeadline({ child, root, report, runningFile, platform, exitGraceMs, captureLimitMs, listProcesses, listThreads }, unitLimitMs);
    const exitWatch = watchExit({ child, root, report, runningFile, started, platform, exitGraceMs, captureLimitMs, listProcesses, listThreads });
    const stop = () => {
      clearTimeout(deadline.timer);
      exitWatch.stop();
    };
    child.on("error", (error) => {
      stop();
      rmSync(runningFile, { force: true });
      removeTemp();
      reject(error);
    });
    child.on("exit", (code) => {
      stop();
      const cleanup = () => {
        rmSync(runningFile, { force: true });
        removeTemp();
      };
      const { result, spared } = collectExit({ code, root, runningFile, testLimitMs, exitGraceMs, exitHung: exitWatch.watch.exitHung, unread: exitWatch.watch.unread, ...deadline.state, running: exitWatch.watch.running ?? deadline.state.running, unitLimitMs, started, startsHidden: guarded.startsHidden, cleanup });
      if (report !== undefined) {
        try {
          writeUnitResult({ report, provenance, root, result, spared });
        } catch (error) {
          reject(error);
          return;
        }
      }
      held.closed.then(() => resolve(hold ? { ...result, output: held.text } : result));
    });
  });
}

export function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  try {
    // eslint-disable-next-line storytree/host-platform-under-given -- killTree kills a real child process, which only the host's own way can kill, whatever platform the run acts for.
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", timeout: 3_000 });
      return;
    }
    const tree = new Set([child.pid]);
    try {
      signalled(child.pid, "SIGSTOP");
      while (descendants(tree).filter((pid) => signalled(pid, "SIGSTOP")).length > 0);
    } finally {
      for (const pid of [...tree].reverse()) signalled(pid, "SIGKILL");
    }
  } catch {
    child.kill("SIGKILL");
  }
}

function signalled(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function descendants(tree) {
  const children = new Map();
  // eslint-disable-next-line storytree/posix-commands -- descendants is called only by killTree, which has already gone to taskkill on win32 and returned.
  for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!child) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  const known = tree.size;
  for (const parent of tree) for (const child of children.get(parent) ?? []) tree.add(child);
  return [...tree].slice(known);
}

function openEntries(runningFile) {
  const lines = readJsonLines(runningFile);
  const open = new Map();
  for (const entry of lines) {
    const key = JSON.stringify([entry.file, entry.nesting, entry.name]);
    if (entry.event === "start") open.set(key, entry);
    else open.delete(key);
  }
  return { lines, open: [...open.values()] };
}

const isFileEntry = (entry) => entry.nesting === 0 && entry.file && `/${entry.file.replaceAll("\\", "/")}`.endsWith(`/${entry.name.replaceAll("\\", "/").replace(/^\.\//, "")}`);

function endedNotExited(runningFile, since) {
  const { lines, open } = openEntries(runningFile);
  const busy = new Set(open.filter((entry) => !isFileEntry(entry)).map((entry) => entry.file));
  const lastTest = new Map();
  for (const entry of lines) if (!isFileEntry(entry)) lastTest.set(entry.file, entry.at);
  return open
    .filter((entry) => isFileEntry(entry) && !busy.has(entry.file) && lastTest.get(entry.file) < since)
    .map((entry) => entry.file);
}

function blockedOnChild(rows, files, root, runnerPid) {
  return files.some((file) => {
    const relative = path.relative(root, file).replaceAll("\\", "/");
    const own = rows?.find((row) => row.pid !== runnerPid && row.commandLine?.replaceAll("\\", "/").includes(relative) === true);
    return own !== undefined && rows.some((row) => row.ppid === own.pid);
  });
}

function treeCpu(pid, platform) {
  const table = [];
  try {
    if (platform === "linux") {
      for (const name of readdirSync("/proc")) {
        if (!/^\d+$/.test(name)) continue;
        try {
          const stat = readFileSync(`/proc/${name}/stat`, "utf8");
          const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
          if (fields[0] === "Z" || fields[0] === "X") continue;
          table.push({ pid: Number(name), ppid: Number(fields[1]), used: (Number(fields[11]) + Number(fields[12])) * 10 });
        } catch {}
      }
    } else if (platform === "darwin") {
      for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid=,pcpu=,stat=,command="], { encoding: "utf8" }).split("\n")) {
        const [child, parent, share, state, ...command] = line.trim().split(/\s+/);
        if (!state || state.startsWith("Z")) continue;
        table.push({ pid: Number(child), ppid: Number(parent), used: Number(share.replace(",", ".")) / 100, commandLine: command.join(" ") });
      }
    } else return undefined;
  } catch {
    return undefined;
  }
  const rows = treeRows(table, pid);
  if (platform === "linux") {
    for (const row of rows) {
      try {
        row.commandLine = readFileSync(`/proc/${row.pid}/cmdline`, "utf8").replaceAll("\0", " ");
      } catch {}
    }
  }
  return { reading: new Map(rows.map((row) => [row.pid, row.used])), rows };
}

function cpuShare(before, after, platform) {
  const values = [...after.reading.values()];
  if (platform === "darwin") return values.reduce((sum, share) => sum + share, 0);
  const used = [...after.reading].reduce((sum, [pid, ms]) => sum + Math.max(0, ms - (before.reading.get(pid) ?? 0)), 0);
  return used / Math.max(1, after.at - before.at);
}

function slowExits(runningFile, graceMs) {
  const lastTest = new Map();
  const slow = [];
  for (const entry of readJsonLines(runningFile)) {
    if (!isFileEntry(entry)) lastTest.set(entry.file, entry.at);
    else if (entry.event === "end" && lastTest.has(entry.file) && entry.at - lastTest.get(entry.file) > graceMs) slow.push({ file: entry.file, seconds: Math.round((entry.at - lastTest.get(entry.file)) / 100) / 10 });
  }
  return slow;
}

function endedTests(runningFile, root, limitMs) {
  return readJsonLines(runningFile).flatMap((entry) => entry.event !== "end" || entry.fullName === undefined ? [] : [{
    file: path.relative(root, realPath(entry.file)).replaceAll("\\", "/"),
    name: entry.fullName,
    test: entry.name,
    suites: entry.suites,
    suite: entry.suite,
    result: entry.passed ? "pass" : "fail",
    ms: Math.round(entry.ms),
    timedOut: entry.timeout === true && entry.ms >= 0.99 * limitMs,
  }]);
}

function skippedTests(runningFile, root) {
  return readJsonLines(runningFile).filter((entry) => entry.event === "end" && entry.skipped === true && entry.suites !== undefined).map((entry) => ({
    file: path.relative(root, realPath(entry.file)).replaceAll("\\", "/"),
    test: entry.name,
    suites: entry.suites,
    result: "skip",
  }));
}

function failedUnloaded(runningFile, root) {
  const lines = readJsonLines(runningFile).filter((entry) => entry.event === "end");
  const ran = new Set(lines.filter((entry) => entry.fullName !== undefined).map((entry) => realPath(entry.file)));
  return lines.filter((entry) => isFileEntry(entry) && entry.passed === false && !ran.has(realPath(entry.file))).map((entry) => path.relative(root, realPath(entry.file)).replaceAll("\\", "/"));
}

function realPath(file) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

function stillRunning(runningFile) {
  const byFile = new Map();
  for (const entry of openEntries(runningFile).open) {
    const isFile = isFileEntry(entry);
    const list = byFile.get(entry.file) ?? { tests: [], file: false };
    if (isFile) list.file = true;
    else list.tests.push(entry);
    byFile.set(entry.file, list);
  }
  const result = [];
  for (const [file, { tests, file: loading }] of byFile) {
    const deepest = Math.max(...tests.map((entry) => entry.nesting));
    const innermost = tests.filter((entry) => entry.nesting === deepest);
    if (innermost.length > 0) result.push(...innermost.map(({ name }) => ({ file, name })));
    else if (loading) result.push({ file, name: undefined });
  }
  return result;
}

export function defaultUnitLimit(env = process.env) {
  const ms = Number(env.STORYTREE_UNIT_LIMIT_MS);
  const given = env.STORYTREE_UNIT_LIMIT_MS && Number.isFinite(ms) && ms > 0;
  if (env.CLAUDE_CODE_REMOTE === "true" && !(given && ms > CLOUD_UNIT_LIMIT_MS)) return { ms: CLOUD_UNIT_LIMIT_MS, source: "cloud container" };
  return given ? { ms, source: "STORYTREE_UNIT_LIMIT_MS" } : { ms: UNIT_LIMIT_MS, source: "default" };
}

export function statedLimit(root, unit) {
  let folder = unit;
  while (folder !== path.dirname(folder) && !existsSync(path.join(root, folder, "package.json"))) folder = path.dirname(folder);
  try {
    return Number(JSON.parse(readFileSync(path.join(root, folder, "package.json"), "utf8")).testLimitMs);
  } catch {
    return NaN;
  }
}

export function unitLimit(unit, { root = checkout, home = defaultHome(), platform = process.platform, arch = process.arch, env = process.env, jobs = 1 } = {}) {
  const here = readJsonLines(path.join(home, "test-timings.jsonl")).filter((row) => row.unit === unit && row.platform === platform && row.arch === arch);
  const rows = here.filter((row) => (row.jobs ?? 1) === jobs);
  const set = readLimits(home)[unit];
  const recent = (all) => all.filter((row) => row.result === "pass").slice(-RECENT_PASSES);
  const twiceSlowest = (passes) => Math.ceil((2 * Math.max(...passes.map((row) => row.ms))) / 1000) * 1000;
  const passes = recent(rows);
  const anyPasses = recent(here);
  let { ms, source } = defaultUnitLimit(env);
  if (set) [ms, source] = [set.ms, `set: ${set.reason}`];
  else if (passes.length >= LEARN_FROM_PASSES) {
    const learned = Math.max(UNIT_LIMIT_FLOOR_MS, twiceSlowest(passes));
    if (source !== "default" && learned < ms) source = `${source}, above its learned ${learned / 1000} s`;
    else [ms, source] = [learned, "learned"];
  }
  else {
    const stated = statedLimit(root, unit);
    if (stated > ms) [ms, source] = [Math.min(UNIT_LIMIT_CEILING_MS, stated), "its package.json's testLimitMs"];
    if (anyPasses.length > 0 && twiceSlowest(anyPasses) > ms) [ms, source] = [Math.min(UNIT_LIMIT_CEILING_MS, twiceSlowest(anyPasses)), "twice its slowest pass, too few to learn from"];
  }
  const lastPass = rows.findLastIndex((row) => row.result === "pass");
  const kills = rows.slice(lastPass + 1).filter((row) => row.timedOut).length;
  if (kills === 0) return { ms, source };
  return { ms: Math.min(UNIT_LIMIT_CEILING_MS, ms * 2 ** kills), source: `${source}, grown after ${kills} kill${kills === 1 ? "" : "s"}` };
}

export function testLimit(file, name, { home = defaultHome(), platform = process.platform, arch = process.arch, moves } = {}) {
  return limitFrom(testRows(home, platform, arch, moves).filter((row) => row.file === file && row.test === name));
}

export function unitTestLimit(unit, { home = defaultHome(), platform = process.platform, arch = process.arch, moves } = {}) {
  const tests = Map.groupBy(testRows(home, platform, arch, moves).filter((row) => row.file === unit || row.file.startsWith(`${unit}/`)), (row) => JSON.stringify([row.file, row.test]));
  let largest = { ms: TEST_LIMIT_MS, source: "default" };
  for (const [key, rows] of tests) {
    const limit = limitFrom(rows);
    const [file, name] = JSON.parse(key);
    if (limit.ms > largest.ms) largest = { ms: limit.ms, source: `${limit.source} for ${file} › ${name}` };
  }
  return largest;
}

export function namedFilesLimit(files, { home = defaultHome(), platform = process.platform, arch = process.arch, env = process.env, jobs = 1, moves } = {}) {
  const units = new Set(readJsonLines(path.join(home, "test-timings.jsonl")).filter((row) => row.unit !== undefined && row.platform === platform && row.arch === arch).map((row) => row.unit));
  const base = defaultUnitLimit(env);
  let unit = base.source === "STORYTREE_UNIT_LIMIT_MS" ? base : { ms: base.ms, source: `${base.source}; STORYTREE_UNIT_LIMIT_MS raises it` };
  let test = { ms: TEST_LIMIT_MS, source: "default" };
  for (const file of files) {
    const owner = [...units].filter((name) => name === file || file.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
    if (owner !== undefined) {
      const learned = unitLimit(owner, { home, platform, arch, env, jobs });
      if (learned.ms > unit.ms) unit = { ms: learned.ms, source: `${learned.source} for ${owner}` };
    }
    const own = unitTestLimit(file, { home, platform, arch, moves });
    if (own.ms > test.ms) test = own;
  }
  return { unit, test };
}

const testRows = (home, platform, arch, moves = new Map()) => readJsonLines(path.join(home, "test-timings.jsonl"))
  .filter((row) => row.test !== undefined && row.platform === platform && row.arch === arch)
  .map((row) => ({ ...row, file: moves.get(row.file) ?? row.file }));

export function movedTestFiles(root, { home = defaultHome() } = {}) {
  const gone = (file) => !existsSync(path.join(root, file));
  const moves = new Map();
  if (!readJsonLines(path.join(home, "test-timings.jsonl")).some((row) => row.test !== undefined && gone(row.file))) return moves;
  let log;
  try {
    log = execFileSync("git", ["log", "--topo-order", "--reverse", "--diff-filter=R", "-M", "--name-status", "-z", "--format=", "--", "*.test.*"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return moves;
  }
  const fields = log.split("\0");
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const [from, to] = fields.slice(at + 1, at + 3);
    for (const [old, present] of moves) if (present === from) moves.set(old, to);
    moves.set(from, to);
  }
  return new Map([...moves].filter(([old]) => gone(old)));
}

function limitFrom(rows) {
  const passes = rows.filter((row) => row.result === "pass").slice(-RECENT_PASSES);
  let [ms, source] = [TEST_LIMIT_MS, "default"];
  if (passes.length >= LEARN_FROM_PASSES) [ms, source] = [Math.max(TEST_LIMIT_MS, Math.ceil((TEST_LIMIT_FACTOR * Math.max(...passes.map((row) => row.ms))) / 1000) * 1000), "learned"];
  const timeouts = rows.slice(rows.findLastIndex((row) => row.result === "pass") + 1).filter((row) => row.timedOut).length;
  if (timeouts === 0) return { ms, source };
  return { ms: Math.min(UNIT_LIMIT_CEILING_MS, ms * 2 ** timeouts), source: `${source}, grown after ${timeouts} timeout${timeouts === 1 ? "" : "s"}` };
}

export function runDeadline(env) {
  const seconds = Number(env.STORYTREE_TEST_DEADLINE);
  return env.STORYTREE_TEST_DEADLINE && Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

export function withinDeadline(limit, deadline, now = Date.now()) {
  if (deadline === undefined || deadline - now >= limit.ms) return limit;
  return { ms: Math.max(0, deadline - now), source: "cut to the run's deadline", cut: true };
}

export function setUnitLimit(unit, ms, { reason, home = defaultHome() }) {
  if (!reason?.trim()) throw new Error("a unit's deadline is set with a reason, shown on every run it applies to");
  if (!(ms > 0)) throw new Error(`a deadline is a positive time, not ${ms}`);
  writeLimits(home, { ...readLimits(home), [unit]: { ms, reason: reason.trim(), at: new Date().toISOString() } });
}

export function clearUnitLimit(unit, { home = defaultHome() } = {}) {
  const { [unit]: _, ...rest } = readLimits(home);
  writeLimits(home, rest);
}

function readLimits(home) {
  try {
    return JSON.parse(readFileSync(limitsFile(home), "utf8"));
  } catch {
    return {};
  }
}

function writeLimits(home, limits) {
  mkdirSync(home, { recursive: true });
  writeFileSync(limitsFile(home), `${JSON.stringify(limits, null, 2)}\n`);
}

function readJsonLines(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

export async function withMacRetry(runOnce, { platform = process.platform, timeLeft = () => true } = {}) {
  const first = await runOnce();
  if (platform !== "darwin" || !first.timedOut || first.cut || first.exitHung?.length > 0 || !timeLeft()) return first;
  const second = await runOnce();
  const both = (key) => [...(first[key] ?? []), ...(second[key] ?? [])];
  const output = second.output === undefined ? undefined : `${first.output ?? ""}${second.output}`;
  return { ...second, tests: both("tests"), unloaded: both("unloaded"), output, firstTry: first };
}

export function unitReason(run, root) {
  if (run.firstTry !== undefined) {
    const { firstTry, ...second } = run;
    return `first try ${unitReason(firstTry, root)}; second try: ${unitReason(second, root)}`;
  }
  const timeouts = (run.tests ?? []).filter((test) => test.timedOut);
  const killedMidTest = new Set((run.running ?? []).filter(({ name }) => name !== undefined).map(({ file }) => file));
  const spared = (run.spared ?? []).filter(({ file }) => !killedMidTest.has(file)).map(({ file, seconds, unread }) => `; ${path.relative(root, file).replaceAll("\\", "/")}: its exit was waited on ${seconds.toFixed(1)} s past its last test, spared because ${unread ? "no process listing had landed to say its unit was quiet" : "its unit was busy"}`).join("");
  const reason = `${unitRowReason(run, root)}${run.skipped > 0 ? `, ${run.skipped} skipped` : ""}${spared}`;
  if (timeouts.length === 0) return reason;
  return `${reason}; timed out at the per-test limit of ${run.testLimitMs / 1000} s (${run.testLimitSource}): ${timeouts.map(({ file, name }) => `${file} › ${name}`).join("; ")}`;
}

function unitRowReason({ ms, timedOut, running = [], idle = [], exitHung = [], unitLimitMs, limitSource, startsHidden }, root) {
  const took = `${(ms / 1000).toFixed(1)} s`;
  const limit = `limit ${unitLimitMs / 1000} s${limitSource ? `, ${limitSource}` : ""}`;
  const shown = (file) => path.relative(root, file).replaceAll("\\", "/");
  if (exitHung.length > 0) {
    const killed = running.filter(({ name }) => name !== undefined).map(({ file, name }) => `killed mid-test: ${shown(file)} › ${name}`).join("; ");
    return `failed after ${took} (${limit}), killed; ${exitHung.map((file) => `${shown(file)}: its last reported test ended, and its process sat idle without exiting`).join("; ")} (a handle left open or an exit that hangs, or a test waiting in a synchronous call that uses no CPU)${killed ? `; ${killed}` : ""}`;
  }
  if (!timedOut) return limitSource ? `${took} (${limit})` : took;
  const testRunning = running.some(({ name }) => name !== undefined);
  const named = running.filter(({ file }) => testRunning || !idle.includes(file)).map(({ file, name }) => {
    const shown = file ? path.relative(root, file).replaceAll("\\", "/") : "(unknown file)";
    return name === undefined ? `${shown} (outside any test)` : `${shown} › ${name}`;
  });
  const idled = idle.map((file) => `${shown(file)}: its last reported test ended, and its process sat idle without exiting`);
  const parts = [...(named.length > 0 ? [`still running: ${named.join("; ")}`] : []), ...idled];
  const nothingSeen = startsHidden ? "the caller's own --test-reporter shows none, so test starts were not visible and slow and stuck cannot be told apart" : "no test had started or all had ended; a file may be stuck loading";
  const what = parts.length > 0 ? parts.join("; ") : nothingSeen;
  return `timed out after ${took} (${limit}), killed; ${what}`;
}

export function recordTimings(units, { home = defaultHome(), jobs = 1, trimAt = TRIM_TIMINGS_AT, tests = [], moves } = {}) {
  const at = new Date().toISOString();
  const file = path.join(home, "test-timings.jsonl");
  const { platform, arch } = process;
  const held = new Set(tests.length === 0 ? [] : testRows(home, platform, arch, moves).map((row) => JSON.stringify([row.file, row.test])));
  const lines = [
    ...Object.entries(units).map(([unit, { result, ms, timedOut = false }]) => JSON.stringify({ at, platform, arch, unit, result, ms, timedOut, jobs })),
    ...tests
      .filter((test) => test.timedOut || (test.result === "pass" && (test.ms >= TEST_LIMIT_MS / TEST_LIMIT_FACTOR || held.has(JSON.stringify([test.file, test.name])))))
      .map(({ file: testFile, name, result, ms, timedOut }) => JSON.stringify({ at, platform, arch, file: testFile, test: name, result, ms, timedOut })),
  ];
  if (lines.length === 0) return;
  mkdirSync(home, { recursive: true });
  appendFileSync(file, `${lines.join("\n")}\n`);
  const rows = readJsonLines(file);
  if (rows.length <= trimAt) return;
  const seen = new Map();
  const kept = rows.toReversed().filter((row) => {
    const key = JSON.stringify(row.test === undefined ? [row.unit, row.platform, row.arch, row.jobs ?? 1] : [row.file, row.test, row.platform, row.arch]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    return seen.get(key) <= TIMING_ROWS_KEPT;
  });
  writeFileSync(file, `${kept.toReversed().map((row) => JSON.stringify(row)).join("\n")}\n`);
}

export function recentPassTimes({ home = defaultHome(), platform = process.platform, arch = process.arch } = {}) {
  const passes = new Map();
  for (const row of readJsonLines(path.join(home, "test-timings.jsonl"))) {
    if (row.unit === undefined || row.result !== "pass" || row.platform !== platform || row.arch !== arch) continue;
    passes.set(row.unit, [...(passes.get(row.unit) ?? []), row.ms].slice(-LEARN_FROM_PASSES));
  }
  return new Map([...passes].map(([unit, times]) => [unit, Math.max(...times)]));
}
