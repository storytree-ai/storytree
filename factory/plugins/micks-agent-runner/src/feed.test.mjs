import assert from "node:assert/strict";
import { test } from "node:test";

import { cloudOverflow } from "./cloud.mjs";
import * as feed from "./feed.mjs";
import { blind, LANE_FAILURES, laneFailures, main, noteLaneFailure, pickPlan, pickPool, planState, readBody, readOnly, readSurvey, reoffer, surveyProjects } from "./feed.mjs";
import { workRecords } from "@storytree/work-records";

const now = Date.parse("2026-10-07T03:00:00Z");

function increment(id, body, extra = {}) {
  return { id, arc: "arc_a", arcState: "active", title: id, body, status: "proposal", parked: "2026-10-06T00:00:00Z", ...extra };
}
function survey(increments, extra = {}) {
  return { increments, holds: { waits: {}, heldOn: {} }, claims: [], ...extra };
}

test("2.2 · the survey reads arcs and holds once, with every increment's arc, capabilities list, machine field, how a closed one closed, the arc's state, this machine's name, the standing claims and the refusals under every open increment on an active arc, whoever holds the capability now", async () => {
  let reads = 0;
  const asks = [];
  const record = (id, arc, extra = {}) => ({ id, createdAt: new Date(now), fields: { arc, title: id, status: "proposal", parked: "2026-10-06T00:00:00Z", waits: [], ...extra } });
  const library = {
    workSurvey: async (_at, options) => {
      reads++;
      asks.push(options);
      return {
        arcs: [
          { id: "arc_laptop", createdAt: new Date(now), state: "active", openQuestions: 1 }, { id: "arc_cap", state: "active", openQuestions: 0 },
          { id: "arc_box", state: "parked", openQuestions: 0 }, { id: "arc_stale", state: "active", openQuestions: 0 },
        ],
        increments: [record("i3", "arc_cap", { capabilities: ["capability_x"] }), record("i1", "arc_laptop"), record("i2", "arc_laptop", { capabilities: ["capability_x"] }),
          record("i4", "arc_box", { status: "closed", outcome: { date: "2026-10-07", disposition: "landed" } }), record("i5", "arc_stale", { machine: "laptop" })],
        holds: () => ({ waits: { i1: [{ on: "z", reason: "r" }] }, heldOn: {} }),
      };
    },
  };
  const claims = [{ increment: "i1", session: "laptop", holder: "live", since: "2026-10-07T02:30:00Z" }, { capability: "capability_y", session: "quiet", holder: "gone", since: "2026-10-07T02:30:00Z" },
    { increment: "i3", session: "desk", holder: "live", since: "2026-10-07T02:30:00Z" }, { capability: "capability_z", session: "laptop", holder: "live", since: "2026-10-07T02:30:00Z" }];
  const asked = [];
  const refused = [{ capability: "capability_x", under: "i2", holder: "laptop" }, { capability: "capability_y", under: "i5", holder: "quiet" }];
  const read = await readSurvey({ library, claims: async () => claims, refusals: async (under) => (asked.push(under), refused), here: async () => "box" });
  assert.deepEqual(asked, [["i1", "i2", "i3", "i5"]], "refusals are read once, under every open increment on an active arc, a capability nobody holds included (ADR-1079 D1)");
  assert.equal(read.refusals, refused);
  assert.equal(reads, 1);
  assert.deepEqual(asks, [{ also: [], closedTitles: false }], "by default no closed increment is followed and no closed arc's title read");
  await readSurvey({ library, claims: async () => claims, also: ["i4"], closedTitles: true });
  assert.deepEqual(asks[1], { also: ["i4"], closedTitles: true }, "both asked for are passed on");
  assert.deepEqual(read.increments.map((one) => [one.id, one.arc, one.arcState]), [
    ["i1", "arc_laptop", "active"], ["i2", "arc_laptop", "active"], ["i3", "arc_cap", "active"], ["i4", "arc_box", "parked"], ["i5", "arc_stale", "active"]], "by arc, oldest arc first");
  assert.deepEqual(read.increments.map((one) => one.capabilities), [[], ["capability_x"], ["capability_x"], [], []], "with each one's capabilities list");
  assert.deepEqual(read.increments.map((one) => one.machine), [undefined, undefined, undefined, undefined, "laptop"], "with each one's machine field");
  assert.deepEqual(read.increments.map((one) => one.disposition), [undefined, undefined, undefined, "landed", undefined], "with how a closed one closed");
  assert.equal(read.here, "box", "and this machine's name");
  assert.deepEqual(read.holds.waits.i1, [{ on: "z", reason: "r" }]);
  assert.deepEqual(read.arcs.map((arc) => [arc.id, arc.state, arc.openQuestions]), [["arc_laptop", "active", 1], ["arc_cap", "active", 0], ["arc_box", "parked", 0], ["arc_stale", "active", 0]]);
  assert.deepEqual(read.arcs.map((arc) => arc.title), ["arc_laptop", "arc_cap", "arc_box", "arc_stale"], "an arc whose title was not read is named by its id");
  assert.equal(read.claims, claims);
  const parked = { workSurvey: async () => ({ arcs: [{ id: "arc_box", state: "parked", openQuestions: 0 }], increments: [record("i4", "arc_box")], holds: () => ({ waits: {}, heldOn: {} }) }) };
  assert.deepEqual((await readSurvey({ library: parked, claims: async () => claims, refusals: async () => assert.fail("no open increment on an active arc, no read") })).refusals, []);
});

test("2.8 · the pool picks ready work from every package by claims alone, oldest first, an arc nobody is on before a busy one", () => {
  const work = survey([
    increment("library-work", "Build it in packages/library.", { arc: "arc_busy", parked: "2026-10-01T00:00:00Z" }),
    increment("app-work", "Build it in packages/app.", { arc: "arc_idle", parked: "2026-10-02T00:00:00Z" }),
    increment("dev-loop-work", "Build it in packages/dev-loop and packages/cli.", { arc: "arc_idle", parked: "2026-10-03T00:00:00Z" }),
    increment("unplaced", "No package named.", { arc: "arc_other", parked: "2026-10-04T00:00:00Z" }),
    increment("claimed", "packages/app", { arc: "arc_busy", parked: "2026-09-01T00:00:00Z" }),
    increment("waits", "packages/app", { parked: "2026-09-02T00:00:00Z" }),
    increment("owner-wait", "packages/app", { parked: "2026-09-02T00:00:00Z" }),
    increment("question", "packages/app", { parked: "2026-09-03T00:00:00Z" }),
    increment("laptop", "packages/app", { parked: "2026-09-04T00:00:00Z", machine: "laptop" }),
    increment("closed", "packages/app", { parked: "2026-09-04T00:00:00Z", status: "closed" }),
    increment("parked-arc", "packages/app", { parked: "2026-09-04T00:00:00Z", arcState: "parked" }),
  ], {
    holds: { waits: { waits: [{ on: "x" }] }, waitsFor: { "owner-wait": [{ releaser: "owner", note: "his call", holds: true }] }, heldOn: { question: ["question_1"] } },
    claims: [{ increment: "claimed", session: "s1", holder: "live", since: "2026-10-07T00:00:00Z" }],
    here: "box",
  });
  const { picks, skipped } = pickPool(work, { max: 3 });
  assert.deepEqual(picks.map((one) => one.id), ["app-work", "unplaced", "library-work"], "arc_busy has a live session, so its older work comes after the idle arcs'; one pick per idle arc first");
  assert.equal(pickPool(work, { max: 4 }).picks.at(-1).id, "dev-loop-work", "two sessions may share an arc");
  const why = Object.fromEntries(skipped.map((skip) => [skip.id, skip.why]));
  assert.match(why.claimed, /held by live session s1/);
  assert.match(why.waits, /waits on x/);
  assert.match(why["owner-wait"], /waits for the owner/);
  assert.match(why.question, /held on question_1/);
  assert.equal(why.laptop, "needs laptop");
  assert.equal(why.closed, undefined);
  assert.equal(why["parked-arc"], undefined);
  assert.deepEqual(pickPool(work, { max: 9, running: ["app-work"] }).picks.map((one) => one.id).includes("app-work"), false, "never started twice");

  const attempts = new Map([["refused", { at: Date.parse("2026-10-07T01:00:00Z") }], ["ran", { at: Date.parse("2026-10-07T01:00:00Z") }]]);
  const later = survey([increment("refused", "x"), increment("ran", "x")],
    { claims: [{ increment: "refused", session: "s9", holder: "live", since: "2026-10-07T00:30:00Z" }] });
  assert.deepEqual(pickPool(later, { attempts, max: 2 }).picks, []);
  assert.equal(attempts.get("refused").refusedBy, "s9", "a claim older than the start refused it");
  assert.deepEqual(pickPool(survey([increment("refused", "x"), increment("ran", "x")]), { attempts, max: 2 }).picks.map((one) => one.id), ["refused"],
    "retried once its claim clears; work it ran is not");
  assert.deepEqual(pickPool(survey([increment("website", "packages/app", { arc: "arc_e42da2528db8" })]), {}).picks.map((one) => one.id), ["website"],
    "the website arc's ready work is picked like any other arc's");
});

