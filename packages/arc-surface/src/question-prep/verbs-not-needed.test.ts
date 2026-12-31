import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import type { Library } from "@storytree/library";
import { withLibrary } from "@storytree/library/testing/pg";
import { workRecords } from "@storytree/work-records";

import { PROCESS, PREP_PROCESS, WORDS, prepWake, withRunner, withPoolRecord, journalsOf, raiseOpen, NOT_WINDOWS, withFakeSystemdRun, RECORD_ARGV } from "./testing/wake-door.js";

const predict = (library: Library, id: string) => workRecords(library).predictQuestion(id, { pick: 1, confidence: "high", why: "Simplest" });
const mark = (library: Library, id: string) => workRecords(library).prepQuestion(id, { stance: "agrees" });

async function prep(library: Library, id: string): Promise<void> {
  await predict(library, id);
  await mark(library, id);
}

async function settledAndScored(library: Library, id: string): Promise<void> {
  await predict(library, id);
  await workRecords(library).settleQuestion(id, { answer: "Mailgun" });
  await workRecords(library).scoreQuestion(id, { prediction: "match", recommendation: "match", by: "lane" });
}

const leftPending = async (dir: string, ids: readonly string[]): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "pending.json"), JSON.stringify(ids));
};

const pendingOf = async (dir: string): Promise<string[]> => JSON.parse(await readFile(path.join(dir, "pending.json"), "utf8")) as string[];

const startedIn = async (dir: string): Promise<string[]> => (await journalsOf(dir)).flatMap(({ questions }) => questions).sort();

const sorted = (ids: unknown): unknown => (Array.isArray(ids) ? [...(ids as string[])].sort() : ids);

async function statesIn(library: Library) {
  const [prepped, edited, markOnly, predictedOnly, untouched, settled, retired, given] = await raiseOpen(library, "Prepped", "Edited", "Marked", "Predicted", "Untouched", "Settled", "Retired", "Given");
  await prep(library, prepped);
  await prep(library, given);
  await prep(library, edited);
  await workRecords(library).editQuestion(edited, { context: "We send far more mail" });
  await prep(library, markOnly);
  await library.retire((await workRecords(library).questionPrediction(markOnly))!.id, "sealed against the wrong options");
  await predict(library, predictedOnly);
  await predict(library, settled);
  await workRecords(library).settleQuestion(settled, { answer: "Mailgun" });
  await workRecords(library).retireQuestion(retired, "wrong to ask");
  return { needed: [edited, markOnly, predictedOnly, untouched], notNeeded: [prepped, settled, retired], given };
}

test("6.10 · `schedule prep-wake` given again an id while its own prep runs keeps it pending; once the run succeeds and the question is prepped, the end-mark wake with no ids starts no second attempt, drops it from pending.json and names it in the reply and `notNeeded`", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
    const [question] = await raiseOpen(library, "Provider");
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const systemctl = path.join(box.home, "bin", "systemctl");
      await writeFile(systemctl, '#!/bin/sh\ncat "$HOME/unit-state" 2>/dev/null || echo active\n');
      await chmod(systemctl, 0o755);
      const first = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);
      assert.equal(first.data?.state, "started", first.text);
      const run = first.data?.run as string;

      const during = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);
      assert.deepEqual({ state: during.data?.state, pending: during.data?.pending }, { state: "running", pending: [question] }, during.text);

      await prep(library, question);
      for (const [extension, text] of [["md", "# done\n"], ["exit", "0\n"], ["ended", "0\n"]]) await writeFile(path.join(box.dir, `${run}.${extension}`), text!);
      await writeFile(path.join(box.home, "unit-state"), "inactive\n");

      const woke = await prepWake.act({ dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: woke.data?.state, runs: woke.data?.runs, pending: woke.data?.pending, notNeeded: woke.data?.notNeeded }, { state: "idle", runs: [], pending: [], notNeeded: [question] }, woke.text);
      assert.ok(woke.text.includes(question), woke.text);
      assert.deepEqual((await journalsOf(box.dir)).map(({ name }) => name), [run], "no second attempt");
      assert.equal((JSON.parse(await readFile(path.join(box.dir, `${run}.questions.json`), "utf8")) as { outcome?: { state: string } }).outcome?.state, "succeeded");
      assert.deepEqual(await pendingOf(box.dir), []);
    });
  });
});

