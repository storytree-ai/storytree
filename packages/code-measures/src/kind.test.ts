import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { MissingReferenceError, pluginSchema, SchemaError, useStoryKinds, type Library } from "@storytree/library";
import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "@storytree/library/commands";
import { withLibrary } from "@storytree/library/testing/pg";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";

import { measureKinds, measuresOf } from "./kind.js";

useStoryKinds(measureKinds);

function coldStart(story: string): Record<string, unknown> {
  return {
    title: "Cold start to first frame",
    description: "How long the desktop app takes from launch to drawing its first frame",
    story,
    reads: "the milliseconds from process start to the first frame the map draws",
    unit: "ms",
    better: "lower",
    howRead: "launch the packaged app five times with a cold cache and take the median",
    machine: "the Mint box",
    runs: 5,
    version: 1,
  };
}

const principle = { title: "Measure before tuning", description: "One line", statement: "S", why: "W", howToApply: "H" };

async function writeInOrder<R extends { readonly id: string }>(t: TestContext, count: number, write: (n: number) => Promise<R>): Promise<R[]> {
  const written: R[] = [];
  const evens = () => written.filter((_, n) => n % 2 === 0);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-18T09:00:00.000Z") });
  try {
    while (written.length < count || evens().every((record, n, all) => n === 0 || all[n - 1]!.id < record.id)) {
      written.push(await write(written.length));
      t.mock.timers.tick(1_000);
    }
  } finally {
    t.mock.timers.reset();
  }
  return written;
}

const WORDS: DoorWords = { door: "tool", say: (step) => step.tool ?? `storytree ${step.command}` };

test("6.1 · the library itself defines no measure kind: its schema carries none, and the kind is the one Code measures hands", () => {
  const core = pluginSchema([]);
  assert.equal(Object.hasOwn(core.versions, "measure"), false, "no measure version in the library's own schema");
  assert.equal(Object.hasOwn(core.schemas, "measure"), false, "no measure schema in the library's own schema");
  assert.deepEqual(measureKinds.map(({ kind, version }) => [kind, version]), [["measure", 1]]);
});

test("6.1 · a measure is saved with its live story, what it reads, its unit, its better direction, how and where it is read, its runs and its version; one missing a field, naming no live story, with a direction outside higher, lower and neither, or runs or a version that is not a whole number from 1 is refused naming the field", async () => {
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Desktop app" });
    const rule = await library.writeKnowledge("principle", principle as never);
    const measure = coldStart(story.id);

    for (const [why, fields] of [
      ["a measure with its whole set of fields", measure],
      ["a base measure, read for every story, with links, read once, where neither direction is better", { ...measure, title: "Files in the story", base: true, better: "neither", runs: 1, links: [rule.id] }],
      ["a measure where higher is better, at a later version", { ...measure, title: "Frames drawn per second", unit: "fps", better: "higher", version: 3 }],
    ] as const) {
      const saved = await library.writeKnowledge("measure" as never, fields as never) as { id: string; type: string };
      assert.equal(saved.type, "measure", why);
      assert.deepEqual((await library.get(saved.id))?.fields, fields, `${why}: it reads back as given`);
    }

    const without = (field: string) => Object.fromEntries(Object.entries(measure).filter(([name]) => name !== field));
    const before = await library.history();
    for (const [field, wrong, why] of [
      ...["title", "description", "story", "reads", "unit", "better", "howRead", "machine", "runs", "version"].map((field) => [field, without(field), `a measure without its ${field} is refused`] as const),
      ["better", { ...measure, better: "faster" }, "better is higher, lower or neither"],
      ["better", { ...measure, better: "Lower" }, "better is one of the three as written"],
      ["runs", { ...measure, runs: 0 }, "a reading takes at least one run"],
      ["runs", { ...measure, runs: 2.5 }, "runs is a whole number"],
      ["runs", { ...measure, runs: "5" }, "runs is a number, not text"],
      ["version", { ...measure, version: 0 }, "a version starts at 1"],
      ["version", { ...measure, version: -1 }, "a version is never below 1"],
      ["version", { ...measure, version: 1.5 }, "a version is a whole number"],
    ] as const) {
      await assert.rejects(
        library.writeKnowledge("measure" as never, wrong as never),
        (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, [field], why) === undefined,
        why,
      );
    }
    assert.deepEqual(await library.history(), before, "nothing was written");

    const retired = await library.addStory({ title: "A retired story" });
    await library.retire(retired.id, "folded into the desktop app");
    const settled = await library.history();
    for (const [id, why] of [
      ["story_000000000000", "a measure naming no stored story is refused"],
      [retired.id, "a measure naming a retired story is refused"],
      [rule.id, "a measure naming a principle, not a story, is refused"],
    ] as const) {
      await assert.rejects(
        library.writeKnowledge("measure" as never, { ...measure, story: id } as never),
        (error: unknown) => error instanceof MissingReferenceError && error.field === "story" && error.id === id,
        why,
      );
    }
    assert.deepEqual(await library.history(), settled, "nothing was written");
  });
});

