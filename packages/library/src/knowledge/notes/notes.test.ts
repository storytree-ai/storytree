import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { z } from "zod";

import { removeTemp } from "@storytree/test-waits";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";
import { connect, useStoryKinds, type FieldsOf, type RecordType } from "../../index.js";
import { LIBRARY_SCHEMA } from "../../project/index.js";
import { MemoryTransactions, SchemaRecords } from "../../records/index.js";
import { testServerUrl, uniqueProjectName, withLibrary } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";
import { Knowledge, type HeldClaim, type NoteRead } from "../index.js";
import { fileSlip, slip } from "../../testing/slip-kind.js";
import { refuseStaleEdit } from "./stale-edit.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function blankNoteWriter(t: { after(fn: () => Promise<void>): void }) {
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
  const write = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "write_note")! as Verb<VerbInputs, NoteToolContext>;
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  return { library, write, context };
}

test("6.36 · The library declares search_notes, find_text, open, write_note and correct_note as tools and none as a command; each artifact they show is handed to the door as a read, found as the session last saw it, and an artifact written with no place goes onto the shelf of the capability the session claimed last, inside the cover it opened last", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  useStoryKinds([{
    kind: "sighting",
    version: 1,
    schema: z.object({ title: z.string().min(1), description: z.string().min(1), links: z.array(z.string()).optional() }).strict(),
    note: { name: "Sighting" },
  }]);
  const library = await storytree.openProject(project);

  const tools = NOTE_TOOLS.map((one) => mounted(one.tool) ? one.tool.name : undefined);
  assert.deepEqual(tools, ["search_notes", "find_text", "open", "write_note", "correct_note"]);
  assert.ok(NOTE_TOOLS.every((one) => !mounted(one.command)), "no tool is a command");
  const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS[tools.indexOf(name)]!;

  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const cover = await library.recordDecision({ status: "accepted", title: "Ask for the address once", text: "One field.", frontCoverOf: form.id });
  const reads: NoteRead[] = [];
  const claims: HeldClaim[] = [{ session: "lane", capability: form.id, since: "2026-10-15T00:00:00.000Z" }];
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => claims,
    notesRead: async () => reads,
    recordReads: async (more) => void reads.push(...more),
    presenterOf: async () => undefined,
  };
  const WORDS: DoorWords = { door: "tool", say: (step) => step.tool ?? `storytree ${step.command}` };

  await toolOf("open").act({ id: form.id }, context, WORDS);
  assert.deepEqual(reads, [{ note: cover.id, found: "shelf", read: "peek" }], "a shelf's covers are peeks");
  const opened = await toolOf("open").act({ id: cover.id }, context, WORDS);
  assert.match(opened.text, /^Decision "Ask for the address once"/);
  assert.deepEqual(reads.at(-1), { note: cover.id, found: "shelf", read: "whole" }, "opened whole, found where it was last shown");

  const decided = await toolOf("write_note").act({ kind: "decision", fields: {}, title: "Check the postcode", text: "Before sending.", links: [], term: undefined, meaning: undefined, front_cover_of: undefined }, context, WORDS);
  assert.match(decided.text, new RegExp(`as a front cover of ${form.id}, the capability you hold`));
  const defined = await toolOf("write_note").act({ kind: "definition", fields: {}, term: "Postcode", meaning: "Where the post goes.", links: [], title: undefined, text: undefined, front_cover_of: undefined }, context, WORDS);
  const term = (defined.data as { id: string }).id;
  assert.deepEqual(((await library.get(term))?.fields as { links?: string[] } | undefined)?.links, [cover.id], "a definition links inside the cover opened last");

  await assert.rejects(toolOf("write_note").act({ kind: "memory", fields: {}, links: [], title: undefined, text: undefined, term: undefined, meaning: undefined, front_cover_of: undefined }, context, WORDS), VerbRefusal);

  const noPlace = { title: undefined, text: undefined, term: undefined, meaning: undefined, front_cover_of: undefined };
  const written = await toolOf("write_note").act({ kind: "sighting", fields: { title: "A retry counted as a pass", description: "Found by the CI harvest" }, links: [], ...noPlace }, context, WORDS);
  assert.equal((await library.get((written.data as { id: string }).id))?.type, "sighting", written.text);
  await library.writeKnowledge("principle", { title: "A retry counted as a pass is a lie", description: "One line", statement: "S", why: "W", howToApply: "H" } as never);
  const sightings = await toolOf("search_notes").act({ query: "retry counted as a pass", limit: undefined, history: false, kinds: ["sighting"], projects: undefined }, context, WORDS);
  assert.match(sightings.text, /A retry counted as a pass\b/, "a sighting is written through the door, and a search narrows to sightings");
  assert.doesNotMatch(sightings.text, /is a lie/, "and finds no principle there");
});

