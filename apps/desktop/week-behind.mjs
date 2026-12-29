import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const PEAK_LIMIT_MB = Infinity;

export function weekBehindProblems({ kept, shown, deadlineMs, said, errors, ended, memory, limitMb }) {
  const problems = [];
  if (!kept) problems.push("never behind: the first start kept no reading far enough back, so the second had nothing to catch up");
  const missing = [["story", shown.story], ["session", shown.session]].filter(([, showed]) => !showed).map(([what]) => `the new ${what}`);
  const how = ended === undefined ? undefined : ended.signal === null ? `with exit code ${ended.code}` : `by ${ended.signal}`;
  if (missing.length > 0) {
    const why = how === undefined ? `within ${deadlineMs / 1000} s` : `because the app ended by itself ${how}`;
    problems.push(`did not finish loading: ${missing.join(" and ")} never showed ${why}`);
  } else if (how !== undefined) problems.push(`error: the app ended by itself ${how}`);
  problems.push(...said.map((text) => `error: the page said: ${text}`));
  problems.push(...errors.map((line) => `error: the app logged: ${line}`));
  if (!(memory?.peakMb > 0)) problems.push("no memory reading: the app's processes were never read, so their peak is unknown");
  else if (memory.peakMb > limitMb) problems.push(`memory: the app's processes peaked at ${Math.ceil(memory.peakMb)} MB together, over the limit of ${limitMb} MB`);
  return problems;
}

function read(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function childrenByParent() {
  const children = new Map();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const stat = read(`/proc/${name}/stat`);
    if (stat === undefined) continue;
    const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(Number(name));
  }
  return children;
}

function kindOf(pid) {
  const command = read(`/proc/${pid}/cmdline`) ?? "";
  const type = /(?:^|[\0 ])--type=([\w-]+)/.exec(command)?.[1];
  if (type === undefined) return read(`/proc/${pid}/comm`)?.trim() ?? "unknown";
  const service = /--utility-sub-type=([\w-]+)/.exec(command)?.[1]?.split(".").at(-1);
  return service === undefined ? type : `${type} ${service}`;
}

function heldNow(root, pgdata) {
  const children = childrenByParent();
  const counted = new Set();
  const split = {};
  const count = (pid, kind) => {
    if (counted.has(pid)) return;
    counted.add(pid);
    const kb = /^Pss:\s+(\d+) kB/m.exec(read(`/proc/${pid}/smaps_rollup`) ?? "")?.[1];
    if (kb !== undefined) {
      const named = kind(pid);
      split[named] = (split[named] ?? 0) + Number(kb) / 1024;
    }
    for (const child of children.get(pid) ?? []) count(child, kind);
  };
  const postmaster = Number(read(path.join(pgdata, "postmaster.pid"))?.split("\n")[0]);
  if (postmaster > 0) count(postmaster, () => "postgres");
  count(root, (pid) => (pid === root ? "browser" : kindOf(pid)));
  return split;
}

const tenths = (mb) => Math.round(mb * 10) / 10;

export function appMemory({ pid, pgdata, everyMs = 100 }) {
  const began = performance.now();
  const readings = [];
  let peak = { peakMb: 0, at: undefined, split: {} };
  let timer;
  const sample = () => {
    const held = Object.entries(heldNow(pid, pgdata));
    const totalMb = tenths(held.reduce((sum, [, mb]) => sum + mb, 0));
    if (totalMb > 0) {
      const reading = { at: Math.round(performance.now() - began), totalMb, split: Object.fromEntries(held.map(([kind, mb]) => [kind, tenths(mb)])) };
      readings.push(reading);
      if (totalMb > peak.peakMb) peak = { peakMb: totalMb, at: reading.at, split: reading.split };
    }
    timer = setTimeout(sample, everyMs);
  };
  sample();
  return {
    stop() {
      clearTimeout(timer);
      return { ...peak, readings };
    },
  };
}
