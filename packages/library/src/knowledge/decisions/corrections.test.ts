import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";

import { connect, type Library } from "../../index.js";

import { dropTestDatabases, testServerUrl, uniqueProjectName, withLibrary } from "../../testing/pg.js";
import { annotate, correct, supersede } from "./index.js";

async function shelf(library: Library) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  const cover = await library.recordDecision({ title: "Send through Mailgun", text: "Mailgun: the simplest API.", status: "accepted", frontCoverOf: capability.id, loadBearing: true });
  return { capability, cover };
}

async function textsOf(library: Library, id: string): Promise<unknown[]> {
  return (await library.changesSince(0)).changes.filter((change) => change.recordId === id).map((change) => change.record.fields.text);
}

test("31.25 correct changes a decision in place, keeping the old wording in history, and refuses turning an accepted decision back to proposed", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);

    await correct(library, cover.id, { text: "Mailgun: the simplest API, sending from a verified domain.", loadBearing: false });
    const corrected = await library.decision(cover.id);
    assert.equal(corrected?.record.fields.text, "Mailgun: the simplest API, sending from a verified domain.");
    assert.equal(corrected?.record.fields.loadBearing, false);
    assert.deepEqual(await textsOf(library, cover.id), ["Mailgun: the simplest API.", "Mailgun: the simplest API, sending from a verified domain."]);

    const { cursor } = await library.changesSince(0);
    await assert.rejects(correct(library, cover.id, { status: "proposed" }), /only the owner/);
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("31.26 · annotate adds a dated note to the target naming the decision that supersedes clauses of it, names the target once in that decision's supersedesClauses with the clauses given added (partial when none are given), and refuses a superseding record that is not a live decision", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const narrowing = await library.recordDecision({ title: "Transactional email only", text: "Mailgun sends receipts, never newsletters.", status: "accepted" });
    const definition = await library.defineTerm({ term: "Newsletters", meaning: "Newsletters go elsewhere." });
    const stored = async (): Promise<Record<string, unknown>> => (await library.decision(narrowing.id))!.record.fields as Record<string, unknown>;

    await annotate(library, cover.id, { by: narrowing.id, note: "Mailgun now sends transactional email only.", date: "2026-09-27", why: "Transactional email narrows what Mailgun sends." });
    const text = (await library.decision(cover.id))?.record.fields.text ?? "";
    assert.ok(text.startsWith("Mailgun: the simplest API."));
    assert.match(text, /Annotated 2026-09-27 by .*Transactional email only.*Mailgun now sends transactional email only\./s);
    assert.deepEqual((await stored()).supersedesClauses, [{ decision: cover.id }], "partial when no clause is given");
    assert.equal((await stored()).narrows, undefined, "never written as narrows");
    await annotate(library, cover.id, { by: narrowing.id, note: "And receipts only.", date: "2026-09-28", clauses: ["D2"] });
    assert.deepEqual((await stored()).supersedesClauses, [{ decision: cover.id, clauses: ["D2"] }], "the clauses given are added to its entry");
    await annotate(library, cover.id, { by: narrowing.id, note: "And no attachments.", date: "2026-09-29", clauses: ["D2", "D3"] });
    assert.deepEqual((await stored()).supersedesClauses, [{ decision: cover.id, clauses: ["D2", "D3"] }], "named once, however often it annotates, each clause once");

    const { cursor } = await library.changesSince(0);
    await assert.rejects(annotate(library, cover.id, { by: definition.id, note: "Not a decision." }), /not a live decision/);
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("31.38 · correct, annotate (its target or the annotating decision) and supersede by id refuse an id that is not a live decision, also when the successor vanishes before it is written, naming the project whose library was searched, and write nothing", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const successor = await library.recordDecision({ title: "Send through Postmark", text: "Postmark now.", status: "accepted" });
    const missing = "decision_000000000000";
    const refusal = (id: string) => ({ name: "DecisionRefusal", message: `${id} is not a live decision in project "${library.name}"` });
    const { cursor } = await library.changesSince(0);

    await assert.rejects(correct(library, missing, { title: "Renamed" }), refusal(missing), "correct");
    await assert.rejects(annotate(library, missing, { by: successor.id, note: "n" }), refusal(missing), "annotate's target");
    await assert.rejects(annotate(library, cover.id, { by: missing, note: "n" }), refusal(missing), "annotate's by");
    await assert.rejects(supersede(library, [cover.id], missing), refusal(missing), "supersede by id");
    const vanished: Library = { ...library, editNote: (async (id, fields, options) => (id === successor.id ? null : library.editNote(id, fields, options))) as Library["editNote"] };
    await assert.rejects(supersede(vanished, [cover.id], successor.id), refusal(successor.id), "supersede by an id gone between the read and the write");
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

async function withTwoInstances(body: (one: Library, two: Library) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const connections = [await connect({ url: testServerUrl() }), await connect({ url: testServerUrl() })] as const;
  try {
    await body(await connections[0].openProject(name), await connections[1].openProject(name));
  } finally {
    await Promise.all(connections.map((storytree) => storytree.close()));
    await dropTestDatabases([`storytree_${name}`]);
  }
}

async function atOnce(one: Library, two: Library, first: (library: Library) => Promise<unknown>, second: (library: Library) => Promise<unknown>): Promise<void> {
  const outsideTheFirst = AsyncLocalStorage.snapshot();
  let ask!: () => void;
  const asked = new Promise<void>((resolve) => (ask = resolve));
  let started: Promise<unknown> | undefined;
  let holding = 0;
  const other: Library = {
    ...two,
    inOneWrite: (work, options) => {
      ask();
      return two.inOneWrite(work, options);
    },
  };
  const held: Library = {
    ...one,
    inOneWrite: (work, options) =>
      one.inOneWrite(async () => {
        holding += 1;
        try {
          return await work();
        } finally {
          holding -= 1;
        }
      }, options),
    editNote: async (...given) => {
      if (started === undefined) {
        started = outsideTheFirst(() => second(other));
        started.catch(() => undefined);
        await (holding > 0 ? Promise.race([asked, started]) : started);
      }
      return one.editNote(...given);
    },
  };

  await first(held);
  assert.ok(started !== undefined, "the second annotation was started once the first was about to write");
  await started;
}

async function fieldsOf(library: Library, id: string) {
  const fields = (await library.decision(id))!.record.fields;
  const entries = (fields.supersedesClauses ?? []).map(({ decision, clauses }) => ({ decision, clauses: [...(clauses ?? [])].sort() }));
  return { paragraphs: fields.text.split("\n\n"), entries: entries.sort((one, two) => one.decision.localeCompare(two.decision)) };
}

test("31.37 two annotations of one target made at the same moment from separate library instances keep both notes in the target's text and both clauses in the superseding decision's supersedesClauses", async () => {
  await withTwoInstances(async (one, two) => {
    const { cover } = await shelf(one);
    const narrowing = await one.recordDecision({ title: "Transactional email only", text: "Mailgun sends receipts, never newsletters.", status: "accepted" });
    const annotating = (note: string, clause: string) => (library: Library) => annotate(library, cover.id, { by: narrowing.id, note, date: "2026-09-27", clauses: [clause], why: "Transactional email narrows it." });

    await atOnce(one, two, annotating("No newsletters.", "D1"), annotating("No attachments.", "D2"));

    const [original, ...notes] = (await fieldsOf(one, cover.id)).paragraphs;
    assert.equal(original, "Mailgun: the simplest API.");
    assert.equal(notes.length, 2, `both notes are in the text: ${JSON.stringify(notes)}`);
    const [attachments, newsletters] = notes.sort((left, right) => left.split(":* ")[1]!.localeCompare(right.split(":* ")[1]!));
    assert.match(attachments!, /^\*Annotated 2026-09-27 by .*"Transactional email only":\* No attachments\.$/);
    assert.match(newsletters!, /^\*Annotated 2026-09-27 by .*"Transactional email only":\* No newsletters\.$/);
    assert.deepEqual((await fieldsOf(one, narrowing.id)).entries, [{ decision: cover.id, clauses: ["D1", "D2"] }]);
  });
});

test("31.37 one superseding decision annotating two targets at the same moment from separate library instances keeps each target and its clauses in that decision's supersedesClauses", async () => {
  await withTwoInstances(async (one, two) => {
    const { cover } = await shelf(one);
    const other = await one.recordDecision({ title: "Log every email", text: "Every email sent is logged.", status: "accepted" });
    const narrowing = await one.recordDecision({ title: "Transactional email only", text: "Mailgun sends receipts, never newsletters.", status: "accepted" });
    const annotating = (target: string, clause: string, note: string) => (library: Library) => annotate(library, target, { by: narrowing.id, note, date: "2026-09-27", clauses: [clause], why: "Transactional email narrows it." });

    await atOnce(one, two, annotating(cover.id, "D1", "Receipts only."), annotating(other.id, "D2", "Log receipts too."));

    const expected = [{ decision: cover.id, clauses: ["D1"] }, { decision: other.id, clauses: ["D2"] }].sort((left, right) => left.decision.localeCompare(right.decision));
    assert.deepEqual((await fieldsOf(one, narrowing.id)).entries, expected);
    assert.deepEqual((await fieldsOf(one, cover.id)).paragraphs, ["Mailgun: the simplest API.", '*Annotated 2026-09-27 by ADR-0003 "Transactional email only":* Receipts only.']);
    assert.deepEqual((await fieldsOf(one, other.id)).paragraphs, ["Every email sent is logged.", '*Annotated 2026-09-27 by ADR-0003 "Transactional email only":* Log receipts too.']);
  });
});
