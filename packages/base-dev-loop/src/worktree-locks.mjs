import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { lockOn, sleepSync } from "./live-lock.mjs";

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
