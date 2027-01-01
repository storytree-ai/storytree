import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { useStoryKinds, type ClosingStep, type StoryRecordKind } from "../../index.js";
import { connect } from "../index.js";
import type { RecordType } from "../../records/index.js";
import { handedClosingSteps } from "../../work/in-flight/closing-steps.js";

const schema = z.object({ entry: z.string().min(1) }).strict();
const FIRST: StoryRecordKind = { kind: "undofirst", version: 1, schema };
const SECOND: StoryRecordKind = { kind: "undosecond", version: 1, schema };

test("1.46 · useStoryKinds returns an undo that takes back exactly the closing steps that call handed, while steps handed earlier stay registered", () => {
  const before = handedClosingSteps();
  const first: ClosingStep = { step: "increment closed", remedies: "principle" };
  const second: ClosingStep = { step: "increment closed", remedies: "story" };
  const undoFirst = useStoryKinds([first]);
  try {
    const undoSecond = useStoryKinds([second]);
    try {
      assert.deepEqual(handedClosingSteps(), [...before, first, second]);
    } finally {
      undoSecond();
    }
    assert.deepEqual(handedClosingSteps(), [...before, first], "the second call's step is gone and the earlier one remains");
  } finally {
    undoFirst();
  }
  assert.deepEqual(handedClosingSteps(), before, "the first call's step is gone too, with the steps before both restored");
});

test("1.46 · useStoryKinds returns an undo that takes back exactly the kinds that call handed, so a project opened after it reads their stored records dormant again while the kinds handed before it stay live", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const undoFirst = useStoryKinds([FIRST]);
  try {
    const undoSecond = useStoryKinds([SECOND]);
    try {
      const writing = await storytree.openProject(name);
      await writing.transactions.save({ id: "undofirst_000000000001", type: "undofirst", version: 1, fields: { entry: "kept" } });
      await writing.transactions.save({ id: "undosecond_00000000001", type: "undosecond", version: 1, fields: { entry: "taken back" } });
      await writing.close();
    } finally {
      undoSecond();
    }

    const after = await storytree.openProject(name);
    const first = await after.records.get("undofirst_000000000001");
    assert.deepEqual([first?.type, first?.fields, first?.dormant], ["undofirst", { entry: "kept" }, undefined], "the earlier kind stays live");
    assert.deepEqual((await after.records.list("undofirst" as RecordType)).map((each) => each.id), ["undofirst_000000000001"], "and listed");
    const second = await after.records.get("undosecond_00000000001");
    assert.deepEqual([second?.type, second?.fields, second?.dormant], ["undosecond", { entry: "taken back" }, true], "the undone kind reads dormant, as stored");
    assert.deepEqual(await after.records.list("undosecond" as RecordType), [], "and is in no list");
  } finally {
    undoFirst();
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