test("2.15 · only a wait for the owner or a held-on question keeps work from the pool as his; no wording in its body does", () => {
  const work = survey([
    increment("worded", "needs: the owner's sign-in. An owner action names the build.", { parked: "2026-09-01T00:00:00Z" }),
    increment("waited", "Build it in packages/app.", { parked: "2026-09-02T00:00:00Z" }),
  ], { holds: { waits: {}, waitsFor: { waited: [{ releaser: "owner", note: "sign in to the store", holds: true }] }, heldOn: {} } });
  const { picks, skipped } = pickPool(work, { max: 2 });
  assert.deepEqual(picks.map((one) => one.id), ["worded"]);
  assert.deepEqual(skipped, [{ id: "waited", why: "waits for the owner: sign in to the store" }]);
});

test("2.10 · the pool takes ready work by its arc's priority, then by when it was parked", async () => {
  const work = survey([
    increment("old-unranked", "x", { arc: "arc_none", parked: "2026-09-01T00:00:00Z" }),
    increment("old-second", "x", { arc: "arc_two", parked: "2026-09-02T00:00:00Z", priority: 2 }),
    increment("young-first", "x", { arc: "arc_one", parked: "2026-10-05T00:00:00Z", priority: 1 }),
    increment("older-first", "x", { arc: "arc_one", parked: "2026-10-01T00:00:00Z", priority: 1 }),
    increment("busy-first", "x", { arc: "arc_busy", parked: "2026-10-04T00:00:00Z", priority: 1 }),
    increment("held", "x", { arc: "arc_busy", parked: "2026-08-01T00:00:00Z", priority: 1 }),
  ], { claims: [{ increment: "held", session: "s1", holder: "live", since: "2026-10-07T00:00:00Z" }] });
  assert.deepEqual(pickPool(work, { max: 5 }).picks.map((one) => one.id), ["older-first", "busy-first", "young-first", "old-second", "old-unranked"],
    "priority 1 before 2 before none; an idle arc goes before a busy one only within one priority");

  const record = (id, arc) => ({ id, createdAt: new Date(now), fields: { arc, title: id, status: "proposal", waits: [] } });
  const library = {
    workSurvey: async () => ({
      arcs: [{ id: "arc_r", state: "active", priority: 3, openQuestions: 0 }, { id: "arc_u", state: "active", openQuestions: 0 }],
      increments: [record("r1", "arc_r"), record("u1", "arc_u")],
      holds: () => ({ waits: {}, heldOn: {} }),
    }),
  };
  const read = await readSurvey({ library, claims: async () => [] });
  assert.deepEqual(read.increments.map((one) => one.priority), [3, undefined], "the survey carries each increment's arc priority");
});

test("35.3 · the plan survey carries each increment's estimateHours, and none for one without", async () => {
  const record = (id, estimateHours) => ({ id, createdAt: new Date(now), fields: { arc: "arc_r", title: id, status: "proposal", waits: [], ...(estimateHours === undefined ? {} : { estimateHours }) } });
  const library = {
    workSurvey: async () => ({ arcs: [{ id: "arc_r", state: "active", openQuestions: 0 }], increments: [record("r1", 1.5), record("r2")], holds: () => ({ waits: {}, heldOn: {} }) }),
  };
  const read = await readSurvey({ library, claims: async () => [] });
  assert.deepEqual(read.increments.map((one) => [one.id, one.estimateHours]), [["r1", 1.5], ["r2", undefined]]);
});

test("2.9 · an active arc whose open work all waits on an event, or has none, with no open question, is offered for planning, oldest first, and not again in the state it was planned in", () => {
  const arc = (id, created, extra = {}) => ({ id, state: "active", title: id, created, openQuestions: 0, ...extra });
  const work = survey([
    increment("waiting", "x", { arc: "arc_waits" }), increment("done", "x", { arc: "arc_waits", status: "closed" }),
    increment("ready", "x", { arc: "arc_ready" }),
    increment("claimed", "x", { arc: "arc_claimed" }), increment("event", "x", { arc: "arc_event" }),
  ], {
    arcs: [arc("arc_waits", "2026-10-03T00:00:00Z"), arc("arc_empty", "2026-10-02T00:00:00Z"),
      arc("arc_ready", "2026-09-01T00:00:00Z"), arc("arc_claimed", "2026-09-01T00:00:00Z"), arc("arc_asked", "2026-09-01T00:00:00Z", { openQuestions: 1 }),
      arc("arc_parked", "2026-09-01T00:00:00Z", { state: "parked" }), arc("arc_event", "2026-10-05T00:00:00Z")],
    holds: { waits: {}, heldOn: {}, waitsFor: { waiting: [{ releaser: "event", note: "the vendor ships 2.0", holds: true }], event: [{ releaser: "event", note: "PR", holds: true }] } },
    claims: [{ increment: "claimed", session: "s1", holder: "live", since: "2026-10-07T00:00:00Z" }],
  });
  const plan = (planned) => pickPlan(work, { planned });
  const after = (...ids) => new Map(ids.map((id) => [id, planState(work, id)]));
  assert.equal(plan(new Map())?.id, "arc_empty", "an arc with no open work qualifies, oldest first");
  assert.equal(plan(after("arc_empty"))?.id, "arc_waits", "closed work does not count; an arc planned in its present state is not offered again");
  assert.deepEqual(["arc_empty", "arc_waits", "arc_event"].map((id, at, all) => plan(after(...all.slice(0, at)))?.id), ["arc_empty", "arc_waits", "arc_event"]);
  assert.equal(plan(after("arc_empty", "arc_waits", "arc_event")), undefined,
    "ready or claimed work, an open question and a parked arc never qualify");
  assert.equal(pickPlan(survey([], { arcs: [arc("arc_e42da2528db8", "2026-09-01T00:00:00Z")] }))?.id, "arc_e42da2528db8", "the website arc is planned like any other");
  assert.equal(pickPlan(survey([])), undefined, "a survey without arcs offers none");
});

test("2.13 · an arc whose open work waits on its own handed-over pull requests is in flight, not offered for planning", () => {
  const arc = (id, created) => ({ id, state: "active", title: id, created, openQuestions: 0 });
  const handed = (pr) => [{ releaser: "event", note: `PR #${pr} is open and green and handed to the pool's watcher, which closes this on its merge or starts a fix session on a red.`, holds: true }];
  const work = survey([
    increment("landing", "x", { arc: "arc_landing" }), increment("next", "x", { arc: "arc_landing" }),
    increment("fixing", "x", { arc: "arc_fixing" }),
    increment("stalled", "x", { arc: "arc_stalled" }),
  ], {
    arcs: [arc("arc_landing", "2026-10-01T00:00:00Z"), arc("arc_fixing", "2026-10-02T00:00:00Z"), arc("arc_stalled", "2026-10-03T00:00:00Z")],
    holds: { waits: { next: [{ on: "landing", reason: "x", forGood: false }] }, heldOn: {}, waitsFor: {
      landing: handed(1085), fixing: [{ releaser: "event", note: "PR #1090 is with the box's watcher, and a fix session works it", holds: true }],
      stalled: [{ releaser: "event", note: "the vendor ships 2.0", holds: true }],
    } },
  });
  assert.equal(pickPlan(work)?.id, "arc_stalled", "a hand-over wait, its watcher record, and a wait on an increment holding one are in flight");
});

test("2.20 · an arc planned while its open work waits on an event is offered again only once that work changes", () => {
  const arcs = [{ id: "arc_owner", state: "active", title: "Owner", created: "2026-10-01T00:00:00Z", openQuestions: 0 }];
  const owner = { releaser: "event", note: "Apple renews the certificate", holds: true };
  const work = (increments, waitsFor) => survey(increments, { arcs, holds: { waits: {}, heldOn: {}, waitsFor } });
  const waiting = work([increment("cert", "x", { arc: "arc_owner" })], { cert: [owner] });
  const first = pickPlan(waiting);
  assert.equal(first?.id, "arc_owner");
  const planned = new Map([[first.id, first.state]]);
  assert.equal(pickPlan(work([increment("cert", "x", { arc: "arc_owner" })], { cert: [{ ...owner }] }), { planned }), undefined,
    "the same open work, read again (as a restarted dispatcher reads it), is not planned again");
  assert.equal(pickPlan(work([increment("cert", "x", { arc: "arc_owner" }), increment("next", "x", { arc: "arc_owner" })], { cert: [owner], next: [owner] }), { planned })?.id, "arc_owner",
    "a newly parked increment is a change");
  assert.equal(pickPlan(work([increment("cert", "x", { arc: "arc_owner" })], { cert: [{ ...owner, note: "the vendor ships 2.0" }] }), { planned })?.id, "arc_owner",
    "a different wait is a change");
  assert.equal(pickPlan(work([increment("cert", "x", { arc: "arc_owner", status: "closed" })], {}), { planned })?.id, "arc_owner",
    "its work closing is a change");
});

