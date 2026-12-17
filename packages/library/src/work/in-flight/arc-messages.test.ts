import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { z } from "zod";

import { connect, useStoryKinds, type PluginRecordKind, type SchemaRecord } from "../../index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";

const VOICE_V2 = {
  kind: "voice.note",
  version: 2,
  writers: ["storytree_voice"],
  fields: {
    type: "object",
    properties: {
      words: { type: "string", minLength: 1 },
      channel: { type: "string" },
      kind: { type: "string" },
      session: { type: "string" },
      arc: { type: "string" },
      arcProject: { type: "string" },
      links: { type: "array", items: { type: "string" } },
      elsewhere: { type: "object" },
      supersedes: { type: "array", items: { type: "string" } },
    },
    required: ["words", "channel"],
    additionalProperties: false,
  },
  upgrades: [{ from: 1, name: "text-becomes-words", rename: { text: "words" }, set: { channel: "voice" } }],
} as const satisfies PluginRecordKind;

interface StoredMessage {
  readonly id: string;
  readonly type: string;
  readonly fields: Record<string, unknown>;
  readonly at: string;
  readonly version?: number;
}

async function store(project: string, records: readonly StoredMessage[]): Promise<void> {
  await withTestClient(async (client) => {
    for (const record of records) {
      await client.query(
        "INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, $2, $3, $4::jsonb, $5, $5)",
        [record.id, record.type, record.version ?? 1, JSON.stringify(record.fields), record.at],
      );
    }
  }, `storytree_${project}`);
}

function voice(id: string, at: string, fields: Record<string, unknown>): StoredMessage {
  return { id, type: "voice.note", at, fields: { kind: "idea", session: "voice-test", ...fields } };
}

