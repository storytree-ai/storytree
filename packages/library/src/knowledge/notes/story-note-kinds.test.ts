// Capability 6 · Notes
import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";
import { connect, MissingReferenceError, useStoryKinds, type StoryRecordKind } from "../../index.js";
import { testServerUrl, uniqueProjectName, withLibrary, withTestClient } from "../../testing/pg.js";
import { SLIP_NAMED_STATE, slip, slipFields } from "../../testing/slip-kind.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const fieldsOf = (note: { readonly fields: unknown } | null | undefined): Record<string, unknown> => (note?.fields ?? {}) as Record<string, unknown>;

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

test("33.4 · with no handed kind declaring a drill's pattern, a missing pattern is refused as no record of a kind that lists drill pattern", async () => {
  await withLibrary(async (library) => {
    await assert.rejects(
      library.writeKnowledge("drill", drillNaming("sighting_000000000000") as never),
      (error: unknown) => {
        assert.ok(error instanceof MissingReferenceError);
        assert.equal(error.expected, "record of a kind that lists drill pattern");
        assert.equal(error.message, 'field "pattern" names "sighting_000000000000": there is no record of a kind that lists drill pattern with that id (it is missing or retired)');
        return true;
      },
    );
  });
});

test("33.4 · a story kind handed with a note declaration is written by writeKnowledge, write_note and library new, edited by editNote under its checkEdit, found by search_notes and opened by its name, with a reference naming no live record of its types refused naming that field and a write_note with no links placed on its story's shelf; not handed, it is refused as an unknown kind", async (t) => {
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

test("33.4 · a handed kind's namedBy makes a core note kind's field name a live record of that kind: a drill's pattern naming a live record of the declaring kind is saved, and one naming a retired one, a principle, a stored record of a handed kind that declares nothing, or nothing is refused naming pattern, with nothing written", async (t) => {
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

test("33.4 · a namedBy reference to the wrong kind is refused with the declaring note's name and its reason for that field", async (t) => {
  t.after(useStoryKinds([sighting]));
  await withLibrary(async (library) => {
    const rule = await library.writeKnowledge("principle", { title: "Paths are joined, never built", description: "One line", statement: "S", why: "W", howToApply: "H" } as never);
    await assert.rejects(
      library.writeKnowledge("drill", drillNaming(rule.id) as never),
      (error: unknown) => {
        assert.ok(error instanceof MissingReferenceError);
        assert.equal(error.expected, "Sighting");
        assert.equal(error.message, `field "pattern" names "${rule.id}": that is a principle record, not a Sighting (a drill replants a sighting)`);
        return true;
      },
    );
  });
});

test("33.4 · a note declaration's filed hook decides the fields writeKnowledge stores and its edited hook, given the stored fields and the edit, the edit editNote stores; a hook that refuses writes nothing", async (t) => {
  t.after(useStoryKinds([slip]));
  await withLibrary(async (library) => {
    const before = await library.history();
    await assert.rejects(
      library.writeKnowledge("slip" as never, slipFields("Named early", { state: "done" }) as never),
      (error: unknown) => error instanceof RangeError && error.message === SLIP_NAMED_STATE,
      "the filed hook's refusal reaches the caller whole",
    );
    assert.deepEqual(await library.history(), before, "a refused filing writes nothing");

    const filed = await library.writeKnowledge("slip" as never, slipFields("Seed refused") as never) as { id: string; fields: Record<string, unknown> };
    assert.deepEqual(filed.fields, { title: "Seed refused", description: "Seed refused, in one line.", detail: "Seed refused, in full.", state: "open" }, "the hook's fields are what is stored");
    assert.deepEqual(fieldsOf(await library.get(filed.id)), filed.fields, "and what reads back");

    const filedHistory = await library.history();
    await assert.rejects(
      library.editNote(filed.id, { state: "done" } as never),
      (error: unknown) => error instanceof RangeError && error.message === SLIP_NAMED_STATE,
      "the edited hook's refusal reaches the caller whole",
    );
    assert.deepEqual(await library.history(), filedHistory, "a refused edit writes nothing");

    const reworded = await library.editNote(filed.id, { detail: "Seed refused again." } as never);
    assert.deepEqual([fieldsOf(reworded)["state"], fieldsOf(reworded)["detail"]], ["open", "Seed refused again."], "an edit the hook leaves alone is stored as given");

    const settled = await library.editNote(filed.id, { settledBy: "#7" } as never);
    assert.deepEqual([fieldsOf(settled)["state"], fieldsOf(settled)["settledBy"]], ["done", "#7"], "the hook adds the state the edit implies");

    const calmer = await library.editNote(filed.id, { description: "A calmer line." } as never);
    assert.deepEqual([fieldsOf(calmer)["state"], fieldsOf(calmer)["settledBy"]], ["done", "#7"], "an edit the hook leaves alone leaves the settled state");

    const reopened = await library.editNote(filed.id, { detail: "Seed refused once more." } as never);
    assert.deepEqual([fieldsOf(reopened)["state"], "settledBy" in fieldsOf(reopened)], ["open", false], "the hook reads the stored fields: rewording a settled slip reopens it and clears its stamp");
    const kept = (await library.history({ id: filed.id })).map(({ record }) => record.fields).find((fields) => fields["settledBy"] === "#7");
    assert.equal(kept?.["state"], "done", "its history keeps the settled form");
  });
});

test("33.4 · with no story kind handed, friction and resteer are kinds the library does not know: a stored record of either reads dormant as stored, is in no list, and writeKnowledge refuses both naming the kind", async (t) => {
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
  const head = { title: "The seed refused", description: "One line" };
  const stored = [
    { id: "friction_000000000001", type: "friction", version: 2, fields: { ...head, statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits", state: "open" } },
    { id: "resteer_000000000001", type: "resteer", version: 1, fields: { ...head, doing: "Adding a checker", redirect: "No checker", evidence: "\"we dont need that\"", disposition: "taste", dispositionBy: "owner" } },
  ];
  await withTestClient(async (client) => {
    for (const { id, type, version, fields } of stored) {
      await client.query("INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, $2, $3, $4, now(), now())", [id, type, version, JSON.stringify(fields)]);
    }
  }, `storytree_${project}`);

  for (const record of stored) {
    const read = await library.get(record.id);
    assert.deepEqual([read?.type, read?.fields, read?.dormant], [record.type, record.fields, true], `${record.type} reads dormant, as stored`);
    assert.deepEqual(await library.list(record.type as never), [], `${record.type} is in no list`);
  }
  const before = await library.history();
  for (const record of stored) {
    await assert.rejects(
      library.writeKnowledge(record.type as never, record.fields as never),
      (error: unknown) => error instanceof RangeError && error.message.includes(`"${record.type}"`),
      `writeKnowledge refuses ${record.type}`,
    );
  }
  assert.deepEqual(await library.history(), before, "nothing was written");
});
