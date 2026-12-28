import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import path from "node:path";

export const TEST_HEAP_MB = 1024;

export function testSlots(memoryBytes: number, cores: number, heapMb = TEST_HEAP_MB): number {
  const fitting = Math.floor(memoryBytes / 2 / (2 * heapMb * 1024 * 1024));
  return Math.max(1, Math.min(fitting, Math.max(1, cores - 1)));
}

function groupLimit(root: string, group: string): number | undefined {
  try {
    const value = Number(readFileSync(path.join(root, group, "memory.max"), "utf8").trim());
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function cgroupLimit(selfCgroup = "/proc/self/cgroup", root = "/sys/fs/cgroup"): number | undefined {
  let own: string | undefined;
  try {
    own = readFileSync(selfCgroup, "utf8").split("\n").find((line) => line.startsWith("0::"));
  } catch {
    return undefined;
  }
  if (own === undefined) return undefined;
  const limits: number[] = [];
  for (let group = path.posix.join("/", own.slice(3).trim()); ; group = path.posix.dirname(group)) {
    const limit = groupLimit(root, group);
    if (limit !== undefined) limits.push(limit);
    if (group === "/") return limits.length === 0 ? undefined : Math.min(...limits);
  }
}

export function heapCeilingMb(committed: readonly (number | undefined)[]): number | undefined {
  if (committed.length === 0 || committed.some((one) => one === undefined)) return undefined;
  return Math.min(TEST_HEAP_MB, Math.max(256, Math.ceil((2 * Math.max(...(committed as number[]))) / (1024 * 1024))));
}

let reading: { memory: number; cores: number } | undefined;

export function runSlots(heapMb = TEST_HEAP_MB, memoryBytes?: number, cores?: number): number {
  if (memoryBytes === undefined || cores === undefined) reading ??= { memory: cgroupLimit() ?? totalmem(), cores: availableParallelism() };
  return testSlots(memoryBytes ?? reading!.memory, cores ?? reading!.cores, heapMb);
}
