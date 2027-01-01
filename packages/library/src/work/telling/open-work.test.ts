import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { later, smallPlan } from "../../map/health/testing/health-record.js";
import { BACKENDS } from "../in-flight/testing/work-in-flight.js";
import { withLibrary } from "../../testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("32.4 each capability in the annotated tree carries the open increments naming it, the active ones first, then the rest in parked order; one no open increment names carries none (ADR-1253 D1)", () => withLibrary(backend, async ({ health, work, flight }) => {
    const { story, capability } = await smallPlan(work);
    const other = await work.addCapability({ title: "Elsewhere", story: story.id });
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const add = async (title: string, capabilities: string[]) => {
      const increment = await flight.addIncrement({ arc: arc.id, title, objective: "Test it", body: "Red then green" });
      await flight.editIncrement(increment.id, { capabilities });
      await later();
      return increment;
    };
    const first = await add("First parked", [capability.id]);
    const second = await add("Second parked", [capability.id, other.id]);
    const started = await add("Started last", [capability.id]);
    const landed = await add("Already landed", [capability.id]);
    await flight.advanceIncrement(started.id, "active");
    await flight.closeIncrement(landed.id, { disposition: "landed", pr: "1" });
    const openOf = async (id: string) => (await health.annotate()).stories[0]!.capabilities.find((one) => one.id === id)!.openWork;
    assert.deepEqual(await openOf(capability.id), [
      { increment: started.id, title: "Started last", active: true },
      { increment: first.id, title: "First parked" },
      { increment: second.id, title: "Second parked" },
    ], "the active one first, then parked order; the closed one left off");
    assert.deepEqual(await openOf(other.id), [{ increment: second.id, title: "Second parked" }]);
    await flight.closeIncrement(second.id, { disposition: "withdrawn", note: "Not needed" });
    assert.equal(await openOf(other.id), undefined, "no open increment names it");
  }));

  test("32.7 a capability one of whose contracts an open increment links carries that increment among its open work, as one the increment names does, once and in the same order", () => withLibrary(backend, async ({ health, work, flight }) => {
    const { story, capability, contract, sibling } = await smallPlan(work);
    const other = await work.addCapability({ title: "Elsewhere", story: story.id });
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const add = async (title: string, edit: { capabilities?: string[]; links?: string[] }) => {
      const increment = await flight.addIncrement({ arc: arc.id, title, objective: "Test it", body: "Red then green" });
      await flight.editIncrement(increment.id, edit);
      await later();
      return increment;
    };
    const linking = await add("Links a contract", { links: [contract.id, sibling.id] });
    const both = await add("Names it and links", { capabilities: [capability.id], links: [contract.id] });
    const started = await add("Started, links it", { links: [sibling.id] });
    await flight.advanceIncrement(started.id, "active");
    const openOf = async (id: string) => (await health.annotate()).stories[0]!.capabilities.find((one) => one.id === id)!.openWork;
    assert.deepEqual(await openOf(capability.id), [
      { increment: started.id, title: "Started, links it", active: true },
      { increment: linking.id, title: "Links a contract" },
      { increment: both.id, title: "Names it and links" },
    ], "linked as named: the active one first, then parked order, each once");
    assert.equal(await openOf(other.id), undefined, "no open increment names it or links its contracts");
    await flight.closeIncrement(started.id, { disposition: "withdrawn", note: "Not needed" });
    assert.deepEqual((await openOf(capability.id))!.map(({ increment }) => increment), [linking.id, both.id], "a closed one is left off");
  }));

  test("32.8 the open increment that moves a capability, its first, says what still holds it: the work it waits on, by title and whether that is under way or ready to take, a claim, a question, or a wait for the owner or an event; the increments behind it say nothing", () => withLibrary(backend, async ({ health, work, flight }) => {
    const { story } = await smallPlan(work);
    const harness = await work.addCapability({ title: "Test harness", story: story.id });
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const leads = new Map<string, string[]>();
    const add = async (title: string, extra: { heldOn?: string[]; arc?: string } = {}, capabilities?: string[]) => {
      const increment = await flight.addIncrement({ arc: extra.arc ?? arc.id, title, objective: "Test it", body: "Red then green", ...(extra.heldOn === undefined ? {} : { heldOn: extra.heldOn }) });
      const named = capabilities ?? [(await work.addCapability({ title: `${title} capability`, story: story.id })).id];
      await flight.editIncrement(increment.id, { capabilities: named });
      leads.set(increment.id, named);
      await later();
      return increment;
    };
    const oracle = await add("Test harness and DB oracle", {}, [harness.id]);
    const task = await add("Task 1");
    await flight.addWait(task.id, oracle.id, "needs the harness");
    const question = await flight.raiseQuestion({ arc: arc.id, title: "Copy?", stakes: "Blocks the form", statement: "Which words?", context: "None yet", options: "Short or long" });
    const held = await add("Held task", { heldOn: [question.id] });
    const owner = await add("Owner task");
    await flight.addWaitFor(owner.id, { releaser: "owner", note: "sign in to the store", why: "the build is published" });
    const free = await add("Free task");
    const claimed = await add("Claim task");
    await flight.addWait(claimed.id, harness.id, "waits on its claim");
    const mail = await flight.createArc({ title: "Mail", intent: "An intent", endState: "An end state", stories: [story.id] });
    const after = await flight.createArc({ title: "After mail", intent: "An intent", endState: "An end state", stories: [story.id] });
    await flight.addWait(after.id, mail.id, "needs mail first");
    const arcWait = await add("Arc task", { arc: after.id });
    const behind = await add("Held behind the free task", { heldOn: [question.id] }, leads.get(free.id));
    const waitsOf = async () => new Map((await health.annotate()).stories[0]!.capabilities.flatMap((one) => one.openWork ?? []).map(({ increment, waits }) => [increment, waits]));

    let waits = await waitsOf();
    assert.deepEqual(waits.get(task.id), [{ kind: "work", on: oracle.id, title: "Test harness and DB oracle", state: "ready" }], "a blocker nothing holds and nobody started is ready to take");
    assert.deepEqual(waits.get(held.id), [{ kind: "question", on: question.id }]);
    assert.deepEqual(waits.get(owner.id), [{ kind: "owner", note: "sign in to the store" }]);
    assert.equal(waits.get(free.id), undefined, "nothing holds it");
    assert.ok(waits.has(behind.id) && waits.get(behind.id) === undefined, "held, but behind the one that moves its capability, so it says nothing");
    assert.deepEqual(waits.get(claimed.id), [{ kind: "claim", on: harness.id, title: harness.fields.title }], "a claim wait, by its capability's title");
    assert.deepEqual(waits.get(arcWait.id), [{ kind: "work", on: mail.id, title: "Mail" }], "its arc's wait on another arc, by that arc's title");
    await flight.advanceIncrement(oracle.id, "active");
    waits = await waitsOf();
    assert.deepEqual(waits.get(task.id), [{ kind: "work", on: oracle.id, title: "Test harness and DB oracle", state: "active" }], "a started blocker is under way");
    await flight.closeIncrement(oracle.id, { disposition: "landed", pr: "1" });
    assert.equal((await waitsOf()).get(task.id), undefined, "a landed blocker holds nothing");
  }));
});
