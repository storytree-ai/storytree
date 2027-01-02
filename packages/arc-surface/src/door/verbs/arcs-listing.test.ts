import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";

import { connect, type Library, type SchemaRecord } from "@storytree/library";
import { VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { holding, stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const verbOf = (name: string) => ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, ArcVerbContext>;

async function aProject(t: TestContext): Promise<{ library: Library; project: string }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  return { library, project };
}

test("3.28 · `arc increment new` naming a capability another open increment lists is refused, naming that increment and its arc, with nothing written; `arc increment edit` newly listing it is not refused, and says that increment, its title and its arc in a notice that the edit is saved, worded apart from the park's refusal", async (t) => {
  const { library, project } = await aProject(t);
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const story = await library.addStory({ title: "Visitor can sign up" });
  const form = await library.addCapability({ title: "Form", story: story.id });
  const checks = await library.addCapability({ title: "Checks", story: story.id });
  const arc = await workRecords(library).createArc({ title: "Signup", intent: "Ship signup", endState: "Signup is live" });
  const drain = await workRecords(library).createArc({ title: "Drain", intent: "Route health", endState: "Nothing unrouted" });
  const first = await workRecords(library).addIncrement({ arc: arc.id, title: "Route the form", objective: "Route it", body: "…", capabilities: [form.id] });

  const before = await library.history();
  let refusal = "";
  await assert.rejects(
    verbOf("new").act({ arc: drain.id, title: "Route the form again", objective: "Route it", body: "…", capabilities: `${checks.id},${form.id}` }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(first.id) && error.message.includes(arc.id) && error.message.includes(form.id) && Boolean((refusal = error.message)),
  );
  assert.ok(refusal.includes("queue it waiting on each it follows"), `the refusal says to queue it waiting: ${refusal}`);
  assert.deepEqual(await library.history(), before, "nothing was written");

  const second = await workRecords(library).addIncrement({ arc: drain.id, title: "Route the checks", objective: "Route them", body: "…", capabilities: [checks.id] });
  const edit = verbOf("edit");
  const told = await edit.act({ increment: second.id, capabilities: `${checks.id},${form.id}` }, context, WORDS);
  assert.deepEqual(((await library.get(second.id))?.fields as { capabilities?: string[] }).capabilities, [checks.id, form.id], "the edit is written");
  const lines = told.text.split("\n");
  assert.equal(lines.length, 2, told.text);
  assert.ok(lines[1]!.includes(first.id) && lines[1]!.includes("Route the form") && lines[1]!.includes(arc.id) && lines[1]!.includes(form.id) && !lines[1]!.includes(checks.id), told.text);
  assert.ok(lines[1]!.includes(`${form.id} is also`) && lines[1]!.includes("your edit is saved"), `the notice says the edit is saved: ${told.text}`);
  assert.ok(!refusal.includes(lines[1]!.replace(/\.$/, "")), `the notice is not the park's refusal: ${told.text} / ${refusal}`);

  const again = await edit.act({ increment: second.id, capabilities: `${checks.id},${form.id}`, title: "Route the checks and form" }, context, WORDS);
  assert.equal(again.text, `Edited increment ${second.id}.`, "a capability it already listed is not told of again");

  const label = await library.addCapability({ title: "Label", story: story.id });
  await workRecords(library).editIncrement(first.id, { capabilities: [form.id, label.id] }, { read: { capabilities: [form.id] } });
  const third = await workRecords(library).addIncrement({ arc: drain.id, title: "Route the label", objective: "Route it", body: "…" });
  const both = (await edit.act({ increment: third.id, capabilities: `${form.id},${label.id}` }, context, WORDS)).text.split("\n");
  assert.ok(both.some((line) => line.includes(first.id) && line.includes(`${form.id}, ${label.id} are also`)), `two capabilities another lists are told together: ${both.join("\n")}`);
});

test("library 10.82 · `arc increment edit` of an increment another live session holds refuses --body and a --capabilities list dropping one, naming the holder, with nothing written; --append-body, an added capability and the holder's own edit go through", async (t) => {
  const { library, project } = await aProject(t);
  const sessions = stubSessions();
  const as = (session: string): ArcVerbContext => ({ library, sessions, project, session, folder: "/work", writer: { actor: `session:${session}` } });
  const story = await library.addStory({ title: "Visitor can sign up" });
  const form = await library.addCapability({ title: "Form", story: story.id });
  const mail = await library.addCapability({ title: "Mail", story: story.id });
  const page = await library.addCapability({ title: "Page", story: story.id });
  const arc = await workRecords(library).createArc({ title: "Signup", intent: "Ship signup", endState: "Signup is live" });
  const work = await workRecords(library).addIncrement({ arc: arc.id, title: "Route the form", objective: "Route it", body: "Red then green", capabilities: [form.id, mail.id] });
  sessions.hold(holding({ session: "holder", label: "driving the form", reason: "driving the form", increment: work.id }));
  const edit = verbOf("edit");
  const fieldsOf = async () => (await library.get(work.id))?.fields as { body?: string; capabilities?: string[] };

  const before = await library.history();
  for (const given of [{ body: "Something else entirely" }, { capabilities: mail.id }, { capabilities: "none" }]) {
    await assert.rejects(
      edit.act({ increment: work.id, ...given }, as("caller"), WORDS),
      (error: unknown) => error instanceof VerbRefusal && error.message.includes("holder") && error.message.includes(work.id),
      `${JSON.stringify(given)} is refused naming the holder`,
    );
  }
  assert.deepEqual(await library.history(), before, "nothing was written");

  await edit.act({ increment: work.id, capabilities: `${form.id},${mail.id},${page.id}` }, as("caller"), WORDS);
  assert.deepEqual((await fieldsOf()).capabilities, [form.id, mail.id, page.id], "an added capability goes through");
  await edit.act({ increment: work.id, "append-body": "Then a second pass" }, as("caller"), WORDS);
  assert.ok((await fieldsOf()).body!.startsWith("Red then green") && (await fieldsOf()).body!.includes("Then a second pass"), "an appended body goes through");

  await edit.act({ increment: work.id, body: "The holder's rewrite", capabilities: mail.id }, as("holder"), WORDS);
  assert.equal((await fieldsOf()).body, "The holder's rewrite", "the holder's own rewrite goes through");
  assert.deepEqual((await fieldsOf()).capabilities, [mail.id]);
});

test("3.53 · arc show ends with live messages oldest first, each kind, different source project and full text, and prints From note beneath the arc and each listed open or closed increment and open or settled question a message routed to", async (t) => {
  const { library, project } = await aProject(t);
  const arc = await workRecords(library).createArc({ title: "Routed work", intent: "Read messages", endState: "Messages and sources are visible" });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Read them", objective: "Show messages", body: "Red then green" });
  const closedIncrement = await workRecords(library).addIncrement({ arc: arc.id, title: "Read them all", objective: "Show every message", body: "Done" });
  await workRecords(library).closeIncrement(closedIncrement.id, { disposition: "landed", note: "Messages shown" });
  const question = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which note?", stakes: "Routing needs one.", statement: "Which?", context: "Two.", options: "First or second." });
  const settledQuestion = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which target?", stakes: "Placement needs one.", statement: "Which target?", context: "Two.", options: "First or second." });
  await workRecords(library).settleQuestion(settledQuestion.id, { answer: "The second." });
  const feedback = {
    id: "feedback_000000000201",
    type: "feedback",
    version: 1,
    fields: { text: "Feedback first line\nand its second line", arc: arc.id, routedTo: increment.id },
    createdAt: "2026-01-01T00:01:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
  } as unknown as SchemaRecord;
  const closedFeedback = {
    id: "feedback_000000000203",
    type: "feedback",
    version: 1,
    fields: { text: "Closed increment feedback", arc: arc.id, routedTo: closedIncrement.id },
    createdAt: "2026-01-01T00:03:00.000Z",
    updatedAt: "2026-01-01T00:03:00.000Z",
  } as unknown as SchemaRecord;
  const voice = {
    id: "voice.note_000000000202",
    type: "voice.note",
    version: 1,
    fields: { kind: "idea", session: "voice-test", text: "Voice full text", arc: arc.id, arcProject: project, links: [arc.id], elsewhere: { [question.id]: project, [settledQuestion.id]: project } },
    createdAt: "2026-01-01T00:02:00.000Z",
    updatedAt: "2026-01-01T00:02:00.000Z",
    dormant: true,
  } as unknown as SchemaRecord;
  const withMessages = new Proxy(library, {
    get(target, key) {
      if (key === "arcMessages") return async (id: string) => id === arc.id ? [{ record: feedback, project }, { record: voice, project: "factory-product" }, { record: closedFeedback, project }] : [];
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const context: ArcVerbContext = { library: withMessages, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const show = ARC_FAMILIES.find((family) => family.name === "arc")!.verbs.find((one) => "name" in one.command && one.command.name === "show") as Verb<VerbInputs, ArcVerbContext>;
  const { text } = await show.act({ arc: arc.id }, context, WORDS);

  const arcAt = text.indexOf(arc.id);
  const workAt = text.indexOf("Work (");
  const arcFrom = text.indexOf(`From note: ${voice.id}`);
  assert.ok(arcAt >= 0 && arcFrom > arcAt && arcFrom < workAt, `the arc's source note is beneath it:\n${text}`);
  const incrementAt = text.indexOf(increment.id);
  const incrementFrom = text.indexOf(`From note: ${feedback.id}`);
  assert.ok(incrementFrom > incrementAt, `the increment's source note is beneath it:\n${text}`);
  const questionAt = text.indexOf(question.id);
  const settledAt = text.indexOf(settledQuestion.id);
  const questionFrom = text.indexOf(`From note: ${voice.id}`, questionAt);
  assert.ok(questionFrom > questionAt && questionFrom < settledAt, `the open question's source note is beneath it:\n${text}`);
  const logAt = text.indexOf("Increment log");
  const settledFrom = text.indexOf(`From note: ${voice.id}`, settledAt);
  assert.ok(settledFrom > settledAt && settledFrom < logAt, `the settled question's source note is beneath it:\n${text}`);
  const closedAt = text.indexOf(closedIncrement.id, logAt);
  const messagesAt = text.indexOf("Messages (", closedAt);
  const closedFrom = text.indexOf(`From note: ${closedFeedback.id}`, closedAt);
  assert.ok(closedFrom > closedAt && closedFrom < messagesAt, `the closed increment's source note is beneath it:\n${text}`);

  const messages = text.slice(messagesAt);
  assert.ok(messages.includes("Feedback first line\nand its second line") && messages.includes("Voice full text"), `full message text, including newlines:\n${messages}`);
  assert.ok(messages.indexOf(feedback.id) < messages.indexOf(voice.id) && messages.indexOf(voice.id) < messages.indexOf(closedFeedback.id), `oldest first:\n${messages}`);
  const feedbackLine = messages.split("\n").find((line) => line.includes(feedback.id));
  const voiceLine = messages.split("\n").find((line) => line.includes(voice.id));
  assert.ok(feedbackLine?.includes("feedback") && !feedbackLine.includes(project), `local feedback needs no source project: ${feedbackLine}`);
  assert.ok(voiceLine?.includes("voice.note") && voiceLine.includes("idea") && voiceLine.includes("factory-product"), `voice kind and different source project: ${voiceLine}`);
});

test("3.54 · arc show lists an FYI placed on the arc among its messages as fyi, with its title and what happened as its text", async (t) => {
  const { library, project } = await aProject(t);
  const arc = await workRecords(library).createArc({ title: "Routed work", intent: "Read messages", endState: "Messages are visible" });
  const fyi = {
    id: "fyi_000000000401",
    type: "fyi",
    version: 1,
    fields: { title: "The exemptions list changed", what: "Two paths were added\nto the secret check", about: "PR #31", by: "watcher", at: "2026-01-01T00:01:00.000Z", arc: arc.id },
    createdAt: "2026-01-01T00:01:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
  } as unknown as SchemaRecord;
  const withMessages = new Proxy(library, {
    get(target, key) {
      if (key === "arcMessages") return async (id: string) => id === arc.id ? [{ record: fyi, project }] : [];
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const context: ArcVerbContext = { library: withMessages, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const show = ARC_FAMILIES.find((family) => family.name === "arc")!.verbs.find((one) => "name" in one.command && one.command.name === "show") as Verb<VerbInputs, ArcVerbContext>;
  const { text } = await show.act({ arc: arc.id }, context, WORDS);

  const messages = text.slice(text.indexOf("Messages ("));
  const line = messages.split("\n").find((one) => one.includes(fyi.id));
  assert.ok(line?.includes("fyi"), `listed as fyi:\n${messages}`);
  assert.ok(messages.includes("The exemptions list changed") && messages.includes("Two paths were added\nto the secret check"), `its title and what:\n${messages}`);
});

test("3.55 · arc show lists a question on the arc among its messages as question, its text its title, lifecycle and statement, then for a settled one its answer; a voice note answering a question says which question it replies to", async (t) => {
  const { library, project } = await aProject(t);
  const arc = await workRecords(library).createArc({ title: "Routed work", intent: "Read messages", endState: "Messages are visible" });
  const open = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which note?", stakes: "Routing needs one.", statement: "Which note comes first?", context: "Two.", options: "First or second." });
  const toSettle = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which target?", stakes: "Placement needs one.", statement: "Which target is right?", context: "Two.", options: "First or second." });
  await workRecords(library).settleQuestion(toSettle.id, { answer: "The second." });
  const settled = await library.get(toSettle.id);
  assert.ok(settled !== null, "the settled question is read back");
  const reply = {
    id: "voice.note_000000000501",
    type: "voice.note",
    version: 1,
    fields: { kind: "answer", session: "voice-test", text: "Take the second.\nIt is safer.", arc: arc.id, question: toSettle.id },
    createdAt: "2099-01-01T00:02:00.000Z",
    updatedAt: "2099-01-01T00:02:00.000Z",
    dormant: true,
  } as unknown as SchemaRecord;
  const withMessages = new Proxy(library, {
    get(target, key) {
      if (key === "arcMessages") return async (id: string) => id === arc.id ? [{ record: open, project }, { record: settled, project }, { record: reply, project }] : [];
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const context: ArcVerbContext = { library: withMessages, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const show = ARC_FAMILIES.find((family) => family.name === "arc")!.verbs.find((one) => "name" in one.command && one.command.name === "show") as Verb<VerbInputs, ArcVerbContext>;
  const { text } = await show.act({ arc: arc.id }, context, WORDS);

  const messages = text.slice(text.indexOf("Messages ("));
  const lines = messages.split("\n");
  const textBeneath = (id: string) => lines[lines.findIndex((line) => line.startsWith(`  - ${id}`)) + 1];
  assert.equal(lines.find((line) => line.startsWith(`  - ${open.id}`)), `  - ${open.id}  question`, messages);
  assert.equal(textBeneath(open.id), "      Which note? (open): Which note comes first?", messages);
  assert.equal(lines.find((line) => line.startsWith(`  - ${toSettle.id}`)), `  - ${toSettle.id}  question`, messages);
  assert.equal(textBeneath(toSettle.id), "      Which target? (settled): Which target is right? Answer: The second.", messages);
  assert.ok(messages.includes(`      Replies to ${toSettle.id}: Take the second.\nIt is safer.`), `the voice note names the question it replies to:\n${messages}`);
});

test("3.62 · arc show prints an FYI read with an open question beneath that question's message, as With: its id, title and what happened, never as its own message", async (t) => {
  const { library, project } = await aProject(t);
  const arc = await workRecords(library).createArc({ title: "Routed work", intent: "Read messages", endState: "Messages are visible" });
  const open = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which note?", stakes: "Routing needs one.", statement: "Which note comes first?", context: "Two.", options: "First or second." });
  const next = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which target?", stakes: "Placement needs one.", statement: "Which target is right?", context: "Two.", options: "First or second." });
  const fyi = (id: string, title: string, what: string) => ({
    id,
    type: "fyi",
    version: 1,
    fields: { title, what, about: open.id, by: "watcher", at: "2026-01-01T00:01:00.000Z", arc: arc.id },
    createdAt: "2026-01-01T00:01:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
  }) as unknown as SchemaRecord;
  const [one, two] = [fyi("fyi_000000000701", "Prep failed", "the engine died"), fyi("fyi_000000000702", "Prep failed again", "the box was off")];
  const withMessages = new Proxy(library, {
    get(target, key) {
      if (key === "arcMessages") return async (id: string) => id === arc.id ? [{ record: open, project, with: [{ record: one, project }, { record: two, project }] }, { record: next, project }] : [];
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const context: ArcVerbContext = { library: withMessages, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const show = ARC_FAMILIES.find((family) => family.name === "arc")!.verbs.find((one) => "name" in one.command && one.command.name === "show") as Verb<VerbInputs, ArcVerbContext>;
  const { text } = await show.act({ arc: arc.id }, context, WORDS);

  const lines = text.slice(text.indexOf("Messages (")).split("\n");
  const at = lines.findIndex((line) => line.startsWith(`  - ${open.id}`));
  assert.equal(lines[at + 1], "      Which note? (open): Which note comes first?", text);
  assert.match(lines[at + 2]!, /^ {6,}With: fyi_000000000701  Prep failed: the engine died$/, text);
  assert.match(lines[at + 3]!, /^ {6,}With: fyi_000000000702  Prep failed again: the box was off$/, text);
  assert.ok(lines[at + 4]!.startsWith(`  - ${next.id}`), `the next message follows the With lines:\n${text}`);
  assert.ok(!lines.some((line) => line.startsWith("  - fyi_")), `an FYI read with the question is not its own message:\n${text}`);
});

test("3.65 · `arc increment edit --links` names by id each of the links it dropped and neither a kept nor an added one; an edit that drops none replies as an edit of another field does", async (t) => {
  const { library, project } = await aProject(t);
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const [first, kept, second, added] = [
    (await library.addStory({ title: "Visitor can sign up" })).id,
    (await library.addStory({ title: "Visitor can sign in" })).id,
    (await library.addStory({ title: "Visitor can sign out" })).id,
    (await library.addStory({ title: "Visitor can reset a password" })).id,
  ];
  const arc = await workRecords(library).createArc({ title: "Signup", intent: "Ship signup", endState: "Signup is live" });
  const work = await workRecords(library).addIncrement({ arc: arc.id, title: "Route the form", objective: "Route it", body: "Red then green", links: [first, kept, second] });
  const edit = verbOf("edit");
  const linksOf = async () => ((await library.get(work.id))?.fields as { links?: string[] }).links;

  const { text } = await edit.act({ increment: work.id, links: `${kept},${added}` }, context, WORDS);
  assert.deepEqual(await linksOf(), [kept, added], text);
  assert.ok(text.includes(first) && text.includes(second), `both dropped links are named by id: ${text}`);
  assert.ok(!text.includes(kept) && !text.includes(added), `only the dropped links are named: ${text}`);

  const plain = (await edit.act({ increment: work.id, objective: "Route the whole form" }, context, WORDS)).text;
  assert.ok(![first, kept, second, added].some((link) => plain.includes(link)), `an edit without --links names no link: ${plain}`);
  for (const links of [[added, kept], [added, kept, first]]) {
    const told = (await edit.act({ increment: work.id, links: links.join(",") }, context, WORDS)).text;
    assert.deepEqual(await linksOf(), links, told);
    assert.equal(told, plain, "an edit that drops none says nothing of dropped links");
  }
});