test("6.37 · One field round-trips byte for byte: library read --field and the open tool's field give a record's stored value exactly, and library edit @file writes it back unchanged", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-library-field-"));
  t.after(async () => {
    await removeTemp(folder);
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
  const base = { library, project, session: "curator", folder, writer: { actor: "session:curator" }, claims: async () => [] };
  const context: LibraryVerbContext = { ...base, testedNumbers: async () => ({ tested: [], untested: [] }) };
  const reads: NoteRead[] = [];
  const tools: NoteToolContext = { ...base, notesRead: async () => reads, recordReads: async (more) => void reads.push(...more), presenterOf: async () => undefined };

  const text = "  D1. The owner's call: it isn’t ‘settled’ yet.\r\n\n\tIndented, with \"quotes\" and a trailing space \n\n";
  const decision = await library.recordDecision({ status: "accepted", title: "Exact words", text });
  const read = await verbOf("read").act({ ids: [decision.id], linked: false, field: "text" }, context, WORDS);
  assert.deepEqual([read.text, read.raw], [text, true], "the command line prints the stored value raw");
  const opened = await toolOf("open").act({ id: decision.id, field: "text" }, tools, WORDS);
  assert.equal(opened.text, text, "the open tool gives the same value");
  assert.deepEqual(reads.at(-1), { note: decision.id, found: "id", read: "whole" }, "reading a field reads the artifact");

  const file = path.join(folder, "text.txt");
  writeFileSync(file, read.text);
  const edited = readFileSync(file, "utf8").replace("isn’t", "is not");
  writeFileSync(file, edited);
  await verbOf("edit").act({ "<id>": decision.id, "<fields>": { text: readFileSync(file, "utf8") } }, context, WORDS);
  const back = await verbOf("read").act({ ids: [decision.id], linked: false, field: "text" }, context, WORDS);
  assert.equal(back.text, edited, "the edited file comes back byte for byte");

  await assert.rejects(toolOf("open").act({ id: decision.id, field: "answer" }, tools, WORDS), (error: unknown) => error instanceof VerbRefusal && /"answer".*\btext\b/.test(error.message));
});

test("6.38 · The open tool opens a record of a plugin's kind whole, as library read does, said dormant when no mounted plugin declares it (ADR-1178 D3)", async (t) => {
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
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")! as Verb<VerbInputs, NoteToolContext>;
  const openIn = async (library: typeof withPlugin) => (await open.act({ id: written.id, field: undefined } as never, {
    library, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [],
    notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  }, WORDS)).text;

  const live = await openIn(withPlugin);
  assert.match(live.split("\n")[0]!, /\[voice\.note\]  schema 1$/);
  assert.match(live, /words: park the globe idea/);
  const dormant = await openIn(await storytree.openProject(project));
  assert.match(dormant.split("\n")[0]!, /\[voice\.note\]  schema 1  dormant: its plugin is not mounted on this computer$/);
  assert.match(dormant, /words: park the globe idea/, "read as stored");
});

test("6.38 · The open tool gives a stored record of a story kind no handed story declares the same header as library read: dormant, its story not connected on this computer, read as stored", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const bare = await storytree.openProject(project);
  t.after(useStoryKinds([{ kind: "ledger", version: 1, schema: z.object({ entry: z.string().min(1), settled: z.boolean() }).strict() }]));
  const written = await (await storytree.openProject(project)).createStoryRecord("ledger" as RecordType, { entry: "paid the printer", settled: true } as FieldsOf<RecordType>);
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")! as Verb<VerbInputs, NoteToolContext>;
  const said = (await open.act({ id: written.id, field: undefined } as never, {
    library: bare, project, session: "curator", folder: tmpdir(), writer: { actor: "session:curator" }, claims: async () => [],
    notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  }, WORDS)).text;
  assert.match(said.split("\n")[0]!, /\[ledger\]  schema 1  dormant: its story is not connected on this computer$/);
  assert.doesNotMatch(said, /plugin|mounted/);
  assert.match(said, /entry: paid the printer/, "read as stored");
});

