import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { connect, LIBRARY_SCHEMA } from "../../project/index.js";
import { Knowledge } from "../../knowledge/index.js";
import { MemoryTransactions, MissingReferenceError, SchemaRecords, type Transactions } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";

interface Library {
  readonly knowledge: Knowledge;
  readonly records: SchemaRecords;
  readonly transactions: Transactions;
  cleanup(): Promise<void>;
}

interface Backend {
  readonly label: string;
  open(): Promise<Library>;
}

const memory: Backend = {
  label: "memory",
  async open() {
    const transactions = new MemoryTransactions();
    const records = new SchemaRecords(transactions, LIBRARY_SCHEMA);
    return { knowledge: new Knowledge(records), records, transactions, cleanup: async () => {} };
  },
};

const postgres: Backend = {
  label: "postgres",
  async open() {
    const name = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    const cleanup = async (): Promise<void> => {
      try {
        await storytree.close();
      } finally {
        await dropTestDatabases([`storytree_${name}`]);
      }
    };
    try {
      const project = await storytree.openProject(name);
      return { knowledge: project.knowledge, records: project.records, transactions: project.transactions, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

for (const backend of [memory, postgres]) describe(backend.label, () => {
  test("6.31 a note linking to an arc is refused, and nothing is written", () => withLibrary(backend, async ({ knowledge, records, transactions }) => {
    const story = await records.create("story", { title: "Visitor can sign up" });
    const capability = await records.create("capability", { title: "Email form", story: story.id, proposed: true });
    const arc = await records.create("arc", { title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const note = await knowledge.defineTerm({ term: "Delivery", meaning: "Mailgun needs a verified domain" });
    const decision = await knowledge.recordDecision({ status: "accepted", title: "Use Mailgun", text: "Its API is the simplest", frontCoverOf: capability.id });
    const definition = await knowledge.defineTerm({ term: "Bounce", meaning: "A message sent back" });
    const before = await transactions.history();

    for (const work of [arc]) {
      const attempts: (() => Promise<unknown>)[] = [
        () => knowledge.defineTerm({ term: "Delivery", meaning: "About the work", links: [work.id] }),
        () => knowledge.recordDecision({ status: "accepted", title: "About the work", text: "Linked", links: [note.id, work.id] }),
        () => knowledge.defineTerm({ term: "Work", meaning: "Linked", links: [definition.id, work.id, story.id] }),
        () => knowledge.editNote(note.id, { links: [decision.id, work.id] }),
        () => knowledge.editNote(decision.id, { text: "Reconsidered", links: [work.id] }),
      ];
      for (const attempt of attempts) await assert.rejects(attempt(), linkToWork(work.id, work.type));
    }
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
    for (const unchanged of [note, decision, definition]) {
      assert.deepEqual(await transactions.get(unchanged.id), unchanged, "the edited notes are unchanged");
    }
  }));
});

function linkToWork(id: string, found: string): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof MissingReferenceError, `expected a MissingReferenceError, got: ${String(error)}`);
    assert.deepEqual(
      { field: error.field, id: error.id, expected: error.expected, found: error.found },
      { field: "links", id, expected: "artifact", found },
      error.message,
    );
    for (const part of [JSON.stringify("links"), JSON.stringify(id)]) {
      assert.ok(error.message.includes(part), `the message names ${part}: ${error.message}`);
    }
    return true;
  };
}
