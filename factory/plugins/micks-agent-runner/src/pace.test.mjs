import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { GiB } from "./fixtures/readings.mjs";
import { runPool } from "./launch.mjs";
import * as pace from "./pace.mjs";

const reserve = { cores: 2, memoryBytes: 3 * GiB };
const lane = { cores: 2, memoryBytes: 3 * GiB };
const room = (reading, options = {}) => pace.roomOf(reading, { reserve, lane, ...options });

test("30.2 · the room is how many more engines fit above the reserve: free CPU is the cores less the busier load average, free memory what is available, the tighter part decides, and it is never below 0", () => {
  const reading = { cores: 12, load1: 3, load5: 5, memAvailable: 10 * GiB };
  assert.equal(room(reading), 2, "7 cores free less the reserve's 2 is 2 shares; 10 GB less 3 GB is 2 shares");
  assert.equal(room({ ...reading, load1: 8 }), 1, "the one-minute average is the busier: 4 cores free, one share above the reserve");
  assert.equal(room({ ...reading, load5: 8 }), 1, "the five-minute average is the busier: 4 cores free");
  assert.equal(room({ ...reading, memAvailable: 6 * GiB }), 1, "memory is the tighter part: 3 GB above the reserve is one share");
  assert.equal(room({ ...reading, load5: 9, memAvailable: 100 * GiB }), 0, "CPU is the tighter part: 3 cores free is under reserve plus a share");
  assert.equal(room({ ...reading, load1: 8, memAvailable: 6 * GiB }), 1, "free exactly at the reserve plus one share still lets one in");
  assert.equal(room({ ...reading, load1: 8.1 }), 0, "a tenth of a core short of that lets none in");
  assert.equal(room({ ...reading, load5: 40 }), 0, "a load far over the cores is no room, never a negative one");
  assert.equal(room({ ...reading, memAvailable: 1 * GiB }), 0, "memory under the reserve is no room");
  assert.equal(room(reading, { reserve: { cores: 5, memoryBytes: 3 * GiB } }), 1, "a larger reserve takes room away: 7 cores free less 5 is one share");
  assert.equal(pace.roomOf(reading), 2, "the reserve and the share default to one engine's: 2 cores and 3 GB");
});

test("30.2 · a part of the reading that cannot be read bounds nothing: with the load unread memory alone decides, with memory unread the load alone, and with neither the room is unbounded", () => {
  assert.equal(room({ cores: 12, load1: NaN, load5: NaN, memAvailable: 6 * GiB }), 1, "memory alone: 3 GB above the reserve");
  assert.equal(room({ cores: 12, load1: 3, load5: 5, memAvailable: NaN }), 2, "load alone: 5 cores above the reserve");
  assert.equal(room({ cores: 12, load1: 3, load5: 5 }), 2, "memory left out of the reading is unread too");
  assert.equal(room({ cores: 12, load1: NaN, load5: NaN, memAvailable: NaN }), Infinity);
  assert.equal(room({}), Infinity, "nothing read: dispatch as usual");
});

test("30.2 · the box reading comes from /proc/loadavg and /proc/meminfo alone, never Claude's or Codex's usage; a source that cannot be read leaves its part unread", async () => {
  const files = {
    "/proc/loadavg": "5.10 7.50 12.00 3/900 4242\n",
    "/proc/meminfo": "MemTotal:       32808824 kB\nMemFree:          100000 kB\nMemAvailable:   10485760 kB\n",
  };
  const asked = [];
  const readText = async (path) => { asked.push(path); if (!(path in files)) throw new Error(`ENOENT ${path}`); return files[path]; };
  const reading = await pace.readBoxReading({ cores: 12, readText });
  assert.deepEqual(asked.sort(), ["/proc/loadavg", "/proc/meminfo"], "no provider's usage is read, so none can slow dispatch");
  assert.deepEqual(reading, { cores: 12, load1: 5.1, load5: 7.5, memAvailable: 10 * GiB });
  assert.equal(room(reading), 1, "4.5 cores free less 2 is one share, though 10 GB would take two");

  const noLoad = await pace.readBoxReading({ cores: 12, readText: async (path) => { if (path === "/proc/loadavg") throw new Error("no /proc"); return files[path]; } });
  assert.equal(room(noLoad), 2, "memory alone: 7 GB above the reserve is two shares");

  const bare = await pace.readBoxReading({ cores: 12, readText: async () => { throw new Error("no /proc"); } });
  assert.equal(room(bare), Infinity, "no /proc: nothing held back");
});

const readingOf = (reading) => async () => reading;

test("30.9 · a second whole run has room when the reading leaves at least one engine share above the reserve on both parts, said in the reading's own words", async () => {
  const reading = { cores: 12, load1: 3, load5: 5, memAvailable: 10 * GiB };
  const answer = await pace.secondRunRoom({ env: {}, reading: readingOf(reading), reserve });
  assert.equal(answer.room, true);
  assert.equal(answer.said, pace.describeReading(reading, reserve));
  const edge = { cores: 12, load1: 8, load5: 8, memAvailable: 6 * GiB };
  assert.equal((await pace.secondRunRoom({ env: {}, reading: readingOf(edge), reserve })).room, true, "free exactly at the reserve plus one share is room");
  assert.equal((await pace.secondRunRoom({ env: {}, reading: readingOf({ ...edge, load1: 8.1 }), reserve })).room, false, "a tenth of a core short on CPU is none");
  assert.equal((await pace.secondRunRoom({ env: {}, reading: readingOf({ ...edge, memAvailable: 6 * GiB - 1 }), reserve })).room, false, "a byte short on memory is none");
});

