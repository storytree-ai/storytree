import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { VerbRefusal, type DoorWords } from "../../verbs/verb.js";

import { connect, useStoryKinds, type Library } from "../../index.js";
import { connect as connectProject } from "../../project/index.js";
import { SchemaError } from "../../records/index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { fileSlip, slip } from "../../testing/slip-kind.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { commandInput } from "../../verbs/command-input.js";
import { withStorytree } from "../../testing/library-api.js";
import { ADR_FAMILY } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("31.11 · the library declares the `adr` family the command line lists 4th: a pulled decision pushed back unedited writes nothing and never asks for the writer, and an edited title writes that field alone", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  const folder = mkdtempSync(path.join(tmpdir(), "library-adr-"));
  t.after(async () => {
    rmSync(folder, { recursive: true, force: true });
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);

  assert.equal(LIBRARY_FAMILIES.find((family) => family.name === "adr"), ADR_FAMILY);
  const adr = ADR_FAMILY;
  assert.equal(adr.order, 4);
  const verbOf = (name: string) => adr.verbs.find((one) => "name" in one.command && one.command.name === name)!;
  const decision = await library.recordDecision({ title: "Mail by queue", text: "Send mail from a queue.", status: "proposed" });
  let asked = 0;
  const context = { library, project: "p", session: "s", folder, get writer() { asked++; return { actor: "session:s" }; } } as LibraryVerbContext;

  await verbOf("pull").act({ decision: decision.id, out: "adr.md" }, context, WORDS);
  const before = (await library.changesSince(0)).cursor;
  const unedited = await verbOf("push").act({ decision: decision.id, file: "adr.md" }, context, WORDS);
  assert.match(unedited.text, /^No change/);
  assert.deepEqual((await library.changesSince(before)).changes, []);
  assert.equal(asked, 0, "a push that writes nothing names no writer");

  writeFileSync(path.join(folder, "adr.md"), readFileSync(path.join(folder, "adr.md"), "utf8").replace("# Mail by queue", "# Mail from a queue"));
  const edited = await verbOf("push").act({ decision: decision.id, file: "adr.md" }, context, WORDS);
  assert.equal(edited.text, `Pushed ${decision.id}: title.`);
  assert.equal((await library.decision(decision.id))?.record.fields.title, "Mail from a queue");
  assert.equal(asked, 1);
});

