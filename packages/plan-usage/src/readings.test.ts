import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { test } from "node:test";

import { connect, type Storytree } from "@storytree/library";

import { liveReadings, planUsageStore, recordClaudeStatusLine, type PlanUsageReading } from "./index.js";
import * as planUsage from "./index.js";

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
    window: "week",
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

test("1.1 · a later reading from the same machine becomes that machine's live reading", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "old"), { machine: "laptop", now: NOW });
  await recordClaudeStatusLine(db, statusLine(25, RESET_SECONDS + 3600, "new"), { machine: "laptop", now: at(5) });
  assert.deepEqual(await liveReadings(db, at(6)), [{
    engine: "claude",
    window: "week",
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

const FIVE_HOURS = new Date(NOW.getTime() + 3 * 3_600_000);
const MONTH = new Date("2027-01-02T00:00:00.000Z");

const kimiPayload = (month: number, five: number, resets: { month?: Date; five?: Date } = {}) => ({
  code: 0,
  msg: "success",
  data: {
    kind: "ok",
    quota: {
      usages: {
        limit5h: { usedRatio: five, resetAt: (resets.five ?? FIVE_HOURS).toISOString() },
        monthTotal: { usedRatio: month, resetAt: (resets.month ?? MONTH).toISOString() },
        monthCode: { usedRatio: 0.99, resetAt: MONTH.toISOString() },
      },
      extraUsage: null,
    },
  },
});

const recordKimi = (db: unknown, payload: unknown, machine: string, now: Date): Promise<unknown> =>
  (planUsage as unknown as { recordKimiUsage(db: unknown, payload: unknown, options: { machine: string; now: Date }): Promise<unknown> }).recordKimiUsage(db, payload, { machine, now });

const inOrder = (readings: PlanUsageReading[]) => [...readings].sort((a, b) => `${a.engine}/${a.window}`.localeCompare(`${b.engine}/${b.window}`));
const brief = (readings: PlanUsageReading[]) => inOrder(readings).map(({ engine, window, percent, machine }) => ({ engine, window, percent, machine }));

test("1.2 · Kimi's month and five-hour readings are both live at once, each naming its window, beside Claude's week", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(40), { machine: "laptop", now: NOW });
  await recordKimi(db, kimiPayload(0.25, 0.1), "mint", at(1));
  assert.deepEqual(brief(await liveReadings(db, at(2))), [
    { engine: "claude", window: "week", percent: 40, machine: "laptop" },
    { engine: "kimi", window: "five-hours", percent: 10, machine: "mint" },
    { engine: "kimi", window: "month", percent: 25, machine: "mint" },
  ]);
});

test("1.2 · each window's live reading is its own newest seen across machines, so a later reading of one window leaves the other window's", async (t) => {
  const db = await database(t);
  await recordKimi(db, kimiPayload(0.25, 0.1), "mint", at(1));
  await recordKimi(db, kimiPayload(0.3, 0.2), "laptop", at(10));
  await recordKimi(db, kimiPayload(0.28, 0.9), "mint", at(5));
  await recordKimi(db, { ...kimiPayload(0.5, 0.5), data: { kind: "error" } }, "desktop", at(20));
  assert.deepEqual(brief(await liveReadings(db, at(30))), [
    { engine: "kimi", window: "five-hours", percent: 20, machine: "laptop" },
    { engine: "kimi", window: "month", percent: 30, machine: "laptop" },
  ]);
  await recordKimi(db, kimiPayload(0.35, 0.05, { five: new Date(NOW.getTime() - 60_000) }), "desktop", at(40));
  assert.deepEqual(brief(await liveReadings(db, at(41))), [{ engine: "kimi", window: "month", percent: 35, machine: "desktop" }]);
});

test("1.2 · a window whose newest reading is past its reset gives nothing, never an older one still ahead, while the engine's other window stays live", async (t) => {
  const db = await database(t);
  await recordKimi(db, kimiPayload(0.25, 0.7), "mint", at(1));
  await recordKimi(db, kimiPayload(0.26, 0.1, { five: at(20) }), "laptop", at(10));
  assert.deepEqual(brief(await liveReadings(db, at(10))), [
    { engine: "kimi", window: "five-hours", percent: 10, machine: "laptop" },
    { engine: "kimi", window: "month", percent: 26, machine: "laptop" },
  ]);
  assert.deepEqual(brief(await liveReadings(db, at(20))), [{ engine: "kimi", window: "month", percent: 26, machine: "laptop" }]);
  assert.deepEqual(await liveReadings(db, new Date(MONTH.getTime())), []);
});

test("1.2 · a store first created with the earlier one-row-per-engine-and-machine table still records and reads every window once opened by the new code", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const tag = randomBytes(4).toString("hex");
  const earlier = await connect({ url });
  const legacy = await earlier.ownDatabase(`storytree-plan-usage-${tag}`, {
    tables: [
      `CREATE TABLE IF NOT EXISTS plan_usage (
        engine      text NOT NULL,
        machine     text NOT NULL,
        percent     double precision NOT NULL,
        resets_at   timestamptz NOT NULL,
        source      text NOT NULL,
        session     text,
        seen_at     timestamptz NOT NULL,
        PRIMARY KEY (engine, machine)
      )`,
    ],
  });
  await legacy.query("INSERT INTO plan_usage (engine, machine, percent, resets_at, source, session, seen_at) VALUES ('claude', 'laptop', 55, $1, 'Claude Code status line', 'old', $2)", [RESET, NOW]);
  await earlier.close();
  const later = await connect({ url });
  t.after(() => later.close());
  const db = await planUsageStore({ ownDatabase: (name, options) => later.ownDatabase(`${name}-${tag}`, options) });
  assert.equal(await recordClaudeStatusLine(db, statusLine(60, RESET_SECONDS, "new"), { machine: "laptop", now: at(5) }), true);
  await recordKimi(db, kimiPayload(0.25, 0.1), "mint", at(6));
  const live = inOrder(await liveReadings(db, at(7)));
  assert.deepEqual(live.filter((reading) => reading.engine === "claude").map(({ window, percent, session }) => ({ window, percent, session })), [{ window: "week", percent: 60, session: "new" }]);
  assert.deepEqual(live.filter((reading) => reading.engine === "kimi").map(({ window, percent }) => ({ window, percent })), [{ window: "five-hours", percent: 10 }, { window: "month", percent: 25 }]);
});

