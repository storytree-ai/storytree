import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { describe, test } from "node:test";

import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { mounted, type DoorWords } from "../../door/commands/verbs.js";
import { connect as connectLibrary } from "../../index.js";
import { later, missingNode, smallPlan, UNCHECKED, withHealth } from "../../map/health/testing/health-record.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";
import { BACKENDS } from "./testing/work-in-flight.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("5.1 a plan's arc is carried by the annotated tree and, having no health of its own, reads reported: not-checked, verified: not-checked with no history", () => withLibrary(backend, async ({ health, work, flight, transactions }) => {
    const { story } = await smallPlan(work);
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const before = await transactions.history();

    const tree = await work.projectTree();
    assert.deepEqual(tree.arcs, [{ id: arc.id, title: "Launch v1", stories: [story.id] }], "control: the arc");
    assert.deepEqual(await health.annotate(tree), { ...withHealth(tree, () => UNCHECKED), unverified: true });
    assert.deepEqual(await health.annotate(), { ...withHealth(tree, () => UNCHECKED), unverified: true });
    assert.deepEqual(await health.health(arc.id), UNCHECKED);
    assert.deepEqual(await health.healthHistory(arc.id), []);
    assert.deepEqual(await transactions.history(), before, "reading health writes nothing");
  }));

  test("5.5 a health entry for an arc, which is no contract, is refused with nothing written", () => withLibrary(backend, async ({ health, work, flight, transactions }) => {
    const { story } = await smallPlan(work);
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const before = await transactions.history();

    await assert.rejects(health.reportHealth(arc.id, "passing", { by: "agent" }), missingNode(arc.id, "arc"), "reportHealth");
    await assert.rejects(health.recordVerified(arc.id, "failing", { by: "storytree" }), missingNode(arc.id, "arc"), "recordVerified");
    assert.deepEqual(await transactions.history(), before, "neither wrote anything");
  }));

  test("5.9 the health worklist lists each capability not healthy with its reason and since when, oldest first, leaving off one an open increment lists among its capabilities", () => withLibrary(backend, async ({ health, work, flight }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const untested = await work.addCapability({ title: "Thank-you page", story: story.id });
    const failing = await work.addCapability({ title: "Email form", story: story.id });
    const check = await work.addContract({ title: "2.1 · Rejects a bad email", capability: failing.id });
    await later();
    const proposed = await work.addCapability({ title: "Password rules", story: story.id });
    const healthy = await work.addCapability({ title: "Sign-up button", story: story.id });
    const shown = await work.addContract({ title: "4.1 · Shows the button", capability: healthy.id });
    await later();
    const routed = await work.addCapability({ title: "Welcome email", story: story.id });
    for (const built of [untested, failing, healthy, routed]) await work.setProposed(built.id, false);
    await health.recordVerified(shown.id, "passing");
    await later();
    const failed = await health.recordVerified(check.id, "failing");
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const fix = await flight.addIncrement({ arc: arc.id, title: "Send the welcome email", objective: "Test it", body: "Red then green", capabilities: [routed.id] });

    const listed = await health.worklist();
    assert.deepEqual(listed.map(({ capability, title, story: of, status, why, since }) => ({ capability, title, story: of, status, reason: why.reason, mover: why.mover, since })), [
      { capability: untested.id, title: "1 · Thank-you page", story: story.id, status: "untested", reason: "no test names it", mover: "agent", since: untested.createdAt },
      { capability: proposed.id, title: "3 · Password rules", story: story.id, status: "proposed", reason: "not built", mover: "agent", since: proposed.createdAt },
      { capability: failing.id, title: "2 · Email form", story: story.id, status: "unhealthy", reason: "failing", mover: "agent", since: failed.at },
    ], "oldest first by since: a recorded reason's time, else the capability's own; the healthy one and the routed one left off");
    assert.deepEqual(listed[2]!.why.contracts, [check.id]);

    await flight.closeIncrement(fix.id, { disposition: "landed", pr: "1" });
    assert.deepEqual((await health.worklist()).map(({ capability }) => capability), [untested.id, proposed.id, routed.id, failing.id], "its route closed, it is offered again");
  }));

  test("5.13 a capability not proven carries the arcs that park it in the annotated tree; a healthy or unhealthy one, or one not parked, carries none (ADR-0992)", () => withLibrary(backend, async ({ health, work }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    const other = await work.addCapability({ title: "Elsewhere", story: capability.fields.story });
    const parked = new Map([[capability.id, { parkedOn: [{ arc: "arc-1", title: "Shelved" }] }]]);
    const parkedOf = async (id: string) => (await health.annotate(undefined, parked)).stories[0]!.capabilities.find((one) => one.id === id)!.parkedOn;
    assert.deepEqual(await parkedOf(capability.id), [{ arc: "arc-1", title: "Shelved" }], "proposed and parked");
    assert.equal(await parkedOf(other.id), undefined, "not parked");
    assert.equal((await health.annotate()).stories[0]!.capabilities.find((one) => one.id === capability.id)!.parkedOn, undefined, "nothing parked is given");
    await work.setProposed(capability.id, false);
    await health.recordVerified(contract.id, "failing");
    assert.equal(await parkedOf(capability.id), undefined, "red stays red on a parked arc");
    await health.recordVerified(contract.id, "passing");
    assert.deepEqual(await parkedOf(capability.id), [{ arc: "arc-1", title: "Shelved" }], "untested and parked");
    await health.recordVerified(sibling.id, "passing");
    assert.equal(await parkedOf(capability.id), undefined, "green is unchanged");
  }));

  test("5.30 a capability a settled owner question records its answer leaves unbuilt is routed by that question: off the health worklist while the question stands", () => withLibrary(backend, async ({ health, work, flight }) => {
    const { capability } = await smallPlan(work);
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state" });
    const question = await flight.raiseQuestion({ arc: arc.id, title: "Build social sign-in?", stakes: "Sign-in", statement: "Build it now?", context: "It is retired", options: "A. Build it. B. Leave it unbuilt." });
    const offered = async (): Promise<boolean> => (await health.worklist()).some((item) => item.capability === capability.id);
    assert.equal(await offered(), true, "not built, and nothing routes it");

    await flight.settleQuestion(question.id, { answer: "Just leave it as unbuilt" });
    assert.equal(await offered(), true, "settled without recording what it leaves unbuilt, it routes nothing");
    await flight.editQuestion(question.id, { unbuilt: [capability.id] });
    assert.equal(await offered(), false, "its answer leaves it unbuilt, so the question routes it");

    await flight.retireQuestion(question.id, "Asked in error");
    assert.equal(await offered(), true, "the question gone, it is offered again");
  }));
});

