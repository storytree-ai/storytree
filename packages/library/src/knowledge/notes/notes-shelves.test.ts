import assert from "node:assert/strict";
import { test } from "node:test";

import { NOTE_TOOLS, type NoteToolContext } from "../../door/commands/index.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

type Project = Awaited<ReturnType<Awaited<ReturnType<typeof connect>>["openProject"]>>;

async function retireUnderCovers(library: Project, parked: string, ...parts: string[]) {
  const held = (await library.list("decision")).filter((decision) => decision.fields.frontCoverOf?.some((shelf) => parts.includes(shelf)));
  const recorded = new Map<string, number>();
  for (const decision of held) {
    recorded.set(decision.id, (await library.history({ id: decision.id })).at(-1)!.seq);
    await library.editNote(decision.id, { frontCoverOf: parked }, { read: { frontCoverOf: decision.fields.frontCoverOf } });
  }
  for (const part of parts) await library.retire(part, "wrongly recorded");
  for (const [id, seq] of recorded) await library.revert(id, seq, (await library.history({ id })).at(-1)!.seq);
}

async function manyShelvesWorld(t: { after(fn: () => Promise<void>): void }) {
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
  const searchNotes = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "search_notes")! as Verb<VerbInputs, NoteToolContext>;
  const tools: NoteToolContext = {
    library, project, session: "curator", folder: process.cwd(), writer: { actor: "session:curator" },
    claims: async () => [], notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  const billing = await library.addStory({ title: "Billing" });
  const invoices = await library.addCapability({ story: billing.id, title: "Invoices" });
  const signUp = await library.addStory({ title: "Sign up" });
  const email = await library.addCapability({ story: signUp.id, title: "Email" });
  const password = await library.addCapability({ story: signUp.id, title: "Password" });
  const sms = await library.addCapability({ story: signUp.id, title: "Text message" });
  const goneStory = await library.addStory({ title: "Refunds" });
  const file = (title: string, ...shelves: string[]) => library.recordDecision({ status: "accepted", title, text: "Decide it.", frontCoverOf: shelves });
  const retireShelves = () => retireUnderCovers(library, email.id, sms.id, goneStory.id);
  type Hit = { id: string; story?: string; capability?: string; alsoOn?: { id: string; title: string }[] };
  const search = async (inputs: { under?: string; limit?: number } = {}) => {
    const answer = await searchNotes.act({ query: "courier", limit: 50, history: false, kinds: [], projects: undefined, ...inputs } as never, tools, WORDS);
    return { text: answer.text, lines: answer.text.split("\n"), notes: (answer.data as { notes: Hit[] }).notes };
  };
  return { library, billing, invoices, signUp, email, password, sms, goneStory, file, retireShelves, search };
}

function headingAbove(lines: readonly string[], id: string): string {
  const at = lines.findIndex((line) => line.includes(`(${id})`) && line.startsWith("\""));
  assert.ok(at > 0, `${id} has a line:\n${lines.join("\n")}`);
  return lines.slice(0, at).reverse().find((line) => !line.startsWith("\""))!;
}

test("6.65 · search_notes under a story or capability returns a decision when any shelf in its frontCoverOf is that part or one of that story's capabilities, listed once under the first live shelf inside the scope, in the unscoped ranking's order and within the limit", async (t) => {
  const { billing, invoices, signUp, email, password, sms, file, retireShelves, search } = await manyShelvesWorld(t);
  const home = await file("Courier home", email.id);
  const second = await file("Courier second", invoices.id, email.id);
  const storyShelf = await file("Courier story shelf", invoices.id, signUp.id);
  const several = await file("Courier several", invoices.id, password.id, email.id, signUp.id);
  const moved = await file("Courier moved off sign up", sms.id, invoices.id);
  const retiredFirst = await file("Courier retired first", sms.id, password.id);
  const elsewhere = await file("Courier elsewhere", invoices.id);
  const storyFirst = await file("Courier story before its capability", invoices.id, signUp.id, email.id);
  await retireShelves();

  const all = (await search()).notes.map(({ id }) => id);
  assert.deepEqual([...all].sort(), [home, second, storyShelf, several, moved, retiredFirst, elsewhere, storyFirst].map(({ id }) => id).sort(), "unscoped, each decision once");

  const inBilling = { story: billing.id, capability: invoices.id };
  const inEmail = { story: signUp.id, capability: email.id };
  const inPassword = { story: signUp.id, capability: password.id };
  const onSignUp = { story: signUp.id, capability: undefined };
  const cases: { scope: string; under: string; expected: Map<string, { story: string; capability: string | undefined }> }[] = [
    { scope: "the second shelf's story", under: signUp.id, expected: new Map<string, { story: string; capability: string | undefined }>([[home.id, inEmail], [second.id, inEmail], [storyShelf.id, onSignUp], [several.id, inPassword], [retiredFirst.id, inPassword], [storyFirst.id, onSignUp]]) },
    { scope: "the second shelf's capability", under: email.id, expected: new Map<string, { story: string; capability: string | undefined }>([[home.id, inEmail], [second.id, inEmail], [several.id, inEmail], [storyFirst.id, inEmail]]) },
    { scope: "a capability on a later shelf", under: password.id, expected: new Map([[several.id, inPassword], [retiredFirst.id, inPassword]]) },
    { scope: "the first shelf's capability", under: invoices.id, expected: new Map([second, storyShelf, several, moved, elsewhere, storyFirst].map(({ id }) => [id, inBilling])) },
    { scope: "the first shelf's story", under: billing.id, expected: new Map([second, storyShelf, several, moved, elsewhere, storyFirst].map(({ id }) => [id, inBilling])) },
  ];
  for (const { scope, under, expected } of cases) {
    const found = await search({ under });
    const inOrder = all.filter((id) => expected.has(id));
    assert.deepEqual(found.notes.map(({ id }) => id), inOrder, `under ${scope}: every decision with a shelf there, once, in the unscoped order:\n${found.text}`);
    for (const note of found.notes) {
      assert.deepEqual({ story: note.story, capability: note.capability }, expected.get(note.id), `under ${scope}: the part ${note.id} is listed under`);
      assert.equal(found.lines.filter((line) => line.startsWith("\"") && line.includes(`(${note.id})`)).length, 1, `under ${scope}: one line for ${note.id}:\n${found.text}`);
    }
    const limited = await search({ under, limit: 2 });
    assert.deepEqual(limited.notes.map(({ id }) => id), inOrder.slice(0, 2), `under ${scope}, limit 2:\n${limited.text}`);
  }

  const wide = await search({ under: signUp.id });
  const signUpHeading = `${signUp.fields.title} ${signUp.id}`;
  assert.ok(headingAbove(wide.lines, second.id).startsWith(`${signUpHeading} > ${email.fields.title} ${email.id} (`), wide.text);
  assert.ok(headingAbove(wide.lines, several.id).startsWith(`${signUpHeading} > ${password.fields.title} ${password.id} (`), wide.text);
  assert.ok(headingAbove(wide.lines, storyShelf.id).startsWith(`${signUpHeading}, on the story itself (`), wide.text);
});

