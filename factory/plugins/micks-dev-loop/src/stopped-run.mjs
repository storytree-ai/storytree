import { readdirSync, statSync } from "node:fs";
import path from "node:path";

const LEFT_AFTER_MS = 24 * 3_600_000;
const STOP_SIGNALS = { SIGTERM: 15, SIGINT: 2, SIGHUP: 1 };
const onStopping = new Set();

async function stopping(signal) {
  await Promise.allSettled([...onStopping].map(async (clean) => clean()));
  process.exit(128 + STOP_SIGNALS[signal]);
}

export function onStop(clean) {
  if (onStopping.size === 0) for (const signal of Object.keys(STOP_SIGNALS)) process.on(signal, stopping);
  onStopping.add(clean);
  return () => {
    onStopping.delete(clean);
    if (onStopping.size === 0) for (const signal of Object.keys(STOP_SIGNALS)) process.off(signal, stopping);
  };
}

export async function sweepLeft(temp, now, prefixes, remove, log) {
  for (const entry of readdirSync(temp, { withFileTypes: true })) {
    if (!entry.isDirectory() || !prefixes.some((prefix) => entry.name.startsWith(prefix))) continue;
    const folder = path.join(temp, entry.name);
    try {
      if (now - statSync(folder).mtimeMs <= LEFT_AFTER_MS) continue;
    } catch {
      continue;
    }
    log(`removing ${folder} a stopped run left`);
    await remove(folder);
  }
}
