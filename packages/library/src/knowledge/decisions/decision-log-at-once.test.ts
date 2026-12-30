import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord } from "../../records/index.js";
import { amid } from "../../work/in-flight/testing/amid.js";
import { memory, postgres } from "../../work/in-flight/testing/pending-changes.js";
import { Knowledge } from "../index.js";

for (const backend of [memory, postgres]) {
  test(`31.39 [${backend.label}] moving stored narrows onto supersedesClauses keeps an entry another library instance adds to the same decision's supersedesClauses at the same moment`, async () => {
    const library = await backend.open();
    try {
      const { records } = library;
      const knowledge = new Knowledge(records);
      const accepted = (title: string, text: string) => knowledge.recordDecision({ status: "accepted", title, text });
      const queue = await accepted("Mail by queue", "D1. Queue. D2. Retry.");
      const sender = await accepted("One sender", "D1. One sender address.");
      const log = await accepted("Mail is logged", "D1. Log.");
      const narrowing = await records.create("decision", {
        status: "accepted", title: "Receipts through SES",
        text: `D1. This narrows ADR-${String(queue.fields.number).padStart(4, "0")} D2.`,
        narrows: [queue.id], supersedesClauses: [{ decision: sender.id }],
      });

      await amid(library, narrowing.id, (_, one) => new Knowledge(one.records).moveNarrowsToClauses(), [
        (_, two) =>
          two.records.inOneWrite(async () => {
            const held = (await two.records.get(narrowing.id)) as SchemaRecord<"decision">;
            await two.records.edit(narrowing.id, { supersedesClauses: [...(held.fields.supersedesClauses ?? []), { decision: log.id, clauses: ["D1"] }] });
          }),
      ]);

      const after = ((await records.get(narrowing.id)) as SchemaRecord<"decision">).fields;
      const byTarget = (one: { decision: string }, two: { decision: string }): number => one.decision.localeCompare(two.decision);
      assert.deepEqual(
        [...(after.supersedesClauses ?? [])].sort(byTarget),
        [{ decision: queue.id, clauses: ["D2"] }, { decision: sender.id }, { decision: log.id, clauses: ["D1"] }].sort(byTarget),
      );
      assert.equal(after.narrows, undefined, "the narrows was moved");
    } finally {
      await library.cleanup();
    }
  });
}