test("6.39 · library exact and the find_text tool list every live record holding a phrase exactly, each with its id, kind, title and the fields that hold it, following the cursor to the end", async (t) => {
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
  const exact = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "exact")!;
  const findText = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "find_text")!;
  const reads: NoteRead[] = [];
  const context: NoteToolContext & LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => reads,
    recordReads: async (more) => void reads.push(...more),
    presenterOf: async () => undefined,
  };

  const link = "README.md#keys";
  const term = await library.defineTerm({ term: "Keys", meaning: `See ${link} for the keys.` });
  const arc = await library.createArc({ title: "Docs", intent: "Move headings", endState: "Links work" });
  const increment = await library.addIncrement({ arc: arc.id, title: `Repoint ${link}`, objective: "Repoint", body: `Every ${link} moves.` });
  await library.defineTerm({ term: "Other case", meaning: "See readme.md#keys." });
  const stories = [];
  for (let n = 0; n < 101; n += 1) stories.push(await library.addStory({ title: `Story ${n} at ${link}` }));
  const every = [term.id, increment.id, ...stories.map((story) => story.id)];

  const listed = await exact.act({ phrase: [link], kind: [], field: [] }, context, WORDS);
  assert.match(listed.text, /^103 records hold "README\.md#keys" exactly:/);
  for (const id of every) assert.ok(listed.text.includes(id), `${id} is listed`);
  assert.match(listed.text, new RegExp(`${term.id}  \\[definition\\]  Keys  \\(meaning\\)`), "a record's line names the field that holds it");
  assert.match(listed.text, new RegExp(`${increment.id}  \\[increment\\]  Repoint README\\.md#keys  \\(body, title\\)`));

  const titled = await exact.act({ phrase: [link], kind: ["increment", "definition"], field: ["title"] }, context, WORDS);
  assert.match(titled.text, /^1 record holds "README\.md#keys" exactly:/);
  assert.ok(titled.text.includes(increment.id) && !titled.text.includes(term.id), "kinds and fields narrow the sweep");
  assert.match((await exact.act({ phrase: ["no such words"], kind: [], field: [] }, context, WORDS)).text, /^No record holds "no such words" exactly\./);
  await assert.rejects(exact.act({ phrase: ["README.md", "#keys"], kind: [], field: [] }, context, WORDS), (error: unknown) => error instanceof VerbRefusal && /one argument/.test(error.message), "a phrase the shell split is refused, not joined");

  const found = await findText.act({ phrase: link, kinds: [], fields: [] }, context, WORDS);
  assert.deepEqual((found.data as { records: { id: string }[] }).records.map((record) => record.id).sort(), [...every].sort(), "the tool follows the cursor too");
  assert.deepEqual((found.data as { records: { id: string; fields: string[] }[] }).records.find((record) => record.id === increment.id)?.fields, ["body", "title"]);
  assert.equal(reads.length, 103, "each record the tool shows is a peek");
  assert.ok(reads.every((read) => read.found === "search" && read.read === "peek"));
});

