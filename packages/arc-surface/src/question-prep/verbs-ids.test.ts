import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import * as leaseCore from "@storytree/leases";
import { VerbRefusal } from "@storytree/library/verbs";
import { withLibrary } from "@storytree/library/testing/pg";

import { ASK, WORDS, prepWake, withRunner, withPoolRecord, journalsOf, raiseOpen, NOT_WINDOWS, withFakeSystemdRun, RECORD_ARGV } from "./testing/wake-door.js";

const NEVER_HELD = "question_0123456789ab";

const NOT_IDS = [
  "zebra crossing\nzebra",
  "--question_0123456789ab",
  "question_0123456789AB",
  "question_0123456789a",
  "question_0123456789abc",
  "question_0123456789ag",
  "arc_0123456789ab",
  "zebra question_0123456789ab",
  "question_0123456789ab zebra",
  "question_0123456789ab\n",
  "question_0123456789ab\nzebra",
  "Zebra:question_0123456789ab",
  "zebra zebra:question_0123456789ab",
  "zebra\n:question_0123456789ab",
  ":question_0123456789ab",
  `${"zebra".padEnd(41, "a")}:question_0123456789ab`,
  "zebra:zebra:question_0123456789ab",
];

async function refusalOf(act: Promise<unknown>, given: string): Promise<string> {
  let refused: unknown;
  await act.then(
    (reply) => assert.fail(`${JSON.stringify(given)} was not refused: ${(reply as { text: string }).text}`),
    (error: unknown) => {
      refused = error;
    },
  );
  assert.ok(refused instanceof VerbRefusal, String(refused));
  assert.equal(refused.misuse, true, `${JSON.stringify(given)} is refused as misuse: ${refused.message}`);
  assert.doesNotMatch(refused.message, /zebra|0123456789/i, `the refusal of ${JSON.stringify(given)} does not repeat it`);
  return refused.message;
}

const folderOf = (dir: string): Promise<string[] | "no folder"> => readdir(dir).then((files) => files, () => "no folder" as const);

const pendingOf = (dir: string): Promise<string[]> => readFile(path.join(dir, "pending.json"), "utf8").then((text) => JSON.parse(text) as string[], () => []);

test("6.8 · `schedule prep-wake` given a word that is not a question id refuses the whole call as misuse, naming the word by its place and never repeating it, and starts and writes nothing, for the open question beside it and the precheck's selection too", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library, log) => {
    const [open, other] = await raiseOpen(library, "Provider", "Region");
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      for (const word of NOT_IDS) {
        const said = await refusalOf(prepWake.act({ questions: [open, word], precheck: true, dir: box.dir }, context, WORDS), word);
        assert.match(said, /\bword 2 of 2\b/, `for ${JSON.stringify(word)}: ${said}`);
      }
      const first = await refusalOf(prepWake.act({ questions: ["zebra", open, other], dir: box.dir }, context, WORDS), "zebra");
      assert.match(first, /\bword 1 of 3\b/);

      assert.deepEqual(await box.argv(), [], "systemd-run is never invoked");
      assert.equal(await folderOf(box.dir), "no folder", "no journal, brief, pending or other file is written");
      const db = await leaseCore.leasesPool(context.server);
      assert.deepEqual((await db.query("SELECT key FROM lease_tickets WHERE key LIKE 'question-prep%' AND pid = $1", [process.pid])).rows, [], "no lease is taken");
      assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), []);
    });
  });
});

test("6.8 · off the box, `schedule prep-wake` given a word that is not a question id gives the same misuse refusal as on the box, naming the word by its place and never repeating it", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const [open] = await raiseOpen(library, "Provider");
    for (const word of ["zebra crossing\nzebra", "--question_0123456789ab", "Zebra:question_0123456789ab"]) {
      let onTheBox = "";
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        onTheBox = await refusalOf(prepWake.act({ questions: [open, word], dir: box.dir }, context, WORDS), word);
      });
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        const off = await refusalOf(prepWake.act({ questions: [open, word], dir: box.dir }, context, WORDS), word);
        assert.match(off, /\bword 2 of 2\b/);
        assert.equal(off, onTheBox);
        assert.deepEqual(await box.argv(), []);
        assert.equal(await folderOf(box.dir), "no folder");
      }, false);
    }
  });
});

