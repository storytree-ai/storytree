import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CATALOGUE } from "../lag-catalogue/catalogue.js";

interface LagReader {
  readonly measure: string;
  readonly version: number;
  readonly recordedBy: string;
  readonly action?: string;
  readonly quantity: string;
}

const MEDIANS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "open-app-fresh": { "settled-p50": "measure_60530e1819ef" },
  "open-app-kept": { "settled-p50": "measure_2287fd8b5b89" },
  "whole-map": { "settled-p50": "measure_3f8db480f417", "response-p50": "measure_efb7f8d24d15" },
  "open-most-island": { "settled-p50": "measure_d0e811871569", "response-p50": "measure_c3092eb8627d" },
  "open-part-after-arc": { "settled-p50": "measure_6ad7427a1e63", "response-p50": "measure_e5e1760245a6" },
};

const byMeasure = (a: LagReader, b: LagReader) => a.measure.localeCompare(b.measure);

test("1.1 · the renderer's manifest exports ./lag-measures and names LAG_MEASURE_READERS under storytree.measures, which holds exactly the eight kept median lag readers and the one actionless stutter reader, each at version 1 recorded by the lag box, every action named a catalogue action", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { exports: Record<string, string>; storytree?: { measures?: unknown } };
  assert.equal(manifest.exports["./lag-measures"], "./src/door/lag-measures.ts");
  assert.deepEqual(manifest.storytree?.measures, [{ from: "./lag-measures", export: "LAG_MEASURE_READERS" }]);

  const { LAG_MEASURE_READERS } = (await import("./lag-measures.js")) as { LAG_MEASURE_READERS: readonly LagReader[] };
  const expected: LagReader[] = [
    ...Object.entries(MEDIANS).flatMap(([action, quantities]) => Object.entries(quantities).map(([quantity, measure]) => ({ measure, version: 1, recordedBy: "lag box", action, quantity }))),
    { measure: "measure_cdaf8fa436e3", version: 1, recordedBy: "lag box", quantity: "stutter" },
  ];
  assert.deepEqual([...LAG_MEASURE_READERS].sort(byMeasure), expected.sort(byMeasure), "exactly these nine readers: each names its record's id, version 1, the lag box, and its action and quantity (the stutter reader has no action), and no longest-frame, worst or other-action reader remains");

  const catalogue = new Set(CATALOGUE.map(({ name }) => name));
  for (const { action } of LAG_MEASURE_READERS) {
    if (action !== undefined) assert.ok(catalogue.has(action), `${action} is a catalogue action`);
  }
});
