import { readdirSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";

export const DEFAULT_JOBS = 2;

const EMULATED = "default: this machine's test Postgres runs under x64 emulation, which two units at once overload";

export function testJobs({ flag, env = process.env, cpus = availableParallelism(), platform = process.platform, arch = process.arch } = {}) {
  const [value, source] = flag !== undefined ? [flag, "--jobs"] : env.STORYTREE_TEST_JOBS ? [env.STORYTREE_TEST_JOBS, "STORYTREE_TEST_JOBS"] : [undefined, "default"];
  if (value === undefined && platform === "win32" && arch === "arm64") return { jobs: 1, source: EMULATED };
  if (value === undefined) return { jobs: Math.max(1, Math.min(DEFAULT_JOBS, cpus - 1)), source };
  const jobs = Number(value);
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error(`${source} is a whole number of units to test at once, at least 1, not ${JSON.stringify(value)}`);
  return { jobs, source };
}

export function slowestFirst(units, { root, history = () => undefined }) {
  const weighed = units.map((unit, index) => ({ unit, index, ms: history(unit), bytes: testBytes(root, unit) }));
  weighed.sort((a, b) => {
    if ((a.ms === undefined) !== (b.ms === undefined)) return a.ms === undefined ? 1 : -1;
    const by = a.ms !== undefined ? b.ms - a.ms : b.bytes - a.bytes;
    return by || a.index - b.index;
  });
  return weighed.map(({ unit }) => unit);
}

export function takeShard(argv) {
  let shard;
  let refusal;
  const rest = argv.filter((arg) => {
    if (!arg.startsWith("--shard=")) return true;
    const [, index, count] = /^--shard=(\d+)\/(\d+)$/.exec(arg) ?? [];
    if (Number(count) >= 2 && Number(index) >= 1 && Number(index) <= Number(count)) shard = { index: Number(index), count: Number(count) };
    else refusal ??= `${arg}: give --shard=<i>/<n> to run shard i of n, with n at least 2 and i from 1 to n`;
    return false;
  });
  return { shard, argv: rest, refusal };
}

export function shardUnits(units, count, { history = () => undefined, stated = () => undefined } = {}) {
  const known = units.map(history).filter((ms) => ms !== undefined).sort((a, b) => a - b);
  const median = known.length === 0 ? 1 : known[Math.floor((known.length - 1) / 2)];
  const weighed = units.map((unit, index) => ({ unit, index, ms: history(unit) ?? (stated(unit) || median) }));
  weighed.sort((a, b) => b.ms - a.ms || a.index - b.index);
  const shards = Array.from({ length: count }, () => ({ ms: 0, units: [] }));
  for (const { unit, ms } of weighed) {
    const lightest = shards.reduce((best, shard) => (shard.ms < best.ms ? shard : best));
    lightest.ms += ms;
    lightest.units.push(unit);
  }
  return shards.map((shard) => shard.units);
}

export function shardPlan(shards) {
  return shards.map((units, i) => `shard ${i + 1}/${shards.length}: ${units.join(", ") || "none"}\n`).join("");
}

function testBytes(root, unit) {
  const at = path.join(root, unit);
  let total = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.test\.(ts|mjs)$/.test(entry.name)) total += statSync(file).size;
    }
  };
  try {
    if (statSync(at).isFile()) return statSync(at).size;
  } catch {
    return 0;
  }
  walk(path.join(at, "src"));
  return total;
}

export async function runPool(units, jobs, run, { stopped = () => false, alone = () => false } = {}) {
  const queue = units.filter((unit) => !alone(unit));
  const lane = async () => {
    while (queue.length > 0 && !stopped()) await run(queue.shift());
  };
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, lane));
  for (const unit of units.filter(alone)) if (!stopped()) await run(unit);
}
