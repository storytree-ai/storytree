import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { poolConfig } from "micks-agent-runner/pool-config";

import { heavyLockOf } from "./reach.mjs";

const { heavyLockBusy } = await heavyLockOf().module();
export const BOX = path.join(poolConfig().lanesDir, "lag-box");
const QUIET_EVERY_MS = 60_000;
const MOST_LEFT_AFTER_MS = 120 * 60_000;

function headlessEngine(args) {
  const [program, ...rest] = /^node(\.exe)?$/.test(path.basename(args[0] ?? "")) ? args.slice(1) : args;
  const name = path.basename(program ?? "");
  return (name === "claude" && rest.some((arg) => arg === "-p" || arg === "--print")) || (name === "codex" && rest.some((arg) => arg === "exec" || arg === "e"));
}

// eslint-disable-next-line storytree/posix-commands -- only the Mint box runs lag:box, which alone lists processes here
const listProcesses = async () => (await promisify(execFile)("ps", ["-eo", "pid=,args="], { maxBuffer: 16 * 1024 * 1024 })).stdout;

const runningProcesses = async (processes) => (await processes()).split("\n").map((line) => line.trim().split(/\s+/)).filter(([pid]) => /^\d+$/.test(pid ?? ""));
const namedPids = (pids) => `${pids.length === 1 ? "pid" : "pids"} ${pids.join(", ")}`;

const BENCHMARKS = [{ name: "SlopCodeBench", runs: ([program, verb]) => path.basename(program ?? "") === "slop-code" && verb === "run" }];

function launched(args) {
  const name = path.basename(args[0] ?? "");
  if (/^python[\d.]*$/.test(name)) return args.slice(1);
  if (name === "uv" && args[1] === "run") return args.slice(2);
  return args;
}

export async function benchmarkRunning({ processes = listProcesses } = {}) {
  const running = await runningProcesses(processes);
  for (const { name, runs } of BENCHMARKS) {
    const pids = running.filter(([, ...args]) => runs(launched(args))).map(([pid]) => pid);
    if (pids.length > 0) return `${name}, ${namedPids(pids)}`;
  }
  return undefined;
}

async function readLoad() {
  const text = await readFile("/proc/loadavg", "utf8").catch(() => "");
  return { cores: availableParallelism(), load1: Number(text.split(/\s+/)[0]) };
}

export async function runningEngines({ processes = listProcesses } = {}) {
  return (await runningProcesses(processes)).filter(([, ...args]) => headlessEngine(args)).map(([pid]) => pid);
}

export async function mostStillRunning({ engines }, opened) {
  const atOpening = await engines();
  return async (at) => {
    if (at - opened < MOST_LEFT_AFTER_MS) return undefined;
    const running = new Set(await engines());
    const left = atOpening.filter((pid) => running.has(pid)).length;
    return left * 2 > atOpening.length ? `${left} of the ${atOpening.length} agent engines running when the window opened still run two hours later` : undefined;
  };
}

export async function boxBusy({ home, processes = listProcesses, load = readLoad } = {}) {
  const locked = await heavyLockBusy(home);
  if (locked !== undefined) return locked;
  const engines = await runningEngines({ processes });
  if (engines.length > 0) return `${engines.length} headless agent ${engines.length === 1 ? "engine" : "engines"} running: ${namedPids(engines)}`;
  const { cores, load1 } = await load();
  if (cores && Number.isFinite(load1) && load1 >= cores / 4) return `the box's 1-minute load ${load1.toFixed(2)} on ${cores} cores is a quarter of them or more`;
  return undefined;
}

const PAUSE_MARK = "lag:box window";

export async function holdBox(pauses, { now = () => new Date() } = {}) {
  const wrote = [];
  for (const file of pauses) {
    try {
      await writeFile(file, `${PAUSE_MARK} since ${now().toISOString()}\n`, { flag: "wx" });
      wrote.push(file);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  return wrote;
}

export async function releaseBox(pauses) {
  for (const file of pauses) {
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text?.startsWith(PAUSE_MARK)) await rm(file, { force: true });
  }
}

const TRIALS_PAUSE = path.join(homedir(), "storytree-experiments", "library-rebuild-pilot", "PAUSE2");

export function boxPauses(box, { real = BOX, trials = TRIALS_PAUSE } = {}) {
  const pool = path.join(path.dirname(box), "pool-stop");
  return box === real && existsSync(path.dirname(trials)) ? [pool, trials] : [pool];
}

export async function quietBy({ quiet, sleep, say, now }, deadline) {
  const told = new Set();
  for (;;) {
    const busy = await quiet();
    const at = now().getTime();
    if (busy === undefined || at >= await deadline(at)) return busy;
    if (!told.has(busy)) say(`lag:box: waiting for a quiet box: ${busy}`);
    told.add(busy);
    await sleep(QUIET_EVERY_MS);
  }
}

export function afterEarlierRuns({ askedBefore, quietMs, windowMs }, opened) {
  let found = opened;
  return async (at) => {
    if (await askedBefore(new Date(opened))) found = at;
    return Math.min(found + quietMs, opened + windowMs);
  };
}
