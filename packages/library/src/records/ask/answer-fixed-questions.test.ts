import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";

import { connect, useStoryKinds, type Library } from "../../index.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { connect as connectProject } from "../../project/index.js";
import { withStorytree } from "../../testing/library-api.js";
import { testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";
import { fileSlip, slip, slipFields } from "../../testing/slip-kind.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";
import { DataQuestions } from "./data-questions.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function world(t: TestContext): Promise<{ library: Library; run: (name: string, inputs: Record<string, unknown>) => Promise<string> }> {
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
  const context: LibraryVerbContext = { library, project, session: "person:owner", folder: tmpdir(), writer: { actor: "person:owner" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  return { library, run: async (name, inputs) => (await verbOf(name).act(inputs as never, context, WORDS)).text };
}

const TOPIC = "Mapped colour";

async function seedStateful(library: Library) {
  const work = { objective: "Do it", body: "Red then green" };
  const day = async (id: string): Promise<string> => (await library.get(id))!.updatedAt.slice(0, 10);
  const made = async (id: string): Promise<string> => (await library.get(id))!.createdAt.slice(0, 10);
  const openArc = await library.createArc({ title: `${TOPIC} rollout`, intent: "Roll it out", endState: "Rolled out" });
  const openIncrement = await library.addIncrement({ arc: openArc.id, title: `${TOPIC} first step`, ...work });
  const parkedArc = await library.createArc({ title: `${TOPIC} paused`, intent: "Pause it", endState: "Paused" });
  const paused = await library.addIncrement({ arc: parkedArc.id, title: "Paused sweep", ...work });
  await library.closeIncrement(paused.id, { pr: "#5", disposition: "landed" });
  await library.parkArc(parkedArc.id);
  const liveFyi = await library.recordFyi({ title: `${TOPIC} decided`, what: "It is decided", about: "PR #3", by: "watcher", at: "2026-12-03T09:00:00.000Z" });
  const research = await library.writeKnowledge("research", { title: `${TOPIC} survey`, description: "Which colours were tried", researched: "2026-11-05", findings: "Grey won." });
  const researchFyi = (await library.unheardFyis()).find(({ fields }) => fields.about === research.id)!;
  const replacedFyi = await library.recordFyi({ title: `${TOPIC} changed`, what: "It changed", about: "PR #1", by: "watcher", at: "2026-12-01T09:00:00.000Z" });
  const replacingFyi = await library.recordFyi({ title: "Palette shifted again", what: "It shifted", about: "PR #2", by: "watcher", at: "2026-12-02T09:00:00.000Z", replaces: [replacedFyi.id] } as never);
  const askedFyi = await library.recordFyi({ title: `${TOPIC} asked`, what: "It was asked", about: "PR #4", by: "watcher", at: "2026-12-04T09:00:00.000Z" });
  const asking = await library.raiseQuestion({ arc: openArc.id, title: "Which palette?", stakes: "The map needs one.", statement: "Which?", context: "Two options.", options: "Grey or brown.", replaces: [askedFyi.id] } as never);
  const closedArc = await library.createArc({ title: `${TOPIC} retired`, intent: "Retire it", endState: "Retired" });
  const retiring = await library.addIncrement({ arc: closedArc.id, title: "Palette sweep", ...work });
  const retired = await library.closeIncrement(retiring.id, { pr: "#6", disposition: "landed" });
  const landedStep = await library.addIncrement({ arc: openArc.id, title: `${TOPIC} landed step`, ...work });
  const landed = await library.closeIncrement(landedStep.id, { pr: "#7", disposition: "landed" });
  const withdrawnStep = await library.addIncrement({ arc: openArc.id, title: `${TOPIC} withdrawn step`, ...work });
  const withdrawn = await library.closeIncrement(withdrawnStep.id, { note: "Not needed after all", disposition: "withdrawn" });
  return {
    openArc, openIncrement, parkedArc, liveFyi, research, researchFyi, replacedFyi, askedFyi, closedArc, landedStep, withdrawnStep, day, made,
    replacedOn: await made(replacingFyi.id), askedOn: await made(asking.id),
    retiredOn: retired!.fields.outcome!.date, landedOn: landed!.fields.outcome!.date, withdrawnOn: withdrawn!.fields.outcome!.date,
  };
}

test("27.6 · library find gives current state: other records, then decisions superseded in part (clause-scoped, or a `narrows` not yet moved), each most recently changed first; superseded decisions, records of a kind that keeps history, closed arcs and increments, FYIs a newer message replaces and research records come back, last and most recently changed first, only with --history", async (t) => {
  t.after(useStoryKinds([slip]));
  const { library, run } = await world(t);
  const current = await library.defineTerm({ term: "Mapped colour", meaning: "Green, red or yellow once explored." });
  const replaced = await library.recordDecision({ status: "accepted", title: "Mapped colour is grey", text: "D1. Grey." });
  await library.recordDecision({ status: "accepted", title: "Grey for parked", text: "D1. Grey is parked's.", supersedes: [replaced.id], justifications: { [replaced.id]: "It replaces the earlier rule." } });
  const narrowed = await library.recordDecision({ status: "accepted", title: "Mapped colour is brown", text: "D1. Brown. D2. Brown everywhere." });
  await library.recordDecision({ status: "accepted", title: "Explored islands take their health", text: "D1. Explored is not brown.", supersedesClauses: [{ decision: narrowed.id, clauses: ["D2"] }], justifications: { [narrowed.id]: "It replaces the earlier rule's D2." } });
  const ochre = await library.recordDecision({ status: "accepted", title: "Mapped colour is ochre", text: "D1. Ochre." });
  const lower = await connectProject({ url: testServerUrl() });
  try {
    await (await lower.openProject(library.name)).records.create("decision", { status: "accepted", title: "Coasts take sand", text: "D1. Coasts are sand.", narrows: [ochre.id] });
  } finally {
    await lower.close();
  }
  const earlier = await fileSlip(library, "Mapped colour redirect");
  const later = await fileSlip(library, "Mapped colour confusion");
  const state = await seedStateful(library);
  await library.editNote(narrowed.id, { text: "D1. Brown, for the unexplored part. D2. Brown everywhere." });

  const ids = async (history: boolean): Promise<string[]> =>
    (await run("find", { words: ["mapped", "colour"], history })).split("\n").map((line) => /^\s+(\w+_[0-9a-f]{12})\s/.exec(line)?.[1]).filter((id) => id !== undefined);
  const live = new Set([current.id, state.liveFyi.id, state.researchFyi.id, state.openArc.id, state.openIncrement.id, state.parkedArc.id]);
  const byDefault = await ids(false);
  assert.deepEqual(new Set(byDefault.slice(0, 6)), live, "an open arc, a parked arc, an open increment and FYIs nobody replaces, the research report's own included, stay in the default");
  assert.deepEqual(byDefault.slice(6), [narrowed.id, ochre.id], "current state only: no record of a history kind, superseded decision, closed arc or increment, replaced FYI or research record");
  const order = await ids(true);
  assert.deepEqual(new Set(order.slice(0, 6)), live, "current first");
  assert.deepEqual(order.slice(6, 8), [narrowed.id, ochre.id], "then the decisions superseded in part, most recently changed first, though one was edited last");
  assert.deepEqual(
    order.slice(8),
    [state.withdrawnStep.id, state.landedStep.id, state.closedArc.id, state.askedFyi.id, state.replacedFyi.id, state.research.id, later.id, earlier.id, replaced.id],
    "history last, most recently changed first",
  );
});

test("27.1 · library count tallies live records by kind and status, a kind that declares a state counted by that field, and open increments by arc, leaving health out", async (t) => {
  t.after(useStoryKinds([slip]));
  const { library, run } = await world(t);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const work = { objective: "Do it", body: "Red then green" };
  await library.addIncrement({ arc: arc.id, title: "One", ...work });
  await library.addIncrement({ arc: arc.id, title: "Two", ...work });
  const done = await library.addIncrement({ arc: arc.id, title: "Three", ...work });
  await library.closeIncrement(done.id, { pr: "#1", disposition: "landed" });
  await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up needs one.", statement: "Which?", context: "Two options.", options: "Mailgun or Postmark." });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const contract = await library.addContract({ capability: form.id, title: "It sends" });
  await library.reportHealth(contract.id, "passing", { by: "test-runner" });
  const gone = await library.defineTerm({ term: "Gone", meaning: "Retired." });
  await library.retire(gone.id, "wrong");
  await fileSlip(library, "Left open");
  await fileSlip(library, "Left open too");
  await fileSlip(library, "Finished", { state: "done", settledBy: "#4" });

  const counted = await run("count", {});
  assert.match(counted, /^[ \t]+slip\s+3: open 2, done 1$/m);
  assert.match(counted, /^[ \t]+increment\s+3: proposal 2, closed 1$/m);
  assert.match(counted, /^[ \t]+question\s+1: open 1$/m);
  assert.match(counted, /^[ \t]+story\s+1$/m);
  assert.match(counted, new RegExp(`2 open\\s+${arc.id}\\s+Launch`), "open increments by arc, with its title");
  assert.doesNotMatch(counted, /health/, "health readings are not counted");
  assert.doesNotMatch(counted, /definition/, "a retired record is not counted");
});

test("27.2 · library changes lists the latest changes newest first by sequence number, at most 20, health left out", async (t) => {
  const { library, run } = await world(t);
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const contract = await library.addContract({ capability: form.id, title: "It sends" });
  for (let n = 1; n <= 22; n += 1) await library.defineTerm({ term: `Term ${n}`, meaning: "A word." });
  await library.reportHealth(contract.id, "passing", { by: "test-runner" });

  const lines = (await run("changes", { limit: undefined })).split("\n").filter((line) => /^\s+\d+\s/.test(line));
  assert.equal(lines.length, 20, "at most 20 rows");
  assert.match(lines[0]!, /created\s+definition\s+definition_[0-9a-f]{12}\s+Term 22$/, "newest first, health left out");
  assert.match(lines[19]!, /Term 3$/);
  const seqs = lines.map((line) => Number(/^\s+(\d+)/.exec(line)![1]));
  assert.deepEqual(seqs, [...seqs].sort((one, other) => other - one), "by sequence number, newest first");

  const few = (await run("changes", { limit: "2" })).split("\n").filter((line) => /^\s+\d+\s/.test(line));
  assert.equal(few.length, 2);
  await assert.rejects(run("changes", { limit: "21" }), VerbRefusal, "never more than 20");
});

test("27.3 · library find lists live records whose title holds every word, at most 20, long titles cut, each hit followed by its state and date", async (t) => {
  const chore = { ...slip, kind: "chore", note: { ...slip.note!, name: "Chore" } };
  t.after(useStoryKinds([slip, chore]));
  const { library, run } = await world(t);
  const arc = await library.createArc({ title: "Voice reaches storytree", intent: "Talk to it", endState: "It answers" });
  const long = `Voice ${"very ".repeat(40)}long title`;
  await library.addIncrement({ arc: arc.id, title: long, objective: "Do it", body: "Red then green" });
  for (let n = 1; n <= 22; n += 1) await library.defineTerm({ term: `voice term ${n}`, meaning: "A word." });
  const decision = await library.recordDecision({ status: "accepted", title: "Speak plainly", text: "D1. Short answers." });
  await library.defineTerm({ term: "Storytree speaks", meaning: "Out loud." });

  const both = await run("find", { words: ["STORYTREE", "voice"] });
  assert.match(both, new RegExp(`${arc.id}\\s+\\[arc\\]\\s+Voice reaches storytree`), "case-insensitive, every word");
  assert.doesNotMatch(both, /Storytree speaks/, "a title missing a word is left out");
  assert.match(await run("find", { words: ["reach"] }), /Voice reaches storytree/, "a word is found by its start");
  assert.equal(await run("find", { words: ["each"] }), 'No titles holding "each".', "never inside a word");
  assert.equal(await run("find", { words: ["term.1"] }), 'No titles holding "term.1".', "a word is matched as written, never as a pattern");

  const many = (await run("find", { words: ["voice"] })).split("\n").filter((line) => /^\s+\w+_[0-9a-f]{12}\s/.test(line));
  assert.equal(many.length, 20, "at most 20 rows");
  const cut = (await run("find", { words: ["very", "long"] })).split("\n").find((line) => line.includes("increment_"))!;
  assert.ok(cut.length < 160 && /…  \(.+\)$/.test(cut), `a long title is cut, then marked: ${cut}`);

  const number = String(decision.fields.number);
  const decided = (await library.get(decision.id))!.updatedAt.slice(0, 10);
  for (const name of [number, `ADR-${number.padStart(4, "0")}`, `adr-${number}`]) {
    assert.match(await run("find", { words: [name] }), new RegExp(`^  ${decision.id}  \\[decision\\]  Speak plainly  \\(accepted ${decided}\\)$`, "m"), `${name} finds the decision, marked`);
  }

  const state = await seedStateful(library);
  const gone = await library.recordDecision({ status: "accepted", title: "Mapped colour is grey", text: "D1. Grey." });
  await library.recordDecision({ status: "accepted", title: "Grey for parked", text: "D1. Grey is parked's.", supersedes: [gone.id], justifications: { [gone.id]: "It replaces the earlier rule." } });
  const partly = await library.recordDecision({ status: "accepted", title: "Mapped colour is brown", text: "D1. Brown. D2. Brown everywhere." });
  await library.recordDecision({ status: "accepted", title: "Explored islands take their health", text: "D1. Explored is not brown.", supersedesClauses: [{ decision: partly.id, clauses: ["D2"] }], justifications: { [partly.id]: "It replaces the earlier rule's D2." } });
  const kept = await library.recordDecision({ status: "accepted", title: "Mapped colour is ochre", text: "D1. Ochre." });
  const slipped = await fileSlip(library, "Mapped colour redirect");
  const chored = await library.createStoryRecord("chore" as never, slipFields("Mapped colour tidy", { state: "open" }) as never) as { id: string; type: string };
  const term = await library.defineTerm({ term: "Mapped colour word", meaning: "A word." });
  const marked = (await run("find", { words: ["mapped", "colour"], history: true })).split("\n");
  const hit = (record: { readonly id: string; readonly type: string }, title: string, mark: string): void => {
    assert.ok(marked.includes(`  ${record.id}  [${record.type}]  ${title}  (${mark})`), `${record.id} is marked (${mark}): ${marked.join("\n")}`);
  };
  hit(state.openArc, "Mapped colour rollout", `active ${await state.day(state.openArc.id)}`);
  hit(state.parkedArc, "Mapped colour paused", `parked ${await state.day(state.parkedArc.id)}`);
  hit(state.openIncrement, "Mapped colour first step", `proposal ${await state.day(state.openIncrement.id)}`);
  hit(state.closedArc, "Mapped colour retired", `closed ${state.retiredOn}`);
  hit(state.landedStep, "Mapped colour landed step", `closed landed ${state.landedOn}`);
  hit(state.withdrawnStep, "Mapped colour withdrawn step", `closed withdrawn ${state.withdrawnOn}`);
  hit(state.replacedFyi, "Mapped colour changed", `replaced ${state.replacedOn}`);
  hit(state.askedFyi, "Mapped colour asked", `replaced ${state.askedOn}`);
  hit(state.liveFyi, "Mapped colour decided", await state.day(state.liveFyi.id));
  hit(state.researchFyi, "Research report: Mapped colour survey", await state.day(state.researchFyi.id));
  hit(state.research, "Mapped colour survey", await state.made(state.research.id));
  hit(gone, "Mapped colour is grey", `superseded ${await state.day(gone.id)}`);
  hit(partly, "Mapped colour is brown", `narrowed ${await state.day(partly.id)}`);
  hit(kept, "Mapped colour is ochre", `accepted ${await state.day(kept.id)}`);
  hit(slipped, "Mapped colour redirect", `open ${await state.day(slipped.id)}`);
  hit(chored, "Mapped colour tidy", `open ${await state.day(chored.id)}`);
  hit(term, "Mapped colour word", await state.day(term.id));
  for (const [record, mark] of [[gone, "superseded"], [partly, "narrowed"]] as const) {
    const named = await run("find", { words: [String(record.fields.number)] });
    assert.ok(named.split("\n").includes(`  ${record.id}  [decision]  ${record.fields.title}  (${mark} ${await state.day(record.id)})`), `a ${mark} decision is found by its number, marked: ${named}`);
  }
});

test("27.4 · library read takes a decision's number, 1103 or ADR-1103, in place of its id", async (t) => {
  const { library, run } = await world(t);
  const decision = await library.recordDecision({ status: "accepted", title: "Speak plainly", text: "D1. Short answers." });
  const number = Number(decision.fields.number);
  for (const name of [String(number), `ADR-${String(number).padStart(4, "0")}`]) {
    const read = await run("read", { ids: [name], linked: false, field: undefined });
    assert.match(read, new RegExp(`^${decision.id}  \\[decision\\]`), `${name} reads the decision whole`);
    assert.match(read, /text: D1\. Short answers\./);
  }
  await assert.rejects(run("read", { ids: [String(number + 50)], linked: false, field: undefined }), (error: unknown) => error instanceof VerbRefusal && new RegExp(`${number + 50}`).test(error.message));
});


test("27.7 · naming(id) returns every live record but health that names the id in a field or among a list field's members, whole and in id order, leaving out prose mentions, and none for an id nothing names", async () => {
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

test("27.8 · linkingIn(id) returns every live record whose stored links hold the id (an increment, a question, a note) and every record whose kind names a linkedBy field that holds the id, whole and in id order, leaving out a record naming it only in its text or in another field, and none for an id nothing links to", async (t) => {
  t.after(useStoryKinds([slip]));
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
    const settled = await fileSlip(lib, "Mail sent inline", { state: "done", settledBy: queue.id });
    await lib.writeKnowledge("principle", {
      title: "Mail is cheap", description: "Sending costs little.", statement: `As ${queue.id} says, mail is queued.`, why: "It is.", howToApply: "Send freely.",
    });
    await lib.recordDecision({ status: "accepted", title: "Mail by topic", text: "Topics replace the queue.", supersedes: [queue.id], justifications: { [queue.id]: "It replaces the queue rule." } } as never);
    await fileSlip(lib, "Bounces unread", { state: "done", settledBy: "#12" });
    await fileSlip(lib, "Names it in another field", { detail: queue.id });

    const expected = await Promise.all([increment.id, question.id, principle.id, settled.id].sort().map((id) => lib.get(id)));
    assert.deepEqual(await lib.linkingIn(queue.id), expected, "the increment, question and note linking it and the slip it settled, whole, in id order; not the note citing it in its text nor the decision superseding it");
    assert.deepEqual(await lib.linkingIn("decision_000000000000"), []);
  });
});

test("27.9 · linkingIn includes dormant local voice links and feedback routedTo, and a product's factory voice elsewhere entries naming that product, without writing reciprocal target links", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([factory, product], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.markFactory();
    const before = await storytree.openProject(product);
    await before.recordFactory(factory);
    await before.close();
    const lib = await storytree.openProject(product);
    const arc = await lib.createArc({ title: "Messages", intent: "Read routed notes", endState: "Every route links back" });
    const increment = await lib.addIncrement({ arc: arc.id, title: "Route notes", objective: "Link them", body: "Red then green" });
    const targetBefore = await lib.get(increment.id);
    const localVoice = "voice.note_000000000101";
    const localFeedback = "feedback_000000000102";
    const factoryVoice = "voice.note_000000000103";
    const put = async (project: string, id: string, type: string, fields: Record<string, unknown>) => {
      await withTestClient(async (client) => {
        await client.query("INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, $2, 1, $3::jsonb, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')", [id, type, JSON.stringify(fields)]);
      }, `storytree_${project}`);
    };
    await put(product, localVoice, "voice.note", { kind: "idea", session: "voice-test", text: "Local voice", arc: arc.id, links: [increment.id] });
    await put(product, localFeedback, "feedback", { text: "Local feedback", arc: arc.id, routedTo: increment.id });
    await put(factory, factoryVoice, "voice.note", { kind: "idea", session: "voice-test", text: "Factory voice", arc: arc.id, arcProject: product, elsewhere: { [increment.id]: product } });
    await put(factory, "voice.note_000000000104", "voice.note", { kind: "idea", session: "voice-test", text: "Another product's route", elsewhere: { [increment.id]: "other-product" } });
    await put(product, "voice.note_000000000105", "voice.note", { kind: "idea", session: "voice-test", text: `Only prose names ${increment.id}` });

    const factoryLibrary = lib.factoryLibrary();
    assert.ok(factoryLibrary, "the product has its factory library");
    const expected = await Promise.all([
      lib.get(localVoice),
      lib.get(localFeedback),
      factoryLibrary.get(factoryVoice),
    ]);
    expected.sort((one, other) => one!.id.localeCompare(other!.id));
    assert.deepEqual(await lib.linkingIn(increment.id), expected);
    assert.deepEqual(await lib.get(increment.id), targetBefore, "the back-link read writes nothing onto its target");
  });
});

