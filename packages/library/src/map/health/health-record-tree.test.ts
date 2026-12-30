import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { ProjectTree } from "../plan/index.js";
import { wordAndWhy } from "./index.js";
import { BACKENDS, later, smallPlan } from "./testing/health-record.js";
import { withLibrary } from "../../testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("5.13 a capability not proven carries the arcs that park it in the annotated tree; a healthy or unhealthy one, or one not parked, carries none (ADR-0992)", () => withLibrary(backend, async ({ health, work }) => {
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
  }));

  test("5.22 each edge in the annotated tree carries its contracts with their own health; an edge contract's health rolls into neither capability's nor its story's", () => withLibrary(backend, async ({ health, work, records }) => {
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
  }));

  test("5.35 a parent capability's health in the annotated tree is the worst of its own contracts and every capability inside it, at any depth; a child's own health is not changed by its parent", () => withLibrary(backend, async ({ health, work }) => {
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
  }));

  test("5.36 a parent capability red only from a capability inside it gives its why as failing inside that capability, naming it and its failing contracts; a parent whose own contract fails keeps its own why", () => withLibrary(backend, async ({ health, work }) => {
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
  }));
});