test("2.21 · an arc whose open work all waits on the owner, a question or other live work is not offered for planning; one with an event wait or a dead blocker still is", () => {
  const arc = (id, created) => ({ id, state: "active", title: id, created, openQuestions: 0 });
  const owner = { releaser: "owner", note: "the owner sets CSC_LINK", holds: true };
  const work = survey([
    increment("cert", "x", { arc: "arc_mac" }), increment("reply", "x", { arc: "arc_mac" }), increment("after", "x", { arc: "arc_mac" }),
    increment("asked", "x", { arc: "arc_asked" }),
    increment("vendor", "x", { arc: "arc_event" }),
    increment("orphan", "x", { arc: "arc_dead" }),
  ], {
    arcs: [arc("arc_mac", "2026-09-01T00:00:00Z"), arc("arc_asked", "2026-09-02T00:00:00Z"), arc("arc_event", "2026-09-03T00:00:00Z"), arc("arc_dead", "2026-09-04T00:00:00Z")],
    holds: {
      waits: { after: [{ on: "cert", reason: "needs a signed release", forGood: false }], orphan: [{ on: "gone", reason: "x", forGood: true }] },
      heldOn: { asked: ["question_1"] },
      waitsFor: { cert: [owner], reply: [{ ...owner, note: "Quinn replies" }], vendor: [{ releaser: "event", note: "the vendor ships 2.0", holds: true }] },
    },
  });
  const plan = (...planned) => pickPlan(work, { planned: new Map(planned.map((id) => [id, planState(work, id)]))})?.id;
  assert.equal(plan(), "arc_event", "owner waits, a wait on live work and a held-on question leave planning nothing to add");
  assert.equal(plan("arc_event"), "arc_dead", "a wait on a blocker that can never land is stale, for planning to clear");
  assert.equal(plan("arc_event", "arc_dead"), undefined);
});

test("2.22 · an arc whose own wait holds is not offered for planning; one whose blocker can never land still is", () => {
  const arc = (id, created) => ({ id, state: "active", title: id, created, openQuestions: 0 });
  const work = survey([increment("learner", "x", { arc: "arc_learn" })], {
    arcs: [arc("arc_prune", "2026-09-01T00:00:00Z"), arc("arc_stale", "2026-09-02T00:00:00Z")],
    holds: {
      waits: { arc_prune: [{ on: "learner", reason: "the learner says what to prune", forGood: false }], arc_stale: [{ on: "gone", reason: "x", forGood: true }] },
      heldOn: {}, waitsFor: {},
    },
  });
  assert.equal(pickPlan(work)?.id, "arc_stale", "an arc with nothing open that waits on live work leaves planning nothing to add");
  assert.equal(pickPlan(work, { planned: new Map([["arc_stale", planState(work, "arc_stale")]]) }), undefined);
});

test("2.26 · an arc made in the last half hour is left to the session that made it, and offered for planning after (arc_c331455caee0 planned twice on 2026-10-19, arc_2916ca6c651b 40 seconds after it was made on 2026-10-21)", async () => {
  const library = (createdAt) => ({ workSurvey: async () => ({ arcs: [{ id: "arc_new", createdAt, state: "active", title: "New", openQuestions: 0 }], increments: [], holds: () => ({ waits: {}, heldOn: {} }) }) });
  const work = await readSurvey({ library: library("2026-10-07T02:45:00.000Z"), claims: async () => [] });
  assert.equal(pickPlan(work, { now }), undefined, "fifteen minutes old, its time read as the library stores it: its author may still be queueing its work");
  assert.equal(pickPlan(work, { now: now + 15 * 60_000 })?.id, "arc_new", "thirty minutes old: planning takes it");
  for (const createdAt of [undefined, null, "not a time"]) {
    const unknown = await readSurvey({ library: library(createdAt), claims: async () => [] });
    assert.equal(pickPlan(unknown, { now: now + 15 * 60_000 }), undefined, `an arc whose making time cannot be read (${createdAt}) is not taken for an old one`);
  }
});

test("2.11 · work whose session ended without a hand-off is offered again after a back-off, and not before", () => {
  const ran = Date.parse("2026-10-07T01:00:00Z"), minute = 60_000;
  const attempts = new Map([["bounced", { at: ran }], ["handed", { at: ran }]]);
  const work = survey([increment("bounced", "x"), increment("handed", "x")], { holds: { waits: {}, heldOn: {}, waitsFor: { handed: [{ releaser: "event", note: "PR", holds: true }] } } });
  const pick = (at, running = []) => pickPool(work, { attempts, running, max: 2, now: at, backoffMs: 30 * minute }).picks.map((one) => one.id);
  assert.deepEqual(pick(ran + minute, ["bounced", "handed"]), [], "running work is not offered");
  assert.deepEqual(pick(ran + 5 * minute), [], "the dispatcher sees the session gone: the back-off starts");
  assert.deepEqual(pick(ran + 34 * minute), [], "not before the back-off passes");
  assert.deepEqual(pick(ran + 35 * minute), ["bounced"], "offered again once it passes; work handed to the watcher still waits");
});

test("2.12 · work whose listed capability a live session holds is left out, and offered again once that claim clears", () => {
  const ran = Date.parse("2026-10-07T01:00:00Z");
  const attempts = new Map([["bounced", { at: ran }]]);
  const held = [
    { capability: "capability_hot", session: "s7", holder: "live", since: "2026-10-07T00:30:00Z" },
    { capability: "capability_old", session: "s8", holder: "gone", since: "2026-10-07T00:30:00Z" },
  ];
  const work = (claims) => survey([
    increment("listed", "x", { parked: "2026-10-01T00:00:00Z", capabilities: ["capability_cold", "capability_hot"] }),
    increment("bounced", "x", { parked: "2026-10-02T00:00:00Z", capabilities: ["capability_hot"] }),
    increment("gone-holder", "x", { parked: "2026-10-03T00:00:00Z", capabilities: ["capability_old"] }),
    increment("unlisted", "x", { parked: "2026-10-04T00:00:00Z" }),
  ], { claims });
  const { picks, skipped } = pickPool(work(held), { attempts, max: 4, now: ran + 60_000 });
  assert.deepEqual(picks.map((one) => one.id), ["gone-holder", "unlisted"], "a claim whose holder is not live leaves its work ready");
  const why = Object.fromEntries(skipped.map((skip) => [skip.id, skip.why]));
  assert.match(why.listed, /capability_hot held by live session s7/);
  assert.equal(attempts.get("bounced").refusedBy, "s7", "a capability claim older than the start refused it");
  assert.deepEqual(pickPool(work([]), { attempts, max: 4, now: ran + 2 * 60_000 }).picks.map((one) => one.id), ["listed", "gone-holder", "unlisted"],
    "offered again as soon as the claim clears, with no back-off (bounced shares capability_hot with listed, so it waits a round)");
});

test("2.18 · work whose lane was refused a capability not yet on its list is left out while any live session holds it, whoever it passed to (increment_8a3301a85e42, increment_201f02e6baef dispatched six times on 2026-10-11)", () => {
  const work = (claims, refusals) => survey([
    increment("bounced", "x", { parked: "2026-10-01T00:00:00Z" }),
    increment("passed", "x", { parked: "2026-10-02T00:00:00Z" }),
  ], { claims, refusals });
  const holding = [{ capability: "capability_tools", session: "s0f2", holder: "live", since: "2026-10-11T06:34:01Z" }];
  const refusals = [{ capability: "capability_tools", under: "bounced", holder: "s0f2" }, { capability: "capability_tools", under: "passed", holder: "s1b7" }];
  const { picks, skipped } = pickPool(work(holding, refusals), { max: 2, now });
  assert.deepEqual(picks, [], "a refusal by a holder that has since let the capability go still holds the work off while another session holds it");
  const why = Object.fromEntries(skipped.map((skip) => [skip.id, skip.why]));
  assert.match(why.bounced, /capability_tools refused its lane, held by live session s0f2/);
  assert.match(why.passed, /capability_tools refused its lane, held by live session s0f2/, "naming the session that holds it now");
  assert.deepEqual(pickPool(work([{ ...holding[0], holder: "gone" }], refusals), { max: 2, now }).picks.map((one) => one.id), ["bounced"],
    "offered again once no live session holds it, one at a time while both were refused it");
});

