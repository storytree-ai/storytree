import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { constants, homedir, hostname } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { secondRunRoom } from "micks-agent-runner/pace";

export const HOLDER_ENV = "STORYTREE_HEAVY_LOCK_HOLDER";
export const WAIT_LIMIT_MS = 60 * 60 * 1000;
export const LIGHT_SLOTS = 2;

const homeOf = (home = process.env.STORYTREE_HOME) => home || path.join(homedir(), ".storytree", "0.3");
const lockFile = (home) => path.join(homeOf(home), "heavy-run.lock");
const leaseKey = (home, machine) => `heavy-runs:${machine}:${homeOf(home)}`;

export function machineLabel({ env = process.env, home, name = hostname() } = {}) {
  const file = path.join(homeOf(home), "container-id");
  if (env.CLAUDE_CODE_REMOTE === "true") {
    mkdirSync(path.dirname(file), { recursive: true });
    const draft = `${file}.${randomUUID()}`;
    writeFileSync(draft, randomBytes(8).toString("hex"));
    try {
      linkSync(draft, file);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      unlinkSync(draft);
    }
  } else if (!existsSync(file)) return name;
  return `${name}-${readFileSync(file, "utf8").trim()}`;
}

function readHolder(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    let old = false;
    try {
      old = Date.now() - statSync(file).mtimeMs > 5000;
    } catch {}
    return { id: "unreadable", pid: undefined, gone: old };
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function alive({ pid, gone }) {
  if (gone) return false;
  if (!Number.isInteger(pid) || pid <= 0) return true;
  return pidAlive(pid);
}

const RECORD_PREFIX = "heavy-run.whole-";
const recordFile = (file, ticket) => path.join(path.dirname(file), `${RECORD_PREFIX}${ticket}.json`);

function readRecord(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function recordHeld(file, ticket, key) {
  try {
    writeFileSync(recordFile(file, ticket), JSON.stringify({ key, pid: process.pid }));
    for (const name of readdirSync(path.dirname(file)).filter((entry) => entry.startsWith(RECORD_PREFIX))) {
      const other = path.join(path.dirname(file), name);
      const record = readRecord(other);
      if (record && !pidAlive(record.pid)) unlinkSync(other);
    }
  } catch {}
}

function branchOf(root) {
  try {
    return execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "detached HEAD";
  } catch {
    return "no branch";
  }
}

let typescript;
const loadTypescript = () => typescript ??= import("tsx/esm/api").then(({ register }) => register());

async function openLibraryLeases(home, { optional = false } = {}) {
  await loadTypescript();
  const { locateLibrary } = await import("@storytree/project-and-caller");
  const { connect } = await import("@storytree/library");
  const { ConnectionError } = await import("@storytree/library/connection-error");
  const { leasesPool } = await import("@storytree/leases");
  const where = locateLibrary({ home: homeOf(home) });
  if (!where.found) {
    if (optional) return undefined;
    throw new ConnectionError("unreachable", where.message);
  }
  const server = await connect(where.connect);
  try {
    return { db: await leasesPool(server), close: () => server.close() };
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
}

async function asLeaseOutage(error) {
  const [{ LeaseOutage }, { isUnreachable }] = await Promise.all([import("@storytree/leases"), import("@storytree/library/connection-error")]);
  return error instanceof LeaseOutage || !isUnreachable(error) ? error : new LeaseOutage(error);
}

async function openLeases(home, leases, optional = false) {
  try {
    return await leases(home, { optional });
  } catch (error) {
    throw await asLeaseOutage(error);
  }
}

function reasonOf(holder) {
  try {
    const parsed = JSON.parse(holder.reason);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function describe(holder) {
  const reason = reasonOf(holder);
  const branch = reason.branch ?? holder.branch ?? (Object.keys(reason).length === 0 ? holder.reason : undefined) ?? "an unknown run";
  const root = reason.root ?? holder.root;
  const since = holder.since?.toISOString?.() ?? holder.since;
  return `${branch} (pid ${holder.pid}${root ? `, ${root}` : ""}, since ${since})`;
}

async function liveQueue(db, key, machine) {
  const { queueOf, releaseLease } = await import("@storytree/leases");
  const tickets = await queueOf(db, key);
  const gone = tickets.filter((entry) => entry.machine === machine && !pidAlive(entry.pid));
  for (const entry of gone) await releaseLease(db, entry.ticket);
  const removed = new Set(gone.map((entry) => entry.ticket));
  return tickets.filter((entry) => !removed.has(entry.ticket));
}

export async function clearAbandonedHeavyLock(home, leases = openLibraryLeases, { env = process.env, machine = machineLabel({ env, home }) } = {}) {
  const opened = await openLeases(home, leases, true);
  if (opened === undefined) return;
  try {
    await liveQueue(opened.db, leaseKey(home, machine), machine);
  } catch (error) {
    throw await asLeaseOutage(error);
  } finally {
    await opened.close();
  }
}

async function readLiveQueue(home, leases, machine, read) {
  const opened = await openLeases(home, leases, true);
  if (opened === undefined) return undefined;
  try {
    return read(await liveQueue(opened.db, leaseKey(home, machine), machine));
  } catch (error) {
    throw await asLeaseOutage(error);
  } finally {
    await opened.close();
  }
}

export async function heavyRunAskedBy(at, home, leases = openLibraryLeases, { env = process.env, machine = machineLabel({ env, home }) } = {}) {
  return (await readLiveQueue(home, leases, machine, (tickets) => tickets.some((entry) => entry.since <= at))) ?? false;
}

export async function heavyLockBusy(home, log = () => {}, leases = openLibraryLeases, { env = process.env, machine = machineLabel({ env, home }) } = {}) {
  return readLiveQueue(home, leases, machine, (tickets) => {
    const holders = tickets.filter((entry) => entry.heldAt !== undefined);
    const waiting = tickets.length - holders.length;
    if (holders.length === 0 && waiting === 0) return undefined;
    const waits = `${waiting} ${waiting === 1 ? "run waits" : "runs wait"} on it`;
    return holders.length ? `the heavy-run lock is held by ${holders.map(describe).join(" and ")}, and ${waits}` : `the heavy-run lock is free, but ${waits}`;
  });
}

function queueWait({ db, key, label, me, file, log, waitMs, pollMs, stopped }) {
  let deadline = Date.now() + waitMs;
  let waitingFor;
  let lastBlocker;
  let lastAhead;
  return async () => {
    const tickets = await liveQueue(db, key, label);
    const mine = tickets.find((entry) => reasonOf(entry).id === me.id);
    const before = mine === undefined ? tickets : tickets.slice(0, tickets.indexOf(mine));
    const blocker = before.find((entry) => entry.heldAt !== undefined) ?? before.at(-1);
    const waitingAhead = before.filter((entry) => entry.heldAt === undefined).length;
    if (blocker !== undefined) {
      lastBlocker = blocker;
      if (blocker.ticket !== waitingFor) {
        waitingFor = blocker.ticket;
        const behind = waitingAhead ? `, ${waitingAhead} run${waitingAhead === 1 ? "" : "s"} queued ahead` : "";
        log(`heavy-run lock: waiting for ${describe(blocker)} to finish${behind} (${file})`);
      }
    }
    if (lastAhead !== undefined && before.length < lastAhead) deadline = Date.now() + waitMs;
    lastAhead = before.length;
    if (stopped()) throw new Error("interrupted while waiting for the heavy-run lock");
    if (Date.now() >= deadline) {
      const blockerText = blocker ?? lastBlocker;
      throw new Error(`gave up after ${Math.round(waitMs / 60000)} min waiting for the heavy-run lock${blockerText ? ` held by ${describe(blockerText)}` : ""}: its queue had not moved in that time; if it is not running, delete ${file}`);
    }
    await delay(pollMs);
  };
}

export async function acquireHeavyLock({ root, what, log = console.log, waitMs = WAIT_LIMIT_MS, pollMs = 500, stopped = () => false, scope, env = process.env, leases = openLibraryLeases, machine, headroom = () => secondRunRoom({ env }) } = {}) {
  const home = homeOf(env.STORYTREE_HOME);
  const file = lockFile(home);
  const label = machine ?? machineLabel({ env, home });
  const key = leaseKey(home, label);
  const inherited = env[HOLDER_ENV];
  if (inherited && lightSlots(file).some((held) => readHolder(held)?.id === inherited)) return () => {};
  if (/^\d+$/.test(inherited)) {
    const record = readRecord(recordFile(file, inherited));
    if (record?.key === key && pidAlive(record.pid)) return () => {};
  }
  const me = { id: randomUUID(), pid: process.pid, branch: branchOf(root), root, what };
  if (scope === "files" && (!inherited || !/^\d+$/.test(inherited))) return acquireLightSlot({ file, me, log, waitMs, pollMs, stopped, env });
  const opened = await openLeases(home, leases);
  const { db, close } = opened;
  if (inherited) {
    try {
      const held = (await liveQueue(db, key, label)).some((entry) => entry.ticket === inherited && entry.heldAt !== undefined);
      if (held) {
        await close();
        return () => {};
      }
      if (scope === "files") {
        await close();
        return acquireLightSlot({ file, me, log, waitMs, pollMs, stopped, env });
      }
    } catch (error) {
      await close().catch(() => {});
      throw await asLeaseOutage(error);
    }
  }
  const { takeLease, queueOf, releaseLease } = await import("@storytree/leases");
  const sleep = queueWait({ db, key, label, me, file, log, waitMs, pollMs, stopped });
  let lease;
  let said;
  try {
    lease = await takeLease({
      db,
      key,
      capacity: async () => {
        const answer = await Promise.resolve().then(headroom).catch(() => ({ room: false }));
        said = answer.said;
        return answer.room ? 2 : 1;
      },
      policy: "queue",
      holder: { reason: JSON.stringify(me), machine: label, pid: process.pid },
      alive: pidAlive,
      sleep,
      pollMs,
    });
  } catch (error) {
    const tickets = await queueOf(db, key).catch(() => []);
    const mine = tickets.find((entry) => reasonOf(entry).id === me.id);
    if (mine !== undefined) await releaseLease(db, mine.ticket).catch(() => {});
    await close().catch(() => {});
    throw await asLeaseOutage(error);
  }
  if (lease.inUse >= 1) log(`heavy-run lock: a second whole run, admitted on the machine's headroom (${said})`);
  env[HOLDER_ENV] = lease.ticket;
  recordHeld(file, lease.ticket, key);
  let released;
  return () => {
    if (env[HOLDER_ENV] === lease.ticket) delete env[HOLDER_ENV];
    try {
      unlinkSync(recordFile(file, lease.ticket));
    } catch {}
    return released ??= lease.release().catch(() => {}).then(() => close()).catch(() => {});
  };
}

const lightSlots = (file) => Array.from({ length: LIGHT_SLOTS }, (_, index) => path.join(path.dirname(file), `heavy-run.light-${index + 1}.lock`));

async function acquireLightSlot({ file, me, log, waitMs, pollMs, stopped, env }) {
  const slots = lightSlots(file);
  mkdirSync(path.dirname(file), { recursive: true });
  let deadline = Date.now() + waitMs;
  let waitingFor;
  let heldBy;
  for (;;) {
    for (const slot of slots) {
      const holder = readHolder(slot);
      if (holder !== undefined && !alive(holder)) {
        log(`heavy-run lock: ${describe(holder)}, in a light slot, is gone; taking the slot over`);
        try {
          unlinkSync(slot);
        } catch {}
      }
      try {
        writeFileSync(slot, JSON.stringify(me), { flag: "wx" });
      } catch (error) {
        if (error.code === "EEXIST" || (process.platform === "win32" && (error.code === "EPERM" || error.code === "EBUSY"))) continue;
        throw error;
      }
      env[HOLDER_ENV] = me.id;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        process.removeListener("exit", release);
        if (env[HOLDER_ENV] === me.id) delete env[HOLDER_ENV];
        try {
          if (readHolder(slot)?.id === me.id) unlinkSync(slot);
        } catch {}
      };
      process.on("exit", release);
      return release;
    }
    const blocker = readHolder(slots[0]) ?? { branch: "a light run" };
    if (blocker.id !== waitingFor) {
      waitingFor = blocker.id;
      log(`heavy-run lock: waiting for a light slot; all ${LIGHT_SLOTS} are held, ${describe(blocker)} among them (${path.dirname(file)})`);
    }
    const holders = slots.map((slot) => readHolder(slot)?.id).join(",");
    if (heldBy !== undefined && holders !== heldBy) deadline = Date.now() + waitMs;
    heldBy = holders;
    if (stopped()) throw new Error("interrupted while waiting for a light slot of the heavy-run lock");
    if (Date.now() >= deadline) throw new Error(`gave up after ${Math.round(waitMs / 60000)} min waiting for a light slot of the heavy-run lock: its queue had not moved in that time`);
    await delay(pollMs);
  }
}

export async function runHeavyCommand(command, args, { root = process.cwd(), signal, forceSignal, log = console.log } = {}) {
  const release = await acquireHeavyLock({ root, what: command, log, stopped: () => signal?.aborted });
  try {
    if (signal?.aborted) return 130;
    return await new Promise((resolve, reject) => {
      const windows = process.platform === "win32";
      const child = spawn(command, args, { cwd: root, stdio: "inherit", detached: !windows });
      const terminate = (sent) => {
        if (!child.pid) return;
        try {
          if (windows) execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", timeout: 3_000 });
          else process.kill(-child.pid, sent);
        } catch (error) {
          if (error.code !== "ESRCH" && child.exitCode === null) child.kill(sent);
        }
      };
      const stop = () => terminate("SIGINT");
      const force = () => terminate("SIGKILL");
      signal?.addEventListener("abort", stop);
      forceSignal?.addEventListener("abort", force);
      child.once("error", reject);
      child.once("close", (code, endedBy) => {
        if (signal?.aborted && !windows) force();
        signal?.removeEventListener("abort", stop);
        forceSignal?.removeEventListener("abort", force);
        resolve(signal?.aborted ? 130 : code ?? (128 + (constants.signals[endedBy] ?? 1)));
      });
    });
  } finally {
    await release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  if (!args.length || args[0] === "--help") {
    console.log("node <factory>/plugins/micks-dev-loop/src/heavy-lock.mjs -- <executable> [args...]\nRuns a command in the current directory under the machine's gate/test lock.\nArguments pass literally, without a shell; use an executable such as node.\nCtrl-C cancels; a second interruption forces the command tree to stop.");
    process.exitCode = args.length ? 0 : 1;
  } else {
    const controller = new AbortController();
    const force = new AbortController();
    const stop = () => controller.signal.aborted ? force.abort() : controller.abort();
    const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];
    for (const signal of signals) process.on(signal, stop);
    try {
      process.exitCode = await runHeavyCommand(args[0], args.slice(1), { signal: controller.signal, forceSignal: force.signal });
    } catch (error) {
      console.error(`heavy-run command: ${error.message}`);
      process.exitCode = controller.signal.aborted ? 130 : 1;
    } finally {
      for (const signal of signals) process.removeListener(signal, stop);
    }
  }
}
