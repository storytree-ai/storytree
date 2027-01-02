import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { handStorySteps, MissingReferenceError, type SchemaRecords } from "../../records/index.js";
import { Knowledge } from "../../knowledge/index.js";
import { useStoryKinds, type ClosedIncrement, type ClosingStep } from "../../index.js";
import { ARC, BACKENDS, WORK } from "./testing/work-in-flight.js";
import { withLibrary } from "./testing/with-library.js";

const remedied = async (records: SchemaRecords): Promise<string> => {
  const filed = await new Knowledge(records).writeKnowledge("principle", { title: "Seed with the app closed", description: "One line", statement: "Quit the app first", why: "The seed refuses while the app runs", howToApply: "Quit, then seed" });
  return filed.id;
};

const recording = (): { readonly step: ClosingStep; readonly closed: ClosedIncrement[] } => {
  const closed: ClosedIncrement[] = [];
  return { step: { step: "increment closed", onIncrementClosed: async (one) => { closed.push(one); } }, closed };
};

for (const backend of BACKENDS) describe(backend.label, () => {
  test("10.68 closing an increment, or correcting its closure, runs each closing step handed to the library with the increment, its close and its earlier outcome; with none handed it writes no record its remedies name", () => withLibrary(backend, async ({ flight, records }) => {
    handStorySteps([]);
    try {
      const arc = await flight.createArc(ARC);
      const routed = await remedied(records);
      const before = await records.get(routed);
      const alone = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [routed] });
      await flight.closeIncrement(alone.id, { pr: "#8", disposition: "landed" });
      assert.deepEqual(await records.get(routed), before, "with no step handed, landing writes nothing to the record");
      await flight.correctIncrementClosure(alone.id, { note: "Reverted", disposition: "failed" }, "It was reverted");
      assert.deepEqual(await records.get(routed), before, "nor does correcting it to failed");
      await flight.correctIncrementClosure(alone.id, { pr: "#9", disposition: "landed" }, "It landed after all");
      assert.deepEqual(await records.get(routed), before, "nor does correcting it back to landed");

      const { step, closed } = recording();
      handStorySteps([step]);
      const fix = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [routed] });
      await flight.closeIncrement(fix.id, { pr: "#21", disposition: "landed" });
      assert.equal(closed.length, 1, "run once for the close");
      assert.equal(closed[0]!.increment.id, fix.id);
      assert.deepEqual(closed[0]!.increment.fields.remedies, [routed]);
      assert.deepEqual(closed[0]!.close, { pr: "#21", disposition: "landed" });
      assert.equal(closed[0]!.previous, undefined, "a first close has no earlier outcome");
      assert.deepEqual(await closed[0]!.records.get(fix.id), await records.get(fix.id), "the records the library writes through");
      const landed = (await records.get(fix.id))?.fields as { outcome?: unknown } | undefined;

      await flight.correctIncrementClosure(fix.id, { note: "Reverted", disposition: "failed" }, "It was reverted");
      assert.equal(closed.length, 2, "run again for the correction");
      assert.equal(closed[1]!.increment.id, fix.id);
      assert.deepEqual(closed[1]!.close, { note: "Reverted", disposition: "failed" });
      assert.deepEqual(closed[1]!.previous, landed?.outcome, "the outcome being corrected");

      const failed = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.closeIncrement(failed.id, { note: "It did not work", disposition: "failed" });
      assert.deepEqual([closed[2]!.close, closed[2]!.previous], [{ note: "It did not work", disposition: "failed" }, undefined]);
    } finally {
      handStorySteps([]);
    }
  }));

  test("10.68 a closing step that throws does not fail the close or stop the steps after it, and a step handed twice through useStoryKinds runs once", () => withLibrary(backend, async ({ flight }) => {
    handStorySteps([]);
    try {
      const arc = await flight.createArc(ARC);
      const { step, closed } = recording();
      const broken: ClosingStep = { step: "increment closed", onIncrementClosed: async () => { throw new Error("the step broke"); } };
      handStorySteps([broken, step]);
      const one = await flight.addIncrement({ arc: arc.id, ...WORK });
      const done = await flight.closeIncrement(one.id, { pr: "#3", disposition: "landed" });
      assert.equal(done?.fields.status, "closed");
      assert.deepEqual(closed.map(({ increment }) => increment.id), [one.id], "the step after the broken one still ran");

      handStorySteps([]);
      const again = recording();
      useStoryKinds([again.step, again.step]);
      useStoryKinds([again.step]);
      const two = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.closeIncrement(two.id, { pr: "#4", disposition: "landed" });
      assert.deepEqual(again.closed.map(({ increment }) => increment.id), [two.id], "handed three times, run once");
    } finally {
      handStorySteps([]);
    }
  }));

  test("10.69 an increment's remedies name live records of the kind a handed closing step names for them, and any live record when no step names one; any other is refused with nothing written", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    handStorySteps([]);
    try {
      const arc = await flight.createArc(ARC);
      const story = await work.addStory({ title: "Visitor can sign up" });
      const note = await remedied(records);

      const free = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [story.id, note] });
      assert.deepEqual(free.fields.remedies, [story.id, note], "with no step handed, any live record");
      handStorySteps([recording().step]);
      assert.deepEqual((await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [story.id] })).fields.remedies, [story.id], "a step naming no kind leaves it any live record");

      handStorySteps([{ step: "increment closed", remedies: "principle" } as ClosingStep]);
      const target = await flight.addIncrement({ arc: arc.id, ...WORK });
      const history = await transactions.history();
      for (const remedies of [[story.id], [note, story.id], ["principle_000000000000"]]) {
        await assert.rejects(flight.addIncrement({ arc: arc.id, ...WORK, remedies }), (error: unknown) => error instanceof MissingReferenceError && error.field === "remedies");
        await assert.rejects(flight.editIncrement(target.id, { remedies }), (error: unknown) => error instanceof MissingReferenceError && error.field === "remedies");
      }
      assert.deepEqual(await transactions.history(), history, "nothing was written");
      assert.deepEqual((await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [note] })).fields.remedies, [note], "a live record of the kind it names");
      assert.deepEqual((await flight.editIncrement(target.id, { remedies: [note] }))?.fields.remedies, [note]);

      handStorySteps([{ step: "increment closed", remedies: "story" } as ClosingStep]);
      assert.deepEqual((await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [story.id] })).fields.remedies, [story.id], "the kind is whichever the step names");
      await assert.rejects(flight.addIncrement({ arc: arc.id, ...WORK, remedies: [note] }), (error: unknown) => error instanceof MissingReferenceError && error.field === "remedies");
    } finally {
      handStorySteps([]);
    }
  }));
});
