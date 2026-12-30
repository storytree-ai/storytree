import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { z } from "zod";

import { pluginSchema, RECORD_SCHEMAS, SCHEMA_VERSIONS } from "../../project/index.js";
import { withCountedProject } from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";
import { MissingUpgradeError, SchemaError, SchemaRecords, type FieldsOf, type LibrarySchema, type PluginRecordKind, type RecordType } from "./index.js";
import { BACKENDS, MINIMAL, schemaError, unknownType, untyped } from "./testing/schema-library.js";

function pick(fields: Record<string, unknown>, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.filter((name) => Object.hasOwn(fields, name)).map((name) => [name, fields[name]]));
}

const STORY_V2: LibrarySchema = {
  versions: { ...SCHEMA_VERSIONS, story: SCHEMA_VERSIONS.story + 1 },
  schemas: { ...RECORD_SCHEMAS, story: z.object({ name: z.string().min(1), summary: z.string() }).strict() },
  upgrades: [
    {
      type: "story",
      from: SCHEMA_VERSIONS.story,
      name: "title-becomes-name",
      reads: ["title", "description"],
      up: ({ title, description, ...rest }) => ({ ...rest, name: title, summary: description ?? "" }),
    },
  ],
};

const STORY_V3: LibrarySchema = {
  versions: { ...SCHEMA_VERSIONS, story: SCHEMA_VERSIONS.story + 2 },
  schemas: { ...RECORD_SCHEMAS, story: z.object({ name: z.string().min(1), about: z.string() }).strict() },
  upgrades: [
    { type: "story", from: SCHEMA_VERSIONS.story + 1, name: "summary-becomes-about", reads: ["summary"], up: ({ summary, ...rest }) => ({ ...rest, about: summary }) },
    ...STORY_V2.upgrades,
  ],
};

const VOICE_NOTE: PluginRecordKind = {
  kind: "voice.note",
  version: 1,
  writers: ["storytree_voice"],
  fields: { type: "object", properties: { text: { type: "string", minLength: 1 }, heard: { type: "boolean" } }, required: ["text"], additionalProperties: false },
};

const VOICE_NOTE_V2: PluginRecordKind = {
  ...VOICE_NOTE,
  version: 2,
  fields: {
    type: "object",
    properties: { words: { type: "string", minLength: 1 }, heard: { type: "boolean" }, channel: { type: "string" } },
    required: ["words", "channel"],
    additionalProperties: false,
  },
  upgrades: [{ from: 1, name: "text-becomes-words", rename: { text: "words" }, set: { channel: "voice" } }],
};

function plugin(kind: string): RecordType {
  return kind as RecordType;
}

function missingUpgrade(id: string, type: RecordType, from: number, knownVersion: number): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof MissingUpgradeError, `expected a MissingUpgradeError, got: ${String(error)}`);
    assert.deepEqual(
      { id: error.id, type: error.type, from: error.from, knownVersion: error.knownVersion },
      { id, type, from, knownVersion },
    );
    for (const part of [JSON.stringify(id), `version ${from} to ${from + 1}`]) {
      assert.ok(error.message.includes(part), `the message names ${part}: ${error.message}`);
    }
    return true;
  };
}

