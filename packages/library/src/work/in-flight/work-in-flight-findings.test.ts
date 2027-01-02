import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Knowledge } from "../../knowledge/index.js";
import { connect } from "../../project/index.js";
import { flightOn } from "../index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { keepVoiceNotes, keepVoiceNotesIn } from "../../testing/voice-notes.js";
import { ARC, ASK, BACKENDS, BARE_WORK, laterThan, WORK } from "./testing/work-in-flight.js";
import { withLibrary } from "./testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("10.42 an increment that names a voice note of kind question, landed with a note and no pull request, records an FYI of what it found, answering that note; one with a pull request, not landed, naming no note, or whose findings were raised as new questions since it was opened, named in its note or its body, records none", () => withLibrary(backend, async ({ flight, records, transactions }) => {
    await keepVoiceNotes(transactions, { "voice.note_c8ff1fd5c25c": "question", "voice.note_aee6429a7a68": "question" });
    const fyis = async () => (await transactions.list("fyi")).map(({ fields }) => fields);
    const arc = await flight.createArc(ARC);
    const findings = "Findings: all junk, no real change.";
    const check = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Check main", body: "From a voice note (note voice.note_c8ff1fd5c25c)." });
    await flight.closeIncrement(check.id, { note: findings, disposition: "landed" }, { actor: "session:lane" });
    const [fyi, ...more] = await fyis();
    assert.deepEqual(more, []);
    assert.deepEqual({ ...fyi, at: undefined }, { title: "What your answer found: Check main", what: findings, about: check.id, by: "session:lane", at: undefined, answers: "voice.note_c8ff1fd5c25c" }, "it carries the findings, about the increment, answering the voice note, unheard");

    const born = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Born closed", body: "From voice.note_aee6429a7a68.", outcome: { note: "Done by hand", disposition: "landed" } });
    assert.deepEqual((await fyis()).map(({ about }) => about).sort(), [check.id, born.id].sort(), "work recorded already closed counts too");
    const answersOf = async (id: string) => (await fyis()).find(({ about }) => about === id)?.answers;
    assert.equal(await answersOf(born.id), "voice.note_aee6429a7a68", "work recorded already closed answers the note too");

    const built = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Built", body: "From voice.note_c8ff1fd5c25c." });
    await flight.closeIncrement(built.id, { pr: "#9", note: "Built it", disposition: "landed" });
    const dropped = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Dropped", body: "From voice.note_c8ff1fd5c25c." });
    await flight.closeIncrement(dropped.id, { note: "Overtaken", disposition: "withdrawn" });
    const plain = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.closeIncrement(plain.id, { note: "Checked", disposition: "landed" });
    assert.equal((await fyis()).length, 2, "a pull request shows it, a close that did not land found nothing, and work naming no note is not his answer");
    const asked = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Asked", body: "From voice.note_c8ff1fd5c25c." });
    await flight.closeIncrement(asked.id, { note: "Raised question_423692e9d7da: the rest is his call.", disposition: "landed" });
    assert.equal((await fyis()).length, 2, "a result that is a new question reaches him as that question, not again as an FYI");

    const aboutIt = async (id: string) => (await fyis()).filter(({ about }) => about === id).length;
    const later = () => laterThan({ createdAt: new Date().toISOString() });
    const research = await records.create("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
    const voiced = { ...BARE_WORK, body: "From voice.note_c8ff1fd5c25c." };
    const claimed = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Claimed then asked", links: [research.id] });
    await flight.advanceIncrement(claimed.id, "active");
    await later();
    const raised = await flight.raiseQuestion({ arc: arc.id, ...ASK, context: `Found while doing ${claimed.id}` });
    await flight.editIncrement(claimed.id, { appendBody: `Raised ${raised.id}.` });
    await flight.closeIncrement(claimed.id, { note: `Raised ${raised.id}: the rest is his call.`, disposition: "landed" });
    assert.equal(await aboutIt(claimed.id), 0, "a question naming the increment, raised since it was claimed and written into its body before the close, is the findings reaching him");

    const studied = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Studied then asked", links: [research.id] });
    await flight.advanceIncrement(studied.id, "active");
    await later();
    const cited = await flight.raiseQuestion({ arc: arc.id, ...ASK, links: [research.id] });
    await flight.editIncrement(studied.id, { appendBody: `Raised ${cited.id}.` });
    await flight.closeIncrement(studied.id, { note: `Raised ${cited.id}: the rest is his call.`, disposition: "landed" });
    assert.equal(await aboutIt(studied.id), 0, "a question linking research the increment links counts the same");

    const unrelated = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Unrelated question" });
    await flight.advanceIncrement(unrelated.id, "active");
    await later();
    const elsewhere = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    await flight.editIncrement(unrelated.id, { appendBody: `Settled on ${elsewhere.id}.` });
    await flight.closeIncrement(unrelated.id, { note: `Mentions ${elsewhere.id} only.`, disposition: "landed" });
    assert.equal(await aboutIt(unrelated.id), 1, "a question raised since it was claimed that neither names the increment nor links its research is not its findings");

    const older = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Asked before opening" });
    const before = await flight.raiseQuestion({ arc: arc.id, ...ASK, context: `Raised for ${older.id}` });
    await flight.editIncrement(older.id, { appendBody: `Settled on ${before.id}.` });
    await later();
    await flight.advanceIncrement(older.id, "active");
    await flight.closeIncrement(older.id, { note: `Settled on ${before.id}: nothing more found.`, disposition: "landed" });
    assert.equal(await aboutIt(older.id), 1, "a question raised before the increment was opened is not its findings, so the FYI is still written");
  }));

  test("10.42 a landed close records no FYI when its body and links name no voice note of kind question: only a note of another kind, only an owner question, or a note no library holds, closed or born closed", () => withLibrary(backend, async ({ flight, transactions }) => {
    const others = { "voice.note_c00000000001": "change", "voice.note_c00000000002": "instruction", "voice.note_c00000000003": "answer", "voice.note_c00000000004": "decision", "voice.note_c00000000005": "idea" } as const;
    await keepVoiceNotes(transactions, others);
    const arc = await flight.createArc(ARC);
    const froms = [
      ...Object.entries(others).map(([id, kind]) => [`a ${kind} note`, `From ${id}.`] as const),
      ["an owner question alone", "Settled on question_0dd10e796878 (option A)."] as const,
      ["a note no library holds", "From voice.note_000000000000."] as const,
    ];
    for (const [title, body] of froms) {
      const later = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title, body });
      await flight.closeIncrement(later.id, { note: "Done", disposition: "landed" });
      await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: `${title}, born closed`, body, outcome: { note: "Done", disposition: "landed" } });
    }
    assert.deepEqual((await transactions.list("fyi")).map(({ fields }) => fields.title), []);
  }));

  test("10.42 naming several notes, the FYI answers the first of kind question its body or links name, passing over an earlier note of another kind and an owner question", () => withLibrary(backend, async ({ flight, transactions }) => {
    await keepVoiceNotes(transactions, { "voice.note_c00000000001": "change", "voice.note_a00000000001": "question", "voice.note_a00000000002": "question" });
    const arc = await flight.createArc(ARC);
    const close = async (title: string, fields: { body: string; links?: string[] }) => {
      const increment = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title, ...fields });
      await flight.closeIncrement(increment.id, { note: "Found it", disposition: "landed" });
      return (await transactions.list("fyi")).filter((one) => one.fields.about === increment.id).map(({ fields: one }) => one.answers);
    };
    assert.deepEqual(await close("In the body", { body: "Settled on question_0dd10e796878, from voice.note_c00000000001, voice.note_a00000000001 and voice.note_a00000000002." }), ["voice.note_a00000000001"]);
    assert.deepEqual(await close("In the links", { body: "The steps.", links: ["voice.note_a00000000002"] }), ["voice.note_a00000000002"]);
    assert.deepEqual(await close("Another kind first", { body: "From voice.note_c00000000001.", links: ["voice.note_a00000000002"] }), ["voice.note_a00000000002"]);
  }));

  test("10.42 an increment closed while it still waits for the owner records no FYI, while one whose owner wait was cleared, or that waits only for an event, records it", () => withLibrary(backend, async ({ flight, transactions }) => {
    await keepVoiceNotes(transactions, { "voice.note_a00000000001": "question" });
    const arc = await flight.createArc(ARC);
    const add = (title: string) => flight.addIncrement({ arc: arc.id, ...BARE_WORK, title, body: "From voice.note_a00000000001." });
    const owner = { releaser: "owner", note: "sign in to the store", why: "the build is published" } as const;
    const [waiting, cleared, event] = [await add("Still waits for him"), await add("His wait cleared"), await add("Waits for an event")];
    await flight.addWaitFor(waiting.id, owner);
    await flight.addWaitFor(cleared.id, owner);
    await flight.removeWaitFor(cleared.id, "owner");
    await flight.addWaitFor(event.id, { releaser: "event", note: "the nightly run", checkBack: "2099-01-01" });
    for (const { id } of [waiting, cleared, event]) await flight.closeIncrement(id, { note: "Done", disposition: "landed" });
    assert.deepEqual((await transactions.list("fyi")).map(({ fields }) => fields.title).sort(), ["What your answer found: His wait cleared", "What your answer found: Waits for an event"]);
  }));

  test("10.42 an increment whose answer became a research report records no FYI beside the report's: a research record its body, links or close note names stops it when that record names the increment in its links or text, or, born closed, names the question note; a study that names neither, or that the increment does not name, stops nothing", () => withLibrary(backend, async ({ flight, records, transactions }) => {
    const note = "voice.note_a00000000001";
    await keepVoiceNotes(transactions, { [note]: "question" });
    const knowledge = new Knowledge(records);
    const arc = await flight.createArc(ARC);
    const study = async (title: string, { links, ...text }: { links?: string[]; findings?: string; description?: string } = {}) => {
      const { id } = await knowledge.writeKnowledge("research", { title, description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough", ...text });
      if (links !== undefined) await records.edit(id, { links });
      return id;
    };
    const add = (title: string, body = `From ${note}.`) => flight.addIncrement({ arc: arc.id, ...BARE_WORK, title, body });
    const close = (id: string, words = "Done") => flight.closeIncrement(id, { note: words, disposition: "landed" });
    const born = (title: string, research: string) => flight.addIncrement({ arc: arc.id, ...BARE_WORK, title, body: `From ${note}. Reported in ${research}.`, outcome: { note: "Done", disposition: "landed" } });

    const inBody = await add("Report in the body");
    const linking = await study("Links the increment", { links: [inBody.id] });
    await flight.editIncrement(inBody.id, { appendBody: `Reported in ${linking}.` });
    await close(inBody.id);

    const inLinks = await add("Report in the links");
    const inFindings = await study("Findings name the increment", { findings: `Done by ${inLinks.id}: one is fast enough` });
    await flight.editIncrement(inLinks.id, { links: [inFindings] });
    await close(inLinks.id);

    const inNote = await add("Report in the close note");
    const inDescription = await study("Description names the increment", { description: `What ${inNote.id} found` });
    await close(inNote.id, `Reported in ${inDescription}.`);

    const bornLinking = await study("Links the note", { links: [note] });
    await born("Born closed, report links the note", bornLinking);
    const bornTelling = await study("Findings name the note", { findings: `Answers ${note}: one is fast enough` });
    await born("Born closed, report names the note", bornTelling);

    const background = await study("Cited as background");
    const cited = await add("Cites background", `From ${note}. Background: ${background}.`);
    await close(cited.id);

    const noted = await add("Cites a study of the note");
    const later = await study("Later study of the note", { links: [note], findings: `Read ${note}` });
    await flight.editIncrement(noted.id, { appendBody: `Background: ${later}.` });
    await close(noted.id);

    const unnamed = await add("Names no study");
    const naming = await study("Names the increment unasked", { links: [unnamed.id] });
    await close(unnamed.id);

    await born("Born closed, cites background", background);

    const reports = [linking, inFindings, inDescription, bornLinking, bornTelling, background, later, naming];
    const written = (await transactions.list("fyi")).map(({ fields }) => fields);
    assert.deepEqual(written.filter(({ about }) => String(about).startsWith("research_")).map(({ about }) => about).sort(), [...reports].sort(), "each report reaches him by itself");
    assert.deepEqual(
      written.filter(({ about }) => !String(about).startsWith("research_")).map(({ title }) => title).sort(),
      ["Born closed, cites background", "Cites a study of the note", "Cites background", "Names no study"].map((title) => `What your answer found: ${title}`),
    );
  }));
});

