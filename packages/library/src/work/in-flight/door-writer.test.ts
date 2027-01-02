import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { WorkModel } from "../../map/index.js";
import { Knowledge } from "../../knowledge/index.js";
import { connect as connectProject, LIBRARY_SCHEMA } from "../../project/index.js";
import { MemoryTransactions, SchemaRecords } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { flightOn, WorkInFlight } from "../index.js";

for (const backend of ["memory", "postgres", "public postgres"] as const) {
  test(`2.10 / 7.6 [${backend}] every work write keeps its optional writer in history`, async () => {
    const name = uniqueProjectName();
    const server = backend === "memory" ? undefined : await connectProject({ url: testServerUrl() });
    const api = backend === "public postgres" ? await connect({ url: testServerUrl() }) : undefined;
    try {
      const project = await server?.openProject(name);
      const records = project?.records ?? new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
      const lib = await api?.openProject(name);
      const reader = lib ?? records;
      const work: Pick<Library, "addStory" | "addCapability"> = lib ?? project?.work ?? new WorkModel(records);
      const flight: Pick<Library, "createArc" | "editArc" | "addIncrement" | "advanceIncrement" | "closeIncrement" | "editIncrement" | "parkArc" | "unparkArc" | "addWait" | "removeWait" | "raiseQuestion" | "settleQuestion" | "retire"> = lib ?? (project === undefined ? new WorkInFlight(records) : flightOn(project.records, project.work));
      const knowledge: Pick<Library, "defineTerm"> = lib ?? project?.knowledge ?? new Knowledge(records);

      for (const actor of ["person:Sam", "session:agent-42", undefined]) {
        const options = actor === undefined ? {} : { actor };
        const story = await work.addStory({ title: "Sign up" }, options);
        const capability = await work.addCapability({ title: "Email form", story: story.id }, options);
        const note = await knowledge.defineTerm({ term: "Delivery", meaning: "Verify the domain" }, options);
        const before = (await reader.history()).at(-1)?.seq ?? 0;
        const arc = await flight.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" }, options);
        await flight.editArc(arc.id, { stories: [story.id] }, options);
        const increment = await flight.addIncrement({ arc: arc.id, title: "Form", objective: "Build it", body: "Form and checks" }, options);
        await flight.editIncrement(increment.id, { capabilities: [capability.id] }, options);
        await flight.advanceIncrement(increment.id, "active", options);
        await flight.closeIncrement(increment.id, { disposition: "landed", pr: "#12" }, options);
        await flight.parkArc(arc.id, options);
        await flight.unparkArc(arc.id, options);
        const blocker = await flight.createArc({ title: "Mailer", intent: "Send emails", endState: "Emails arrive" }, options);
        await flight.addWait(arc.id, blocker.id, "Needs mail", options);
        await flight.removeWait(arc.id, blocker.id, options);
        const question = await flight.raiseQuestion({ arc: arc.id, title: "Mailer?", stakes: "Delivery", statement: "Which mailer?", context: "Sign-up", options: "Mailgun" }, options);
        await flight.settleQuestion(question.id, { answer: "Mailgun" }, options);
        await flight.retire(note.id, "Folded into the decision", options);

        const entries = await reader.history({ since: before });
        assert.equal(entries.length, 14, "one history entry for each write");
        for (const entry of entries) {
          assert.equal(entry.actor, actor, `${entry.type} ${entry.action} by ${actor}`);
          assert.equal(Object.hasOwn(entry, "actor"), actor !== undefined, "an omitted writer stays absent");
          assert.equal(Object.hasOwn(entry.record.fields, "actor"), false, "the writer is metadata, not a record field");
        }
        assert.equal(entries.at(-1)?.reason, "Folded into the decision");

        await flight.retire(note.id, "Already retired", options);
        assert.deepEqual(await reader.history({ since: before }), entries);
      }
    } finally {
      await api?.close();
      await server?.close();
      if (server !== undefined) await dropTestDatabases([`storytree_${name}`]);
    }
  });
}