test("2.16 · work is left out while a capability on its list is on the list of an increment another live session holds", () => {
  const work = (claims) => survey([
    increment("driven", "x", { parked: "2026-10-01T00:00:00Z", capabilities: ["capability_shared", "capability_own"] }),
    increment("wide", "y", { arc: "arc_b", parked: "2026-10-02T00:00:00Z", capabilities: ["capability_free", "capability_shared"] }),
    increment("apart", "z", { arc: "arc_c", parked: "2026-10-03T00:00:00Z", capabilities: ["capability_own2"] }),
  ], { claims });
  const driving = [{ increment: "driven", session: "s9", holder: "live", since: "2026-10-07T00:30:00Z" }];
  const { picks, skipped } = pickPool(work(driving), { max: 3, now });
  assert.deepEqual(picks.map((one) => one.id), ["apart"]);
  assert.match(Object.fromEntries(skipped.map((skip) => [skip.id, skip.why])).wide, /capability_shared held by live session s9 on the list of driven/);
  assert.deepEqual(pickPool(work([{ ...driving[0], holder: "gone" }]), { max: 3, now }).picks.map((one) => one.id), ["driven", "apart"],
    "offered again once the holder's claim is no longer live (wide shares capability_shared with driven, so it waits a round)");
});

test("2.17 · only the body's leading needs clause routes work: read-only or blind said later is not its need", () => {
  const sameLine = "Needs: packages/website; box-capable. Build the panels and retain usable read-only panels for a blind reviewer on the laptop.";
  const quoted = "Needs: packages/dev-loop.\nThe bug: a label reading needs: read-only, blind, or needs: the laptop, later in a body.";
  for (const body of [sameLine, quoted]) {
    assert.equal(readOnly(body), false, body);
    assert.equal(blind(body), false, body);
  }
  assert.equal(readOnly("needs: read-only. Survey the arc."), true);
  assert.equal(blind("Needs: blind review of the change."), true);
  assert.equal(readOnly("needs: read-only, blind"), true);
  assert.equal(blind("needs: read-only, blind"), true);
  assert.deepEqual(pickPool(survey([increment("build", quoted)]), { now }).picks.map((one) => one.id), ["build"]);
});

test("2.19 · work whose machine field names another machine is left out, with that machine's name; work naming this one, or none, is picked, whatever its body says", () => {
  const work = survey([
    increment("laptop", "Build it in packages/app.", { machine: "laptop" }),
    increment("box", "Build it in packages/app.", { machine: "box" }),
    increment("any", "Build it in packages/app.", { parked: "2026-10-06T00:00:01Z" }),
    increment("worded", "needs: the laptop, or another machine. Build it there.", { parked: "2026-10-06T00:00:02Z" }),
  ], { here: "box" });
  const { picks, skipped } = pickPool(work, { max: 4, now });
  assert.deepEqual(picks.map((one) => one.id), ["box", "any", "worded"]);
  assert.deepEqual(skipped, [{ id: "laptop", why: "needs laptop" }]);
  assert.deepEqual(pickPool({ ...work, here: undefined }, { max: 4, now }).skipped.map((skip) => skip.id), ["laptop", "box"], "an unnamed machine takes no work that names one");
});

test("2.29 · a machine-only survey picks only work whose machine field names this machine: untagged work is the shared pool's, and another machine's is that machine's (ADR-1179 D2)", () => {
  const work = survey([
    increment("laptop", "Build it in packages/app.", { machine: "laptop" }),
    increment("any", "Build it in packages/app.", { parked: "2026-10-06T00:00:01Z" }),
    increment("box", "Build it in packages/app.", { machine: "box", parked: "2026-10-06T00:00:02Z" }),
  ], { here: "laptop" });
  const { picks, skipped } = pickPool(work, { max: 3, now, machineOnly: true });
  assert.deepEqual(picks.map((one) => one.id), ["laptop"]);
  assert.deepEqual(skipped, [{ id: "any", why: "untagged: the shared pool's" }, { id: "box", why: "needs box" }]);
  assert.deepEqual(pickPool(work, { max: 3, now }).picks.map((one) => one.id), ["laptop", "any"], "without the setting, untagged work is picked as before");
});

test("2.23 · of two ready increments listing one capability, only the older starts in a round; the other is skipped naming the capability and the pick, and work with disjoint needs starts beside it (ADR-1079 D1)", () => {
  const work = survey([
    increment("older", "x", { arc: "arc_a", parked: "2026-10-01T00:00:00Z", capabilities: ["capability_shared"] }),
    increment("newer", "x", { arc: "arc_b", parked: "2026-10-02T00:00:00Z", capabilities: ["capability_other", "capability_shared"] }),
    increment("apart", "x", { arc: "arc_c", parked: "2026-10-03T00:00:00Z", capabilities: ["capability_own"] }),
  ]);
  const { picks, skipped } = pickPool(work, { max: 3, now });
  assert.deepEqual(picks.map((one) => one.id), ["older", "apart"]);
  assert.deepEqual(skipped, [{ id: "newer", why: "shares capability_shared with older, started this round" }]);
  assert.deepEqual(pickPool(work, { max: 3, now }).picks.map((one) => one.id), ["older", "apart"], "offered again on the next survey, with no back-off recorded");
});

test("2.24 · a candidate whose lane was refused a capability an earlier pick needs is skipped, though that refusal's holder is long gone (ADR-1079 D1)", () => {
  const work = survey([
    increment("listed", "x", { arc: "arc_a", parked: "2026-10-01T00:00:00Z", capabilities: ["capability_hot"] }),
    increment("refused", "x", { arc: "arc_b", parked: "2026-10-02T00:00:00Z" }),
  ], { refusals: [{ capability: "capability_hot", under: "refused", holder: "s_gone" }], claims: [{ capability: "capability_hot", session: "s_gone", holder: "gone", since: "2026-10-01T00:00:00Z" }] });
  const { picks, skipped } = pickPool(work, { max: 2, now });
  assert.deepEqual(picks.map((one) => one.id), ["listed"]);
  assert.deepEqual(skipped, [{ id: "refused", why: "shares capability_hot with listed, started this round" }]);
});

test("2.25 · a candidate whose known needs meet a still-running lane's is skipped, though that lane has claimed nothing yet (ADR-1079 D1)", () => {
  const work = survey([
    increment("starting", "x", { arc: "arc_a", parked: "2026-10-01T00:00:00Z" }),
    increment("waiting", "x", { arc: "arc_b", parked: "2026-10-02T00:00:00Z", capabilities: ["capability_tools"] }),
    increment("free", "x", { arc: "arc_c", parked: "2026-10-03T00:00:00Z", capabilities: ["capability_own"] }),
  ], { refusals: [{ capability: "capability_tools", under: "starting", holder: "s_old" }] });
  const { picks, skipped } = pickPool(work, { running: ["starting"], max: 2, now });
  assert.deepEqual(picks.map((one) => one.id), ["free"]);
  assert.deepEqual(skipped, [{ id: "starting", why: "running now" }, { id: "waiting", why: "shares capability_tools with starting, running now" }]);
});

test("2.27 · work whose lanes failed three times is no longer offered, whatever restarted in between; two failures leave it ready, and the survey reads the failures under every open increment", async () => {
  assert.equal(LANE_FAILURES, 3);
  const failed = (increment, n) => Array.from({ length: n }, (_, i) => ({ increment, at: `2026-10-0${i + 1}T00:00:00Z`, why: "exit 0, no report or push" }));
  const work = survey([increment("tripped", "x", { arc: "arc_a" }), increment("twice", "x", { arc: "arc_b" }), increment("clean", "x", { arc: "arc_c" })],
    { failures: [...failed("tripped", 3), ...failed("twice", 2)] });
  const { picks, skipped } = pickPool(work, { max: 3, now });
  assert.deepEqual(picks.map((one) => one.id), ["twice", "clean"]);
  assert.deepEqual(skipped.map((skip) => skip.id), ["tripped"]);
  assert.match(skipped[0].why, /^its lanes failed 3 times \(2026-10-01T00:00:00Z, 2026-10-02T00:00:00Z, 2026-10-03T00:00:00Z\): the pool offers it no more/);

  const library = {
    workSurvey: async () => ({ arcs: [{ id: "arc_a", state: "active", openQuestions: 0 }], increments: [
      { id: "i1", fields: { arc: "arc_a", title: "i1", status: "proposal", parked: "2026-10-06T00:00:00Z" } },
      { id: "i2", fields: { arc: "arc_a", title: "i2", status: "closed", parked: "2026-10-06T00:00:00Z" } }], holds: () => ({ waits: {}, heldOn: {} }) }),
  };
  const asked = [];
  const read = await readSurvey({ library, claims: async () => [], failures: async (under) => (asked.push(under), failed("i1", 3)) });
  assert.deepEqual(asked, [["i1"]], "read once, under the open increments only");
  assert.deepEqual(pickPool(read, { max: 1, now }).picks, [], "a fresh survey, as a restarted dispatcher reads it, still holds it off");
});

