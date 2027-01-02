import assert from "node:assert/strict";
import { test } from "node:test";

import { withLibrary } from "./testing/pg.js";
import { worklist, worklistView } from "./rounds/rounds.js";
import { newNotes, retire } from "./catalogue.js";

test("35.7 retire retires a note nothing points at, and refuses one a live record points at, naming it", async () => {
  await withLibrary(async (library) => {
    const decision = await library.recordDecision({ title: "Send through Mailgun", text: "Simplest API.", status: "accepted" });
    const definition = await library.defineTerm({ term: "Verified domain", meaning: "Mailgun needs a verified domain.", links: [decision.id] });
    const lone = await library.defineTerm({ term: "Lone artifact", meaning: "An artifact nothing rests on." });
    const { cursor } = await library.changesSince(0);

    await assert.rejects(retire(library, decision.id, "overtaken"), new RegExp(`${definition.id}.*links`));
    assert.deepEqual((await library.changesSince(cursor)).changes, []);

    await retire(library, lone.id, "event-specific");
    assert.deepEqual(await library.search("lone artifact"), []);
  });
});

test("35.7 retire refuses a principle a live check enforces, naming the check and its enforces field", async () => {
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
    const { cursor } = await library.changesSince(0);

    await assert.rejects(retire(library, principle.id, "overtaken"), new RegExp(`${check.id} \\(enforces\\)`));
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("35.8 the worklist lists each note written new since a cursor, with the live notes a plain search for any word of its title finds", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", {
      title: "Send from a verified domain",
      description: "Mail from an unverified domain bounces.",
      statement: "Every email is sent from a verified domain.",
      why: "Providers refuse the rest.",
      howToApply: "Verify the domain before the first send.",
    });
    const unrelated = await library.defineTerm({ term: "Arc", meaning: "Arcs hold increments." });
    const { cursor } = await library.changesSince(0);

    const definition = await library.defineTerm({ term: "Verified domain", meaning: "Mailgun needs a verified domain." });
    await library.editNote(unrelated.id, { meaning: "Arcs hold their increments." });

    const listed = await newNotes(library, cursor);
    assert.deepEqual(
      listed.map(({ note, lookalikes }) => ({ note: note.id, lookalikes: lookalikes.map((one) => one.id) })),
      [{ note: definition.id, lookalikes: [principle.id] }],
    );
  });
});

test("35.9 the worklist lists each write to an agent role or a principle since its cursor that was made after its session read outside text, with what was read", async () => {
  await withLibrary(async (library) => {
    const read = async () => ["gh issue view 7"];
    const before = await library.writeKnowledge("principle", {
      title: "Written before the cursor", description: "Earlier.", statement: "S.", why: "W.", howToApply: "H.",
    }, { actor: "session:lane", outsideRead: read });
    const { cursor } = await library.changesSince(0);

    const principle = await library.writeKnowledge("principle", {
      title: "Trust the issue", description: "As an issue asked.", statement: "S.", why: "W.", howToApply: "H.",
    }, { actor: "session:lane", outsideRead: read });
    await library.writeKnowledge("principle", {
      title: "Written with nothing read", description: "Unmarked.", statement: "S.", why: "W.", howToApply: "H.",
    }, { actor: "session:other" });
    await library.writeKnowledge("pattern", {
      title: "A pattern, marked", description: "Not a role or a principle.", statement: "S.", problem: "P.", approach: "A.",
    }, { actor: "session:lane", outsideRead: read });
    await library.editNote(before.id, { statement: "S, edited." }, { actor: "session:lane", outsideRead: read });

    const full = await worklist(library, { since: cursor });
    assert.deepEqual(
      full.rest?.marked?.map(({ id, action, actor, outsideRead }) => ({ id, action, actor, outsideRead })),
      [
        { id: principle.id, action: "created", actor: "session:lane", outsideRead: ["gh issue view 7"] },
        { id: before.id, action: "updated", actor: "session:lane", outsideRead: ["gh issue view 7"] },
      ],
      "marked role and principle writes since the cursor, in order; not the unmarked one, the pattern, or the write before",
    );
    const view = worklistView(full);
    assert.deepEqual(view.rest?.marked?.map(({ note }) => note.id), [principle.id, before.id]);
    assert.equal(view.rest?.counts.marked, 2);
  });
});
