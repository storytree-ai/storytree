import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const unitTempPrefix = (pid = process.pid) => `st-unit-${pid}-`;
export const SWEEP_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const UNIT_TEMP = /^st-unit-(\d+)-/;
const SCRATCH = /^(?:storytree|st-unit)-(?:.*-)?[A-Za-z0-9]{6}$/;
const DEPTH = 4;
const READ_TRIES = 3;

export function serversUnder(folder, log = () => {}, host) {
  const on = hostWith(host);
  const found = [];
  const walk = (dir, left) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((entry) => entry.name === "PG_VERSION")) {
      const pid = postmasterPid(dir);
      if (pid === undefined) return;
      const server = isPostmaster(pid, dir, log, on);
      if (server !== false) found.push({ dataDir: dir, pid, ...(server === undefined && { unread: true }) });
      return;
    }
    if (left === 0) return;
    for (const entry of entries) if (entry.isDirectory() && !entry.isSymbolicLink()) walk(path.join(dir, entry.name), left - 1);
  };
  walk(folder, DEPTH);
  return found;
}

export function killWindowsTree(pid, host) {
  const { run, kill } = hostWith(host);
  try {
    run("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore", timeout: 3_000 });
  } catch {
    kill(pid, "SIGKILL");
  }
}

export function stopServersUnder(folder, { keep = () => false, onLeft = () => {}, log = () => {}, host } = {}) {
  const on = hostWith(host);
  const stopped = [];
  for (const server of serversUnder(folder, log, on)) {
    if (server.unread) onLeft(server);
    if (server.unread || keep(server)) continue;
    let failure = "";
    try {
      if (on.platform === "win32") killWindowsTree(server.pid, on);
      else on.kill(server.pid, "SIGQUIT");
    } catch (error) {
      failure = `: ${error.message}`;
    }
    for (const until = on.now() + 10_000; isAlive(server.pid, on) && on.now() < until; ) on.pause(50);
    if (isAlive(server.pid, on)) {
      log(`could not stop the Postgres (pid ${server.pid}) on ${server.dataDir}${failure}`);
      onLeft(server);
    } else stopped.push(server);
  }
  return stopped;
}

export function endUnitTemp(temp, { log = () => {}, host } = {}) {
  const left = [];
  stopServersUnder(temp, { onLeft: (server) => left.push(server), log, host });
  if (left.length > 0) log(keptLine(temp, left));
  else void removeWhenFree(temp, { log: (message) => log(`the unit's temp folder: ${message}`) });
}

function keptLine(at, servers) {
  const why = servers.some((server) => server.unread) ? "a live Postgres may use it, as its command line could not be read" : "its Postgres is still running, as it could not be stopped";
  return `kept ${at}: ${why}`;
}

export function sweepLeftovers({ tmp = tmpdir(), now = Date.now(), log = () => {}, host } = {}) {
  const on = hostWith(host);
  const swept = { stopped: [], removed: [] };
  let entries;
  try {
    entries = readdirSync(tmp, { withFileTypes: true });
  } catch {
    return swept;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !SCRATCH.test(entry.name)) continue;
    const at = path.join(tmp, entry.name);
    const run = UNIT_TEMP.exec(entry.name);
    if (run !== null && isAlive(Number(run[1]), on)) continue;
    const goneRun = run !== null;
    const left = [];
    swept.stopped.push(...stopServersUnder(at, { keep: (server) => !goneRun && ownerAlive(server.dataDir, on), onLeft: (server) => left.push(server), log, host: on }));
    const servers = goneRun ? left : serversUnder(at, log, on);
    if (servers.some((server) => goneRun || server.unread)) log(keptLine(at, servers));
    if (servers.length > 0 || (!goneRun && now - modified(at) < SWEEP_AGE_MS)) continue;
    void removeWhenFree(at, { log });
    if (!existsSync(at)) swept.removed.push(at);
  }
  if (swept.stopped.length > 0) log(`stopped ${swept.stopped.length} Postgres server(s) a gone run left running in ${tmp}`);
  if (swept.removed.length > 0) log(`removed ${swept.removed.length} scratch folder(s) a gone or old run left in ${tmp}`);
  return swept;
}

