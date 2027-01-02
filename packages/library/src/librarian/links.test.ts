import assert from "node:assert/strict";
import { test } from "node:test";

import { useStoryKinds, type Library } from "../index.js";
import { fileSlip, slip } from "../testing/slip-kind.js";

import { withLibrary } from "./testing/pg.js";
import { worklist } from "./rounds/index.js";
import { retire } from "./catalogue.js";
import { brokenEdges, link, unrestedDecisions } from "./links.js";

async function shelf(library: Library) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  const cover = await library.recordDecision({ title: "Send through Mailgun", text: "Simplest API.", status: "accepted", frontCoverOf: capability.id });
  return { capability, cover };
}

function wholeProject(library: Library, title: string) {
  return library.recordDecision({ title, text: `${title}, for every part of the project.`, status: "accepted" });
}

test("35.2 link makes a note rest on another note, keeping its other links, and linking again writes nothing", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const tdd = await wholeProject(library, "Minimal viable TDD");
    const spec = await wholeProject(library, "The MVP spec");
    await library.editNote(cover.id, { links: [tdd.id], justifications: { [tdd.id]: "Follow it for how the cover is tested." } });

    await link(library, cover.id, spec.id, undefined, "Linked to follow the rule it rests on.");
    assert.deepEqual((await library.decision(cover.id))?.record.fields.links, [tdd.id, spec.id]);

    const { cursor } = await library.changesSince(0);
    await link(library, cover.id, spec.id);
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("35.3 a definition rests only on a decision, and a record of a kind that declares itself unlinked on nothing: other links are refused, naming the rule", async (t) => {
  t.after(useStoryKinds([slip]));
  await withLibrary(async (library) => {
    const decision = await wholeProject(library, "Arcs hold increments");
    const term = await library.defineTerm({ term: "increment", meaning: "One slice of work on an arc." });
    const other = await library.defineTerm({ term: "arc", meaning: "An initiative." });
    const unlinked = await fileSlip(library, "Seed refused while the app runs");
    const { cursor } = await library.changesSince(0);

    await assert.rejects(link(library, term.id, other.id), /definition rests only on a decision/);
    await assert.rejects(link(library, unlinked.id, decision.id), (error: unknown) => error instanceof Error && error.message.startsWith("a slip rests on nothing"));
    assert.deepEqual((await library.changesSince(cursor)).changes, []);

    await link(library, term.id, decision.id);
    assert.deepEqual((await library.search("slice of work"))[0]?.fields.links, [decision.id]);
  });
});

test("35.4 the worklist names each accepted decision on no shelf that no note rests on, and drops it once one does", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const spec = await wholeProject(library, "The MVP spec");
    const license = await wholeProject(library, "The license");

    assert.deepEqual((await unrestedDecisions(library)).map((decision) => decision.id).sort(), [spec.id, license.id].sort());

    await link(library, cover.id, spec.id, undefined, "Linked to follow the rule it rests on.");
    assert.deepEqual((await unrestedDecisions(library)).map((decision) => decision.id), [license.id]);
  });
});

test("35.4 the worklist does not name a decision carrying the whole-project mark, whatever rests on it", async () => {
  await withLibrary(async (library) => {
    const bare = await wholeProject(library, "The MVP spec");
    const marked = await library.recordDecision({ title: "The license", text: "MIT.", status: "accepted", wholeProject: true });
    const other = await library.recordDecision({ title: "Every change is tested", text: "Always.", status: "accepted", wholeProject: true });

    assert.deepEqual((await unrestedDecisions(library)).map((decision) => decision.id), [bare.id], "only the unmarked one is named");
    const report = await worklist(library, { since: 0 });
    assert.deepEqual(report.rest?.links.map(({ id }) => id), [bare.id], "the worklist's links list leaves out the marked ones");
    assert.ok(![marked.id, other.id].some((id) => report.rest?.links.some((decision) => decision.id === id)));
  });
});

