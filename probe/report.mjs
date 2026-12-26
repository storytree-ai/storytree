import { writeFileSync } from "node:fs";
import { readRun, phases, perTest, replay, union, sum, pkg } from "./analyse.mjs";

const [out, lanes, templateDirs, ...dirs] = process.argv.slice(2);
const load = (list) => list.map(readRun);
const today = load(dirs);
const perDb = (runs) => {
  const rows = runs.flatMap((r) => [...phases(r).values()]);
  const dbs = sum(rows.map((r) => r.dbs));
  return { dbs, create: sum(rows.map((r) => r.create)) / dbs, build: sum(rows.map((r) => r.build)) / dbs, rest: sum(rows.map((r) => r.rest)) / dbs, drop: sum(rows.map((r) => r.drop)) / dbs };
};
const now = perDb(today);
const copied = templateDirs === "-" ? undefined : perDb(load(templateDirs.split(",")));
const ratio = process.env.RATIO ? Number(process.env.RATIO) : copied ? Math.max(0, 1 - (copied.create + copied.build) / (now.create + now.build)) : 0;
const fileCopy = Number(process.env.FILE_COPY ?? 0);
const s = (ms) => +(ms / 1000).toFixed(1);
const result = { ratio: +ratio.toFixed(3), fileCopy, perDbToday: now, perDbTemplate: copied, shards: [] };
const all = [];
for (const [i, run] of today.entries()) {
  const byFile = phases(run);
  const time = new Map(run.units.flatMap((u) => u.files).map((f) => [f.file, f.to - f.from]));
  const spans = (k) => (file) => (byFile.has(file) ? union(byFile.get(file).spans[k]) : 0);
  const setup = spans("setup"), whole = spans("all"), fresh = spans("fresh");
  const template = (file) => setup(file) * ratio;
  const share = (file) => { const n = byFile.get(file)?.dbs ?? 0; return n < 2 ? template(file) : template(file) + Math.max(0, fresh(file) - template(file)) * (n - 1) / n; };
  const shareAlone = (file) => { const n = byFile.get(file)?.dbs ?? 0; return n < 2 ? 0 : fresh(file) * (n - 1) / n; };
  const pct = (cut) => { const r = replay(run, Number(lanes), cut); return { saved: s(r.today - r.then), pct: +((100 * (r.today - r.then)) / r.today).toFixed(1) }; };
  const base = replay(run, Number(lanes), () => 0);
  const only = (k) => (file) => { const row = byFile.get(file); if (!row) return 0; const parts = row.create + row.build + row.rest + row.reopen + row.drop; return parts === 0 ? 0 : (whole(file) * row[k]) / parts; };
  result.shards.push({ dir: dirs[i], actualWall: s(base.span), replayedWall: s(base.today), unitSeconds: s(base.unitSum), modelUnitSeconds: s(base.modelSum),
    wall: { create: pct(only("create")), build: pct(only("build")), rest: pct(only("rest")), reopen: pct(only("reopen")), drop: pct(only("drop")), allPhases: pct(whole), template: pct(template), "template, file_copy (bench ratio)": pct((f) => setup(f) * fileCopy), "template+share every file's databases (ceiling)": pct(share), "sharing alone, every file (ceiling)": pct(shareAlone), "sharing alone, library (ceiling)": pct((f) => (pkg(f) === "packages/library" ? shareAlone(f) : 0)) } });
  for (const row of byFile.values()) all.push({ ...row, spans: undefined, creates: undefined, time: time.get(row.file), templateSaves: template(row.file), aloneSaves: shareAlone(row.file), shareSaves: share(row.file) - template(row.file) });
  for (const [file, ms] of time) if (!byFile.has(file)) all.push({ file, dbs: 0, create: 0, build: 0, rest: 0, reopen: 0, drop: 0, drops: 0, opens: 0, time: ms, templateSaves: 0, shareSaves: 0 });
}
const fileSeconds = sum(all.map((r) => r.time ?? 0));
const total = (rows) => Object.fromEntries(["dbs", "opens", "drops"].map((k) => [k, sum(rows.map((r) => r[k]))]).concat(["create", "build", "rest", "reopen", "drop", "time", "templateSaves", "shareSaves"].map((k) => [k, s(sum(rows.map((r) => r[k] ?? 0)))])));
result.total = { files: all.length, filesWithDbs: all.filter((r) => r.dbs > 0).length, ...total(all) };
result.share = Object.fromEntries(["create", "build", "rest", "reopen", "drop"].map((k) => [k, +((100 * sum(all.map((r) => r[k]))) / fileSeconds).toFixed(2)]));
result.packages = [...Map.groupBy(all, (r) => pkg(r.file))].map(([name, rows]) => ({ name, files: rows.length, withDbs: rows.filter((r) => r.dbs > 0).length, ...total(rows) })).sort((a, b) => b.dbs - a.dbs);
result.tests = today.flatMap((r) => perTest(r, phases(r)));
result.testsMakingMoreThanOne = result.tests.filter((t) => t.dbs > 1 && !t.test.startsWith("(outside")).length;
result.testsMakingOne = result.tests.filter((t) => t.dbs === 1).length;
result.files = all.sort((a, b) => b.shareSaves - a.shareSaves);
writeFileSync(out, JSON.stringify(result, null, 1));
const { tests, files, packages, ...short } = result;
if (process.env.TERSE) { console.log(out, "ratio", result.ratio, "file_copy", fileCopy, "dbs", now.dbs, "per db ms", [now.create, now.build, now.rest, now.drop].map(Math.round).join("/"), "share of test seconds", JSON.stringify(result.share), "tests >1 db", result.testsMakingMoreThanOne); for (const sh of result.shards) console.log(" ", sh.dir.split("/").at(-1), "wall", sh.actualWall, "replay", sh.replayedWall, Object.entries(sh.wall).map(([k, v]) => `${k} ${v.saved}s ${v.pct}%`).join(" | ")); process.exit(0); }
console.log(JSON.stringify(short, null, 1));
console.table(packages.filter((p) => p.dbs > 0));
