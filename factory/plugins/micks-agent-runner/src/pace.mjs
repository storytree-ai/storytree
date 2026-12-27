import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";

import { LANE, poolConfig } from "./pool-config.mjs";

const GiB = 1024 ** 3;

export function roomOf(reading, { reserve = LANE, lane = LANE } = {}) {
  const { cores, load1, load5, memAvailable } = reading;
  const busy = Math.max(load1, load5);
  const shares = [];
  if (cores && Number.isFinite(busy)) shares.push((cores - busy - reserve.cores) / lane.cores);
  if (Number.isFinite(memAvailable)) shares.push((memAvailable - reserve.memoryBytes) / lane.memoryBytes);
  return Math.max(0, Math.min(Infinity, ...shares.map(Math.floor)));
}

export const capacityOf = ({ pin, running, room }) => Math.min(pin ?? Infinity, running + room);

export function describeReading(reading, reserve = LANE) {
  const { cores, load1, load5, memAvailable } = reading;
  const busy = Math.max(load1, load5);
  const free = [];
  if (cores && Number.isFinite(busy)) free.push(`free CPU ${(cores - busy).toFixed(1)} cores`);
  if (Number.isFinite(memAvailable)) free.push(`free memory ${(memAvailable / GiB).toFixed(1)} GB`);
  return [...free, `reserve ${reserve.cores} cores and ${(reserve.memoryBytes / GiB).toFixed(1)} GB`].join(", ");
}

export async function readBoxReading({ cores = availableParallelism(), readText = (path) => readFile(path, "utf8") } = {}) {
  const [load, memory] = await Promise.all(["/proc/loadavg", "/proc/meminfo"].map((path) => readText(path).catch(() => "")));
  const [load1, load5] = load.split(/\s+/).map((part) => (part ? Number(part) : NaN));
  const available = Number(memory.match(/^MemAvailable:\s+(\d+)/m)?.[1]);
  return { cores, load1, load5, memAvailable: available * 1024 };
}

export function boxRoom({ engines, reading = readBoxReading, reserve, say }) {
  let said;
  return async () => {
    if (!(await engines())) return false;
    let open = true, key, line;
    try {
      const seen = await reading();
      open = roomOf(seen, { reserve }) >= 1;
      key = open ? "open" : "held";
      line = `${open ? "room open" : "holding back fix sessions"}: ${describeReading(seen, reserve)}`;
    } catch (error) { key = "unread"; line = `box readings unread (${String(error.message).split("\n")[0]}): starting fix sessions as usual`; }
    if (key !== said) { said = key; say(line); }
    return open;
  };
}

export async function secondRunRoom({ env = process.env, reading = readBoxReading, reserve = poolConfig({ env }).reserve } = {}) {
  try {
    const seen = await reading();
    const said = describeReading(seen, reserve);
    const room = roomOf(seen, { reserve });
    return { room: Number.isFinite(room) && room >= 1, said };
  } catch (error) {
    return { room: false, said: `unread (${String(error.message).split("\n")[0]})` };
  }
}
