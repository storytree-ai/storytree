import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { habitsCard } from "./habits.js";
import { HABITS_CARD_MEASURE_READERS } from "./measures.js";

interface Sampler {
  readonly measure: string;
  readonly version: number;
  sample(at: { folder: string; commit: string; tree: unknown; project: string; server: unknown }): Promise<{ value: number; runs: number; spread: number } | undefined>;
}

test("7.23 · HABITS_CARD_MEASURE_READERS is one reader, of the bytes measure at a positive whole version and declared under storytree.measures, with no reader of the estimated-tokens measure, sampling the card habitsCard() composes with nothing switched off: its UTF-8 bytes, with runs 1 and spread 0", async () => {
  const readers = HABITS_CARD_MEASURE_READERS as unknown as readonly Sampler[];
  assert.deepEqual(readers.map(({ measure }) => measure), ["measure_b2c1a8adba99"], "one reader, of the bytes measure, and none of measure_34959955c3f6");
  const { version, sample } = readers[0]!;
  assert.ok(Number.isInteger(version) && version > 0, `version ${version} is a positive whole number`);
  assert.equal(typeof sample, "function");

  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { exports: Record<string, string>; storytree?: { measures?: { from: string; export: string }[] } };
  assert.deepEqual(manifest.storytree?.measures, [{ from: "./measures", export: "HABITS_CARD_MEASURE_READERS" }]);
  assert.equal(manifest.exports["./measures"], "./src/instructions/measures.ts");

  const at = { folder: "/checkout", commit: "1111111111111111111111111111111111111111", tree: { arcs: [], stories: [] }, project: "shop", server: undefined };
  const answer = await readers[0]!.sample(at);
  assert.deepEqual(answer, { value: Buffer.byteLength(habitsCard(), "utf8"), runs: 1, spread: 0 });
});
