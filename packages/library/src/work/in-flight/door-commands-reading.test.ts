import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../door/commands/verbs.js";
import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("17.9 · library undo <actor> of a writer who made a planned record, by a session holding an increment, is refused naming that record, with nothing written", async (t) => {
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
  const context: LibraryVerbContext = { library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const bob = { actor: "session:bob" };

  const story = await library.addStory({ title: "Bob's story" }, bob);
  const before = await library.history();
  const holding: LibraryVerbContext = { ...context, claims: async () => [{ session: "curator", increment: "increment_000000000001", since: "2026-10-27T00:00:00.000Z", branch: "claude/curation" }] };
  await assert.rejects(
    verbOf("undo").act({ actor: "session:bob", reason: undefined }, holding, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(story.id),
    "a session holding an increment cannot undo a planned record live",
  );
  assert.deepEqual(await library.history(), before, "nothing was written");
});

test("17.15 · library list --where on a list field matches the records whose list holds the value, and --open keeps only open increments (proposal or active), so one call finds the open increments that name a capability; --open on another kind is refused", async (t) => {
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
  const story = await library.addStory({ title: "Sign up" });
  const [form, mailer] = [await library.addCapability({ story: story.id, title: "Form" }), await library.addCapability({ story: story.id, title: "Mailer" })];
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const work = { arc: arc.id, objective: "Do it", body: "Red then green" };
  const both = await library.addIncrement({ ...work, title: "Both", capabilities: [form.id, mailer.id] });
  const onlyMailer = await library.addIncrement({ ...work, title: "Only the mailer" });
  await library.editIncrement(onlyMailer.id, { capabilities: [mailer.id] });
  const done = await library.addIncrement({ ...work, title: "Done", capabilities: [form.id], outcome: { pr: "#1", disposition: "landed" } });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const list = family.verbs.find((one) => mounted(one.command) && one.command.name === "list")! as Verb<VerbInputs, LibraryVerbContext>;
  const context: LibraryVerbContext = { library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const run = async (inputs: { kind: string; where: string[]; all?: boolean; open?: boolean }) => (await list.act({ all: false, open: false, ...inputs } as never, context, WORDS)).text;

  const naming = await run({ kind: "increment", where: [`capabilities=${form.id}`] });
  assert.ok(naming.includes(both.id) && naming.includes(done.id), naming);
  assert.ok(!naming.includes(onlyMailer.id), naming);
  const open = await run({ kind: "increment", where: [`capabilities=${form.id}`], open: true });
  assert.ok(open.includes(both.id), open);
  assert.ok(!open.includes(done.id), "a closed increment is not open work");
  const whole = await run({ kind: "increment", where: [`capabilities=${JSON.stringify([mailer.id])}`] });
  assert.ok(whole.includes(onlyMailer.id) && !whole.includes(both.id), "a whole list still matches the list it equals");
  await assert.rejects(run({ kind: "decision", where: [], open: true }), (error: unknown) => error instanceof VerbRefusal && /--open/.test(error.message));
});

test("14.19 · library search --kind arc|increment and search_notes kinds arc|increment rank only that kind, never refusing it", async (t) => {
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
  const term = await library.defineTerm({ term: "Invoice refunds", meaning: "Invoice refunds go out monthly." });
  const arc = await library.createArc({ title: "Invoice refunds", intent: "Invoice refunds are issued.", endState: "Invoice refunds are settled." });
  const increment = await library.addIncrement({ arc: arc.id, title: "Invoice refunds", objective: "Invoice refunds are issued.", body: "Invoice refunds." });
  const context = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  } satisfies LibraryVerbContext & NoteToolContext;
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const search = family.verbs.find((one) => mounted(one.command) && one.command.name === "search") as Verb<VerbInputs, LibraryVerbContext>;
  const searchNotes = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "search_notes") as Verb<VerbInputs, NoteToolContext>;
  const command = async (kind: string[]): Promise<string> => (await search.act({ words: ["invoice", "refunds"], limit: "20", history: false, kind } as never, context, WORDS)).text;
  const tool = async (kinds: string[]): Promise<string[]> =>
    ((await searchNotes.act({ query: "invoice refunds", limit: 20, history: false, kinds } as never, context, WORDS)).data as { notes: { id: string }[] }).notes.map(({ id }) => id);

  const arcs = await command(["arc"]);
  assert.ok(arcs.includes(arc.id) && !arcs.includes(increment.id) && !arcs.includes(term.id), arcs);
  const increments = await command(["increment"]);
  assert.ok(increments.includes(increment.id) && !increments.includes(arc.id) && !increments.includes(term.id), increments);
  assert.deepEqual(await tool(["arc"]), [arc.id]);
  assert.deepEqual(await tool(["increment"]), [increment.id]);
});

test("17.42 · library read <increment> --field waitsFor of an increment with no waits prints an empty list rather than refusing, as it prints the list of one that has waits; a field the increment's kind does not have, and a record that does not exist, are still refused", async (t) => {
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
  const context: LibraryVerbContext = { library, project, session: "person:owner", folder: tmpdir(), writer: { actor: "person:owner" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const read = family.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const readField = async (id: string, field: string) => (await read.act({ ids: [id], project: undefined, linked: false, field, out: undefined } as never, context, WORDS)).text;
  const arc = await library.createArc({ title: "Reads", intent: "Read a field", endState: "It reads" });
  const free = await library.addIncrement({ arc: arc.id, title: "Waits for nothing", objective: "Read it", body: "Red then green" });
  const waiting = await library.addIncrement({ arc: arc.id, title: "Waits for a run", objective: "Read it", body: "Red then green", waitsFor: [{ releaser: "event", note: "the next run", checkBack: "2099-01-01" }] });

  assert.equal(await readField(free.id, "waitsFor"), "[]");
  assert.deepEqual(JSON.parse(await readField(waiting.id, "waitsFor")), [{ releaser: "event", note: "the next run", checkBack: "2099-01-01" }]);
  await assert.rejects(readField(free.id, "nonsense"), (error: unknown) => error instanceof VerbRefusal && error.message.includes(`${free.id} has no field "nonsense"`));
  await assert.rejects(readField("increment_000000000000", "waitsFor"), (error: unknown) => error instanceof VerbRefusal && error.message.includes('no record "increment_000000000000"'));
});

test("17.43 · whole `library read` labels an increment's queue-time capability prediction and explicit none apart from unchecked empty and says the taking session claims what it needs including later discoveries; `--field` stays exactly raw", async (t) => {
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
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" });
  const story = await library.addStory({ title: "Sign up" });
  const capability = await library.addCapability({ story: story.id, title: "Email" });
  const listed = await library.addIncrement({ arc: arc.id, title: "Listed", objective: "Build it", body: "Email form", capabilities: [capability.id] });
  const unchecked = await library.addIncrement({ arc: arc.id, title: "Unchecked", objective: "Build it", body: "Email form" });
  const explicit = await library.addIncrement({ arc: arc.id, title: "Explicit none", objective: "Study", body: "Read records", noneNeeded: "Library research only" });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const read = family.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const readOf = async (id: string, field?: string) => (await read.act({ ids: [id], linked: false, bare: false, field } as never, {
    library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
  }, WORDS)).text;
  const taking = "The taking session claims what it actually needs, including capabilities discovered mid-work.";

  const listedText = await readOf(listed.id);
  assert.match(listedText, /capabilities[^\n]*queue-time prediction|queue-time prediction[^\n]*capabilities/i);
  assert.ok(listedText.includes(capability.id), listedText);
  assert.ok(listedText.includes(taking), listedText);
  const uncheckedText = await readOf(unchecked.id);
  assert.match(uncheckedText, /Queue-time capability prediction:\s*not checked/i);
  assert.ok(uncheckedText.includes(taking), uncheckedText);
  const explicitText = await readOf(explicit.id);
  assert.match(explicitText, /Queue-time capability prediction:\s*none needed/i);
  assert.ok(explicitText.includes("noneNeeded: Library research only"), explicitText);
  assert.ok(explicitText.includes(taking), explicitText);

  assert.equal(await readOf(explicit.id, "noneNeeded"), "Library research only");
  assert.deepEqual(JSON.parse(await readOf(listed.id, "capabilities")), [capability.id]);
});

test("17.95 · library read of an increment landed work overtook says which increment overtook it, whole or in part, the day it landed and what no longer holds; before that work lands it says nothing of it, and --bare leaves it out", async (t) => {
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
  const arc = (title: string) => library.createArc({ title, intent: "Grow the forest", endState: "It grows" });
  const [before, after] = [await arc("Round five"), await arc("Round six")];
  const work = { objective: "Build it", body: "Red then green" };
  const older = (title: string) => library.addIncrement({ arc: before.id, title, ...work, outcome: { disposition: "landed", pr: "#1", date: "2026-11-01" } });
  const [stream, land, rain] = [await older("Stream"), await older("Land shaping"), await older("Rain")];
  const strip = await library.addIncrement({ arc: after.id, title: "Strip the stream", ...work, overtakes: [{ increment: stream.id, extent: "part", noLongerHolds: "The stream no longer floods" }, { increment: land.id, extent: "whole", noLongerHolds: "Land is not shaped" }] });
  const dry = await library.addIncrement({ arc: after.id, title: "Dry bed", ...work, overtakes: [{ increment: stream.id, extent: "part", noLongerHolds: "No bed either" }] });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const read = family.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const readOf = async (ids: string[], bare = false) => (await read.act({ ids, linked: false, bare, field: undefined } as never, {
    library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
  }, WORDS)).text;
  const said = (text: string) => text.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("Overtaken"));

  assert.deepEqual(said(await readOf([stream.id])), [], "work not landed overtakes nothing");
  await library.closeIncrement(dry.id, { disposition: "landed", pr: "#3", date: "2026-11-09" });
  await library.closeIncrement(strip.id, { disposition: "landed", pr: "#2", date: "2026-11-07" });

  const alone = [await readOf([stream.id]), await readOf([land.id]), await readOf([rain.id])];
  assert.deepEqual(said(alone[0]!), [
    `Overtaken in part by ${strip.id} "Strip the stream", landed 2026-11-07: The stream no longer floods`,
    `Overtaken in part by ${dry.id} "Dry bed", landed 2026-11-09: No bed either`,
  ], alone[0]);
  assert.deepEqual(said(alone[1]!), [`Overtaken whole by ${strip.id} "Strip the stream", landed 2026-11-07: Land is not shaped`], alone[1]);
  assert.deepEqual(said(alone[2]!), [], alone[2]);
  assert.deepEqual(said(await readOf([strip.id])), [], "the newer one is not overtaken");
  assert.equal(await readOf([stream.id, land.id, rain.id]), alone.join("\n\n"), "each record's block reads as it does alone");
  assert.deepEqual(said(await readOf([stream.id, land.id], true)), [], "--bare leaves it out");
});

test("6.39 · library exact and the find_text tool list an increment holding a phrase exactly, with its id, kind, title and the fields that hold it, and a sweep of kind increment and field title lists it without the definition holding the phrase elsewhere", async (t) => {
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
  const context = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  } satisfies LibraryVerbContext & NoteToolContext;
  const exact = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "exact")! as Verb<VerbInputs, LibraryVerbContext>;
  const findText = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "find_text")! as Verb<VerbInputs, NoteToolContext>;

  const link = "README.md#keys";
  const term = await library.defineTerm({ term: "Keys", meaning: `See ${link} for the keys.` });
  const arc = await library.createArc({ title: "Docs", intent: "Move headings", endState: "Links work" });
  const increment = await library.addIncrement({ arc: arc.id, title: `Repoint ${link}`, objective: "Repoint", body: `Every ${link} moves.` });

  const listed = await exact.act({ phrase: [link], kind: [], field: [] }, context, WORDS);
  assert.match(listed.text, /^2 records hold "README\.md#keys" exactly:/);
  assert.match(listed.text, new RegExp(`${increment.id}  \\[increment\\]  Repoint README\\.md#keys  \\(body, title\\)`));

  const titled = await exact.act({ phrase: [link], kind: ["increment", "definition"], field: ["title"] }, context, WORDS);
  assert.match(titled.text, /^1 record holds "README\.md#keys" exactly:/);
  assert.ok(titled.text.includes(increment.id) && !titled.text.includes(term.id), "kinds and fields narrow the sweep");

  const found = await findText.act({ phrase: link, kinds: [], fields: [] }, context, WORDS);
  assert.deepEqual((found.data as { records: { id: string; fields: string[] }[] }).records.find((record) => record.id === increment.id)?.fields, ["body", "title"]);
});

test("6.42 · library search given --kind question, a kind no search ranks, is refused, saying question is not a kind a search ranks", async (t) => {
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
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const search = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "search")! as Verb<VerbInputs, LibraryVerbContext>;

  await assert.rejects(
    search.act({ words: ["mapped", "islands"], limit: "20", history: false, kind: ["question"] } as never, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && /question is not a kind a search ranks/.test(error.message),
  );
});