test("27.10 · library find --project looks up titles, and a decision's number, in that project's library: the folder's factory or a project it builds, naming the folder's own project the folder's library, a project outside the circle refused", async () => {
  const [factoryName, productName, outsideName] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withStorytree([factoryName, productName, outsideName], async (storytree) => {
    const factory = await storytree.openProject(factoryName);
    await factory.markFactory();
    const product = await storytree.openProject(productName);
    await product.recordFactory(factoryName);
    await storytree.openProject(outsideName);
    const factoryRule = await factory.recordDecision({ status: "accepted", title: "Ferry rule", text: "D1. The factory's." });
    const productRule = await product.recordDecision({ status: "accepted", title: "Ferry rule", text: "D1. The product's." });
    const factoryOnly = await factory.defineTerm({ term: "Ferry factory word", meaning: "A word." });
    const productOnly = await product.defineTerm({ term: "Ferry product word", meaning: "A word." });
    const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
    const find = family.verbs.find((one) => mounted(one.command) && one.command.name === "find")!;
    const contextOf = (library: Library): LibraryVerbContext => ({ library, project: library.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) });
    const from = async (library: Library, words: string[], project: string | undefined): Promise<string> => (await find.act({ words, history: false, project } as never, contextOf(library), WORDS)).text;
    const fromFactory = contextOf(factory).library;
    const fromProduct = contextOf(product).library;

    const built = await from(fromFactory, ["ferry"], productName);
    assert.ok(built.includes(productRule.id) && built.includes(productOnly.id), `the built project's hits: ${built}`);
    assert.ok(!built.includes(factoryRule.id) && !built.includes(factoryOnly.id), `none of the folder's own: ${built}`);
    const reached = await from(fromProduct, ["ferry"], factoryName);
    assert.ok(reached.includes(factoryRule.id) && reached.includes(factoryOnly.id), `the factory's hits: ${reached}`);
    assert.ok(!reached.includes(productRule.id) && !reached.includes(productOnly.id), `none of the folder's own: ${reached}`);

    const number = String(productRule.fields.number);
    const numbered = await from(fromFactory, [number], productName);
    assert.ok(numbered.includes(productRule.id) && !numbered.includes(factoryRule.id), `a decision's number is looked up in that project: ${numbered}`);

    const own = await from(fromProduct, ["ferry"], productName);
    assert.ok(own.includes(productRule.id) && own.includes(productOnly.id) && !own.includes(factoryRule.id), `naming the folder's own project is the folder's library: ${own}`);

    await assert.rejects(from(fromProduct, ["ferry"], outsideName), (error: unknown) => error instanceof VerbRefusal && error.message.includes(outsideName), "a project outside the circle is refused");
  });
});

