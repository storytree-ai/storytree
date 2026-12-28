import assert from "node:assert/strict";
import { test } from "node:test";

import { pickPool } from "./feed.mjs";

const at = Date.parse("2026-12-15T12:00:00Z");
const HOOKS = "capability_hooks";
const LIBRARY = "capability_library";
const RED = "3.3 · the hook refuses an edit outside the claimed capability";
const OTHER = "4.1 · the queue starts a fix session";

const open = (id, extra = {}) => ({ id, arc: "arc_a", arcState: "active", title: id, status: "proposal", parked: "2026-12-01T00:00:00Z", capabilities: [], ...extra });
const claim = (session, extra) => ({ session, holder: "live", since: "2026-12-15T10:00:00Z", ...extra });
const world = (increments, claims, extra = {}) => ({ arcs: [{ id: "arc_a", state: "active" }], increments, holds: { waits: {}, heldOn: {} }, claims, refusals: [], ...extra });
const red = (...tests) => ({ tests, at: "2026-12-15T11:00:00.000Z" });

async function chains() {
  return import("./claim-chains.mjs");
}

function look(records, found, overrides = {}) {
  const hops = [], wakes = [], saved = [], lines = [];
  const options = {
    watched: records, survey: async () => found,
    hop: async (one) => { hops.push(one); },
    wake: async (one) => { wakes.push(one); return "started"; },
    save: async (record) => { saved.push(structuredClone(record)); },
    dated: (line) => lines.push(line), now: () => at, ...overrides,
  };
  return { hops, wakes, saved, lines, run: async () => (await chains()).watchHops(options) };
}

