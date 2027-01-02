import assert from "node:assert/strict";
import { test } from "node:test";

import { MissingReferenceError } from "@storytree/library";

import { withStorytree } from "../../testing/library-api.js";
import { uniqueProjectName } from "../../testing/pg.js";

test("7.10 projectTree marks a capability not proven that a parked arc's open work names with that arc, and drops the mark once the arc is unparked (ADR-0992)", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Visitor can sign up" });
    const form = await lib.addCapability({ title: "Email form", story: story.id });
    const arc = await lib.createArc({ title: "Identity", intent: "An intent", endState: "An end state" });
    await lib.addIncrement({ arc: arc.id, title: "Sign-in", objective: "Build it", body: "Later.", capabilities: [form.id] });
    const parkedOn = async () => (await lib.projectTree()).stories[0]!.capabilities[0]!.parkedOn;
    assert.equal(await parkedOn(), undefined, "an active arc's work needs attention");
    await lib.parkArc(arc.id);
    assert.deepEqual(await parkedOn(), [{ arc: arc.id, title: "Identity" }]);
    await lib.unparkArc(arc.id);
    assert.equal(await parkedOn(), undefined);
  });
});

test("7.4 editArc changes only the fields it names, checks a new reference as adding does, and gives null for an id that is not a live arc, as editContract does for an arc's id", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Visitor can sign up", description: "With an email" });
    const other = await lib.addStory({ title: "Visitor can sign in" });
    const form = await lib.addCapability({ title: "Email form", story: story.id });
    const contract = await lib.addContract({ title: "Rejects a bad email", capability: form.id, description: "Before sending" });
    const arc = await lib.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });

    assert.deepEqual((await lib.editArc(arc.id, { stories: [story.id, other.id], description: "The first release" }, { read: { stories: [story.id] } }))?.fields, {
      title: "Launch v1",
      intent: "An intent",
      endState: "An end state",
      stories: [story.id, other.id],
      description: "The first release",
    });
    assert.deepEqual((await lib.arcsFor(other.id)).map((node) => node.id), [arc.id]);

    const before = await lib.changesSince(0);
    await assert.rejects(lib.editArc(arc.id, { stories: [story.id, "story_000000000000"] }), MissingReferenceError);
    assert.equal(await lib.editContract(arc.id, { title: "An arc, not a contract" }), null);
    assert.equal(await lib.editArc(contract.id, { title: "A contract, not an arc" }), null);
    assert.deepEqual(await lib.changesSince(before.cursor), { changes: [], cursor: before.cursor }, "nothing was written");
  });
});

test("4.61 · at a merge a pending retire of a capability live decisions name as frontCoverOf is refused and parked as the landing's residue naming the capability, each cover and frontCoverOf, the capability left live", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Visitor can sign up" });
    const target = await lib.addCapability({ story: story.id, title: "Email form" });
    const first = await lib.recordDecision({ status: "accepted", title: "Ask for the address once", text: "One field.", frontCoverOf: target.id });
    const second = await lib.recordDecision({ status: "accepted", title: "Check the address on the server", text: "The server checks it.", frontCoverOf: target.id });
    const arc = await lib.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const increment = await lib.addIncrement({ arc: arc.id, title: "Drop the email form", objective: "Retire it", body: "Red then green" });
    await lib.advanceIncrement(increment.id, "active");
    await lib.pendChange(increment.id, { record: target.id, retire: "Replaced by the phone form" });

    const landed = await lib.applyPending(increment.id, "#42");
    assert.deepEqual(landed?.applied, []);
    assert.deepEqual(landed?.residue?.changes.map(({ record, why }) => [record, why]), [[target.id, "refused"]]);
    const residue = await lib.get(landed!.residue!.increment);
    assert.equal(residue?.type, "increment");
    assert.equal((residue?.fields as { arc?: unknown }).arc, arc.id);
    const body = String((residue?.fields as { body?: unknown }).body);
    for (const id of [target.id, first.id, second.id]) assert.ok(body.includes(id), body);
    assert.match(body, /frontCoverOf/);
    assert.deepEqual(await lib.get(target.id), target, "the refused retire left the capability live and unchanged");
  });
});
