import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { WHOLE_RUN_MEASURE_READERS, wholeRunMeasureReaders } from "./whole-run-measures.mjs";

const NOW = Date.parse("2026-11-19T12:00:00.000Z");
const HOUR = 3_600_000;
const asked = { folder: "/checkout", commit: "2222222222222222222222222222222222222222", tree: { arcs: [], stories: [] } };

function home(t, rows) {
  const dir = mkdtempSync(path.join(tmpdir(), "whole-run-measures-"));
  t.after(() => removeTemp(dir));
  if (rows !== undefined) writeFileSync(path.join(dir, "whole-runs.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  return dir;
}

function row(kind, scope, ms, { units = 1, result = "pass", load = 0.5, cpus = 8, hoursAgo = 1 } = {}) {
  return { kind, at: new Date(NOW - hoursAgo * HOUR).toISOString(), ms, scope, units, result, machine: "box", load, cpus, jobs: 2, platform: "linux", arch: "x64" };
}

test("7.3 · wholeRunMeasureReaders gives one reader, of the test kind and full scope, reading measure_2c6ccbbfd78f at a positive whole version; the manifest names WHOLE_RUN_MEASURE_READERS under storytree.measures, the same one measure at the same version", () => {
  const readers = wholeRunMeasureReaders({ home: "/nowhere", now: () => NOW });
  assert.equal(readers.length, 1);
  const [{ kind, scope, measure, version, sample }] = readers;
  assert.deepEqual({ kind, scope, measure }, { kind: "test", scope: "full", measure: "measure_2c6ccbbfd78f" });
  assert.ok(Number.isInteger(version) && version > 0, `version ${version} is a positive whole number`);
  assert.equal(typeof sample, "function");

  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.storytree?.measures, [{ from: "./measures", export: "WHOLE_RUN_MEASURE_READERS" }]);
  assert.equal(manifest.exports["./measures"], "./src/whole-runs/whole-run-measures.mjs");
  const named = (list) => list.map(({ kind, scope, measure, version }) => `${kind} ${scope} ${measure} ${version}`).sort();
  assert.deepEqual(named(WHOLE_RUN_MEASURE_READERS), named(readers), "the declared one reads the same measure at the same version as wholeRunMeasureReaders makes");
  for (const { sample } of WHOLE_RUN_MEASURE_READERS) assert.equal(typeof sample, "function");
});

test("7.3 · the reader keeps the test full runs that passed, started below the CPU count and ended in the 24 hours before now, and answers their median ms, count and spread; none kept is undefined, and gate and scoped runs are never read", async (t) => {
  const rows = [
    row("test", "full", 400, { hoursAgo: 1 }),
    row("test", "full", 100, { hoursAgo: 12 }),
    row("test", "full", 250, { hoursAgo: 23.9, load: 7.99 }),
    row("test", "full", 10, { result: "fail" }),
    row("test", "full", 20, { load: 8 }),
    row("test", "full", 30, { load: 9.5 }),
    row("test", "full", 40, { hoursAgo: 24.1 }),
    row("test", "scoped", 1000, { units: 4 }),
    row("gate", "full", 5000, { hoursAgo: 3 }),
    row("gate", "scoped", 9000, { units: 2 }),
  ];
  const answers = await Promise.all(wholeRunMeasureReaders({ home: home(t, rows), now: () => NOW }).map((reader) => reader.sample(asked)));
  assert.deepEqual(answers, [{ value: 250, runs: 3, spread: 300 }], "400, 100 and 250 ms; a failed run, runs started at or above the CPU count, one ended over a day ago, and the passing quiet in-window scoped and gate rows are left out");

  const others = await Promise.all(wholeRunMeasureReaders({ home: home(t, rows.filter((r) => r.kind !== "test" || r.scope !== "full")), now: () => NOW }).map((reader) => reader.sample(asked)));
  assert.deepEqual(others, [undefined], "passing, quiet, in-window scoped and gate rows leave nothing to read");
});

test("7.3 · with an even number of kept test full runs the reader answers the mean of the middle two as its median, with the count and spread", async (t) => {
  const rows = [900, 100, 500, 200].map((ms, i) => row("test", "full", ms, { hoursAgo: i + 1 }));
  const [reader] = wholeRunMeasureReaders({ home: home(t, rows), now: () => NOW });
  assert.deepEqual(await reader.sample(asked), { value: 350, runs: 4, spread: 800 }, "100, 200, 500 and 900 ms: the middle two are 200 and 500");
});

test("7.3 · a reader of a home with no whole-runs.jsonl answers undefined", async (t) => {
  const readers = wholeRunMeasureReaders({ home: home(t), now: () => NOW });
  assert.equal(readers.length, 1);
  for (const reader of readers) assert.equal(await reader.sample(asked), undefined, `${reader.kind} ${reader.scope}`);
});