test("6.9 · `schedule prep-wake` starts nothing for a settled, retired or never-held id, leaves it out of the pending questions and names it, as given and in the order given, in the reply's text and `notOpen`, while the open question given beside them starts", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const [open, settled, retired] = await raiseOpen(library, "Provider", "Region", "Sender");
    await library.settleQuestion(settled, { answer: "Mailgun" });
    await library.retireQuestion(retired, "wrong to ask");
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const none = [settled, NEVER_HELD];
      const nothing = await prepWake.act({ questions: none, dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: nothing.data?.state, pending: nothing.data?.pending, notOpen: nothing.data?.notOpen }, { state: "idle", pending: [], notOpen: none }, nothing.text);
      for (const id of none) assert.ok(nothing.text.includes(id), `the reply names ${id}: ${nothing.text}`);
      assert.deepEqual(await box.argv(), [], "systemd-run is never invoked");
      assert.deepEqual(await journalsOf(box.dir).catch(() => []), []);
      assert.deepEqual(await pendingOf(box.dir), []);

      const left = [settled, `${context.project}:${retired}`, NEVER_HELD];
      const woke = await prepWake.act({ questions: [left[0]!, left[1]!, open, left[2]!], dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: woke.data?.state, pending: woke.data?.pending, failed: woke.data?.failed, notOpen: woke.data?.notOpen }, { state: "started", pending: [], failed: [], notOpen: left }, woke.text);
      for (const id of left) assert.ok(woke.text.includes(id), `the reply names ${id}: ${woke.text}`);
      const journals = await journalsOf(box.dir);
      assert.deepEqual(journals.map(({ questions }) => questions), [[open]]);
      assert.deepEqual(await pendingOf(box.dir), []);
      const brief = await readFile(path.join(box.dir, `${journals[0]!.name}.brief.md`), "utf8");
      assert.ok(brief.includes(open), brief);
    });
  });
});

test("6.9 · `schedule prep-wake <project>:<id>` starts an id only when that project's own library has it open: one settled, retired or never held there, one open only in another library, or one of a named project this server does not hold, is left out and named in `notOpen`", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withLibrary(async (other) => {
      const [ownOpen] = await raiseOpen(library, "Provider");
      const [open, settled, retired] = await raiseOpen(other, "Provider", "Region", "Sender");
      await other.settleQuestion(settled, { answer: "Mailgun" });
      await other.retireQuestion(retired, "wrong to ask");
      const unheld = `unheld-1${"a".repeat(32)}`;
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await withPoolRecord([{ name: context.project }, { name: other.name, checkout: "~/code/other" }, { name: unheld, checkout: "~/code/unheld" }], async () => {
          const there = `${other.name}:${open}`;
          const left = [`${other.name}:${settled}`, `${other.name}:${retired}`, `${other.name}:${NEVER_HELD}`, `${other.name}:${ownOpen}`, open, `${unheld}:${NEVER_HELD}`];

          const woke = await prepWake.act({ questions: [left[0]!, there, ...left.slice(1), ownOpen], dir: box.dir }, context, WORDS);

          assert.deepEqual({ state: woke.data?.state, pending: woke.data?.pending, failed: woke.data?.failed, notOpen: woke.data?.notOpen }, { state: "started", pending: [], failed: [], notOpen: left }, woke.text);
          for (const id of left) assert.ok(woke.text.includes(id), `the reply names ${id}: ${woke.text}`);
          assert.deepEqual((await journalsOf(box.dir)).map(({ questions }) => questions), [[there], [ownOpen]]);
          assert.deepEqual(await pendingOf(box.dir), []);
        });
      });
    });
  });
});
