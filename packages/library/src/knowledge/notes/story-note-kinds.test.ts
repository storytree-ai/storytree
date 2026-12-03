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

const sighting: StoryRecordKind = {
  kind: "sighting",
  version: 1,
  schema: z.object({ title: z.string().min(1), description: z.string().min(1) }).strict(),
  note: {
    name: "Sighting",
    namedBy: [{ kind: "drill", field: "pattern", why: "a drill replants a sighting" }],
  },
};

const NOT_RUN = "not-run", MISSED = "missed", CAUGHT = "caught";

function drillNaming(pattern: string) {
  const results = [NOT_RUN, NOT_RUN, MISSED, MISSED, CAUGHT, CAUGHT, MISSED, MISSED, NOT_RUN];
  const layers = ["test-writer", "builder", "lint", "tests", "mutation", "test-reviewer", "code-reviewer", "ci-linux", "ci-windows"].map((layer, at) => ({ layer, result: results[at], evidence: `${layer}: ${results[at]} at scratch head 3f9c2a1b` }));
  return {
    title: "Drill: a sighting replanted",
    description: "The sighting replanted in a reader",
    pattern,
    plant: { story: "story_bbbbbbbbbbbb", capability: "capability_cccccccccccc", file: "packages/map/src/read.ts", shape: "a template string handed to readFile" },
    mode: "defect",
    layers,
    caughtBy: "mutation",
    fixer: "test-writer",
    session: "red-team-lane-7f3a",
    date: "2026-11-18",
  };
}

test("6.51 · a handed kind's namedBy makes a core note kind's field name a live record of that kind: a drill's pattern naming a live record of the declaring kind is saved, and one naming a retired one, a principle, a stored record of a handed kind that declares nothing, or nothing is refused naming pattern, with nothing written", async (t) => {
  t.after(useStoryKinds([tally, sighting]));

  await withLibrary(async (library) => {
    const seen = await library.writeKnowledge("sighting" as never, { title: "A path joined with / that breaks on Windows", description: "Seen at a head and gone once the join was fixed" } as never) as { id: string };
    const saved = await library.writeKnowledge("drill", drillNaming(seen.id) as never);
    assert.deepEqual((await library.get(saved.id))?.fields, drillNaming(seen.id), "a drill naming a live sighting is stored as given");

    const retired = await library.writeKnowledge("sighting" as never, { title: "A retired sighting", description: "Judged a duplicate" } as never) as { id: string };
    await library.retire(retired.id, "judged a duplicate");
    const rule = await library.writeKnowledge("principle", { title: "Paths are joined, never built", description: "One line", statement: "S", why: "W", howToApply: "H" } as never);
    const tally = await library.writeKnowledge("tally" as never, { title: "Beans counted", description: "The beans in the jar", story: (await library.addStory({ title: "Pantry" })).id, count: 3 } as never) as { id: string };
    const settled = await library.history();
    for (const [id, why] of [
      ["sighting_000000000000", "a drill naming no stored record is refused"],
      [retired.id, "a drill naming a retired sighting is refused"],
      [rule.id, "a drill naming a principle is refused"],
      [tally.id, "a drill naming a live record of a handed kind that does not list it is refused"],
    ] as const) {
      await assert.rejects(
        library.writeKnowledge("drill", drillNaming(id) as never),
        (error: unknown) => error instanceof MissingReferenceError && error.field === "pattern" && error.id === id,
        why,
      );
    }
    assert.deepEqual(await library.history(), settled, "nothing was written");
  });
});
