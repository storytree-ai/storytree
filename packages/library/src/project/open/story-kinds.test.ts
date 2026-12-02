// Capability 1 · Opening a project
import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { useStoryKinds, type StoryRecordKind } from "../../index.js";
import { connect } from "../index.js";
import type { FieldsOf, RecordType } from "../../records/index.js";

const LEDGER: StoryRecordKind = {
  kind: "ledger",
  version: 2,
  schema: z.object({ entry: z.string().min(1), settled: z.boolean() }).strict(),
  upgrades: [{ from: 1, name: "line-becomes-entry", reads: ["line"], up: ({ line, ...rest }) => ({ ...rest, entry: line, settled: false }) }],
};

const ledger = "ledger" as RecordType;
const fields = (value: Record<string, unknown>) => value as FieldsOf<RecordType>;

test("1.43 · a story kind handed with useStoryKinds is written, read and listed under its own name by a project opened afterwards and by its factory reached from it, a write outside its schema is refused, and a record stored on its older version reads upgraded by its steps", async (t) => {
  t.after(useStoryKinds([LEDGER]));
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  const storytree = await connect({ url: testServerUrl() });
  try {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    await before.close();

    const opened = await storytree.openProject(product);
    const written = await opened.records.create(ledger, fields({ entry: "paid the printer", settled: true }));
    assert.match(written.id, /^ledger_[0-9a-f]{12}$/);
    assert.deepEqual([written.type, written.version, written.fields], ["ledger", 2, { entry: "paid the printer", settled: true }]);
    const read = await opened.records.get(written.id);
    assert.deepEqual([read?.type, read?.version, read?.fields, read?.dormant], ["ledger", 2, { entry: "paid the printer", settled: true }, undefined], "read back live, not dormant");
    assert.deepEqual((await opened.records.list(ledger)).map((each) => each.id), [written.id]);
    await assert.rejects(opened.records.create(ledger, fields({ entry: "", settled: true })), { name: "SchemaError" });

    await opened.transactions.save({ id: "ledger_000000000001", type: "ledger", version: 1, fields: { line: "owed the bakery" } });
    const older = await opened.records.get("ledger_000000000001");
    assert.deepEqual([older?.version, older?.fields], [2, { entry: "owed the bakery", settled: false }], "an older record reads upgraded by its steps");
    assert.deepEqual((await opened.records.list(ledger)).map((each) => each.id).sort(), ["ledger_000000000001", written.id].sort());

    const theirs = await opened.reach(factory);
    const there = await theirs.records.create(ledger, fields({ entry: "bought paper", settled: false }));
    assert.deepEqual((await theirs.records.list(ledger)).map((each) => [each.id, each.fields]), [[there.id, { entry: "bought paper", settled: false }]], "the reached factory writes and lists it too");
    assert.deepEqual((await made.records.get(there.id))?.fields, { entry: "bought paper", settled: false });
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${factory}`, `storytree_${product}`]);
    }
  }
});
