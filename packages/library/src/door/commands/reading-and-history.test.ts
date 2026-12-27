import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";

import { z } from "zod";

import { connect, useStoryKinds, type FieldsOf, type Library, type RecordType, type StoryRecordKind } from "../../index.js";
import { commandInput } from "../../verbs/command-input.js";
import { withStorytree } from "../../testing/library-api.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { fileSlip, slip } from "../../testing/slip-kind.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "./verbs.js";
import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function storedUnhanded(t: TestContext, storytree: Awaited<ReturnType<typeof connect>>, project: string, kind: string, entries: readonly string[]) {
  const bare = await storytree.openProject(project);
  t.after(useStoryKinds([{ kind, version: 1, schema: z.object({ entry: z.string().min(1), settled: z.boolean() }).strict() } as StoryRecordKind]));
  const handed = await storytree.openProject(project);
  const written = [];
  for (const entry of entries) written.push(await handed.createStoryRecord(kind as RecordType, { entry, settled: true } as FieldsOf<RecordType>));
  return { bare, written };
}

test("17.6 · library read says a record of a plugin's kind no mounted plugin declares is dormant, and reads it as stored; with the plugin mounted it reads as any other record (ADR-1178 D3)", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["storytree_voice"] };
  const withPlugin = await storytree.openProject(project, { kinds: [note] });
  const written = await withPlugin.createPluginRecord("voice.note", { words: "park the globe idea" });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const read = family.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const readIn = async (library: typeof withPlugin) => (await read.act({ ids: [written.id], linked: false, field: undefined } as never, {
    library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
  }, WORDS)).text;

  const live = await readIn(withPlugin);
  assert.match(live, /words: park the globe idea/);
  assert.doesNotMatch(live, /dormant/);
  const dormant = await readIn(await storytree.openProject(project));
  assert.match(dormant.split("\n")[0]!, /\[voice\.note\]  schema 1  dormant: its plugin is not mounted on this computer$/);
  assert.match(dormant, /words: park the globe idea/, "read as stored");
});

