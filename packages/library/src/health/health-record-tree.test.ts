// Capability 5 · Health record
import assert from "node:assert/strict";

import type { ProjectTree } from "../plan/index.js";
import { wordAndWhy } from "./index.js";
import { BACKENDS, contractOn, later, smallPlan } from "./testing/health-record.js";

for (const backend of BACKENDS) {
  const contract = contractOn(backend);

  contract("5.13", "a capability not proven carries the arcs that park it in the annotated tree; a healthy or unhealthy one, or one not parked, carries none (ADR-0992)", async ({ health, work }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    const other = await work.addCapability({ title: "Elsewhere", story: capability.fields.story });
    const parked = new Map([[capability.id, [{ arc: "arc-1", title: "Shelved" }]]]);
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
  });

  contract("5.19", "each capability in the annotated tree carries the open increments naming it, the active ones first, then the rest in parked order; one no open increment names carries none (ADR-1253 D1)", async ({ health, work, flight }) => {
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
  });

  contract("5.28", "the open increment that moves a capability, its first, says what still holds it: the work it waits on, by title and whether that is under way or ready to take, a claim, a question, or a wait for the owner or an event; the increments behind it say nothing", async ({ health, work, flight }) => {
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
  });

  contract("5.26", "a capability one of whose contracts an open increment links carries that increment among its open work, as one the increment names does, once and in the same order", async ({ health, work, flight }) => {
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
  });

  contract("5.22", "each edge in the annotated tree carries its contracts with their own health; an edge contract's health rolls into neither capability's nor its story's", async ({ health, work, records }) => {
    const { story, capability: form, contract } = await smallPlan(work);
    const link = await work.addCapability({ title: "Confirmation link", story: story.id, dependsOn: [form.id] });
    const edge = (await records.list("edge"))[0]!;
    const fails = await work.addContract({ title: "The link reads the form's address", edge: edge.id });
    await later();
    const open = await work.addContract({ title: "The address arrives checked", edge: edge.id });
    await health.recordVerified(contract.id, "passing", { by: "a local test run" });
    await health.recordVerified(fails.id, "failing", { by: "a local test run" });
    await health.reportHealth(fails.id, "passing");
    const [annotated] = (await health.annotate()).stories;
    assert.deepEqual(annotated!.edges?.map(({ id, from, to, contracts }) => ({ id, from, to, contracts: contracts.map(({ id, health }) => [id, health.reported.state, health.verified.state]) })), [
      { id: edge.id, from: link.id, to: form.id, contracts: [[fails.id, "passing", "failing"], [open.id, "not-checked", "not-checked"]] },
    ]);
    const capabilities = new Map(annotated!.capabilities.map((capability) => [capability.id, capability]));
    assert.equal(capabilities.get(form.id)!.health.verified.state, "not-checked", "the form's own contracts: one passing, one not checked");
    assert.equal(capabilities.get(link.id)!.health.verified.state, "not-checked", "the dependent holds no contract of its own");
    assert.equal(annotated!.health.verified.state, "not-checked", "the story rolls up its capabilities' contracts only, never the failing edge contract");
  });

  contract("5.35", "a parent capability's health in the annotated tree is the worst of its own contracts and every capability inside it, at any depth; a child's own health is not changed by its parent", async ({ health, work }) => {
    const story = await work.addStory({ title: "Host keeps running" });
    const watch = await work.addCapability({ title: "Watching the host", story: story.id });
    const restart = await work.addCapability({ title: "Restarting it", story: story.id });
    const backoff = await work.addCapability({ title: "Backing off", story: story.id });
    const sees = await work.addContract({ title: "Sees the host stop", capability: watch.id });
    const restarts = await work.addContract({ title: "Restarts it", capability: restart.id });
    const waits = await work.addContract({ title: "Waits longer each time", capability: backoff.id });
    for (const built of [watch, restart, backoff]) await work.setProposed(built.id, false);
    const record = async (contractId: string, state: "passing" | "failing") => {
      await health.reportHealth(contractId, state);
      await health.recordVerified(contractId, state);
    };
    const parents = new Map([[restart.id, watch.id], [backoff.id, restart.id]]);
    const read = async () => {
      const flat = await work.projectTree();
      const tree: ProjectTree = { ...flat, stories: flat.stories.map((each) => ({ ...each, capabilities: each.capabilities.map((node) => (parents.has(node.id) ? { ...node, parent: parents.get(node.id)! } : node)) })) };
      const capabilities = (await health.annotate(tree)).stories[0]!.capabilities;
      return [watch, restart, backoff].map(({ id }) => {
        const found = capabilities.find((capability) => capability.id === id)!;
        return { reported: found.health.reported.state, verified: found.health.verified.state, status: found.status };
      });
    };

    await record(sees.id, "passing");
    await record(restarts.id, "passing");
    await record(waits.id, "failing");
    assert.deepEqual(await read(), [
      { reported: "failing", verified: "failing", status: "unhealthy" },
      { reported: "failing", verified: "failing", status: "unhealthy" },
      { reported: "failing", verified: "failing", status: "unhealthy" },
    ], "a grandchild failing fails its parent and its grandparent, whose own contracts pass");

    await record(waits.id, "passing");
    await record(sees.id, "failing");
    assert.deepEqual(await read(), [
      { reported: "failing", verified: "failing", status: "unhealthy" },
      { reported: "passing", verified: "passing", status: "healthy" },
      { reported: "passing", verified: "passing", status: "healthy" },
    ], "a parent's own contract failing leaves the capabilities inside it as their own contracts read");

    await record(sees.id, "passing");
    assert.deepEqual(await read(), [
      { reported: "passing", verified: "passing", status: "healthy" },
      { reported: "passing", verified: "passing", status: "healthy" },
      { reported: "passing", verified: "passing", status: "healthy" },
    ], "every contract passing, every capability healthy");
  });

  contract("5.36", "a parent capability red only from a capability inside it gives its why as failing inside that capability, naming it and its failing contracts; a parent whose own contract fails keeps its own why", async ({ health, work }) => {
    const story = await work.addStory({ title: "Host keeps running" });
    const watch = await work.addCapability({ title: "Watching the host", story: story.id });
    const restart = await work.addCapability({ title: "Restarting it", story: story.id });
    const backoff = await work.addCapability({ title: "Backing off", story: story.id });
    const sees = await work.addContract({ title: "Sees the host stop", capability: watch.id });
    const restarts = await work.addContract({ title: "Restarts it", capability: restart.id });
    const waits = await work.addContract({ title: "Waits longer each time", capability: backoff.id });
    const caps = await work.addContract({ title: "Caps the wait", capability: backoff.id });
    for (const built of [watch, restart, backoff]) await work.setProposed(built.id, false);
    const record = async (contractId: string, state: "passing" | "failing") => {
      await health.reportHealth(contractId, state);
      await health.recordVerified(contractId, state);
    };
    const parents = new Map([[restart.id, watch.id], [backoff.id, restart.id]]);
    const parentOf = async () => {
      const flat = await work.projectTree();
      const tree: ProjectTree = { ...flat, stories: flat.stories.map((each) => ({ ...each, capabilities: each.capabilities.map((node) => (parents.has(node.id) ? { ...node, parent: parents.get(node.id)! } : node)) })) };
      return (await health.annotate(tree)).stories[0]!.capabilities.find((capability) => capability.id === watch.id)!;
    };
    const withoutSince = (why: object | undefined) => Object.fromEntries(Object.entries(why ?? {}).filter(([key]) => key !== "since"));

    for (const one of [sees, restarts, caps]) await record(one.id, "passing");
    await record(waits.id, "failing");
    const insideOnly = await parentOf();
    assert.deepEqual(withoutSince(insideOnly.why), { reason: "failing", mover: "agent", contracts: [waits.id], inside: [{ capability: backoff.id, title: "Backing off" }] }, "the why names the grandchild whose own contract fails and that contract, not the capability between them");
    assert.equal(wordAndWhy(insideOnly), "unhealthy — failing inside Backing off, the agent's to move");

    await record(sees.id, "failing");
    const ownFailing = await parentOf();
    assert.deepEqual(withoutSince(ownFailing.why), { reason: "failing", mover: "agent", contracts: [sees.id] }, "its own contract failing gives its own why, with nothing inside");
  });
}
