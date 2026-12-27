import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { renameIntoPlaceSync } from "@storytree/file-replacement";

export const MANAGER_RUN_LEASE = "session-manager-run";

export const wakesDir = (runsDir) => path.join(runsDir, "wakes");

export function recordWake(dir, { reason, at }) {
  mkdirSync(dir, { recursive: true });
  const name = `${String(at).replace(/[^0-9A-Za-z]/g, "-")}-${randomBytes(4).toString("hex")}.json`;
  const partial = path.join(dir, `${name}.partial`);
  writeFileSync(partial, JSON.stringify({ reason, at }));
  renameIntoPlaceSync(partial, path.join(dir, name));
}

export async function takeWakes(dir) {
  let names;
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  if (names.length === 0) return [];
  const taken = [];
  mkdirSync(path.join(dir, "taken"), { recursive: true });
  for (const name of names.sort()) {
    try {
      const wake = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
      renameSync(path.join(dir, name), path.join(dir, "taken", name));
      taken.push(wake);
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
  }
  return taken.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
