import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardClaim } from "../agents/board-log.js";
import type { FieldsOf } from "@storytree/library";
import type { Hold, NoteWait } from "./work-reads.js";
import { arcState, incrementState, questionsBehind } from "./board-states.js";

const open: FieldsOf<"increment"> = { arc: "a", title: "Build", objective: "Build it", body: "Build it", status: "proposal" };
const held: BoardClaim = { increment: "i", session: "s", label: "Codex", reason: "building", since: "2026-09-27T00:00:00Z", holder: "idle" };
const waits: Hold[] = [{ on: "other", reason: "needs it", forGood: false }];

test("1.4 only a recorded landing or pull request makes a closed increment green; every other close keeps its reason, a withdrawal grey and a failed or unrecorded close red", () => {
  const closed = { ...open, status: "closed" as const };
  assert.deepEqual(incrementState(closed), { state: "not-completed", color: "red", progress: "not-completed", close: "unrecorded" });
  for (const disposition of ["landed", "failed", "withdrawn"] as const) {
    const outcome = { date: "2026-09-27", disposition, note: "why" };
    const reading = incrementState({ ...closed, outcome }, { heldOn: ["q"], waits, claim: held });
    assert.equal(reading.state, disposition === "landed" ? "landed" : "not-completed");
    assert.equal(reading.color, { landed: "green", failed: "red", withdrawn: "grey" }[disposition]);
    assert.equal(reading.close, disposition);
    assert.equal(incrementState({ ...closed, outcome: { ...outcome, pr: "42" } }).state, "landed");
  }
});

test("1.5 waiting on you precedes queued, held, open; a proposal waits on you only while your question holds it, and released active work stays in progress", () => {
  assert.equal(incrementState(open, { heldOn: ["q"], waits, claim: held }).state, "waiting-on-you");
  assert.equal(incrementState(open, { heldOn: [], waits, claim: held }).state, "queued");
  assert.equal(incrementState(open, { heldOn: [], waits: [], claim: held }).state, "held");
  assert.deepEqual(incrementState({ ...open, status: "active" }), { state: "open", color: "grey", progress: "in-progress" });
  const proposal = { ...open, status: "proposal" as const, parked: "2026-09-27" };
  assert.deepEqual(incrementState(proposal), { state: "open", color: "grey", progress: "planned" });
  assert.deepEqual(incrementState(proposal, { heldOn: ["q"] }), { state: "waiting-on-you", color: "yellow", progress: "planned" });
  assert.equal(incrementState(open, { waits }).color, "yellow");
});

test("1.5 a wait on work held on your question reads waiting on you and names the question, however many hops away", () => {
  const on = (id: string): Hold[] => [{ on: id, reason: "needs it", forGood: false }];
  const holds = { waits: { a: on("b"), b: on("c"), d: on("a"), x: on("y"), y: on("x"), free: on("open") }, heldOn: { c: ["q"] } };
  assert.deepEqual(questionsBehind("b", holds), ["q"]);
  assert.deepEqual(questionsBehind("a", holds), ["q"], "two hops from the question");
  assert.deepEqual(questionsBehind("d", holds), ["q"]);
  assert.deepEqual(questionsBehind("c", holds), [], "its own questions hold it directly");
  assert.deepEqual(questionsBehind("x", holds), [], "a loop ends");
  assert.deepEqual(questionsBehind("free", holds), []);
  assert.deepEqual(incrementState(open, { waits, behind: ["q"], claim: held }), { state: "waiting-on-you", color: "yellow", progress: "planned", behind: ["q"] });
  assert.deepEqual(incrementState(open, { waits, behind: [] }), { state: "queued", color: "yellow", progress: "planned" });
});

const owner: NoteWait = { releaser: "owner", note: "approve the spend", holds: true };
const event: NoteWait = { releaser: "event", note: "vendor ships the part", checkBack: "2999-01-01", holds: true };
const passed: NoteWait = { ...event, checkBack: "2020-01-01", holds: false };

test("1.5 a holding owner wait reads waiting on you, like a held question; a holding event wait reads queued, like a wait on work (ADR-0938); an owner wait on work that also waits on open work reads queued until that work lands", () => {
  assert.deepEqual(incrementState(open, { waitsFor: [owner] }), { state: "waiting-on-you", color: "yellow", progress: "planned" });
  assert.deepEqual(incrementState(open, { waitsFor: [event] }), { state: "queued", color: "yellow", progress: "planned" });
  assert.deepEqual(incrementState({ ...open, status: "active" }, { waitsFor: [event] }), { state: "queued", color: "yellow", progress: "in-progress" });
  assert.equal(incrementState(open, { waitsFor: [event, owner] }).state, "waiting-on-you", "an owner wait outranks an event wait");
  assert.equal(incrementState(open, { waitsFor: [event], heldOn: ["q"] }).state, "waiting-on-you", "a question still outranks queued");
  assert.equal(incrementState(open, { waitsFor: [owner], waits }).state, "queued", "an owner step behind open work waits on that work first");
  assert.equal(incrementState(open, { waitsFor: [owner], waits, heldOn: ["q"] }).state, "waiting-on-you", "a question still holds it on you");
  assert.deepEqual(incrementState(open, { waitsFor: [owner], waits, behind: ["q"] }), { state: "waiting-on-you", color: "yellow", progress: "planned", behind: ["q"] }, "work behind your question still reads waiting on you");
  assert.equal(incrementState(open, { waitsFor: [event], claim: held }).state, "queued", "a note wait outranks held");
  assert.equal(incrementState(open, { waitsFor: [] }).state, "open");
});

