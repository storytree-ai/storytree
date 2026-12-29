import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord } from "../../records/index.js";
import { assertPgWarningStillAudible, warningsDuring } from "../../testing/warnings.js";
import { ARC, postgres, WORK } from "./testing/pending-changes.js";

const waitsOf = (record: SchemaRecord<"arc" | "increment"> | null): unknown => record?.fields.waits ?? [];

test("2.32 [postgres] setting, editing and clearing an increment's wait, and editing the increment, each answer with what they wrote, and the process prints no database warning", async () => {
  const library = await postgres.open();
  try {
    const { work, flight, records } = library;
    const story = await work.addStory({ title: "Mail" });
    const capability = (await work.addCapability({ title: "Send mail", story: story.id })).id;
    const added = (await work.addCapability({ title: "Track bounces", story: story.id })).id;
    const arc = (await flight.createArc(ARC)).id;
    const other = (await flight.createArc(ARC)).id;
    await flight.raiseQuestion({ arc, title: "Which mailer?", stakes: "The cost", statement: "Which mailer?", context: "None yet", options: "Ours or theirs" });
    const add = async (on: string): Promise<string> => (await flight.addIncrement({ arc: on, ...WORK })).id;
    const [mailer, templates, waiter] = [await add(other), await add(other), await add(arc)];
    await records.edit(arc, { waits: [{ on: other, reason: "the mail arc goes first" }] });
    await records.edit(templates, { waits: [{ on: mailer, reason: "uses the mailer" }] });
    await records.edit(waiter, { waits: [{ on: capability, reason: "sends through it" }] });

    const answers: Record<string, unknown> = {};
    const printed: Record<string, string[]> = {};
    const heardFrom = async (step: string, write: () => Promise<unknown>): Promise<void> => {
      printed[step] = await warningsDuring(async () => {
        answers[step] = await write();
      });
    };
    await heardFrom("set", async () => waitsOf(await flight.addWait(waiter, templates, "renders them")));
    await heardFrom("edit", async () => waitsOf(await flight.addWait(waiter, templates, "renders both")));
    await heardFrom("clear", async () => waitsOf(await flight.removeWait(waiter, templates)));
    await heardFrom("editIncrement", async () => (await flight.editIncrement(waiter, { capabilities: [capability, added] }))?.fields.capabilities);

    const kept = { on: capability, reason: "sends through it" };
    assert.deepEqual(answers, {
      set: [kept, { on: templates, reason: "renders them" }],
      edit: [kept, { on: templates, reason: "renders both" }],
      clear: [kept],
      editIncrement: [capability, added],
    });
    assert.deepEqual(printed, { set: [], edit: [], clear: [], editIncrement: [] });
    await assertPgWarningStillAudible();
  } finally {
    await library.cleanup();
  }
});
