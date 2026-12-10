import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";

import { connect, type Storytree } from "@storytree/library";

import { liveReadings, planUsageStore, type PlanUsageDb, type PlanUsageReading } from "./index.js";
import * as planUsage from "./index.js";

interface RateLimitApi {
  recordClaudeRateLimitEvent(db: PlanUsageDb, event: unknown, options: { machine: string; now: Date }): Promise<boolean>;
}
const claude = planUsage as unknown as RateLimitApi;

const NOW = new Date("2026-12-04T12:00:00.000Z");
const RESET_SECONDS = 1797037200;
const RESET = "2026-12-12T01:00:00.000Z";

const eventOf = (sevenDay: unknown, extra: Record<string, unknown> = {}) => ({
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed",
    resetsAt: RESET_SECONDS,
    rateLimitType: "seven_day",
    overageStatus: "rejected",
    overageDisabledReason: "out_of_credits",
    isUsingOverage: false,
    unifiedWindows: sevenDay === undefined ? {} : { seven_day: sevenDay },
    ...extra,
  },
  uuid: "db3dbe26-0000-4000-8000-000000000000",
  session_id: "3111dcfe-0000-4000-8000-000000000000",
});
const week = (utilization: unknown, resetsAt: unknown = RESET_SECONDS) => ({ utilization, resetsAt });

async function database(t: TestContext) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  t.after(() => server.close());
  const tag = randomBytes(4).toString("hex");
  const own: Pick<Storytree, "ownDatabase"> = { ownDatabase: (name, options) => server.ownDatabase(`${name}-${tag}`, options) };
  return planUsageStore(own);
}

const record = (db: PlanUsageDb, event: unknown, machine = "box", now = NOW) => claude.recordClaudeRateLimitEvent(db, event, { machine, now });

test("1.4 · a rate_limit_event's seven-day window is recorded for Claude as its week, with the utilization as a percent, the reset, the event as source, the machine, the session and when seen", async (t) => {
  const db = await database(t);
  assert.equal(await record(db, eventOf(week(0.66))), true);
  const [reading, ...others] = await liveReadings(db, NOW);
  assert.deepEqual(others, []);
  const { source, ...rest } = reading as PlanUsageReading;
  assert.deepEqual(rest, {
    engine: "claude",
    window: "week",
    percent: 66,
    resetsAt: RESET,
    machine: "box",
    session: "3111dcfe-0000-4000-8000-000000000000",
    seenAt: NOW.toISOString(),
  });
  assert.match(source, /rate_limit_event/);
});

test("1.4 · a utilization that does not multiply to a whole percent is recorded as the percent it names, without float noise", async (t) => {
  const db = await database(t);
  for (const [utilization, percent] of [[0.57, 57], [0.07, 7], [0.295, 29.5]] as const) {
    assert.equal(await record(db, eventOf(week(utilization))), true, String(utilization));
    assert.equal((await liveReadings(db, NOW))[0]?.percent, percent, String(utilization));
  }
});

test("1.4 · a utilization of exactly 0 and of exactly 1 are recorded, and an event with no session_id records none", async (t) => {
  const db = await database(t);
  const { session_id: _gone, ...noSession } = eventOf(week(0));
  assert.equal(await record(db, noSession), true);
  const [zero] = await liveReadings(db, NOW);
  assert.equal(zero?.percent, 0);
  assert.equal(zero?.session, undefined);
  assert.equal(await record(db, eventOf(week(1))), true);
  assert.equal((await liveReadings(db, NOW))[0]?.percent, 100);
});

test("1.4 · an event with no seven-day window records nothing, whatever its top-level reset and window type say", async (t) => {
  const db = await database(t);
  const others = eventOf(undefined, { rateLimitType: "five_hour", unifiedWindows: { five_hour: week(0.9), seven_day_opus: week(0.8) } });
  assert.equal(await record(db, others), false);
  assert.equal(await record(db, eventOf(undefined)), false);
  assert.deepEqual(await liveReadings(db, NOW), []);
});

test("1.4 · a malformed seven-day window records nothing and leaves the earlier reading as it was", async (t) => {
  const db = await database(t);
  assert.equal(await record(db, eventOf(week(0.3))), true);
  const before = await liveReadings(db, NOW);
  const later = new Date(NOW.getTime() + 600_000);
  const malformed: [string, unknown][] = [
    ["a utilization below 0", eventOf(week(-0.1))],
    ["a utilization above 1", eventOf(week(1.01))],
    ["a utilization given as a percent", eventOf(week(42))],
    ["a utilization that is a string", eventOf(week("0.5"))],
    ["a utilization that is null", eventOf(week(null))],
    ["a utilization that is missing", eventOf({ resetsAt: RESET_SECONDS })],
    ["a reset that is missing", eventOf({ utilization: 0.5 })],
    ["a reset of zero", eventOf(week(0.5, 0))],
    ["a negative reset", eventOf(week(0.5, -5))],
    ["a reset that is a string", eventOf(week(0.5, "soon"))],
    ["a seven-day window that is not an object", eventOf(42)],
    ["a seven-day window that is null", eventOf(null)],
    ["unifiedWindows that is null", eventOf(undefined, { unifiedWindows: null })],
    ["no rate_limit_info", { type: "rate_limit_event", session_id: "s" }],
    ["rate_limit_info that is null", { type: "rate_limit_event", rate_limit_info: null }],
    ["an event that is a string", "seven_day"],
    ["an event that is null", null],
  ];
  for (const [what, event] of malformed) assert.equal(await record(db, event, "box", later), false, what);
  assert.deepEqual(await liveReadings(db, NOW), before);
});