test("6.40 · library edit and correct_note refuse, naming the newer change and writing nothing, a whole-field write whose record changed since --read <seq>, or, with no --read, whose newest change is another writer's, at any age (friction_90ff039d8cce)", async (t) => {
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
  const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")!;
  const correct = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "correct_note")!;
  const contextOf = (session: string): LibraryVerbContext => ({ library, project, session, folder: tmpdir(), writer: { actor: `session:${session}` }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) });
  const toolContextOf = (session: string): NoteToolContext => ({ ...contextOf(session), notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined });
  const newest = async (id: string) => (await library.history({ id })).at(-1)!.seq;
  const stepsOf = async (id: string) => ((await library.get(id))?.fields as { steps?: string } | undefined)?.steps;

  const routine = { title: "Land a pull request", description: "A routine", statement: "S", trigger: "When green", steps: "1. Push", surfaces: "The box", failureModes: "None" };
  const process = await library.writeKnowledge("process", routine);
  await edit.act({ "<id>": process.id, "<fields>": { steps: "1. Push\n2. Hand over" } }, contextOf("A"), WORDS);
  await edit.act({ "<id>": process.id, "<fields>": { steps: "1. Push\n2. Hand over\n3. Close out" } }, contextOf("A"), WORDS);
  const theirs = await newest(process.id);

  const refused = async (input: Record<string, unknown>, context: LibraryVerbContext | NoteToolContext, verb: typeof edit | typeof correct, id: string) => {
    const before = await newest(id);
    await assert.rejects(verb.act(input as never, context as never, WORDS), (error: unknown) => error instanceof VerbRefusal && error.message.includes(`entry ${before}`) && error.message.includes("session:A"));
    assert.equal(await newest(id), before, "nothing is written");
  };
  await refused({ "<id>": process.id, "<fields>": { steps: "1. Push\n2. Wait" } }, contextOf("B"), edit, process.id);
  await refused({ "<id>": process.id, "<fields>": { steps: "1. Push\n2. Wait" }, read: String(theirs - 1) }, contextOf("B"), edit, process.id);
  assert.equal(await stepsOf(process.id), "1. Push\n2. Hand over\n3. Close out", "A's steps stand");
  await edit.act({ "<id>": process.id, "<fields>": { steps: "1. Push\n2. Hand over\n3. Close out\n4. Debrief" }, read: String(theirs) }, contextOf("B"), WORDS);
  assert.equal(await stepsOf(process.id), "1. Push\n2. Hand over\n3. Close out\n4. Debrief", "re-read and re-applied, it writes");

  const term = await library.defineTerm({ term: "Lane", meaning: "A session the pool starts." });
  await correct.act({ id: term.id, meaning: "A session the pool starts on the box." } as never, toolContextOf("A"), WORDS);
  await refused({ id: term.id, meaning: "A worker." }, toolContextOf("B"), correct, term.id);
  await correct.act({ id: term.id, meaning: "A session the pool starts on the Mint box.", read: String(await newest(term.id)) } as never, toolContextOf("B"), WORDS);
  assert.equal(((await library.get(term.id))?.fields as { meaning?: string } | undefined)?.meaning, "A session the pool starts on the Mint box.");

  await assert.rejects(edit.act({ "<id>": term.id, "<fields>": { meaning: "A worker." }, read: "latest" }, contextOf("B"), WORDS), (error: unknown) => error instanceof VerbRefusal && error.misuse === true, "a --read that is no entry's seq");
  const hoursLater = Date.now() + 6 * 60 * 60 * 1000;
  const lastEntry = (await library.history({ id: term.id })).at(-1)!;
  assert.equal(lastEntry.actor, "session:B");
  await assert.rejects(refuseStaleEdit(library, term.id, { actor: "session:A" }, undefined, hoursLater), (error: unknown) => error instanceof VerbRefusal && error.message.includes(`entry ${lastEntry.seq}`) && error.message.includes("session:B"), "another writer's newest change is refused hours later");
  await refuseStaleEdit(library, term.id, { actor: "session:B" }, undefined, hoursLater);
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  await edit.act({ "<id>": form.id, "<fields>": { description: "Typed here" } }, contextOf("A"), WORDS);
  await edit.act({ "<id>": form.id, "<fields>": { description: "Typed there" } }, contextOf("B"), WORDS);
  assert.equal(((await library.get(form.id))?.fields as { description?: string } | undefined)?.description, "Typed there", "a planned record's edit is held with the entry it read, not refused here");
});