test("2.27 · a failed lane is one lane-failed line on the pool, and the failures so far come back; a lane refused a claim since it started is no failure", async () => {
  const lines = [];
  const log = {
    append: async (project, line) => { const kept = { ...line, project, seq: lines.length + 1, at: `2026-10-07T0${lines.length + 1}:00:00.000Z` }; lines.push(kept); return kept; },
    lines: async (project, filter) => lines.filter((line) => filter.kinds.includes(line.kind)
      && (!filter.sessions || filter.sessions.includes(line.session)) && (!filter.since || line.at >= filter.since)
      && Object.entries(filter.where ?? {}).every(([key, value]) => line[key] === value)),
  };
  const failure = { increment: "increment_abc", why: "exit 0, no report or push, twice", logs: ["/lanes/a.log"], lane: "s1", started: "2026-10-07T00:00:00.000Z" };
  const first = await noteLaneFailure({ log, project: "storytree", failure });
  assert.deepEqual(lines.map((line) => [line.session, line.harness, line.source, line.kind, line.increment, line.why, line.logs, line.lane]),
    [["pool", "pool", "tool", "lane-failed", "increment_abc", "exit 0, no report or push, twice", ["/lanes/a.log"], "s1"]]);
  assert.deepEqual(first.map((one) => one.why), ["exit 0, no report or push, twice"]);
  const { lane: _lane, ...unnamed } = failure;
  assert.equal((await noteLaneFailure({ log, project: "storytree", failure: unnamed })).length, 2, "a lane whose log named no session is still a failure");
  assert.equal(lines.at(-1).lane, undefined);

  lines.push({ kind: "claim-refused", session: "s2", capability: "capability_x", at: "2026-10-07T05:00:00.000Z" });
  assert.equal(await noteLaneFailure({ log, project: "storytree", failure: { ...failure, lane: "s2" } }), null, "refused a claim: not a failure");
  assert.equal(lines.filter((line) => line.kind === "lane-failed").length, 2);
  assert.equal((await noteLaneFailure({ log, project: "storytree", failure: { ...failure, lane: "s2", started: "2026-10-07T06:00:00.000Z" } })).length, 3,
    "a refusal before this lane started was another lane's");
});

test("2.28 · one lane-reoffered line offers a tripped increment to the pool again with a fresh count of three; with no failure counted it is refused and writes nothing", async () => {
  const lines = [];
  const log = {
    append: async (project, line) => { const kept = { ...line, project, seq: lines.length + 1, at: `2026-10-07T0${lines.length + 1}:00:00.000Z` }; lines.push(kept); return kept; },
    lines: async (project, filter) => lines.filter((line) => filter.kinds.includes(line.kind)
      && Object.entries(filter.where ?? {}).every(([key, value]) => (Array.isArray(value) ? value.includes(line[key]) : line[key] === value))),
  };
  const project = "storytree";
  const fail = (increment) => noteLaneFailure({ log, project, failure: { increment, why: "exit 2 with no report and no push", logs: ["/lanes/a.log"] } });
  for (let n = 0; n < LANE_FAILURES; n += 1) await fail("increment_abc");
  await fail("increment_other");
  const work = async () => pickPool(await readSurvey({ library: {
    workSurvey: async () => ({ arcs: [{ id: "arc_a", state: "active", openQuestions: 0 }], increments: ["increment_abc", "increment_other"].map((id) => ({ id, fields: { arc: "arc_a", title: id, status: "proposal", parked: "2026-10-06T00:00:00Z" } })),
      holds: () => ({ waits: {}, heldOn: {} }) }) }, claims: async () => [], failures: laneFailures(log, project) }), { max: 2, now });
  assert.deepEqual((await work()).picks.map((one) => one.id), ["increment_other"], "tripped, it is not offered");
  assert.match((await work()).skipped[0].why, /\(node --import tsx (?:[A-Za-z]:)?\/\S+\/feed\.mjs reoffer increment_abc --reason/, "the skip names the verb as a command that runs");

  assert.equal(await reoffer({ log, project, increment: "increment_abc", why: "the brief is fixed", by: "s1" }), LANE_FAILURES);
  assert.deepEqual(lines.filter((line) => line.kind === "lane-reoffered").map((line) => [line.session, line.harness, line.source, line.increment, line.why, line.by]),
    [["pool", "pool", "tool", "increment_abc", "the brief is fixed", "s1"]]);
  assert.deepEqual((await work()).picks.map((one) => one.id), ["increment_abc", "increment_other"], "offered again");
  assert.equal((await fail("increment_abc")).length, 1, "the count starts again from none");
  assert.equal((await fail("increment_other")).length, 2, "another increment's count is its own");
  assert.equal((await fail("increment_abc")).length, 2);
  assert.equal((await fail("increment_abc")).length, LANE_FAILURES, "the third fresh failure trips it again");
  assert.deepEqual((await work()).picks.map((one) => one.id), ["increment_other"]);

  const written = lines.length;
  await assert.rejects(reoffer({ log, project, increment: "increment_clean", why: "nothing", by: "s1" }), /no failed lane counted/);
  await assert.rejects(reoffer({ log, project, increment: "increment_abc", why: " " }), /--reason/);
  assert.equal(lines.length, written, "a refused reoffer writes nothing");

  const said = [];
  const asked = [];
  const options = { env: { CODEX_THREAD_ID: "t1" }, say: (text) => said.push(text), complain: (text) => said.push(text), offer: async (request) => (asked.push(request), 3) };
  assert.equal(await main(["reoffer", "increment_abc", "--reason", "the brief is fixed"], options), 0);
  assert.deepEqual(asked, [{ increment: "increment_abc", why: "the brief is fixed", by: "t1", project: "storytree" }]);
  assert.match(said.at(-1), /cleared 3 failed lanes/);
  assert.equal(await main(["reoffer", "increment_abc"], options), 2, "a reoffer must say what was fixed");
  assert.equal(await main(["reoffer", "increment_abc", "--reason", "x"], { ...options, offer: async () => { throw new Error("nothing to clear"); } }), 1);
  assert.match(said.at(-1), /^reoffer refused: nothing to clear/);
});

test("2.30 · one survey of every project the machine names offers each one's ready work, each increment naming its project, under that project's own claims, holds and failed lanes; storytree alone is surveyed as before", async () => {
  const failed = (id) => Array.from({ length: LANE_FAILURES }, (_, n) => ({ increment: id, at: `2026-10-0${n + 1}T00:00:00Z` }));
  const libraries = {
    storytree: survey([increment("i_free", ""), increment("i_claimed", "", { parked: "2026-10-01T00:00:00Z" })], {
      arcs: [{ id: "arc_a", state: "active" }], here: "mint", refusals: [], failures: [],
      claims: [{ increment: "i_claimed", session: "s1", holder: "live", since: "2026-10-07T02:00:00Z" }],
    }),
    "storytree-website": survey([increment("w_free", "", { arc: "arc_w", parked: "2026-10-05T00:00:00Z" }), increment("w_waits", "", { arc: "arc_w" }),
      increment("w_tripped", "", { arc: "arc_w" })], {
      arcs: [{ id: "arc_w", state: "active" }], here: "mint", refusals: [], failures: failed("w_tripped"),
      holds: { waits: { w_waits: [{ on: "w_free" }] }, heldOn: {}, waitsFor: {} },
    }),
  };
  const asked = [];
  const surveyOne = async (project) => { asked.push(project); return libraries[project]; };
  const both = await surveyProjects(["storytree", "storytree-website"], surveyOne);
  assert.deepEqual(asked, ["storytree", "storytree-website"]);
  assert.deepEqual(both.increments.map((one) => [one.id, one.project]),
    [["i_free", "storytree"], ["i_claimed", "storytree"], ["w_free", "storytree-website"], ["w_waits", "storytree-website"], ["w_tripped", "storytree-website"]]);
  assert.deepEqual(both.arcs.map((arc) => [arc.id, arc.project]), [["arc_a", "storytree"], ["arc_w", "storytree-website"]]);
  assert.equal(both.here, "mint");
  const { picks, skipped } = pickPool(both, { max: Infinity, now });
  assert.deepEqual(picks.map((one) => one.id), ["w_free", "i_free"], "the second project's ready work is offered beside storytree's");
  assert.deepEqual(skipped.map((one) => [one.id, one.why.split(" ").slice(0, 3).join(" ")]),
    [["i_claimed", "held by live"], ["w_waits", "waits on w_free"], ["w_tripped", "its lanes failed"]]);
  assert.match(skipped[2].why, /feed\.mjs reoffer w_tripped --project storytree-website --reason/, "the tripped one is re-offered in its own project");

  asked.length = 0;
  const alone = await surveyProjects(["storytree"], surveyOne);
  assert.deepEqual(asked, ["storytree"]);
  const reading = ({ picks, skipped }) => [picks.map((one) => one.id), skipped];
  assert.deepEqual(reading(pickPool(alone, { max: Infinity, now })), reading(pickPool(libraries.storytree, { max: Infinity, now })), "storytree alone picks and skips as its own survey does");

  const offered = [];
  const options = { env: {}, say: () => {}, complain: () => {}, offer: async (request) => (offered.push(request), 1) };
  assert.equal(await main(["reoffer", "w_tripped", "--project", "storytree-website", "--reason", "the website's brief is fixed"], options), 0);
  assert.equal(offered[0].project, "storytree-website");
});

test("2.31 · work that waits only on a released claim is ready at the next survey: the survey reads the library's holds with the capabilities live sessions hold", async () => {
  const { connect } = await import("@storytree/library");
  const { dropTestDatabases, testServerUrl, uniqueProjectName } = await import("@storytree/library/testing/pg");
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(name);
    const arc = await workRecords(library).createArc({ title: "Board", intent: "An intent", endState: "An end state" });
    const story = await library.addStory({ title: "Visitor sees the arcs" });
    const surface = await library.addCapability({ title: "Arc surface", story: story.id });
    const expansion = await workRecords(library).addIncrement({ arc: arc.id, title: "Arcs tab expansion", objective: "Do it", body: "The steps.", capabilities: [surface.id] });
    const fix = await workRecords(library).addIncrement({ arc: arc.id, title: "Open-app speed fix", objective: "Do it", body: "The steps." });
    await workRecords(library).addWait(fix.id, surface.id, "refused: the Arcs tab expansion's session holds it");
    const pick = async (claims) => pickPool(await readSurvey({ library, claims: async () => claims }), { max: Infinity, now });
    const live = { session: "arcs-tab", holder: "live", since: "2026-11-03T09:00:00Z" };

    const listed = await pick([{ ...live, increment: expansion.id }]);
    assert.deepEqual(listed.picks.map((one) => one.id), [], "held while a live session holds the increment whose list names it");
    assert.match(listed.skipped.find((one) => one.id === fix.id).why, new RegExp(`waits on ${surface.id}`));
    const direct = await pick([{ ...live, capability: surface.id }]);
    assert.match(direct.skipped.find((one) => one.id === fix.id).why, new RegExp(`waits on ${surface.id}`), "and while one holds it directly");

    const released = await pick([]);
    assert.deepEqual(released.picks.map((one) => one.id).sort(), [expansion.id, fix.id].sort(), "the fix is ready at the next survey");
    await library.close();
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
});

test("2.32 · the survey reads no body: what it takes from the library does not grow with the increments' bodies or the closed work, and a picked increment's body is read by id", async () => {
  const { connect } = await import("@storytree/library");
  const { dropTestDatabases, testServerUrl, uniqueProjectName } = await import("@storytree/library/testing/pg");
  const { countingStore } = await import("@storytree/project-and-caller/testing/egress");
  const store = await countingStore();
  const counted = new URL(testServerUrl());
  counted.hostname = "127.0.0.1";
  counted.port = String(store.port);
  const names = [];
  const storytree = await connect({ url: counted.href });
  try {
    const taken = {};
    for (const [label, closed, size] of [["small", 2, 10], ["large", 60, 4000]]) {
      const name = uniqueProjectName();
      names.push(name);
      const library = await storytree.openProject(name);
      const work = await workRecords(library).createArc({ title: "Work", intent: "An intent", endState: "An end state" });
      const done = await workRecords(library).createArc({ title: "Done", intent: "An intent", endState: "An end state" });
      const empty = await workRecords(library).createArc({ title: "Empty", intent: "An intent", endState: "An end state" });
      for (let n = 0; n < closed; n++) {
        await workRecords(library).addIncrement({ arc: n % 2 ? work.id : done.id, title: `Done ${n}`, objective: "Done", body: "x".repeat(size), outcome: { disposition: "landed", pr: `#${n}` } });
      }
      const open = await workRecords(library).addIncrement({ arc: work.id, title: "Open", objective: "Do it", body: `needs: read-only. ${"y".repeat(size)}` });
      await readSurvey({ library, claims: async () => [] });
      const before = store.received();
      const read = await readSurvey({ library, claims: async () => [] });
      taken[label] = store.received() - before;
      assert.deepEqual(read.increments.map((one) => one.id), [open.id], `${label}: only open work`);
      assert.equal("body" in read.increments[0], false, `${label}: no body`);
      assert.deepEqual([work.id, done.id, empty.id].map((id) => read.arcs.find((arc) => arc.id === id)?.state), ["active", "closed", "active"], `${label}: a drained arc reads closed, an empty one active`);
      assert.equal(readOnly(await readBody(library, open.id)), true, `${label}: the picked one's body, read by id`);
      await library.close();
    }
    assert.ok(taken.large <= taken.small + 1024, `the survey took ${taken.small} bytes with small bodies and little closed work, ${taken.large} with large bodies and thirty times the closed work`);
  } finally {
    await storytree.close();
    await store.close();
    await dropTestDatabases(names.map((name) => `storytree_${name}`));
  }
});

async function surveyOfSiblings(claims, extra = {}) {
  const record = (id, arc, fields = {}) => ({ id, createdAt: new Date(now), fields: { arc, title: id, status: "proposal", parked: "2026-10-06T00:00:00Z", waits: [], capabilities: [`capability_${id}`], ...fields } });
  const library = { workSurvey: async () => ({
    arcs: [{ id: "arc_a", state: "active", openQuestions: 0 }, { id: "arc_b", state: "active", openQuestions: 0 }],
    increments: [record("a", "arc_a", extra.a), record("b", "arc_b", extra.b)],
    holds: () => ({ waits: {}, heldOn: {} }),
  }) };
  return readSurvey({ library, claims: async () => claims });
}

async function firedFor(found) {
  const fires = [];
  const cloud = cloudOverflow({
    config: { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true }, secrets: async () => ({ token: "sk-ant-oat01-x" }), file: "/lanes/pool-cloud.json", now: () => now, say: () => {},
    read: async () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); }, write: async () => {},
    fire: async (request) => { fires.push(request.text); return { session: `session_${request.text}`, url: "https://sessions.example/s" }; },
  });
  await cloud.overflow(found);
  return fires;
}

