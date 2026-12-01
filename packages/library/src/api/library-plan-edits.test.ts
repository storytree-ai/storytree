// Capability 7 · Front door
import assert from "node:assert/strict";
import { test } from "node:test";

import { MissingReferenceError, RetireRefusedError } from "@storytree/library";

import { withStorytree } from "../testing/library-api.js";
import { uniqueProjectName } from "../testing/pg.js";

test("7.29 · naming(id) returns every live record but health that names the id in a field or among a list field's members, whole and in id order, leaving out prose mentions, and none for an id nothing names", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Visitor can sign up" });
    const form = await lib.addCapability({ title: "Email form", story: story.id });
    const link = await lib.addCapability({ title: "Confirmation link", story: story.id, dependsOn: [form.id] });
    const contract = await lib.addContract({ title: "Rejects a bad email", capability: form.id });
    const cover = await lib.recordDecision({ status: "accepted", title: "Ask for the address once", text: "One field.", frontCoverOf: form.id });
    await lib.recordDecision({ status: "accepted", title: "Mentions the form", text: `The form ${form.id} is mentioned here, in prose.` });
    const gone = await lib.recordDecision({ status: "accepted", title: "Once on the shelf", text: "Overtaken.", frontCoverOf: form.id });
    await lib.retire(gone.id, "overtaken");
    const arc = await lib.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const increment = await lib.addIncrement({ arc: arc.id, title: "Address form", objective: "Build it", body: "Red then green", capabilities: [form.id], links: [contract.id] });
    await lib.reportHealth(contract.id, "passing");

    const edge = (await lib.list("edge")).find(({ fields }) => fields.from === link.id && fields.to === form.id)!;
    const expected = await Promise.all([contract.id, cover.id, increment.id, edge.id].sort().map((id) => lib.get(id)));
    assert.deepEqual(await lib.naming(form.id), expected, "its contract, its cover, the increment listing it and the edge on which another capability depends on it, whole, in id order");
    assert.deepEqual(await lib.naming(contract.id), [await lib.get(increment.id)], "the health record naming the contract is left out");
    assert.deepEqual(await lib.naming("capability_000000000000"), []);
  });
});

test("7.30 · linkingIn(id) returns every live record whose stored links hold the id (an increment, a question, a note) and every friction whose dischargedBy is the id, whole and in id order, leaving out a record naming it only in its text or in another field, and none for an id nothing links to", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const queue = await lib.recordDecision({ status: "accepted", title: "Mail by queue", text: "Send mail from a queue." });
    const arc = await lib.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const increment = await lib.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [queue.id] });
    const question = await lib.raiseQuestion({ arc: arc.id, title: "Which queue?", stakes: "Mail needs one.", statement: "Which?", context: "Two.", options: "Redis or Postgres.", links: [queue.id] });
    const principle = await lib.writeKnowledge("principle", {
      title: "Never send inline", description: "Inline sends block the request.", statement: "Mail leaves through the queue.", why: "Requests stay fast.", howToApply: "Enqueue, never send.", links: [queue.id],
    });
    const friction = await lib.writeKnowledge("friction", {
      title: "Mail sent inline", description: "A send blocked sign-up.", statement: "Sign-up waited on the mail server.", evidence: "Sign-up took 9 s.", impact: "Visitors left.",
    });
    await lib.editNote(friction.id, { route: "adr", routeReason: "Decided to queue.", dischargedBy: queue.id });
    await lib.writeKnowledge("principle", {
      title: "Mail is cheap", description: "Sending costs little.", statement: `As ${queue.id} says, mail is queued.`, why: "It is.", howToApply: "Send freely.",
    });
    await lib.recordDecision({ status: "accepted", title: "Mail by topic", text: "Topics replace the queue.", supersedes: [queue.id], justifications: { [queue.id]: "It replaces the queue rule." } } as never);
    const elsewhere = await lib.writeKnowledge("friction", {
      title: "Bounces unread", description: "Nobody reads bounces.", statement: "Bounces pile up.", evidence: "400 unread.", impact: "Bad addresses stay.",
    });
    await lib.editNote(elsewhere.id, { route: "process", routeReason: "Fixed already.", dischargedBy: "#12" });

    const expected = await Promise.all([increment.id, question.id, principle.id, friction.id].sort().map((id) => lib.get(id)));
    assert.deepEqual(await lib.linkingIn(queue.id), expected, "the increment, question and note linking it and the friction it discharged, whole, in id order; not the note citing it in its text nor the decision superseding it");
    assert.deepEqual(await lib.linkingIn("decision_000000000000"), []);
  });
});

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