test("10.76 · arcMessages returns live local and factory voice and feedback records on the arc oldest first, schema-upgraded with their source project, and excludes superseded, misplaced and other records", async (t: TestContext) => {
  const undo = useStoryKinds([{ kind: "feedback", version: 1, schema: z.object({ text: z.string(), arc: z.string().optional(), routedTo: z.string().optional() }).strict() }]);
  t.after(undo);
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${factory}`, `storytree_${product}`]);
    }
  });
  const made = await storytree.openProject(factory);
  await made.markFactory();
  const before = await storytree.openProject(product);
  await before.recordFactory(factory);
  await before.close();
  const library = await storytree.openProject(product, { kinds: [VOICE_V2] });
  const arc = await library.createArc({ title: "Messages", intent: "Read routed notes", endState: "Every live note is listed" });
  const otherArc = await library.createArc({ title: "Other", intent: "Elsewhere", endState: "Elsewhere done" });
  const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
  const local = voice("voice.note_000000000001", at(1), { text: "Local oldest", arc: arc.id });
  const fromFactory = voice("voice.note_000000000002", at(2), { text: "Factory second", arc: arc.id, arcProject: product });
  const feedback = { id: "feedback_000000000003", type: "feedback", at: at(3), fields: { text: "Feedback third", arc: arc.id, routedTo: "increment_000000000003" } };
  const ownProject = voice("voice.note_000000000004", at(4), { text: "Own project fourth", arc: arc.id, arcProject: product });
  const supersededLocal = voice("voice.note_000000000005", at(0), { text: "Superseded local", arc: arc.id });
  const supersededFactory = voice("voice.note_000000000006", at(0), { text: "Superseded factory", arc: arc.id, arcProject: product });
  await store(product, [
    local,
    feedback,
    ownProject,
    supersededLocal,
    voice("voice.note_000000000007", at(5), { text: "Replacement", supersedes: [supersededLocal.id] }),
    voice("voice.note_000000000008", at(6), { text: "Another arc", arc: otherArc.id }),
    voice("voice.note_000000000009", at(7), { text: "Another product", arc: arc.id, arcProject: factory }),
    { id: "decision_00000000000a", type: "decision", version: 2, at: at(8), fields: { status: "accepted", title: "Not a message", text: "No.", arc: arc.id } },
  ]);
  await store(factory, [
    fromFactory,
    supersededFactory,
    voice("voice.note_00000000000b", at(5), { text: "Factory replacement", supersedes: [supersededFactory.id] }),
    voice("voice.note_00000000000c", at(6), { text: "Factory note for another product", arc: arc.id, arcProject: "other-product" }),
  ]);

  const read = (library as unknown as { arcMessages(id: string): Promise<{ record: SchemaRecord; project: string }[]> }).arcMessages;
  assert.equal(typeof read, "function", "Library.arcMessages is a public read");
  const messages = await read.call(library, arc.id);
  const factoryLibrary = library.factoryLibrary();
  assert.ok(factoryLibrary, "the product has its factory library");
  assert.deepEqual(messages, [
    { record: await library.get(local.id), project: product },
    { record: await factoryLibrary.get(fromFactory.id), project: factory },
    { record: await library.get(feedback.id), project: product },
    { record: await library.get(ownProject.id), project: product },
  ]);
  assert.deepEqual(messages[0]?.record.fields, { kind: "idea", session: "voice-test", words: "Local oldest", channel: "voice", arc: arc.id }, "the raw v1 voice record is read through records.current");
  assert.equal(messages[1]?.record.dormant, true, "the factory voice kind need not be mounted");
});

test("10.77 · arcMessages(id) also returns the FYIs placed on the arc, heard or not, among its feedback notes oldest first, and leaves out an FYI placed on another arc or on none", async (t: TestContext) => {
  const undo = useStoryKinds([{ kind: "feedback", version: 1, schema: z.object({ text: z.string(), arc: z.string().optional(), routedTo: z.string().optional() }).strict() }]);
  t.after(undo);
  const product = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${product}`]);
    }
  });
  const library = await storytree.openProject(product);
  const arc = await library.createArc({ title: "Messages", intent: "Read routed notes", endState: "Every live note is listed" });
  const otherArc = await library.createArc({ title: "Other", intent: "Elsewhere", endState: "Elsewhere done" });
  const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
  const fyi = (id: string, minute: number, fields: Record<string, unknown>): StoredMessage => ({
    id,
    type: "fyi",
    at: at(minute),
    fields: { title: `FYI ${id}`, what: "It happened", about: "PR #12", by: "watcher", at: at(minute), ...fields },
  });
  const unheard = fyi("fyi_000000000001", 1, { arc: arc.id });
  const feedback = { id: "feedback_000000000002", type: "feedback", at: at(2), fields: { text: "Feedback second", arc: arc.id } };
  const heard = fyi("fyi_000000000003", 3, { arc: arc.id, heardAt: at(9) });
  await store(product, [
    heard,
    feedback,
    unheard,
    fyi("fyi_000000000004", 4, { arc: otherArc.id }),
    fyi("fyi_000000000005", 5, {}),
  ]);

  const messages = await (library as unknown as { arcMessages(id: string): Promise<{ record: SchemaRecord; project: string }[]> }).arcMessages(arc.id);
  assert.deepEqual(messages.map(({ record }) => record.id), [unheard.id, feedback.id, heard.id]);
  assert.deepEqual(messages.map(({ project }) => project), [product, product, product]);
  assert.deepEqual(messages[0]?.record, await library.get(unheard.id));
});

