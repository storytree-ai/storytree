import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import { removeTemp } from "@storytree/test-waits";

import { readReadings } from "./readings.js";
import { createLagRuntime } from "./runtime.js";
import { startReading } from "./start.js";

const now = Date.parse("2026-12-23T09:00:00Z");
const waitedOn = { smoke: false, startCheck: false, callbackCheck: false, background: false };

function launch(t: TestContext, start = waitedOn, recorder?: string) {
  const home = mkdtempSync(path.join(tmpdir(), "lag-start-"));
  t.after(() => removeTemp(home));
  const runtime = createLagRuntime({ home, appVersion: "0.3.43", now: () => now });
  const writes: Promise<void>[] = [];
  const reading = startReading({ start, recorder, record: (readings) => {
    const write = runtime.recordLag(readings);
    writes.push(write);
    return write;
  } });
  const inFile = async () => {
    await setImmediate();
    await Promise.all(writes);
    return readReadings(home);
  };
  return { reading, inFile };
}

const stored = (settled: number, start: { kept: boolean; appReady: number; libraryOpen: number; windowReady: number }) =>
  ({ at: "2026-12-23T09:00:00.000Z", version: "0.3.43", name: "open-app", response: 0, longFrames: 0, longestFrame: 0, settled, progress: true, start });

function wholeStart(reading: { mark(name: string, ms: number): void }): void {
  reading.mark("app ready", 812);
  reading.mark("library open", 2_631);
  reading.mark("window ready to show", 3_104);
  reading.mark("start settled kept", 4_218.5);
}

const wholeReading = stored(4_219, { kept: true, appReady: 812, libraryOpen: 2_631, windowReady: 3_104 });

test("5.6 · a kept start's marks become one open-app reading in the readings file once it settles, and a later settle adds none", async (t) => {
  const { reading, inFile } = launch(t);
  reading.mark("app ready", 812);
  reading.mark("kept reading read start", 2_700);
  reading.mark("library open", 2_631);
  reading.mark("window ready to show", 3_104);
  reading.mark("forest first fresh draw", 4_100);
  assert.deepEqual(await inFile(), [], "nothing is written before the start settles");
  reading.mark("start settled kept", 4_218.5);
  assert.deepEqual(await inFile(), [wholeReading]);
  reading.mark("start settled fresh", 61_000);
  reading.mark("start settled kept", 62_000);
  reading.abandon();
  assert.deepEqual(await inFile(), [wholeReading]);
});

test("5.6 · a fresh start whose window shows before the library opens is told fresh", async (t) => {
  const { reading, inFile } = launch(t);
  reading.mark("app ready", 1_950);
  reading.mark("window ready to show", 2_300);
  reading.mark("library open", 38_400);
  reading.mark("start settled fresh", 44_012.4);
  assert.deepEqual(await inFile(), [stored(44_012, { kept: false, appReady: 1_950, libraryOpen: 38_400, windowReady: 2_300 })]);
});

test("5.6 · a start that settles before its last stage is written once all four are in, with its first settle", async (t) => {
  const { reading, inFile } = launch(t);
  reading.mark("app ready", 940);
  reading.mark("library open", 2_100);
  reading.mark("start settled fresh", 5_300);
  reading.mark("start settled kept", 9_800);
  assert.deepEqual(await inFile(), [], "the window has not been ready to show yet");
  reading.mark("window ready to show", 5_410);
  assert.deepEqual(await inFile(), [stored(5_300, { kept: false, appReady: 940, libraryOpen: 2_100, windowReady: 5_410 })]);
});

test("5.6 · a start whose window closes before it settles records no open-app reading", async (t) => {
  const { reading, inFile } = launch(t);
  reading.mark("app ready", 812);
  reading.mark("library open", 2_631);
  reading.mark("window ready to show", 3_104);
  reading.abandon();
  reading.mark("start settled kept", 4_218);
  reading.mark("start settled fresh", 4_300);
  assert.deepEqual(await inFile(), []);
});

test("5.8 · a smoke run, a start check, a callback check, a background start and a start with the recorder off record nothing, where any other start records its reading", async (t) => {
  const unwaited: [string, typeof waitedOn, string?][] = [
    ["a smoke run", { ...waitedOn, smoke: true }],
    ["a start check", { ...waitedOn, startCheck: true }],
    ["a callback check", { ...waitedOn, callbackCheck: true }],
    ["a start in the background", { ...waitedOn, background: true }],
    ["a start with the lag recorder off", waitedOn, "off"],
  ];
  for (const [what, start, recorder] of unwaited) {
    const { reading, inFile } = launch(t, start, recorder);
    wholeStart(reading);
    reading.abandon();
    assert.deepEqual(await inFile(), [], what);
  }
  for (const recorder of [undefined, "on"]) {
    const { reading, inFile } = launch(t, waitedOn, recorder);
    wholeStart(reading);
    assert.deepEqual(await inFile(), [wholeReading], `recorder ${recorder}`);
  }
});

test("5.13 · the one switch both halves read is off for a smoke run, a start check, a callback check and a start with the lag recorder off, and on for every other start, one in the background included", async () => {
  const { recordsLag } = await import("./start.js");
  const starts: [string, typeof waitedOn, string | undefined][] = [
    ["a smoke run", { ...waitedOn, smoke: true }, undefined],
    ["a start check", { ...waitedOn, startCheck: true }, undefined],
    ["a callback check", { ...waitedOn, callbackCheck: true }, undefined],
    ["the recorder off", waitedOn, "off"],
    ["a background start with the recorder off", { ...waitedOn, background: true }, "off"],
    ["a start its user waits on", waitedOn, undefined],
    ["the recorder set on", waitedOn, "on"],
    ["a background start", { ...waitedOn, background: true }, undefined],
  ];
  assert.deepEqual(starts.map(([what, start, recorder]) => [what, recordsLag(start, recorder)]), [
    ["a smoke run", false],
    ["a start check", false],
    ["a callback check", false],
    ["the recorder off", false],
    ["a background start with the recorder off", false],
    ["a start its user waits on", true],
    ["the recorder set on", true],
    ["a background start", true],
  ]);
});
