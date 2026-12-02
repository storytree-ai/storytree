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
  version: 1,
  schema: z.object({ entry: z.string().min(1), settled: z.boolean() }).strict(),
};

const ledger = "ledger" as RecordType;

test("1.44 · with no story kind handed, a project opens and writes its core kinds, and a stored record of a kind no handed story declares reads dormant, as stored, in no list, refused a create and an edit; handed again, it reads live and listed", async (t) => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const bare = await storytree.openProject(name);
    const story = await bare.work.addStory({ title: "Keep the books" });
    assert.deepEqual((await bare.records.list("story")).map((each) => each.id), [story.id], "the core kinds work alone");

    const stored = await bare.transactions.save({ id: "ledger_000000000001", type: "ledger", version: 1, fields: { entry: "paid the printer", settled: true } });
    const read = await bare.records.get(stored.id);
    assert.deepEqual([read?.id, read?.type, read?.version, read?.fields, read?.dormant], [stored.id, "ledger", 1, { entry: "paid the printer", settled: true }, true], "read by id as stored, marked dormant");
    assert.deepEqual(await bare.records.list(ledger), [], "and is in no list");
    await assert.rejects(bare.records.create(ledger, { entry: "another", settled: false } as FieldsOf<RecordType>), { name: "UnknownTypeError" });
    await assert.rejects(bare.records.edit(stored.id, { settled: false } as never), { name: "UnknownTypeError" });
    assert.deepEqual(await bare.transactions.get(stored.id), stored, "kept intact");
    await bare.close();

    t.after(useStoryKinds([LEDGER]));
    const again = await storytree.openProject(name);
    const live = await again.records.get(stored.id);
    assert.deepEqual([live?.id, live?.type, live?.version, live?.fields, live?.dormant], [stored.id, "ledger", 1, { entry: "paid the printer", settled: true }, undefined], "handed again, it reads as before, not dormant");
    assert.deepEqual((await again.records.list(ledger)).map((each) => each.id), [stored.id]);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
