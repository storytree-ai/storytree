import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import type { LagReading } from "./bridge.js";
import { appendReadings, KEEP, lagFile, readReadings } from "./readings.js";
import { createLagRuntime } from "./runtime.js";

const DAY = 86_400_000;
const reading = (settled: number): LagReading => ({ name: "open-island", response: 40, longFrames: 1, longestFrame: 72, settled, progress: false, size: 9 });

test("5.4 · readings are kept in one file in the app's home, the oldest dropped past 30 days or 5 MB", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-in-use-"));
  try {
    assert.deepEqual(KEEP, { ageMs: 30 * DAY, bytes: 5 * 1024 * 1024 });
    const now = Date.parse("2026-10-12T09:00:00Z");
    for (let day = 40; day >= 1; day--) await appendReadings(home, [reading(day)], { version: "0.3.41", now: now - day * DAY });
    await appendReadings(home, [reading(0)], { version: "0.3.42", now });
    const kept = readReadings(home);
    assert.deepEqual(kept.map((r) => r.settled), [30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    assert.deepEqual(kept.at(-1), { at: "2026-10-12T09:00:00.000Z", version: "0.3.42", ...reading(0) });

    appendFileSync(lagFile(home), "not json\n{\"name\":\"open-is");
    assert.equal(readReadings(home).length, 31);

    const line = Buffer.byteLength(readFileSync(lagFile(home), "utf8").split("\n")[0]!) + 1;
    await appendReadings(home, [reading(100), reading(101)], { version: "0.3.42", now, keep: { ageMs: KEEP.ageMs, bytes: line * 5 } });
    assert.deepEqual(readReadings(home).map((r) => r.settled), [2, 1, 0, 100, 101]);
    assert.ok(statSync(lagFile(home)).size <= line * 5);

    const runtime = createLagRuntime({ home, appVersion: "0.3.43", now: () => now });
    await runtime.recordLag([reading(7), { name: 3 } as unknown as LagReading]);
    assert.deepEqual(readReadings(home).at(-1), { at: "2026-10-12T09:00:00.000Z", version: "0.3.43", ...reading(7) });
    const turn: LagReading = { name: "turn-forest", response: 0, longFrames: 1, longestFrame: 84, settled: 0, progress: false, frames: { p50: 17, p95: 84, max: 84, over: 1 } };
    await runtime.recordLag([turn, { ...turn, frames: { p50: 17 } } as unknown as LagReading]);
    assert.deepEqual(readReadings(home).slice(-2).map(({ at: _at, version: _version, ...kept }) => kept), [reading(7), turn]);
    assert.deepEqual(readdirSync(home), [path.basename(lagFile(home))]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("5.4 · two runtimes on one home recording at the same moment, while an old reading is due to drop, lose neither reading", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-in-use-"));
  t.after(() => removeTemp(home));
  const now = Date.parse("2026-10-12T09:00:00Z");
  await appendReadings(home, [reading(31)], { version: "0.3.41", now: now - 31 * DAY });
  const runtime = () => createLagRuntime({ home, appVersion: "0.3.43", now: () => now });
  const [first, other] = [runtime(), runtime()];
  const fileWorkUnderWay = () => process.getActiveResourcesInfo().some((resource) => /^(FSReq|FileHandle)/.test(resource));

  const write = fsPromises.writeFile;
  let second: Promise<void> | undefined;
  const held = t.mock.method(fsPromises, "writeFile", async (...args: Parameters<typeof write>) => {
    if (second === undefined) {
      let done = false;
      second = other.recordLag([reading(2)]).then(() => { done = true; });
      await setImmediate();
      await waitUntil(() => done || !fileWorkUnderWay(), 10_000, "the second runtime's recording to finish or to queue behind the first's");
    }
    return write(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { held.mock.restore(); syncBuiltinESMExports(); });

  await first.recordLag([reading(1)]);
  assert.ok(second !== undefined, "the first runtime's dropping of the old reading was held while the second recorded");
  await second;
  assert.deepEqual(readReadings(home).map((r) => r.settled).sort((a, b) => a - b), [1, 2]);
});

test("5.6 · an open-app reading keeps its four stages in the readings file, and one whose start is malformed is neither written nor read back", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-in-use-"));
  t.after(() => removeTemp(home));
  const now = Date.parse("2026-10-12T09:00:00Z");
  const stages = { kept: false, appReady: 812, libraryOpen: 38_400, windowReady: 2_300 };
  const opened = { name: "open-app", response: 0, longFrames: 0, longestFrame: 0, settled: 44_012, progress: true, start: stages };
  const malformed: unknown[] = [
    null, "kept", {},
    { ...stages, kept: "no" },
    { ...stages, appReady: -1 },
    { ...stages, libraryOpen: "38400" },
    { kept: true, appReady: 812, libraryOpen: 38_400 },
    { appReady: 812, libraryOpen: 38_400, windowReady: 2_300 },
  ];
  const broken = malformed.map((start) => ({ ...opened, start }) as unknown as LagReading);

  await createLagRuntime({ home, appVersion: "0.3.43", now: () => now }).recordLag([...broken, opened as LagReading]);
  const stored = { at: "2026-10-12T09:00:00.000Z", version: "0.3.43", ...opened };
  assert.deepEqual(readFileSync(lagFile(home), "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown), [stored]);

  appendFileSync(lagFile(home), broken.map((one) => `${JSON.stringify({ at: stored.at, version: "0.3.43", ...one })}\n`).join(""));
  assert.deepEqual(readReadings(home), [stored]);
});

test("5.4 · a freeze reading of the page or of the main process is written and read back whole, both sides' batches in the one file, and a malformed freeze is neither written nor read back", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-in-use-"));
  t.after(() => removeTemp(home));
  const now = Date.parse("2026-12-23T09:00:00Z");
  const runtime = () => createLagRuntime({ home, appVersion: "0.3.43", now: () => now });
  const froze = (longestFrame: number, freeze: unknown) =>
    ({ name: "freeze", response: 0, longFrames: longestFrame === 0 ? 0 : 1, longestFrame, settled: 0, progress: false, freeze }) as unknown as LagReading;
  const typed = froze(340, { side: "page", surface: "menu:updates", input: { kind: "keydown", ago: 12 } });
  const pageBatch = [typed, froze(2_800, { side: "page", surface: "forest" }), froze(200, { side: "page", surface: "story-panel", input: { kind: "pointerdown", ago: 0 } })];
  const mainBatch = [froze(61_000, { side: "main", kind: "stall" }), froze(0, { side: "main", kind: "unresponsive" })];
  const stamped = [...pageBatch, ...mainBatch].map((reading) => ({ at: "2026-12-23T09:00:00.000Z", version: "0.3.43", ...reading }));
  const lines = () => readFileSync(lagFile(home), "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown);

  const prying = froze(340, { side: "page", surface: "menu:updates", typed: "secret", input: { kind: "keydown", ago: 12, key: "a" } });
  await runtime().recordLag([prying, ...pageBatch.slice(1)]);
  await runtime().recordLag(mainBatch);
  assert.deepEqual(lines(), stamped);
  assert.deepEqual(readReadings(home), stamped);
  assert.deepEqual(readdirSync(home), [path.basename(lagFile(home))]);

  const malformed: unknown[] = [
    null, "page", {},
    { side: "elsewhere", kind: "stall" },
    { side: "page" },
    { side: "page", surface: 3 },
    { side: "page", surface: "forest", input: null },
    { side: "page", surface: "forest", input: { kind: "keypress", ago: 1 } },
    { side: "page", surface: "forest", input: { kind: "keydown" } },
    { side: "page", surface: "forest", input: { kind: "keydown", ago: -1 } },
    { side: "page", surface: "forest", input: { kind: "pointerdown", ago: "5" } },
    { side: "main" },
    { side: "main", kind: "crash" },
  ];
  const broken = malformed.map((freeze) => froze(250, freeze));
  await runtime().recordLag(broken);
  assert.deepEqual(lines(), stamped, "none of them is written");
  appendFileSync(lagFile(home), broken.map((reading) => `${JSON.stringify({ at: "2026-12-23T09:00:00.000Z", version: "0.3.43", ...reading })}\n`).join(""));
  assert.deepEqual(readReadings(home), stamped, "none of them is read");
});
