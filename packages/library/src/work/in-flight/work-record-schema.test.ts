import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { SCHEMA_VERSIONS } from "../../project/index.js";
import { SchemaError, type FieldsOf } from "../../records/index.js";
import { BACKENDS, schemaError, untyped } from "../../records/rules/testing/schema-library.js";
import { withCountedProject } from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";

const MINIMAL: FieldsOf<"arc"> = { title: "Launch v1", intent: "Ship sign-up", endState: "Visitors can sign up" };
const FULL: FieldsOf<"arc"> = { title: "Launch v1", description: "The first public release", stories: ["story-1", "story-2"], intent: "Ship sign-up", endState: "Visitors can sign up", parked: true };
const EMPTIEST: FieldsOf<"arc"> = { title: "A", description: "", stories: [], intent: "I", endState: "E" };

function pick(fields: Record<string, unknown>, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.filter((name) => Object.hasOwn(fields, name)).map((name) => [name, fields[name]]));
}

for (const backend of BACKENDS) describe(backend.label, () => {
  test("3.1 saving an arc missing a required field, or with stories that are not a list of text, is refused naming the field, and nothing is written", () => withLibrary(backend, async ({ records, transactions }) => {
    for (const field of Object.keys(MINIMAL)) {
      const { [field]: _missing, ...rest } = MINIMAL as Record<string, unknown>;
      await assert.rejects(records.create("arc", untyped(rest)), schemaError("arc", [field], `arc: missing required field "${field}"`));
    }
    for (const stories of ["story-1", ["story-1", 2]]) {
      await assert.rejects(records.create("arc", untyped({ ...MINIMAL, stories })), schemaError("arc", ["stories"]));
    }
    await assert.rejects(records.create("arc", untyped({ ...MINIMAL, stories: "story-1" })), (error) => error instanceof SchemaError && isDeepStrictEqual(error.lists, ["stories"]));
    await assert.rejects(records.create("arc", untyped({ ...MINIMAL, stories: ["story-1", 2] })), (error) => error instanceof SchemaError && isDeepStrictEqual(error.lists, []));
    assert.deepEqual(await transactions.history(), [], "none of them wrote anything");
  }));

  test("3.2 an unknown field on an arc is refused and named", () => withLibrary(backend, async ({ records, transactions }) => {
    await assert.rejects(records.create("arc", untyped({ ...FULL, extra: "?" })), schemaError("arc", ["extra"], 'arc: unknown field "extra"'));
    assert.deepEqual(await transactions.history(), [], "nothing was written");
  }));

  test("3.4 every stored arc carries its schema version", () => withLibrary(backend, async ({ records, transactions }) => {
    assert.ok(Number.isSafeInteger(SCHEMA_VERSIONS.arc) && SCHEMA_VERSIONS.arc >= 1);
    assert.deepEqual(await records.list("arc"), [], "no arc is listed before one is stored");
    const created = [];
    for (const fields of [MINIMAL, FULL, EMPTIEST]) {
      const record = await records.create("arc", fields, { actor: "agent-a" });
      assert.deepEqual(record, { id: record.id, type: "arc", version: SCHEMA_VERSIONS.arc, fields, createdAt: record.createdAt, updatedAt: record.createdAt }, "a new arc, stamped with its type's version");
      assert.match(record.id, /^arc_[0-9a-f]{12}$/);
      assert.deepEqual(await transactions.get(record.id), record);
      assert.deepEqual(await records.get(record.id), record);
      created.push(record);
    }
    assert.equal(new Set(created.map((record) => record.id)).size, created.length, "every generated id is different");
    assert.deepEqual(
      (await transactions.history()).map(({ action, record, actor }) => ({ action, record, actor })),
      created.map((record) => ({ action: "created", record, actor: "agent-a" })),
    );
    const listed = await records.list("arc");
    assert.deepEqual(listed, await transactions.list("arc"), 'list("arc") is the stored arc records');
    assert.deepEqual(listed.map((record) => record.version), created.map(() => SCHEMA_VERSIONS.arc));
  }));

  test("3.5 a story stamped with a version newer than this code knows does not stop arcs being listed: with no arc stored the list is empty", () => withLibrary(backend, async ({ records, transactions }) => {
    await transactions.save({ id: "story-future", type: "story", version: SCHEMA_VERSIONS.story + 1, fields: { title: "From the future", audience: "everyone" } });
    assert.deepEqual(await records.list("arc"), []);
  }));

  test("3.29 a NUL character or a lone UTF-16 surrogate in an arc's stories is refused and named, so both backends agree", () => withLibrary(backend, async ({ records, transactions }) => {
    for (const [text, what] of [["Visitor\u0000can sign up", /NUL/], ["Visitor can sign up \uD83C", /surrogate/], ["\uDF32 Visitor can sign up", /surrogate/], ["Visitor \uDF32\uD83C can sign up", /surrogate/]] as const) {
      await assert.rejects(records.create("arc", { ...MINIMAL, stories: ["story-1", text] }), (error: unknown) => {
        schemaError("arc", ["stories"])(error);
        assert.match((error as Error).message, what, "the message says what the field holds that cannot be stored");
        return true;
      });
    }
    assert.deepEqual(await transactions.history(), [], "no history entry was written");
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
