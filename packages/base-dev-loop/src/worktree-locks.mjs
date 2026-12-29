import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function withLock(gitDir, update, lockMs) {
  const lock = path.join(gitDir, "storytree-fast-forward.lock");
  for (let held = false; !held;) {
    try {
      mkdirSync(lock);
      held = true;
    } catch (error) {
      if (error.code !== "EEXIST") return update();
      let age;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue;
      }
      if (age > lockMs) rmSync(lock, { recursive: true, force: true });
      else sleepSync(200);
    }
  }
  try {
    return update();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function recordAt(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

export function signalled({ pid }) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error.code === "EPERM";
  }
  return true;
}

function liveHolder(record, isLive) {
  let holder;
  try {
    holder = JSON.parse(record);
  } catch {
    return undefined;
  }
  if (!Number.isInteger(holder?.pid) || holder.pid <= 0) return undefined;
  return isLive(holder) ? holder : undefined;
}

const PASSING = new Set(["EPERM", "EACCES", "EBUSY"]);

function patiently(step, { boundMs, pollMs }) {
  for (let since; ; sleepSync(pollMs)) {
    try {
      return step();
    } catch (error) {
      since ??= Date.now();
      if (!PASSING.has(error.code) || Date.now() - since >= boundMs) throw error;
    }
  }
}

function tidy(step, patience) {
  try {
    patiently(step, patience);
  } catch {
    return;
  }
}

function claimOn(file, dead) {
  return `${file}.${createHash("sha256").update(dead).digest("hex").slice(0, 16)}`;
}

function standingHolder(file, record, isLive) {
  let found;
  try {
    found = recordAt(file);
  } catch {
    return null;
  }
  if (found === undefined || found === record) return undefined;
  return liveHolder(found, isLive) ?? standingHolder(claimOn(file, found), record, isLive);
}

function takeLock(file, scratch, record, patience, isLive) {
  for (;;) {
    try {
      linkSync(scratch, file);
      return undefined;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const dead = recordAt(file);
    if (dead === record) return undefined;
    if (dead === undefined) continue;
    const holder = liveHolder(dead, isLive);
    if (holder !== undefined) return holder;
    const claim = claimOn(file, dead);
    const rival = takeLock(claim, scratch, record, patience, isLive);
    if (rival !== undefined) return rival;
    try {
      if (recordAt(file) === dead) rmSync(file, { force: true });
    } finally {
      tidy(() => rmSync(claim, { force: true }), patience);
    }
  }
}

export function lockOn(file, record, { patience, isLive = signalled }) {
  const scratch = `${file}.${process.pid}.${randomUUID()}`;
  let written = false;
  const attempt = () => {
    if (!written) writeFileSync(scratch, record);
    written = true;
    return takeLock(file, scratch, record, patience, isLive);
  };
  return {
    take() {
      try {
        const holder = patiently(attempt, patience);
        return holder === undefined ? { held: true } : { holder };
      } catch (error) {
        const holder = standingHolder(file, record, isLive);
        if (holder === undefined) throw error;
        return { holder };
      }
    },
    tidyUp: () => tidy(() => rmSync(scratch, { force: true }), patience),
    release: () =>
      tidy(() => {
        if (recordAt(file) === record) rmSync(file, { force: true });
      }, patience),
  };
}

function waitForLock(lock, file, { waitMs, pollMs, log }) {
  const until = Date.now() + waitMs;
  try {
    for (let said = false; ; sleepSync(pollMs)) {
      let taken;
      try {
        taken = lock.take();
      } catch {
        return {};
      }
      if (taken.held) return taken;
      const who = taken.holder === null ? "a holder that could not be read" : `process ${taken.holder.pid}`;
      if (Date.now() >= until) return { who };
      if (!said) log(`provision-worktree: waiting for ${who}, which is installing this worktree (${file})`);
      said = true;
    }
  } finally {
    lock.tidyUp();
  }
}

export function withInstallLock(root, work, { gitDir, waitMs = 540_000, pollMs = 500, log }) {
  if (!gitDir) return work();
  const file = path.join(gitDir, "storytree-install.lock");
  const record = JSON.stringify({ pid: process.pid, token: randomUUID(), startedAt: new Date().toISOString() });
  const lock = lockOn(file, record, { patience: { boundMs: Math.min(waitMs, 5_000), pollMs } });
  const { held, who } = waitForLock(lock, file, { waitMs, pollMs, log });
  if (who) {
    const message =
      `This worktree (${root}) was not installed: ${who} still holds its install lock ${file} after ` +
      `${waitMs / 1000} s. Run the command again once that process ends; if it is not installing this worktree, delete that file.`;
    log(message);
    return { ok: false, message, code: 1 };
  }
  try {
    return work();
  } finally {
    if (held) lock.release();
  }
}