test("6.66 · search_notes lists a decision on several live shelves once and names every other live shelf on its line and in alsoOn, groups it under its first live shelf with no under, never names a retired shelf, and says nothing of a record with no other live shelf", async (t) => {
  const { library, billing, invoices, signUp, email, password, sms, goneStory, file, retireShelves, search } = await manyShelvesWorld(t);
  const several = await file("Courier several", invoices.id, email.id, signUp.id);
  const storyFirst = await file("Courier story first", signUp.id, password.id);
  const retiredFirst = await file("Courier retired first", goneStory.id, sms.id, password.id, invoices.id);
  const retiredOther = await file("Courier retired other", email.id, sms.id);
  const allRetired = await file("Courier all retired", sms.id, goneStory.id);
  const twice = await file("Courier one shelf twice", email.id, email.id);
  const single = await file("Courier single", email.id);
  const definition = await library.defineTerm({ term: "Courier", meaning: "A bird." });
  const contract = await library.addContract({ capability: email.id, title: "Courier delivers", description: "By hand." });
  await retireShelves();

  const on = (part: { id: string; fields: { title: string } }) => ({ id: part.id, title: part.fields.title });
  const line = (decision: { id: string; fields: { title: string } }, also: { id: string; fields: { title: string } }[] = []) =>
    `"${decision.fields.title}" (${decision.id}): Decide it.  hits 1${also.length === 0 ? "" : `  also on ${also.map((part) => `${part.fields.title} ${part.id}`).join(", ")}`}`;
  const lineOf = (lines: readonly string[], id: string) => lines.filter((one) => one.startsWith("\"") && one.includes(`(${id})`));

  const open = await search();
  const expected = [
    { decision: several, also: [email, signUp], heading: `${billing.fields.title} ${billing.id} > ${invoices.fields.title} ${invoices.id} (` },
    { decision: storyFirst, also: [password], heading: `${signUp.fields.title} ${signUp.id}, on the story itself (` },
    { decision: retiredFirst, also: [invoices], heading: `${signUp.fields.title} ${signUp.id} > ${password.fields.title} ${password.id} (` },
    { decision: retiredOther, also: [], heading: `${signUp.fields.title} ${signUp.id} > ${email.fields.title} ${email.id} (` },
    { decision: allRetired, also: [], heading: "on no story or capability (" },
    { decision: twice, also: [], heading: `${signUp.fields.title} ${signUp.id} > ${email.fields.title} ${email.id} (` },
    { decision: single, also: [], heading: `${signUp.fields.title} ${signUp.id} > ${email.fields.title} ${email.id} (` },
  ];
  for (const { decision, also, heading } of expected) {
    assert.deepEqual(lineOf(open.lines, decision.id), [line(decision, also)], `${decision.fields.title}:\n${open.text}`);
    assert.ok(headingAbove(open.lines, decision.id).startsWith(heading), `${decision.fields.title} is under its first live shelf:\n${open.text}`);
    const notes = open.notes.filter(({ id }) => id === decision.id);
    assert.equal(notes.length, 1, `${decision.fields.title} once in the data`);
    if (also.length === 0) assert.ok(!("alsoOn" in notes[0]!), `${decision.fields.title} carries no alsoOn: ${JSON.stringify(notes[0])}`);
    else assert.deepEqual(notes[0]!.alsoOn, also.map(on), `${decision.fields.title} alsoOn`);
  }
  for (const retired of [sms, goneStory]) assert.ok(!open.text.includes(retired.id) && !open.text.includes(retired.fields.title) && !JSON.stringify(open.notes).includes(retired.id), `the retired ${retired.fields.title} is never named:\n${open.text}`);
  for (const other of [definition.id, contract.id]) {
    const notes = open.notes.filter(({ id }) => id === other);
    assert.equal(notes.length, 1, open.text);
    assert.ok(!("alsoOn" in notes[0]!), `${other} carries no alsoOn`);
    assert.ok(!lineOf(open.lines, other)[0]!.includes("also on"), open.text);
  }

  const scoped = await search({ under: email.id });
  assert.deepEqual(lineOf(scoped.lines, several.id), [line(several, [invoices, signUp])], `under its second shelf it names the others:\n${scoped.text}`);
  assert.deepEqual(scoped.notes.find(({ id }) => id === several.id)?.alsoOn, [on(invoices), on(signUp)]);
});