test("6.10 · `schedule prep-wake` reads each id an earlier wake left pending in its own project's library: one settled, retired, or open with a current prep mark and a would-be answer starts nothing, leaves pending.json and is named in the reply and `notNeeded`; every other one starts, one the library never held or cannot open included, as does a prepped one this wake is given by name, also left pending or not", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withLibrary(async (other) => {
      const own = await statesIn(library);
      const theirs = await statesIn(other);
      const [parked] = await raiseOpen(library, "Parked");
      const view = (await workRecords(library).listQuestions()).find(({ id }) => id === parked)!;
      await workRecords(library).parkArc(view.fields.arc);
      const unheld = `unheld-1${"a".repeat(32)}`;
      const there = (id: string) => `${other.name}:${id}`;
      const left = [...own.needed, parked, "question_6a1000000001", ...theirs.needed.map(there), there("question_6a1000000002"), `${unheld}:question_6a1000000003`];
      const given = [`${context.project}:${own.given}`, there(theirs.given)];
      const needed = [...left, own.given, there(theirs.given)];
      const dropped = [...own.notNeeded, ...theirs.notNeeded.map(there)];
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await withPoolRecord([{ name: context.project }, { name: other.name, checkout: "~/code/other" }, { name: unheld, checkout: "~/code/unheld" }], async () => {
          await leftPending(box.dir, [...left, own.given, ...dropped]);

          const woke = await prepWake.act({ questions: given, dir: box.dir }, context, WORDS);

          assert.deepEqual(
            { state: woke.data?.state, pending: woke.data?.pending, failed: woke.data?.failed, notOpen: woke.data?.notOpen, notNeeded: sorted(woke.data?.notNeeded) },
            { state: "started", pending: [], failed: [], notOpen: [], notNeeded: sorted(dropped) },
            woke.text,
          );
          assert.deepEqual(await startedIn(box.dir), sorted(needed));
          for (const id of dropped) assert.ok(woke.text.includes(id), `the reply names ${id}: ${woke.text}`);
          assert.deepEqual(await pendingOf(box.dir), []);
        });
      });
    });
  });
});

test("6.10 · `schedule prep-wake --precheck` still starts a settled question it selects to score, this project's or another's, and drops a settled one already scored or with nothing to score", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withLibrary(async (other) => {
      const [unscored, scored, unpredicted] = await raiseOpen(library, "Unscored", "Scored", "Unpredicted");
      const [theirUnscored, theirScored] = await raiseOpen(other, "Unscored", "Scored");
      await predict(library, unscored);
      await workRecords(library).settleQuestion(unscored, { answer: "Mailgun" });
      await settledAndScored(library, scored);
      await workRecords(library).settleQuestion(unpredicted, { answer: "Mailgun" });
      await predict(other, theirUnscored);
      await workRecords(other).settleQuestion(theirUnscored, { answer: "Mailgun" });
      await settledAndScored(other, theirScored);
      const there = (id: string) => `${other.name}:${id}`;
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await withPoolRecord([{ name: context.project }, { name: other.name, checkout: "~/code/other" }], async () => {
          const dropped = [scored, unpredicted, there(theirScored)];
          await leftPending(box.dir, [unscored, there(theirUnscored), ...dropped]);

          const woke = await prepWake.act({ precheck: true, dir: box.dir }, context, WORDS);

          assert.deepEqual({ state: woke.data?.state, pending: woke.data?.pending, notNeeded: sorted(woke.data?.notNeeded) }, { state: "started", pending: [], notNeeded: sorted(dropped) }, woke.text);
          assert.deepEqual(await startedIn(box.dir), sorted([unscored, there(theirUnscored)]));
          assert.deepEqual(await pendingOf(box.dir), []);
        });
      });
    });
  });
});

test("6.10 · `schedule prep-wake --precheck` selecting nothing while it drops a question left pending is idle and names that question in the reply and `notNeeded`, not saying the precheck found nothing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const [question] = await raiseOpen(library, "Scored");
    await settledAndScored(library, question);
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await leftPending(box.dir, [question]);

      const woke = await prepWake.act({ precheck: true, dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: woke.data?.state, runs: woke.data?.runs, pending: woke.data?.pending, notNeeded: woke.data?.notNeeded }, { state: "idle", runs: [], pending: [], notNeeded: [question] }, woke.text);
      assert.ok(woke.text.includes(question), `the reply names ${question}: ${woke.text}`);
      assert.doesNotMatch(woke.text, /precheck found nothing/i);
      assert.deepEqual(await startedIn(box.dir), []);
      assert.deepEqual(await pendingOf(box.dir), []);
    });
  });
});
