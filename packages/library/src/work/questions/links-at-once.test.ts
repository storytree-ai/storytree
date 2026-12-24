import assert from "node:assert/strict";
import { test } from "node:test";

import { WorkModel } from "../../map/index.js";
import { LIBRARY_SCHEMA } from "../../project/index.js";
import { SchemaRecords, type SchemaRecord } from "../../records/index.js";
import { WorkInFlight } from "../index.js";
import { ARC, memory, postgres, WORK, type Instance, type Library } from "../in-flight/testing/pending-changes.js";

const ASK = { title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both work", options: "Mailgun; SES" };

async function setUp(library: Library) {
  const { flight } = library;
  const arc = await flight.createArc(ARC);
  const question = await flight.raiseQuestion({ arc: arc.id, ...ASK });
  const evidence: string[] = [];
  for (let index = 0; index < 3; index += 1) evidence.push((await flight.addIncrement({ arc: arc.id, ...WORK })).id);
  return { question: question.id, evidence };
}

async function linksOf(library: Library, id: string): Promise<string[]> {
  return [...(((await library.records.get(id)) as SchemaRecord<"question">).fields.links ?? [])].sort();
}

for (const backend of [memory, postgres]) {
  const contract = (title: string, body: (library: Library) => Promise<void>): void => {
    test(`12.48 [${backend.label}] ${title}`, async () => {
      const library = await backend.open();
      try {
        await body(library);
      } finally {
        await library.cleanup();
      }
    });
  };

  contract("links added together to one question by editQuestion given a function of the stored fields, from separate library instances, are all kept", async (library) => {
    const { question, evidence } = await setUp(library);
    const each: Instance[] = [];
    for (const _ of evidence) each.push(await library.another());

    await Promise.all(evidence.map((link, index) => each[index]!.flight.editQuestion(question, (stored) => ({ links: [...(stored.links ?? []), link] }))));

    assert.deepEqual(await linksOf(library, question), [...evidence].sort());
  });

  contract("what editQuestion's function returns is refused as fields are, writing nothing, and a missing question gives null without the function being called", async (library) => {
    const { question } = await setUp(library);
    const { flight, records } = library;
    await flight.settleQuestion(question, { answer: "SES" });
    const history = await records.history();

    await assert.rejects(flight.editQuestion(question, () => ({ title: "Which sender?" })), /is settled, so its wording cannot change/);

    let called = 0;
    assert.equal(await flight.editQuestion("question_000000000000", () => {
      called += 1;
      return { title: "Never written" };
    }), null);
    assert.equal(called, 0);
    assert.deepEqual(await records.history(), history, "nothing was written");
  });
}

test("12.48 [memory] a link another library instance adds while linkNamedEvidence is between its read and its write is kept beside the one it adds", async () => {
  const library = await memory.open();
  try {
    const { question, evidence } = await setUp(library);
    const [named, added] = evidence as [string, string];
    await library.flight.editQuestion(question, { context: `As ${named} shows` });
    const records = new SchemaRecords(library.transactions, LIBRARY_SCHEMA);
    const holder = new WorkInFlight(records, new WorkModel(records));
    const edit = records.edit.bind(records);
    let reach!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    records.edit = async (...given: Parameters<SchemaRecords["edit"]>) => {
      reach();
      await released;
      return edit(...given);
    };
    const other = await library.another();

    const linking = holder.linkNamedEvidence(question);
    await reached;
    const adding = other.flight.editQuestion(question, (stored) => ({ links: [...(stored.links ?? []), added] }));
    await Promise.race([adding, new Promise((resolve) => setImmediate(resolve))]);
    release();
    await Promise.all([linking, adding]);

    assert.deepEqual(await linksOf(library, question), [named, added].sort());
  } finally {
    await library.cleanup();
  }
});