const HELD = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]);

export function removeFolder(at, { budgetMs = 10_000, rm = removeAll, now = Date.now, pause = sleep } = {}) {
  for (const until = now() + budgetMs; ; ) {
    try {
      rm(at);
      return;
    } catch (error) {
      if (!HELD.has(error.code) || now() >= until) throw error;
      pause(100);
    }
  }
}

export function removeWhenFree(at, { log = () => {}, retryMs = 1_000, rm = removeAll, ...options } = {}) {
  try {
    removeFolder(at, { ...options, rm });
    return Promise.resolve(true);
  } catch (error) {
    if (!HELD.has(error.code)) {
      log(`could not remove ${at}: ${error.message}`);
      return Promise.resolve(false);
    }
    log(`${at} is still held (${error.message}); removing it once it lets go`);
  }
  return new Promise((resolve) => {
    const retry = () => {
      try {
        rm(at);
        resolve(true);
      } catch (error) {
        if (HELD.has(error.code)) return void setTimeout(retry, retryMs).unref();
        log(`could not remove ${at}: ${error.message}`);
        resolve(false);
      }
    };
    setTimeout(retry, retryMs).unref();
  });
}

function removeAll(target) {
  rmSync(target, { recursive: true, force: true });
}

function postmasterPid(dataDir) {
  try {
    const pid = Number(readFileSync(path.join(dataDir, "postmaster.pid"), "utf8").split(/\r?\n/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function ownerAlive(dataDir, on) {
  const owner = `${dataDir}.owner.json`;
  if (!existsSync(owner)) return false;
  try {
    return isAlive(JSON.parse(readFileSync(owner, "utf8")).pid, on);
  } catch {
    return false;
  }
}

function isPostmaster(pid, dataDir, log, on) {
  if (!isAlive(pid, on)) return false;
  if (on.platform === "win32") return isWindowsPostmaster(pid, dataDir, log, on);
  try {
    if (on.platform === "linux") {
      const comm = (of) => readFileSync(`/proc/${of}/comm`, "utf8");
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      return comm(pid).includes("postgres") && !(parent > 1 && isAlive(parent, on) && comm(parent).includes("postgres"));
    }
    const [parent, ...name] = read(on, "ps", ["-p", String(pid), "-o", "ppid=,comm="]).trim().split(/\s+/);
    if (!/postgres/.test(name.join(" "))) return false;
    return !(Number(parent) > 1 && /postgres/.test(read(on, "ps", ["-p", parent, "-o", "comm="])));
  } catch {
    return false;
  }
}

function isWindowsPostmaster(pid, dataDir, log, on) {
  const server = `the Postgres (pid ${pid}) on ${dataDir}`;
  for (let at = 1; at <= READ_TRIES; at++) {
    if (at > 1) on.pause(200);
    const answer = readWindowsPostmaster(pid, on);
    if (answer !== undefined) return answer;
    if (!isAlive(pid, on)) return false;
    log(`could not read the command line of ${server}, try ${at} of ${READ_TRIES}`);
  }
  log(`did not stop ${server}: its command line could not be read`);
  return undefined;
}

function readWindowsPostmaster(pid, on) {
  try {
    const listed = read(on, "tasklist", ["/fi", `PID eq ${pid}`, "/fo", "csv", "/nh"]);
    if (listed.trim() === "") return undefined;
    if (!/postgres/i.test(listed)) return false;
    const line = read(on, "powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]);
    return line.trim() === "" ? undefined : /postgres/i.test(line) && !/--fork/i.test(line);
  } catch {
    return undefined;
  }
}

function hostWith({ platform = process.platform, run = execFileSync, kill = (pid, signal) => process.kill(pid, signal), now = Date.now, pause = sleep } = {}) {
  return { platform, run, kill, now, pause };
}

function read(on, command, args) {
  return on.run(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function isAlive(pid, on) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    on.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function modified(at) {
  try {
    return statSync(at).mtimeMs;
  } catch {
    return 0;
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
