import assert from "node:assert/strict";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import type { Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import { PROCESS, PREP_PROCESS, WORDS, prepWake, withRunner, journalsOf, raiseOpen, NOT_WINDOWS, withPoolRecord, withFakeSystemdRun, withFakeSystemctl, RECORD_ARGV } from "./testing/wake-door.js";

const LEAVES_OTHERS = /\b(leave|leaving|never|not)\b[^.]*\bothers?\b|\bothers?\b[^.]*\bown attempts?\b/i;

async function settledToScore(library: Library, id: string): Promise<void> {
  await workRecords(library).predictQuestion(id, { pick: 1, confidence: "high", why: "Simplest" });
  await workRecords(library).settleQuestion(id, { answer: "Mailgun" });
}

const briefIn = (dir: string, run: string): Promise<string> => readFile(path.join(dir, `${run}.brief.md`), "utf8");

test("6.13 · `schedule prep-wake --precheck` gives each question its own attempt, whose brief names that question alone, says to score it when it is settled and still to be scored, and leaves every other question to score to its own attempt", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const [first, second, open] = await raiseOpen(library, "Provider", "Region", "Domain");
    await settledToScore(library, first);
    await settledToScore(library, second);
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await withPoolRecord([{ name: context.project }], async () => {
        const woke = await prepWake.act({ precheck: true, dir: box.dir }, context, WORDS);

        assert.equal(woke.data?.state, "started", woke.text);
        const journals = await journalsOf(box.dir);
        assert.deepEqual(journals.map(({ questions }) => questions.join()).sort(), [first, second, open].sort(), "one attempt for each question");
        for (const journal of journals) {
          const brief = await briefIn(box.dir, journal.name);
          const own = journal.questions[0]!;
          for (const id of [first, second, open]) assert.equal(brief.includes(id), id === own, `the brief of ${own}'s attempt names its own question alone: ${brief}`);
          if (own === open) continue;
          const sentences = brief.split(/(?<=\.)\s+|\n/);
          const ownClauses = sentences.map((one) => one.split(/[,;]\s+| and (?=leave\b|never\b)/).filter((clause) => !/\bothers?\b/i.test(clause)));
          assert.ok(ownClauses.some((clauses) => clauses.some((clause) => /\bscor/i.test(clause) && /\b(only|names?|named)\b/i.test(clause))), `the brief says to score the question this run names: ${brief}`);
          assert.ok(ownClauses.map((clauses) => clauses.join(", ")).some((one) => /\bsettled\b/i.test(one) && /\bscor/i.test(one)), `the brief says to score its question when that is settled and still to be scored: ${brief}`);
          assert.ok(sentences.some((one) => LEAVES_OTHERS.test(one)), `the brief leaves every other question to score to its own attempt: ${brief}`);
          assert.doesNotMatch(brief, /\bscore (what|whatever|everything|all)\b/i, "it no longer hands the attempt all the precheck names to score");
        }
      });
    });
  });
});

test("6.13 · a settled question whose attempt still runs is named in no new brief and stays pending, and one whose attempt ended without a score is named again by the next `schedule prep-wake --precheck`", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
    const [ending, running] = await raiseOpen(library, "Provider", "Region");
    await settledToScore(library, ending);
    await settledToScore(library, running);
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await withPoolRecord([{ name: context.project }], async () => {
        await withFakeSystemctl(box.home);
        const first = await prepWake.act({ precheck: true, dir: box.dir }, context, WORDS);
        assert.equal(first.data?.state, "started", first.text);
        const before = await journalsOf(box.dir);
        const ended = before.find(({ questions }) => questions[0] === ending)!;

        for (const [extension, text] of [["md", "# done\n"], ["exit", "0\n"], ["ended", "0\n"]]) await writeFile(path.join(box.dir, `${ended.name}.${extension}`), text!);
        await appendFile(path.join(box.home, "stopped"), `${ended.unit}\n`);

        const woke = await prepWake.act({ precheck: true, dir: box.dir }, context, WORDS);

        assert.deepEqual({ state: woke.data?.state, pending: woke.data?.pending }, { state: "started", pending: [running] }, woke.text);
        const added = (await journalsOf(box.dir)).filter(({ name }) => !before.some((one) => one.name === name));
        assert.deepEqual(added.map(({ questions }) => questions), [[ending]], "only the question whose attempt ended is started again");
        const brief = await briefIn(box.dir, added[0]!.name);
        assert.ok(brief.includes(ending), brief);
        assert.equal(brief.includes(running), false, `the running attempt's question is named in no new brief: ${brief}`);
      });
    });
  });
});
