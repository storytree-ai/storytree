// Capability 6 · Notes
import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../commands/index.js";
import { MissingReferenceError, useStoryKinds, type StoryRecordKind } from "../../index.js";
import { withLibrary } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "tool", say: (step) => step.tool ?? `storytree ${step.command}` };

const tally: StoryRecordKind = {
  kind: "tally",
  version: 1,
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    links: z.array(z.string()).optional(),
    story: z.string().min(1),
    count: z.number().int().min(0),
  }).strict(),
  note: {
    name: "Tally",
    shelf: "story",
    references: [{ field: "story", types: ["story"], why: "a tally is counted for a story in the plan" }],
    checkEdit(current, change) {
      const before = (current.fields as { count: number }).count;
      if (typeof change.count === "number" && change.count < before) throw new Error(`a tally's count never falls, not from ${before} to ${change.count}`);
    },
  },
};

test("6.51 · a story kind handed with a note declaration is written by writeKnowledge, write_note and library new, edited by editNote under its checkEdit, found by search_notes and opened by its name, with a reference naming no live record of its types refused naming that field and a write_note with no links placed on its story's shelf; not handed, it is refused as an unknown kind", async (t) => {
  const noPlace = { limit: undefined, title: undefined, text: undefined, term: undefined, meaning: undefined, front_cover_of: undefined };
  const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === name)!;
  const contextOf = (library: NoteToolContext["library"]): NoteToolContext => ({
    library, project: library.name, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [],
    notesRead: async () => [],
    recordReads: async () => {},
    presenterOf: async () => undefined,
  });
  const fieldsFor = (story: string) => ({ title: "Beans counted", description: "The beans in the jar, counted for the story", story, count: 3 });

  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Pantry" });
    const history = await library.history();
    await assert.rejects(library.writeKnowledge("tally" as never, fieldsFor(story.id) as never), (error: unknown) => error instanceof RangeError && /"tally"/.test(error.message), "writeKnowledge refuses a kind nobody handed");
    await assert.rejects(
      toolOf("write_note").act({ kind: "tally", fields: fieldsFor(story.id), links: [], ...noPlace }, contextOf(library), WORDS),
      (error: unknown) => error instanceof VerbRefusal && /Unknown artifact kind "tally"/.test(error.message),
      "write_note refuses it as an unknown kind",
    );
    assert.deepEqual(await library.history(), history, "nothing was written");
  });

  t.after(useStoryKinds([tally]));

  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Pantry" });
    const context = contextOf(library);
    const fields = fieldsFor(story.id);

    const saved = await library.writeKnowledge("tally" as never, fields as never) as { id: string; type: string };
    assert.equal(saved.type, "tally");
    assert.deepEqual((await library.get(saved.id))?.fields, fields, "writeKnowledge stores it as given");

    const before = await library.history();
    await assert.rejects(
      library.writeKnowledge("tally" as never, { ...fields, story: "story_000000000000" } as never),
      (error: unknown) => error instanceof MissingReferenceError && error.field === "story" && error.id === "story_000000000000",
      "a story reference naming no live story is refused naming story",
    );
    await assert.rejects(library.editNote(saved.id, { count: 2 } as never), /a tally's count never falls, not from 3 to 2/, "checkEdit refuses a falling count");
    assert.deepEqual(await library.history(), before, "nothing was written");
    assert.deepEqual((await library.editNote(saved.id, { count: 5 } as never))?.fields, { ...fields, count: 5 }, "a rising count is allowed");

    const placed = await toolOf("write_note").act({ kind: "tally", fields: { ...fields, title: "Beans counted again" }, links: [], ...noPlace }, context, WORDS);
    assert.match(placed.text, new RegExp(`on the shelf of its story ${story.id}`), "write_note with no links places it on its story's shelf");
    assert.deepEqual((await library.get((placed.data as { id: string }).id))?.fields, { ...fields, title: "Beans counted again", links: [] }, "the links are what it was given");

    const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
    const made = await create.act({ "<kind>": "tally", "<fields>": { ...fields, title: "Beans counted by hand", count: "7" } }, { ...context, testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext, WORDS);
    assert.match(made.text, /^Wrote tally tally_[0-9a-f]{12}\./, "library new writes it");
    const madeId = /tally_[0-9a-f]{12}/.exec(made.text)![0];
    assert.equal(((await library.get(madeId))?.fields as { count?: unknown } | undefined)?.count, 7, "its count given as a word is read as a whole number");

    const opened = await toolOf("open").act({ id: saved.id }, context, WORDS);
    assert.match(opened.text, /^Tally /, "open names it by its name");

    const found = await toolOf("search_notes").act({ query: "beans counted", limit: undefined, history: false, kinds: ["tally"], projects: undefined }, context, WORDS);
    assert.match(found.text, /Beans counted/, "search_notes narrowed to tally finds it");
  });
});
