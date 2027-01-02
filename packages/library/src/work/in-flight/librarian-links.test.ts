import assert from "node:assert/strict";
import { test } from "node:test";

import { MissingReferenceError } from "../../records/index.js";
import type { Library, SchemaRecord } from "../../index.js";
import { withLibrary } from "../../librarian/testing/pg.js";
import { link } from "../../librarian/links.js";

async function shelf(library: Library) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  return { capability };
}

function wholeProject(library: Library, title: string) {
  return library.recordDecision({ title, text: `${title}, for every part of the project.`, status: "accepted" });
}

test("35.2 link makes a question, open or settled, rest on a note, keeping its other links, and linking again writes nothing; a question linking the plan is refused", async () => {
  await withLibrary(async (library) => {
    const { capability } = await shelf(library);
    const tdd = await wholeProject(library, "Minimal viable TDD");
    const spec = await wholeProject(library, "The MVP spec");

    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const question = await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" });
    await link(library, question.id, tdd.id);
    await library.settleQuestion(question.id, { answer: "Mailgun" });
    await link(library, question.id, spec.id);
    assert.deepEqual(((await library.get(question.id)) as SchemaRecord<"question"> | null)?.fields.links, [tdd.id, spec.id], "a settled question still gains a link");
    const settled = (await library.changesSince(0)).cursor;
    await link(library, question.id, spec.id);
    await assert.rejects(link(library, question.id, capability.id), /capability/);
    assert.deepEqual((await library.changesSince(settled)).changes, []);
  });
});

test("35.14 · link makes an arc or an increment link a research record, appending to the links it has, and linking again writes nothing; an arc or increment linking anything but research is refused", async () => {
  await withLibrary(async (library) => {
    const research = (title: string) =>
      library.writeKnowledge("research", { title, description: `${title}, measured`, researched: "2026-12-03", findings: "Cookies are blocked in embedded views." });
    const first = await research("Cookie behaviour in embedded views");
    const second = await research("Session storage in embedded views");
    const decision = await wholeProject(library, "Arcs hold increments");
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green", links: [decision.id] });
    const linksOf = async (id: string) => ((await library.get(id))?.fields as { links?: string[] }).links;

    await link(library, increment.id, first.id);
    assert.deepEqual(await linksOf(increment.id), [decision.id, first.id], "an increment keeps the link it had");
    await link(library, arc.id, first.id);
    await link(library, arc.id, second.id);
    assert.deepEqual(await linksOf(arc.id), [first.id, second.id], "an arc gains a research record, and a second keeps the first");

    const { cursor } = await library.changesSince(0);
    await link(library, increment.id, first.id);
    await link(library, arc.id, second.id);
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "linking the same research again writes nothing");

    await assert.rejects(link(library, arc.id, decision.id), /research/);
    await assert.rejects(link(library, increment.id, decision.id), /research/);
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "a refused link writes nothing");
    assert.deepEqual(await linksOf(increment.id), [decision.id, first.id]);
    assert.deepEqual(await linksOf(arc.id), [first.id, second.id]);

    const gone = await research("Retired research");
    await library.retire(gone.id, "overtaken");
    const afterRetire = (await library.changesSince(0)).cursor;
    for (const missing of ["research_000000000000", gone.id]) {
      await assert.rejects(link(library, arc.id, missing), new RegExp(`there is no live record ${missing}`));
      await assert.rejects(link(library, increment.id, missing), new RegExp(`there is no live record ${missing}`));
      const fields = { title: "Relaunch", intent: "Ship sign-up", endState: "Visitors can sign up", links: [first.id, missing] };
      await assert.rejects(library.createArc(fields), (error: unknown) => error instanceof MissingReferenceError && error.field === "links" && error.id === missing);
      await assert.rejects(library.editArc(arc.id, { links: [first.id, missing] }), (error: unknown) => error instanceof MissingReferenceError && error.field === "links" && error.id === missing);
    }
    assert.deepEqual((await library.changesSince(afterRetire)).changes, [], "a refused link or arc write leaves nothing written");
    assert.deepEqual(await linksOf(arc.id), [first.id, second.id]);

    const born = await library.createArc({ title: "Relaunch", intent: "Ship sign-up", endState: "Visitors can sign up", links: [first.id] });
    assert.deepEqual(await linksOf(born.id), [first.id], "an arc is created already linking live research");
  });
});

test("35.16 · a link from an arc or increment naming an id no live record carries is refused naming the project whose library was searched, writing nothing", async () => {
  await withLibrary(async (library) => {
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const increment = await library.addIncrement({ title: "Choose a mailer", arc: arc.id, objective: "o", body: "b" });
    const gone = await wholeProject(library, "Send through Postmark");
    await library.retire(gone.id, "overtaken");
    const { cursor } = await library.changesSince(0);
    const noRecord = (id: string) => ({ name: "LibrarianRefusal", message: `there is no live record ${id} in project "${library.name}"` });

    for (const missing of ["research_000000000000", gone.id]) {
      await assert.rejects(link(library, arc.id, missing), noRecord(missing), "a link from an arc");
      await assert.rejects(link(library, increment.id, missing), noRecord(missing), "a link from an increment");
    }
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("35.16 · a link from a question, an arc or an increment whose record is gone when the write reaches it is refused naming the project whose library was searched", async () => {
  await withLibrary(async (library) => {
    const spec = await wholeProject(library, "The MVP spec");
    const research = await library.writeKnowledge("research", { title: "Cookie behaviour", description: "Cookies, measured", researched: "2026-12-03", findings: "Blocked in embedded views." });
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const increment = await library.addIncrement({ title: "Choose a mailer", arc: arc.id, objective: "o", body: "b" });
    const question = await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" });
    const vanished: Library = { ...library, editQuestion: async () => null, editNote: async () => null, editArc: async () => null, editIncrement: async () => null };

    const outcome = (from: string, to: string) => link(vanished, from, to).then(
      () => "linked",
      (error: Error) => `${error.name}: ${error.message}`,
    );
    const refusal = (kind: string, id: string) => `LibrarianRefusal: there is no live ${kind} ${id} in project "${library.name}"`;

    assert.deepEqual(
      [await outcome(question.id, spec.id), await outcome(arc.id, research.id), await outcome(increment.id, research.id)],
      [refusal("question", question.id), refusal("arc", arc.id), refusal("increment", increment.id)],
    );
  });
});
