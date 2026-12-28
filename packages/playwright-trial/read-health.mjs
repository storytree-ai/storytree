import { readFileSync } from "node:fs";
import path from "node:path";
import { judge, parseJunit, contractsCoveredBy } from "../repo-checks/src/test-run/test-run.mjs";
const root = path.resolve(import.meta.dirname, "../..");
for (const file of process.argv.slice(2)) {
  let results = [];
  try { results = parseJunit(readFileSync(file, "utf8")).map(r => ({ ...r, name: r.name.replace(/\.(trial|pw)\.ts$/, "-$1.test.ts"), file: r.file.replace(/\.(trial|pw)\.ts$/, "-$1.test.ts") })); } catch (error) { console.log(path.basename(file), "NO REPORT", error.code); continue; }
  const read = judge({ contracts: ["9.1","9.2","9.3","9.4","9.5","9.6","9.7","9.8","9.9"], results, coverage: test => contractsCoveredBy(path.resolve(root, test.replace(/-(trial|pw)\.test\.ts$/, ".$1.ts")), { root }), loadFailures: true });
  console.log(`\n${path.basename(file)}`);
  for (const r of results) console.log(`  row ${r.status.padEnd(7)} file=${path.isAbsolute(r.file) ? path.relative(root, r.file) : r.file || "-"} suites=${JSON.stringify(r.suites)} name=${path.basename(r.name)} msg=${(r.message ?? "").slice(0, 70).replace(/\n/g, " ")} exit=${r.exitCode ?? "-"}`);
  for (const [n, v] of read.verdicts) if (v.state !== "not-checked" || v.skip) console.log(`  contract ${n}: ${v.state} ${v.skip ? `[skip ${v.skip}]` : ""} ${(v.note ?? v.reason ?? "").slice(0, 90)}`);
  console.log(`  unloaded=${read.unloadedFiles.map(u => path.basename(u.file))} crashed=${read.crashedFiles.map(u => path.basename(u.file))}`);
}