test("10.78 · arcMessages(id) also returns the questions on the arc, open and settled, among its other messages oldest first, each with its id and fields, and leaves out a question on another arc", async (t: TestContext) => {
  const undo = useStoryKinds([{ kind: "feedback", version: 1, schema: z.object({ text: z.string(), arc: z.string().optional(), routedTo: z.string().optional() }).strict() }]);
  t.after(undo);
  const product = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${product}`]);
    }
  });
  const library = await storytree.openProject(product);
  const arc = await library.createArc({ title: "Messages", intent: "Read routed notes", endState: "Every live note is listed" });
  const otherArc = await library.createArc({ title: "Other", intent: "Elsewhere", endState: "Elsewhere done" });
  const ask = (on: string, title: string) => library.raiseQuestion({ arc: on, title, stakes: "Routing needs one.", statement: `${title} Which?`, context: "Two.", options: "First or second." });
  const open = await ask(arc.id, "Which note?");
  const toSettle = await ask(arc.id, "Which target?");
  await ask(otherArc.id, "Which elsewhere?");
  await library.settleQuestion(toSettle.id, { answer: "The second." });
  const early = { id: "feedback_000000000001", type: "feedback", at: "2026-01-01T00:01:00.000Z", fields: { text: "Feedback before the questions", arc: arc.id } };
  const late = { id: "feedback_000000000002", type: "feedback", at: "2099-01-01T00:01:00.000Z", fields: { text: "Feedback after the questions", arc: arc.id } };
  await store(product, [late, early]);

  const messages = await library.arcMessages(arc.id);
  const settled = await library.get(toSettle.id);
  assert.ok(settled !== null && settled.fields["lifecycle" as never] === "settled", "the second question is settled");
  assert.ok(open.createdAt < toSettle.createdAt, "the questions were raised in order");
  assert.deepEqual(messages.map(({ record }) => record.id), [early.id, open.id, toSettle.id, late.id]);
  assert.deepEqual(messages.map(({ project }) => project), [product, product, product, product]);
  assert.deepEqual(messages[1]?.record, await library.get(open.id), "the open question with every field it carries");
  assert.deepEqual(messages[2]?.record, settled, "the settled question with its answer");
});

test("10.79 · arcMessages leaves out every message a newer one replaces (a voice note's supersedes, an FYI's, question's or feedback note's replaces) or a reply answers (an FYI's or question's answers), wherever the replacing message sits, in the project or its factory, and edits none of them", async (t: TestContext) => {
  const undo = useStoryKinds([{ kind: "feedback", version: 1, schema: z.object({ text: z.string(), arc: z.string().optional(), routedTo: z.string().optional(), replaces: z.array(z.string()).optional() }).strict() }]);
  t.after(undo);
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${factory}`, `storytree_${product}`]);
    }
  });
  const made = await storytree.openProject(factory);
  await made.markFactory();
  const before = await storytree.openProject(product);
  await before.recordFactory(factory);
  await before.close();
  const library = await storytree.openProject(product, { kinds: [VOICE_V2] });
  const arc = await library.createArc({ title: "Messages", intent: "Read routed notes", endState: "Every live note is listed" });
  const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
  const feedback = (id: string, minute: number, fields: Record<string, unknown>): StoredMessage => ({ id, type: "feedback", at: at(minute), fields: { text: `Feedback ${id}`, arc: arc.id, ...fields } });
  const fyi = (id: string, minute: number, fields: Record<string, unknown>): StoredMessage => ({ id, type: "fyi", at: at(minute), fields: { title: `FYI ${id}`, what: "It happened", about: "PR #12", by: "watcher", at: at(minute), ...fields } });
  const question = (id: string, minute: number, fields: Record<string, unknown>): StoredMessage => ({ id, type: "question", at: at(minute), fields: { arc: arc.id, title: "Which?", stakes: "Routing", statement: "Which one?", context: "Two", options: "A or B", lifecycle: "open", ...fields } });

  const replacedByFyi = voice("voice.note_000000000001", at(1), { text: "Replaced by a local FYI", arc: arc.id });
  const replacedFromFactory = voice("voice.note_000000000002", at(2), { text: "Factory note replaced by a local FYI", arc: arc.id, arcProject: product });
  const superseded = feedback("feedback_000000000003", 3, {});
  const replacedByFeedback = voice("voice.note_000000000005", at(5), { text: "Replaced by feedback", arc: arc.id });
  const answeredByQuestion = voice("voice.note_000000000007", at(7), { text: "Answered by a question", arc: arc.id, arcProject: product });
  const answeredByFyi = feedback("feedback_000000000009", 9, {});
  const replacedFyi = fyi("fyi_000000000016", 16, { arc: arc.id });
  const replacedByUnplaced = voice("voice.note_000000000019", at(19), { text: "Replaced by an unplaced FYI", arc: arc.id });
  const live = {
    replacingFyi: fyi("fyi_00000000000a", 10, { arc: arc.id, replaces: [replacedByFyi.id, replacedFromFactory.id] }),
    replacingFeedback: feedback("feedback_00000000000c", 12, { replaces: [replacedByFeedback.id] }),
    answeringQuestion: question("question_00000000000d", 13, { answers: answeredByQuestion.id }),
    answeringFyi: fyi("fyi_00000000000e", 14, { arc: arc.id, answers: answeredByFyi.id }),
    unrelated: voice("voice.note_00000000000f", at(15), { text: "Nothing names it", arc: arc.id }),
    replacingFyiOfFyi: fyi("fyi_000000000017", 17, { arc: arc.id, replaces: [replacedFyi.id] }),
  };
  await store(product, [
    replacedByFyi,
    replacedFromFactory,
    superseded,
    replacedByFeedback,
    answeredByQuestion,
    answeredByFyi,
    replacedFyi,
    replacedByUnplaced,
    ...Object.values(live),
    fyi("fyi_000000000018", 18, { replaces: [replacedByUnplaced.id] }),
  ]);
  await store(factory, [
    voice("voice.note_00000000000b", at(11), { text: "Factory voice note placed on no arc", supersedes: [superseded.id] }),
    voice("voice.note_000000000020", at(20), { text: "Factory note for the arc", arc: arc.id, arcProject: product }),
  ]);
  const hidden = [replacedByFyi, replacedByFeedback, superseded, answeredByFyi, replacedFyi, replacedByUnplaced];
  const stored = await Promise.all(hidden.map(({ id }) => library.get(id)));

  const messages = await library.arcMessages(arc.id);
  assert.deepEqual(messages.map(({ record }) => record.id), [
    live.replacingFyi.id,
    live.replacingFeedback.id,
    live.answeringQuestion.id,
    live.answeringFyi.id,
    live.unrelated.id,
    live.replacingFyiOfFyi.id,
    "voice.note_000000000020",
  ]);
  assert.deepEqual(await Promise.all(hidden.map(({ id }) => library.get(id))), stored, "a replaced message is left as it was");
  assert.ok(stored.every((record) => record !== null), "each replaced message is still stored");
});