test("31.12 · `adr new --basis brought-across` takes the 0.2 record it points at and the basis 0.2 gave, and refuses the label without them", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const create = ADR_FAMILY.verbs.find((one) => "name" in one.command && one.command.name === "new")!;
  const context = { library, project: "p", session: "s", folder: process.cwd(), writer: { actor: "session:s" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
  const decision = { title: "Claims are forced", text: "0.2's claim, carried over.", status: "accepted", basis: "brought-across", "whole-project": true };

  const { cursor } = await library.changesSince(0);
  await assert.rejects(create.act(decision, context, WORDS), /brought-across[\s\S]*broughtFrom/);
  await assert.rejects(create.act({ ...decision, basis: "agent-derived", "brought-from": "ADR-0138", "brought-basis": "owner-directed" }, context, WORDS), /--basis brought-across/);
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");

  await create.act({ ...decision, "brought-from": "ADR-0138", "brought-basis": "owner-directed" }, context, WORDS);
  const [recorded] = await library.decisions();
  assert.equal(recorded?.record.fields.authority?.basis, "brought-across");
  assert.deepEqual(recorded?.record.fields.authority?.broughtFrom, { record: "ADR-0138", basis: "owner-directed" });
  assert.equal(recorded?.record.fields.authority?.ownerSaid, undefined);
});

async function adrWorld(t: TestContext) {
  const storytree = await connect({ url: testServerUrl() });
  const lower = await connectProject({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    await lower.close();
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const { records } = await lower.openProject(project);
  const context = { library, project: "p", session: "s", folder: process.cwd(), writer: { actor: "session:s" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
  const verbOf = (name: string) => ADR_FAMILY.verbs.find((one) => "name" in one.command && one.command.name === name)!;
  return { library, records, context, verbOf };
}

const adrOf = (decision: { readonly fields: { readonly number?: number | undefined } }): string => `ADR-${String(decision.fields.number).padStart(4, "0")}`;

async function storedFields(library: Library, id: string): Promise<Record<string, unknown> | undefined> {
  return (await library.get(id))?.fields as Record<string, unknown> | undefined;
}

test("31.17 · moveNarrowsToClauses and `adr move-narrows` move each stored narrows onto a supersedesClauses entry, its clauses those the narrowing text names beside the narrowed decision's ADR number, partial where it names none, leaving no narrows; a second run writes nothing", async (t) => {
  const { library, records, context, verbOf } = await adrWorld(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "D1. Queue. D2. Retry. D3. Bounce." });
  const log = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "D1. Log. D4. Keep a year." });
  const sender = await library.recordDecision({ status: "accepted", title: "One sender", text: "D1. One sender address." });
  const narrowing = await records.create("decision", {
    status: "accepted", title: "Receipts through SES",
    text: `D1. This narrows ${adrOf(queue)} D2 and D3, and ${adrOf(log)}'s D4; it touches ${adrOf(sender)} too.`,
    narrows: [queue.id, log.id, sender.id],
  });

  assert.deepEqual(await library.moveNarrowsToClauses(), { decisions: [narrowing.id], edges: 3, partial: 1 });
  const moved = await storedFields(library, narrowing.id);
  assert.deepEqual(moved?.supersedesClauses, [{ decision: queue.id, clauses: ["D2", "D3"] }, { decision: log.id, clauses: ["D4"] }, { decision: sender.id }]);
  assert.equal(moved?.narrows, undefined, "no narrows is left stored");

  const { cursor } = await library.changesSince(0);
  assert.deepEqual(await library.moveNarrowsToClauses(), { decisions: [], edges: 0, partial: 0 });
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "a second run writes nothing");

  const later = await records.create("decision", { status: "accepted", title: "Bounces are retried", text: `Narrows ${adrOf(queue)} D3.`, narrows: [queue.id] });
  await verbOf("move-narrows").act({} as never, context, WORDS);
  const command = await storedFields(library, later.id);
  assert.deepEqual(command?.supersedesClauses, [{ decision: queue.id, clauses: ["D3"] }], "the command moves it too");
  assert.equal(command?.narrows, undefined);
});

test("31.18 · supersessionPairs and `adr pairs` flag a clause-scoped supersedes with no in-place note naming it and an in-place note with no edge behind it, failing while any is flagged; a pair whose superseding decision was recorded before 2026-11-20 is counted as backlog", async (t) => {
  const { library, records, context, verbOf } = await adrWorld(t);
  const decide = (title: string, text: string, more: object = {}) => library.recordDecision({ status: "accepted", title, text, ...more });
  const note = async (id: string, line: string): Promise<void> => {
    const text = (await library.decision(id))!.record.fields.text;
    await library.editNote(id, { text: `${text}\n\n${line}` });
  };
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-19T12:00:00.000Z") });
  try {
    const oldTarget = await decide("Mail by queue", "D1. Queue.");
    await records.create("decision", { status: "accepted", title: "Receipts first", text: "D1. Receipts jump the queue.", narrows: [oldTarget.id] });
    const oldNoter = await decide("Logs are kept", "D1. Keep logs.");
    await decide("Logs rotate", `D1. Rotate them. *Replaced by ${adrOf(oldNoter)}.*`);
    t.mock.timers.tick(86_400_000);

    const scoped = await decide("Mail retries", "D1. Retry. D2. Thrice.");
    const scoping = await decide("Retries are twice", "D1. Twice.", { supersedesClauses: [{ decision: scoped.id, clauses: ["D2"] }], justifications: { [scoped.id]: "Twice replaces its D2." } });
    await note(scoped.id, `*Narrowed 2026-11-20 by ${adrOf(scoping)}:* D2 reads twice.`);

    const whole = await decide("Mail by hand", "D1. By hand.");
    const replacing = await decide("Mail by machine", "D1. By machine.", { supersedes: [whole.id], justifications: { [whole.id]: "Machines replace hands." } });
    await note(whole.id, `superseded on 2026-11-20 by ${replacing.id}`);

    const legacyTarget = await decide("Mail is signed", "D1. Sign it.");
    const legacy = await records.create("decision", { status: "accepted", title: "Signing is optional", text: "D1. Optional.", narrows: [legacyTarget.id] });
    await note(legacyTarget.id, `*Annotated 2026-11-20 by ${legacy.id}:* signing is optional.`);

    const unnoted = await decide("Mail has a footer", "D1. A footer.");
    const unnoting = await decide("Footers are short", "D1. Short.", { supersedesClauses: [{ decision: unnoted.id }], justifications: { [unnoted.id]: "Short footers replace part of it." } });

    const edgeless = await decide("Bounces are logged", "D1. Log bounces.");
    const amended = await decide("Bounces are dropped", `D1. Drop them. *Amended by ${adrOf(edgeless)}.*`);

    const read = await library.supersessionPairs();
    assert.deepEqual([...read.flagged].sort((a, b) => a.kind.localeCompare(b.kind)), [
      { kind: "no-edge", from: edgeless.id, to: amended.id },
      { kind: "no-note", from: unnoting.id, to: unnoted.id },
    ]);
    assert.equal(read.backlog, 2, "the two pairs whose superseding decision came before 2026-11-20");
    await assert.rejects(verbOf("pairs").act({} as never, context, WORDS), VerbRefusal, "the command fails while a pair is flagged");

    await note(unnoted.id, `*Narrowed by ${adrOf(unnoting)}*`);
    await library.editNote(edgeless.id, { supersedesClauses: [{ decision: amended.id, clauses: ["D1"] }], justifications: { [amended.id]: "Logging replaces its D1." } });
    assert.deepEqual(await library.supersessionPairs(), { flagged: [], backlog: 2 });
    await verbOf("pairs").act({} as never, context, WORDS);
  } finally {
    t.mock.timers.reset();
  }
});

async function noteWorld(t: TestContext) {
  const world = await adrWorld(t);
  const { library } = world;
  const decide = (title: string, text: string, more: object = {}) => library.recordDecision({ status: "accepted", title, text, ...more });
  const note = async (id: string, line: string): Promise<void> => {
    const text = (await library.decision(id))!.record.fields.text;
    await library.editNote(id, { text: `${text}\n\n${line}` });
  };
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-13T12:00:00.000Z") });
  t.after(() => t.mock.timers.reset());
  return { ...world, decide, note };
}

test("31.18 · supersessionPairs counts a clause-superseded decision's note \"D2 is restated in D4 of\" a decision, named by its ADR number, its id or both, or \"In place, <date>: restated in\" it, as the in-place note for that decision's supersedesClauses edge, and a note naming another decision is no note for it", async (t) => {
  const { library, decide, note } = await noteWorld(t);
  const scoping = async (title: string) => {
    const scoped = await decide(`${title} retries`, "D1. Retry. D2. Thrice.");
    const superseding = await decide(`${title} twice`, "D1. Twice. D4. Twice again.", { supersedesClauses: [{ decision: scoped.id, clauses: ["D2"] }], justifications: { [scoped.id]: "Twice replaces its D2." } });
    return { scoped, superseding };
  };
  const both = await scoping("Both");
  const numbered = await scoping("Numbered");
  const identified = await scoping("Identified");
  const elsewhere = await decide("Mail footers", "D1. A footer.");
  const wrong = await scoping("Wrong");
  const placed = await scoping("Placed");

  const unnoted = (await library.supersessionPairs()).flagged;
  assert.deepEqual([both, numbered, identified, wrong, placed].map(({ superseding }) => unnoted.some((pair) => pair.kind === "no-note" && pair.from === superseding.id)), [true, true, true, true, true], "no note yet: each clause edge is flagged");

  await note(both.scoped.id, `D2 is restated in D4 of ${adrOf(both.superseding)} (${both.superseding.id}).`);
  await note(numbered.scoped.id, `D2 is restated in D4 of ${adrOf(numbered.superseding)}.`);
  await note(identified.scoped.id, `D2 is restated in D4 of ${identified.superseding.id}.`);
  await note(wrong.scoped.id, `D2 is restated in D4 of ${adrOf(elsewhere)}.`);
  await note(placed.scoped.id, `*(In place, 2026-12-11: restated in ${adrOf(placed.superseding)} (${placed.superseding.id}), which keeps its D2 twice.)*`);

  assert.deepEqual([...(await library.supersessionPairs()).flagged].sort((a, b) => a.kind.localeCompare(b.kind)), [
    { kind: "no-edge", from: elsewhere.id, to: wrong.scoped.id },
    { kind: "no-note", from: wrong.superseding.id, to: wrong.scoped.id },
  ]);
});

test("31.18 · supersessionPairs does not flag a decision whose text cites another's history, \"(ADR-A D7, as narrowed by ADR-B D3)\" or \"ADR-A as narrowed by ADR-B\", optionally continued \"..., restated in ADR-C D2\" or \"ADR-A D1, as restated in ADR-C D2\", as noting the narrowing decision, while \"Narrowed by\" it with no edge is still flagged", async (t) => {
  const { library, decide } = await noteWorld(t);
  const base = await decide("Mail by queue", "D1. Queue. D7. Retry.");
  const narrowing = await decide("Receipts first", "D1. Receipts first. D3. Receipts jump.");
  await decide("Retries follow", `D1. Retry as before (${adrOf(base)} D7, as narrowed by ${adrOf(narrowing)} D3).`);
  await decide("Bounces follow", `D1. Bounce as ${adrOf(base)} as narrowed by ${adrOf(narrowing)}.`);
  await decide("Receipts follow", `D1. Receipts as ${base.id} as narrowed by ${narrowing.id}.`);
  const restating = await decide("Receipts restated", "D1. Receipts again. D2. Receipts once.");
  await decide("Chain follows", `D1. Retry (${adrOf(base)} D7 as narrowed by ${adrOf(narrowing)} D3, restated in ${adrOf(restating)} D2's second point).`);
  await decide("Restated follows", `D1. Retry as ${adrOf(base)} D1, as restated in ${adrOf(restating)} D2.`);
  const noting = await decide("Footers follow", `D1. Short. *Narrowed by ${adrOf(narrowing)}.*`);

  assert.deepEqual((await library.supersessionPairs()).flagged, [{ kind: "no-edge", from: narrowing.id, to: noting.id }]);
});

test("31.18 · supersessionPairs does not flag a note by a decision that overtakes the noted one through a chain, X superseding or clause-superseding Z while the noted Y and Z share a link, supersession or clause supersession either way, while a note by a decision with no chain is still flagged", async (t) => {
  const { library, decide, note } = await noteWorld(t);
  type Held = { id: string };
  const edgeTo = (field: "links" | "supersedes" | "supersedesClauses", target: Held) => ({
    [field]: field === "supersedesClauses" ? [{ decision: target.id, clauses: ["D1"] }] : [target.id],
    justifications: { [target.id]: "It follows or replaces the target." },
  });
  const chain = async (name: string, shape: "Y has the edge" | "Z has the edge", field: "links" | "supersedes" | "supersedesClauses", overtakes: "supersedes" | "supersedesClauses") => {
    const first = await decide(`${shape === "Y has the edge" ? "Z" : "Y"} of ${name}`, "D1. First.");
    const second = await decide(`${shape === "Y has the edge" ? "Y" : "Z"} of ${name}`, "D1. Second.", edgeTo(field, first));
    if (field === "supersedesClauses") await note(first.id, `*Narrowed by ${adrOf(second)}.*`);
    const [y, z] = shape === "Y has the edge" ? [second, first] : [first, second];
    const x = await decide(`X of ${name}`, "D1. Third.", edgeTo(overtakes, z));
    if (overtakes === "supersedesClauses") await note(z.id, `*Narrowed by ${adrOf(x)}.*`);
    await note(y.id, `*Narrowed again, 2026-12-13, by ${adrOf(x)} D1.*`);
    return { x, y };
  };
  await chain("Y links Z", "Y has the edge", "links", "supersedesClauses");
  await chain("Y supersedes Z", "Y has the edge", "supersedes", "supersedes");
  await chain("Y clause-supersedes Z", "Y has the edge", "supersedesClauses", "supersedesClauses");
  await chain("Z links Y", "Z has the edge", "links", "supersedes");
  await chain("Z supersedes Y", "Z has the edge", "supersedes", "supersedesClauses");
  await chain("Z clause-supersedes Y", "Z has the edge", "supersedesClauses", "supersedes");

  const loneZ = await decide("Lone Z", "D1. Z.");
  const loneX = await decide("Lone X", "D1. X.", edgeTo("supersedesClauses", loneZ));
  await note(loneZ.id, `*Narrowed by ${adrOf(loneX)}.*`);
  const loneY = await decide("Lone Y", "D1. Y.");
  await note(loneY.id, `*Narrowed again, 2026-12-13, by ${adrOf(loneX)} D1.*`);

  assert.deepEqual((await library.supersessionPairs()).flagged, [{ kind: "no-edge", from: loneX.id, to: loneY.id }]);
});

test("31.27 · `adr new --why <target>=<text>` writes each decision link's and supersession's justification, split on the first =; `adr new` linking or superseding a decision with no --why for it is refused naming justification and the target, with nothing written", async (t) => {
  const { library, context, verbOf } = await adrWorld(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const hand = await library.recordDecision({ status: "accepted", title: "Mail by hand", text: "By hand." });
  const decision = { title: "Retries are twice", text: "Retry twice.", status: "accepted", basis: "agent-derived", "whole-project": true };

  const { cursor } = await library.changesSince(0);
  await assert.rejects(verbOf("new").act({ ...decision, links: queue.id }, context, WORDS), (error: Error) => error.message.includes("justification") && error.message.includes(queue.id), "a link with no --why");
  await assert.rejects(verbOf("new").act({ ...decision, supersedes: hand.id, why: [`${queue.id}=Not the superseded one.`] }, context, WORDS), (error: Error) => error.message.includes("justification") && error.message.includes(hand.id), "a supersession with no --why for it");
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");

  await verbOf("new").act({ ...decision, links: queue.id, supersedes: hand.id, why: [`${queue.id}=Follow it for where a retry waits; a=b stays whole.`, `${hand.id}=Retries replace sending by hand.`] }, context, WORDS);
  const recorded = (await library.decisions()).find((view) => view.record.fields.title === "Retries are twice");
  assert.deepEqual((recorded?.record.fields as { justifications?: unknown } | undefined)?.justifications, {
    [queue.id]: "Follow it for where a retry waits; a=b stays whole.",
    [hand.id]: "Retries replace sending by hand.",
  });
});

test("31.28 · `adr pull` shows a decision's justifications as an editable front-matter line keyed by target, and `adr push` writes an edited one back", async (t) => {
  const { library, context, verbOf } = await adrWorld(t);
  const folder = mkdtempSync(path.join(tmpdir(), "library-adr-why-"));
  t.after(() => removeTemp(folder));
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const linking = await library.recordDecision({ status: "accepted", title: "Retries are twice", text: "Retry twice.", links: [queue.id], justifications: { [queue.id]: "Follow it for where a retry waits." } } as never);
  const here = { ...context, folder };

  await verbOf("pull").act({ decision: linking.id, out: "why.md" }, here, WORDS);
  const file = readFileSync(path.join(folder, "why.md"), "utf8");
  const editable = file.slice(0, file.indexOf("# read only"));
  assert.ok(editable.split("\n").includes(`justifications: ${JSON.stringify({ [queue.id]: "Follow it for where a retry waits." })}`), `the justification sits beside its target in the editable front matter:\n${file}`);

  writeFileSync(path.join(folder, "why.md"), file.replace("Follow it for where a retry waits.", "Follow it for the queue a retry waits in."));
  const pushed = await verbOf("push").act({ decision: linking.id, file: "why.md" }, here, WORDS);
  assert.equal(pushed.text, `Pushed ${linking.id}: justifications.`);
  assert.deepEqual(((await library.decision(linking.id))?.record.fields as { justifications?: unknown }).justifications, { [queue.id]: "Follow it for the queue a retry waits in." });
});

test("31.28 · `adr pull` shows a decision's shelves as a front-cover list and its whole-project mark as editable front-matter lines, and `adr push` writes an edited list or mark back", async (t) => {
  const { library, context, verbOf } = await adrWorld(t);
  const folder = mkdtempSync(path.join(tmpdir(), "library-adr-shelves-"));
  t.after(() => removeTemp(folder));
  const story = await library.addStory({ title: "Mail" });
  const forms = await library.addCapability({ story: story.id, title: "Forms" });
  const shelved = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it.", frontCoverOf: [story.id, forms.id] });
  const marked = await library.recordDecision({ status: "accepted", title: "Everything is logged", text: "Log it.", wholeProject: true });
  const here = { ...context, folder };

  await verbOf("pull").act({ decision: shelved.id, out: "shelved.md" }, here, WORDS);
  const file = readFileSync(path.join(folder, "shelved.md"), "utf8");
  const editable = file.slice(0, file.indexOf("# read only")).split("\n");
  assert.ok(editable.includes(`frontCoverOf: ${JSON.stringify([story.id, forms.id])}`), `the shelves as a list in the editable front matter:\n${file}`);
  assert.ok(!editable.some((line) => line.startsWith("wholeProject")), `no mark on a shelved decision:\n${file}`);
  const { cursor } = await library.changesSince(0);
  assert.match((await verbOf("push").act({ decision: shelved.id, file: "shelved.md" }, here, WORDS)).text, /^No change/);
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "a list pushed back unedited writes nothing");

  writeFileSync(path.join(folder, "shelved.md"), file.replace(JSON.stringify([story.id, forms.id]), JSON.stringify([forms.id])));
  assert.equal((await verbOf("push").act({ decision: shelved.id, file: "shelved.md" }, here, WORDS)).text, `Pushed ${shelved.id}: frontCoverOf.`);
  assert.deepEqual((await library.decision(shelved.id))?.record.fields.frontCoverOf, [forms.id]);

  await verbOf("pull").act({ decision: marked.id, out: "marked.md" }, here, WORDS);
  const markedFile = readFileSync(path.join(folder, "marked.md"), "utf8");
  assert.ok(markedFile.slice(0, markedFile.indexOf("# read only")).split("\n").includes("wholeProject: true"), `the mark in the editable front matter:\n${markedFile}`);
  assert.match((await verbOf("push").act({ decision: marked.id, file: "marked.md" }, here, WORDS)).text, /^No change/);

  writeFileSync(path.join(folder, "marked.md"), markedFile.replace("wholeProject: true", `frontCoverOf: ${JSON.stringify([story.id])}`));
  const repushed = (await verbOf("push").act({ decision: marked.id, file: "marked.md" }, here, WORDS)).text;
  assert.ok(repushed.startsWith(`Pushed ${marked.id}: `) && repushed.includes("wholeProject") && repushed.includes("frontCoverOf"), repushed);
  const moved = (await library.decision(marked.id))?.record.fields;
  assert.deepEqual(moved?.frontCoverOf, [story.id]);
  assert.equal(moved?.wholeProject, undefined, "the mark is gone once the decision is on a shelf");
});

test("31.32 · `adr new --supersedes-clauses` records each { decision, clauses? } entry, the edge it writes satisfies `adr pairs` once the in-place note names it, and a malformed clause map is refused with nothing written", async (t) => {
  const { library, context, verbOf } = await adrWorld(t);
  const scoped = await library.recordDecision({ status: "accepted", title: "Mail retries", text: "D1. Retry. D2. Thrice." });
  const whole = await library.recordDecision({ status: "accepted", title: "Mail footers", text: "D1. A footer." });
  const decision = { title: "Retries are twice", text: "D1. Twice.", status: "accepted", basis: "agent-derived", "whole-project": true, why: [`${scoped.id}=Twice replaces its D2.`, `${whole.id}=Short footers replace part of it.`] };

  const { cursor } = await library.changesSince(0);
  const malformed: Record<string, string> = {
    "not JSON": "[{decision:",
    "not a list": JSON.stringify({ decision: scoped.id, clauses: ["D2"] }),
    "an entry with no decision": JSON.stringify([{ clauses: ["D2"] }]),
    "a clause not D<n>": JSON.stringify([{ decision: scoped.id, clauses: ["two"] }]),
    "a decision that is not live": JSON.stringify([{ decision: "decision_000000000000", clauses: ["D2"] }]),
  };
  for (const [name, bad] of Object.entries(malformed)) {
    const usage = name === "not JSON" || name === "not a list";
    await assert.rejects(verbOf("new").act({ ...decision, "supersedes-clauses": bad }, context, WORDS), (error: unknown) => error instanceof VerbRefusal && (!usage || error.misuse), name);
  }
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");

  await verbOf("new").act({ ...decision, "supersedes-clauses": JSON.stringify([{ decision: scoped.id, clauses: ["D2"] }, { decision: whole.id }]) }, context, WORDS);
  const recorded = (await library.decisions()).find((view) => view.record.fields.title === "Retries are twice")!.record;
  assert.deepEqual((recorded.fields as { supersedesClauses?: unknown }).supersedesClauses, [{ decision: scoped.id, clauses: ["D2"] }, { decision: whole.id }]);

  await assert.rejects(verbOf("pairs").act({} as never, context, WORDS), VerbRefusal, "no in-place note yet");
  for (const target of [scoped, whole]) {
    await library.editNote(target.id, { text: `${target.fields.text}\n\n*Narrowed by ${adrOf(recorded)}*` });
  }
  await verbOf("pairs").act({} as never, context, WORDS);
});

test("31.32 · `adr pull` shows supersedesClauses as an editable front-matter line, and `adr push` writes an edited one back", async (t) => {
  const { library, context, verbOf } = await adrWorld(t);
  const folder = mkdtempSync(path.join(tmpdir(), "library-adr-clauses-"));
  t.after(() => removeTemp(folder));
  const scoped = await library.recordDecision({ status: "accepted", title: "Mail retries", text: "D1. Retry. D2. Thrice." });
  const scoping = await library.recordDecision({ status: "accepted", title: "Retries are twice", text: "D1. Twice.", supersedesClauses: [{ decision: scoped.id, clauses: ["D2"] }], justifications: { [scoped.id]: "Twice replaces its D2." } } as never);
  const here = { ...context, folder };

  await verbOf("pull").act({ decision: scoping.id, out: "clauses.md" }, here, WORDS);
  const file = readFileSync(path.join(folder, "clauses.md"), "utf8");
  const editable = file.slice(0, file.indexOf("# read only"));
  assert.ok(editable.split("\n").includes(`supersedesClauses: ${JSON.stringify([{ decision: scoped.id, clauses: ["D2"] }])}`), `the clause map sits in the editable front matter:\n${file}`);

  writeFileSync(path.join(folder, "clauses.md"), file.replace(`["D2"]`, `["D1","D2"]`));
  const pushed = await verbOf("push").act({ decision: scoping.id, file: "clauses.md" }, here, WORDS);
  assert.equal(pushed.text, `Pushed ${scoping.id}: supersedesClauses.`);
  assert.deepEqual(((await library.decision(scoping.id))?.record.fields as { supersedesClauses?: unknown }).supersedesClauses, [{ decision: scoped.id, clauses: ["D1", "D2"] }]);
});

test("31.29 · decisionLinkBacklog and `adr backlog` count the old-shape decision links, stored with no justification, and the decisions holding them, never failing on them; a justified link or a link to a story is not counted, and an old-shape decision's text still edits", async (t) => {
  const { library, records, context, verbOf } = await adrWorld(t);
  const story = await library.addStory({ title: "Mail" });
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const log = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "Log it." });
  const hand = await library.recordDecision({ status: "accepted", title: "Mail by hand", text: "By hand." });
  assert.deepEqual(await library.decisionLinkBacklog(), { links: 0, decisions: 0, targets: [] }, "none before any old-shape link");

  const old = await records.create("decision", { status: "accepted", title: "Retries", text: "Retry thrice.", links: [queue.id, log.id, story.id] });
  await records.create("decision", { status: "accepted", title: "Bounces", text: "Drop them.", supersedesClauses: [{ decision: hand.id, clauses: ["D1"] }] });
  await library.recordDecision({ status: "accepted", title: "Receipts", text: "Send them.", links: [queue.id], justifications: { [queue.id]: "Follow it for where receipts wait." } } as never);

  const targets = [
    { number: queue.fields.number, title: "Mail by queue", links: 1 },
    { number: log.fields.number, title: "Mail is logged", links: 1 },
    { number: hand.fields.number, title: "Mail by hand", links: 1 },
  ];
  assert.deepEqual(await library.decisionLinkBacklog(), { links: 3, decisions: 2, targets });
  const answer = await verbOf("backlog").act({} as never, context, WORDS);
  assert.equal(answer.text, "3 old-shape decision links (no justification) across 2 decisions");

  await library.editNote(old.id, { text: "Retry twice." });
  assert.equal((await library.decision(old.id))?.record.fields.text, "Retry twice.", "the old shape is tolerated by a later edit");
  assert.deepEqual(await library.decisionLinkBacklog(), { links: 3, decisions: 2, targets }, "and still counted");
});