test("35.5 the worklist finds related but unlinked neighbours for live notes written since the cursor, including edits", async () => {
  await withLibrary(async (library) => {
    const source = await wholeProject(library, "Verify Mailgun confirmation domains");
    const outgoing = await wholeProject(library, "Mailgun confirmation delivery");
    const incoming = await wholeProject(library, "Mailgun confirmation retries");
    const neighbour = await wholeProject(library, "Mailgun confirmation bounces");
    await link(library, source.id, outgoing.id, undefined, "Linked to follow the rule it rests on.");
    await link(library, incoming.id, source.id, undefined, "Linked to follow the rule it rests on.");
    const { cursor } = await library.changesSince(0);

    await library.editNote(source.id, { text: "Verify Mailgun domains before sending confirmation email." });
    const added = await wholeProject(library, "Mailgun confirmation monitoring");
    const retired = await wholeProject(library, "Mailgun confirmation history");
    await library.retire(retired.id, "Finished business");
    const { cursor: beforeRead } = await library.changesSince(0);

    const report = await worklist(library, { since: cursor });
    assert.deepEqual(report.rest?.related?.map(({ source }) => source), [source.id, added.id]);
    const related = report.rest?.related?.find((result) => result.source === source.id);
    assert.ok(related?.hits.some(({ id, score, linked }) => id === neighbour.id && score > 0 && !linked));
    assert.ok(related?.hits.every(({ id }) => ![source.id, incoming.id, outgoing.id, retired.id].includes(id)));
    assert.equal(related?.linkedCount, 2);
    assert.deepEqual((await library.changesSince(beforeRead)).changes, [], "candidate discovery writes no links");

    await link(library, source.id, neighbour.id, undefined, "Linked to follow the rule it rests on.");
    const linked = await worklist(library, { since: cursor });
    assert.ok(!linked.rest?.related?.find((result) => result.source === source.id)?.hits.some(({ id }) => id === neighbour.id));
  });
});

test("35.6 the health report names each link or supersession pointing at a record no longer live, with both ends", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const definition = await library.defineTerm({ term: "Verified domain", meaning: "Mailgun needs a verified domain.", links: [cover.id] });
    const old = await library.recordDecision({ title: "Send nothing", text: "No email yet.", status: "accepted" });
    const successor = await library.recordDecision({ title: "Send email", text: "Email is sent.", status: "accepted", supersedes: [old.id], justifications: { [old.id]: "Sending replaces sending nothing." } });
    assert.deepEqual(await brokenEdges(library), []);

    await library.retire(cover.id, "wrongly recorded");
    await library.retire(old.id, "finished business");
    assert.deepEqual(await brokenEdges(library), [
      { from: definition.id, field: "links", to: cover.id },
      { from: successor.id, field: "supersedes", to: old.id },
    ]);
  });
});

test("35.6 the health report names a front cover naming a retired story or capability, with both ends, and no front cover of a live one", async () => {
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Visitor can pay" });
    const storyCover = await library.recordDecision({ title: "Take cards only", text: "Cards cover most visitors.", status: "accepted", frontCoverOf: story.id });
    const { capability, cover } = await shelf(library);
    assert.deepEqual(await brokenEdges(library), []);

    const recorded = (await library.history({ id: cover.id }))[0]!.seq;
    await library.editNote(cover.id, { frontCoverOf: capability.fields.story }, { read: { frontCoverOf: [capability.id] } });
    await library.retire(story.id, "wrongly recorded");
    await library.retire(capability.id, "wrongly recorded");
    await library.revert(cover.id, recorded, (await library.history({ id: cover.id })).at(-1)!.seq);
    assert.deepEqual(await brokenEdges(library), [
      { from: storyCover.id, field: "frontCoverOf", to: story.id },
      { from: cover.id, field: "frontCoverOf", to: capability.id },
    ]);
  });
});