test("1.5 an event wait whose check-back has passed no longer holds the increment, and the reading says so", () => {
  assert.deepEqual(incrementState(open, { waitsFor: [passed] }), { state: "open", color: "grey", progress: "planned", checkBackPassed: true });
  assert.deepEqual(incrementState(open, { waitsFor: [passed], claim: held }), { state: "held", color: "grey", progress: "planned", checkBackPassed: true });
  assert.deepEqual(incrementState(open, { waitsFor: [passed], waits }), { state: "queued", color: "yellow", progress: "planned", checkBackPassed: true }, "other holds still hold it");
  assert.deepEqual(incrementState(open, { waitsFor: [owner, passed] }), { state: "waiting-on-you", color: "yellow", progress: "planned", checkBackPassed: true });
  assert.equal("checkBackPassed" in incrementState(open, { waitsFor: [owner, event] }), false, "a wait still holding is not a passed check-back");
});

test("1.5 an unclaimed increment listing a capability another live increment holds reads blocked by that increment; its own claim or a wait outranks it (ADR-0949 D3)", () => {
  assert.deepEqual(incrementState(open, { blockedBy: "other" }), { state: "blocked", color: "yellow", progress: "planned", blockedBy: "other" });
  assert.equal(incrementState(open, { blockedBy: "other", claim: held }).state, "held");
  assert.equal(incrementState(open, { blockedBy: "other", waits }).state, "queued");
  assert.equal(arcState("active", { increments: [incrementState(open, { blockedBy: "other" })] }), "queued", "an arc whose only open work is blocked has nothing to take");
});

test("1.6 a lane held only by note waits reads queued; a free increment beside them reads ready", () => {
  const reading = (waitsFor: NoteWait[]) => incrementState(open, { waitsFor });
  assert.equal(arcState("active", { increments: [reading([owner]), reading([event])] }), "queued");
  assert.equal(arcState("active", { increments: [reading([owner]), reading([passed])] }), "ready", "a passed check-back leaves the work free to take");
});

test("1.6 the arc reads closed/parked, waiting, blocked, queued, in progress, ready, idle, quiet in that order", () => {
  const all = { openQuestions: 1, waits, claims: [held, { ...held, holder: "live" as const }] };
  assert.equal(arcState("closed", all), "closed");
  assert.equal(arcState("parked", all), "parked");
  assert.equal(arcState("active", all), "waiting");
  assert.equal(arcState("active", { ...all, openQuestions: 0 }), "blocked");
  assert.equal(arcState("active", { claims: all.claims }), "in-progress");
  assert.equal(arcState("active", { claims: [held] }), "idle");
  assert.equal(arcState("active"), "quiet");
});

test("1.6 the arc rolls up its open increments: every one held reads queued, any free and unclaimed reads ready", () => {
  const reading = (facts: Parameters<typeof incrementState>[1]) => incrementState(open, facts);
  const queued = reading({ waits }), ownerHeld = reading({ heldOn: ["q"] }), free = reading({}), claimed = reading({ claim: held });
  const landed = incrementState({ ...open, status: "closed", outcome: { date: "2026-09-27", disposition: "landed" } });
  assert.equal(arcState("active", { increments: [landed, queued, ownerHeld] }), "queued");
  assert.equal(arcState("active", { increments: [queued], claims: [{ ...held, holder: "live" }] }), "queued", "queued sorts above in progress");
  assert.equal(arcState("active", { increments: [queued], waits }), "blocked");
  assert.equal(arcState("active", { increments: [queued], openQuestions: 1 }), "waiting");
  assert.equal(arcState("active", { increments: [queued, free, free] }), "ready");
  assert.equal(arcState("active", { increments: [free, claimed], claims: [{ ...held, holder: "live" }] }), "in-progress");
  assert.equal(arcState("active", { increments: [landed] }), "quiet", "nothing open is not work to take");
});

test("1.6 an idle claim does not hide free work: free work reads ready beside it, a live holder still reads in progress, nothing free still reads idle (ADR-0938 D3)", () => {
  const free = incrementState(open), claimed = incrementState(open, { claim: held });
  assert.equal(arcState("active", { increments: [free, claimed], claims: [held] }), "ready", "an idle claim leaves the free increment to take");
  assert.equal(arcState("active", { increments: [free, claimed], claims: [{ ...held, holder: "live" }] }), "in-progress", "a live holder still outranks free work");
  assert.equal(arcState("active", { increments: [claimed], claims: [held] }), "idle", "only idle-claimed work and nothing free reads idle");
  assert.equal(arcState("active", { increments: [incrementState(open, { waits })], claims: [held] }), "queued", "queued still outranks idle");
});

test("1.7 an increment whose handed-over pull request is in CI reads in CI, before the watcher's event wait would read it queued; its arc reads in progress", () => {
  const active = { ...open, status: "active" as const };
  const merging: NoteWait = { releaser: "event", note: "PR #12 merges", checkBack: "2999-01-01", holds: true };
  const handedOver: BoardClaim = { ...held, session: "pull-request-12", holder: "live" };
  assert.equal(incrementState(active, { waitsFor: [merging], claim: handedOver }).state, "queued", "out of CI, the watcher's wait reads queued");
  const inCi = incrementState(active, { waitsFor: [merging], claim: handedOver, inCi: true });
  assert.deepEqual(inCi, { state: "in-ci", color: "grey", progress: "in-progress" });
  assert.equal(incrementState(active, { heldOn: ["q"], inCi: true }).state, "waiting-on-you", "your question still comes first");
  assert.equal(arcState("active", { increments: [inCi] }), "in-progress", "with no claim read beside it");
});
