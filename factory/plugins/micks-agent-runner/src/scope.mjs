import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export function laneScope(command, { unit, memoryMax, cpu, weight, env = process.env, platform = process.platform }) {
  if (platform !== "linux" || !env.INVOCATION_ID || (!memoryMax && !cpu)) return { command };
  return { unit, command: ["systemd-run", "--user", "--scope", "--quiet", `--unit=${unit}`,
    ...(memoryMax ? ["-p", `MemoryMax=${memoryMax}`] : []), ...(cpu ? ["-p", `CPUQuota=${cpu * 100}%`] : []),
    ...(weight ? ["-p", `CPUWeight=${weight}`] : []),
    "-p", "OOMPolicy=stop", ...command] };
}

export async function killedOutOfMemory(unit, env) {
  const result = await run("systemctl", ["--user", "show", "-p", "Result", "--value", unit], { env }).then(({ stdout }) => stdout.trim(), () => "");
  await run("systemctl", ["--user", "reset-failed", unit], { env }).catch(() => {});
  return result === "oom-kill";
}

const HOLDERS = 5;
export const HOLDERS_EVERY_MS = 5_000;

export async function scopeFolder(pid, unit) {
  const path = (await readFile(`/proc/${pid}/cgroup`, "utf8").catch(() => "")).trim().split("\n").find((line) => line.startsWith("0::"))?.slice(3);
  return path?.endsWith(`/${unit}`) ? `/sys/fs/cgroup${path}` : undefined;
}

async function oomKills(folder) {
  const events = await readFile(join(folder, "memory.events"), "utf8").catch(() => null);
  return events === null ? null : Number(/^oom_kill (\d+)$/m.exec(events)?.[1] ?? 0);
}

export async function readHolders(folder) {
  if (await oomKills(folder) !== 0) return undefined;
  const pids = (await readFile(join(folder, "cgroup.procs"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  const found = [];
  for (const pid of pids) {
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    const bytes = (field) => Number(new RegExp(`^${field}:\\s+(\\d+) kB$`, "m").exec(status)?.[1] ?? NaN) * 1024;
    const rss = bytes("VmRSS");
    if (Number.isNaN(rss)) continue;
    const command = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0").filter(Boolean).join(" ");
    found.push({ pid: Number(pid), command, rss, swap: bytes("VmSwap") || 0 });
  }
  if (await oomKills(folder) !== 0) return undefined;
  return found.sort((a, b) => b.rss + b.swap - a.rss - a.swap).slice(0, HOLDERS);
}

export const LANE_RUN = "STORYTREE_LANE_RUN";
const REAP = { settleMs: 60_000, graceMs: 10_000, killWaitMs: 5_000, everyMs: 1_000 };

async function leftBehind({ group, mark }) {
  const found = [];
  for (const name of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    const status = await readFile(`/proc/${name}/stat`, "utf8").catch(() => "");
    const [state, , pgrp] = status.slice(status.lastIndexOf(")") + 2).split(" ");
    if (!status || state === "Z") continue;
    const environ = await readFile(`/proc/${name}/environ`, "utf8").catch(() => "");
    if (Number(pgrp) !== group && !environ.split("\0").includes(`${LANE_RUN}=${mark}`)) continue;
    const command = (await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "")).split("\0").filter(Boolean).join(" ");
    found.push({ pid: Number(name), command });
  }
  return found;
}

export async function reapLeftovers({ group, mark, dated, reap = REAP }) {
  if (process.platform !== "linux") return;
  const { settleMs, graceMs, killWaitMs, everyMs } = { ...REAP, ...reap };
  const pause = () => new Promise((done) => setTimeout(done, everyMs));
  const until = async (ms) => {
    const end = performance.now() + ms;
    let left = await leftBehind({ group, mark });
    while (left.length && performance.now() < end) { await pause(); left = await leftBehind({ group, mark }); }
    return left;
  };
  const signal = (pids, name) => { for (const pid of pids) try { process.kill(pid, name); } catch { } };
  const survivors = await until(settleMs);
  if (!survivors.length) return;
  signal(survivors.map((one) => one.pid), "SIGTERM");
  const stubborn = await until(graceMs);
  signal(stubborn.map((one) => one.pid), "SIGKILL");
  if (stubborn.length) await until(killWaitMs);
  const killed = new Set(stubborn.map((one) => one.pid));
  for (const { pid, command } of new Map([...survivors, ...stubborn].map((one) => [one.pid, one])).values()) {
    dated(`left running by the engine, stopped${killed.has(pid) ? " by SIGKILL" : ""}: pid ${pid} (${command})`);
  }
}