test("6.41 · The open tool opens a contract on an edge whole, as it does a capability's: its title, its statement, the edge and the two capabilities it joins, and its health (increment_fb8e17883110)", async (t) => {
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
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")!;
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [],
    notesRead: async () => [],
    recordReads: async () => undefined,
    presenterOf: async () => undefined,
  };
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Link" });
  const edge = await library.addEdge({ from: link.id, to: form.id });
  const contract = await library.addContract({ edge: edge.id, title: "The link reads the form's address", description: "It reads the address the form saved." });

  const opened = await open.act({ id: contract.id }, context, WORDS);
  assert.match(opened.text, /^Contract "2\.1 · The link reads the form's address"/);
  assert.match(opened.text, /It reads the address the form saved\./);
  assert.match(opened.text, new RegExp(`It sits on the edge ${edge.id}: Capability "${link.fields.title}" \\(${link.id}\\) depends on Capability "${form.fields.title}" \\(${form.id}\\)\\.`));
  assert.match(opened.text, /Health: verified not-checked, reported not-checked\./);
  assert.deepEqual((opened.data as { contract: { edge: unknown } }).contract.edge, { id: edge.id, from: { id: link.id, title: link.fields.title }, to: { id: form.id, title: form.fields.title } });
});

test("6.42 · library search and search_notes give current state unless told: --history (history) brings back superseded decisions and records of a kind that keeps history, --kind (kinds) ranks only the kinds named, a kind that declares a state shows it in the search line, an unknown kind is refused as misuse, and a narrowed decision's line names the decision that narrows it", async (t) => {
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
  const old = await library.recordDecision({ status: "accepted", title: "Mapped is grey", text: "Mapped islands are grey." });
  await library.recordDecision({ status: "accepted", title: "Grey for parked", text: "Parked islands are grey, and mapped ones are not.", supersedes: [old.id], justifications: { [old.id]: "It replaces the earlier rule." } });
  const narrowed = await library.recordDecision({ status: "accepted", title: "Mapped is brown", text: "Mapped islands are brown." });
  const narrowing = await library.recordDecision({ status: "accepted", title: "Explored islands take their health", text: "Only unexplored mapped islands stay brown.", supersedesClauses: [{ decision: narrowed.id }], justifications: { [narrowed.id]: "It replaces part of the earlier rule." } });
  const kept = await fileSlip(library, "Mapped islands are not grey");
  const reads: NoteRead[] = [];
  const context = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => reads, recordReads: async (more: readonly NoteRead[]) => void reads.push(...more), presenterOf: async () => undefined,
  } satisfies LibraryVerbContext & NoteToolContext;
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const search = family.verbs.find((one) => mounted(one.command) && one.command.name === "search") as Verb<VerbInputs, LibraryVerbContext>;
  const searchNotes = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "search_notes") as Verb<VerbInputs, NoteToolContext>;
  const command = async (inputs: object): Promise<string> => (await search.act({ words: ["mapped", "islands"], limit: "20", history: false, kind: [], ...inputs } as never, context, WORDS)).text;
  const tool = async (inputs: object): Promise<{ id: string; narrowedBy?: unknown }[]> =>
    ((await searchNotes.act({ query: "mapped islands", limit: 20, history: false, kinds: [], ...inputs } as never, context, WORDS)).data as { notes: { id: string; narrowedBy?: unknown }[] }).notes;

  const current = await command({});
  assert.ok(current.includes(narrowed.id) && current.includes(narrowing.id), current);
  assert.ok(!current.includes(old.id) && !current.includes(kept.id), "a superseded decision and a record of a history kind are history");
  assert.match(current, new RegExp(`${narrowed.id}  \\[decision\\]  Mapped is brown.*\\(partly superseded by ADR-${String(narrowing.fields.number).padStart(4, "0")}\\)`));
  const all = await command({ history: true });
  assert.ok(all.includes(old.id) && all.includes(kept.id), all);
  const slips = await command({ kind: ["slip"] });
  assert.ok(slips.includes(kept.id) && !slips.includes(narrowed.id), slips);
  assert.match(slips, new RegExp(`${kept.id}  \\[slip: open\\]  Mapped islands are not grey`), "a kind that declares a state shows it beside the kind");
  assert.match(all, new RegExp(`${narrowed.id}  \\[decision\\]  Mapped is brown`), "a kind with no state shows only its kind");
  await assert.rejects(command({ kind: ["question"] }), (error: unknown) => error instanceof VerbRefusal && /question is not a kind a search ranks/.test(error.message));

  assert.deepEqual(new Set((await tool({})).map(({ id }) => id)), new Set([narrowed.id, narrowing.id, (await library.decision(old.id))!.supersededBy[0]]));
  assert.deepEqual((await tool({})).find(({ id }) => id === narrowed.id)?.narrowedBy, [{ id: narrowing.id, number: narrowing.fields.number }]);
  assert.ok((await tool({ history: true })).some(({ id }) => id === kept.id));
  assert.deepEqual((await tool({ kinds: ["slip"] })).map(({ id }) => id), [kept.id]);
});

