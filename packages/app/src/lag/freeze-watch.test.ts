import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import type { LagReading } from "./bridge.js";

const waitedOn = { smoke: false, startCheck: false, callbackCheck: false, background: false };

const stall = (longestFrame: number) => ({ name: "freeze", response: 0, longFrames: 1, longestFrame, settled: 0, progress: false, freeze: { side: "main", kind: "stall" } });
const unresponsive = { name: "freeze", response: 0, longFrames: 0, longestFrame: 0, settled: 0, progress: false, freeze: { side: "main", kind: "unresponsive" } };
const byLength = (readings: readonly LagReading[]) => [...readings].sort((a, b) => a.longestFrame - b.longestFrame);

function histogram() {
  let enabled = false, ticked = false, unbeaten = 0;
  const standIn = {
    max: 0,
    enable() { enabled = true; return true; },
    disable() { enabled = false; return true; },
    reset() { standIn.max = 0; ticked = false; },
    beat(heldMs = 0) {
      if (!enabled) {
        unbeaten += heldMs;
        return;
      }
      if (ticked) standIn.max = Math.max(standIn.max, (unbeaten + heldMs + 20) * 1e6);
      ticked = true;
      unbeaten = 0;
    },
  };
  return standIn;
}

async function watching(t: TestContext, { start = waitedOn, recorder }: { start?: typeof waitedOn; recorder?: string | undefined } = {}) {
  const { watchFreezes } = await import("./freeze-watch.js");
  const calls: LagReading[][] = [];
  const delay = histogram();
  const power = new EventEmitter();
  const watch = watchFreezes({ start, recorder, record: async (readings: LagReading[]) => { calls.push([...readings]); }, power, delay });
  const second = (...heldMs: number[]) => {
    for (const held of heldMs.length === 0 ? [0] : heldMs) delay.beat(held);
    t.mock.timers.tick(1_000);
  };
  const seconds = (count: number) => { for (let n = 0; n < count; n++) second(); };
  return { watch, calls, delay, power, second, seconds };
}

test("5.10 · a delay of 200 ms or more is one stall reading of its length, a shorter one none, those of one second one reading of the longest, and each stall in a later second is read too", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { watch, calls, second } = await watching(t);
  second();
  second(199);
  second(200);
  second();
  second(1_234.6);
  second();
  second();
  second(300, 700, 250);
  watch.stop();
  assert.deepEqual(calls.flat(), [stall(200), stall(1_235), stall(700)]);
});

test("5.10 · time the computer is asleep, from its suspend to its resume, is never a stall, and a stall after it wakes is read", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { watch, calls, delay, power, second } = await watching(t);
  second();
  power.emit("suspend");
  delay.beat(3_600_000);
  t.mock.timers.tick(1_000);
  power.emit("resume");
  second();
  second();
  power.emit("suspend");
  delay.beat(900_000);
  power.emit("resume");
  second();
  second();
  second(300);
  watch.stop();
  assert.deepEqual(calls.flat(), [stall(300)]);
});

test("5.10 · a real stall of the event loop is read from Node's own delay histogram as one stall reading of at least its length", async (t) => {
  const { watchFreezes } = await import("./freeze-watch.js");
  t.mock.timers.enable({ apis: ["setInterval"] });
  const calls: LagReading[][] = [];
  const watch = watchFreezes({ start: waitedOn, recorder: undefined, record: async (readings: LagReading[]) => { calls.push([...readings]); }, power: new EventEmitter() });
  t.after(() => watch.stop());
  await pause(100);
  const until = performance.now() + 400;
  while (performance.now() < until);
  await pause(100);
  t.mock.timers.tick(1_000);
  watch.stop();
  const [read, ...more] = calls.flat();
  assert.deepEqual(more, []);
  assert.ok(read !== undefined, "the stall was read");
  assert.deepEqual(read, stall(read.longestFrame));
  assert.ok(read.longestFrame >= 380, `${read.longestFrame} ms read for a loop held 400 ms`);
});

test("5.11 · each time a window stops responding one freeze reading of no length is handed over at once, together with any stall still held", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { watch, calls, second, seconds } = await watching(t);
  const [first, other] = [new EventEmitter(), new EventEmitter()];
  watch.window(first);
  watch.window(other);
  second();
  first.emit("unresponsive");
  assert.deepEqual(calls, [[unresponsive]]);
  other.emit("unresponsive");
  first.emit("unresponsive");
  assert.deepEqual(calls, [[unresponsive], [unresponsive], [unresponsive]]);
  second();
  second(800);
  assert.equal(calls.length, 3, "a stall alone is held");
  other.emit("unresponsive");
  assert.equal(calls.length, 4);
  assert.deepEqual(byLength(calls[3]!), [unresponsive, stall(800)]);
  seconds(60);
  assert.equal(calls.length, 4, "nothing handed over is handed over again");
  watch.stop();
  assert.equal(calls.length, 4);
});

test("5.2 · the main process holds its stall readings, hands them over in one call at most every 30 seconds, and hands over what it still holds when stopped, which ends the watch", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { watch, calls, second, seconds } = await watching(t);
  const window = new EventEmitter();
  watch.window(window);
  second();
  second(250);
  seconds(8);
  second(5_000);
  seconds(18);
  assert.deepEqual(calls, [], "nothing is handed over before 30 seconds");
  second();
  assert.deepEqual(calls, [[stall(250), stall(5_000)]]);
  seconds(10);
  second(400);
  seconds(18);
  assert.equal(calls.length, 1);
  second();
  assert.deepEqual(calls.slice(1), [[stall(400)]]);
  seconds(30);
  assert.equal(calls.length, 2, "no call when nothing is held");
  second(600);
  watch.stop();
  assert.deepEqual(calls.slice(2), [[stall(600)]]);
  second();
  second(900);
  window.emit("unresponsive");
  seconds(60);
  watch.stop();
  assert.equal(calls.length, 3);
});

test("5.13 · a smoke run, a start check, a callback check or a start with the lag recorder off records no stall and no unresponsive window, where every other start, one in the background included, records both", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const read = async (start: typeof waitedOn, recorder?: string) => {
    const { watch, calls, second, seconds } = await watching(t, { start, recorder });
    const window = new EventEmitter();
    watch.window(window);
    second();
    second(500);
    window.emit("unresponsive");
    seconds(60);
    second(700);
    watch.stop();
    return byLength(calls.flat());
  };
  const silent: [string, typeof waitedOn, string?][] = [
    ["a smoke run", { ...waitedOn, smoke: true }],
    ["a start check", { ...waitedOn, startCheck: true }],
    ["a callback check", { ...waitedOn, callbackCheck: true }],
    ["a start with the lag recorder off", waitedOn, "off"],
    ["a background start with the lag recorder off", { ...waitedOn, background: true }, "off"],
  ];
  for (const [what, start, recorder] of silent) assert.deepEqual(await read(start, recorder), [], what);
  const recorded: [string, typeof waitedOn, string?][] = [
    ["a start its user waits on", waitedOn],
    ["a start with the recorder set on", waitedOn, "on"],
    ["a start in the background", { ...waitedOn, background: true }],
  ];
  for (const [what, start, recorder] of recorded) assert.deepEqual(await read(start, recorder), [unresponsive, stall(500), stall(700)], what);
});