type HistoryFilter = { engine?: "claude" | "kimi"; window?: "week" | "month" | "five-hours"; since?: Date };

const history = (db: unknown, filter?: HistoryFilter): Promise<PlanUsageReading[]> =>
  (planUsage as unknown as { readingHistory(db: unknown, filter?: HistoryFilter): Promise<PlanUsageReading[]> }).readingHistory(db, filter);

const claudeRow = (percent: number, session: string, machine: string, seenAt: Date): PlanUsageReading => ({
  engine: "claude",
  window: "week",
  percent,
  resetsAt: RESET,
  source: "Claude Code status line",
  machine,
  session,
  seenAt: seenAt.toISOString(),
});

test("1.5 · a later reading in the same UTC hour replaces that hour's row, whole", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "first"), { machine: "laptop", now: at(5) });
  await recordClaudeStatusLine(db, statusLine(25, RESET_SECONDS, "second"), { machine: "laptop", now: at(55) });
  assert.deepEqual(await history(db), [claudeRow(25, "second", "laptop", at(55))]);
});

test("1.5 · a reading in a later hour adds a row and leaves every earlier hour's row as it was", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "a"), { machine: "laptop", now: at(-70) });
  await recordClaudeStatusLine(db, statusLine(20, RESET_SECONDS, "b"), { machine: "laptop", now: at(10) });
  await recordClaudeStatusLine(db, statusLine(21, RESET_SECONDS, "c"), { machine: "laptop", now: at(20) });
  await recordClaudeStatusLine(db, statusLine(30, RESET_SECONDS, "d"), { machine: "laptop", now: at(65) });
  assert.deepEqual(await history(db), [
    claudeRow(10, "a", "laptop", at(-70)),
    claudeRow(21, "c", "laptop", at(20)),
    claudeRow(30, "d", "laptop", at(65)),
  ]);
});