test("17.44 · library read of several records prints each record's Linked from lines as reading it alone does, and asks the store once for the inbound links of all its records, not once per record", async (t) => {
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
  const first = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const second = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "Log it." });
  const lonely = await library.recordDecision({ status: "accepted", title: "Mail has a footer", text: "Foot it." });
  const arc = await library.createArc({ title: "Send mail", intent: "Mail goes out", endState: "Mail is sent" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [first.id, second.id] });
  const principle = await library.writeKnowledge("principle", { title: "Never send inline", description: "Inline sends block.", statement: "Mail leaves through the queue.", why: "Requests stay fast.", howToApply: "Enqueue.", links: [first.id] });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const read = family.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const called: { name: string; args: unknown[] }[] = [];
  const counted = new Proxy(library, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      if ((name !== "linkingIn" && name !== "linkingInAll") || typeof value !== "function") return value;
      return (...args: unknown[]) => {
        called.push({ name, args });
        return (value as (...given: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const readIn = async (through: typeof library, ids: string[]) => (await read.act({ ids, linked: false, field: undefined } as never, {
    library: through, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
  }, WORDS)).text;

  const ids = [first.id, second.id, lonely.id];
  const alone = [];
  for (const id of ids) alone.push(await readIn(library, [id]));
  assert.match(alone[0]!, new RegExp(`Linked from:\\n(.*\\n)*  ${increment.id}  \\[increment\\]`), alone[0]);
  assert.ok(alone[0]!.includes(`  ${principle.id}  [principle]`), alone[0]);
  assert.ok(alone[1]!.includes(`  ${increment.id}  [increment]`) && !alone[1]!.includes(principle.id), alone[1]);
  assert.ok(!alone[2]!.includes("Linked from:"), alone[2]);

  const together = await readIn(counted, ids);
  assert.equal(together, alone.join("\n\n"), "each record's block reads as it does alone, in the order given");
  assert.deepEqual(called.map(({ name }) => name), ["linkingInAll"], "one batched ask and no per-record ask");
  assert.deepEqual([...(called[0]!.args[0] as string[])].sort(), [...ids].sort(), "the one ask names every record the read holds");
});

test("17.14 · library list, search, phrase and exact say how many records of a plugin's kind no mounted plugin declares the library holds, that they are dormant here, and the command that mounts the plugin, or that this computer's factory has no such plugin; with it mounted, nothing changes (ADR-1178 D3)", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["storytree_voice"] };
  const withPlugin = await storytree.openProject(project, { kinds: [note] });
  for (const words of ["park the globe idea", "keep the globe"]) await withPlugin.createPluginRecord("voice.note", { words });
  await withPlugin.defineTerm({ term: "Globe", meaning: "the world drawn round" });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string) => family.verbs.find((one) => mounted(one.command) && one.command.name === name)! as Verb<VerbInputs, LibraryVerbContext>;
  const contextOf = (library: typeof withPlugin, inFactory?: boolean): LibraryVerbContext => ({
    library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    ...(inFactory === undefined ? {} : { pluginInFactory: async (plugin: string) => inFactory && plugin === "voice" }),
  });
  const said = "2 voice.note records are dormant here: their plugin, voice, is not mounted on this computer; mount it with storytree settings set module voice plugin voice.";
  const unmounted = await storytree.openProject(project);
  const here = contextOf(unmounted, true);

  for (const all of [false, true]) {
    const listed = await verbOf("list").act({ kind: "voice.note", where: [], all } as never, here, WORDS);
    assert.equal(listed.text, said, `list ${all ? "--all " : ""}names the kind, the count and the mount command`);
  }
  const searched = await verbOf("search").act({ words: ["globe"], limit: undefined } as never, here, WORDS);
  assert.ok(searched.text.split("\n").includes(said), searched.text);
  await assert.rejects(
    verbOf("phrase").act({ phrase: ["globe"], kind: ["voice.note"], field: [], limit: undefined, after: undefined } as never, here, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === said,
  );
  await assert.rejects(
    verbOf("exact").act({ phrase: ["globe"], kind: ["voice.note"], field: [] } as never, here, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === said,
  );
  const absent = await verbOf("list").act({ kind: "voice.note", where: [], all: false } as never, contextOf(unmounted, false), WORDS);
  assert.equal(absent.text, "2 voice.note records are dormant here: their plugin, voice, is not mounted on this computer; voice is not in this computer's factory, so it cannot be mounted here.");
  assert.doesNotMatch(searched.text, /keep the globe/, "bodies stay hidden");

  const live = contextOf(withPlugin, true);
  const listed = await verbOf("list").act({ kind: "voice.note", where: [], all: false } as never, live, WORDS);
  assert.match(listed.text, /^2 voice\.note records:/);
  assert.doesNotMatch(listed.text, /dormant/);
  assert.doesNotMatch((await verbOf("search").act({ words: ["globe"], limit: undefined } as never, live, WORDS)).text, /dormant/);
});

test("17.8 · library revert writes a record back to an entry library history shows, whole and under its id, bringing a retired one back; the entry names what it reverted to and who, and a revert read before a later write is refused with nothing written", async (t) => {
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
  const seqs = async (id: string): Promise<number[]> => (await library.history({ id })).map((entry) => entry.seq);

  const decision = await library.recordDecision({ status: "accepted", title: "Kept words", text: "D1. The first wording." });
  await verbOf("edit").act({ "<id>": decision.id, "<fields>": { text: "D1. A bad rewrite." } }, context, WORDS);
  await verbOf("retire").act({ id: decision.id, reason: "thought overtaken" }, context, WORDS);
  const [first, , retired] = await seqs(decision.id);
  const shown = await verbOf("history").act({ id: decision.id, fields: false }, context, WORDS);
  assert.match(shown.text, new RegExp(`\\b${first}\\b.*created`), "history shows the entry to revert to");

  assert.equal(verbOf("revert").writes, true, "a door runs it as a write, handing it the session as writer");
  const done = await verbOf("revert").act({ id: decision.id, to: String(first), read: String(retired), reason: "the retirement was a mistake" }, context, WORDS);
  assert.match(done.text, new RegExp(`${decision.id}.*${first}`));
  const back = await library.get(decision.id);
  assert.deepEqual(back?.fields, decision.fields, "live again under its id, as first written");
  const last = (await library.history({ id: decision.id })).at(-1)!;
  assert.deepEqual([last.action, last.actor, last.reason], ["updated", "session:curator", `reverted to ${first}: the retirement was a mistake`]);

  await library.recordDecision({ status: "accepted", title: "Another", text: "D1. Unrelated." });
  const before = await library.history();
  await assert.rejects(
    verbOf("revert").act({ id: decision.id, to: String(first), read: String(retired), reason: undefined }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(String(last.seq)),
    "a curator who read before the revert is refused, told the newest entry",
  );
  await assert.rejects(verbOf("revert").act({ id: decision.id, to: "first", read: String(last.seq), reason: undefined }, context, WORDS), VerbRefusal);
  assert.deepEqual(await library.history(), before, "nothing was written");
});

test("17.9 · library undo <actor> writes every record one writer wrote back to before that writer's first write, retiring what it made; where another writer wrote since, it is refused naming the record, with nothing written", async (t) => {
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
  const meaning = async (id: string): Promise<unknown> => ((await library.get(id))?.fields as { meaning?: string } | undefined)?.meaning;

  const decision = await library.recordDecision({ status: "accepted", title: "Kept words", text: "D1. The first wording." });
  const term = await library.defineTerm({ term: "Kept", meaning: "First meaning." });
  await library.editNote(decision.id, { text: "D1. A bad rewrite." }, bob);
  await library.retire(term.id, "thought overtaken", bob);
  const made = await library.defineTerm({ term: "Bob's", meaning: "New." }, bob);
  const other = await library.defineTerm({ term: "Other", meaning: "Before." });
  await library.editNote(other.id, { meaning: "Dan's meaning." }, { actor: "session:dan" });
  await library.editNote(other.id, { meaning: "Mended since." }, { actor: "session:cat" });
  const before = await library.history();

  assert.equal(verbOf("undo").writes, true, "a door runs it as a write, handing it the session as writer");
  await assert.rejects(
    verbOf("undo").act({ actor: "session:dan", reason: undefined }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(other.id) && error.message.includes("session:cat"),
    "refused, naming the record another writer wrote since, and who",
  );
  assert.deepEqual(await library.history(), before, "nothing was written");
  assert.equal(await meaning(other.id), "Mended since.");

  const story = await library.addStory({ title: "Bob's story" }, bob);
  const holding: LibraryVerbContext = { ...context, claims: async () => [{ session: "curator", increment: "increment_000000000001", since: "2026-10-27T00:00:00.000Z", branch: "claude/curation" }] };
  await assert.rejects(
    verbOf("undo").act({ actor: "session:bob", reason: undefined }, holding, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(story.id),
    "a session holding an increment cannot undo a planned record live",
  );
  assert.deepEqual((await library.history()).length, before.length + 1, "nothing was written");

  const done = await verbOf("undo").act({ actor: "session:bob", reason: "bob was misled" }, context, WORDS);
  assert.match(done.text, new RegExp(`Reverted 4 records session:bob wrote[^]*${made.id}  retired`));
  assert.equal(((await library.get(decision.id))?.fields as { text?: string } | undefined)?.text, "D1. The first wording.");
  assert.equal(await meaning(term.id), "First meaning.", "a record bob retired is live again");
  assert.equal(await library.get(made.id), null, "a record bob made is retired");
  assert.equal(await library.get(story.id), null);
  const kept = await library.history({ id: decision.id });
  assert.deepEqual([kept.at(-1)!.actor, kept.at(-1)!.reason], ["session:curator", `reverted session:bob's writes, to ${kept[0]!.seq}: bob was misled`]);
  assert.match((await verbOf("undo").act({ actor: "session:nobody", reason: undefined }, context, WORDS)).text, /session:nobody wrote nothing to revert/);
});

test("17.11 · library history shows, under each write made after its session read outside text, what was read", async (t) => {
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
  const history = family.verbs.find((one) => mounted(one.command) && one.command.name === "history")!;
  const context: LibraryVerbContext = { library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };

  const decision = await library.recordDecision({ status: "accepted", title: "Kept words", text: "D1. The first wording." },
    { actor: "session:lane", outsideRead: async () => ["gh pr view 12", "WebFetch https://example.com/post"] });
  await library.editNote(decision.id, { text: "D1. Reworded by a session that read nothing outside." }, { actor: "session:other" });

  const shown = (await history.act({ id: decision.id, fields: false }, context, WORDS)).text.split("\n");
  const created = shown.findIndex((line) => line.includes("created"));
  assert.match(shown[created + 1]!, /read outside text first: gh pr view 12; WebFetch https:\/\/example\.com\/post/, "under the marked write, what its session had read");
  assert.equal(shown.filter((line) => line.includes("read outside text")).length, 1, "the unmarked edit shows none");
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

test("17.15 · library list of a kind that declares a state leaves out the records in its settled states unless --all or a --where on the state field, saying how many it left out and which states are settled; a kind with no state declared lists every record", async (t) => {
  t.after(useStoryKinds([slip]));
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
  const open = await fileSlip(library, "Left open");
  const done = await fileSlip(library, "Finished", { state: "done", settledBy: "#4" });
  const dropped = await fileSlip(library, "Put down", { state: "dropped" });
  const principle = await library.writeKnowledge("principle", { title: "Keep it short", description: "Short wins.", statement: "Short.", why: "Reading.", howToApply: "Cut." });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const list = family.verbs.find((one) => mounted(one.command) && one.command.name === "list")! as Verb<VerbInputs, LibraryVerbContext>;
  const context: LibraryVerbContext = { library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const run = async (inputs: { kind: string; where?: string[]; all?: boolean }) => (await list.act({ all: false, where: [], ...inputs } as never, context, WORDS)).text;

  const shown = await run({ kind: "slip" });
  assert.ok(shown.startsWith("1 slip records:"), shown);
  assert.ok(shown.includes(open.id) && !shown.includes(done.id) && !shown.includes(dropped.id), shown);
  assert.ok(shown.endsWith("2 settled (done or dropped) left out; --all lists them."), shown);

  const all = await run({ kind: "slip", all: true });
  assert.ok(all.startsWith("3 slip records:"), all);
  for (const { id } of [open, done, dropped]) assert.ok(all.includes(id), all);
  assert.ok(!all.includes("left out"), all);
  const asked = await run({ kind: "slip", where: ["state=done"] });
  assert.ok(asked.includes(done.id) && !asked.includes(open.id) && !asked.includes(dropped.id), asked);
  assert.ok(!asked.includes("left out"), "a filter on the state field is answered as asked");
  const byTitle = await run({ kind: "slip", where: ["title=Put down"] });
  assert.equal(byTitle, "No slip records match.\n1 settled (done or dropped) left out; --all lists them.", "a filter on another field still hides a settled record, saying so");

  const kept = await run({ kind: "principle" });
  assert.ok(kept.includes(principle.id) && !kept.includes("left out"), kept);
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

test("17.6 · library read of a stored record of a story kind no handed story declares reads as stored, its header line saying its story is not connected on this computer, and never that a plugin is not mounted", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const { bare, written } = await storedUnhanded(t, storytree, project, "ledger", ["paid the printer"]);
  const read = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const said = (await read.act({ ids: [written[0]!.id], linked: false, field: undefined } as never, {
    library: bare, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
  }, WORDS)).text;
  assert.match(said.split("\n")[0]!, /\[ledger\]  schema 1  dormant: its story is not connected on this computer$/);
  assert.doesNotMatch(said, /plugin|mounted/);
  assert.match(said, /entry: paid the printer/, "read as stored");
});

test("17.14 · library list, search, phrase and exact count a stored story kind no handed story declares as dormant here, saying its story is not connected on this computer and naming no mount command, the singular for one record; a plain kind with nothing stored is still refused as unknown", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const { bare } = await storedUnhanded(t, storytree, project, "journal", ["park the globe idea"]);
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string) => family.verbs.find((one) => mounted(one.command) && one.command.name === name)! as Verb<VerbInputs, LibraryVerbContext>;
  const contextOf = (inFactory: boolean): LibraryVerbContext => ({
    library: bare, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    pluginInFactory: async () => inFactory,
  });
  await assert.rejects(verbOf("list").act({ kind: "widget", where: [], all: false } as never, contextOf(true), WORDS), /widget/);
  const one = "1 journal record is dormant here: its story is not connected on this computer.";
  const two = "2 journal records are dormant here: their story is not connected on this computer.";
  for (const inFactory of [true, false]) {
    assert.equal((await verbOf("list").act({ kind: "journal", where: [], all: false } as never, contextOf(inFactory), WORDS)).text, one);
  }
  await (await storytree.openProject(project)).createStoryRecord("journal" as RecordType, { entry: "keep the globe", settled: false } as FieldsOf<RecordType>);
  const here = contextOf(true);
  assert.equal((await verbOf("list").act({ kind: "journal", where: [], all: true } as never, here, WORDS)).text, two);
  const searched = await verbOf("search").act({ words: ["globe"], limit: undefined } as never, here, WORDS);
  assert.ok(searched.text.split("\n").includes(two), searched.text);
  for (const name of ["phrase", "exact"]) {
    await assert.rejects(
      verbOf(name).act({ phrase: ["globe"], kind: ["journal"], field: [], limit: undefined, after: undefined } as never, here, WORDS),
      (error: unknown) => error instanceof VerbRefusal && error.message === two,
    );
  }
});

test("17.41 · library changes --actor lists each record one writer wrote, health left out, with each field from before its first write to after its last, and names a later writer", async (t) => {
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
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const run = async (name: string, inputs: Record<string, unknown>) => (await verbOf(name).act(inputs as never, context, WORDS)).text;
  const bob = { actor: "session:bob" };
  const kept = await library.defineTerm({ term: "Kept", meaning: "First meaning." });
  const touched = await library.defineTerm({ term: "Touched", meaning: "Before." });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const contract = await library.addContract({ capability: form.id, title: "It sends" });
  await library.editNote(kept.id, { meaning: "A bad rewrite." }, bob);
  await library.editNote(kept.id, { meaning: "A worse rewrite." }, bob);
  const made = await library.defineTerm({ term: "Bob's", meaning: "New." }, bob);
  await library.retire(touched.id, "thought overtaken", bob);
  await library.reportHealth(contract.id, "passing", { by: "test-runner", ...bob });
  await library.defineTerm({ term: "Someone else's", meaning: "Not bob's." });

  const said = await run("changes", { limit: undefined, actor: "session:bob" });
  assert.match(said, /session:bob wrote 3 records/);
  assert.match(said, new RegExp(`${kept.id}\\s+\\[definition\\]\\s+updated by 2 writes\\n\\s+meaning: First meaning\\. -> A worse rewrite\\.`), "the field from before the first write to after the last");
  assert.match(said, new RegExp(`${made.id}\\s+\\[definition\\]\\s+created\\n\\s+term: \\(none\\) -> Bob's\\n\\s+meaning: \\(none\\) -> New\\.`));
  assert.match(said, new RegExp(`${touched.id}\\s+\\[definition\\]\\s+retired: thought overtaken`));
  assert.doesNotMatch(said, /\[health\]|Someone else's|test-runner/);

  await library.editNote(kept.id, { meaning: "Mended." }, { actor: "session:cat" });
  assert.match(await run("changes", { limit: undefined, actor: "session:bob" }), new RegExp(`${kept.id}[^]*written since by session:cat at entry \\d+`), "a later writer is named");
  assert.match(await run("changes", { limit: undefined, actor: "session:nobody" }), /session:nobody wrote nothing/);
  await assert.rejects(run("changes", { limit: "2", actor: "session:bob" }), VerbRefusal, "a writer's records are all shown, so --limit does not go with --actor");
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

test("17.49 · library history <id> --project <project> prints the record's history from that project's library, headed by the project's name when it is not this folder's; a project outside the circle is refused as library read refuses it", async () => {
  const [factoryName, productName, outsideName] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withStorytree([factoryName, productName, outsideName], async (storytree) => {
    const factory = await storytree.openProject(factoryName);
    await factory.markFactory();
    const product = await storytree.openProject(productName);
    await product.recordFactory(factoryName);
    const outside = await storytree.openProject(outsideName);
    const factoryRule = await factory.recordDecision({ status: "accepted", title: "Ferry rule", text: "D1. The factory's." }, { actor: "session:factory-writer" });
    const productRule = await product.recordDecision({ status: "accepted", title: "Ferry rule", text: "D1. The product's." }, { actor: "session:product-writer" });
    await product.composeStatement(productRule.id, "Ferries run.", { actor: "session:product-composer" });
    const outsideRule = await outside.recordDecision({ status: "accepted", title: "Ferry rule", text: "D1. The outsider's." }, { actor: "session:outsider" });
    const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
    const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)! as Verb<VerbInputs, LibraryVerbContext>;
    const run = async (name: string, library: Library, id: string, flags: Record<string, string | true>): Promise<string> => {
      const declared = verbOf(name);
      const input = commandInput(declared, {
        word: (index) => [id][index],
        flag: (flag) => (typeof flags[flag] === "string" ? flags[flag] : undefined),
        flags: (flag) => (typeof flags[flag] === "string" ? [flags[flag]] : []),
        has: (flag) => Object.hasOwn(flags, flag),
        names: () => Object.keys(flags),
      });
      const context: LibraryVerbContext = { library, project: library.name, session: "prep", folder: tmpdir(), writer: { actor: "session:prep" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
      return (await declared.act(input as never, context, WORDS)).text;
    };

    const productOwn = await run("history", product, productRule.id, {});
    const productLines = productOwn.split("\n");
    assert.equal(productLines.length, 3, productOwn);
    assert.equal(productLines[0], `History of ${productRule.id}:`);
    assert.match(productLines[1]!, / {2}created {2}session:product-writer$/);
    assert.match(productLines[2]!, / {2}session:product-composer$/);
    const factoryOwn = await run("history", factory, factoryRule.id, {});
    assert.match(factoryOwn, / {2}created {2}session:factory-writer$/);

    assert.equal(await run("history", factory, productRule.id, { project: productName }), `project ${productName}:\n${productOwn}`, "the built project's history, under its name");
    assert.equal(await run("history", product, factoryRule.id, { project: factoryName }), `project ${factoryName}:\n${factoryOwn}`, "the factory's history, under its name");
    const productFields = await run("history", product, productRule.id, { fields: true });
    assert.match(productFields, /\n {4}fields: .*D1\. The product's\./);
    assert.equal(await run("history", factory, productRule.id, { project: productName, fields: true }), `project ${productName}:\n${productFields}`, "--fields reads the named project's too");

    assert.equal(await run("history", factory, factoryRule.id, { project: productName }), `project ${productName}:\nNo history for ${factoryRule.id}.`, "the folder's own record is not in the named project's library");
    assert.equal(await run("history", factory, productRule.id, {}), `No history for ${productRule.id}.`, "without --project, the folder's library");
    assert.equal(await run("history", product, productRule.id, { project: productName }), productOwn, "naming the folder's own project reads it, with no heading");

    const refusalOf = async (name: string): Promise<VerbRefusal> => {
      let refusal: unknown;
      await assert.rejects(run(name, product, outsideRule.id, { project: outsideName }), (error: unknown) => {
        refusal = error;
        return true;
      });
      assert.ok(refusal instanceof VerbRefusal, `${name} is refused: ${String(refusal)}`);
      return refusal;
    };
    const readRefusal = await refusalOf("read");
    assert.ok(readRefusal.message.includes(outsideName), readRefusal.message);
    const historyRefusal = await refusalOf("history");
    assert.equal(historyRefusal.message, readRefusal.message, "refused as library read refuses it");
    assert.deepEqual(historyRefusal.next, readRefusal.next);
  });
});

const kindsNamed = (said: string): string[] => said.split("\n").find((line) => line.includes("the record types are "))?.split("the record types are ")[1]?.trimEnd().split(", ") ?? [];

test("17.93 · library list with no kind is refused as misuse, saying it needs the kind of record and naming exactly the kinds library list of an unknown kind names, a handed story kind among them and a mounted plugin's not", async (t) => {
  t.after(useStoryKinds([slip]));
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["storytree_voice"] };
  const library = await storytree.openProject(project, { kinds: [note] });
  const list = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "list")! as Verb<VerbInputs, LibraryVerbContext>;
  const context: LibraryVerbContext = { library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const refused = async (kind?: string): Promise<Error> => list.act({ kind, where: [], all: false, open: false } as never, context, WORDS).then((answer) => assert.fail(answer.text), (error: unknown) => error as Error);

  const unknown = (await refused("widget")).message;
  const named = kindsNamed(unknown);
  assert.ok(named.includes("decision") && named.includes("slip") && !named.includes("voice.note"), unknown);

  const bare = await refused();
  assert.ok(bare instanceof VerbRefusal && bare.misuse, bare.message);
  assert.match(bare.message, /needs the kind of record/);
  assert.doesNotMatch(bare.message, /voice\.note/);
  assert.deepEqual(kindsNamed(bare.message).sort(), [...named].sort(), bare.message);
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
