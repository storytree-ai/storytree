import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { storytreeHome as defaultHome } from "./whole-runs/index.mjs";

export const UNIT_LIMIT_MS = 180_000;
const CLOUD_UNIT_LIMIT_MS = 810_000;
export const UNIT_LIMIT_FLOOR_MS = 60_000;
export const UNIT_LIMIT_CEILING_MS = 900_000;
const BROWSER_FILE_MS = 60_000;
export const LEARN_FROM_PASSES = 5;
export const RECENT_PASSES = 20;
const limitsFile = (home) => path.join(home, "test-limits.json");
const checkout = fileURLToPath(new URL("../../..", import.meta.url));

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

export function unitLimit(unit, { root = checkout, home = defaultHome(), platform = process.platform, arch = process.arch, env = process.env, jobs = 1, browserFiles } = {}) {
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
  if (browserFiles !== undefined && !set) {
    const base = defaultUnitLimit(env);
    if (base.ms > ms) [ms, source] = [base.ms, base.source];
    if (browserFiles * BROWSER_FILE_MS > ms) [ms, source] = [browserFiles * BROWSER_FILE_MS, `${BROWSER_FILE_MS / 1000} s a browser file`];
    ms = Math.min(UNIT_LIMIT_CEILING_MS, ms);
  }
  const lastPass = rows.findLastIndex((row) => row.result === "pass");
  const kills = rows.slice(lastPass + 1).filter((row) => row.timedOut).length;
  if (kills === 0) return { ms, source };
  return { ms: Math.min(UNIT_LIMIT_CEILING_MS, ms * 2 ** kills), source: `${source}, grown after ${kills} kill${kills === 1 ? "" : "s"}` };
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

export function readJsonLines(file) {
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