test("1.5 · hours are UTC clock hours: readings a minute apart across the hour boundary are two rows", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "a"), { machine: "laptop", now: new Date("2026-12-04T12:59:59.000Z") });
  await recordClaudeStatusLine(db, statusLine(11, RESET_SECONDS, "b"), { machine: "laptop", now: new Date("2026-12-04T13:00:00.000Z") });
  assert.deepEqual((await history(db)).map(({ percent }) => percent), [10, 11]);
});

test("1.5 · each machine keeps its own row in an hour, read oldest first and by machine at the same instant", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(30, RESET_SECONDS, "m"), { machine: "mint", now: at(30) });
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "l"), { machine: "laptop", now: at(10) });
  await recordClaudeStatusLine(db, statusLine(20, RESET_SECONDS, "d"), { machine: "desktop", now: at(30) });
  assert.deepEqual(await history(db), [
    claudeRow(10, "l", "laptop", at(10)),
    claudeRow(20, "d", "desktop", at(30)),
    claudeRow(30, "m", "mint", at(30)),
  ]);
});

test("1.5 · a Kimi reading lands in the history once per window, with no session", async (t) => {
  const db = await database(t);
  await recordKimi(db, kimiPayload(0.25, 0.1), "mint", at(1));
  const rows = await history(db);
  assert.deepEqual(inOrder(rows).map(({ engine, window, percent, machine, seenAt }) => ({ engine, window, percent, machine, seenAt })), [
    { engine: "kimi", window: "five-hours", percent: 10, machine: "mint", seenAt: at(1).toISOString() },
    { engine: "kimi", window: "month", percent: 25, machine: "mint", seenAt: at(1).toISOString() },
  ]);
  assert.ok(rows.every((row) => !("session" in row)));
});

test("1.5 · the history is filtered by engine, by window, and by both when given", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(40), { machine: "laptop", now: at(1) });
  await recordKimi(db, kimiPayload(0.25, 0.1), "mint", at(2));
  assert.deepEqual(brief(await history(db, { engine: "kimi" })), [
    { engine: "kimi", window: "five-hours", percent: 10, machine: "mint" },
    { engine: "kimi", window: "month", percent: 25, machine: "mint" },
  ]);
  assert.deepEqual(brief(await history(db, { window: "month" })), [{ engine: "kimi", window: "month", percent: 25, machine: "mint" }]);
  assert.deepEqual(brief(await history(db, { engine: "claude", window: "week" })), [{ engine: "claude", window: "week", percent: 40, machine: "laptop" }]);
  assert.deepEqual(await history(db, { engine: "claude", window: "month" }), []);
});

test("1.5 · the history since a time starts at that instant, inclusive, and gives nothing after the newest", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "a"), { machine: "laptop", now: at(-70) });
  await recordClaudeStatusLine(db, statusLine(20, RESET_SECONDS, "b"), { machine: "laptop", now: at(10) });
  await recordClaudeStatusLine(db, statusLine(30, RESET_SECONDS, "c"), { machine: "laptop", now: at(70) });
  assert.deepEqual((await history(db, { since: at(10) })).map(({ percent }) => percent), [20, 30]);
  assert.deepEqual((await history(db, { since: new Date(at(10).getTime() + 1) })).map(({ percent }) => percent), [30]);
  assert.deepEqual(await history(db, { since: new Date(at(70).getTime() + 1) }), []);
});

test("1.5 · the history keeps a reading whose reset has passed, and the live readings still give only the newest", async (t) => {
  const db = await database(t);
  await recordClaudeStatusLine(db, statusLine(10, RESET_SECONDS, "old"), { machine: "laptop", now: at(-70) });
  await recordClaudeStatusLine(db, statusLine(20, RESET_SECONDS, "new"), { machine: "laptop", now: at(10) });
  assert.deepEqual((await history(db)).map(({ session }) => session), ["old", "new"]);
  assert.deepEqual((await liveReadings(db, at(11))).map(({ session }) => session), ["new"]);
  const past = new Date(new Date(RESET).getTime() + 86_400_000);
  assert.deepEqual(await liveReadings(db, past), []);
  assert.deepEqual((await history(db)).map(({ session }) => session), ["old", "new"]);
});
