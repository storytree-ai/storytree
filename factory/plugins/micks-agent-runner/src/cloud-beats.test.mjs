import assert from "node:assert/strict";
import { test } from "node:test";

import * as cloudModule from "./cloud.mjs";
import { CLAIM_GRACE_MS, cloudCounts, cloudOverflow, judgeLanes } from "./cloud.mjs";
import { pickPool } from "./feed.mjs";

const T0 = Date.parse("2026-11-06T04:00:00Z");

function work(ids, extra = {}) {
  return {
    increments: ids.map((id, at) => ({ id, arc: `arc_${id}`, arcState: "active", title: id, body: "", capabilities: [`capability_${id}`], status: "proposal", parked: `2026-10-0${at + 1}T00:00:00Z` })),
    holds: { waits: {}, heldOn: {}, waitsFor: {} }, claims: extra.claims ?? [],
  };
}

function overflowOf({ clock = () => T0, lines = [], ledger = {}, history, beats, body, route } = {}) {
  const cloud = cloudOverflow({
    config: { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true }, secrets: async () => ({ token: "sk-ant-oat01-x" }), file: "/lanes/pool-cloud.json", now: clock, say: (line) => lines.push(line),
    history, beats, route, ...(body ? { body } : {}),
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

test("3.50 · once the ledger has seen a cloud lane's beat, a lane fired after that with no beat and no claim within 10 minutes of its fire reads waiting, not failed, and one fired before keeps the 30-minute grace", async () => {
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
  assert.deepEqual([late.flying, late.lane.state, late.lane.why], [["a"], "waiting", undefined]);
  assert.ok(late.lines.includes("cloud lane for a waiting"), late.lines.join("\n"));
  const exact = await run(seenAt, 10 * MIN + 1);
  assert.deepEqual([exact.lane.state, exact.lane.why], ["waiting", undefined], "a lane fired at the moment the first beat was seen is judged by it");

  const before = await run(iso(T0 - 6 * MIN), 11 * MIN);
  assert.deepEqual([before.flying, before.lane.state], [["a"], "live"], "fired before any beat was seen: the 30-minute grace alone");
  const past = await run(iso(T0 - 6 * MIN), CLAIM_GRACE_MS + 1);
  assert.deepEqual([past.flying, past.lane.state, past.lane.why], [["a"], "waiting", undefined]);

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
  assert.equal(JSON.parse(staleAfter.ledger.text).lanes[0].state, "waiting", "and does not spare the lane the 10 minutes");
});

test("3.50 · a lane with a beat and no claim yet keeps the 30-minute grace, then reads waiting, not failed; a lane holding a claim never reads waiting, with or without a beat", async () => {
  const seenAt = iso(T0 - 5 * MIN);
  const beat = async () => ({ session: "session_cloud", at: iso(T0 + MIN) });
  const waiting = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + 20 * MIN, history: async () => [], beats: beat });
  assert.deepEqual(await waiting.cloud.live(work(["a"])), ["a"], "a beat and no claim at 20 minutes: still live");
  const done = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + CLAIM_GRACE_MS + 1, history: async () => [], beats: beat });
  assert.deepEqual(await done.cloud.live(work(["a"])), ["a"]);
  assert.deepEqual([JSON.parse(done.ledger.text).lanes[0].state, JSON.parse(done.ledger.text).lanes[0].why], ["waiting", undefined]);

  const silentButHeld = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + 20 * MIN, history: async () => [], beats: async () => undefined });
  assert.deepEqual(await silentButHeld.cloud.live(heldBy(iso(T0 + 2 * MIN))), ["a"], "a lane that holds a claim and cannot beat is live");
});