for (const backend of BACKENDS) describe(backend.label, () => {
  test("3.7 a record written on an older version of its type is read upgraded to the current one, step by step", () => withLibrary(backend, async ({ records, transactions }) => {
    const signUp = await transactions.save({ id: "story-1", type: "story", version: SCHEMA_VERSIONS.story, fields: { title: "Visitor can sign up" } });
    const pay = await transactions.save({ id: "story-2", type: "story", version: SCHEMA_VERSIONS.story, fields: { title: "Visitor can pay", description: "By card" } });
    const before = await transactions.history();

    const later = new SchemaRecords(transactions, STORY_V2);
    assert.deepEqual(await later.get("story-1"), { ...signUp, version: SCHEMA_VERSIONS.story + 1, fields: { name: "Visitor can sign up", summary: "" } });
    assert.deepEqual(await later.list("story"), [
      { ...signUp, version: SCHEMA_VERSIONS.story + 1, fields: { name: "Visitor can sign up", summary: "" } },
      { ...pay, version: SCHEMA_VERSIONS.story + 1, fields: { name: "Visitor can pay", summary: "By card" } },
    ]);

    const muchLater = new SchemaRecords(transactions, STORY_V3);
    assert.deepEqual((await muchLater.get("story-2"))?.fields, { name: "Visitor can pay", about: "By card" });

    assert.deepEqual(await later.select("story", ["summary"] as never), [
      { ...signUp, version: SCHEMA_VERSIONS.story + 1, fields: { summary: "" } },
      { ...pay, version: SCHEMA_VERSIONS.story + 1, fields: { summary: "By card" } },
    ]);
    const unnamed = new SchemaRecords(transactions, { ...STORY_V2, upgrades: STORY_V2.upgrades.map(({ reads: _reads, ...step }) => step) });
    assert.deepEqual(await unnamed.select("story", ["summary"] as never), [
      { ...signUp, version: SCHEMA_VERSIONS.story + 1, fields: { summary: "" } },
      { ...pay, version: SCHEMA_VERSIONS.story + 1, fields: { summary: "By card" } },
    ]);
    assert.deepEqual(await records.select("story", ["title"], { ids: [pay.id] }), [{ ...pay, fields: { title: "Visitor can pay" } }]);

    assert.deepEqual(await transactions.get("story-1"), signUp);
    assert.deepEqual(await transactions.history(), before, "no history entry was written");
  }));

  test("3.7 a story stored with its retired risk reading reads upgraded without it, keeping its guardrails and leaving storage and history unchanged", () => withLibrary(backend, async ({ records, transactions }) => {
    const stored = await transactions.save({
      id: "story-risk",
      type: "story",
      version: 1,
      fields: {
        title: "Visitor can sign up",
        risk: {
          depth: { value: 2, read: "2026-10-23", reason: "writes records" },
          radius: { value: 3, downstream: 11, audience: "invited", users: 5, read: "2026-10-23", reason: "11 stories depend on it" },
        },
        guardrails: [{ check: "a model drives the real app through the change", trigger: "change" }],
      },
    });
    const before = await transactions.history();
    assert.deepEqual(await records.get(stored.id), {
      ...stored,
      version: 2,
      fields: { title: "Visitor can sign up", guardrails: [{ check: "a model drives the real app through the change", trigger: "change" }] },
    });
    assert.deepEqual(await transactions.get(stored.id), stored, "the stored record keeps its old version and reading");
    assert.deepEqual(await transactions.history(), before, "history is never upgraded");
  }));

  test("3.7 an increment stored with its retired risk line reads upgraded without it, keeping its escape and leaving storage and history unchanged", () => withLibrary(backend, async ({ records, transactions }) => {
    const stored = await transactions.save({
      id: "increment-risk",
      type: "increment",
      version: 3,
      fields: {
        arc: "arc-1",
        title: "Remove stored risk",
        objective: "Stored records carry no risk readings",
        body: "Drop the retired readings.",
        status: "active",
        risk: { tier: "high", rating: 8, depth: 3, radius: 2, flags: ["destructive schema"], stories: ["story-1"], read: "2026-10-23" },
        escape: { causedBy: "#4", commit: "415afe5", story: "story-1" },
      },
    });
    const before = await transactions.history();
    assert.deepEqual(await records.get(stored.id), {
      ...stored,
      version: 4,
      fields: {
        arc: "arc-1",
        title: "Remove stored risk",
        objective: "Stored records carry no risk readings",
        body: "Drop the retired readings.",
        status: "active",
        escape: { causedBy: "#4", commit: "415afe5", story: "story-1" },
      },
    });
    assert.deepEqual(await transactions.get(stored.id), stored, "the stored record keeps its old version and line");
    assert.deepEqual(await transactions.history(), before, "history is never upgraded");
  }));

  test("3.8 editing an older record merges onto its upgraded fields and stores it on the current version, in place", () => withLibrary(backend, async ({ transactions }) => {
    const written = await transactions.save({ id: "story-1", type: "story", version: SCHEMA_VERSIONS.story, fields: { title: "Visitor can sign up", description: "With email" } });
    const later = new SchemaRecords(transactions, STORY_V2);

    const expected = { version: SCHEMA_VERSIONS.story + 1, fields: { name: "Visitor can sign up", summary: "With email or phone" } };
    const edited = await later.edit("story-1", untyped({ summary: "With email or phone" }), { actor: "agent-a" });
    assert.deepEqual({ version: edited?.version, fields: edited?.fields }, expected);
    const stored = await transactions.get("story-1");
    assert.deepEqual({ version: stored?.version, fields: stored?.fields }, expected, "stored upgraded, in place");
    assert.equal(stored?.createdAt, written.createdAt, "the same record, not a new one");
    const last = (await transactions.history({ id: "story-1" })).at(-1);
    assert.deepEqual({ action: last?.action, record: last?.record }, { action: "updated", record: stored });

    const other = await transactions.save({ id: "story-2", type: "story", version: SCHEMA_VERSIONS.story, fields: { title: "Visitor can pay" } });
    const before = await transactions.history();
    await assert.rejects(later.edit("story-2", untyped({ summary: undefined })), schemaError("story", ["summary"]));
    assert.deepEqual(await transactions.get("story-2"), other, "still on version 1, unchanged");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");
  }));

  test("3.9 an older record with no upgrade step to the current version is refused, naming the missing step", () => withLibrary(backend, async ({ transactions }) => {
    const written = await transactions.save({ id: "story-1", type: "story", version: SCHEMA_VERSIONS.story, fields: MINIMAL.story });
    const before = await transactions.history();
    const stepless = new SchemaRecords(transactions, { ...STORY_V2, upgrades: [] });

    await assert.rejects(stepless.get("story-1"), missingUpgrade("story-1", "story", SCHEMA_VERSIONS.story, SCHEMA_VERSIONS.story + 1));
    await assert.rejects(stepless.list("story"), missingUpgrade("story-1", "story", SCHEMA_VERSIONS.story, SCHEMA_VERSIONS.story + 1));
    await assert.rejects(stepless.edit("story-1", untyped({ summary: "Anything" })), missingUpgrade("story-1", "story", SCHEMA_VERSIONS.story, SCHEMA_VERSIONS.story + 1));
    assert.deepEqual(await transactions.get("story-1"), written, "the record is unchanged");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");
  }));

  test("4.57 a story and a capability carry their prose as text, read back whole and in order; one written without it reads as before", () => withLibrary(backend, async ({ records }) => {
    const prose = "An opening paragraph.\n\n- **A list item,** wrapped\n  onto a second line.\n\n## A closing section\n\nIts body.";
    await records.create("story", MINIMAL.story, { id: "story-old" });
    await records.create("story", { ...MINIMAL.story, text: prose }, { id: "story-1" });
    await records.create("capability", { ...MINIMAL.capability, text: prose }, { id: "capability-1" });

    const textOf = async (id: string) => ((await records.get(id))?.fields as { text?: string } | undefined)?.text;
    assert.equal(await textOf("story-1"), prose);
    assert.equal(await textOf("capability-1"), prose);
    assert.deepEqual((await records.get("story-old"))?.fields, MINIMAL.story, "a story written before stories carried text reads as it was");
    await records.edit("story-old", { text: "Added later." });
    assert.equal(await textOf("story-old"), "Added later.");
  }));

  test("4.59 a contract belongs to exactly one capability or one edge: naming both or neither is refused, naming the field, with nothing written; an edge is a from and a to capability with an optional description", () => withLibrary(backend, async ({ records, transactions }) => {
    const edge = await records.create("edge", { from: "capability-1", to: "capability-0", description: "Reads the saved form" }, { id: "edge-1" });
    assert.deepEqual(edge.fields, { from: "capability-1", to: "capability-0", description: "Reads the saved form" });
    const onEdge = await records.create("contract", { title: "1.4 · The form's fields arrive whole", edge: "edge-1" }, { id: "contract-edge" });
    assert.deepEqual((await records.get(onEdge.id))?.fields, { title: "1.4 · The form's fields arrive whole", edge: "edge-1" }, "an edge's contract reads back naming its edge");

    const before = await transactions.history();
    await assert.rejects(records.create("contract", untyped({ title: "Both", capability: "capability-1", edge: "edge-1" })), schemaError("contract", ["edge"]));
    await assert.rejects(records.create("contract", untyped({ title: "Neither" })), schemaError("contract", ["capability"], 'contract: missing required field "capability"'));
    await assert.rejects(records.edit("contract-edge", { capability: "capability-1" }), schemaError("contract", ["edge"]), "an edit leaving it on both is refused too");
    await assert.rejects(records.create("edge", untyped({ from: "capability-1" })), schemaError("edge", ["to"]));
    await assert.rejects(records.create("edge", untyped({ from: "capability-1", to: "capability-0", contracts: [] })), schemaError("edge", ["contracts"]));
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.60 a contract's proof can name observability as proof with its freshness and the watcher that records its readings; one without them, or another proof carrying them, is refused", () => withLibrary(backend, async ({ records, transactions }) => {
    const observed = { by: "observability-as-proof", reason: "Only the laptop and the box together show it.", freshness: "2d", watcher: "the Mint box's activity watcher" } as const;
    const saved = await records.create("contract", { title: "2.5 · Two machines' lines read back in order", capability: "capability-1", proof: observed }, { id: "contract-observed" });
    assert.deepEqual((await records.get(saved.id))?.fields, { title: "2.5 · Two machines' lines read back in order", capability: "capability-1", proof: observed });
    await records.edit("contract-observed", { proof: { ...observed, freshness: "36h" } });
    assert.equal(((await records.get(saved.id))?.fields as { proof: { freshness: string } }).proof.freshness, "36h", "hours as well as days");

    const before = await transactions.history();
    const { freshness: _freshness, ...unfresh } = observed;
    const { watcher: _watcher, ...unwatched } = observed;
    for (const proof of [unfresh, unwatched, { ...observed, freshness: "2 days" }, { ...observed, freshness: "0d" }, { by: "test-criterion", reason: "A test reads it.", freshness: "2d" }]) {
      await assert.rejects(records.create("contract", untyped({ title: "1.1 · Refused", capability: "capability-1", proof })), (error) => error instanceof SchemaError && error.fields.some((field) => field.startsWith("proof")), JSON.stringify(proof));
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("3.23 a decision's justification of a link is at most two lines of at most 200 characters each: two lines read back as written, three lines, a 201-character line or a blank one are refused naming justifications, with nothing written", () => withLibrary(backend, async ({ records, transactions }) => {
    const target = await records.create("decision", MINIMAL.decision, { id: "decision-target" });
    const twoLines = "Follow it for the queue's retry rule.\nLinked because this decision sends through that queue.";
    const saved = await records.create("decision", { ...MINIMAL.decision, title: "Retry twice", links: [target.id], justifications: { [target.id]: twoLines } } as FieldsOf<"decision">, { id: "decision-linking" });
    assert.deepEqual((saved.fields as { justifications?: unknown }).justifications, { [target.id]: twoLines });
    const longest = "x".repeat(200);
    await records.edit("decision-linking", { justifications: { [target.id]: `${longest}\n${longest}` } } as never);
    assert.deepEqual(((await records.get("decision-linking"))?.fields as { justifications?: unknown }).justifications, { [target.id]: `${longest}\n${longest}` }, "two lines of 200 characters are the most it holds");

    const before = await transactions.history();
    for (const justification of ["One.\nTwo.\nThree.", "x".repeat(201), `Short.\n${"x".repeat(201)}`, "", "   "]) {
      await assert.rejects(
        records.create("decision", untyped({ ...MINIMAL.decision, title: "Refused", links: [target.id], justifications: { [target.id]: justification } })),
        (error) => error instanceof SchemaError && error.type === "decision" && error.fields.some((field) => field.startsWith("justifications")),
        JSON.stringify(justification),
      );
    }
    await assert.rejects(records.edit("decision-linking", { justifications: { [target.id]: "One.\nTwo.\nThree." } } as never), (error) => error instanceof SchemaError && error.fields.some((field) => field.startsWith("justifications")), "an edit to three lines is refused too");
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.58 a story or capability carries its own guardrails, each a check and the change or release that triggers it; a value out of range is refused and named, and one written without them reads as before", () => withLibrary(backend, async ({ records, transactions }) => {
    const guardrails: { check: string; trigger: "change" | "release" }[] = [
      { check: "a model drives the real app through the change", trigger: "change" },
      { check: "a fresh-install sweep", trigger: "release" },
    ];
    await records.create("story", MINIMAL.story, { id: "story-old" });
    await records.create("story", { ...MINIMAL.story, guardrails }, { id: "story-1" });
    await records.create("capability", { ...MINIMAL.capability, guardrails: guardrails.slice(0, 1) }, { id: "capability-1" });
    assert.deepEqual((await records.get("story-1"))?.fields, { ...MINIMAL.story, guardrails });
    assert.deepEqual((await records.get("capability-1"))?.fields, { ...MINIMAL.capability, guardrails: guardrails.slice(0, 1) });
    assert.deepEqual((await records.get("story-old"))?.fields, MINIMAL.story, "a story written before guardrails reads as it was");

    const before = await transactions.history();
    const refused: [Record<string, unknown>, string][] = [
      [{ guardrails: [{ check: "a sweep", trigger: "nightly" }] }, "guardrails"],
      [{ guardrails: [{ check: "", trigger: "change" }] }, "guardrails"],
    ];
    for (const [fields, field] of refused) {
      await assert.rejects(records.edit("story-1", untyped(fields)), schemaError("story", [field]), JSON.stringify(fields));
    }
    await assert.rejects(records.edit("capability-1", untyped({ guardrails: [{ check: "a sweep" }] })), schemaError("capability", ["guardrails"]));
    assert.deepEqual(await transactions.history(), before, "nothing refused was written");
  }));
  test("3.15 a kind a plugin declares, `<plugin>.<kind>` with its fields' shape as JSON Schema, is written and read back like a core kind, and read upgraded by the steps its plugin declares as data", () => withLibrary(backend, async ({ transactions }) => {
    const voice = new SchemaRecords(transactions, pluginSchema([VOICE_NOTE]));
    const note = await voice.create(plugin("voice.note"), untyped({ text: "Call the bank", heard: false }));
    assert.match(note.id, /^voice\.note_[0-9a-f]{12}$/);
    assert.deepEqual({ type: note.type, version: note.version, fields: note.fields }, { type: "voice.note", version: 1, fields: { text: "Call the bank", heard: false } });
    assert.deepEqual(await voice.get(note.id), note);
    assert.deepEqual(await voice.list(plugin("voice.note")), [note]);
    const heard = await voice.edit(note.id, untyped({ heard: true }));
    assert.deepEqual(heard?.fields, { text: "Call the bank", heard: true });
    const story = await voice.create("story", MINIMAL.story, { id: "story-1" });
    assert.deepEqual(await voice.get("story-1"), story);

    const later = new SchemaRecords(transactions, pluginSchema([VOICE_NOTE_V2]));
    assert.deepEqual((await later.get(note.id))?.fields, { words: "Call the bank", heard: true, channel: "voice" });
    assert.equal((await transactions.get(note.id))?.version, 1, "reading changes nothing stored");

    assert.throws(() => pluginSchema([{ ...VOICE_NOTE, kind: "note" }]), /"note" is not named <plugin>\.<kind>/);
    assert.throws(() => pluginSchema([VOICE_NOTE, VOICE_NOTE]), /"voice\.note" is declared twice/);
    assert.throws(() => pluginSchema([{ ...VOICE_NOTE, fields: { type: "string" } }]), /"voice\.note"'s fields must be a JSON Schema of type "object"/);
  }));

  test("3.16 a dotted kind no loaded plugin declared is refused on write, and nothing is written", () => withLibrary(backend, async ({ records, transactions }) => {
    const before = await transactions.history();
    await assert.rejects(records.create(plugin("voice.note"), untyped({ text: "Call the bank" })), unknownType("voice.note"));
    const voice = new SchemaRecords(transactions, pluginSchema([VOICE_NOTE]));
    await assert.rejects(voice.create(plugin("voice.memo"), untyped({ text: "Call the bank" })), unknownType("voice.memo"));
    assert.deepEqual(await transactions.history(), before, "nothing refused was written");
  }));

  test("3.17 a write that breaks the shape its plugin declared is refused, naming each field at fault, and nothing is written", () => withLibrary(backend, async ({ transactions }) => {
    const voice = new SchemaRecords(transactions, pluginSchema([VOICE_NOTE]));
    const note = await voice.create(plugin("voice.note"), untyped({ text: "Call the bank" }), { id: "voice.note_1" });
    const before = await transactions.history();
    await assert.rejects(voice.create(plugin("voice.note"), untyped({ heard: true })), schemaError("voice.note", ["text"]));
    await assert.rejects(voice.create(plugin("voice.note"), untyped({ text: "Hi", txt: "Hi" })), schemaError("voice.note", ["txt"]));
    await assert.rejects(voice.create(plugin("voice.note"), untyped({ text: 7 })), schemaError("voice.note", ["text"]));
    await assert.rejects(voice.edit(note.id, untyped({ text: "" })), schemaError("voice.note", ["text"]));
    assert.deepEqual(await transactions.get(note.id), note);
    assert.deepEqual(await transactions.history(), before, "nothing refused was written");
  }));

  test("3.18 a plugin kind no loaded plugin declares reads dormant: kept intact and readable by id, hidden from lists, refused an edit; declared again, its records read as before", () => withLibrary(backend, async ({ records, transactions }) => {
    const voice = new SchemaRecords(transactions, pluginSchema([VOICE_NOTE]));
    const note = await voice.create(plugin("voice.note"), untyped({ text: "Call the bank" }), { id: "voice.note_1" });

    assert.deepEqual(await records.get(note.id), { ...note, dormant: true });
    assert.deepEqual(await records.list(plugin("voice.note")), []);
    assert.deepEqual(await records.select(plugin("voice.note"), untyped(["text"])), []);
    const before = await transactions.history();
    await assert.rejects(records.edit(note.id, untyped({ text: "Call the bank today" })), unknownType("voice.note", note.id));
    assert.deepEqual(await transactions.get(note.id), note, "kept intact");
    assert.deepEqual(await transactions.history(), before, "nothing refused was written");

    const again = new SchemaRecords(transactions, pluginSchema([VOICE_NOTE]));
    assert.deepEqual(await again.get(note.id), note);
    assert.deepEqual(await again.list(plugin("voice.note")), [note]);
  }));
});

test("3.20 · a projected read of records stored on an older version of their type comes back as the same fields of them upgraded, and takes no more bytes than of the same records stored on the current one", async () => {
  await withCountedProject(async ({ records, transactions }, received) => {
    const body = "b".repeat(4000);
    const currentVersion = String(SCHEMA_VERSIONS.increment);
    const stored: Record<string, Record<string, unknown>> = {
      1: { status: "ready", touches: ["capability_a", "story_b"] },
      2: { status: "active", touches: ["capability_a", "story_b"] },
      [currentVersion]: { status: "active", capabilities: ["capability_a"], links: ["story_b"] },
    };
    for (const [version, fields] of Object.entries(stored)) {
      for (let index = 0; index < 40; index++) {
        await transactions.save({ id: `increment-v${version}-${String(index).padStart(2, "0")}`, type: "increment", version: Number(version), fields: { arc: "arc_1", title: "Work", body, ...fields } });
      }
    }
    const fields = ["arc", "status", "capabilities", "links"] as const;
    const measure = async (version: string) => {
      const ids = Array.from({ length: 40 }, (_, index) => `increment-v${version}-${String(index).padStart(2, "0")}`);
      const before = received();
      const selected = await records.select("increment", fields, { ids });
      const bytes = received() - before;
      const upgraded = (await records.list("increment", { ids })).map((record) => ({ ...record, fields: pick(record.fields, fields) }));
      assert.deepEqual(selected, upgraded, `version ${version}'s selection is its upgraded records' fields`);
      return bytes;
    };
    await measure(currentVersion);
    const current = await measure(currentVersion);
    for (const version of ["1", "2"].filter((version) => version !== currentVersion)) {
      const bytes = await measure(version);
      assert.ok(bytes <= current, `version ${version}'s records took ${bytes} bytes, the current version's ${current}`);
    }
  });
});