test("31.21 · decisionLinkBacklog's targets and `adr backlog --by-target` list each decision old-shape links point at with its number, title and count, most links in first and ties by number, counting no justified link and no link to a story; the plain `adr backlog` keeps its two counts", async (t) => {
  const { library, records, context, verbOf } = await adrWorld(t);
  const story = await library.addStory({ title: "Mail" });
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const log = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "Log it." });
  const hand = await library.recordDecision({ status: "accepted", title: "Mail by hand", text: "By hand." });
  assert.deepEqual((await library.decisionLinkBacklog()).targets, [], "no targets before any old-shape link");

  await records.create("decision", { status: "accepted", title: "Retries", text: "Retry thrice.", links: [queue.id, log.id, story.id] });
  await records.create("decision", { status: "accepted", title: "Resends", text: "Resend once.", links: [log.id, hand.id] });
  await library.recordDecision({ status: "accepted", title: "Receipts", text: "Send them.", links: [hand.id], justifications: { [hand.id]: "Follow it for who sends receipts." } } as never);

  assert.deepEqual(await library.decisionLinkBacklog(), {
    links: 4,
    decisions: 2,
    targets: [
      { number: log.fields.number, title: "Mail is logged", links: 2 },
      { number: queue.fields.number, title: "Mail by queue", links: 1 },
      { number: hand.fields.number, title: "Mail by hand", links: 1 },
    ],
  });
  assert.equal((await verbOf("backlog").act({ "by-target": false } as never, context, WORDS)).text, "4 old-shape decision links (no justification) across 2 decisions");
  assert.equal(
    (await verbOf("backlog").act({ "by-target": true } as never, context, WORDS)).text,
    [`${adrOf(log)}  Mail is logged  2 old-shape links in`, `${adrOf(queue)}  Mail by queue  1 old-shape link in`, `${adrOf(hand)}  Mail by hand  1 old-shape link in`].join("\n"),
  );
});

