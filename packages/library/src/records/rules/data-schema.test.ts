import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { SCHEMA_VERSIONS } from "../../project/index.js";
import { type RecordEnvelope } from "../store/index.js";
import { NewerSchemaError, SchemaError, type FieldsOf, type RecordType } from "./index.js";
import { BACKENDS, type Library, MINIMAL, schemaError, unknownType, untyped, type TableType } from "./testing/schema-library.js";

const FULL: { readonly [T in TableType]: FieldsOf<T> } = {
  arc: { title: "Launch v1", description: "The first public release", stories: ["story-1", "story-2"], intent: "Ship sign-up", endState: "Visitors can sign up", parked: true },
  story: { title: "Visitor can sign up", description: "By email, with a confirmation link" },
  capability: {
    title: "Email form",
    story: "story-1",
    description: "The form and its checks",
    dependsOn: ["capability-0"],
    proposed: false,
  },
  contract: { title: "Rejects a bad email", capability: "capability-1", description: "An address with no @ is refused" },
  health: { node: "contract-1", column: "verified", state: "failing", by: "storytree", note: "2 of 3 cases fail" },
  decision: { title: "Use Mailgun", text: "Its API is the simplest", links: ["story-1"], status: "proposed", number: 7, supersedes: [], loadBearing: true },
  definition: { term: "arc", meaning: "An initiative that grows stories", links: [] },
};

const EMPTIEST: { readonly [T in TableType]: FieldsOf<T> } = {
  arc: { title: "A", description: "", stories: [], intent: "I", endState: "E" },
  story: { title: "S", description: "" },
  capability: { title: "C", story: "", description: "", dependsOn: [""], proposed: false },
  contract: { title: "K", capability: "", description: "" },
  health: { node: "", column: "verified", state: "passing", by: "", note: "" },
  decision: { title: "D", text: "T", links: [], status: "accepted" },
  definition: { term: "X", meaning: "Y", links: [""] },
};

const TYPES = Object.keys(MINIMAL) as TableType[];

