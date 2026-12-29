import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { lockOn, signalled } from "./worktree-locks.mjs";

const TOKEN = randomUUID();

export async function takeWorktreeRun(work, { what, log = console.log, everyMs = 1000, stopped = () => false }) {
  mkdirSync(work, { recursive: true });
  const file = path.join(work, "run.json");
  const record = JSON.stringify({ pid: process.pid, token: TOKEN, run: randomUUID(), what, startedAt: new Date().toISOString() });
  const lock = lockOn(file, record, { patience: { boundMs: 5_000, pollMs: Math.min(everyMs, 100) }, isLive: alive });
  let said;
  try {
    for (let taken = lock.take(); !taken.held; taken = lock.take()) {
      const { holder } = taken;
      const who = holder === null ? `a run whose record could not be read (${file})` : `another pnpm test (pid ${holder.pid}, ${holder.what}, started ${holder.startedAt})`;
      const line = `waiting for ${who} in this worktree, which holds its test Postgres (${path.join(path.basename(work), "data")}); this run starts once it ends`;
      if (line !== said) log(line);
      said = line;
      await new Promise((resolve) => setTimeout(resolve, everyMs));
      if (stopped()) return { stopped: true };
    }
  } finally {
    lock.tidyUp();
  }
  const release = () => {
    process.off("exit", release);
    lock.release();
  };
  process.on("exit", release);
  return { release };
}

export function runWhat({ root, files, units }) {
  return files.length > 0 ? `files: ${files.map((file) => path.relative(root, path.resolve(file)).replaceAll("\\", "/")).join(", ")}` : `units: ${units.join(", ")}`;
}

function alive(holder) {
  return holder.pid === process.pid ? holder.token === TOKEN : signalled(holder);
}
