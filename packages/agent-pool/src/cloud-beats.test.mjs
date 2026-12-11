import assert from "node:assert/strict";
import { test } from "node:test";

import { CLAIM_GRACE_MS, cloudOverflow } from "./cloud.mjs";

const T0 = Date.parse("2026-11-06T04:00:00Z");

function work(ids, extra = {}) {
  return {
    increments: ids.map((id, at) => ({ id, arc: `arc_${id}`, arcState: "active", title: id, body: "", capabilities: [`capability_${id}`], status: "proposal", parked: `2026-10-0${at + 1}T00:00:00Z` })),
    holds: { waits: {}, heldOn: {}, waitsFor: {} }, claims: extra.claims ?? [],
  };
}

function overflowOf({ clock = () => T0, lines = [], ledger = {}, history, beats } = {}) {
  const cloud = cloudOverflow({
    config: { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true }, secrets: async () => ({ token: "sk-ant-oat01-x" }), file: "/lanes/pool-cloud.json", now: clock, say: (line) => lines.push(line),
    history, beats,
    read: async () => { if (!ledger.text) throw Object.assign(new Error("none"), { code: "ENOENT" }); return ledger.text; },
    write: async (_, text) => { ledger.text = text; },
    fire: async () => { throw new Error("nothing fires here"); },
  });
  return { cloud, lines, ledger };
}

function liveLane(extra = {}) {
  return { increment: "a", session: "session_a", at: new Date(T0).toISOString(), state: "live", ...extra };
}

const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const beatLedger = (lanes, beatsSeen) => JSON.stringify({ lanes, fireErrors: 0, ...(beatsSeen == null ? {} : { beatsSeen }) });
const heldBy = (since, session = "session_cloud") => work(["a"], { claims: [{ increment: "a", session, holder: "live", since }] });

test("3.50 · once the ledger has seen a cloud lane's beat, a lane fired after that with no beat and no claim within 10 minutes of its fire fails as never started, and one fired before keeps the 30-minute grace", async () => {
  const NEVER = "never started: no beat and no claim within 10 minutes of its fire";
  const seenAt = iso(T0 - 5 * MIN);
  const lanes = (at) => [liveLane({ at })];
  const run = async (at, late, beatsSeen = seenAt) => {
    const one = overflowOf({ ledger: { text: beatLedger(lanes(at), beatsSeen) }, clock: () => Date.parse(at) + late, history: async () => [], beats: async () => undefined });
    const flying = await one.cloud.live(work(["a"]));
    return { flying, lane: JSON.parse(one.ledger.text).lanes[0], lines: one.lines };
  };

  const early = await run(iso(T0), 10 * MIN - 1);
  assert.deepEqual([early.flying, early.lane.state], [["a"], "live"], "within the 10 minutes");
  const late = await run(iso(T0), 10 * MIN + 1);
  assert.deepEqual([late.flying, late.lane.state, late.lane.why], [[], "failed", NEVER]);
  assert.ok(late.lines.includes(`cloud lane for a failed: ${NEVER}`), late.lines.join("\n"));
  const exact = await run(seenAt, 10 * MIN + 1);
  assert.deepEqual([exact.lane.state, exact.lane.why], ["failed", NEVER], "a lane fired at the moment the first beat was seen is judged by it");

  const before = await run(iso(T0 - 6 * MIN), 11 * MIN);
  assert.deepEqual([before.flying, before.lane.state], [["a"], "live"], "fired before any beat was seen: the 30-minute grace alone");
  const past = await run(iso(T0 - 6 * MIN), CLAIM_GRACE_MS + 1);
  assert.deepEqual([past.lane.state, past.lane.why], ["failed", "no claim within 30 minutes of its fire"]);

  const unseen = await run(iso(T0), 11 * MIN, null);
  assert.deepEqual([unseen.flying, unseen.lane.state], [["a"], "live"], "before any beat is seen the 30-minute grace alone judges");
});