test("36.5 · a look hands a handed-over pull request's claim, red on test X, to the one open investigation marked for X that it holds back, by hop, naming the pull request, the capability, the fix and the test", async () => {
  const record = { pr: 1509, increment: "increment_pr", red: red(RED) };
  const found = world([open("increment_pr", { capabilities: [HOOKS] }), open("increment_fix", { capabilities: [HOOKS], fixesTest: RED })], [claim("pull-request-1509", { capability: HOOKS })]);
  const { hops, wakes, lines, run } = look([record], found);
  await run();
  assert.equal(hops.length, 1, JSON.stringify(hops));
  assert.ok(lines.some((line) => /PR #1509/.test(line) && line.includes(HOOKS) && line.includes("increment_fix")), `the hop is said in the log: ${lines.join(" | ")}`);
  assert.deepEqual({ ...hops[0], reason: typeof hops[0].reason }, { pr: 1509, capability: HOOKS, fix: "increment_fix", test: RED, reason: "string" });
  assert.notEqual(hops[0].reason, "");
  assert.deepEqual(wakes, []);
});

test("36.5 · one look hops each capability to its own fix; a fix for a test the pull request is not red on, an unmarked increment, a pull request not red, a claim of another pull request and one of a live lane are not hopped", async () => {
  const found = world([
    open("increment_pr1", { capabilities: [HOOKS, LIBRARY] }),
    open("fix_hooks", { capabilities: [HOOKS], fixesTest: RED }),
    open("fix_library", { capabilities: [LIBRARY], fixesTest: OTHER }),
    open("fix_not_red", { capabilities: ["capability_a"], fixesTest: "9.9 · not red here" }),
    open("unmarked", { capabilities: ["capability_a"], title: `Investigate ${RED}`, body: `Fixes ${RED}` }),
    open("fix_other_pr", { capabilities: ["capability_b"], fixesTest: RED }),
    open("fix_lane", { capabilities: ["capability_c"], fixesTest: RED }),
    open("fix_calm", { capabilities: ["capability_d"], fixesTest: RED }),
  ], [
    claim("pull-request-1", { capability: HOOKS }), claim("pull-request-1", { capability: LIBRARY }), claim("pull-request-1", { capability: "capability_a" }),
    claim("pull-request-2", { capability: "capability_b" }), claim("lane-x", { capability: "capability_c" }), claim("pull-request-3", { capability: "capability_d" }),
  ]);
  const records = [{ pr: 1, increment: "increment_pr1", red: red(RED, OTHER) }, { pr: 2, increment: "increment_pr2" }, { pr: 3, increment: "increment_pr3", red: red(OTHER) }];
  const { hops, wakes, run } = look(records, found);
  await run();
  assert.deepEqual(hops.map((one) => [one.pr, one.capability, one.fix, one.test]).sort(), [
    [1, HOOKS, "fix_hooks", RED], [1, LIBRARY, "fix_library", OTHER],
  ].sort());
  assert.deepEqual(wakes, []);
});

test("36.5 · a refused hop is said in the watcher's log, not thrown, and the look goes on to the other hops", async () => {
  const found = world([
    open("increment_pr1", { capabilities: [HOOKS, LIBRARY] }), open("fix_hooks", { capabilities: [HOOKS], fixesTest: RED }), open("fix_library", { capabilities: [LIBRARY], fixesTest: RED }),
  ], [claim("pull-request-1", { capability: HOOKS }), claim("pull-request-1", { capability: LIBRARY })]);
  const tried = [];
  const { lines, run } = look([{ pr: 1, increment: "increment_pr1", red: red(RED) }], found, {
    hop: async (one) => { tried.push(one.capability); if (one.capability === HOOKS) throw new Error("the cap of hops is reached\nsecond line"); },
  });
  await run();
  assert.deepEqual(tried.sort(), [HOOKS, LIBRARY].sort());
  assert.ok(lines.some((line) => /PR #1/.test(line) && /fix_hooks/.test(line) && /the cap of hops is reached/.test(line) && !/second line/.test(line)), lines.join("\n"));
});

test("36.6 · two marked fixes contending for one pull request's claim, each for a test it is red on, are not hopped and wake the session manager once per spell, naming both, across repeated looks; a new spell wakes again", async () => {
  const contending = world([
    open("increment_pr1", { capabilities: [HOOKS] }), open("fix_one", { capabilities: [HOOKS], fixesTest: RED }), open("fix_two", { capabilities: [HOOKS], fixesTest: OTHER }),
  ], [claim("pull-request-1", { capability: HOOKS })]);
  const record = { pr: 1, increment: "increment_pr1", red: red(RED, OTHER) };
  let found = contending;
  const { hops, wakes, saved, run } = look([record], contending, { survey: async () => found });
  for (let n = 0; n < 3; n++) await run();
  assert.deepEqual(hops, []);
  assert.equal(wakes.length, 1, "one wake for the spell");
  assert.ok(["fix_one", "fix_two", HOOKS].every((name) => JSON.stringify(wakes[0]).includes(name)), JSON.stringify(wakes[0]));
  assert.deepEqual(Object.keys(record.contention ?? {}), [HOOKS], "the spell is kept on the record, by capability");
  assert.deepEqual(Object.keys(saved.at(-1).contention ?? {}), [HOOKS], "and saved with it");

  found = world([open("increment_pr1", { capabilities: [HOOKS] }), open("fix_one", { capabilities: [HOOKS], fixesTest: RED })], [claim("pull-request-1", { capability: HOOKS })]);
  await run();
  assert.equal(hops.length, 1, "with one fix left it is hopped");
  assert.equal(wakes.length, 1);
  assert.equal(record.contention, undefined, "the cleared spell is forgotten");
  assert.equal(saved.at(-1).contention, undefined, "and saved forgotten");

  found = contending;
  await run();
  assert.equal(wakes.length, 2, "a new spell wakes again");
  assert.deepEqual(hops.map((one) => one.fix), ["fix_one"]);
});

test("36.6 · a chain that cycles back to the pull request's own increment is not hopped and wakes the manager once: the fix also needs a capability held by a second pull request whose increment waits on the first pull request's claim", async () => {
  const found = world([
    open("increment_pr1", { capabilities: [HOOKS] }),
    open("increment_pr2", { capabilities: [LIBRARY, HOOKS] }),
    open("fix_one", { capabilities: [HOOKS, LIBRARY], fixesTest: RED }),
  ], [claim("pull-request-1", { capability: HOOKS }), claim("pull-request-2", { capability: LIBRARY })]);
  const records = [{ pr: 1, increment: "increment_pr1", red: red(RED) }, { pr: 2, increment: "increment_pr2" }];
  const { hops, wakes, run } = look(records, found);
  for (let n = 0; n < 3; n++) await run();
  assert.deepEqual(hops, []);
  assert.equal(wakes.length, 1);
  assert.ok(JSON.stringify(wakes[0]).includes("fix_one"), JSON.stringify(wakes[0]));
});

test("36.6 · an ordinary blocked queue, with no marked fix in it, makes no hop and wakes nothing new", async () => {
  const found = world([open("increment_pr1", { capabilities: [HOOKS] }), open("waiting_a", { capabilities: [HOOKS] }), open("waiting_b", { capabilities: [HOOKS], title: `Investigate ${RED}` })],
    [claim("pull-request-1", { capability: HOOKS })]);
  const { hops, wakes, run } = look([{ pr: 1, increment: "increment_pr1", red: red(RED) }], found);
  await run();
  await run();
  assert.deepEqual(hops, []);
  assert.deepEqual(wakes, []);
});

test("36.7 · replayed on the PR #1509 shape (Hooks held for PR #1509 red on test 3.3, its investigation marked for 3.3 and listing Hooks), one look hops Hooks to the fix and the next dispatcher pick starts it ahead of higher-ranked work on Hooks", async () => {
  const claims = [claim("pull-request-1509", { capability: HOOKS })];
  const found = world([
    open("increment_pr1509", { capabilities: [HOOKS] }),
    open("increment_hooks_work", { capabilities: [HOOKS], priority: 1, parked: "2026-11-01T00:00:00Z" }),
    open("increment_investigate_33", { capabilities: [HOOKS], priority: 7, fixesTest: RED, title: "Investigate test 3.3" }),
  ], claims);
  assert.deepEqual(pickPool(found, { max: 2, now: at }).picks, [], "before the look the pull request holds Hooks and nothing starts");
  const hops = [];
  const hop = async ({ capability, fix }) => {
    hops.push({ capability, fix });
    found.claims = [claim(`fix-for-${fix}`, { capability })];
  };
  const { wakes, run } = look([{ pr: 1509, increment: "increment_pr1509", red: red(RED) }], found, { hop });
  await run();
  assert.deepEqual(hops, [{ capability: HOOKS, fix: "increment_investigate_33" }]);
  assert.deepEqual(wakes, []);
  const { picks, skipped } = pickPool(found, { max: 2, now: at });
  assert.deepEqual(picks.map((one) => one.id), ["increment_investigate_33"]);
  assert.match(skipped.find((one) => one.id === "increment_hooks_work").why, /fix-for-increment_investigate_33/);
});

test("36.5 · a holder's claimed increment, not only a watched pull request's, leads a chain back: the fix also needs a capability held by a live lane whose claimed increment waits on the pull request's claim, so it is not hopped and the manager is woken once", async () => {
  const found = world([
    open("increment_pr1", { capabilities: [HOOKS] }),
    open("increment_lane", { capabilities: [HOOKS] }),
    open("fix_one", { capabilities: [HOOKS, LIBRARY], fixesTest: RED }),
  ], [claim("pull-request-1", { capability: HOOKS }), claim("lane-x", { capability: LIBRARY }), claim("lane-x", { increment: "increment_lane" })]);
  const { hops, wakes, run } = look([{ pr: 1, increment: "increment_pr1", red: red(RED) }], found);
  for (let n = 0; n < 3; n++) await run();
  assert.deepEqual(hops, []);
  assert.equal(wakes.length, 1);
});

test("36.5 · each pull request's chain is read in its own project: another project's claim of the same pull request number, and its marked fix, are never hopped from this one's record", async () => {
  const RED_A = "3.3 · the alpha test", RED_B = "4.1 · the beta test";
  const inProject = (project, one) => ({ ...one, project });
  const found = world([
    inProject("alpha", open("increment_a", { capabilities: [] })), inProject("beta", open("increment_b", { capabilities: [] })),
    inProject("alpha", open("fix_alpha_for_b", { capabilities: ["capability_a"], fixesTest: RED_B })),
    inProject("beta", open("fix_beta_for_a", { capabilities: ["capability_b"], fixesTest: RED_A })),
    inProject("alpha", open("fix_alpha_ok", { capabilities: ["capability_a2"], fixesTest: RED_A })),
  ], [
    inProject("alpha", claim("pull-request-1", { capability: "capability_a" })), inProject("alpha", claim("pull-request-1", { capability: "capability_a2" })),
    inProject("beta", claim("pull-request-1", { capability: "capability_b" })),
  ]);
  const records = [{ pr: 1, increment: "increment_a", red: red(RED_A) }, { pr: 1, increment: "increment_b", red: red(RED_B) }];
  const { hops, run } = look(records, found);
  await run();
  assert.deepEqual(hops.map((one) => [one.pr, one.capability, one.fix, one.test]), [[1, "capability_a2", "fix_alpha_ok", RED_A]]);
});

test("36.5 · the red a look keeps on a record: set and reported changed when the failing tests are new or differ, reported unchanged when they are the same, cleared and reported changed once the pull request is not red, unchanged when there was none", async () => {
  const { noteRed } = await import("./claim-chains.mjs");
  const record = { pr: 1 };
  const clock = () => at;
  assert.equal(noteRed(record, { state: "red", failures: { tests: [RED] } }, clock), true);
  assert.deepEqual(record.red, { tests: [RED], at: new Date(at).toISOString() });
  assert.equal(noteRed(record, { state: "red", failures: { tests: [RED] } }, clock), false);
  assert.equal(noteRed(record, { state: "red", failures: { tests: [RED, OTHER] } }, clock), true);
  assert.deepEqual(record.red.tests, [RED, OTHER]);
  assert.equal(noteRed(record, { state: "red" }, clock), false, "a red naming no tests leaves what is kept");
  assert.equal(noteRed(record, { state: "pending" }, clock), true);
  assert.equal(record.red, undefined);
  assert.equal(noteRed(record, { state: "pending" }, clock), false);
});

test("36.6 · a fix also waiting on another pull request's capability is still hopped when that pull request's own increment does not wait on this pull request's claim: no cycle, no wake", async () => {
  const found = world([
    open("increment_pr1", { capabilities: [HOOKS] }),
    open("increment_pr2", { capabilities: [LIBRARY] }),
    open("fix_one", { capabilities: [HOOKS, LIBRARY], fixesTest: RED }),
  ], [claim("pull-request-1", { capability: HOOKS }), claim("pull-request-2", { capability: LIBRARY })]);
  const records = [{ pr: 1, increment: "increment_pr1", red: red(RED) }, { pr: 2, increment: "increment_pr2" }];
  const { hops, wakes, run } = look(records, found);
  await run();
  assert.deepEqual(hops.map((one) => [one.pr, one.capability, one.fix, one.test]), [[1, HOOKS, "fix_one", RED]]);
  assert.deepEqual(wakes, []);
});