test("7.4 editStory, editContract and editArc change only the fields they name, check a new reference as adding does, and give null for an id that is not a live record of their type", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Visitor can sign up", description: "With an email" });
    const other = await lib.addStory({ title: "Visitor can sign in" });
    const form = await lib.addCapability({ title: "Email form", story: story.id });
    const link = await lib.addCapability({ title: "Confirmation link", story: story.id });
    const contract = await lib.addContract({ title: "Rejects a bad email", capability: form.id, description: "Before sending" });
    const arc = await lib.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });

    assert.deepEqual((await lib.editStory(story.id, { title: "Visitor can sign up with email" }))?.fields, {
      title: "Visitor can sign up with email",
      description: "With an email",
    });
    assert.deepEqual((await lib.editStory(story.id, { description: undefined }))?.fields, { title: "Visitor can sign up with email" });
    assert.deepEqual((await lib.editContract(contract.id, { capability: link.id }))?.fields, {
      title: "2.1 · Rejects a bad email",
      capability: link.id,
      description: "Before sending",
    });
    assert.deepEqual((await lib.editArc(arc.id, { stories: [story.id, other.id], description: "The first release" }))?.fields, {
      title: "Launch v1",
      intent: "An intent",
      endState: "An end state",
      stories: [story.id, other.id],
      description: "The first release",
    });
    const tree = await lib.projectTree();
    assert.equal(tree.stories.find((node) => node.id === story.id)?.title, "Visitor can sign up with email");
    const capabilities = tree.stories.flatMap((node) => node.capabilities);
    assert.deepEqual(capabilities.find((node) => node.id === form.id)?.contracts, []);
    assert.deepEqual(capabilities.find((node) => node.id === link.id)?.contracts.map((node) => node.id), [contract.id]);
    assert.deepEqual((await lib.arcsFor(other.id)).map((node) => node.id), [arc.id]);

    const before = await lib.changesSince(0);
    await assert.rejects(lib.editContract(contract.id, { capability: "capability_000000000000" }), MissingReferenceError);
    await assert.rejects(lib.editContract(contract.id, { capability: story.id }), MissingReferenceError, "a story is not a capability");
    await assert.rejects(lib.editArc(arc.id, { stories: [story.id, "story_000000000000"] }), MissingReferenceError);
    assert.equal(await lib.editStory("story_000000000000", { title: "Nothing" }), null);
    assert.equal(await lib.editStory(form.id, { title: "A capability, not a story" }), null);
    assert.equal(await lib.editContract(arc.id, { title: "An arc, not a contract" }), null);
    assert.equal(await lib.editArc(contract.id, { title: "A contract, not an arc" }), null);
    assert.deepEqual(await lib.changesSince(before.cursor), { changes: [], cursor: before.cursor }, "nothing was written");
  });
});