test("2.33 · an increment parked with pool never is picked by neither the box's dispatcher nor the cloud overflow, whether it has no claim, an idle claim or a live one", async () => {
  const claimed = (holder) => [{ increment: "a", session: "drill", holder, since: "2026-10-07T02:00:00Z" }];
  for (const [name, claims] of [["no claim", []], ["an idle claim", claimed("idle")], ["a live claim", claimed("live")]]) {
    const found = await surveyOfSiblings(claims, { a: { pool: "never" } });
    assert.equal(found.increments.find((one) => one.id === "a").pool, "never", `${name}: the survey carries the mark`);
    assert.equal(found.increments.find((one) => one.id === "b").pool, undefined, `${name}: an ordinary increment carries none`);
    const { picks, skipped } = pickPool(found, { max: 5, now });
    assert.deepEqual(picks.map((one) => one.id), ["b"], `${name}: only the ordinary sibling is picked`);
    assert.match(skipped.find((one) => one.id === "a").why, /never/, `${name}: skipped, and the reason names the mark`);
    assert.deepEqual(await firedFor(found), ["b"], `${name}: the cloud overflow fires for the sibling alone`);
  }
});

test("2.34 · a claim a live session holds keeps the cloud overflow off its increment", async () => {
  const found = await surveyOfSiblings([{ increment: "b", session: "desk", holder: "live", since: "2026-10-07T02:30:00Z" }]);
  assert.deepEqual(await firedFor(found), ["a"]);
});

const HOOKS = "capability_hooks";
const FLAKE = "3.3 · the hook refuses an edit outside the claimed capability";
const live = (extra) => ({ holder: "live", since: "2026-10-07T00:00:00Z", ...extra });
const flakeFix = (extra = {}) => increment("increment_flakefix", "Fix the flake.", { title: "Investigate test 3.3", capabilities: [HOOKS], fixesTest: FLAKE, priority: 5, parked: "2026-10-06T00:00:00Z", ...extra });
const ordinary = (extra = {}) => increment("increment_ordinary", "Ordinary work.", { capabilities: [HOOKS], priority: 1, parked: "2026-10-01T00:00:00Z", ...extra });
const heldOf = (map, id) => map.get(id) ?? [];

