import { createHash, randomUUID } from "node:crypto";
import { linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import process from "node:process";

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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