interface Seeded {
  readonly id: string;
  readonly type: string;
  readonly fields: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

function seededLibrary(): { readonly rows: readonly Seeded[]; readonly scarce: readonly { readonly id: string; readonly mark: string }[] } {
  const rows: Seeded[] = [];
  const noon = (date: string): string => `${date}T12:00:00.000Z`;
  const add = (type: string, fields: Record<string, unknown>, updated = "2026-01-01", created = updated): string => {
    const id = `${type}_${(rows.length + 1).toString(16).padStart(12, "0")}`;
    rows.push({ id, type, fields, created_at: noon(created), updated_at: noon(updated) });
    return id;
  };
  const arc = (title: string, updated?: string, more: Record<string, unknown> = {}): string => add("arc", { title, intent: "Do it", endState: "Done", ...more }, updated);
  const work = (of: string, title: string, date?: string, updated?: string): string =>
    add("increment", { arc: of, title, objective: "Do it", body: "Red then green", ...(date === undefined ? { status: "proposal" } : { status: "closed", outcome: { disposition: "landed", date } }) }, updated);
  const question = (of: string, title: string, lifecycle: "open" | "settled", updated?: string, more: Record<string, unknown> = {}): string =>
    add("question", { arc: of, title, lifecycle, statement: "Which?", ...more }, updated);
  const fyi = (title: string, updated?: string, more: Record<string, unknown> = {}): string => add("fyi", { title, what: "It happened", about: "PR #1", by: "watcher", ...more }, updated);
  const decision = (title: string, updated?: string, more: Record<string, unknown> = {}): string => add("decision", { title, status: "accepted", text: "D1. Do it. D2. Always.", ...more }, updated);

  for (let n = 0; n < 120; n += 1) {
    const owner = arc(`Common arc ${n}`, undefined, n % 10 === 0 ? { parked: true } : {});
    work(owner, `Common step ${n}`, "2026-01-02");
    work(owner, `Common next step ${n}`, n % 2 === 0 ? "2026-01-03" : undefined);
    question(owner, `Common question ${n}`, n % 4 === 0 ? "open" : "settled");
    const message = fyi(`Common message ${n}`);
    if (n % 2 === 0) fyi(`Common newer message ${n}`, undefined, { replaces: [message] });
    const rule = decision(`Common rule ${n}`);
    if (n % 3 === 0) decision(`Common later rule ${n}`, undefined, { supersedes: [rule] });
    if (n % 3 === 1) decision(`Common narrower rule ${n}`, undefined, { narrows: [rule] });
  }

  const closedArc = arc("Scarce finished arc", "2026-02-01");
  const closedStep = work(closedArc, "Scarce landed step", "2026-03-01", "2026-02-02");
  work(closedArc, "Helper last step", "2026-03-05");
  const askedArc = arc("Scarce asked arc", "2026-02-14");
  work(askedArc, "Helper asked step", "2026-03-02");
  const openQuestion = question(askedArc, "Scarce question", "open", "2026-02-13");
  const openArc = arc("Scarce open arc", "2026-02-12");
  const openStep = work(openArc, "Scarce next step", undefined, "2026-02-11");
  work(openArc, "Helper done step", "2026-03-03");
  const parkedArc = arc("Scarce parked arc", "2026-02-10", { parked: true });
  work(parkedArc, "Helper parked step", "2026-03-04");
  const emptyArc = arc("Scarce empty arc", "2026-02-09");
  const liveFyi = fyi("Scarce message", "2026-02-08");
  const replacedFyi = fyi("Scarce old message", "2026-02-03");
  add("fyi", { title: "Helper later message", replaces: [replacedFyi] }, "2026-01-01", "2026-03-09");
  add("question", { arc: closedArc, title: "Helper answer", lifecycle: "settled", statement: "Which?", replaces: [replacedFyi] }, "2026-01-01", "2026-03-07");
  const liveRule = decision("Scarce standing rule", "2026-02-07");
  add("decision", { title: "Helper proposal", status: "proposed", text: "D1. Maybe.", supersedes: [liveRule] });
  const superseded = decision("Scarce old rule", "2026-02-04");
  decision("Helper new rule", undefined, { supersedes: [superseded] });
  const narrowed = decision("Scarce narrowed rule", "2026-02-06");
  decision("Helper narrowing rule", undefined, { narrows: [narrowed] });
  const clauses = decision("Scarce clause rule", "2026-02-05");
  decision("Helper clause rule", undefined, { supersedesClauses: [{ decision: clauses, clauses: ["D2"] }] });

  return {
    rows,
    scarce: [
      { id: askedArc, mark: "active 2026-02-14" },
      { id: openQuestion, mark: "open 2026-02-13" },
      { id: openArc, mark: "active 2026-02-12" },
      { id: openStep, mark: "proposal 2026-02-11" },
      { id: parkedArc, mark: "parked 2026-02-10" },
      { id: emptyArc, mark: "active 2026-02-09" },
      { id: liveFyi, mark: "2026-02-08" },
      { id: liveRule, mark: "accepted 2026-02-07" },
      { id: narrowed, mark: "narrowed 2026-02-06" },
      { id: clauses, mark: "narrowed 2026-02-05" },
      { id: superseded, mark: "superseded 2026-02-04" },
      { id: replacedFyi, mark: "replaced 2026-03-07" },
      { id: closedStep, mark: "closed landed 2026-03-01" },
      { id: closedArc, mark: "closed 2026-03-05" },
    ],
  };
}

test("27.11 · findByTitle reads the library's records the same number of times for a word many titles hold as for a word few hold, with and without history, each lookup giving its hits", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async () => {
    const storytree = await connectProject({ url: testServerUrl(), maxConnections: 1 });
    try {
      const project = await storytree.openProject(name);
      const { rows, scarce } = seededLibrary();
      await withTestClient(async (client) => {
        await client.query(
          `INSERT INTO record (id, type, version, fields, created_at, updated_at)
             SELECT id, type, 1, fields, created_at, updated_at
               FROM jsonb_to_recordset($1::jsonb) AS seeded(id text, type text, fields jsonb, created_at timestamptz, updated_at timestamptz)`,
          [JSON.stringify(rows)],
        );
        await client.query("ANALYZE record");
      }, `storytree_${name}`);

      const readSoFar = async (): Promise<number> => {
        await project.pool.query("SELECT pg_stat_force_next_flush()");
        const { rows: counted } = await project.pool.query<{ read: string }>(
          "SELECT coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) AS read FROM pg_stat_user_tables WHERE relid = 'record'::regclass",
        );
        return Number(counted[0]!.read);
      };
      const questions = new DataQuestions(project.pool);
      const lookup = async (word: string, history: boolean): Promise<{ hits: { id: string; mark: string }[]; read: number }> => {
        const before = await readSoFar();
        const hits = await questions.findByTitle([word], { history });
        return { hits: hits.map(({ id, mark }) => ({ id, mark })), read: (await readSoFar()) - before };
      };

      const fewCurrent = await lookup("scarce", false);
      const manyCurrent = await lookup("common", false);
      const fewAll = await lookup("scarce", true);
      const manyAll = await lookup("common", true);

      assert.deepEqual(fewAll.hits, scarce, "every check is met by a title holding the rare word, each hit in order with its mark");
      assert.deepEqual(fewCurrent.hits, scarce.slice(0, 10), "without history the superseded, replaced and closed ones are left out");
      assert.equal(manyCurrent.hits.length, 20, "the common word is held by more titles than one answer gives");
      assert.equal(manyAll.hits.length, 20, "the common word is held by more titles than one answer gives, with history");
      assert.ok(fewCurrent.read >= rows.length && fewAll.read >= rows.length, `the counters saw each lookup read the library of ${rows.length} records: ${fewCurrent.read}, ${fewAll.read}`);
      assert.deepEqual(
        { current: manyCurrent.read, history: manyAll.read },
        { current: fewCurrent.read, history: fewAll.read },
        `records read for the common word (actual) and the rare word (expected), in a library of ${rows.length} records`,
      );
    } finally {
      await storytree.close();
    }
  });
});
