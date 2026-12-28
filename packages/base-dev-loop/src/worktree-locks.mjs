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

function liveHolder(record) {
  let pid;
  try {
    pid = JSON.parse(record).pid;
  } catch {
    return undefined;
  }
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== "EPERM") return undefined;
  }
  return pid;
}

function takeLock(file, scratch) {
  for (;;) {
    try {
      linkSync(scratch, file);
      return undefined;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const dead = recordAt(file);
    if (dead === undefined) continue;
    const holder = liveHolder(dead);
    if (holder !== undefined) return holder;
    const claim = `${file}.${createHash("sha256").update(dead).digest("hex").slice(0, 16)}`;
    const rival = takeLock(claim, scratch);
    if (rival !== undefined) return rival;
    try {
      if (recordAt(file) === dead) rmSync(file, { force: true });
    } finally {
      rmSync(claim, { force: true });
    }
  }
}

function waitForLock(file, record, { waitMs, pollMs, log }) {
  const scratch = `${file}.${process.pid}.${randomUUID()}`;
  const until = Date.now() + waitMs;
  try {
    writeFileSync(scratch, record);
    for (let said = false; ; sleepSync(pollMs)) {
      const holder = takeLock(file, scratch);
      if (holder === undefined) return { held: true };
      if (Date.now() >= until) return { holder };
      if (!said) log(`provision-worktree: waiting for process ${holder}, which is installing this worktree (${file})`);
      said = true;
    }
  } catch {
    return {};
  } finally {
    rmSync(scratch, { force: true });
  }
}

export function withInstallLock(root, work, { gitDir, waitMs = 540_000, pollMs = 500, log }) {
  if (!gitDir) return work();
  const file = path.join(gitDir, "storytree-install.lock");
  const record = JSON.stringify({ pid: process.pid, token: randomUUID(), startedAt: new Date().toISOString() });
  const { held, holder } = waitForLock(file, record, { waitMs, pollMs, log });
  if (holder !== undefined) {
    const message =
      `This worktree (${root}) was not installed: process ${holder} still holds its install lock ${file} after ` +
      `${waitMs / 1000} s. Run the command again once that process ends; if it is not installing this worktree, delete that file.`;
    log(message);
    return { ok: false, message, code: 1 };
  }
  try {
    return work();
  } finally {
    if (held && recordAt(file) === record) rmSync(file, { force: true });
  }
}