test("6.1 · measuresOf(library, story) lists that story's live measures oldest first, and measuresOf(library) every live measure oldest first, a retired one in neither", async (t) => {
  await withLibrary(async (library) => {
    const desktop = await library.addStory({ title: "Desktop app" });
    const other = await library.addStory({ title: "Library" });
    assert.deepEqual(await measuresOf(library), [], "no measure yet");
    const written = await writeInOrder(t, 4, (n) =>
      library.writeKnowledge("measure" as never, { ...coldStart(n % 2 === 0 ? desktop.id : other.id), title: `Measure ${n}` } as never) as Promise<{ id: string }>,
    );
    const retired = await library.writeKnowledge("measure" as never, { ...coldStart(desktop.id), title: "A retired measure" } as never) as { id: string };
    await library.retire(retired.id, "it read the wrong frame");
    await library.writeKnowledge("principle", { ...principle, title: "Not a measure" } as never);

    const ids = written.map(({ id }) => id);
    assert.deepEqual((await measuresOf(library, desktop.id)).map(({ id }) => id), ids.filter((_, n) => n % 2 === 0), "the desktop app's, oldest first, the retired one left out");
    assert.deepEqual((await measuresOf(library, other.id)).map(({ id }) => id), ids.filter((_, n) => n % 2 === 1), "the library's, oldest first");
    assert.deepEqual((await measuresOf(library)).map(({ id }) => id), ids, "every live measure, oldest first, of no other kind");
    assert.deepEqual(await measuresOf(library, "story_000000000000"), [], "a story with no measure has none");
  });
});