test("31.30 · `adr prune` archives a decision link with who, when and why and its justification, so links, `library links` and the backlog no longer show it, `adr pruned` lists it, and `adr restore` puts it back with its justification, or --why for one that had none; a prune with no reason or no such link is refused", async (t) => {
  const { library, records, context, verbOf } = await adrWorld(t);
  const links = LIBRARY_FAMILIES.find((family) => family.name === "library")!.verbs.find((one) => "name" in one.command && one.command.name === "links")!;
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const linking = await library.recordDecision({ status: "accepted", title: "Retries are twice", text: "Retry twice.", links: [queue.id], justifications: { [queue.id]: "Follow it for where a retry waits." } } as never);
  const old = await records.create("decision", { status: "accepted", title: "Bounces", text: "Drop them.", links: [queue.id] });
  assert.deepEqual(await library.decisionLinkBacklog(), { links: 1, decisions: 1, targets: [{ number: queue.fields.number, title: "Mail by queue", links: 1 }] });

  const { cursor } = await library.changesSince(0);
  await assert.rejects(verbOf("prune").act({ decision: linking.id, target: queue.id, reason: undefined } as never, context, WORDS), VerbRefusal, "no reason");
  await assert.rejects(verbOf("prune").act({ decision: linking.id, target: old.id, reason: "Not linked." } as never, context, WORDS), VerbRefusal, "no such link");
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");

  const before = Date.now();
  await verbOf("prune").act({ decision: linking.id, target: queue.id, reason: "The queue rule moved." } as never, context, WORDS);
  await verbOf("prune").act({ decision: old.id, target: queue.id, reason: "Bounces never queue." } as never, context, WORDS);
  const pruned = (await library.get(linking.id))?.fields as { links?: string[]; archivedLinks?: { to: string; field: string; justification?: string; reason: string; by: string; at: string }[] };
  assert.deepEqual(pruned.links ?? [], [], "the link is out of links");
  assert.deepEqual(pruned.archivedLinks?.map(({ at: _at, ...rest }) => rest), [{ to: queue.id, field: "links", justification: "Follow it for where a retry waits.", reason: "The queue rule moved.", by: "session:s" }]);
  const at = Date.parse(pruned.archivedLinks![0]!.at);
  assert.ok(at >= before - 1000 && at <= Date.now() + 1000, `archived at the time of the prune: ${pruned.archivedLinks![0]!.at}`);
  assert.equal((await links.act({ artifact: queue.id }, context as never, WORDS)).text, `No artifact links to ${queue.id}.`, "an archived link is not followed");
  assert.deepEqual(await library.decisionLinkBacklog(), { links: 0, decisions: 0, targets: [] }, "nor counted as an old-shape link");

  const listed = (await verbOf("pruned").act({ decision: undefined } as never, context, WORDS)).text;
  for (const [from, reason] of [[linking.id, "The queue rule moved."], [old.id, "Bounces never queue."]] as const) {
    const line = listed.split("\n").find((one) => one.includes(from));
    assert.ok(line !== undefined && line.includes(queue.id) && line.includes("links") && line.includes("session:s") && line.includes(reason), `adr pruned lists ${from}'s archived link with field, by and reason:\n${listed}`);
  }

  await verbOf("restore").act({ decision: linking.id, target: queue.id, why: undefined } as never, context, WORDS);
  const restored = (await library.get(linking.id))?.fields as { links?: string[]; justifications?: Record<string, string>; archivedLinks?: unknown[] };
  assert.deepEqual([restored.links, restored.justifications, restored.archivedLinks ?? []], [[queue.id], { [queue.id]: "Follow it for where a retry waits." }, []], "back with its justification, out of the archive");
  await assert.rejects(verbOf("restore").act({ decision: old.id, target: queue.id, why: undefined } as never, context, WORDS), (error: Error) => error.message.includes("justification") && error.message.includes(queue.id), "an old-shape link comes back only with a justification");
  await verbOf("restore").act({ decision: old.id, target: queue.id, why: "Follow it for how bounces would queue." } as never, context, WORDS);
  const back = (await library.get(old.id))?.fields as { links?: string[]; justifications?: Record<string, string> };
  assert.deepEqual([back.links, back.justifications], [[queue.id], { [queue.id]: "Follow it for how bounces would queue." }]);
});