test("30.9 · a second whole run has no room when the reading is under the reserve plus a share on CPU or on memory alone, and the line says what it read", async () => {
  const busy = { cores: 12, load1: 11, load5: 11, memAvailable: 20 * GiB };
  const cpu = await pace.secondRunRoom({ env: {}, reading: readingOf(busy), reserve });
  assert.equal(cpu.room, false);
  assert.equal(cpu.said, pace.describeReading(busy, reserve));
  const tight = { cores: 12, load1: 1, load5: 1, memAvailable: 4 * GiB };
  const memory = await pace.secondRunRoom({ env: {}, reading: readingOf(tight), reserve });
  assert.equal(memory.room, false);
  assert.equal(memory.said, pace.describeReading(tight, reserve));
  assert.equal((await pace.secondRunRoom({ env: {}, reading: readingOf({ cores: 12, load1: 1, load5: 1, memAvailable: 20 * GiB }), reserve: { cores: 11, memoryBytes: 3 * GiB } })).room, false, "a larger reserve takes the room away");
});

test("30.9 · a reading with no part read, or a reading that throws, gives no room, so such a machine keeps one whole run at a time", async () => {
  for (const unread of [{ cores: 12, load1: NaN, load5: NaN, memAvailable: NaN }, { cores: undefined, load1: undefined, load5: undefined, memAvailable: NaN }, {}]) {
    assert.equal((await pace.secondRunRoom({ env: {}, reading: readingOf(unread), reserve })).room, false, JSON.stringify(unread));
  }
  const thrown = await pace.secondRunRoom({ env: {}, reading: () => { throw new Error("no /proc"); }, reserve });
  assert.equal(thrown.room, false);
  assert.equal(typeof thrown.said, "string");
  const rejected = await pace.secondRunRoom({ env: {}, reading: async () => { throw new Error("no /proc"); }, reserve });
  assert.equal(rejected.room, false);
});

test("30.9 · the reserve defaults to the pool configuration's, found through AGENT_POOL_CONFIG", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "second-run-room-"));
  t.after(() => removeTemp(dir));
  const file = join(dir, "agent-pool.json");
  writeFileSync(file, JSON.stringify({ reserve: { cores: 5, memory: "4G" } }));
  const env = { AGENT_POOL_CONFIG: file };
  const roomy = { cores: 12, load1: 3, load5: 3, memAvailable: 10 * GiB };
  const answer = await pace.secondRunRoom({ env, reading: readingOf(roomy) });
  assert.equal(answer.room, true, "7 cores above and 6 GB above the file's reserve is a share on each part");
  assert.equal(answer.said, pace.describeReading(roomy, { cores: 5, memoryBytes: 4 * GiB }));
  assert.equal((await pace.secondRunRoom({ env, reading: readingOf({ ...roomy, load1: 6, load5: 6 }) })).room, false, "6 cores free is one above the file's reserve of 5, short of a share");
  assert.equal((await pace.secondRunRoom({ env, reading: readingOf({ ...roomy, memAvailable: 5 * GiB }) })).room, false, "5 GB is one above the file's reserve of 4, short of a share");
  const open = join(dir, "open.json");
  writeFileSync(open, "{}");
  assert.equal((await pace.secondRunRoom({ env: { AGENT_POOL_CONFIG: open }, reading: readingOf({ cores: 12, load1: 8, load5: 8, memAvailable: 6 * GiB }) })).room, true, "no reserve in the file is one engine's share");
});

const work = (ids) => ({ increments: ids.map((id, at) => ({ id, arc: `arc_${id}`, arcState: "active", title: id, body: "", status: "proposal", parked: `2026-10-0${at + 1}T00:00:00Z` })), holds: { waits: {}, heldOn: {} }, claims: [] });

for (const [what, unread] of [["a pace", { pace: async () => { throw new Error("proc unreadable"); } }], ["a room reading", { room: async () => { throw new Error("proc unreadable"); } }]]) {
  test(`30.2 · ${what} that throws lets the dispatcher run on as usual, saying once that the box's readings are unread`, async () => {
    const lines = [], started = [];
    let ran = 0;
    await runPool({
      survey: async () => work(["a"]), maxLanes: async () => 1, count: async () => ran, stopFile: "/lanes/pool-stop", exists: async () => ran > 0, now: () => Date.parse("2026-10-23T12:00:00Z"), say: (line) => lines.push(line),
      launch: async (one, { engineUp }) => { started.push(one.id); ran += 1; engineUp(); return 0; }, sleep: async () => {}, ...unread,
    });
    assert.deepEqual(started, ["a"], "an unread box dispatches as usual");
    assert.equal(lines.filter((line) => /box readings unread \(proc unreadable\)/.test(line)).length, 1);
  });
}