test("6.1 · a measure is written through write_note with the links it was given and placed on its story's shelf, through library new with runs and version given as words read as whole numbers, found by search_notes narrowed to measure, opened by its name Measure, and listed by measuresOf oldest first", async () => {
  await withLibrary(async (library: Library) => {
    const story = await library.addStory({ title: "Sign up" });
    const tools = NOTE_TOOLS.map((one) => mounted(one.tool) ? one.tool.name : undefined);
    const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS[tools.indexOf(name)]!;
    const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
    const context: NoteToolContext = {
      library, project: library.name, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
      claims: async () => [],
      notesRead: async () => [],
      recordReads: async () => {},
      presenterOf: async () => undefined,
    };
    const noPlace = { limit: undefined, title: undefined, text: undefined, term: undefined, meaning: undefined, front_cover_of: undefined };

    const measure = { title: "Sign-up form submit time", description: "How long the form takes to answer a submit", story: story.id, reads: "the milliseconds from submit to the answer shown", unit: "ms", better: "lower", howRead: "submit the form ten times and take the median", machine: "the Mint box", runs: 10, version: 1 };
    const measured = await toolOf("write_note").act({ kind: "measure", fields: measure, links: [], ...noPlace }, context, WORDS);
    const measuredId = (measured.data as { id: string }).id;
    assert.match(measured.text, new RegExp(`on the shelf of its story ${story.id}`), "the answer says where it was placed");
    assert.deepEqual(await library.get(measuredId).then((record) => [record?.type, record?.fields]), ["measure", { ...measure, links: [] }], "a measure is written through the door, with the links it was given");

    const madeMeasure = await create.act({ "<kind>": "measure", "<fields>": { ...measure, title: "Sign-up form field count", reads: "the fields the form shows", unit: "fields", better: "neither", runs: "1", version: "2" } }, { ...context, testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext, WORDS);
    assert.match(madeMeasure.text, /^Wrote measure measure_[0-9a-f]{12}\./, "and through library new, its runs and version given as words");
    const madeId = /measure_[0-9a-f]{12}/.exec(madeMeasure.text)![0];
    const madeFields = (await library.get(madeId))?.fields as { runs?: unknown; version?: unknown } | undefined;
    assert.deepEqual([madeFields?.runs, madeFields?.version], [1, 2], "read as whole numbers");

    await library.writeKnowledge("principle", { ...principle, title: "Sign-up form is one page" } as never);
    const found = await toolOf("search_notes").act({ query: "sign-up form", limit: undefined, history: false, kinds: ["measure"], projects: undefined }, context, WORDS);
    assert.match(found.text, /Sign-up form submit time/, "a search narrows to measures");
    assert.doesNotMatch(found.text, /Sign-up form is one page/, "and finds no other kind there");

    const opened = await toolOf("open").act({ id: measuredId }, context, WORDS);
    assert.match(opened.text, /^Measure "Sign-up form submit time"/, "open names it by its name");

    assert.deepEqual((await measuresOf(library, story.id)).map(({ id }) => id).sort(), [measuredId, madeId].sort(), "the story's measures");
  });
});

test("6.2 · a measure's edit that changes what it reads without raising its version, or that lowers it, is refused naming version with nothing written; a title, description or links edit needs no new version", async () => {
  await withLibrary(async (library) => {
    const desktop = await library.addStory({ title: "Desktop app" });
    const other = await library.addStory({ title: "Library" });
    const rule = await library.writeKnowledge("principle", principle as never);
    const saved = await library.writeKnowledge("measure" as never, coldStart(desktop.id) as never) as { id: string };

    const worded = { title: "Cold start to the first map frame", description: "Launch to first frame, on the box", links: [rule.id] };
    assert.deepEqual((await library.editNote(saved.id, worded as never))?.fields, { ...coldStart(desktop.id), ...worded }, "its words and links change at the same version");

    const before = await library.history();
    for (const [why, edit] of [
      ["what it reads", { reads: "the milliseconds from process start to the window shown" }],
      ["how it is read", { howRead: "launch it once with a warm cache" }],
      ["its unit", { unit: "s" }],
      ["its better direction", { better: "higher" }],
      ["the machine it is read on", { machine: "the laptop" }],
      ["its runs per reading", { runs: 9 }],
      ["whether it is a base measure", { base: true }],
      ["its story", { story: other.id }],
      ["what it reads, naming the same version", { reads: "the milliseconds to the window shown", version: 1 }],
    ] as const) {
      await assert.rejects(
        library.editNote(saved.id, edit as never),
        (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, ["version"], why) === undefined,
        `an edit of ${why} is refused`,
      );
    }
    assert.deepEqual(await library.history(), before, "nothing was written");

    const raised = { reads: "the milliseconds from process start to the window shown", version: 2 };
    assert.deepEqual((await library.editNote(saved.id, raised as never))?.fields, { ...coldStart(desktop.id), ...worded, ...raised }, "what it reads changes with its version raised");
    const raisedAt = await library.history();
    await assert.rejects(
      library.editNote(saved.id, { version: 1 } as never),
      (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, ["version"]) === undefined,
      "its version never falls, even back to one it had",
    );
    await assert.rejects(
      library.editNote(saved.id, { runs: 3, version: 1 } as never),
      (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, ["version"]) === undefined,
      "a change of what it reads with a lowered version is refused",
    );
    assert.deepEqual(await library.history(), raisedAt, "nothing was written");
    assert.deepEqual((await library.editNote(saved.id, { story: other.id, base: true, version: 3 } as never))?.fields, { ...coldStart(desktop.id), ...worded, ...raised, story: other.id, base: true, version: 3 }, "its story and base move with its version raised");
  });
});

test("6.3 · a measure may name its headline statistics, a non-empty list of latest, median, iqr, mean, min, max, p10, p25, p75 and p90 with no repeat, and be marked factory health; one naming an unknown statistic, an empty or repeating list or a factory health that is not a boolean is refused naming the field, and an edit of either at the same version is saved", async () => {
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Desktop app" });
    const measure = coldStart(story.id);

    const named = { ...measure, headline: ["median", "p90"], factoryHealth: true };
    const saved = await library.writeKnowledge("measure" as never, named as never) as { id: string };
    assert.deepEqual((await library.get(saved.id))?.fields, named, "the headline and the mark read back as given");
    const all = ["latest", "median", "iqr", "mean", "min", "max", "p10", "p25", "p75", "p90"];
    assert.deepEqual(((await library.writeKnowledge("measure" as never, { ...measure, headline: all } as never)) as { fields: { headline: string[] } }).fields.headline, all, "every named statistic is one");

    const before = await library.history();
    for (const [field, wrong, why] of [
      ["headline", { ...measure, headline: ["median", "p95"] }, "an unknown statistic"],
      ["headline", { ...measure, headline: [] }, "an empty list"],
      ["headline", { ...measure, headline: ["median", "median"] }, "a repeated statistic"],
      ["headline", { ...measure, headline: "median" }, "text, not a list"],
      ["factoryHealth", { ...measure, factoryHealth: "yes" }, "a mark that is not a boolean"],
    ] as const) {
      await assert.rejects(
        library.writeKnowledge("measure" as never, wrong as never),
        (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, [field], why) === undefined,
        why,
      );
    }
    assert.deepEqual(await library.history(), before, "nothing was written");

    const plain = await library.writeKnowledge("measure" as never, measure as never) as { id: string };
    assert.deepEqual((await library.editNote(plain.id, { headline: ["latest", "iqr"] } as never))?.fields, { ...measure, headline: ["latest", "iqr"] }, "a headline is added at the same version");
    assert.deepEqual((await library.editNote(plain.id, { factoryHealth: true } as never))?.fields, { ...measure, headline: ["latest", "iqr"], factoryHealth: true }, "the mark is added at the same version");
    assert.deepEqual((await library.editNote(plain.id, { headline: ["p10", "p90"], factoryHealth: false } as never, { read: { headline: ["latest", "iqr"] } }))?.fields, { ...measure, headline: ["p10", "p90"], factoryHealth: false }, "both change at the same version");
  });
});