test("31.24 · `adr prune` and `adr restore` move one decision link even when the decision's other links or supersedes name a retired or missing record: they re-check only the ids the edit adds, and a restore whose own target was retired is refused naming it, with nothing written; a prune offers no `adr restore` as a next step (friction_ac40fa2d0e47)", async (t) => {
  const { library, records, context, verbOf } = await adrWorld(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const gone = await library.recordDecision({ status: "accepted", title: "Mail by pigeon", text: "Fly it." });
  const hand = await library.recordDecision({ status: "accepted", title: "Mail by hand", text: "By hand." });
  const post = await library.recordDecision({ status: "accepted", title: "Mail by post", text: "Post it." });
  const missing = "process_000000000000";
  const linking = await records.create("decision", { status: "accepted", title: "Retries are twice", text: "Retry twice.", links: [queue.id, gone.id, missing], justifications: { [queue.id]: "Follow it for where a retry waits.", [gone.id]: "Follow it for the old carrier." } } as never);
  const superseding = await records.create("decision", { status: "accepted", title: "Mail by courier", text: "Courier it.", supersedes: [hand.id, post.id], justifications: { [hand.id]: "Couriers replace hand delivery.", [post.id]: "Couriers replace the post." } } as never);
  await records.retire(gone.id, "withdrawn");
  await records.retire(post.id, "withdrawn");

  const pruneAnswer = await verbOf("prune").act({ decision: linking.id, target: queue.id, reason: "The queue rule moved." } as never, context, WORDS);
  assert.ok(!(pruneAnswer.next ?? []).some((step) => step.command?.startsWith("adr restore")), JSON.stringify(pruneAnswer.next));
  const pruned = (await library.get(linking.id))?.fields as { links?: string[]; archivedLinks?: { to: string; field: string; justification?: string; reason: string }[] };
  assert.deepEqual(pruned.links, [gone.id, missing], "only the pruned link leaves links");
  assert.deepEqual(pruned.archivedLinks?.map(({ to, field, justification, reason }) => ({ to, field, justification, reason })), [{ to: queue.id, field: "links", justification: "Follow it for where a retry waits.", reason: "The queue rule moved." }]);

  await verbOf("restore").act({ decision: linking.id, target: queue.id, why: undefined } as never, context, WORDS);
  const restored = (await library.get(linking.id))?.fields as { links?: string[]; justifications?: Record<string, string>; archivedLinks?: unknown[] };
  assert.deepEqual([restored.links, restored.justifications?.[queue.id], restored.archivedLinks ?? []], [[gone.id, missing, queue.id], "Follow it for where a retry waits.", []], "back beside the retired and missing links, out of the archive");

  await verbOf("prune").act({ decision: superseding.id, target: hand.id, reason: "Hand delivery stays." } as never, context, WORDS);
  assert.deepEqual(((await library.get(superseding.id))?.fields as { supersedes?: string[] }).supersedes, [post.id], "only the pruned supersession leaves supersedes");
  await verbOf("restore").act({ decision: superseding.id, target: hand.id, why: undefined } as never, context, WORDS);
  assert.deepEqual(((await library.get(superseding.id))?.fields as { supersedes?: string[] }).supersedes, [post.id, hand.id], "back beside the retired supersession");

  await verbOf("prune").act({ decision: linking.id, target: queue.id, reason: "The queue rule moved again." } as never, context, WORDS);
  await records.retire(queue.id, "withdrawn");
  const { cursor } = await library.changesSince(0);
  await assert.rejects(
    verbOf("restore").act({ decision: linking.id, target: queue.id, why: undefined } as never, context, WORDS),
    (error: Error) => error.message.includes(queue.id) && !error.message.includes(gone.id) && !error.message.includes(missing),
    "a restore whose own target was retired is refused naming that target",
  );
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");
  assert.deepEqual(((await library.get(linking.id))?.fields as { links?: string[] }).links, [gone.id, missing]);
});

test("6.67 · `adr prune` and `adr restore` naming a decision that is not there, by an id (missing or retired) or by a number (bare or ADR-), are refused naming the project whose library was searched, writing nothing", async (t) => {
  const { library, context, verbOf } = await adrWorld(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const gone = await library.recordDecision({ status: "accepted", title: "Mail by pigeon", text: "Fly it." });
  await library.retire(gone.id, "withdrawn");
  const { cursor } = await library.changesSince(0);

  const names = ["decision_000000000000", gone.id, "9999", "ADR-9999"];
  const outcomes: string[] = [];
  for (const name of names) {
    for (const [command, input] of [["prune", { decision: name, target: queue.id, reason: "The queue rule moved." }], ["restore", { decision: name, target: queue.id, why: undefined }]] as const) {
      outcomes.push(await verbOf(command).act(input as never, context, WORDS).then(
        (answer) => `${command}: answered ${answer.text}`,
        (error: Error) => `${command}: ${error instanceof VerbRefusal ? "refused" : error.name} ${error.message}`,
      ));
    }
  }

  assert.deepEqual(outcomes, names.flatMap((name) => ["prune", "restore"].map((command) => `${command}: refused no decision "${name}" in project "${library.name}"`)));
  assert.deepEqual((await library.changesSince(cursor)).changes, []);
});

test("31.38 · `adr compose` on a decision gone between the read and the write is refused naming the project whose library was searched, writing nothing", async (t) => {
  const { library, context, verbOf } = await adrWorld(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const vanished = { ...context, library: { ...library, composeStatement: async () => null } } as LibraryVerbContext;
  const { cursor } = await library.changesSince(0);

  await assert.rejects(
    verbOf("compose").act({ decision: queue.id, statement: "Mail waits in a queue." } as never, vanished, WORDS),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, String(error));
      assert.equal(error.message, `no decision "${queue.id}" in project "${library.name}"`);
      return true;
    },
  );
  assert.deepEqual((await library.changesSince(cursor)).changes, []);
});

test("31.20 · decision(id) carries supersededInPart, each accepted decision superseding it in named clauses with those clauses and an old-shape narrows with none, its status kept as stored; `adr pull` prints them and the records linking in as read-only superseded-in-part and linked-from lines, and `adr push` of the pulled file writes nothing", async (t) => {
  t.after(useStoryKinds([slip]));
  const { library, records, context, verbOf } = await adrWorld(t);
  const folder = mkdtempSync(path.join(tmpdir(), "library-adr-in-part-"));
  t.after(() => removeTemp(folder));
  const here = { ...context, folder };
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-13T12:00:00.000Z") });
  t.after(() => t.mock.timers.reset());
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "D1. Queue. D2. Retry. D3. Bounce." });
  t.mock.timers.tick(1);
  const log = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "D1. Log." });
  t.mock.timers.tick(1);
  const retries = await records.create("decision", { status: "accepted", title: "Retries are twice", text: "Retry twice.", supersedesClauses: [{ decision: queue.id, clauses: ["D2", "D3"] }] });
  t.mock.timers.tick(1);
  await records.create("decision", { status: "accepted", title: "Logs kept a year", text: "A year.", supersedesClauses: [{ decision: log.id, clauses: ["D1"] }] });
  t.mock.timers.tick(1);
  const bounces = await records.create("decision", { status: "accepted", title: "Bounces are dropped", text: "Drop them.", narrows: [queue.id] });
  t.mock.timers.tick(1);
  await records.create("decision", { status: "proposed", title: "Bounces are kept", text: "Keep them.", supersedesClauses: [{ decision: queue.id, clauses: ["D3"] }] });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [queue.id] });
  const settled = await fileSlip(library, "Mail sent inline", { state: "done", settledBy: queue.id });

  const view = await library.decision(queue.id);
  const inPart = [{ decision: retries.id, clauses: ["D2", "D3"] }, { decision: bounces.id }];
  assert.deepEqual((view as { supersededInPart?: unknown } | null)?.supersededInPart, inPart, "the accepted clause supersession with its clauses, then the old-shape narrows with none, in the order they were recorded; not the proposed one nor the one on another decision");
  assert.deepEqual([view?.status, view?.supersededBy], ["accepted", []], "superseded only in part, it reads as stored");
  assert.deepEqual((await library.decision(retries.id) as { supersededInPart?: unknown } | null)?.supersededInPart, [], "none supersedes the later one in part");

  await verbOf("pull").act({ decision: queue.id, out: "queue.md" }, here, WORDS);
  const file = readFileSync(path.join(folder, "queue.md"), "utf8");
  const readOnly = file.slice(file.indexOf("# read only"), file.indexOf("\n---\n", 4)).split("\n");
  assert.ok(readOnly.includes(`superseded-in-part: ${JSON.stringify(inPart)}`), `a read-only superseded-in-part line:\n${file}`);
  assert.ok(readOnly.includes(`linked-from: ${JSON.stringify([increment.id, settled.id].sort())}`), `a read-only linked-from line, in id order:\n${file}`);

  const { cursor } = await library.changesSince(0);
  const pushed = await verbOf("push").act({ decision: queue.id, file: "queue.md" }, here, WORDS);
  assert.match(pushed.text, /^No change/);
  assert.deepEqual((await library.changesSince(cursor)).changes, []);
});