function newerVersion(id: string, type: RecordType, version: number): (error: unknown) => true {
  return (error) => {
    const knownVersion = SCHEMA_VERSIONS[type] ?? 1;
    assert.ok(error instanceof NewerSchemaError, `expected a NewerSchemaError, got: ${String(error)}`);
    assert.deepEqual(
      { id: error.id, type: error.type, version: error.version, knownVersion: error.knownVersion },
      { id, type, version, knownVersion },
    );
    assert.match(error.message, /newer/, `the message says the version is newer: ${error.message}`);
    for (const part of [JSON.stringify(id), type, `version ${version}`, `version ${knownVersion}`]) {
      assert.ok(error.message.includes(part), `the message names ${part}: ${error.message}`);
    }
    assert.match(error.message, /git pull/);
    assert.match(error.message, /pnpm install/);
    assert.match(error.message, /restart the MCP server from a current worktree/);
    assert.match(error.message, /The running code(?: is \d+ commits? behind locally fetched origin\/main|'s distance from locally fetched origin\/main is unknown)\./);
    return true;
  };
}

for (const backend of BACKENDS) {
  const contract = (number: string, title: string, body: (library: Library) => Promise<void>): void => {
    test(`${number} [${backend.label}] ${title}`, async () => {
      const library = await backend.open();
      try {
        await body(library);
      } finally {
        await library.cleanup();
      }
    });
  };

  contract("3.1", "saving a story with no title is refused, the error names title, and nothing is written", async ({ records, transactions }) => {
    const untitled = { description: "By email, with a confirmation link" };
    const attempts = [
      () => records.create("story", untyped(untitled), { id: "story-1" }),
      () => records.create("story", untyped({ title: undefined, ...untitled }), { id: "story-1" }),
      () => records.create("story", untyped(untitled)),
    ];
    for (const attempt of attempts) {
      await assert.rejects(attempt(), schemaError("story", ["title"], 'story: missing required field "title"'));
    }
    assert.equal(await transactions.get("story-1"), null, "no record was saved");
    assert.deepEqual(await transactions.list("story"), [], "not under a generated id either");
    assert.deepEqual(await transactions.history(), [], "no history entry was written");

    for (const type of TYPES) {
      for (const field of Object.keys(MINIMAL[type])) {
        const { [field]: _missing, ...rest } = MINIMAL[type] as Record<string, unknown>;
        await assert.rejects(
          records.create(type, untyped(rest)),
          schemaError(type, [field], `${type}: missing required field "${field}"`),
        );
      }
    }
    const badlyFilled: [RecordType, Record<string, unknown>, string][] = [
      ["story", { title: "" }, "title"],
      ["story", { title: 42 }, "title"],
      ["story", { title: null }, "title"],
      ["story", { title: ["Visitor can sign up"] }, "title"],
      ["story", { ...MINIMAL.story, description: 7 }, "description"],
      ["arc", { ...MINIMAL.arc, stories: "story-1" }, "stories"],
      ["arc", { ...MINIMAL.arc, stories: ["story-1", 2] }, "stories"],
      ["capability", { ...MINIMAL.capability, story: ["story-1"] }, "story"],
      ["capability", { ...MINIMAL.capability, dependsOn: [null] }, "dependsOn"],
      ["contract", { ...MINIMAL.contract, capability: 5 }, "capability"],
      ["health", { ...MINIMAL.health, column: "guessed" }, "column"],
      ["health", { ...MINIMAL.health, state: "passed" }, "state"],
      ["health", { ...MINIMAL.health, state: "Passing" }, "state"],
      ["health", { ...MINIMAL.health, by: 1 }, "by"],
      ["health", { ...MINIMAL.health, note: false }, "note"],
      ["decision", { ...MINIMAL.decision, text: "" }, "text"],
      ["definition", { ...MINIMAL.definition, term: "" }, "term"],
      ["definition", { ...MINIMAL.definition, meaning: { text: "An initiative" } }, "meaning"],
    ];
    for (const [type, fields, field] of badlyFilled) {
      await assert.rejects(records.create(type, untyped(fields)), schemaError(type, [field]));
    }
    await assert.rejects(records.create("arc", untyped({ ...MINIMAL.arc, stories: "story-1" })), (error) => error instanceof SchemaError && isDeepStrictEqual(error.lists, ["stories"]));
    await assert.rejects(records.create("arc", untyped({ ...MINIMAL.arc, stories: ["story-1", 2] })), (error) => error instanceof SchemaError && isDeepStrictEqual(error.lists, []));
    assert.deepEqual(await transactions.history(), [], "none of them wrote anything");

    const saved = await records.create("story", { title: "Visitor can sign up", ...untitled }, { id: "story-1" });
    assert.deepEqual(saved.fields, { title: "Visitor can sign up", description: "By email, with a confirmation link" });
    assert.deepEqual(await transactions.get("story-1"), saved);
  });

  contract("3.2", "an unknown field (for example titel) is refused and named", async ({ records, transactions }) => {
    await assert.rejects(
      records.create("story", untyped({ title: "Visitor can sign up", titel: "Visitor can sign up" }), { id: "story-1" }),
      schemaError("story", ["titel"], 'story: unknown field "titel"'),
    );
    await assert.rejects(
      records.create("story", untyped({ titel: "Visitor can sign up" })),
      schemaError("story", ["title", "titel"]),
    );
    await assert.rejects(
      records.create("story", untyped({ ...MINIMAL.story, titel: "?", status: "open", Title: "?" })),
      schemaError("story", ["titel", "status", "Title"]),
    );
    await assert.rejects(records.create("story", untyped({ ...MINIMAL.story, story: "story-0" })), schemaError("story", ["story"]));
    for (const type of TYPES) {
      await assert.rejects(
        records.create(type, untyped({ ...FULL[type], extra: "?" })),
        schemaError(type, ["extra"], `${type}: unknown field "extra"`),
      );
    }
    for (const field of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      const fields: Record<string, unknown> = { ...MINIMAL.story };
      Object.defineProperty(fields, field, { value: "?", enumerable: true, configurable: true, writable: true });
      await assert.rejects(records.create("story", untyped(fields)), schemaError("story", [field]));
    }
    assert.deepEqual(await transactions.history(), [], "none of them wrote anything");

    const story = await records.create("story", MINIMAL.story, { id: "story-1" });
    const before = await transactions.history();
    await assert.rejects(
      records.edit("story-1", untyped({ titel: "Visitor signs up" })),
      schemaError("story", ["titel"], 'story: unknown field "titel"'),
    );
    assert.deepEqual(await transactions.get("story-1"), story, "the record is unchanged");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");
  });

  contract("3.3", "an unknown type is refused a create and a list while no record of it is stored; a stored record of an undeclared kind reads by id as stored, marked dormant, lists empty and is refused an edit", async ({ records, transactions }) => {
    const unknownTypes = [
      "widget",
      "note",
      "Story",
      "STORY",
      "stories",
      " story",
      "story ",
      "",
      "toString",
      "constructor",
      "__proto__",
      "hasOwnProperty",
    ];
    for (const type of unknownTypes) {
      await assert.rejects(
        records.create(untyped(type), untyped({ title: "Visitor can sign up" }), { id: "record-1" }),
        unknownType(type),
      );
      await assert.rejects(records.list(untyped(type)), unknownType(type));
    }
    assert.equal(await transactions.get("record-1"), null, "no record was saved");
    assert.deepEqual(await transactions.history(), [], "no history entry was written");

    const widget = await transactions.save({ id: "widget-1", type: "widget", fields: { title: "From elsewhere" } });
    assert.deepEqual(await records.get("widget-1"), { ...widget, dormant: true }, "read by id as stored, marked dormant");
    assert.deepEqual(await records.list(untyped("widget")), [], "a stored undeclared kind lists empty");
    const before = await transactions.history();
    await assert.rejects(records.edit("widget-1", { title: "Changed" }), unknownType("widget", "widget-1"));
    assert.deepEqual(await transactions.get("widget-1"), widget, "the record is unchanged");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");

    for (const type of TYPES) assert.deepEqual(await records.list(type), [], `list("${type}")`);
  });

  contract("3.4", "every stored record carries its schema version (1 today)", async ({ records, transactions }) => {
    for (const type of TYPES) assert.ok(Number.isSafeInteger(SCHEMA_VERSIONS[type]) && SCHEMA_VERSIONS[type] >= 1, type);

    const created: RecordEnvelope[] = [];
    for (const type of TYPES) {
      for (const fields of [MINIMAL[type], FULL[type], EMPTIEST[type]]) {
        const record = await records.create(type, fields, { actor: "agent-a" });
        assert.deepEqual(
          record,
          { id: record.id, type, version: SCHEMA_VERSIONS[type], fields, createdAt: record.createdAt, updatedAt: record.createdAt },
          `a new ${type}, stamped with its type's version`,
        );
        assert.match(record.id, new RegExp(`^${type}_[0-9a-f]{12}$`), "a generated id: the type, _, and 12 lowercase hex digits");
        assert.deepEqual(await transactions.get(record.id), record);
        assert.deepEqual(await records.get(record.id), record);
        created.push(record);
      }
    }
    assert.equal(new Set(created.map((record) => record.id)).size, created.length, "every generated id is different");
    assert.deepEqual(
      (await transactions.history()).map(({ action, record, actor }) => ({ action, record, actor })),
      created.map((record) => ({ action: "created", record, actor: "agent-a" })),
    );
    for (const type of TYPES) {
      const listed = await records.list(type);
      assert.deepEqual(listed, await transactions.list(type), `list("${type}") is the stored ${type} records`);
      assert.deepEqual(listed.map((record) => record.version), [1, 1, 1].fill(SCHEMA_VERSIONS[type]));
    }

    const story = await records.create("story", MINIMAL.story, { id: "story-given" });
    assert.equal(story.id, "story-given");
    const edited = await records.edit("story-given", { description: "By email" }, { actor: "agent-b" });
    assert.ok(edited);
    assert.deepEqual(edited, {
      ...story,
      fields: { title: "Visitor can sign up", description: "By email" },
      updatedAt: edited.updatedAt,
    });
    assert.deepEqual(await transactions.get("story-given"), edited);
    assert.equal(await records.retire("story-given", "merged into another story", { actor: "agent-c" }), undefined);
    assert.equal(await records.get("story-given"), null);
    assert.equal(await transactions.get("story-given"), null);
    const trail = await records.history({ id: "story-given" });
    assert.deepEqual(trail, await transactions.history({ id: "story-given" }));
    assert.deepEqual(
      trail.map(({ action, record, actor, reason }) => ({ action, version: record.version, actor, reason })),
      [
        { action: "created", version: 2, actor: undefined, reason: undefined },
        { action: "updated", version: 2, actor: "agent-b", reason: undefined },
        { action: "retired", version: 2, actor: "agent-c", reason: "merged into another story" },
      ],
    );
    const since = trail[0]?.seq ?? assert.fail("no history for story-given");
    assert.deepEqual(await records.history({ since }), trail.slice(1));
    assert.deepEqual(await records.history(), await transactions.history());
  });

  contract("3.5", "reading a record stamped with a version newer than this code knows is refused, saying so, never guessed at", async ({ records, transactions }) => {
    const today = await records.create("story", MINIMAL.story, { id: "story-today" });
    const futureVersion = SCHEMA_VERSIONS.story + 1;
    const future = await transactions.save({
      id: "story-future",
      type: "story",
      version: futureVersion,
      fields: { title: "From the future", audience: "everyone" },
    });
    const lookalike = await transactions.save({
      id: "definition-future",
      type: "definition",
      version: 7,
      fields: { term: "Future", meaning: "Fits version 1 exactly" },
    });

    await assert.rejects(records.get("story-future"), newerVersion("story-future", "story", futureVersion));
    await assert.rejects(records.get("definition-future"), newerVersion("definition-future", "definition", 7));
    await assert.rejects(records.list("story"), newerVersion("story-future", "story", futureVersion));
    await assert.rejects(records.list("definition"), newerVersion("definition-future", "definition", 7));
    await assert.rejects(records.select("story", ["title"]), newerVersion("story-future", "story", futureVersion));

    const before = await transactions.history();
    await assert.rejects(records.edit("definition-future", { meaning: "Rewritten" }), newerVersion("definition-future", "definition", 7));
    await assert.rejects(records.edit("story-future", { title: "Rewritten" }), newerVersion("story-future", "story", futureVersion));
    assert.deepEqual(await transactions.get("definition-future"), lookalike, "the record is unchanged");
    assert.deepEqual(await transactions.get("story-future"), future, "the record is unchanged");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");

    assert.deepEqual(await records.get("story-today"), today);
    assert.deepEqual(await records.list("arc"), []);
    await records.retire("story-future", "written by a newer storytree");
    assert.deepEqual(await records.list("story"), [today]);
  });

  contract("3.6", "an edit that would leave the record invalid is refused, and nothing is written", async ({ records, transactions }) => {
    const story = await records.create("story", FULL.story, { id: "story-1" });
    const capability = await records.create("capability", FULL.capability, { id: "capability-1" });
    const health = await records.create("health", FULL.health, { id: "health-1" });
    const before = await transactions.history();

    const refused: [id: string, type: RecordType, edit: Record<string, unknown>, fields: string[], message?: string][] = [
      ["story-1", "story", { title: "" }, ["title"]],
      ["story-1", "story", { title: undefined }, ["title"], 'story: missing required field "title"'],
      ["story-1", "story", { title: 42 }, ["title"]],
      ["story-1", "story", { description: null }, ["description"]],
      ["story-1", "story", { title: "", description: 7 }, ["title", "description"]],
      ["capability-1", "capability", { story: undefined }, ["story"]],
      ["capability-1", "capability", { dependsOn: "capability-0" }, ["dependsOn"]],
      ["health-1", "health", { state: "green" }, ["state"]],
      ["health-1", "health", { column: undefined, node: undefined }, ["column", "node"]],
    ];
    for (const [id, type, edit, fields, message] of refused) {
      await assert.rejects(records.edit(id, untyped(edit)), schemaError(type, fields, message));
    }
    assert.deepEqual(await transactions.get("story-1"), story, "no record change");
    assert.deepEqual(await transactions.get("capability-1"), capability, "no record change");
    assert.deepEqual(await transactions.get("health-1"), health, "no record change");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");

    const edited = await records.edit("story-1", { description: "By email or phone" });
    assert.deepEqual(edited?.fields, { title: "Visitor can sign up", description: "By email or phone" });
    const trimmed = await records.edit("story-1", { description: undefined });
    assert.deepEqual(trimmed?.fields, { title: "Visitor can sign up" });
    assert.deepEqual(await transactions.get("story-1"), trimmed);
    const history = await transactions.history();
    assert.equal(await records.edit("story-missing", { title: "Visitor can sign up" }), null);
    assert.equal(await transactions.get("story-missing"), null);
    assert.deepEqual(await transactions.history(), history);
  });

  contract("3.28", "an edit adding a list entry of the wrong shape, or adding to a field the type does not have, is refused naming the field, with nothing written", async ({ records, transactions }) => {
    const decision = await records.create("decision", FULL.decision, { id: "decision-1" });
    const before = await transactions.history();

    const refused: [add: Record<string, unknown[]>, field: string][] = [
      [{ supersedes: [42] }, "supersedes"],
      [{ supersedesClauses: [{ clauses: ["D1"] }] }, "supersedesClauses"],
      [{ supersedesClauses: [{ decision: "decision-2", clauses: ["one"], extra: true }] }, "supersedesClauses"],
      [{ links: ["story\u0000two"] }, "links"],
      [{ lnks: ["story-2"] }, "lnks"],
      [{ links: ["story-2"], lnks: ["story-3"] }, "lnks"],
    ];
    for (const [add, field] of refused) {
      await assert.rejects(records.edit("decision-1", {}, { add }), (error: unknown) => {
        assert.ok(error instanceof SchemaError, `expected a SchemaError, got: ${String(error)}`);
        assert.deepEqual([...new Set(error.fields)], [field], `the field at fault: ${error.message}`);
        assert.ok(error.message.startsWith("decision: ") && error.message.includes(JSON.stringify(field)), `the message names ${field}: ${error.message}`);
        return true;
      }, `adding ${JSON.stringify(add)} is refused`);
    }
    assert.deepEqual(await transactions.get("decision-1"), decision, "no record change");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");

    const added = await records.edit("decision-1", {}, { add: { links: ["story-2"] } });
    assert.deepEqual(added?.fields, { ...FULL.decision, links: ["story-1", "story-2"] }, "an entry of the right shape is written");
  });

  contract("robustness", "a NUL character or a lone UTF-16 surrogate in any field is refused and named, so both backends agree", async ({ records, transactions }) => {
    const unstorable: [text: string, what: RegExp][] = [
      ["Visitor\u0000can sign up", /NUL/],
      ["Visitor can sign up \uD83C", /surrogate/],
      ["\uDF32 Visitor can sign up", /surrogate/],
      ["Visitor \uDF32\uD83C can sign up", /surrogate/],
    ];
    const story = await records.create("story", MINIMAL.story, { id: "story-1" });
    const before = await transactions.history();
    for (const [text, what] of unstorable) {
      const attempts: [type: RecordType, field: string, attempt: () => Promise<unknown>][] = [
        ["story", "title", () => records.create("story", { title: text })],
        ["story", "description", () => records.create("story", { ...MINIMAL.story, description: text })],
        ["health", "node", () => records.create("health", { ...MINIMAL.health, node: text })],
        ["definition", "meaning", () => records.create("definition", { ...MINIMAL.definition, meaning: text })],
        ["arc", "stories", () => records.create("arc", { ...MINIMAL.arc, stories: ["story-1", text] })],
        ["story", "description", () => records.edit("story-1", { description: text })],
      ];
      for (const [type, field, attempt] of attempts) {
        await assert.rejects(attempt(), (error: unknown) => {
          schemaError(type, [field])(error);
          assert.match((error as Error).message, what, "the message says what the field holds that cannot be stored");
          return true;
        });
      }
    }
    assert.deepEqual(await transactions.get("story-1"), story, "no record change");
    assert.deepEqual(await transactions.history(), before, "no history entry was written");

    const title = "\u{1F332} grows ퟿ \u0001 \u{10FFFF} ü";
    const saved = await records.create("story", { title, description: "\t\n" }, { id: "story-2" });
    assert.equal(saved.fields.title, title);
    assert.deepEqual(await records.get("story-2"), saved);
    assert.deepEqual(await transactions.get("story-2"), saved);
  });
}
