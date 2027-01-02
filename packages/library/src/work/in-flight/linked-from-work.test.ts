import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";
import { connect } from "../../index.js";
import { withStorytree } from "../../testing/library-api.js";
import { testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function world(t: { after(fn: () => Promise<void>): void }) {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === name)!;
  const base = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [] };
  const context: LibraryVerbContext = { ...base, testedNumbers: async () => ({ tested: [], untested: [] }) };
  const tools: NoteToolContext = { ...base, notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined };
  return { library, verbOf, toolOf, context, tools };
}

test("6.50 · library links, library read's \"Linked from:\" and the open tool's \"Linked from:\" list an increment and a question linking to a decision, each with no state", async (t) => {
  const { library, verbOf, toolOf, context, tools } = await world(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "D1. Queue. D2. Retry. D3. Bounce." });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [queue.id] });
  const question = await library.raiseQuestion({ arc: arc.id, title: "Which queue?", stakes: "Mail needs one.", statement: "Which?", context: "Two.", options: "Redis or Postgres.", links: [queue.id] });
  const linking = [increment, question];

  const listed = (await verbOf("links").act({ artifact: queue.id }, context, WORDS)).text;
  const listedLines = listed.split("\n");
  assert.equal(listedLines[0], `2 artifacts link to ${queue.id}:`, listed);
  for (const record of linking) assert.ok(listedLines.some((line) => line.startsWith(`  ${record.id}  [${record.type}]  `)), `library links lists the ${record.type}:\n${listed}`);

  const read = (await verbOf("read").act({ ids: [queue.id], linked: false, field: undefined }, context, WORDS)).text;
  const readLines = read.split("\n");
  assert.ok(readLines.includes("Linked from:"), `library read has a Linked from section:\n${read}`);
  const readFrom = readLines.slice(readLines.indexOf("Linked from:") + 1);
  for (const record of linking) assert.ok(readFrom.some((line) => line.startsWith(`  ${record.id}  [${record.type}]  `)), `library read lists the ${record.type} under Linked from:\n${read}`);

  const opened = await toolOf("open").act({ id: queue.id }, tools, WORDS);
  const openLines = opened.text.split("\n");
  assert.ok(openLines.includes("Linked from:"), `open has a Linked from section:\n${opened.text}`);
  const openFrom = openLines.slice(openLines.indexOf("Linked from:") + 1);
  for (const record of linking) assert.ok(openFrom.some((line) => line.includes(record.id)), `open lists the ${record.type} under Linked from:\n${opened.text}`);
  assert.deepEqual((opened.data as { linkedFrom: { id: string }[] }).linkedFrom.map(({ id }) => id).sort(), linking.map(({ id }) => id).sort());
  assert.ok(openFrom.some((line) => line.includes(`(${increment.id})`)), `and none of a kind that declares none:\n${opened.text}`);
  assert.deepEqual((opened.data as { linkedFrom: { id: string; state?: string }[] }).linkedFrom.map(({ id, state }) => [id, state]).sort(), linking.map(({ id }) => [id, undefined]).sort(), "and its data carries no state");
});

test("27.7 · naming(id) returns an increment that lists a capability, beside its contract, cover and edge, whole and in id order, and for a contract the increment linking it, leaving its health record out", async () => {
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

test("27.8 · linkingIn(id) returns the increment and the question whose stored links hold the id, whole and in id order", async (t) => {
  const { library: lib } = await world(t);
  const queue = await lib.recordDecision({ status: "accepted", title: "Mail by queue", text: "Send mail from a queue." });
  const arc = await lib.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await lib.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [queue.id] });
  const question = await lib.raiseQuestion({ arc: arc.id, title: "Which queue?", stakes: "Mail needs one.", statement: "Which?", context: "Two.", options: "Redis or Postgres.", links: [queue.id] });

  const expected = await Promise.all([increment.id, question.id].sort().map((id) => lib.get(id)));
  assert.deepEqual(await lib.linkingIn(queue.id), expected);
});

test("27.9 · linkingIn includes dormant local voice links and feedback routedTo, and a product's factory voice elsewhere entries naming that product, for an increment, without writing reciprocal target links", async () => {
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