test("5.44 [postgres] a contract added to a healthy capability by a session holding its increment on a branch is in the live plan at once: the capability is not healthy, its reason naming that contract, until the contract is verified passing", async () => {
  const name = uniqueProjectName();
  const storytree = await connectLibrary({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(name);
    const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const story = await library.addStory({ title: "Visitor can sign up" });
    const increment = await library.addIncrement({ arc: arc.id, title: "Promise more", objective: "Add a contract", body: "Red then green" });
    await library.advanceIncrement(increment.id, "active");
    const context: LibraryVerbContext = {
      library, project: name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
      claims: async () => [{ session: "lane", increment: increment.id, since: "2026-12-29T08:00:00.000Z", branch: "claude/promise-more", holder: "live" }],
      testedNumbers: async () => ({ tested: [], untested: [] }),
    };
    const read = async (id: string) => {
      const { status, why, contracts } = (await library.projectTree()).stories[0]!.capabilities.find((each) => each.id === id)!;
      return { word: why === undefined ? { status } : { status, reason: why.reason, contracts: why.contracts }, planned: contracts.map((each) => each.id) };
    };

    for (const flag of ["off", "on"] as const) {
      const form = await library.addCapability({ title: `Email form, flag ${flag}`, story: story.id });
      if (flag === "off") await library.setProposed(form.id, false);
      const first = await library.addContract({ title: "Rejects a bad email", capability: form.id });
      await library.recordVerified(first.id, "passing");
      assert.deepEqual(await read(form.id), { word: { status: "healthy" }, planned: [first.id] }, `flag ${flag}: healthy before the new contract`);

      const made = await create.act({ "<kind>": "contract", "<fields>": { capability: form.id, title: "Refuses a blank address" } }, context, words);
      const added = /^Wrote contract (contract_[0-9a-f]{12})\b/.exec(made.text)?.[1];
      assert.ok(added !== undefined, `the contract is written, not left waiting: ${made.text}`);
      assert.equal(((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending, undefined, "nothing waits on the increment");
      const notHealthy = flag === "on" ? { status: "proposed", reason: "not built", contracts: [added] } : { status: "untested", reason: "no test names it", contracts: [added] };
      assert.deepEqual(await read(form.id), { word: notHealthy, planned: [first.id, added] }, `flag ${flag}: not healthy at once, naming the new contract`);
      await library.reportHealth(added, "passing");
      assert.deepEqual((await read(form.id)).word, notHealthy, `flag ${flag}: a reported pass does not make it healthy`);

      await library.recordVerified(added, "passing");
      assert.deepEqual((await read(form.id)).word, { status: "healthy" }, `flag ${flag}: healthy again once the new contract is verified passing`);
    }
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