test("10.79 · arcMessages still lists, on its arc, an FYI about a research record whose replaces names the automatic FYI it replaced in place", async (t: TestContext) => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${project}`]);
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Messages", intent: "Read routed notes", endState: "Every live note is listed" });
  const research = await library.writeKnowledge("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
  await library.addIncrement({ arc: arc.id, title: "Choose an engine", objective: "Test it", body: "Red then green", links: [research.id] });
  const automatic = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.equal(automatic.length, 1, "the research record raised one automatic FYI");
  const written = await library.recordFyi({ title: "hand written", what: "Read the findings first", about: research.id, by: "session:s", at: "2026-12-01T09:00:00.000Z", replaces: [automatic[0]!.id] } as never);
  assert.equal(written.id, automatic[0]!.id, "the automatic FYI was replaced in place");
  assert.deepEqual((await library.arcMessages(arc.id)).map(({ record }) => record.id), [written.id]);
});

test("10.81 · arcMessages carries an FYI read with an open question on the same arc (12.34) on that question's message, in its with list oldest first, never as a message of its own; once the question settles the FYI is its own message again", async (t: TestContext) => {
  const undo = useStoryKinds([{ kind: "feedback", version: 1, schema: z.object({ text: z.string(), arc: z.string().optional(), routedTo: z.string().optional() }).strict() }]);
  t.after(undo);
  const product = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${product}`]);
    }
  });
  const library = await storytree.openProject(product);
  const arc = await library.createArc({ title: "Messages", intent: "Read routed notes", endState: "Every live note is listed" });
  const otherArc = await library.createArc({ title: "Other", intent: "Elsewhere", endState: "Elsewhere done" });
  const open = await library.raiseQuestion({ arc: arc.id, title: "Which note?", stakes: "Routing needs one.", statement: "Which note comes first?", context: "Two.", options: "First or second." });
  const fyi = (title: string, at: string) => library.recordFyi({ title, what: `${title} happened`, about: open.id, by: "watcher", at: `2026-12-01T${at}:00.000Z` });
  const heard = await fyi("Heard already", "08:00");
  await library.markFyisHeard([heard.id]);
  const early = await fyi("Written first", "09:00");
  const late = await fyi("Written second", "10:00");
  const onOtherArc = { id: "fyi_000000000901", type: "fyi", at: "2026-12-01T11:00:00.000Z", fields: { title: "On another arc", what: "It happened", about: open.id, by: "watcher", at: "2026-12-01T11:00:00.000Z", arc: otherArc.id } };
  await store(product, [onOtherArc]);
  const message = async (id: string) => ({ record: (await library.get(id))!, project: product });

  assert.deepEqual(await library.arcMessages(arc.id), [
    { ...(await message(open.id)), with: [await message(early.id), await message(late.id)] },
    await message(heard.id),
  ], "the unheard FYIs ride on the open question's message, oldest first; a heard one stays its own message");
  assert.deepEqual((await library.arcMessages(otherArc.id)).map(({ record }) => record.id), [onOtherArc.id], "an FYI on another arc is its own message there, and is not carried by the question");

  await library.settleQuestion(open.id, { answer: "The second." });
  assert.deepEqual(await library.arcMessages(arc.id), [await message(open.id), await message(heard.id), await message(early.id), await message(late.id)], "once the question settles, each FYI is its own message again");
});
