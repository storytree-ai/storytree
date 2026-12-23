import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { Library } from "../../index.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import type { DoorWords } from "../../verbs/verb.js";

import { withLibrary } from "../../testing/pg.js";
import { librarianTools, type ToolAnswer, type ToolCall } from "../../librarian/index.js";
import { ADR_FAMILY, supersede } from "./index.js";


async function shelf(library: Library) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  const cover = await library.recordDecision({ title: "Send through Mailgun", text: "Mailgun: the simplest API.", status: "accepted", frontCoverOf: capability.id, loadBearing: true });
  return { capability, cover };
}

async function textsOf(library: Library, id: string): Promise<unknown[]> {
  return (await library.changesSince(0)).changes.filter((change) => change.recordId === id).map((change) => change.record.fields.text);
}

test("31.13 supersede records an accepted successor that takes the old one's shelf and load-bearing mark, and the old one stays readable as superseded", async () => {
  await withLibrary(async (library) => {
    const { capability, cover } = await shelf(library);
    const other = await library.recordDecision({ title: "Log every email", text: "Every email sent is logged.", status: "accepted" });

    const successor = await supersede(library, [cover.id, other.id], { title: "Send through Postmark", text: "Postmark, with its logs, replaces Mailgun." }, undefined, { [cover.id]: "Postmark replaces Mailgun.", [other.id]: "Postmark keeps the logs." });

    assert.equal(successor.fields.status, "accepted");
    assert.deepEqual(successor.fields.supersedes, [cover.id, other.id]);
    assert.deepEqual((await library.frontCovers(capability.id)).map((decision) => decision.id), [successor.id]);
    assert.deepEqual(successor.fields.frontCoverOf, [capability.id], "the shelf as a one-id list");
    assert.equal((await library.decision(successor.id))?.record.fields.loadBearing, true);
    const old = await library.decision(cover.id);
    assert.equal(old?.status, "superseded");
    assert.equal(old?.record.fields.text, "Mailgun: the simplest API.");
    assert.notEqual(old?.record.fields.loadBearing, true);
  });
});

test("31.13 supersede gives a new successor naming neither the first old one's whole shelf list, or its whole-project mark, and a successor naming either keeps only its own", async () => {
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const login = await library.addCapability({ title: "Login", story: story.id });
    const two = await library.recordDecision({ title: "Send through Mailgun", text: "Mailgun: the simplest API.", status: "accepted", frontCoverOf: [login.id, form.id] });
    const rest = await library.recordDecision({ title: "Log every email", text: "Every email sent is logged.", status: "accepted", frontCoverOf: story.id });
    const whole = await library.recordDecision({ title: "Everything is tested", text: "Every change carries a test.", status: "accepted", wholeProject: true });
    const bare = await library.recordDecision({ title: "Mail is polite", text: "Say please.", status: "accepted", wholeProject: true });

    const listed = await supersede(library, [two.id, rest.id], { title: "Send through Postmark", text: "Postmark replaces Mailgun." }, undefined, { [two.id]: "Postmark replaces Mailgun.", [rest.id]: "Postmark keeps the logs." });
    assert.deepEqual(listed.fields.frontCoverOf, [login.id, form.id], "the first old one's whole list, in its order");
    assert.equal(listed.fields.wholeProject, undefined);
    assert.deepEqual((await library.frontCovers(form.id)).map(({ id }) => id), [listed.id]);
    assert.deepEqual((await library.frontCovers(login.id)).map(({ id }) => id), [listed.id]);
    assert.deepEqual((await library.frontCovers(story.id)).map(({ id }) => id), [], "the second old one's shelf holds nothing, it is superseded and the successor is not on it");

    const marked = await supersede(library, [whole.id], { title: "Everything is tested twice", text: "Twice." }, undefined, { [whole.id]: "Twice replaces once." });
    assert.equal(marked.fields.wholeProject, true, "the first old one's whole-project mark");
    assert.equal(marked.fields.frontCoverOf, undefined);

    const own = await supersede(library, [bare.id], { title: "Mail is polite on a shelf", text: "Say please.", frontCoverOf: form.id }, undefined, { [bare.id]: "It sits on a shelf now." });
    assert.deepEqual(own.fields.frontCoverOf, [form.id], "its own shelf");
    assert.equal(own.fields.wholeProject, undefined, "the old one's mark is not inherited by a successor with a shelf");

    const ownMark = await library.recordDecision({ title: "Mail is polite", text: "Say please always.", status: "accepted", frontCoverOf: [form.id, login.id] });
    const markedOwn = await supersede(library, [ownMark.id], { title: "Mail is polite everywhere", text: "Say please.", wholeProject: true }, undefined, { [ownMark.id]: "It is about the whole project now." });
    assert.equal(markedOwn.fields.wholeProject, true);
    assert.equal(markedOwn.fields.frontCoverOf, undefined, "the old one's shelves are not inherited by a successor with the mark");
  });
});