test("6.43 · The open tool reads a question with an Evidence line naming each record it links by title, after Holding, or as no longer live once retired, and none when it links nothing", async (t) => {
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
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")!;
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [],
    notesRead: async () => [],
    recordReads: async () => undefined,
    presenterOf: async () => undefined,
  };
  const arc = await library.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const research = await library.recordDecision({ status: "accepted", title: "Mailgun's API is the simplest", text: "Measured." });
  const ask = { arc: arc.id, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" };
  const question = await library.raiseQuestion({ ...ask, links: [research.id] });
  const increment = await library.addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "Steps.", heldOn: [question.id] });

  const opened = await open.act({ id: question.id }, context, WORDS);
  assert.match(opened.text, new RegExp(`Holding: ${increment.id}\\nEvidence: Mailgun's API is the simplest \\[${research.id}\\]$`));
  const plain = await library.raiseQuestion(ask);
  assert.doesNotMatch((await open.act({ id: plain.id }, context, WORDS)).text, /Evidence/);
  await library.retire(research.id, "overtaken");
  assert.match((await open.act({ id: question.id }, context, WORDS)).text, new RegExp(`Evidence: ${research.id} \\(no longer live\\)$`), "a link whose record was retired says so");
});

test("6.63 · The open tool given a live increment's id, open or closed, refuses it as an increment, naming `storytree library read <id>`; an id nothing has is still refused as not in the project", async (t) => {
  const { library, context } = await blankNoteWriter(t);
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")!;
  const arc = await library.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const queued = await library.addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "Steps." });
  const closed = await library.addIncrement({ arc: arc.id, title: "Sign-up page", objective: "Build it", body: "Steps." });
  await library.closeIncrement(closed.id, { pr: "#1", disposition: "landed" });
  const refusal = (id: string): Promise<string> => open.act({ id }, context, WORDS).then(
    (answer) => assert.fail(`open answered for ${id}: ${answer.text}`),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, String(error));
      return error.message;
    },
  );

  for (const { id } of [queued, closed]) assert.match(await refusal(id), new RegExp(`${id} is an increment\\b.*\`storytree library read ${id}\``));
  assert.equal(await refusal("increment_000000000000"), `Nothing in project "${library.name}" has the id increment_000000000000.`);
});

