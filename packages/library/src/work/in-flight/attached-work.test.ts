import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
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

test("6.48 · The open tool and library read, on a story or a capability, list the open increments naming it or a capability of the story with the questions holding them, and the arc naming the story; a closed increment is not listed, and an increment is not listed among the other records naming it", async (t) => {
  const { library, verbOf, toolOf, context, tools } = await world(t);
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Confirmation link", dependsOn: [form.id] });
  const contract = await library.addContract({ title: "Rejects a bad email", capability: form.id });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
  const question = await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" });
  const closed = await library.addIncrement({ arc: arc.id, title: "First form", objective: "Done before", body: "Red then green", capabilities: [form.id] });
  await library.advanceIncrement(closed.id, "active");
  await library.closeIncrement(closed.id, { pr: "#1", disposition: "landed" });
  const held = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Build it", body: "Red then green", capabilities: [form.id], heldOn: [question.id] });
  const active = await library.addIncrement({ arc: arc.id, title: "Confirmation mail", objective: "Send it", body: "Red then green", capabilities: [link.id] });
  await library.advanceIncrement(active.id, "active");

  const byId = <T extends { id: string }>(list: readonly T[]): T[] => [...list].sort((one, other) => one.id.localeCompare(other.id));
  type Attached = { increments: { id: string; title: string; heldOn: string[] }[]; namedBy: { id: string; kind: string; label: string }[] };
  const opened = async (id: string) => {
    const answer = await toolOf("open").act({ id }, tools, WORDS);
    return { text: answer.text, data: answer.data as { attached: Attached } };
  };

  const edge = (await library.list("edge")).find(({ fields }) => fields.from === link.id && fields.to === form.id)!;
  const ofForm = await opened(form.id);
  assert.deepEqual(ofForm.data.attached.increments, [{ id: held.id, title: "Address form", heldOn: [question.id] }], "the open increment naming it, with the question holding it, and not the closed one");
  assert.deepEqual(byId(ofForm.data.attached.namedBy).map(({ id, kind }) => ({ id, kind })), byId([{ id: contract.id, kind: "contract" }, { id: edge.id, kind: "edge" }]), "not an increment among the other records naming it");

  const ofStory = await opened(story.id);
  assert.deepEqual(byId(ofStory.data.attached.increments), byId([{ id: held.id, title: "Address form", heldOn: [question.id] }, { id: active.id, title: "Confirmation mail", heldOn: [] }]), "the open increments naming any of its capabilities");
  const storyNamedBy = ofStory.data.attached.namedBy.map(({ id }) => id);
  assert.ok(storyNamedBy.includes(arc.id), "the arc naming the story in its stories list");
  for (const listedElsewhere of [held.id, active.id, closed.id]) assert.ok(!storyNamedBy.includes(listedElsewhere), listedElsewhere);

  const readText = async (id: string) => (await verbOf("read").act({ ids: [id], linked: false, field: undefined } as never, context, WORDS)).text;
  const shown = [
    { door: "open", part: form.id, text: ofForm.text, attached: [held.id, question.id] },
    { door: "library read", part: form.id, text: await readText(form.id), attached: [held.id, question.id] },
    { door: "open", part: story.id, text: ofStory.text, attached: [held.id, question.id, active.id, arc.id] },
    { door: "library read", part: story.id, text: await readText(story.id), attached: [held.id, question.id, active.id, arc.id] },
  ];
  for (const { door, part, text, attached } of shown) {
    for (const id of attached) assert.ok(text.includes(id), `${door} ${part} lists ${id}`);
    assert.ok(!text.includes(closed.id), `${door} ${part} leaves out ${closed.id}`);
  }
});