test("31.13 supersede accepts an existing successor through the tool, preserving its history and links without making a duplicate", async () => {
  await withLibrary(async (library) => {
    const { capability, cover } = await shelf(library);
    const earlier = await library.recordDecision({ title: "Send nothing", text: "No email yet.", status: "accepted" });
    const successor = await library.recordDecision({
      title: "Send through Postmark", text: "Postmark replaces Mailgun.", status: "accepted", supersedes: [earlier.id], links: [earlier.id], justifications: { [earlier.id]: "Postmark replaces sending nothing." },
      authority: { basis: "owner-directed", ownerSaid: "Use Postmark", scribedBy: "owner", at: "2026-10-06T00:00:00.000Z" },
    });
    const before = (await library.changesSince(0)).cursor;
    const call: ToolCall = { library, project: library.name, folder: ".", caller: { session: "curator" }, writer: { actor: "curator" }, log: { lines: async () => [] } };
    let invoke: (() => Promise<ToolAnswer>) | undefined;
    librarianTools().registerTools!((name, _description, input, act) => {
      if (name === "supersede") invoke = () => act(input.parse({ olds: [cover.id, earlier.id, cover.id], successor: successor.id, justifications: { [cover.id]: "Postmark replaces Mailgun." } }), call);
    });
    assert.ok(invoke);

    const answer = await invoke();

    assert.equal(answer.data?.id, successor.id);
    assert.deepEqual((await library.get(successor.id))?.fields, {
      ...successor.fields, supersedes: [earlier.id, cover.id], frontCoverOf: [capability.id], loadBearing: true,
      justifications: { [earlier.id]: "Postmark replaces sending nothing.", [cover.id]: "Postmark replaces Mailgun." },
    });
    assert.deepEqual((await library.list("decision")).map(({ id }) => id).sort(), [cover.id, earlier.id, successor.id].sort());
    for (const id of [cover.id, earlier.id]) {
      const old = await library.decision(id);
      assert.equal(old?.status, "superseded");
      assert.deepEqual(old?.supersededBy, [successor.id]);
    }
    assert.notEqual((await library.decision(cover.id))?.record.fields.loadBearing, true);
    assert.deepEqual((await library.frontCovers(capability.id)).map(({ id }) => id), [successor.id]);
    assert.deepEqual(await textsOf(library, successor.id), [successor.fields.text, successor.fields.text]);
    assert.ok((await library.history({ since: before })).every(({ actor }) => actor === "curator"));
  });
});

test("31.13 an existing successor keeps its own shelf and load-bearing mark when another decision is added", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const { capability, cover: successor } = await shelf(library);
    await supersede(library, [cover.id], successor.id, undefined, { [cover.id]: "The newer cover replaces it." });
    await supersede(library, [cover.id], successor.id);
    assert.deepEqual((await library.get(successor.id))?.fields, { ...successor.fields, supersedes: [cover.id], justifications: { [cover.id]: "The newer cover replaces it." } });
    assert.deepEqual((await library.frontCovers(capability.id)).map(({ id }) => id), [successor.id]);
  });
});

