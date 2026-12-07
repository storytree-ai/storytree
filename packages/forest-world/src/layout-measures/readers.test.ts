import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { LayoutBenchmark, LayoutSeed } from "./benchmark.js";
import { LAYOUT_MEASURE_READERS, layoutMeasureReaders } from "./readers.js";

type Reader = ReturnType<typeof layoutMeasureReaders>[number];
type At = Parameters<Reader["sample"]>[0];

const MEASURES = [
  "code-survey layout measure_5e0f0af82978",
  "code-survey peak measure_470bbaf83dff",
  "code-survey routing measure_316e2411e9c5",
];
const tree = { arcs: [], stories: [] } as unknown as At["tree"];
const SEED_BASE: Readonly<Record<string, number>> = { "code-survey": 50 };
const MEDIAN: Readonly<Record<string, number>> = { layout: 1, routing: 2, peak: 3 };
const SPREAD: Readonly<Record<string, number>> = { layout: 4, routing: 5, peak: 6 };

function fakeBenchmark() {
  const asked: { seed: string; runs: number }[] = [];
  const benchmark = async (input: { seed: string; runs: number }): Promise<LayoutBenchmark> => {
    asked.push(input);
    const at = 100 * asked.length + SEED_BASE[input.seed]!;
    return {
      seed: input.seed as LayoutSeed,
      runs: input.runs,
      islands: 5,
      lanes: 4,
      layout: { median: at + 1, spread: at + 4 },
      routing: { median: at + 2, spread: at + 5 },
      peak: { median: at + 3, spread: at + 6 },
    };
  };
  return { asked, benchmark };
}

const expected = (call: number, seed: string, quantity: string, runs: number) => ({
  value: 100 * call + SEED_BASE[seed]! + MEDIAN[quantity]!,
  runs,
  spread: 100 * call + SEED_BASE[seed]! + SPREAD[quantity]!,
});

const named = (list: readonly Reader[]) => list.map(({ seed, quantity, measure }) => `${seed} ${quantity} ${measure}`).sort();

test("6.2 · layoutMeasureReaders gives three full-code-survey readers, one per quantity, each reading its own measure record at a positive whole version", () => {
  const readers = layoutMeasureReaders({ runs: 3, benchmark: fakeBenchmark().benchmark });
  assert.deepEqual(named(readers), MEASURES);
  for (const { version } of readers) assert.ok(Number.isInteger(version) && version > 0, `version ${version} is a positive whole number`);
});

test("6.2 · each full-code-survey reader answers its quantity's median as value, with its spread and the runs, and the three readers share one benchmark per folder and commit, a new commit or folder benchmarking afresh", async () => {
  const { asked, benchmark } = fakeBenchmark();
  const readers = layoutMeasureReaders({ runs: 3, benchmark });
  const survey = readers.filter(({ seed }) => seed === "code-survey");

  const answers = await Promise.all(survey.map((reader) => reader.sample({ folder: "/checkout", commit: "aaa", tree })));
  assert.deepEqual(answers, survey.map(({ quantity }) => expected(1, "code-survey", quantity, 3)), "each reader answers its own quantity from the one benchmark");
  assert.deepEqual(asked, [{ seed: "code-survey", runs: 3 }], "the three readers share one benchmark");

  const peak = survey.find(({ quantity }) => quantity === "peak")!;
  assert.deepEqual(await peak.sample({ folder: "/checkout", commit: "aaa", tree }), expected(1, "code-survey", "peak", 3), "the same folder and commit is not benchmarked again");
  assert.deepEqual(await peak.sample({ folder: "/checkout", commit: "bbb", tree }), expected(2, "code-survey", "peak", 3), "a new commit is benchmarked afresh");
  assert.deepEqual(await peak.sample({ folder: "/elsewhere", commit: "bbb", tree }), expected(3, "code-survey", "peak", 3), "a new folder is benchmarked afresh");
  assert.deepEqual(asked.slice(1), [{ seed: "code-survey", runs: 3 }, { seed: "code-survey", runs: 3 }]);
});

test("6.2 · the drawing engine's manifest exports ./measures from the readers and names only LAYOUT_MEASURE_READERS under storytree.measures, the same three measures at the same versions that layoutMeasureReaders makes, with no retired lag reader", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { exports: Record<string, string>; storytree?: { measures?: { from: string; export: string }[] } };
  assert.deepEqual(manifest.storytree?.measures, [{ from: "./measures", export: "LAYOUT_MEASURE_READERS" }]);
  assert.equal(manifest.exports["./measures"], "./src/layout-measures/readers.ts");
  assert.equal(manifest.exports["./lag-measures"], undefined, "the retired lag reader has no manifest export");
  assert.deepEqual(named(LAYOUT_MEASURE_READERS), MEASURES);
  const versions = (list: readonly Reader[]) => list.map(({ measure, version }) => `${measure} ${version}`).sort();
  assert.deepEqual(versions(LAYOUT_MEASURE_READERS), versions(layoutMeasureReaders({ runs: 5 })));
  for (const { sample } of LAYOUT_MEASURE_READERS) assert.equal(typeof sample, "function");
});
