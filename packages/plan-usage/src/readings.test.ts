import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { test } from "node:test";

import { connect, type Storytree } from "@storytree/library";

import { liveReadings, planUsageStore, recordClaudeStatusLine, type PlanUsageReading } from "./index.js";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const RESET = "2026-12-08T09:00:00.000Z";
const RESET_SECONDS = Date.parse(RESET) / 1000;

const statusLine = (percent: unknown, resets: unknown = RESET_SECONDS, session = "s1") => ({
  session_id: session,
  rate_limits: {
    five_hour: { used_percentage: 99, resets_at: RESET_SECONDS + 5 },
    seven_day: { used_percentage: percent, resets_at: resets },
    seven_day_opus: { used_percentage: 98, resets_at: RESET_SECONDS + 7 },
  },
});

async function database(t: { after(fn: () => Promise<void>): void }) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  t.after(() => server.close());
  const tag = randomBytes(4).toString("hex");
  const own: Pick<Storytree, "ownDatabase"> = { ownDatabase: (name, options) => server.ownDatabase(`${name}-${tag}`, options) };
  return planUsageStore(own);
}

const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

test("1.1 · a status line's weekly window is recorded for Claude with its percent, reset, source, machine, session and seen time, never its five-hour or model windows", async (t) => {
  const db = await database(t);
  assert.equal(await recordClaudeStatusLine(db, statusLine(42.5), { machine: "laptop", now: NOW }), true);
  const expected: PlanUsageReading = {
    engine: "claude",
    percent: 42.5,
    resetsAt: RESET,
    source: "Claude Code status line",
    machine: "laptop",
    session: "s1",
    seenAt: NOW.toISOString(),
  };
  assert.deepEqual(await liveReadings(db, NOW), [expected]);
});

test("1.1 · a status line with no weekly window records nothing, even with the five-hour and model windows present", async (t) => {
  const db = await database(t);
  const onlyOthers = { session_id: "s1", rate_limits: { five_hour: { used_percentage: 50, resets_at: RESET_SECONDS }, seven_day_sonnet: { used_percentage: 60, resets_at: RESET_SECONDS } } };
  assert.equal(await recordClaudeStatusLine(db, onlyOthers, { machine: "laptop", now: NOW }), false);
  assert.deepEqual(await liveReadings(db, NOW), []);
});

test("1.1 · a malformed weekly window records nothing and leaves the earlier reading as it was", async (t) => {
  const db = await database(t);
  assert.equal(await recordClaudeStatusLine(db, statusLine(30), { machine: "laptop", now: NOW }), true);
  const before = await liveReadings(db, NOW);
  const malformed: [string, unknown][] = [
    ["a percentage below 0", statusLine(-1)],
    ["a percentage above 100", statusLine(100.5)],
    ["a percentage that is a string", statusLine("42")],
    ["a percentage that is null", statusLine(null)],
    ["a reset of zero", statusLine(50, 0)],
    ["a negative reset", statusLine(50, -5)],
    ["a reset that is a string", statusLine(50, "soon")],
    ["a reset that is missing", { session_id: "s1", rate_limits: { seven_day: { used_percentage: 50 } } }],
    ["rate_limits null", { session_id: "s1", rate_limits: null }],
    ["no rate_limits", { session_id: "s1" }],
    ["a weekly window that is not an object", { session_id: "s1", rate_limits: { seven_day: 42 } }],
    ["input that is a string", "seven_day"],
    ["input that is null", null],
  ];
  for (const [what, input] of malformed) {
    assert.equal(await recordClaudeStatusLine(db, input, { machine: "laptop", now: at(10) }), false, what);
  }
  assert.deepEqual(await liveReadings(db, NOW), before);
});

test("1.1 · a percentage of exactly 0 and of exactly 100 are recorded", async (t) => {
  const db = await database(t);
  assert.equal(await recordClaudeStatusLine(db, statusLine(0), { machine: "laptop", now: NOW }), true);
  assert.equal((await liveReadings(db, NOW))[0]?.percent, 0);
  assert.equal(await recordClaudeStatusLine(db, statusLine(100), { machine: "laptop", now: at(1) }), true);
  assert.equal((await liveReadings(db, NOW))[0]?.percent, 100);
});

test("1.1 · with no options the reading is for this machine's host name, seen now", async (t) => {
  const db = await database(t);
  const farOff = Date.parse("2100-01-01T00:00:00Z") / 1000;
  const started = Date.now();
  assert.equal(await recordClaudeStatusLine(db, statusLine(12, farOff, "s9")), true);
  const [reading] = await liveReadings(db);
  assert.equal(reading?.machine, hostname());
  assert.equal(reading?.session, "s9");
  assert.ok(Date.parse(reading!.seenAt) >= started - 1000 && Date.parse(reading!.seenAt) <= Date.now() + 1000);
});

test("1.1 · a later reading from the same machine replaces its earlier one", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "old"), { machine: "laptop", now: NOW });
  await recordClaudeStatusLine(db, statusLine(25, RESET_SECONDS + 3600, "new"), { machine: "laptop", now: at(5) });
  assert.deepEqual(await liveReadings(db, at(6)), [{
    engine: "claude",
    percent: 25,
    resetsAt: new Date((RESET_SECONDS + 3600) * 1000).toISOString(),
    source: "Claude Code status line",
    machine: "laptop",
    session: "new",
    seenAt: at(5).toISOString(),
  }]);
});

test("1.2 · with no reading recorded the live readings are empty", async (t) => {
  const db = await database(t);
  assert.deepEqual(await liveReadings(db, NOW), []);
});

test("1.2 · the live reading is the newest seen across machines, not the highest or the first recorded", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(80, RESET_SECONDS, "a"), { machine: "mint", now: at(5) });
  await recordClaudeStatusLine(db, statusLine(20, RESET_SECONDS, "b"), { machine: "laptop", now: at(10) });
  await recordClaudeStatusLine(db, statusLine(90, RESET_SECONDS, "c"), { machine: "desktop", now: at(1) });
  const live = await liveReadings(db, at(11));
  assert.deepEqual(live.map(({ machine, percent, session }) => ({ machine, percent, session })), [{ machine: "laptop", percent: 20, session: "b" }]);
});

test("1.2 · a reading whose reset has passed gives nothing, and the reset instant itself is already past", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(40), { machine: "laptop", now: NOW });
  const reset = new Date(RESET);
  assert.equal((await liveReadings(db, new Date(reset.getTime() - 1))).length, 1);
  assert.deepEqual(await liveReadings(db, reset), []);
  assert.deepEqual(await liveReadings(db, new Date(reset.getTime() + 86_400_000)), []);
});

test("1.2 · an engine whose newest reading is past its reset gives nothing, never an older one still ahead", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(70, RESET_SECONDS, "older"), { machine: "mint", now: NOW });
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS - 4 * 86_400, "newer"), { machine: "laptop", now: at(30) });
  assert.deepEqual(await liveReadings(db, at(60)), []);
});
