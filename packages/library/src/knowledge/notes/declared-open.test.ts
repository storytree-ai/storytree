import assert from "node:assert/strict";
import { test } from "node:test";

import { NOTE_TOOLS, type NoteToolContext } from "../../door/commands/index.js";
import { useStoryKinds, type Library } from "../../index.js";
import { withLibrary } from "../../testing/pg.js";
import { chit, deed, vault, vaultRefusal } from "../../testing/reading-kinds.js";
import { mounted, VerbRefusal, type DoorWords } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "tool", say: (step) => step.tool ?? `storytree ${step.command}` };

const file = (library: Library, kind: string, fields: Record<string, unknown>) =>
  library.createStoryRecord(kind as never, fields as never) as Promise<{ id: string }>;

const open = (library: Library, id: string) => {
  const tool = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")!;
  const context: NoteToolContext = {
    library, project: library.name, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  return tool.act({ id, field: undefined, project: undefined }, context, WORDS);
};

test("6.69 · the open tool gives a handed record as its kind's own reader reads it, and refuses a kind that declares a refusal in that kind's wording", async (t) => {
  t.after(useStoryKinds([deed, vault]));
  await withLibrary(async (library) => {
    const held = await file(library, "deed", { title: "North field", body: "Held in common." });
    const sealed = await file(library, "vault", { title: "Old box" });

    const answer = await open(library, held.id);
    assert.equal(answer.text, `Deed "North field" (${held.id}), held in ${library.name}: Held in common.`);
    assert.deepEqual(answer.data, { deed: held.id });

    await assert.rejects(open(library, sealed.id), (error: unknown) => error instanceof VerbRefusal && error.message === vaultRefusal(sealed.id, ""));
  });
});

test("6.70 · a story's and a capability's shelf list as open work each open record of a handed kind that names the part in its declared field, and leave out closed ones and ones naming another part", async (t) => {
  t.after(useStoryKinds([chit]));
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Pantry" });
    const shelf = await library.addCapability({ title: "Shelves", story: story.id });
    const other = await library.addCapability({ title: "Floor", story: story.id });
    const elsewhere = await library.addStory({ title: "Cellar" });
    const note = (title: string, stage: string, parts: string[]) => file(library, "chit", { title, line: "One line.", stage, parts });
    const queued = await note("Dust the top", "queued", [shelf.id]);
    const waiting = await note("Oil the hinge", "waiting", [other.id, shelf.id]);
    const onStory = await note("Name the pantry", "queued", [story.id]);
    await note("Swept already", "shelved", [shelf.id]);
    await note("Never mind", "dropped", [shelf.id]);
    await note("Drain the cellar", "queued", [elsewhere.id]);

    const listed = async (id: string): Promise<{ titles: string[]; text: string }> => {
      const answer = await open(library, id);
      const attached = (answer.data as { attached: { increments: { id: string; title: string }[] } }).attached;
      return { titles: attached.increments.map((each) => each.title).sort(), text: answer.text };
    };
    const capability = await listed(shelf.id);
    assert.deepEqual(capability.titles, ["Dust the top", "Oil the hinge"]);
    assert.ok(capability.text.includes(`"Dust the top" (${queued.id})`) && capability.text.includes(`"Oil the hinge" (${waiting.id})`), capability.text);
    assert.doesNotMatch(capability.text, /Swept already|Never mind|Drain the cellar|Name the pantry/);
    const whole = await listed(story.id);
    assert.deepEqual(whole.titles, ["Dust the top", "Name the pantry", "Oil the hinge"]);
    assert.ok(whole.text.includes(`"Name the pantry" (${onStory.id})`), whole.text);
  });
});
