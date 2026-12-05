import assert from "node:assert/strict";
import { test } from "node:test";

import { LIBRARY_SCHEMA } from "../project/index.js";
import { MemoryTransactions, SchemaRecords } from "../records/index.js";
import { WorkInFlight } from "../work/index.js";
import { HealthRecord, WorkModel } from "./index.js";

test("37.1 · Through the map's entry, a plan written with the plan's model reads back as one tree of its capabilities and contracts, each with the health recorded for it, and a contract no run judged reads not verified (not-checked)", async () => {
  const records = new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
  const work = new WorkModel(records);
  const health = new HealthRecord(records, work, new WorkInFlight(records));
  const story = await work.addStory({ title: "Visitor can sign up" });
  const form = await work.addCapability({ title: "Email form", story: story.id });
  const rejects = await work.addContract({ title: "Rejects a bad email", capability: form.id });
  const plus = await work.addContract({ title: "Accepts a plus address", capability: form.id });
  const confirm = await work.addCapability({ title: "Confirmation link", story: story.id });
  const sends = await work.addContract({ title: "Sends the link once", capability: confirm.id });
  await health.recordVerified(rejects.id, "passing", { by: "a local test run" });
  await health.recordVerified(plus.id, "failing", { by: "a local test run" });

  const tree = await health.annotate();

  assert.equal(tree.stories.length, 1, "one story");
  const [annotated] = tree.stories;
  assert.equal(annotated!.id, story.id);
  const byFirst = (a: readonly unknown[], b: readonly unknown[]) => String(a[0]).localeCompare(String(b[0]));
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  assert.deepEqual(
    annotated!.capabilities
      .map((capability) => ({
        id: capability.id,
        contracts: capability.contracts
          .map(({ id, title, health: { verified } }) => [id, title.replace(/^\d+\.\d+ · /, ""), verified.state])
          .sort(byFirst),
      }))
      .sort(byId),
    [
      { id: form.id, contracts: [[rejects.id, "Rejects a bad email", "passing"], [plus.id, "Accepts a plus address", "failing"]].sort(byFirst) },
      { id: confirm.id, contracts: [[sends.id, "Sends the link once", "not-checked"]] },
    ].sort(byId),
  );
});