test("36.1 · one shared read names, for each open increment, the claims that hold it back with each holder: a listed capability held directly or on the list of an increment a live session holds, a refused capability still held, and a wait on a held capability; closed work, a parked arc's work and a released claim hold nothing", () => {
  assert.equal(typeof feed.heldBack, "function", "feed.mjs exports heldBack(survey)");
  const work = survey([
    increment("listed", "x", { capabilities: ["capability_one"] }),
    increment("refused", "x"),
    increment("waits", "x"),
    increment("through", "x", { capabilities: ["capability_four"] }),
    increment("holder_of_list", "x", { capabilities: ["capability_four"] }),
    increment("free", "x", { capabilities: ["capability_five"] }),
    increment("released", "x", { capabilities: ["capability_six"] }),
    increment("closed", "x", { capabilities: ["capability_one"], status: "closed" }),
    increment("parked-arc", "x", { capabilities: ["capability_one"], arcState: "parked" }),
  ], {
    holds: { waits: { waits: [{ on: "capability_three", reason: "r" }] }, heldOn: {} },
    refusals: [{ capability: "capability_two", under: "refused", holder: "lane-gone" }],
    claims: [
      live({ capability: "capability_one", session: "pull-request-9" }), live({ capability: "capability_two", session: "lane-r" }), live({ capability: "capability_three", session: "lane-w" }),
      live({ increment: "holder_of_list", session: "lane-h" }), { capability: "capability_six", session: "lane-old", holder: "gone", since: "2026-10-07T00:00:00Z" },
    ],
  });
  const held = feed.heldBack(work);
  assert.deepEqual(heldOf(held, "listed"), [{ capability: "capability_one", holder: "pull-request-9", kind: "listed" }]);
  assert.deepEqual(heldOf(held, "refused"), [{ capability: "capability_two", holder: "lane-r", kind: "refused" }]);
  assert.deepEqual(heldOf(held, "waits"), [{ capability: "capability_three", holder: "lane-w", kind: "waits" }]);
  assert.deepEqual(heldOf(held, "through"), [{ capability: "capability_four", holder: "lane-h", kind: "listed", on: "holder_of_list" }]);
  assert.deepEqual(heldOf(held, "free"), []);
  assert.deepEqual(heldOf(held, "released"), []);
  assert.equal(held.has("closed"), false);
  assert.equal(held.has("parked-arc"), false);
});

test("36.1 · the dispatcher's skip reasons name each hold the shared read gives, with its holder and the list it is on", () => {
  const work = survey([
    increment("listed", "x", { capabilities: ["capability_one"] }),
    increment("refused", "x"),
    increment("through", "x", { capabilities: ["capability_four"] }),
    increment("holder_of_list", "x", { capabilities: ["capability_four"] }),
  ], {
    refusals: [{ capability: "capability_two", under: "refused", holder: "lane-gone" }],
    claims: [live({ capability: "capability_one", session: "pull-request-9" }), live({ capability: "capability_two", session: "lane-r" }), live({ increment: "holder_of_list", session: "lane-h" })],
  });
  const why = Object.fromEntries(pickPool(work, { max: 9, now }).skipped.map((skip) => [skip.id, skip.why]));
  assert.equal(why.listed, "capability_one held by live session pull-request-9");
  assert.equal(why.refused, "capability_two refused its lane, held by live session lane-r");
  assert.equal(why.through, "capability_four held by live session lane-h on the list of holder_of_list");
});

test("36.2 · a marked flake fix goes first in the queue of any claim it waits on: with the capability free the dispatcher picks the fix ahead of ordinary ready work needing it, whatever their ranks, and skips that work naming the fix; an unmarked increment gets no fix priority, whatever its title or text says", () => {
  const fix = flakeFix();
  const work = ordinary();
  assert.deepEqual(pickPool(survey([work, fix]), { max: 1, now }).picks.map((one) => one.id), ["increment_flakefix"], "listed capability");
  const both = pickPool(survey([work, fix]), { max: 2, now });
  assert.deepEqual(both.picks.map((one) => one.id), ["increment_flakefix"]);
  assert.match(both.skipped.find((skip) => skip.id === "increment_ordinary").why, /increment_flakefix/);
  const refusedFix = flakeFix({ capabilities: [] });
  const refused = survey([work, refusedFix], { refusals: [{ capability: HOOKS, under: "increment_flakefix", holder: "lane-gone" }] });
  assert.deepEqual(pickPool(refused, { max: 1, now }).picks.map((one) => one.id), ["increment_flakefix"], "a capability its lane was refused");
  const busy = survey([work, flakeFix({ arc: "arc_fix" }), increment("elsewhere", "x", { arc: "arc_fix", capabilities: [] })],
    { claims: [live({ increment: "elsewhere", session: "lane-e" })] });
  assert.deepEqual(pickPool(busy, { max: 1, now }).picks.map((one) => one.id), ["increment_flakefix"], "an arc a live session is on does not put it behind");
  const unmarked = flakeFix({ fixesTest: undefined, title: "Fix the flaky test 3.3", body: "This is the flake fix for test 3.3." });
  assert.deepEqual(pickPool(survey([work, unmarked]), { max: 1, now }).picks.map((one) => one.id), ["increment_ordinary"]);
});

test("36.2 · the survey carries each increment's fixesTest when its record has one, and none when it has not", async () => {
  const record = (id, extra = {}) => ({ id, createdAt: new Date(now), fields: { arc: "arc_a", title: id, status: "proposal", parked: "2026-10-06T00:00:00Z", ...extra } });
  const library = { workSurvey: async () => ({ arcs: [{ id: "arc_a", state: "active", openQuestions: 0 }], increments: [record("marked", { fixesTest: FLAKE }), record("plain")], holds: () => ({ waits: {}, heldOn: {} }) }) };
  const read = await readSurvey({ library, claims: async () => [] });
  assert.deepEqual(read.increments.map((one) => [one.id, one.fixesTest]), [["marked", FLAKE], ["plain", undefined]]);
});

test("36.3 · a live holder is never pre-empted: a marked fix whose capability a live session holds, directly or on the list of an increment it holds, stays held back while it holds it, and goes first once it lets go", () => {
  const fix = flakeFix();
  const work = ordinary();
  const direct = pickPool(survey([work, fix], { claims: [live({ capability: HOOKS, session: "lane-1" })] }), { max: 9, now });
  assert.deepEqual(direct.picks, []);
  const why = Object.fromEntries(direct.skipped.map((skip) => [skip.id, skip.why]));
  assert.equal(why.increment_flakefix, `${HOOKS} held by live session lane-1`);
  const holder = increment("increment_holder", "x", { arc: "arc_h", capabilities: [HOOKS] });
  const through = pickPool(survey([work, fix, holder], { claims: [live({ increment: "increment_holder", session: "lane-2" })] }), { max: 9, now });
  assert.deepEqual(through.picks, []);
  assert.equal(through.skipped.find((skip) => skip.id === "increment_flakefix").why, `${HOOKS} held by live session lane-2 on the list of increment_holder`);
  const letGo = pickPool(survey([work, fix], { claims: [{ capability: HOOKS, session: "lane-1", holder: "gone", since: "2026-10-07T00:00:00Z" }] }), { max: 1, now });
  assert.deepEqual(letGo.picks.map((one) => one.id), ["increment_flakefix"]);
});

test("36.4 · a capability hopped to a fix, held by fix-for-<fix>, holds back every other increment needing it but not that fix, which the dispatcher starts; a hold by another fix's holder, or a second capability held by someone else, still holds the fix back", () => {
  const fix = flakeFix();
  const work = ordinary();
  const hopped = pickPool(survey([work, fix], { claims: [live({ capability: HOOKS, session: "fix-for-increment_flakefix" })] }), { max: 2, now });
  assert.deepEqual(hopped.picks.map((one) => one.id), ["increment_flakefix"]);
  assert.equal(hopped.skipped.find((skip) => skip.id === "increment_ordinary").why, `${HOOKS} held by live session fix-for-increment_flakefix`);
  const other = pickPool(survey([work, fix], { claims: [live({ capability: HOOKS, session: "fix-for-increment_other" })] }), { max: 2, now });
  assert.deepEqual(other.picks, []);
  const second = flakeFix({ capabilities: [HOOKS, "capability_two"] });
  const partly = pickPool(survey([second], { claims: [live({ capability: HOOKS, session: "fix-for-increment_flakefix" }), live({ capability: "capability_two", session: "lane-3" })] }), { max: 1, now });
  assert.deepEqual(partly.picks, []);
  assert.equal(partly.skipped[0].why, "capability_two held by live session lane-3");
});

const refusedBy = (under, at, extra = {}) => ({ capability: HOOKS, under, holder: "lane-gone", at, ...extra });
const queued = (id, extra = {}) => increment(id, "Queued work.", { arc: `arc_${id}`, capabilities: [], ...extra });
const idsOf = (picked) => picked.picks.map((one) => one.id);