test("3.50 · the dispatcher records when it first read any cloud lane's beat, once and in the ledger file, and a beat older than its lane's fire is no beat", async () => {
  const asked = [];
  const fresh = overflowOf({ ledger: { text: beatLedger([liveLane()]) }, clock: () => T0 + 2 * MIN, history: async () => [],
    beats: async (lane) => { asked.push(lane.increment); return { session: "session_cloud", at: iso(T0 + MIN) }; } });
  assert.deepEqual(await fresh.cloud.live(work(["a"])), ["a"], "a lane with a beat and no claim is live");
  assert.deepEqual(asked, ["a"], "the beat is asked of the live lane's increment");
  const stamped = JSON.parse(fresh.ledger.text).beatsSeen;
  assert.ok(Date.parse(stamped) >= T0 + MIN && Date.parse(stamped) <= T0 + 2 * MIN, `beatsSeen is when the beat was read: ${stamped}`);
  assert.equal(JSON.parse(fresh.ledger.text).lanes[0].state, "live", "no lane changed state: the stamp is saved on its own");

  const again = overflowOf({ ledger: fresh.ledger, clock: () => T0 + 3 * MIN, history: async () => [], beats: async () => ({ session: "session_cloud", at: iso(T0 + 2 * MIN) }) });
  await again.cloud.live(work(["a"]));
  assert.equal(JSON.parse(again.ledger.text).beatsSeen, stamped, "the first time only");

  const stale = overflowOf({ ledger: { text: beatLedger([liveLane({ at: iso(T0) })]) }, clock: () => T0 + 11 * MIN, history: async () => [],
    beats: async () => ({ session: "session_old", at: iso(T0 - MIN) }) });
  assert.deepEqual(await stale.cloud.live(work(["a"])), ["a"]);
  assert.equal(JSON.parse(stale.ledger.text).beatsSeen, undefined, "a beat from before the fire is not a beat of this lane: nothing seen");
  const staleAfter = overflowOf({ ledger: { text: beatLedger([liveLane({ at: iso(T0) })], iso(T0 - 5 * MIN)) }, clock: () => T0 + 11 * MIN, history: async () => [],
    beats: async () => ({ session: "session_old", at: iso(T0 - MIN) }) });
  await staleAfter.cloud.live(work(["a"]));
  assert.equal(JSON.parse(staleAfter.ledger.text).lanes[0].why, "never started: no beat and no claim within 10 minutes of its fire", "and does not spare the lane the 10 minutes");
});

test("3.50 · a lane with a beat and no claim yet keeps the 30-minute grace, then fails as never claimed; a lane holding a claim is never failed as never started, with or without a beat", async () => {
  const seenAt = iso(T0 - 5 * MIN);
  const beat = async () => ({ session: "session_cloud", at: iso(T0 + MIN) });
  const waiting = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + 20 * MIN, history: async () => [], beats: beat });
  assert.deepEqual(await waiting.cloud.live(work(["a"])), ["a"], "a beat and no claim at 20 minutes: still live");
  const done = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + CLAIM_GRACE_MS + 1, history: async () => [], beats: beat });
  assert.deepEqual(await done.cloud.live(work(["a"])), []);
  assert.equal(JSON.parse(done.ledger.text).lanes[0].why, "no claim within 30 minutes of its fire");

  const silentButHeld = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + 20 * MIN, history: async () => [], beats: async () => undefined });
  assert.deepEqual(await silentButHeld.cloud.live(heldBy(iso(T0 + 2 * MIN))), ["a"], "a lane that holds a claim and cannot beat is live");
});

test("3.50 · a lane holding a live claim whose beats stopped, its last beat ended or older than a minute, fails as went silent at its last beat's time, holding its claim; a fresh beat keeps it live", async () => {
  const claimed = iso(T0 + 2 * MIN);
  const lastBeat = iso(T0 + 10 * MIN);
  const judge = async (now, beat) => {
    const one = overflowOf({ ledger: { text: beatLedger([liveLane()], iso(T0 - MIN)) }, clock: () => now, history: async () => [], beats: async () => beat });
    const flying = await one.cloud.live(heldBy(claimed));
    return { flying, lane: JSON.parse(one.ledger.text).lanes[0], lines: one.lines };
  };
  const WHY = `went silent at ${lastBeat}, holding its claim`;

  const fresh = await judge(Date.parse(lastBeat) + 59_000, { session: "session_cloud", at: lastBeat });
  assert.deepEqual([fresh.flying, fresh.lane.state, fresh.lane.claimed], [["a"], "live", "session_cloud"], "a beat under a minute old: live");
  const stopped = await judge(Date.parse(lastBeat) + 61_000, { session: "session_cloud", at: lastBeat });
  assert.deepEqual([stopped.flying, stopped.lane.state, stopped.lane.why], [[], "failed", WHY]);
  assert.ok(stopped.lines.includes(`cloud lane for a failed: ${WHY}`), stopped.lines.join("\n"));
  const ended = await judge(Date.parse(lastBeat) + 5_000, { session: "session_cloud", at: lastBeat, ended: iso(Date.parse(lastBeat)) });
  assert.deepEqual([ended.flying, ended.lane.state, ended.lane.why], [[], "failed", WHY], "a last beat that ended: silent at once");

  const unbeaten = await judge(T0 + 40 * MIN, undefined);
  assert.deepEqual([unbeaten.flying, unbeaten.lane.state], [["a"], "live"], "no beat to go silent: a live claim stays live");
});