test("31.23 · decisionLinkChanges and `adr changes` count, per UTC day and in total, decision links pruned, restored (not also added), justified, corrected and added and the decisions touched, never a link to a story or a text edit; --by keeps one writer's writes, a span with none says so, and pruned matches the archive", async (t) => {
  const { library, records, context, verbOf } = await adrWorld(t);
  const a = { actor: "session:s" };
  const b = { actor: "session:t" };
  const other = { ...context, writer: b } as LibraryVerbContext;
  const story = await library.addStory({ title: "Mail" }, a);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." }, a);
  const log = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "Log it." }, a);
  const hand = await library.recordDecision({ status: "accepted", title: "Mail by hand", text: "D1. By hand. D2. Signed. D3. Filed." }, a);
  const retries = await library.recordDecision({ status: "accepted", title: "Retries", text: "Retry twice.", links: [queue.id], justifications: { [queue.id]: "Follow it for where a retry waits." } } as never, a);
  const old = await records.create("decision", { status: "accepted", title: "Bounces", text: "Drop them.", links: [log.id, story.id] }, a);
  const signed = await library.recordDecision({ status: "accepted", title: "Signatures", text: "Sign twice.", supersedesClauses: [{ decision: hand.id, clauses: ["D1"] }], justifications: { [hand.id]: "Follow it for who signs." } } as never, a);

  const day = new Date().toISOString().slice(0, 10);
  const span = { from: day, to: day };
  const none = { pruned: 0, restored: 0, justified: 0, corrected: 0, added: 0, decisions: 0 };
  assert.deepEqual((await library.decisionLinkChanges(span)).total, { ...none, added: 3, decisions: 3 }, "three decision links added on creation, the story link not counted");

  await library.editNote(old.id, { justifications: { [log.id]: "Follow it for where bounces are logged." } } as never, b);
  await library.editNote(signed.id, { supersedesClauses: [{ decision: hand.id, clauses: ["D1", "D2"] }] } as never, a);
  await library.editNote(queue.id, { text: "Queue it, always." }, b);
  await library.pruneLink(retries.id, queue.id, "The queue rule moved.", a);
  assert.equal((await library.decisionLinkChanges(span)).total.pruned, (await library.archivedLinks()).length, "pruned equals the archive's entries");
  await library.restoreLink(retries.id, queue.id, undefined, b);

  const total = { pruned: 1, restored: 1, justified: 1, corrected: 1, added: 3, decisions: 3 };
  assert.deepEqual(await library.decisionLinkChanges(span), { days: [{ day, ...total }], total });
  assert.deepEqual(await library.decisionLinkChanges({}), { days: [{ day, ...total }], total }, "an open span reads every day");
  assert.deepEqual((await library.decisionLinkChanges({ ...span, by: b.actor })).total, { ...none, restored: 1, justified: 1, decisions: 2 }, "only the second writer's writes");
  assert.deepEqual(await library.decisionLinkChanges({ from: "2000-01-01", to: "2000-01-01" }), { days: [], total: none });

  const counts = ["pruned 1", "restored 1", "justified 1", "corrected 1", "added 3", "decisions 3"];
  const text = (await verbOf("changes").act({ from: day, to: day, by: undefined } as never, context, WORDS)).text;
  const dayLine = text.split("\n").find((line) => line.startsWith(day));
  const totalLine = text.split("\n").find((line) => line.startsWith("total"));
  for (const count of counts) {
    assert.ok(dayLine?.includes(count) === true && totalLine?.includes(count) === true, `${count} on the day and total lines:\n${text}`);
  }
  const byText = (await verbOf("changes").act({ from: day, to: day, by: b.actor } as never, other, WORDS)).text;
  const byTotal = byText.split("\n").find((line) => line.startsWith("total"));
  for (const count of ["pruned 0", "restored 1", "justified 1", "corrected 0", "added 0", "decisions 2"]) {
    assert.ok(byTotal?.includes(count) === true, `${count} on --by's total line:\n${byText}`);
  }
  const empty = (await verbOf("changes").act({ from: "2000-01-01", to: "2000-01-01", by: undefined } as never, context, WORDS)).text;
  assert.ok(empty.includes("No decision link changed") && empty.includes("2000-01-01"), empty);
});

