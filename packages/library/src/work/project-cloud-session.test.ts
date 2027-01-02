import assert from "node:assert/strict";
import { test } from "node:test";

import { withCloudAccount } from "../testing/cloud-account.js";

test("28.29 · The cloud sessions' account writes, edits and retires through storytree's own writes the work kinds a pool lane writes", async () => {
  await withCloudAccount(async ({ owner, cloud, cloudSql, role }) => {
    for (const [id, type] of [
      ["arc-overflow", "arc"], ["increment-overflow", "increment"], ["question-overflow", "question"], ["fyi-overflow", "fyi"],
    ] as const) {
      await cloud.transactions.save({ id, type, fields: { title: `A ${type}` } });
      assert.equal((await cloud.transactions.edit({ id, fields: { title: `The ${type}` } }))?.fields.title, `The ${type}`, type);
    }

    await cloud.transactions.retire({ id: "increment-overflow", reason: "overtaken" });
    assert.equal(await owner.transactions.get("increment-overflow"), null);
    assert.deepEqual((await owner.transactions.history({ id: "increment-overflow" })).map((entry) => entry.action), ["created", "updated", "retired"]);

    assert.deepEqual((await cloudSql("SELECT DISTINCT recorded_by FROM record_event WHERE record_id = 'arc-overflow'")).rows, [{ recorded_by: role }],
      "each history entry carries the cloud account");
  });
});
