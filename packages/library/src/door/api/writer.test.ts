import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { HealthRecord, WorkModel } from "../../map/index.js";
import { Knowledge } from "../../knowledge/index.js";
import { connect as connectProject, LIBRARY_SCHEMA } from "../../project/index.js";
import { MemoryTransactions, SchemaRecords } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";

for (const backend of ["memory", "postgres", "public postgres"] as const) {
  test(`2.10 / 7.6 [${backend}] every write keeps its optional writer in history`, async () => {
    const name = uniqueProjectName();
    const server = backend === "memory" ? undefined : await connectProject({ url: testServerUrl() });
    const api = backend === "public postgres" ? await connect({ url: testServerUrl() }) : undefined;
    try {
      const project = await server?.openProject(name);
      const records = project?.records ?? new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
      const lib = await api?.openProject(name);
      const reader = lib ?? records;
      const work: Pick<Library, "addStory" | "editStory" | "addCapability" | "editCapability" | "addContract" | "editContract"> = lib ?? project?.work ?? new WorkModel(records);
      const retire = (id: string, reason: string, options: { actor?: string }) => lib?.retire(id, reason, options) ?? records.retire(id, reason, options);
      const knowledge: Pick<Library, "recordDecision" | "defineTerm" | "writeKnowledge" | "editNote" | "composeStatement"> = lib ?? project?.knowledge ?? new Knowledge(records);
      const health = lib ?? project?.health ?? new HealthRecord(records, new WorkModel(records));

      for (const actor of ["person:Sam", "session:agent-42", undefined]) {
        const options = actor === undefined ? {} : { actor };
        const before = (await reader.history()).at(-1)?.seq ?? 0;
        const story = await work.addStory({ title: "Sign up" }, options);
        await work.editStory(story.id, { description: "Visitors join." }, options);
        const capability = await work.addCapability({ title: "Email form", story: story.id }, options);
        await work.editCapability(capability.id, { description: "Enter an email." }, options);
        const contract = await work.addContract({ title: "Reject a bad email", capability: capability.id }, options);
        await work.editContract(contract.id, { title: "Reject an email without @" }, options);
        const decision = await knowledge.recordDecision({ title: "Mailgun", text: "Simple API", status: "accepted" }, options);
        await knowledge.composeStatement(decision.id, "We send via Mailgun.", options);
        const note = await knowledge.defineTerm({ term: "Delivery", meaning: "Verify the domain" }, options);
        await knowledge.editNote(note.id, { meaning: "Verify the sending domain" }, options);
        await knowledge.defineTerm({ term: "Sender", meaning: "The sending domain" }, options);
        await knowledge.writeKnowledge("principle", { title: "Keep it simple", description: "One mailer", statement: "Use one mailer", why: "Less setup", howToApply: "Reuse it" }, options);
        await health.reportHealth(contract.id, "failing", options);
        await health.reportHealth(contract.id, "passing", options);
        await health.recordVerified(contract.id, "passing", options);
        await retire(note.id, "Folded into the decision", options);

        const entries = await reader.history({ since: before });
        assert.equal(entries.length, 16, "one history entry for each write");
        for (const entry of entries) {
          assert.equal(entry.actor, actor, `${entry.type} ${entry.action} by ${actor}`);
          assert.equal(Object.hasOwn(entry, "actor"), actor !== undefined, "an omitted writer stays absent");
          assert.equal(Object.hasOwn(entry.record.fields, "actor"), false, "the writer is metadata, not a record field");
        }
        assert.equal(entries.at(-1)?.reason, "Folded into the decision");

        await assert.rejects(work.editStory(story.id, { title: "" }, options));
        assert.equal(await work.editStory("missing", { title: "Missing" }, options), null);
        await retire(note.id, "Already retired", options);
        assert.deepEqual(await reader.history({ since: before }), entries);

        await health.reportHealth(contract.id, "failing", { by: "test-runner", actor: "session:scribe" });
        const report = (await reader.history()).at(-1)!;
        assert.equal(report.actor, "session:scribe");
        assert.equal(report.record.fields.by, "test-runner");
      }
    } finally {
      await api?.close();
      await server?.close();
      if (server !== undefined) await dropTestDatabases([`storytree_${name}`]);
    }
  });
}
