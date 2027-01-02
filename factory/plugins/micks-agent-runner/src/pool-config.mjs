import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { availableParallelism, homedir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FACTORY = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
export const RUNNER = "plugins/micks-agent-runner/src";
export const BOX_RUNNER = `factory/${RUNNER}`;
export const LOCAL_RUNNER = join(FACTORY, RUNNER).replaceAll("\\", "/");
const HERE = existsSync(join(FACTORY, "storytree")) ? realpathSync(join(FACTORY, "storytree")) : resolve(FACTORY, "..");
export const MICKS_CONFIG = fileURLToPath(new URL("../box/agent-pool.json", import.meta.url));
export const configFile = (home = homedir()) => join(home, ".storytree", "agent-pool.json");
export const configIn = (home = homedir(), env = process.env) => env.AGENT_POOL_CONFIG || (existsSync(configFile(home)) ? configFile(home) : MICKS_CONFIG);

function readConfig(file) {
  let text;
  try { text = readFileSync(file, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  try { return JSON.parse(text); }
  catch (error) { throw new Error(`could not read the agent pool's configuration ${file}: ${error.message}`); }
}

function withMicksBox(raw, machineFile) {
  if (!machineFile || raw.machine) return raw;
  const { machine, machineCheckout, machineUser } = readConfig(MICKS_CONFIG);
  return { ...raw, machine, machineCheckout: raw.machineCheckout ?? machineCheckout, machineUser: raw.machineUser ?? machineUser };
}

const number = (...values) => values.map((value) => (value === undefined || value === "" ? NaN : Number(value))).find((value) => Number.isFinite(value));

export function poolConfig({ home = homedir(), env = process.env, file = configIn(home, env) } = {}) {
  const raw = withMicksBox(readConfig(file), file === configFile(home));
  const local = (path) => (path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path);
  const lanesDir = env.LANES_DIR || local(raw.lanes ?? "~/.storytree/agent-pool");
  const watcher = raw.watcher ?? {};
  return {
    file,
    machine: env.WATCH_BOX_HOST || raw.machine || undefined,
    checkout: local(raw.checkout ?? HERE),
    remoteCheckout: raw.machineCheckout ?? raw.checkout ?? HERE,
    ...(raw.machineUser ? { machineUser: raw.machineUser } : {}),
    lanesDir,
    briefsDir: raw.briefs ? local(raw.briefs) : undefined,
    addDirs: [...(raw.addDirs ?? []).map(local), lanesDir],
    sessions: number(raw.sessions),
    reserve: { cores: number(raw.reserve?.cores) ?? LANE.cores, memoryBytes: sizeOf(raw.reserve?.memory) ?? LANE.memoryBytes },
    testLine: Number.isInteger(raw.testLine) && raw.testLine >= 1 ? raw.testLine : 8,
    ...(raw.laneMemory ? { laneMemory: raw.laneMemory } : {}),
    ...(raw.laneCpu !== undefined ? { laneCpu: raw.laneCpu } : {}),
    ...(raw.credentialEnds ? { credentialEnds: raw.credentialEnds } : {}),
    models: { codex: raw.engines?.codex?.model, claude: raw.engines?.claude?.model },
    ...(raw.engines?.kimi ? { kimi: raw.engines.kimi } : {}),
    ...(typeof raw.engines?.override === "string" && raw.engines.override.trim() ? { override: raw.engines.override.trim() } : {}),
    switchAt: number(env.CODEX_STOP_AT, raw.engines?.switchAt) ?? 100,
    inactive: inactiveEngines(raw.engines ?? {}),
    alwaysOn: raw.engines?.alwaysOn,
    fallback: raw.engines?.fallback ?? [],
    identity: raw.identity?.name && raw.identity?.email ? { name: raw.identity.name, email: raw.identity.email } : undefined,
    watcher: {
      fixesPerRed: number(env.WATCH_FIX_LIMIT, watcher.fixesPerRed) ?? 2,
      fixesPerPullRequest: number(env.WATCH_FIX_CAP, watcher.fixesPerPullRequest) ?? 6,
      intervalMs: (number(env.WATCH_INTERVAL_S, watcher.intervalSeconds) ?? 60) * 1000,
    },
    machineOnly: raw.machineOnly === true,
    cloud: { enabled: raw.cloud?.enabled === true, cap: number(raw.cloud?.cap) ?? 2, ...(raw.cloud?.trigger ? { trigger: raw.cloud.trigger } : {}), ...(raw.cloud?.reviews === true ? { reviews: true } : {}) },
    projects: raw.projects?.length ? raw.projects.map((project) => projectOf(project, local)) : [{ name: "storytree" }],
  };
}

const UNITS = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

function sizeOf(value) {
  const [, amount, unit = ""] = /^(\d+(?:\.\d+)?)\s*([KMGT]?)(?:i?B)?$/i.exec(String(value ?? "").trim()) ?? [];
  return amount === undefined ? undefined : Math.round(Number(amount) * UNITS[unit.toUpperCase()]);
}

const ENGINE_NAMES = ["codex", "claude", "kimi"];

function inactiveEngines(engines) {
  const named = Object.keys(engines).some((key) => !["switchAt", "override", "alwaysOn", "fallback"].includes(key));
  return ENGINE_NAMES.filter((name) => engines[name]?.active === false || (named && !engines[name]));
}

function projectOf({ name, checkout, checks, review }, local) {
  if (!checkout && name !== "storytree") throw new Error(`the agent pool's configuration: project ${name} names no checkout`);
  return { name, ...(checkout ? { checkout: local(checkout) } : {}), ...(checks?.length ? { checks } : {}), ...(review ? { review } : {}) };
}

export const LANE = { cores: 2, memoryBytes: 3 * 1024 ** 3 };

export async function readCap({ lanesDir, sessions, readText = (path) => readFile(path, "utf8") }) {
  const pinned = Number((await readText(join(lanesDir, "night-max-lanes")).catch(() => "")).trim());
  return pinned || sessions || undefined;
}

export function laneMemoryMax({ laneMemory, box = { memoryBytes: totalmem() }, reserve = LANE, lane = LANE }) {
  return String(laneMemory || Math.max(lane.memoryBytes, box.memoryBytes - reserve.memoryBytes));
}

export async function laneCpu({ laneCpu, box = { cores: availableParallelism() }, lane = LANE }) {
  return laneCpu ?? Math.max(lane.cores, box.cores - lane.cores);
}