test("35.6 the health report names one broken edge per retired or missing id of a front-cover list, in the list's order, and none for a live id of it", async () => {
  await withLibrary(async (library) => {
    const live = await library.addStory({ title: "Visitor can pay" });
    const goneStory = await library.addStory({ title: "Visitor can refund" });
    const goneCapability = await library.addCapability({ title: "Refund form", story: live.id });
    const liveCapability = await library.addCapability({ title: "Payment form", story: live.id });
    const listed = await library.recordDecision({ title: "Take cards only", text: "Cards cover most visitors.", status: "accepted", frontCoverOf: [goneStory.id, liveCapability.id, goneCapability.id, live.id] });
    const whole = await library.recordDecision({ title: "Everything is tested", text: "Every change carries a test.", status: "accepted", wholeProject: true });
    assert.deepEqual(await brokenEdges(library), [], "every id of the list is live");

    const recorded = (await library.history({ id: listed.id }))[0]!.seq;
    await library.editNote(listed.id, { frontCoverOf: live.id }, { read: { frontCoverOf: [goneStory.id, liveCapability.id, goneCapability.id, live.id] } });
    await library.retire(goneStory.id, "wrongly recorded");
    await library.retire(goneCapability.id, "wrongly recorded");
    await library.revert(listed.id, recorded, (await library.history({ id: listed.id })).at(-1)!.seq);
    assert.deepEqual(await brokenEdges(library), [
      { from: listed.id, field: "frontCoverOf", to: goneStory.id },
      { from: listed.id, field: "frontCoverOf", to: goneCapability.id },
    ], `one edge for each missing id, none for the live ones, none for ${whole.id}`);
  });
});

test("35.6 the health report names a check's enforces edge pointing at a principle no longer live", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", {
      title: "Send from a verified domain",
      description: "Mail from an unverified domain bounces.",
      statement: "Every email is sent from a verified domain.",
      why: "Providers refuse the rest.",
      howToApply: "Verify the domain before the first send.",
    });
    const check = await library.writeKnowledge("check", {
      title: "Unverified sender",
      description: "A send from a domain nobody verified",
      question: "Does any send use a domain that is not verified?",
      howToAnswer: "Yes when a sender's domain has no verification record",
      enforces: [principle.id],
      graduated: [],
    });

    await library.retire(principle.id, "wrongly recorded");
    assert.deepEqual(await brokenEdges(library), [{ from: check.id, field: "enforces", to: principle.id }]);
  });
});

test("35.16 · a link from or to a note, and a retire, naming an id no live record carries, are refused naming the project whose library was searched, writing nothing", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const gone = await wholeProject(library, "Send through Postmark");
    await library.retire(gone.id, "overtaken");
    const { cursor } = await library.changesSince(0);
    const noNote = (id: string) => ({ name: "LibrarianRefusal", message: `there is no live note ${id} in project "${library.name}"` });

    for (const missing of ["decision_000000000000", gone.id]) {
      await assert.rejects(link(library, missing, cover.id), noNote(missing), "a link from it");
      await assert.rejects(link(library, cover.id, missing), noNote(missing), "a link to it");
      await assert.rejects(retire(library, missing, "no longer wanted"), noNote(missing), "a retire of it");
    }
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("35.16 · a link from a note whose record is gone when the write reaches it is refused naming the project whose library was searched", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const spec = await wholeProject(library, "The MVP spec");
    const vanished: Library = { ...library, editNote: async () => null };

    const outcome = (from: string, to: string) => link(vanished, from, to).then(
      () => "linked",
      (error: Error) => `${error.name}: ${error.message}`,
    );
    const refusal = (kind: string, id: string) => `LibrarianRefusal: there is no live ${kind} ${id} in project "${library.name}"`;

    assert.deepEqual([await outcome(cover.id, spec.id)], [refusal("note", cover.id)]);
  });
});
