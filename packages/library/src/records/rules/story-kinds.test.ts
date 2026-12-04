// Capability 3 · Check records
import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { connect } from "../../project/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { useStoryKinds, type StoryRecordKind } from "../../index.js";
import type { FieldsOf, RecordType } from "./index.js";

const TALLY: StoryRecordKind = {
  kind: "tally",
  version: 1,
  schema: z.object({ count: z.number().int() }).strict(),
};

test("3.24 · a story kind is refused, naming it and why, when its name is a core kind's or <plugin>.<kind>, its version is not a whole number from 1, or another handed story kind has its name with a different declaration; the same declaration handed twice is taken once", async (t) => {
  assert.throws(() => useStoryKinds([{ ...TALLY, kind: "decision" }]), /"decision".*core/);
  assert.throws(() => useStoryKinds([{ ...TALLY, kind: "voice.note" }]), /"voice\.note".*<plugin>\.<kind>/);
  for (const version of [0, -1, 1.5]) {
    assert.throws(() => useStoryKinds([{ ...TALLY, version }]), /"tally".*whole number from 1/, `version ${version}`);
  }

  t.after(useStoryKinds([TALLY, TALLY]));
  t.after(useStoryKinds([TALLY]));
  assert.throws(() => useStoryKinds([{ ...TALLY, schema: z.object({ total: z.number() }).strict() }]), /"tally".*different/);
  assert.throws(() => useStoryKinds([{ ...TALLY, version: 2, upgrades: [{ from: 1, name: "count-becomes-total", up: ({ count }) => ({ total: count }) }] }]), /"tally".*different/);

  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const project = await storytree.openProject(name);
    const written = await project.records.create("tally" as RecordType, { count: 3 } as FieldsOf<RecordType>);
    assert.deepEqual([written.type, written.version, written.fields], ["tally", 1, { count: 3 }], "the declaration taken is the first, at its version and schema");
    await assert.rejects(project.records.create("tally" as RecordType, { total: 3 } as FieldsOf<RecordType>), { name: "SchemaError" }, "the refused declaration's schema was not taken");
    await assert.rejects(project.records.create("decision" as RecordType, { count: 3 } as FieldsOf<RecordType>), { name: "SchemaError" }, "the core kind keeps its own schema");
    assert.deepEqual((await project.records.list("tally" as RecordType)).map((each) => each.id), [written.id]);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