test("31.13 existing supersession refuses invalid decisions and loops before any write", async () => {
  await withLibrary(async (library) => {
    const { cover } = await shelf(library);
    const proposal = await library.recordDecision({ title: "Proposal", text: "Maybe.", status: "proposed" });
    const retired = await library.recordDecision({ title: "Retired", text: "Gone.", status: "accepted" });
    await library.retire(retired.id, "Wrongly recorded");
    const definition = await library.defineTerm({ term: "Email", meaning: "A message." });
    await library.recordDecision({ title: "Successor", text: "Replaces Mailgun.", status: "accepted", supersedes: [cover.id], justifications: { [cover.id]: "It replaces Mailgun." } });
    const current = await library.recordDecision({ title: "Current", text: "Independent decision.", status: "accepted" });
    await library.editNote(proposal.id, { supersedes: [current.id], justifications: { [current.id]: "The proposal would replace it." } });
    const { cursor } = await library.changesSince(0);
    for (const id of ["decision_missing", retired.id, definition.id, proposal.id, cover.id]) {
      await assert.rejects(supersede(library, [current.id], id, undefined, { [current.id]: "Refused before it is written." }), /live.*decision|accepted/);
    }
    for (const id of ["decision_missing", retired.id, definition.id]) {
      await assert.rejects(supersede(library, [id], current.id, undefined, { [id]: "Refused before it is written." }), /supersedes.*decision/);
    }
    await assert.rejects(supersede(library, [current.id], current.id, undefined, { [current.id]: "A loop, refused." }), /supersession loop/);
    await assert.rejects(supersede(library, [proposal.id], current.id, undefined, { [proposal.id]: "A loop, refused." }), /supersession loop/);
    assert.equal((await library.decision(cover.id))?.record.fields.loadBearing, true);
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("31.14 a decision superseded by `adr new --supersedes` leaves `adr list --load-bearing`, and its successor takes the mark and the shelf as supersede leaves them", async () => {
  await withLibrary(async (library) => {
    const { capability, cover } = await shelf(library);
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { library, project: library.name, session: "s", folder: ".", writer: { actor: "session:s" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
    const adr = (name: string) => ADR_FAMILY.verbs.find((one) => "name" in one.command && one.command.name === name)!;

    await adr("new").act({ title: "Send through Postmark", text: "Postmark replaces Mailgun.", status: "accepted", supersedes: cover.id, why: [`${cover.id}=Postmark replaces Mailgun.`], decided: "2026-11-04" }, context, words);

    const [successor] = (await library.decisions()).filter((view) => view.record.fields.title === "Send through Postmark");
    const listed = (await adr("list").act({ "load-bearing": true }, context, words)).text;
    assert.doesNotMatch(listed, new RegExp(cover.id), "the superseded decision is off the load-bearing list");
    assert.match(listed, new RegExp(successor!.record.id), "and its successor is on it");
    assert.equal(successor?.record.fields.loadBearing, true);
    assert.equal(successor?.record.fields.decided, "2026-11-04", "the successor keeps the fields adr new gave it");
    assert.deepEqual((await library.frontCovers(capability.id)).map(({ id }) => id), [successor!.record.id]);
    assert.equal((await library.decision(cover.id))?.status, "superseded");

    const plain = await library.recordDecision({ title: "Log every email", text: "Every email sent is logged.", status: "accepted" });
    await adr("new").act({ title: "Log email for a month", text: "Kept a month.", status: "accepted", "whole-project": true, supersedes: plain.id, why: [`${plain.id}=A month replaces every email.`] }, context, words);
    await adr("new").act({ title: "Log and keep every email", text: "Kept a year.", status: "accepted", "whole-project": true, supersedes: plain.id, why: [`${plain.id}=A year replaces every email.`], "load-bearing": true }, context, words);
    const marks = Object.fromEntries((await library.decisions()).map((view) => [view.record.fields.title, view.record.fields.loadBearing === true]));
    assert.equal(marks["Log email for a month"], false, "a successor of decisions without the mark gets none");
    assert.equal(marks["Log and keep every email"], true, "and one marked load-bearing keeps it");
  });
});

test("31.13 `adr new --supersedes`, naming no shelf and no mark, files the successor on the first replaced decision's whole shelf list, or marks it whole-project as that one was", async () => {
  await withLibrary(async (library) => {
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { library, project: library.name, session: "s", folder: ".", writer: { actor: "session:s" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
    const adr = (name: string) => ADR_FAMILY.verbs.find((one) => "name" in one.command && one.command.name === name)!;
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const two = await library.recordDecision({ title: "Send through Mailgun", text: "Mailgun: the simplest API.", status: "accepted", frontCoverOf: [form.id, story.id] });
    const whole = await library.recordDecision({ title: "Everything is tested", text: "Every change carries a test.", status: "accepted", wholeProject: true });
    const { cursor } = await library.changesSince(0);

    await adr("new").act({ title: "Send through Postmark", text: "Postmark replaces Mailgun.", status: "accepted", supersedes: two.id, why: [`${two.id}=Postmark replaces Mailgun.`] }, context, words);
    await adr("new").act({ title: "Everything is tested twice", text: "Twice.", status: "accepted", supersedes: whole.id, why: [`${whole.id}=Twice replaces once.`] }, context, words);

    const named = (title: string) => (library.decisions()).then((views) => views.find((view) => view.record.fields.title === title)!.record.fields);
    assert.deepEqual((await named("Send through Postmark")).frontCoverOf, [form.id, story.id]);
    assert.equal((await named("Everything is tested twice")).wholeProject, true);
    assert.equal((await named("Everything is tested twice")).frontCoverOf, undefined);
    assert.ok((await library.changesSince(cursor)).changes.length > 0, "written");
  });
});

test("31.14 a decision superseded through `library new`, `library edit` or `adr push` leaves `adr list --load-bearing`, its successor carrying the mark and the shelf", async () => {
  await withLibrary(async (library) => {
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { library, project: library.name, session: "s", folder: process.cwd(), writer: { actor: "session:s" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
    const verbOf = (family: string, name: string) => LIBRARY_FAMILIES.find((one) => one.name === family)!.verbs.find((one) => "name" in one.command && one.command.name === name)!;
    const superseded = async (doorWrites: (old: string) => Promise<string>) => {
      const { capability, cover } = await shelf(library);
      const successor = await doorWrites(cover.id);
      const listed = (await verbOf("adr", "list").act({ "load-bearing": true }, context, words)).text;
      assert.doesNotMatch(listed, new RegExp(cover.id), "the superseded decision is off the load-bearing list");
      assert.match(listed, new RegExp(successor), "and its successor is on it");
      assert.deepEqual((await library.frontCovers(capability.id)).map(({ id }) => id), [successor], "the successor takes the shelf");
    };

    await superseded(async (old) => {
      await verbOf("library", "new").act({ "<kind>": "decision", "<fields>": { title: "Send through Postmark", text: "Postmark replaces Mailgun.", status: "accepted", supersedes: old, justifications: JSON.stringify({ [old]: "Postmark replaces Mailgun." }), authority: JSON.stringify({ basis: "agent-derived", scribedBy: "s", at: "2026-11-04T12:00:00.000Z" }) } }, context, words);
      return (await library.decisions()).find((view) => view.record.fields.title === "Send through Postmark")!.record.id;
    });
    await superseded(async (old) => {
      const successor = await library.recordDecision({ title: "Send through Resend", text: "Resend replaces Mailgun.", status: "accepted" });
      await verbOf("library", "edit").act({ "<id>": successor.id, "<fields>": { supersedes: old, justifications: JSON.stringify({ [old]: "Resend replaces Mailgun." }) } }, context, words);
      return successor.id;
    });
    await superseded(async (old) => {
      const successor = await library.recordDecision({ title: "Send through SES", text: "SES replaces Mailgun.", status: "accepted" });
      const file = path.join(mkdtempSync(path.join(tmpdir(), "adr-push-")), "successor.md");
      await verbOf("adr", "pull").act({ decision: successor.id, out: file }, context, words);
      writeFileSync(file, readFileSync(file, "utf8").replace('status: "accepted"', `status: "accepted"\nsupersedes: ${JSON.stringify([old])}\njustifications: ${JSON.stringify({ [old]: "SES replaces Mailgun." })}`));
      await verbOf("adr", "push").act({ decision: successor.id, file }, context, words);
      return successor.id;
    });
  });
});

test("31.14 a supersede that fails part-way leaves neither the successor nor the old decision changed", async () => {
  await withLibrary(async (library) => {
    const { capability, cover } = await shelf(library);
    const { cursor } = await library.changesSince(0);
    let asked = 0;
    const failing = { actor: "curator", outsideRead: async () => {
      asked += 1;
      if (asked > 1) throw new Error("the connection dropped");
      return [];
    } };

    await assert.rejects(supersede(library, [cover.id], { title: "Send through Postmark", text: "Postmark replaces Mailgun." }, failing, { [cover.id]: "Postmark replaces Mailgun." }), /connection dropped/);

    assert.equal(asked, 2, "it failed after the successor's write, before the old decision's");
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");
    assert.equal((await library.decision(cover.id))?.record.fields.loadBearing, true);
    assert.deepEqual((await library.frontCovers(capability.id)).map(({ id }) => id), [cover.id]);
  });
});

test("31.15 a new decision written proposed, through `adr new` or `library new decision`, is refused pointing to an open question, and nothing is written", async () => {
  await withLibrary(async (library) => {
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { library, project: library.name, session: "s", folder: process.cwd(), writer: { actor: "session:s" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
    const verbOf = (family: string, name: string) => LIBRARY_FAMILIES.find((one) => one.name === family)!.verbs.find((one) => "name" in one.command && one.command.name === name)!;
    const { cursor } = await library.changesSince(0);

    await assert.rejects(verbOf("adr", "new").act({ title: "Ship on Tuesdays", text: "Quietest day.", status: "proposed", "whole-project": true }, context, words), /ADR-1607 D3[\s\S]*question new/);
    await assert.rejects(verbOf("library", "new").act({ "<kind>": "decision", "<fields>": { title: "Ship on Tuesdays", text: "Quietest day.", status: "proposed", wholeProject: "true" } }, context, words), /ADR-1607 D3[\s\S]*question new/);

    assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");
  });
});
