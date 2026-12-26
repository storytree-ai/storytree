import { readRun, sum } from "./analyse.mjs";
for (const dir of process.argv.slice(2)) {
  const run = readRun(dir);
  const starts = run.units.map((u) => u.end - u.ms), ends = run.units.map((u) => u.end);
  console.log(dir.split("/").at(-1), "units", run.units.length, "wall", ((Math.max(...ends) - Math.min(...starts)) / 1000).toFixed(0), "unit seconds", (sum(run.units.map((u) => u.ms)) / 1000).toFixed(0));
}