async function shelfWorld(t: TestContext) {
  const world = await adrWorld(t);
  const story = await world.library.addStory({ title: "Record decisions" });
  const forms = await world.library.addCapability({ story: story.id, title: "Forms" });
  const shelves = await world.library.addCapability({ story: story.id, title: "Shelves" });
  const libraryVerb = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => "name" in one.command && one.command.name === "new")!;
  const holding = (...held: readonly string[]): LibraryVerbContext => ({
    ...world.context,
    session: "lane",
    claims: async () => [
      { session: "other-lane", capability: shelves.id, since: "2026-12-01T00:00:00.000Z" },
      { session: "lane", increment: "increment_x", since: "2026-12-01T00:00:00.000Z" },
      ...held.map((capability, index) => ({ session: "lane", capability, since: `2026-12-02T00:00:0${index}.000Z` })),
    ],
  });
  const authority = JSON.stringify({ basis: "agent-derived", scribedBy: "lane", at: "2026-12-02T12:00:00.000Z" });
  const doors = [
    {
      door: "adr",
      write: (context: LibraryVerbContext, title: string) => world.verbOf("new").act({ title, text: "Decide it.", status: "accepted", basis: "agent-derived" }, context, WORDS),
      named: (context: LibraryVerbContext, title: string, cover: string) => world.verbOf("new").act({ title, text: "Decide it.", status: "accepted", basis: "agent-derived", "front-cover-of": cover }, context, WORDS),
      whole: (context: LibraryVerbContext, title: string) => world.verbOf("new").act({ title, text: "Decide it.", status: "accepted", basis: "agent-derived", "whole-project": true } as never, context, WORDS),
      both: (context: LibraryVerbContext, title: string, cover: string) => world.verbOf("new").act({ title, text: "Decide it.", status: "accepted", basis: "agent-derived", "front-cover-of": cover, "whole-project": true } as never, context, WORDS),
      flags: ["--front-cover-of", "--whole-project"],
      conflict: VerbRefusal,
    },
    {
      door: "library",
      write: (context: LibraryVerbContext, title: string) => libraryVerb.act({ "<kind>": "decision", "<fields>": { title, text: "Decide it.", status: "accepted", authority } } as never, context, WORDS),
      named: (context: LibraryVerbContext, title: string, cover: string) => libraryVerb.act({ "<kind>": "decision", "<fields>": { title, text: "Decide it.", status: "accepted", authority, frontCoverOf: cover } } as never, context, WORDS),
      whole: (context: LibraryVerbContext, title: string) => libraryVerb.act({ "<kind>": "decision", "<fields>": { title, text: "Decide it.", status: "accepted", authority, wholeProject: "true" } } as never, context, WORDS),
      both: (context: LibraryVerbContext, title: string, cover: string) => libraryVerb.act({ "<kind>": "decision", "<fields>": { title, text: "Decide it.", status: "accepted", authority, frontCoverOf: cover, wholeProject: "true" } } as never, context, WORDS),
      flags: ["--frontCoverOf", "--wholeProject"],
      conflict: SchemaError,
    },
  ];
  const stored = async (title: string) => (await world.library.list("decision")).filter((one) => one.fields.title === title);
  return { ...world, forms, shelves, holding, doors, stored };
}

for (const door of ["adr", "library"] as const) {
  const doorOf = async (t: TestContext) => {
    const world = await shelfWorld(t);
    return { ...world, ...world.doors.find((one) => one.door === door)! };
  };

  test(`31.33 · the \`${door}\` door's new verb, naming no front cover and no whole-project mark, holding one capability, stores that capability as a one-id frontCoverOf and names it in the reply, ignoring another session's claim and this session's claim on an increment`, async (t) => {
    const { forms, holding, write, stored } = await doorOf(t);
    const reply = await write(holding(forms.id), "Held one");
    const [written] = await stored("Held one");
    assert.deepEqual((written?.fields as { frontCoverOf?: string[] } | undefined)?.frontCoverOf, [forms.id], "stored frontCoverOf");
    assert.ok(reply.text.includes(forms.id) && reply.text.includes("Forms") && /shelf/.test(reply.text), `the reply names the capability and its shelf:\n${reply.text}`);
  });

  test(`31.33 · the \`${door}\` door's new verb, naming no front cover and no whole-project mark, holding none, is refused naming both flags, and writes nothing`, async (t) => {
    const { library, holding, write, flags, stored } = await doorOf(t);
    const { cursor } = await library.changesSince(0);
    await assert.rejects(write(holding(), "Held none"), (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, got: ${String(error)}`);
      for (const flag of flags) assert.ok(error.message.includes(flag), `names ${flag}:\n${error.message}`);
      return true;
    });
    assert.deepEqual(await stored("Held none"), [], "nothing written");
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "no change recorded");
  });

  test(`31.33 · the \`${door}\` door's new verb, naming no front cover, holding several capabilities, is refused naming each by title and id and asking for --front-cover-of, and writes nothing`, async (t) => {
    const { library, forms, shelves, holding, write, stored } = await doorOf(t);
    const { cursor } = await library.changesSince(0);
    await assert.rejects(write(holding(forms.id, shelves.id), "Held two"), (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, "a refusal");
      for (const [name, id] of [["Forms", forms.id], ["Shelves", shelves.id]] as const) assert.ok(error.message.includes(name) && error.message.includes(id), `names ${name} (${id}):\n${error.message}`);
      assert.ok(error.message.includes("--front-cover-of"), `asks which:\n${error.message}`);
      return true;
    });
    assert.deepEqual(await stored("Held two"), [], "nothing written");
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "no change recorded");
  });

  test(`31.33 · \`${door}\` given a front cover keeps it whatever capabilities the session holds, and the reply names no default shelf`, async (t) => {
    const { forms, shelves, holding, stored, named } = await doorOf(t);
    const reply = await named(holding(forms.id, shelves.id), "Named cover", shelves.id);
    const [written] = await stored("Named cover");
    assert.deepEqual((written?.fields as { frontCoverOf?: string[] } | undefined)?.frontCoverOf, [shelves.id]);
    assert.ok(!reply.text.includes("no shelf"), reply.text);
  });

  test(`31.33 · \`${door}\` given a comma list of front covers files the decision on each shelf, in the order given, whatever capabilities the session holds`, async (t) => {
    const { forms, shelves, holding, stored, named } = await doorOf(t);
    await named(holding(forms.id), "Two covers", `${shelves.id},${forms.id}`);
    const [written] = await stored("Two covers");
    assert.deepEqual((written?.fields as { frontCoverOf?: string[] } | undefined)?.frontCoverOf, [shelves.id, forms.id]);
  });

  test(`31.33 · \`${door}\` given the whole-project mark writes it, with no front cover, whatever capabilities the session holds`, async (t) => {
    const { forms, shelves, holding, stored, whole } = await doorOf(t);
    for (const [title, held] of [["Whole, holding none", []], ["Whole, holding one", [forms.id]], ["Whole, holding two", [forms.id, shelves.id]]] as const) {
      await whole(holding(...held), title);
      const [written] = await stored(title);
      const fields = written?.fields as { frontCoverOf?: string[]; wholeProject?: boolean } | undefined;
      assert.equal(fields?.wholeProject, true, `${title}: stored wholeProject`);
      assert.equal(fields?.frontCoverOf, undefined, `${title}: stored frontCoverOf`);
    }
  });

  test(`31.35 · \`${door}\` given a front cover and the whole-project mark is refused, and writes nothing`, async (t) => {
    const { library, forms, holding, stored, both, whole, conflict } = await doorOf(t);
    await whole(holding(), "Mark alone");
    assert.equal(((await stored("Mark alone"))[0]?.fields as { wholeProject?: boolean } | undefined)?.wholeProject, true, "the mark alone is written");
    const { cursor } = await library.changesSince(0);
    await assert.rejects(both(holding(), "Both given", forms.id), (error: unknown) => {
      assert.ok(error instanceof conflict, `a ${conflict.name}, got: ${String(error)}`);
      assert.ok(error.message.includes('"frontCoverOf" or "wholeProject", not both'), `names both conflicting fields:\n${error.message}`);
      return true;
    });
    assert.deepEqual(await stored("Both given"), [], "nothing written");
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "no change recorded");
  });
}