test("4.9 · retiring a capability refuses live dependents without writing, then succeeds once their links are gone", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "The plan" });
    const otherStory = await lib.addStory({ title: "The world" });
    const target = await lib.addCapability({ story: story.id, title: "Source" });
    const unrelated = await lib.addCapability({ story: story.id, title: "Other source" });
    const first = await lib.addCapability({ story: story.id, title: "First dependent", dependsOn: [target.id, unrelated.id] });
    const second = await lib.addCapability({ story: otherStory.id, title: "Second dependent", dependsOn: [target.id] });
    const retired = await lib.addCapability({ story: otherStory.id, title: "Old dependent", dependsOn: [target.id] });
    await lib.retire(retired.id, "No longer used");
    const before = await lib.changesSince(0);
    const tree = await lib.projectTree();

    await assert.rejects(lib.retire(target.id, "No longer used"), (error: unknown) => {
      assert.ok(error instanceof RetireRefusedError);
      assert.equal(error.id, target.id);
      assert.deepEqual(new Set(error.heldBy), new Set([first.id, second.id]));
      for (const id of [target.id, first.id, second.id]) assert.ok(error.message.includes(id), error.message);
      assert.match(error.message, /dependsOn/);
      assert.ok(!error.message.includes(retired.id));
      return true;
    });
    assert.deepEqual(await lib.changesSince(before.cursor), { changes: [], cursor: before.cursor });
    assert.deepEqual(await lib.projectTree(), tree);
    assert.deepEqual(await lib.get(target.id), target);

    await lib.editCapability(first.id, { dependsOn: [unrelated.id] });
    await lib.retire(second.id, "No longer needed");
    await lib.retire(target.id, "Replaced", { actor: "session:retirer" });
    assert.equal(await lib.get(target.id), null);
    const remaining = await lib.get(first.id);
    assert.equal(remaining?.type, "capability");
    assert.deepEqual(await lib.dependsOn(first.id), [unrelated.id]);
    const history = await lib.history({ id: target.id });
    assert.equal(history.at(-1)?.action, "retired");
    assert.equal(history.at(-1)?.reason, "Replaced");
    assert.equal(history.at(-1)?.actor, "session:retirer");
  });
});

test("4.61 · retiring a capability live decisions name as frontCoverOf is refused naming each and frontCoverOf, nothing written, superseded and retired covers left out; succeeds once each is moved to a capability or a story", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Visitor can sign up" });
    const target = await lib.addCapability({ story: story.id, title: "Email form" });
    const elsewhere = await lib.addCapability({ story: story.id, title: "Phone form" });
    const first = await lib.recordDecision({ status: "accepted", title: "Ask for the address once", text: "One field.", frontCoverOf: target.id });
    const second = await lib.recordDecision({ status: "accepted", title: "Check the address on the server", text: "The server checks it.", frontCoverOf: target.id });
    const overtaken = await lib.recordDecision({ status: "accepted", title: "Ask for the address twice", text: "Two fields.", frontCoverOf: target.id });
    const phone = await lib.recordDecision({ status: "accepted", title: "Ask for the phone once", text: "One field.", frontCoverOf: elsewhere.id, supersedes: [overtaken.id], justifications: { [overtaken.id]: "One field replaces two." } } as never);
    const gone = await lib.recordDecision({ status: "accepted", title: "Once on the shelf", text: "Overtaken.", frontCoverOf: target.id });
    await lib.retire(gone.id, "overtaken");
    const before = await lib.changesSince(0);

    await assert.rejects(lib.retire(target.id, "Replaced by the phone form"), (error: unknown) => {
      assert.ok(error instanceof RetireRefusedError);
      assert.equal(error.id, target.id);
      assert.deepEqual([...error.heldBy].sort(), [first.id, second.id].sort());
      for (const id of [target.id, first.id, second.id]) assert.ok(error.message.includes(id), error.message);
      assert.match(error.message, /frontCoverOf/);
      assert.ok(!error.message.includes(overtaken.id), error.message);
      assert.ok(!error.message.includes(gone.id), error.message);
      return true;
    });
    assert.deepEqual(await lib.changesSince(before.cursor), { changes: [], cursor: before.cursor });
    assert.deepEqual(await lib.get(target.id), target);

    await lib.editNote(first.id, { frontCoverOf: elsewhere.id });
    await lib.editNote(second.id, { frontCoverOf: story.id });
    await lib.retire(target.id, "Replaced by the phone form");
    assert.equal(await lib.get(target.id), null);
    assert.deepEqual((await lib.frontCovers(elsewhere.id)).map(({ id }) => id).sort(), [first.id, phone.id].sort());
    assert.deepEqual((await lib.frontCovers(story.id)).map(({ id }) => id), [second.id]);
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