test("6.51 · write_note refuses non-empty fields on a decision or definition, naming the direct arguments and writing nothing", async (t) => {
  const { library, write, context } = await blankNoteWriter(t);
  const direct = { links: [], front_cover_of: undefined };

  await assert.rejects(
    write.act({ kind: "decision", fields: { title: "Nested" }, title: "Direct", text: "Passed directly.", term: undefined, meaning: undefined, ...direct }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === "A decision takes title and text directly.",
  );
  await assert.rejects(
    write.act({ kind: "definition", fields: { term: "Nested" }, term: "Direct", meaning: "Passed directly.", title: undefined, text: undefined, ...direct }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === "A definition takes term and meaning directly.",
  );
  assert.deepEqual(await library.list("decision"), [], "no decision was written");
  assert.deepEqual(await library.list("definition"), [], "no definition was written");
});

test("6.52 · write_note refuses links or frontCoverOf nested in fields, requiring direct placement arguments and writing nothing", async (t) => {
  const { library, write, context } = await blankNoteWriter(t);
  const direct = { kind: "principle", title: undefined, text: undefined, term: undefined, meaning: undefined, links: [], front_cover_of: undefined };

  await assert.rejects(
    write.act({ ...direct, fields: { title: "Nested links", links: ["decision_nested"] } }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === "Give links or front_cover_of directly to name the artifact's place.",
  );
  await assert.rejects(
    write.act({ ...direct, fields: { title: "Nested cover", frontCoverOf: "capability_nested" } }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === "Give links or front_cover_of directly to name the artifact's place.",
  );
  assert.deepEqual(await library.list("principle"), [], "no principle was written");
});

test("6.53 · write_note refuses a decision or definition with a required direct argument missing or another kind's direct argument, naming the exact arguments and writing nothing", async (t) => {
  const { library, write, context } = await blankNoteWriter(t);
  const cases = [
    {
      input: { kind: "decision", title: "Missing text", text: undefined, term: undefined, meaning: undefined },
      message: "A decision is written with title and text.",
    },
    {
      input: { kind: "definition", term: "Missing meaning", meaning: undefined, title: undefined, text: undefined },
      message: "A definition is written with term and meaning.",
    },
    {
      input: { kind: "decision", title: "Extra term", text: "A decision's text.", term: "Not a decision argument", meaning: undefined },
      message: "A decision is written with title and text, not term.",
    },
    {
      input: { kind: "definition", term: "Extra title", meaning: "A definition's meaning.", title: "Not a definition argument", text: undefined },
      message: "A definition is written with term and meaning, not title.",
    },
  ] as const;

  for (const one of cases) {
    await assert.rejects(
      write.act({ ...one.input, fields: {}, links: [], front_cover_of: undefined }, context, WORDS),
      (error: unknown) => error instanceof VerbRefusal && error.message === one.message,
      one.message,
    );
  }
  assert.deepEqual(await library.list("decision"), [], "no decision was written");
  assert.deepEqual(await library.list("definition"), [], "no definition was written");
});

test("6.54 · write_note refuses front_cover_of on a definition, saying only a decision can be a front cover and writing nothing", async (t) => {
  const { library, write, context } = await blankNoteWriter(t);

  await assert.rejects(
    write.act({ kind: "definition", fields: {}, term: "Misplaced", meaning: "Not a front cover.", title: undefined, text: undefined, links: [], front_cover_of: "capability_unneeded" }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === "Only a decision can be a front cover.",
  );
  assert.deepEqual(await library.list("definition"), [], "no definition was written");
});

test("6.62 · write_note refuses whole_project on a definition, saying only a decision can be about the whole project and writing nothing", async (t) => {
  const { library, write, context } = await blankNoteWriter(t);
  const { cursor } = await library.changesSince(0);

  await assert.rejects(
    write.act({ kind: "definition", fields: {}, term: "Sweeping", meaning: "Not a decision.", title: undefined, text: undefined, links: [], front_cover_of: undefined, whole_project: true } as never, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === "Only a decision can be about the whole project.",
  );
  assert.deepEqual(await library.list("definition"), [], "no definition was written");
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "no change recorded");
});

test("6.55 · write_note refuses justifications on a definition, saying only a decision carries them and writing nothing", async (t) => {
  const { library, write, context } = await blankNoteWriter(t);

  await assert.rejects(
    write.act({ kind: "definition", fields: {}, term: "Unjustified", meaning: "Not a decision link.", title: undefined, text: undefined, links: [], justifications: { decision_unneeded: "Not allowed here." }, front_cover_of: undefined }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message === "Only a decision carries justifications, of the decisions it links to.",
  );
  assert.deepEqual(await library.list("definition"), [], "no definition was written");
});

test("6.67 · pruning or restoring a link of an id that is not a live decision (missing, retired or another kind of note) is refused naming the project whose library was searched, and no project where the records have no name", async () => {
  await withLibrary(async (library) => {
    const rule = await library.recordDecision({ title: "Queue the mail", text: "Queued.", status: "accepted" });
    const gone = await library.recordDecision({ title: "Send inline", text: "Inline.", status: "accepted" });
    await library.retire(gone.id, "overtaken");
    const term = await library.defineTerm({ term: "Queue", meaning: "Mail waiting to go." });
    const { cursor } = await library.changesSince(0);
    for (const id of ["decision_000000000000", gone.id, term.id]) {
      const refusal = { name: "RangeError", message: `${id} is not a live decision in project "${library.name}"` };
      await assert.rejects(library.pruneLink(id, rule.id, "The queue rule moved."), refusal, "pruneLink");
      await assert.rejects(library.restoreLink(id, rule.id), refusal, "restoreLink");
    }
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
  const unnamed = new Knowledge(new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA));
  const bare = { name: "RangeError", message: "decision_000000000000 is not a live decision" };
  await assert.rejects(unnamed.pruneLink("decision_000000000000", "decision_000000000001", "Moved."), bare);
  await assert.rejects(unnamed.restoreLink("decision_000000000000", "decision_000000000001"), bare);
});

test("6.68 · Opening or correcting an id the library does not hold is refused naming the project searched", async (t) => {
  const { library, context } = await blankNoteWriter(t);
  const storytree = await connect({ url: testServerUrl() });
  const productName = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(productName);
    } finally {
      await storytree.close();
    }
  });
  await library.markFactory();
  await (await storytree.openProject(productName)).recordFactory(library.name);
  const never = "definition_000000000000";
  const answerTo = (name: string, input: Record<string, unknown>) => NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === name)!.act(input as never, context, WORDS).then(
    (answer) => `answered: ${answer.text}`,
    (error: unknown) => (error instanceof VerbRefusal ? error.message : `failed: ${String(error)}`),
  );
  const open = (field?: string, project?: string) => answerTo("open", { id: never, field, project });

  assert.deepEqual(
    {
      open: await open(),
      openField: await open("title"),
      openElsewhere: await open(undefined, productName),
      openFieldElsewhere: await open("title", productName),
      correct: await answerTo("correct_note", { id: never, meaning: "Where it goes." }),
    },
    {
      open: `Nothing in project "${library.name}" has the id ${never}.`,
      openField: `Nothing in project "${library.name}" has the id ${never}.`,
      openElsewhere: `Nothing in project "${productName}" has the id ${never}.`,
      openFieldElsewhere: `Nothing in project "${productName}" has the id ${never}.`,
      correct: `There is no artifact ${never} in project "${library.name}".`,
    },
  );
});