test("31.36 · adr list --project <project> lists that project's decisions, its filters applied to them, headed by the project's name when it is not this folder's; a project outside the circle is refused as library read refuses it", async (t) => {
  const [factoryName, productName, outsideName] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withStorytree([factoryName, productName, outsideName], async (storytree) => {
    const factory = await storytree.openProject(factoryName);
    await factory.markFactory();
    const product = await storytree.openProject(productName);
    await product.recordFactory(factoryName);
    await storytree.openProject(outsideName);
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-13T12:00:00.000Z") });
    t.after(() => t.mock.timers.reset());
    const factoryRule = await factory.recordDecision({ status: "accepted", title: "Factory ferry", text: "D1. The factory's.", loadBearing: true });
    const bearing = await product.recordDecision({ status: "accepted", title: "Ferries run", text: "D1. Run.", loadBearing: true });
    t.mock.timers.tick(1);
    const plain = await product.recordDecision({ status: "accepted", title: "Ferries are blue", text: "D1. Blue." });
    t.mock.timers.tick(1);
    const proposed = await product.recordDecision({ status: "proposed", title: "Ferries fly", text: "D1. Fly.", loadBearing: true });

    const list = ADR_FAMILY.verbs.find((one) => "name" in one.command && one.command.name === "list")!;
    const answered = async (library: Library, flags: Record<string, string | true>) => {
      const input = commandInput(list, {
        word: () => undefined,
        flag: (flag) => (typeof flags[flag] === "string" ? flags[flag] : undefined),
        flags: (flag) => (typeof flags[flag] === "string" ? [flags[flag]] : []),
        has: (flag) => Object.hasOwn(flags, flag),
        names: () => Object.keys(flags),
      });
      const context = { library, project: library.name, session: "prep", folder: tmpdir(), writer: { actor: "session:prep" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
      return list.act(input as never, context, WORDS);
    };
    const run = async (library: Library, flags: Record<string, string | true>): Promise<string> => (await answered(library, flags)).text;
    const nextOf = async (library: Library, flags: Record<string, string | true>) => (await answered(library, flags)).next?.map((step) => step.command);
    const bearingLine = `  ${adrOf(bearing)}  ${bearing.id}  [accepted]  load-bearing  Ferries run`;
    const plainLine = `  ${adrOf(plain)}  ${plain.id}  [accepted]  Ferries are blue`;
    const proposedLine = `  ${adrOf(proposed)}  ${proposed.id}  [proposed]  load-bearing  Ferries fly`;
    const factoryLine = `  ${adrOf(factoryRule)}  ${factoryRule.id}  [accepted]  load-bearing  Factory ferry`;
    const ofProduct = (...lines: string[]): string => [`project ${productName}:`, `${lines.length} decisions:`, ...lines].join("\n");

    assert.equal(await run(factory, { project: productName }), ofProduct(bearingLine, plainLine, proposedLine), "the built project's decisions, under its name");
    assert.equal(await run(factory, { project: productName, current: true }), ofProduct(bearingLine, plainLine), "--current");
    assert.equal(await run(factory, { project: productName, status: "proposed" }), ofProduct(proposedLine), "--status");
    assert.equal(await run(factory, { project: productName, "load-bearing": true }), ofProduct(bearingLine, proposedLine), "--load-bearing");
    assert.equal(await run(factory, { project: productName, current: true, "load-bearing": true }), ofProduct(bearingLine), "the filters together");
    assert.equal(await run(factory, { project: productName, status: "superseded" }), `project ${productName}:\nNo decisions match.`, "none of the named project's match");
    assert.equal(await run(product, { project: factoryName }), [`project ${factoryName}:`, "1 decisions:", factoryLine].join("\n"), "the factory's decisions, under its name");

    const factoryOwn = ["1 decisions:", factoryLine].join("\n");
    assert.equal(await run(factory, {}), factoryOwn, "without --project, the folder's decisions");
    assert.equal(await run(factory, { project: factoryName }), factoryOwn, "naming the folder's own project lists them, with no heading");

    assert.deepEqual(await nextOf(factory, { project: productName }), [`library read <id> --project ${productName}`], "the built project's decisions are read there");
    assert.deepEqual(await nextOf(product, { project: factoryName }), [`library read <id> --project ${factoryName}`], "the factory's decisions are read there");
    assert.deepEqual(await nextOf(factory, {}), ["adr pull <id|number>"], "without --project");
    assert.deepEqual(await nextOf(factory, { project: factoryName }), ["adr pull <id|number>"], "naming the folder's own project");

    const refusalOf = async (act: () => Promise<unknown>): Promise<VerbRefusal> => {
      let refusal: unknown;
      await assert.rejects(act(), (error: unknown) => {
        refusal = error;
        return true;
      });
      assert.ok(refusal instanceof VerbRefusal, `refused: ${String(refusal)}`);
      return refusal;
    };
    const read = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => "name" in one.command && one.command.name === "read")!;
    const context = { library: product, project: productName, session: "prep", folder: tmpdir(), writer: { actor: "session:prep" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext;
    const readRefusal = await refusalOf(() => read.act({ ids: [bearing.id], linked: false, project: outsideName } as never, context as never, WORDS));
    assert.ok(readRefusal.message.includes(outsideName), readRefusal.message);
    const listRefusal = await refusalOf(() => run(product, { project: outsideName }));
    assert.equal(listRefusal.message, readRefusal.message, "refused as library read refuses it");
    assert.deepEqual(listRefusal.next, readRefusal.next);
  });
});