test("36.8 · claimQueue lists the open increments needing a capability: marked fixes first, then those refused it by the time of their first refusal naming it, then the rest by arc priority and parked time; closed work, a parked arc's work and refusals of another capability add nothing", () => {
  assert.equal(typeof feed.claimQueue, "function", "feed.mjs exports claimQueue(survey, capability)");
  const work = survey([
    queued("rest_late", { capabilities: [HOOKS], priority: 2, parked: "2026-10-05T00:00:00Z" }),
    queued("rest_early", { capabilities: [HOOKS], priority: 2, parked: "2026-10-01T00:00:00Z" }),
    queued("rest_ranked", { capabilities: [HOOKS], priority: 1, parked: "2026-10-09T00:00:00Z" }),
    queued("refused_second", { priority: 1, parked: "2026-10-01T00:00:00Z" }),
    queued("refused_first", { priority: 9, parked: "2026-10-09T00:00:00Z" }),
    queued("refused_and_listed", { capabilities: [HOOKS], priority: 3 }),
    queued("tie_two", { priority: 1 }),
    queued("tie_one", { priority: 1 }),
    queued("fix", { fixesTest: FLAKE, priority: 9, parked: "2026-10-09T00:00:00Z", capabilities: [HOOKS] }),
    queued("closed", { capabilities: [HOOKS], status: "closed" }),
    queued("parked_arc", { capabilities: [HOOKS], arcState: "parked" }),
    queued("other_capability", { capabilities: ["capability_other"] }),
    queued("refused_other", { priority: 1 }),
  ], {
    refusals: [
      refusedBy("refused_second", "2026-10-07T01:00:00Z"),
      refusedBy("refused_first", "2026-10-07T02:00:00Z"),
      refusedBy("refused_first", "2026-10-07T00:10:00Z"),
      refusedBy("refused_and_listed", "2026-10-07T00:30:00Z"),
      refusedBy("tie_two", "2026-10-07T00:40:00Z", { seq: 2 }),
      refusedBy("tie_one", "2026-10-07T00:40:00Z", { seq: 1 }),
      refusedBy("closed", "2026-10-07T00:00:00Z"),
      refusedBy("parked_arc", "2026-10-07T00:00:00Z"),
      refusedBy("refused_other", "2026-10-06T00:00:00Z", { capability: "capability_other" }),
    ],
  });
  assert.deepEqual(feed.claimQueue(work, HOOKS), ["fix", "refused_first", "refused_and_listed", "tie_one", "tie_two", "refused_second", "rest_ranked", "rest_early", "rest_late"]);
  assert.deepEqual(feed.claimQueue(work, "capability_other"), ["refused_other", "other_capability"]);
  assert.deepEqual(feed.claimQueue(work, "capability_nobody"), []);
});

test("36.9 · with the capability free the dispatcher picks the head of its claim queue ahead of later-refused and never-refused ready work needing it, whatever their ranks or parked times, and skips the rest naming the capability and the increment that took it", () => {
  const work = survey([
    queued("never_refused", { capabilities: [HOOKS], priority: 1, parked: "2026-10-01T00:00:00Z" }),
    queued("refused_later", { priority: 1, parked: "2026-10-02T00:00:00Z" }),
    queued("head", { priority: 9, parked: "2026-10-09T00:00:00Z" }),
    queued("unrelated", { capabilities: ["capability_other"], priority: 4 }),
  ], { refusals: [refusedBy("refused_later", "2026-10-07T02:00:00Z"), refusedBy("head", "2026-10-07T01:00:00Z")] });
  assert.deepEqual(idsOf(pickPool(work, { max: 1, now })), ["head"]);
  const all = pickPool(work, { max: 9, now });
  assert.deepEqual(idsOf(all).sort(), ["head", "unrelated"]);
  assert.deepEqual(Object.fromEntries(all.skipped.map((skip) => [skip.id, skip.why])), {
    never_refused: `shares ${HOOKS} with head, started this round`,
    refused_later: `shares ${HOOKS} with head, started this round`,
  });
});

test("36.10 · a marked fix is picked ahead of refused work on one free capability, and with its claim gone and it closed the earliest-refused increment is picked next, not the better-ranked later-refused one", () => {
  const refusals = [refusedBy("refused_later", "2026-10-07T02:00:00Z"), refusedBy("refused_first", "2026-10-07T01:00:00Z")];
  const fix = queued("fix", { capabilities: [HOOKS], fixesTest: FLAKE, priority: 9, parked: "2026-10-09T00:00:00Z" });
  const first = () => queued("refused_first", { priority: 8, parked: "2026-10-08T00:00:00Z" });
  const later = () => queued("refused_later", { priority: 1, parked: "2026-10-01T00:00:00Z" });
  const before = pickPool(survey([later(), first(), fix], { refusals }), { max: 9, now });
  assert.deepEqual(idsOf(before), ["fix"]);
  assert.deepEqual(before.skipped.map((skip) => [skip.id, skip.why]).sort(), [
    ["refused_first", `shares ${HOOKS} with fix, started this round`], ["refused_later", `shares ${HOOKS} with fix, started this round`]]);
  const running = pickPool(survey([later(), first(), fix], { refusals, claims: [live({ capability: HOOKS, session: "fix-for-fix" })] }), { max: 9, now });
  assert.deepEqual(idsOf(running), ["fix"]);
  const held = pickPool(survey([later(), first(), { ...fix, status: "proposal" }], { refusals, claims: [live({ capability: HOOKS, session: "lane-fix" })] }), { max: 9, now });
  assert.deepEqual(idsOf(held), []);
  const after = pickPool(survey([later(), first(), { ...fix, status: "closed" }], { refusals }), { max: 1, now });
  assert.deepEqual(idsOf(after), ["refused_first"]);
});

test("36.11 · while a live session holds the capability every increment refused it is skipped and the holder is not pre-empted, the queue still lists them in refusal order, and once the holder lets go the earliest-refused one is picked", () => {
  const refusals = [refusedBy("refused_later", "2026-10-07T02:00:00Z"), refusedBy("refused_first", "2026-10-07T01:00:00Z")];
  const increments = () => [queued("refused_later", { priority: 1 }), queued("refused_first", { priority: 8 }), queued("holder", { capabilities: [HOOKS] })];
  const claims = [live({ capability: HOOKS, session: "lane-1" })];
  const held = pickPool(survey(increments().slice(0, 2), { refusals, claims }), { max: 9, now });
  assert.deepEqual(held.picks, []);
  assert.deepEqual(Object.fromEntries(held.skipped.map((skip) => [skip.id, skip.why])), {
    refused_later: `${HOOKS} refused its lane, held by live session lane-1`,
    refused_first: `${HOOKS} refused its lane, held by live session lane-1`,
  });
  assert.deepEqual(feed.claimQueue(survey(increments().slice(0, 2), { refusals, claims }), HOOKS), ["refused_first", "refused_later"]);
  const letGo = survey(increments().slice(0, 2), { refusals, claims: [{ capability: HOOKS, session: "lane-1", holder: "gone", since: "2026-10-07T00:00:00Z" }] });
  assert.deepEqual(idsOf(pickPool(letGo, { max: 1, now })), ["refused_first"]);
});

test("36.8 · refusalOf maps an activity-log claim-refused line to the refusal the survey carries: its capability, the increment it was under, its holder, the time of the line and its seq, and nothing else", () => {
  assert.equal(typeof feed.refusalOf, "function", "feed.mjs exports refusalOf(line)");
  const line = { kind: "claim-refused", capability: HOOKS, under: "increment_a", holder: "lane-gone", at: "2026-10-07T01:00:00Z", seq: 7, session: "lane-x", reason: "held", file: "a.mjs" };
  assert.deepEqual(feed.refusalOf(line), { capability: HOOKS, under: "increment_a", holder: "lane-gone", at: "2026-10-07T01:00:00Z", seq: 7 });
});

test("36.9 · the head of a capability's queue is its first ready member: with the earliest-refused increment not ready (it waits on other work), the dispatcher picks the later-refused one ahead of better-ranked never-refused work, and skips that work naming it", () => {
  const work = survey([
    queued("better", { capabilities: [HOOKS], priority: 1, parked: "2026-10-01T00:00:00Z" }),
    queued("later", { priority: 9, parked: "2026-10-09T00:00:00Z" }),
    queued("earliest", { priority: 5 }),
  ], {
    holds: { waits: { earliest: [{ on: "increment_elsewhere", reason: "r" }] }, heldOn: {} },
    refusals: [refusedBy("later", "2026-10-07T02:00:00Z"), refusedBy("earliest", "2026-10-07T01:00:00Z")],
  });
  const all = pickPool(work, { max: 9, now });
  assert.deepEqual(idsOf(all), ["later"]);
  assert.deepEqual(Object.fromEntries(all.skipped.map((skip) => [skip.id, skip.why])), {
    earliest: "waits on increment_elsewhere",
    better: `shares ${HOOKS} with later, started this round`,
  });
});
