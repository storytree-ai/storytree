import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CATALOGUE } from "@storytree/map-renderer/actions";

import { lagReportText } from "./index.js";
import type { KeptReading } from "./readings.js";
import { lagReport } from "./report.js";

const now = Date.parse("2026-10-12T09:00:00Z");
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const read = (name: string, days: number, response: number, longestFrame: number, settled: number, progress = false): KeptReading =>
  ({ at: ago(days), version: "0.3.42", name, response, longFrames: longestFrame === 0 ? 0 : 1, longestFrame, settled, progress });

test("5.5 · the report prints each action's count, median, 75th percentile and worst over seven days against its budget, worst first", () => {
  const readings: KeptReading[] = [
    ...[0, 0, 16, 24, 32, 40, 48, 56, 64, 72, 88, 136].map((response, n) => read("open-island", n % 6, response, n === 11 ? 412 : 0, n === 11 ? 2380 : 180 + n * 10)),
    read("open-island", 8, 900, 900, 9000),
    read("close-panel", 1, 0, 0, 16), read("close-panel", 2, 24, 0, 33), read("close-panel", 3, 16, 0, 50),
    ...Array.from({ length: 10 }, (_, n) => read("open-library-note", 1, 40, 0, 1600 + n, true)),
  ];
  assert.equal(lagReport(readings, { now, catalogue: CATALOGUE, file: "/home/u/.storytree/0.3/lag-readings.jsonl" }), [
    "Lag in real use, the last 7 days, against each action's budget (response / longest frame / settled, in ms; settled may run longer while progress is on show).",
    "action             readings  response p50/p75/worst  longest frame p50/p75/worst  settled p50/p75/worst  budget           over budget",
    "open-island        12        40 / 64 / 136           <50 / <50 / 412              230 / 260 / 2380       100 / 50 / 1000  response, frame, settled",
    "open-library-note  10        40 / 40 / 40            <50 / <50 / <50              1604 / 1607 / 1609     100 / 50 / 1000  -",
    "close-panel        3         16 / 24 / 24            <50 / <50 / <50              33 / 50 / 50           100 / 50 / 1000  -",
    "close-panel has fewer than 10 readings: too few to judge.",
  ].join("\n"));

  const frozen = { ...read("freeze", 1, 0, 4000, 0), freeze: { side: "main", kind: "stall" } } as KeptReading;
  const options = { now, catalogue: CATALOGUE, file: "/home/u/.storytree/0.3/lag-readings.jsonl" };
  assert.deepEqual(lagReport([...readings, frozen], options).split("\n").slice(0, 6), lagReport(readings, options).split("\n"), "a freeze is no action's row");

  const turn = (days: number, p50: number, p95: number, max: number, over: number): KeptReading =>
    ({ ...read("turn-forest", days, 0, max > 50 ? max : 0, 0), frames: { p50, p95, max, over } });
  const turned = lagReport([turn(1, 16, 33, 40, 0), turn(2, 17, 84, 84, 2), turn(3, 18, 60, 120, 3)], { now, catalogue: CATALOGUE, file: "/tmp/lag.jsonl" }).split("\n");
  assert.equal(turned.at(-2), "turn-forest frames: p50 17 ms, p95 60 ms (medians over 3 turns), longest 120 ms, 5 over 50 ms");

  assert.equal(lagReport([read("open-island", 9, 10, 0, 100)], { now, catalogue: CATALOGUE, file: "/tmp/lag.jsonl" }),
    "No lag readings in the last 7 days in /tmp/lag.jsonl. The desktop app records them as you use it.");

  const home = mkdtempSync(path.join(tmpdir(), "lag-in-use-"));
  try {
    assert.equal(lagReportText(home), `No lag readings in the last 7 days in ${path.join(home, "lag-readings.jsonl")}. The desktop app records them as you use it.`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

const opened = (kept: boolean, appReady: number, libraryOpen: number, windowReady: number, settled: number, days = 1) =>
  ({ ...read("open-app", days, 0, 0, settled, true), start: { kept, appReady, libraryOpen, windowReady } });
const reported = (readings: KeptReading[]) => lagReport(readings, { now, catalogue: CATALOGUE, file: "/tmp/lag.jsonl" }).split("\n");
const rowsOf = (lines: string[]) => lines.filter((line) => /^open-(app|island) {2}/.test(line)).map((line) => line.split(/ {2,}/));
const stagesOf = (lines: string[]) => lines.filter((line) => /^open-app (kept|fresh):/.test(line));

test("5.7 · the open-app row sits beside another action's, its settle judged against 60 s and its response and longest frame left '-', with a line of stages each for kept and fresh starts", () => {
  const lines = reported([
    read("open-island", 1, 40, 0, 200), read("open-island", 2, 24, 0, 300),
    opened(true, 900, 2100, 3300, 4200), opened(true, 600, 2900, 1500, 3900), opened(true, 1200, 2400, 1800, 8100), opened(true, 750, 5300, 2700, 5000),
    opened(false, 800, 12_000, 2000, 31_000), opened(false, 1100, 38_000, 2600, 61_000), opened(false, 700, 9000, 2200, 18_000),
    opened(false, 950, 15_000, 3100, 24_000), opened(false, 1300, 22_000, 2400, 27_000),
    opened(false, 90_000, 90_000, 90_000, 90_000, 8),
  ]);
  assert.deepEqual(rowsOf(lines), [
    ["open-app", "9", "-", "-", "18000 / 27000 / 61000", "- / - / 60000", "settled"],
    ["open-island", "2", "24 / 40 / 40", "<50 / <50 / <50", "200 / 300 / 300", "100 / 50 / 1000", "-"],
  ]);
  assert.deepEqual(stagesOf(lines), [
    "open-app kept: app ready 750 / 900 / 1200, library open 2400 / 2900 / 5300, window ready 1800 / 2700 / 3300, settled 4200 / 5000 / 8100 (p50 / p75 / worst ms from launch, 4 starts)",
    "open-app fresh: app ready 950 / 1100 / 1300, library open 15000 / 22000 / 38000, window ready 2400 / 2600 / 3100, settled 27000 / 31000 / 61000 (p50 / p75 / worst ms from launch, 5 starts)",
  ]);
});

test("5.7 · opening the app is over budget only past 60 s, and a kind of start with no readings has no line", () => {
  const atLimit = reported([opened(true, 800, 2000, 2500, 60_000), opened(true, 800, 2000, 2500, 60_000)]);
  assert.deepEqual(rowsOf(atLimit), [["open-app", "2", "-", "-", "60000 / 60000 / 60000", "- / - / 60000", "-"]]);
  assert.deepEqual(stagesOf(atLimit), ["open-app kept: app ready 800 / 800 / 800, library open 2000 / 2000 / 2000, window ready 2500 / 2500 / 2500, settled 60000 / 60000 / 60000 (p50 / p75 / worst ms from launch, 2 starts)"]);
  const past = reported([opened(false, 800, 2000, 2500, 60_001), opened(false, 800, 2000, 2500, 60_001)]);
  assert.deepEqual(rowsOf(past), [["open-app", "2", "-", "-", "60001 / 60001 / 60001", "- / - / 60000", "settled"]]);
  assert.deepEqual(stagesOf(past), ["open-app fresh: app ready 800 / 800 / 800, library open 2000 / 2000 / 2000, window ready 2500 / 2500 / 2500, settled 60001 / 60001 / 60001 (p50 / p75 / worst ms from launch, 2 starts)"]);
});

const froze = (days: number, longestFrame: number, freeze: unknown): KeptReading =>
  ({ ...read("freeze", days, 0, longestFrame, 0), freeze }) as KeptReading;

test("5.12 · freezes of the last seven days print in their own section, a row per page surface, one for main process stalls and one for unresponsive windows with no lengths, leading, then worst first against 50 ms", () => {
  const forest = { side: "page", surface: "forest" };
  const stalled = { side: "main", kind: "stall" };
  const hung = { side: "main", kind: "unresponsive" };
  const freezes = [
    froze(1, 900, forest), froze(2, 200, { ...forest, input: { kind: "keydown", ago: 40 } }), froze(3, 800, forest), froze(6, 260, { ...forest, input: { kind: "pointerdown", ago: 0 } }),
    ...[700, 400, 450, 420, 430].map((ms) => froze(1, ms, stalled)),
    froze(2, 250, { side: "page", surface: "menu:updates" }),
    froze(1, 0, hung), froze(4, 0, hung),
    froze(8, 5_000, stalled), froze(8, 0, hung), froze(8, 6_000, { side: "page", surface: "library" }),
  ];
  const section = [
    "Freezes of 200 ms or more, the last 7 days, against the 50 ms frame budget (in ms).",
    "where                freezes  median  worst",
    "unresponsive window  2        -       -",
    "page forest          4        260     900",
    "main process stall   5        430     700",
    "page menu:updates    1        250     250",
  ].join("\n");
  const report = (readings: KeptReading[]) => lagReport(readings, { now, catalogue: CATALOGUE, file: "/tmp/lag.jsonl" });

  assert.equal(report(freezes), section);
  const actions = [read("open-island", 1, 40, 0, 200)];
  assert.equal(report([...freezes, ...actions]), `${report(actions)}\n${section}`);
  assert.equal(report([froze(8, 5_000, stalled)]), "No lag readings in the last 7 days in /tmp/lag.jsonl. The desktop app records them as you use it.");
});