test("3.50 · a lane holding a live claim whose beats stopped, its last beat ended or older than a minute, fails as went silent at its last beat's time, holding its claim; a fresh beat keeps it live", async () => {
  const claimed = iso(T0 + 2 * MIN);
  const lastBeat = iso(T0 + 10 * MIN);
  const judge = async (now, beat) => {
    const one = overflowOf({ ledger: { text: beatLedger([liveLane()], iso(T0 - MIN)) }, clock: () => now, history: async () => [], beats: async () => beat, route: async () => "up" });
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

const HOUR = 60 * MIN;
const waitingLane = (extra = {}) => liveLane({ state: "waiting", ...extra });
const judgeOne = async (lane, { now, found = work(["a"]), beat, history = [], body = "", route }) => {
  const one = overflowOf({ ledger: { text: beatLedger([lane], iso(T0 - MIN)) }, clock: () => now, history: async () => history, body: async () => body, beats: async () => beat, route });
  const flying = await one.cloud.live(found);
  return { flying, lane: JSON.parse(one.ledger.text).lanes[0], lines: one.lines };
};

test("3.50 · a lane with no claim 30 minutes after its fire reads waiting whether or not it beats, and fails as no claim within 8 hours of its fire once 8 hours have passed", async () => {
  assert.equal(cloudModule.QUEUE_LIMIT_MS, 8 * HOUR, "the queue limit is 8 hours");
  const beat = { session: "session_cloud", at: iso(T0 + 20 * MIN) };
  for (const seen of [undefined, beat]) {
    const waiting = await judgeOne(liveLane(), { now: T0 + CLAIM_GRACE_MS + 1, beat: seen });
    assert.deepEqual([waiting.flying, waiting.lane.state, waiting.lane.why], [["a"], "waiting", undefined], `beat ${seen ? "fresh" : "none"}`);
  }
  const queued = await judgeOne(waitingLane(), { now: T0 + 8 * HOUR - 1 });
  assert.deepEqual([queued.flying, queued.lane.state], [["a"], "waiting"], "just under 8 hours: still waiting");
  const gone = await judgeOne(waitingLane(), { now: T0 + 8 * HOUR + 1 });
  assert.deepEqual([gone.flying, gone.lane.state, gone.lane.why], [[], "failed", "no claim within 8 hours of its fire"]);
  assert.ok(gone.lines.includes("cloud lane for a failed: no claim within 8 hours of its fire"), gone.lines.join("\n"));
  assert.equal(gone.lane.beating, undefined, "a lane with no beat is never marked beating");
});

test("3.50 · a waiting lane turns live, claimed by the session that claimed it, when a live claim made after its fire appears", async () => {
  const claimed = heldBy(iso(T0 + 45 * MIN), "session_late");
  const turned = await judgeOne(waitingLane(), { now: T0 + 50 * MIN, found: claimed, beat: { session: "session_late", at: iso(T0 + 50 * MIN - 5_000) } });
  assert.deepEqual([turned.flying, turned.lane.state, turned.lane.claimed], [["a"], "live", "session_late"]);
  assert.ok(turned.lines.includes("cloud lane for a live"), turned.lines.join("\n"));
  const before = await judgeOne(waitingLane(), { now: T0 + 50 * MIN, found: heldBy(iso(T0 - MIN), "session_old") });
  assert.deepEqual([before.flying, before.lane.state], [["a"], "waiting"], "a claim made before the fire is not the lane's");
});

test("3.50 · a waiting lane fails as ended without a claim when a beat since its fire says ended, and a beat from before the fire does not end it", async () => {
  const ended = await judgeOne(waitingLane(), { now: T0 + 40 * MIN, beat: { session: "session_cloud", at: iso(T0 + 5 * MIN), ended: iso(T0 + 6 * MIN) } });
  assert.deepEqual([ended.flying, ended.lane.state, ended.lane.why], [[], "failed", "ended without a claim"]);
  assert.ok(ended.lines.includes("cloud lane for a failed: ended without a claim"), ended.lines.join("\n"));
  assert.equal(ended.lane.beating, undefined, "an ended beat is never marked beating");
  const stale = await judgeOne(waitingLane(), { now: T0 + 40 * MIN, beat: { session: "session_old", at: iso(T0 - 5 * MIN), ended: iso(T0 - 4 * MIN) } });
  assert.deepEqual([stale.flying, stale.lane.state], [["a"], "waiting"], "a beat from before the fire is no beat of this lane");
});

test("3.50 · a waiting lane whose claim reads idle, or was claimed and released, fails as a claimed lane does", async () => {
  const idle = await judgeOne(waitingLane(), { now: T0 + 40 * MIN, found: work(["a"], { claims: [{ increment: "a", session: "session_cloud", holder: "idle", since: iso(T0 + 35 * MIN) }] }) });
  assert.deepEqual([idle.flying, idle.lane.state, idle.lane.why], [[], "failed", "its holder session_cloud reads idle"]);
  const released = await judgeOne(waitingLane(), { now: T0 + 40 * MIN, history: [{ session: "session_cloud", at: iso(T0 + 35 * MIN) }], body: "Cloud lane report (2026-12-15). Built, not landed." });
  assert.deepEqual([released.flying, released.lane.state, released.lane.claimed, released.lane.why], [[], "failed", "session_cloud", "ended without a hand-over: Cloud lane report (2026-12-15). Built, not landed."]);
  const bare = await judgeOne(waitingLane(), { now: T0 + 40 * MIN, history: [{ session: "session_cloud", at: iso(T0 + 35 * MIN) }] });
  assert.deepEqual([bare.lane.state, bare.lane.why], ["failed", "its claim was released with no hand-over"]);
});

test("3.50 · a lane judged failed while its latest beat since its fire has not ended carries beating true, and one with no beat, an ended beat or a beat from before its fire does not", async () => {
  const history = [{ session: "session_cloud", at: iso(T0 + 5 * MIN) }];
  const fresh = { session: "session_cloud", at: iso(T0 + 20 * MIN) };
  const now = T0 + 20 * MIN + 30_000;
  const released = await judgeOne(liveLane(), { now, history, beat: fresh });
  assert.deepEqual([released.lane.state, released.lane.why, released.lane.beating], ["failed", "its claim was released with no hand-over", true]);
  const idle = await judgeOne(liveLane(), { now, found: work(["a"], { claims: [{ increment: "a", session: "session_cloud", holder: "idle", since: iso(T0 + 5 * MIN) }] }), beat: fresh });
  assert.deepEqual([idle.lane.state, idle.lane.beating], ["failed", true]);
  const silent = await judgeOne(liveLane(), { now: T0 + 40 * MIN, found: heldBy(iso(T0 + 5 * MIN)), beat: fresh, route: async () => "up" });
  assert.deepEqual([silent.lane.state, silent.lane.why, silent.lane.beating], ["failed", `went silent at ${fresh.at}, holding its claim`, true], "its beat has not ended");

  const ended = await judgeOne(liveLane(), { now, history, beat: { ...fresh, ended: iso(T0 + 20 * MIN) } });
  assert.deepEqual([ended.lane.state, "beating" in ended.lane], ["failed", false], "an ended beat");
  const none = await judgeOne(liveLane(), { now, history });
  assert.deepEqual([none.lane.state, "beating" in none.lane], ["failed", false], "no beat");
  const before = await judgeOne(liveLane(), { now, history, beat: { session: "session_old", at: iso(T0 - MIN) } });
  assert.deepEqual([before.lane.state, "beating" in before.lane], ["failed", false], "a beat from before the fire");
});

test("3.50 · a failed lane marked beating has its beat read at each look, and the mark goes once the beat says ended or 8 hours pass since its latest beat", async () => {
  const lastBeat = T0 + 20 * MIN;
  const marked = () => liveLane({ state: "failed", why: "its claim was released with no hand-over", claimed: "session_cloud", beating: true });
  const look = async (now, beat) => {
    const asked = [];
    const one = overflowOf({ ledger: { text: beatLedger([marked()], iso(T0 - MIN)) }, clock: () => now, history: async () => [], beats: async (lane) => { asked.push(lane.increment); return beat; } });
    const flying = await one.cloud.live(work(["a"]));
    return { flying, asked, lane: JSON.parse(one.ledger.text).lanes[0] };
  };
  const beat = { session: "session_cloud", at: iso(lastBeat) };

  const still = await look(lastBeat + 8 * HOUR - 1, beat);
  assert.deepEqual([still.asked, still.flying, still.lane.state, still.lane.beating], [["a"], [], "failed", true], "its beat is read again, and it still beats");
  const over = await look(lastBeat + 8 * HOUR + 1, beat);
  assert.deepEqual([over.asked, over.lane.state, "beating" in over.lane], [["a"], "failed", false], "8 hours with no newer beat");
  const ended = await look(lastBeat + 5 * MIN, { ...beat, ended: iso(lastBeat + MIN) });
  assert.deepEqual([ended.lane.state, ended.lane.why, "beating" in ended.lane], ["failed", "its claim was released with no hand-over", false], "its beat says ended");
});

test("3.44 · the counts read waiting lanes apart from live ones, and failed lanes still beating apart from the failed", async () => {
  const lane = (increment, state, extra = {}) => ({ increment, session: `session_${increment}`, at: iso(T0), state, ...extra });
  const lanes = [lane("a", "landed"), lane("b", "failed"), lane("c", "failed", { beating: true }), lane("d", "live"), lane("e", "waiting")];
  assert.equal(cloudCounts({ lanes, fireErrors: 0 }), "cloud lanes: 5 fired, 1 landed, 2 failed, 1 live, 1 waiting, 0 with the watcher, 1 finished but still beating; 0 fire errors");
  assert.equal(cloudCounts({ lanes: [lane("a", "handed"), lane("b", "waiting"), lane("c", "waiting")], fireErrors: 1 }), "cloud lanes: 3 fired, 0 landed, 0 failed, 0 live, 2 waiting, 1 with the watcher, 0 finished but still beating; 1 fire error");
  const finished = [lane("a", "landed", { beating: true }), lane("b", "landed"), lane("c", "handed", { beating: true }), lane("d", "handed"), lane("e", "failed", { beating: true }), lane("f", "failed"), lane("g", "live")];
  assert.equal(cloudCounts({ lanes: finished, fireErrors: 0 }), "cloud lanes: 7 fired, 2 landed, 2 failed, 1 live, 0 waiting, 2 with the watcher, 3 finished but still beating; 0 fire errors");
});

test("3.50 · a failed lane marked beating whose beat reader returns nothing keeps the mark within 8 hours of its fire and loses it after", async () => {
  const marked = () => liveLane({ state: "failed", why: "its claim was released with no hand-over", claimed: "session_cloud", beating: true });
  const look = async (now) => {
    const one = overflowOf({ ledger: { text: beatLedger([marked()], iso(T0 - MIN)) }, clock: () => now, history: async () => [], beats: async () => undefined });
    await one.cloud.live(work(["a"]));
    return JSON.parse(one.ledger.text).lanes[0];
  };
  const within = await look(T0 + 8 * HOUR - 1);
  assert.deepEqual([within.state, within.beating], ["failed", true], "within 8 hours of its fire");
  const past = await look(T0 + 8 * HOUR + 1);
  assert.deepEqual([past.state, past.why, "beating" in past], ["failed", "its claim was released with no hand-over", false], "8 hours from its fire with no beat read");
});

test("3.44 · a lane with the watcher turns landed when its increment closes landed, and failed by its disposition when it closes otherwise", async () => {
  const found = (disposition) => ({ ...work(["a"]), increments: [{ ...work(["a"]).increments[0], status: "closed", disposition }] });
  const handed = [liveLane({ state: "handed" })];
  const [landed] = judgeLanes(handed, found("landed"), T0 + HOUR);
  assert.equal(landed.state, "landed");
  const [withdrawn] = judgeLanes(handed, found("withdrawn"), T0 + HOUR);
  assert.deepEqual([withdrawn.state, withdrawn.why], ["failed", "its increment closed withdrawn"]);
  const [open] = judgeLanes(handed, work(["a"]), T0 + HOUR);
  assert.equal(open.state, "handed", "while its increment is open it stays with the watcher");
});

const closedWork = (disposition) => ({ ...work(["a"]), increments: [{ ...work(["a"]).increments[0], status: "closed", disposition }] });
const handedWork = () => ({ ...work(["a"]), holds: { waits: {}, heldOn: {}, waitsFor: { a: [{ releaser: "event", holds: true, note: "PR #9 is open and green and handed to the pool's watcher through the library by session session_cloud, and closes this on its merge" }] } } });
const looked = async (lane, { now, found, beat }) => {
  const asked = [];
  const one = overflowOf({ ledger: { text: beatLedger([lane], iso(T0 - MIN)) }, clock: () => now, history: async () => [], body: async () => "", beats: async (asking) => { asked.push(asking.increment); return beat; } });
  const flying = await one.cloud.live(found);
  return { flying, asked, lane: JSON.parse(one.ledger.text).lanes[0] };
};

test("3.50 · a lane leaving live as landed or with the watcher while its latest beat since its fire has not ended carries beating true, and one with an ended beat, no beat or a beat from before its fire does not", async () => {
  const fresh = { session: "session_cloud", at: iso(T0 + 20 * MIN) };
  const now = T0 + 20 * MIN + 30_000;
  for (const [state, found] of [["landed", closedWork("landed")], ["handed", handedWork()]]) {
    const beating = await judgeOne(liveLane(), { now, found, beat: fresh });
    assert.deepEqual([beating.lane.state, beating.lane.beating, beating.flying], [state, true, []], `${state} and its beat has not ended`);
    const ended = await judgeOne(liveLane(), { now, found, beat: { ...fresh, ended: iso(T0 + 20 * MIN) } });
    assert.deepEqual([ended.lane.state, "beating" in ended.lane], [state, false], `${state}, an ended beat`);
    const none = await judgeOne(liveLane(), { now, found });
    assert.deepEqual([none.lane.state, "beating" in none.lane], [state, false], `${state}, no beat`);
    const before = await judgeOne(liveLane(), { now, found, beat: { session: "session_old", at: iso(T0 - MIN) } });
    assert.deepEqual([before.lane.state, "beating" in before.lane], [state, false], `${state}, a beat from before the fire`);
  }
});

test("3.50 · a waiting lane that lands or is handed over while its beat has not ended is marked beating", async () => {
  const fresh = { session: "session_cloud", at: iso(T0 + 50 * MIN) };
  for (const [state, found] of [["landed", closedWork("landed")], ["handed", handedWork()]]) {
    const turned = await judgeOne(waitingLane(), { now: T0 + 50 * MIN + 30_000, found, beat: fresh });
    assert.deepEqual([turned.lane.state, turned.lane.beating], [state, true], state);
  }
});

test("3.50 · a lane with the watcher is read at each look and marked as soon as it beats, and not marked when its beat has ended or it has none", async () => {
  const beat = { session: "session_cloud", at: iso(T0 + 20 * MIN) };
  const now = T0 + 20 * MIN + 30_000;
  const marked = await looked(liveLane({ state: "handed" }), { now, found: handedWork(), beat });
  assert.deepEqual([marked.asked, marked.lane.state, marked.lane.beating], [["a"], "handed", true], "its beat is read, and it beats");
  const ended = await looked(liveLane({ state: "handed" }), { now, found: handedWork(), beat: { ...beat, ended: iso(T0 + 20 * MIN) } });
  assert.deepEqual([ended.lane.state, "beating" in ended.lane], ["handed", false], "an ended beat");
  const none = await looked(liveLane({ state: "handed" }), { now, found: handedWork() });
  assert.deepEqual([none.asked, none.lane.state, "beating" in none.lane], [["a"], "handed", false], "no beat");
});

test("3.50 · a landed or handed lane marked beating has its beat read at each look, and the mark goes once the beat says ended or 8 hours pass since its latest beat", async () => {
  const lastBeat = T0 + 20 * MIN;
  const beat = { session: "session_cloud", at: iso(lastBeat) };
  for (const [state, found] of [["landed", closedWork("landed")], ["handed", handedWork()]]) {
    const marked = () => liveLane({ state, beating: true });
    const still = await looked(marked(), { now: lastBeat + 8 * HOUR - 1, found, beat });
    assert.deepEqual([still.asked, still.lane.state, still.lane.beating], [["a"], state, true], `${state}: its beat is read again, and it still beats`);
    const over = await looked(marked(), { now: lastBeat + 8 * HOUR + 1, found, beat });
    assert.deepEqual([over.asked, over.lane.state, "beating" in over.lane], [["a"], state, false], `${state}: 8 hours with no newer beat`);
    const ended = await looked(marked(), { now: lastBeat + 5 * MIN, found, beat: { ...beat, ended: iso(lastBeat + MIN) } });
    assert.deepEqual([ended.lane.state, "beating" in ended.lane], [state, false], `${state}: its beat says ended`);
    const unread = await looked(marked(), { now: T0 + 8 * HOUR - 1, found });
    assert.deepEqual([unread.lane.state, unread.lane.beating], [state, true], `${state}: no beat read, within 8 hours of its fire`);
    const unreadPast = await looked(marked(), { now: T0 + 8 * HOUR + 1, found });
    assert.deepEqual([unreadPast.lane.state, "beating" in unreadPast.lane], [state, false], `${state}: no beat read, 8 hours from its fire`);
  }
});

test("3.50 · a lane with the watcher marked beating whose increment then closes landed turns landed and keeps the mark while its beat has not ended", async () => {
  const beat = { session: "session_cloud", at: iso(T0 + 20 * MIN) };
  const landed = await looked(liveLane({ state: "handed", beating: true }), { now: T0 + 20 * MIN + 30_000, found: closedWork("landed"), beat });
  assert.deepEqual([landed.lane.state, landed.lane.beating], ["landed", true]);
  const ended = await looked(liveLane({ state: "handed", beating: true }), { now: T0 + 20 * MIN + 30_000, found: closedWork("landed"), beat: { ...beat, ended: iso(T0 + 20 * MIN) } });
  assert.deepEqual([ended.lane.state, "beating" in ended.lane], ["landed", false]);
});

const LAST_BEAT = T0 + 10 * MIN;
const beatAt = (ms) => ({ session: "session_cloud", at: iso(ms) });
const idleBy = (since) => work(["a"], { claims: [{ increment: "a", session: "session_cloud", holder: "idle", since }] });
const HOLDERS = [
  ["live", heldBy(iso(T0 + 2 * MIN)), `went silent at ${iso(LAST_BEAT)}, holding its claim`],
  ["idle", idleBy(iso(T0 + 2 * MIN)), "its holder session_cloud reads idle"],
];

test("3.50 · a lane holding a claim, live or idle, whose beats stopped is kept live while the route to the library since its last beat reads dropped or unknown, cannot be read or has no reader", async () => {
  const routes = [["dropped", async () => "dropped"], ["unknown", async () => "unknown"], ["unreadable", async () => { throw new Error("journalctl: not found"); }], ["no reader", undefined]];
  for (const [holder, found] of HOLDERS) {
    for (const [how, route] of routes) {
      const { flying, lane } = await judgeOne(liveLane(), { now: LAST_BEAT + 5 * MIN, found, beat: beatAt(LAST_BEAT), route });
      assert.deepEqual([flying, lane.state, lane.why], [["a"], "live", undefined], `${holder} claim, route ${how}`);
    }
  }
});

test("3.50 · a lane cut off from the library is kept until an hour and a minute after its last beat, then fails as went silent or as its holder reading idle, and fails so at once when that beat says ended or the route reads up", async () => {
  assert.equal(cloudModule.LIBRARY_RETRY_MS, HOUR, "the retry hour");
  const beat = beatAt(LAST_BEAT);
  for (const [holder, found, why] of HOLDERS) {
    const judge = async (now, seen, word) => {
      const { flying, lane } = await judgeOne(liveLane(), { now, found, beat: seen, route: async () => word });
      return [flying, lane.state, lane.why];
    };
    assert.deepEqual(await judge(LAST_BEAT + HOUR + MIN - 1, beat, "dropped"), [["a"], "live", undefined], `${holder}: just within`);
    assert.deepEqual(await judge(LAST_BEAT + HOUR + MIN + 1, beat, "dropped"), [[], "failed", why], `${holder}: just past`);
    assert.deepEqual(await judge(LAST_BEAT + 2 * MIN, { ...beat, ended: iso(LAST_BEAT + 1000) }, "dropped"), [[], "failed", why], `${holder}: an ended beat`);
    assert.deepEqual(await judge(LAST_BEAT + 2 * MIN, beat, "up"), [[], "failed", why], `${holder}: the route up`);
  }
});

test("3.50 · a lane cut off from the library that beats again stays live on its claim, and its hour runs from the new beat", async () => {
  const ledger = { text: beatLedger([liveLane()], iso(T0 - MIN)) };
  const look = async (now, beat) => {
    const one = overflowOf({ ledger, clock: () => now, history: async () => [], beats: async () => beat, route: async () => "dropped" });
    const flying = await one.cloud.live(heldBy(iso(T0 + 2 * MIN)));
    const [lane] = JSON.parse(ledger.text).lanes;
    return [flying, lane.state, lane.why, lane.claimed];
  };
  const kept = [["a"], "live", undefined, "session_cloud"];
  const back = LAST_BEAT + 45 * MIN;
  assert.deepEqual(await look(LAST_BEAT + 40 * MIN, beatAt(LAST_BEAT)), kept, "cut off for 40 minutes");
  assert.deepEqual(await look(back + 5000, beatAt(back)), kept, "back");
  assert.deepEqual(await look(back + 50 * MIN, beatAt(back)), kept, "cut off again, over an hour after the first beat it missed");
});

test("3.50 · the route is asked only for a lane that holds a claim and whose beat has gone silent, since that lane's own last beat, and each such lane is judged by its own answer", async () => {
  const ids = ["a", "b", "c", "d", "e"];
  const now = T0 + 20 * MIN;
  const found = work(ids, { claims: ["a", "b", "c", "e"].map((increment) => ({ increment, session: "session_cloud", holder: "live", since: iso(T0 + 2 * MIN) })) });
  const beats = { a: beatAt(T0 + 10 * MIN), b: beatAt(T0 + 12 * MIN), c: beatAt(now - 30_000), d: beatAt(T0 + 11 * MIN) };
  const asked = [];
  const one = overflowOf({ ledger: { text: beatLedger(ids.map((increment) => liveLane({ increment })), iso(T0 - MIN)) }, clock: () => now, history: async () => [], body: async () => "",
    beats: async (lane) => beats[lane.increment], route: async (since) => { asked.push(since); return since === iso(T0 + 10 * MIN) ? "up" : "dropped"; } });
  await one.cloud.live(found);
  assert.deepEqual([...new Set(asked)].sort(), [iso(T0 + 10 * MIN), iso(T0 + 12 * MIN)], "a and b alone are silent and hold a claim");
  assert.deepEqual(JSON.parse(one.ledger.text).lanes.map((lane) => [lane.increment, lane.state]), [["a", "failed"], ["b", "live"], ["c", "live"], ["d", "live"], ["e", "live"]]);
});

test("3.42 · while a lane is held as cut off from the library, its claim reading idle, the box is offered neither its increment nor one sharing its listed capabilities", async () => {
  const base = { ...idleBy(iso(T0 + 2 * MIN)), increments: work(["a", "b", "c"]).increments };
  const found = { ...base, increments: base.increments.map((one) => (one.id === "b" ? { ...one, capabilities: ["capability_a"] } : one)) };
  const now = LAST_BEAT + 10 * MIN;
  const one = overflowOf({ ledger: { text: beatLedger([liveLane()], iso(T0 - MIN)) }, clock: () => now, history: async () => [], beats: async () => beatAt(LAST_BEAT), route: async () => "dropped" });
  const running = await one.cloud.live(found);
  assert.deepEqual(pickPool(found, { running, max: Infinity, now }).picks.map((pick) => pick.id), ["c"]);
});

const LOST = [
  `2026-12-23T15:31:41.818131+11:00 box cloudflared[2642]: 2026-12-23T04:31:41Z WRN Serve tunnel error error="accept stream listener error: failed to accept QUIC stream: timeout: no recent network activity" connIndex=3 event=0`,
  `2026-12-23T15:31:41.819311+11:00 box cloudflared[2642]: 2026-12-23T04:31:41Z WRN Serve tunnel error error="datagram manager error: timeout: no recent network activity" connIndex=1 event=0`,
  `2026-12-23T15:31:41.826477+11:00 box cloudflared[2642]: 2026-12-23T04:31:41Z WRN Serve tunnel error error="accept stream listener error: failed to accept QUIC stream: timeout: no recent network activity" connIndex=2 event=0`,
  `2026-12-23T15:31:42.082046+11:00 box cloudflared[2642]: 2026-12-23T04:31:42Z ERR Serve tunnel error error="accept stream listener error: failed to accept QUIC stream: timeout: no recent network activity" connIndex=0 event=0`,
];
const REDIALLING = [
  `2026-12-23T15:31:43.305288+11:00 box cloudflared[2642]: 2026-12-23T04:31:43Z INF Tunnel connection curve preferences: [X25519MLKEM768 CurveID(65074) CurveP256] connIndex=0 event=0`,
  `2026-12-23T15:31:56.262776+11:00 box cloudflared[2642]: 2026-12-23T04:31:56Z INF Tunnel connection curve preferences: [X25519MLKEM768 CurveID(65074) CurveP256] connIndex=2 event=0`,
  `2026-12-23T15:31:56.263475+11:00 box cloudflared[2642]: 2026-12-23T04:31:56Z INF Tunnel connection curve preferences: [X25519MLKEM768 CurveID(65074) CurveP256] connIndex=1 event=0`,
  `2026-12-23T15:31:56.263475+11:00 box cloudflared[2642]: 2026-12-23T04:31:56Z INF Tunnel connection curve preferences: [X25519MLKEM768 CurveID(65074) CurveP256] connIndex=3 event=0`,
];
const BACK = [
  `2026-12-23T15:32:58.342239+11:00 box cloudflared[2642]: 2026-12-23T04:32:58Z INF Registered tunnel connection connIndex=0 event=0 location=syd08 protocol=quic`,
  `2026-12-23T15:33:55.853720+11:00 box cloudflared[2642]: 2026-12-23T04:33:55Z INF Registered tunnel connection connIndex=3 event=0 location=syd08 protocol=quic`,
  `2026-12-23T15:33:55.869320+11:00 box cloudflared[2642]: 2026-12-23T04:33:55Z INF Registered tunnel connection connIndex=2 event=0 location=syd07 protocol=quic`,
  `2026-12-23T15:33:55.871956+11:00 box cloudflared[2642]: 2026-12-23T04:33:55Z INF Registered tunnel connection connIndex=1 event=0 location=syd06 protocol=quic`,
];
const DROP = [...LOST, ...REDIALLING, ...BACK];
const RESTARTED = [
  "2026-12-20T06:40:07.665544+11:00 box systemd[1]: Stopping storytree-cloudflared.service - storytree: cloudflared...",
  "2026-12-20T06:40:07.861373+11:00 box cloudflared[2205]: 2026-12-19T19:40:07Z INF Unregistered tunnel connection connIndex=3 event=0",
  "2026-12-20T06:40:07.889189+11:00 box cloudflared[2205]: 2026-12-19T19:40:07Z INF Unregistered tunnel connection connIndex=0 event=0",
  "2026-12-20T06:40:17.722906+11:00 box systemd[1]: Stopped storytree-cloudflared.service - storytree: cloudflared...",
  "-- Boot 00000000000000000000000000000000 --",
  "2026-12-20T06:41:19.870220+11:00 box systemd[1]: Started storytree-cloudflared.service - storytree: cloudflared...",
  "2026-12-20T06:41:20.336052+11:00 box cloudflared[2642]: 2026-12-19T19:41:20Z INF Registered tunnel connection connIndex=0 event=0 location=syd08 protocol=quic",
  "2026-12-20T06:41:21.125818+11:00 box cloudflared[2642]: 2026-12-19T19:41:21Z INF Registered tunnel connection connIndex=1 event=0 location=syd06 protocol=quic",
  "2026-12-20T06:41:21.896800+11:00 box cloudflared[2642]: 2026-12-19T19:41:21Z INF Registered tunnel connection connIndex=2 event=0 location=syd06 protocol=quic",
  "2026-12-20T06:41:22.586827+11:00 box cloudflared[2642]: 2026-12-19T19:41:22Z INF Registered tunnel connection connIndex=3 event=0 location=syd08 protocol=quic",
];
const onThe23rd = (time) => `2026-12-23T${time}.000Z`;
const stamped = (line, local) => line.replace(/^\S+/, `2026-12-23T${local}+11:00`);

test("3.50 · tunnelDropped reads the real drop of 2026-12-23 as a drop when all four connections are lost after the time asked, are still down at it or lose the last of them after it, and not when all were back before it", () => {
  const dropped = (since) => cloudModule.tunnelDropped(DROP, onThe23rd(since));
  assert.equal(dropped("04:31:00"), true, "all four lost after");
  assert.equal(dropped("04:32:00"), true, "all four down at the time asked, dialling again and not yet registered");
  assert.equal(dropped("04:31:42"), true, "three lost before, the fourth after");
  assert.equal(dropped("04:34:00"), false, "all registered again before");
});

test("3.50 · tunnelDropped reads one or three connections lost, or all four lost one at a time, as no drop", () => {
  const since = onThe23rd("04:30:00");
  assert.equal(cloudModule.tunnelDropped([LOST[3]], since), false, "one lost");
  assert.equal(cloudModule.tunnelDropped(LOST.slice(0, 3), since), false, "three lost");
  const inTurn = [3, 1, 2, 0].flatMap((index, turn) => [
    stamped(LOST[turn], `15:31:4${turn * 2}.000000`),
    stamped(BACK.find((line) => line.includes(`connIndex=${index} `)), `15:31:4${turn * 2 + 1}.000000`),
  ]);
  assert.equal(cloudModule.tunnelDropped(inTurn, since), false, "each was back before the next was lost");
  assert.equal(cloudModule.tunnelDropped(inTurn.filter((line) => !line.includes("Registered")), since), true, "the same losses with none back");
});

test("3.50 · tunnelDropped reads the tunnel's service stopping or starting since the time asked as a drop, and a restart finished before it, all four registered again, as none", () => {
  const before = "2026-12-19T19:39:00.000Z";
  assert.equal(cloudModule.tunnelDropped([RESTARTED[0]], before), true, "stopping");
  assert.equal(cloudModule.tunnelDropped([RESTARTED[5]], before), true, "starting");
  assert.equal(cloudModule.tunnelDropped(RESTARTED, before), true, "the whole restart");
  assert.equal(cloudModule.tunnelDropped(RESTARTED, "2026-12-19T19:42:00.000Z"), false, "over before the time asked");
});

const onEachConnection = (line) => [0, 1, 2, 3].map((index) => line.replace(/connIndex=\d/, `connIndex=${index}`));
const EACH_SIGN_ALONE = {
  "service stopping": [RESTARTED[0]],
  "service stopped": [RESTARTED[3]],
  "service started": [RESTARTED[5]],
  "service's process exited": ["2026-12-20T06:40:17.722560+11:00 box systemd[1]: storytree-cloudflared.service: Main process exited, code=killed, status=9/KILL"],
  "serve tunnel error": onEachConnection(LOST[1]),
  "connection terminated": onEachConnection(`2026-12-23T15:31:41.858006+11:00 box cloudflared[2642]: 2026-12-23T04:31:41Z WRN Connection terminated error="datagram manager error: timeout: no recent network activity" connIndex=1`),
  "retrying connection": onEachConnection("2026-12-23T15:31:41.818641+11:00 box cloudflared[2642]: 2026-12-23T04:31:41Z INF Retrying connection in up to 2s connIndex=3 event=0"),
  "failed to dial": onEachConnection(`2026-12-23T15:31:48.312184+11:00 box cloudflared[2642]: 2026-12-23T04:31:48Z ERR Failed to dial a quic connection error="failed to dial to edge with quic: timeout: no recent network activity" connIndex=0 event=0`),
  "unregistered connection": onEachConnection(RESTARTED[1]),
};

test("3.50 · tunnelDropped reads each sign alone as a drop: the service stopping, stopped, started or its process exiting, and all four connections lost by serve tunnel errors, terminations, retries, failed dials or unregistrations", () => {
  const read = Object.entries(EACH_SIGN_ALONE).map(([sign, lines]) => [sign, cloudModule.tunnelDropped(lines, "2026-12-19T19:39:00.000Z")]);
  assert.deepEqual(read, Object.keys(EACH_SIGN_ALONE).map((sign) => [sign, true]));
});

const sinceArgument = (args) => {
  const at = args.findIndex((arg) => arg === "--since" || arg.startsWith("--since="));
  if (at < 0) return undefined;
  const value = args[at] === "--since" ? args[at + 1] : args[at].slice("--since=".length);
  return value.startsWith("@") ? Number(value.slice(1)) * 1000 : Date.parse(value);
};
const journalOf = (lines) => async (args) => {
  assert.match(args.join(" "), /storytree-cloudflared/, "the tunnel's own unit");
  const since = sinceArgument(args);
  if (since !== undefined) assert.match(args.join(" "), /short-iso-precise/, "stamped as tunnelDropped reads it");
  const kept = since === undefined ? lines : lines.filter((line) => Date.parse(line.split(" ")[0]) >= since);
  if (kept.length) return `${kept.join("\n")}\n`;
  return args.includes("-q") || args.includes("--quiet") ? "" : "-- No entries --\n";
};

test("3.50 · routeSince answers dropped when the journal shows all four connections down since the time asked, and up when it shows less than that, nothing since, or a drop over before it", async () => {
  const route = (since, lines) => cloudModule.routeSince(onThe23rd(since), journalOf(lines));
  assert.equal(await route("04:31:00", DROP), "dropped");
  assert.equal(await route("04:31:00", [LOST[3]]), "up", "one connection lost");
  assert.equal(await route("04:36:00", DROP), "up", "over two minutes before");
  assert.equal(await route("05:00:00", DROP), "up", "a journal with older lines and none near");
});

test("3.50 · routeSince reads from ten minutes before the time asked, so connections already down then count toward a drop completed after it", async () => {
  const last = stamped(LOST[3], "15:41:40.000000");
  assert.equal(await cloudModule.routeSince(onThe23rd("04:41:30"), journalOf([...LOST.slice(0, 3), last])), "dropped");
});

test("3.50 · routeSince answers unknown when the journal cannot be run or holds nothing at all for the tunnel's service", async () => {
  const since = onThe23rd("04:31:00");
  assert.equal(await cloudModule.routeSince(since, async () => { throw new Error("spawn journalctl ENOENT"); }), "unknown", "it cannot be run");
  assert.equal(await cloudModule.routeSince(since, journalOf([])), "unknown", "no entries at all");
  assert.equal(await cloudModule.routeSince(since, async () => ""), "unknown", "quietly none");
});