test("10.42 in a product's library the note is read from its factory's: a close naming the factory's question note, or a question note of the product's own, records an FYI answering it, and one naming the factory's note of another kind, or a note neither holds, records none, with the system switches or without", async (t) => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${factory}`, `storytree_${product}`]);
    }
  });
  await (await storytree.openProject(factory)).lineage.markFactory();
  const before = await storytree.openProject(product);
  await before.lineage.recordFactory(factory);
  await before.close();
  await keepVoiceNotesIn(factory, { "voice.note_a00000000001": "question", "voice.note_c00000000001": "change" });
  await keepVoiceNotesIn(product, { "voice.note_a00000000002": "question" });

  for (const [how, options] of [["plain", {}], ["switched", { system: { off: [], on: [] } }]] as const) {
    const opened = await storytree.openProject(product, options);
    const flight = flightOn(opened.records, opened.work);
    const arc = await flight.createArc(ARC);
    const answered: (string | undefined)[][] = [];
    for (const note of ["voice.note_a00000000001", "voice.note_a00000000002", "voice.note_c00000000001", "voice.note_000000000000"]) {
      const increment = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: note, body: `From ${note}.` });
      await flight.closeIncrement(increment.id, { note: "Done", disposition: "landed" });
      answered.push((await opened.records.list("fyi")).filter(({ fields }) => fields.about === increment.id).map(({ fields }) => fields.answers));
    }
    assert.deepEqual(answered, [["voice.note_a00000000001"], ["voice.note_a00000000002"], [], []], how);
    await opened.close();
  }
});
