import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const lines = (file) => readFileSync(file, "utf8").split("\n").flatMap((line) => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } });
const sum = (list) => list.reduce((a, b) => a + b, 0);
const union = (spans) => {
  let total = 0, end = -Infinity;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) { if (to <= end) continue; total += to - Math.max(from, end); end = to; }
  return total;
};
const relative = (file) => file.replaceAll("\\", "/").replace(/^.*?\/(?=(packages|apps)\/)/, "").replace(/^.*\/(?=(packages|apps)\/)/, "");
const pkg = (file) => file.split("/").slice(0, 2).join("/");

export function readRun(dir) {
  const events = [], units = [];
  for (const name of readdirSync(dir)) {
    if (/^\d+-\d+\.jsonl$/.test(name)) events.push(...lines(path.join(dir, name)));
  }
  const started = new Map(events.filter((e) => e.k === "file-start").map((e) => [e.file, e.at]));
  for (const unit of events.filter((e) => e.k === "unit" && e.file === undefined)) {
    const file = path.join(dir, `running-${unit.running}`);
    if (!existsSync(file)) continue;
    const seen = lines(file);
    const files = new Map(), tests = [];
    const open = new Map();
    for (const entry of seen) {
      if (!entry.file) continue;
      const rel = relative(entry.file);
      const whole = entry.nesting === 0 && `/${rel}`.endsWith(`/${relative(entry.name).replace(/^\.\//, "")}`);
      const key = `${rel}\0${whole ? "" : `${entry.nesting}\0${entry.name}`}`;
      if (entry.event === "start") { open.set(key, entry.at); continue; }
      const from = open.get(key);
      if (whole) files.set(rel, { file: rel, from: from ?? started.get(rel) ?? entry.at, to: entry.at });
      else tests.push({ file: rel, name: entry.fullName ?? entry.name, suite: entry.suite, nesting: entry.nesting, from: from ?? entry.at - (entry.ms ?? 0), to: entry.at });
    }
    units.push({ ms: unit.ms, end: unit.at ?? Math.max(...[...files.values()].map((f) => f.to).filter(Number.isFinite)), files: [...files.values()], tests });
  }
  return { events, units, log: existsSync(path.join(dir, "run.log")) ? readFileSync(path.join(dir, "run.log"), "utf8") : "" };
}

export function phases(run) {
  const byFile = new Map();
  const of = (file) => { if (!byFile.has(file)) byFile.set(file, { file, dbs: 0, create: 0, build: 0, rest: 0, reopen: 0, drop: 0, drops: 0, opens: 0, spans: { setup: [], all: [], fresh: [] }, creates: [] }); return byFile.get(file); };
  const byProcess = Map.groupBy(run.events.filter((e) => e.file !== undefined && e.ms !== undefined), (e) => e.pid);
  for (const list of byProcess.values()) {
    const opens = list.filter((e) => e.k === "open");
    const made = list.filter((e) => (e.k === "create" || e.k === "copy"));
    const builds = list.filter((e) => e.k === "tables");
    const inside = (outer, e) => e.at >= outer.at - 0.5 && e.at + e.ms <= outer.at + outer.ms + 0.5 && e.db === outer.db;
    for (const e of made) { const row = of(e.file); row.dbs++; row.create += e.ms; row.creates.push(e); row.spans.setup.push([e.at, e.at + e.ms]); row.spans.all.push([e.at, e.at + e.ms]); }
    for (const e of list.filter((x) => x.k === "own-tables")) { const row = of(e.file); row.build += e.ms; row.spans.setup.push([e.at, e.at + e.ms]); row.spans.all.push([e.at, e.at + e.ms]); }
    for (const e of opens) {
      const row = of(e.file);
      const creates = made.filter((c) => inside(e, c));
      const tables = builds.filter((b) => inside(e, b));
      const rest = e.ms - sum(creates.map((c) => c.ms)) - sum(tables.map((b) => b.ms));
      row.opens++;
      if (creates.length > 0) {
        row.build += sum(tables.map((b) => b.ms)); row.rest += rest;
        for (const b of tables) row.spans.setup.push([b.at, b.at + b.ms]);
        row.spans.fresh.push([e.at, e.at + e.ms]); row.spans.all.push([e.at, e.at + e.ms]);
      } else row.reopen += e.ms;
    }
    for (const e of list.filter((x) => x.k === "drop" || x.k === "drop-connect")) { const row = of(e.file); row.drop += e.ms; if (e.k === "drop") row.drops++; row.spans.all.push([e.at, e.at + e.ms]); row.spans.fresh.push([e.at, e.at + e.ms]); }
  }
  return byFile;
}

export function perTest(run, byFile) {
  const tests = Map.groupBy(run.units.flatMap((u) => u.tests).filter((t) => t.suite !== true), (t) => t.file);
  const counts = new Map();
  for (const row of byFile.values()) for (const e of row.creates) {
    const at = (tests.get(row.file) ?? []).filter((t) => t.from <= e.at + 5 && t.to >= e.at).sort((a, b) => b.nesting - a.nesting)[0];
    const key = `${row.file}\0${at?.name ?? "(outside a test: file setup, or several at once)"}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, dbs]) => ({ file: key.split("\0")[0], test: key.split("\0")[1], dbs })).sort((a, b) => b.dbs - a.dbs);
}

function schedule(costs, lanes) {
  const free = Array(lanes).fill(0);
  for (const ms of costs) { const at = free.indexOf(Math.min(...free)); free[at] += ms; }
  return Math.max(0, ...free);
}

export function replay(run, lanes, cut, jobs = 2) {
  const units = [...run.units].sort((a, b) => a.end - a.ms - (b.end - b.ms));
  const cost = (unit, less) => {
    const files = [...unit.files].sort((a, b) => a.from - b.from);
    return schedule(files.map((f) => Math.max(0, f.to - f.from - less(f.file))), lanes);
  };
  const time = units.map((u) => { const today = cost(u, () => 0); return { today: u.ms, then: Math.max(0, u.ms - (today - cost(u, cut))), model: today, start: u.end - u.ms, end: u.end }; });
  const alone = time.map((t, i) => time.every((o, j) => i === j || Math.min(o.end, t.end) - Math.max(o.start, t.start) < 200));
  const total = (k) => schedule(time.filter((_, i) => !alone[i]).map((t) => t[k]), jobs) + sum(time.filter((_, i) => alone[i]).map((t) => t[k]));
  return { today: total("today"), then: total("then"), unitSum: sum(time.map((t) => t.today)), modelSum: sum(time.map((t) => t.model)), span: Math.max(...units.map((u) => u.end)) - Math.min(...units.map((u) => u.end - u.ms)) };
}

export { union, sum, pkg };
