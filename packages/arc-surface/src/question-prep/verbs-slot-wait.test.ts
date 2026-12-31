import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import * as leaseCore from "@storytree/leases";
import type { Library } from "@storytree/library";
import { withLibrary } from "@storytree/library/testing/pg";
import { workRecords } from "@storytree/work-records";
import type pg from "pg";

import { ENGINE_SLOTS, NOT_WINDOWS, PREP_PROCESS, PROCESS, RECORD_ARGV, WORDS, cuttingOffOnce, journalsOf, prepWake, queueForSlot, raiseOpen, withCloudPrep, withFakeSystemctl, withFakeSystemdRun, withPoolRecord, withRunner, type DoorJournal } from "./testing/wake-door.js";

const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };

const writeProcess = (library: Library) => library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);

const attemptFor = async (dir: string, question: string): Promise<DoorJournal> => {
  const found = (await journalsOf(dir)).filter(({ questions }) => questions[0] === question);
  assert.equal(found.length, 1, `one attempt for ${question}`);
  return found[0]!;
};

const slotTickets = async (db: pg.Pool): Promise<string[]> => (await leaseCore.queueOf(db, ENGINE_SLOTS)).filter(({ pid }) => pid === process.pid).map(({ ticket }) => ticket).sort();

const prepTickets = async (db: pg.Pool, question: string): Promise<string[]> => (await leaseCore.queueOf(db, `question-prep:${question}`)).map(({ ticket }) => ticket);

const sorted = (ids: unknown): unknown => (Array.isArray(ids) ? [...(ids as string[])].sort() : ids);

test("6.11, 6.2 · `schedule prep-wake` counts as waiting only an attempt with an unheld ticket in this machine's engine-slots queue naming its own brief: it stops that unit alone, frees that ticket, releases its question's lease and fires the question to the cloud, recording no failure then or later", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library, log) => {
    await writeProcess(library);
    const questions = await raiseOpen(library, "Waiting", "Holding", "Elsewhere", "Namesake", "Unqueued");
    const [waiting, holding, elsewhere, namesake] = questions;
    const db = await leaseCore.leasesPool(context.server);
    const projects = [{ name: context.project }];
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const systemctl = await withFakeSystemctl(box.home);
      await withPoolRecord(projects, async () => {
        const first = await prepWake.act({ questions: [...questions], dir: box.dir }, context, WORDS);
        assert.equal(first.data?.state, "started", first.text);
      });
      const old = await attemptFor(box.dir, waiting);
      const slot = await queueForSlot(db, old.name);
      const decoys = [
        await queueForSlot(db, (await attemptFor(box.dir, holding)).name, { held: true }),
        await queueForSlot(db, (await attemptFor(box.dir, elsewhere)).name, { machine: "another-machine" }),
        await queueForSlot(db, `${(await attemptFor(box.dir, namesake)).name}1`),
      ].sort();
      assert.deepEqual(await slotTickets(db), [slot, ...decoys].sort());

      await withCloudPrep(box.home, projects, async (fired) => {
        const woke = await prepWake.act({ dir: box.dir }, context, WORDS);

        assert.deepEqual(await systemctl.stops(), [`--user stop ${old.unit}`], woke.text);
        assert.deepEqual(await slotTickets(db), decoys, "the waiting attempt's place in the queue is freed");
        assert.equal(fired.length, 1, woke.text);
        assert.ok(fired[0]!.includes(` for ${waiting}\n`), fired[0]);
        assert.deepEqual({ state: woke.data?.state, pending: woke.data?.pending, failed: woke.data?.failed, concerns: woke.data?.concerns, standing: woke.data?.standing }, { state: "started", pending: [], failed: [], concerns: [], standing: [] }, woke.text);
        assert.ok(woke.text.includes(old.name), woke.text);
        const all = (await journalsOf(box.dir)).filter(({ questions: ids }) => ids[0] === waiting);
        const gone = all.find(({ name }) => name === old.name)!;
        const next = all.find(({ name }) => name !== old.name)!;
        assert.deepEqual({ count: all.length, withdrawn: gone.withdrawn !== undefined, outcome: gone.outcome, route: next.route }, { count: 2, withdrawn: true, outcome: undefined, route: "cloud" });
        assert.notEqual(next.leaseTicket, old.leaseTicket);
        assert.deepEqual(await prepTickets(db, waiting), [next.leaseTicket]);
        for (const other of [holding, elsewhere, namesake]) assert.deepEqual(await prepTickets(db, other), [(await attemptFor(box.dir, other)).leaseTicket]);

        await prepWake.act({ dir: box.dir }, context, WORDS);

        assert.equal(fired.length, 1);
        assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), []);
        assert.deepEqual(await workRecords(library).listFyis(), []);
      });
    });
  });
});

test("6.11, 6.2 · `schedule prep-wake` whose unit stop fails keeps the attempt, with its engine-slots ticket and question lease, fires nothing and names it in the reply; a later wake that can stop it moves it", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await writeProcess(library);
    const [question] = await raiseOpen(library, "Waiting");
    const db = await leaseCore.leasesPool(context.server);
    const projects = [{ name: context.project }];
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const systemctl = await withFakeSystemctl(box.home);
      await withPoolRecord(projects, async () => {
        const first = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);
        assert.equal(first.data?.state, "started", first.text);
      });
      const old = await attemptFor(box.dir, question);
      const slot = await queueForSlot(db, old.name);
      await systemctl.refuseStops(true);

      await withCloudPrep(box.home, projects, async (fired) => {
        const kept = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);

        assert.deepEqual(await systemctl.stops(), [`--user stop ${old.unit}`], kept.text);
        assert.ok(kept.text.includes(old.name), `the reply names the attempt it could not stop: ${kept.text}`);
        assert.deepEqual({ pending: kept.data?.pending, failed: kept.data?.failed, concerns: kept.data?.concerns, fired: fired.length }, { pending: [question], failed: [], concerns: [], fired: 0 }, kept.text);
        assert.deepEqual(await slotTickets(db), [slot]);
        assert.deepEqual(await prepTickets(db, question), [old.leaseTicket]);
        assert.equal((await attemptFor(box.dir, question)).withdrawn, undefined);

        await systemctl.refuseStops(false);
        const moved = await prepWake.act({ dir: box.dir }, context, WORDS);

        assert.equal(fired.length, 1, moved.text);
        assert.deepEqual(await slotTickets(db), []);
        assert.equal((await journalsOf(box.dir)).length, 2);
      });
    });
  });
});

for (const { then, change, left } of [
  { then: "takes a slot", change: "UPDATE lease_tickets SET held_at = now() WHERE ticket = $1", left: 1 },
  { then: "leaves the queue", change: "DELETE FROM lease_tickets WHERE ticket = $1", left: 0 },
]) {
  test(`6.11, 6.2 · \`schedule prep-wake\` leaves alone an attempt that was waiting when the wake looked and ${then} before its turn to move: its unit is not stopped, and it keeps its ticket, question lease and session`, { skip: NOT_WINDOWS }, async () => {
    await withRunner(async (context, library, log) => {
      await writeProcess(library);
      const [first, second] = await raiseOpen(library, "First", "Second");
      const db = await leaseCore.leasesPool(context.server);
      const projects = [{ name: context.project }];
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        const systemctl = await withFakeSystemctl(box.home);
        await withPoolRecord(projects, async () => {
          const started = await prepWake.act({ questions: [first, second], dir: box.dir }, context, WORDS);
          assert.equal(started.data?.state, "started", started.text);
        });
        const moving = await attemptFor(box.dir, first);
        const slipping = await attemptFor(box.dir, second);
        await queueForSlot(db, moving.name);
        const slot = await queueForSlot(db, slipping.name);

        await withCloudPrep(box.home, projects, async (fired) => {
          const woke = await prepWake.act({ dir: box.dir }, context, WORDS);

          assert.deepEqual(await systemctl.stops(), [`--user stop ${moving.unit}`], woke.text);
          assert.equal(fired.length, 1, woke.text);
          assert.ok(fired[0]!.includes(` for ${first}\n`), fired[0]);
          assert.equal((await attemptFor(box.dir, second)).withdrawn, undefined);
          assert.deepEqual(await prepTickets(db, second), [slipping.leaseTicket]);
          assert.deepEqual(await slotTickets(db), left === 1 ? [slot] : []);
          assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), []);
          assert.deepEqual(await workRecords(library).listFyis(), []);
        }, async () => {
          await db.query(change, [slot]);
        });
      });
    });
  });
}

test("6.11, 6.2 · `schedule prep-wake` that stops a waiting unit and then cannot free its engine-slots ticket still withdraws the attempt, moves its question to the cloud and records no failure then or later", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library, log) => {
    await writeProcess(library);
    const [question] = await raiseOpen(library, "Waiting");
    const db = await leaseCore.leasesPool(context.server);
    const projects = [{ name: context.project }];
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const systemctl = await withFakeSystemctl(box.home);
      await withPoolRecord(projects, async () => {
        const first = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);
        assert.equal(first.data?.state, "started", first.text);
      });
      const old = await attemptFor(box.dir, question);
      await queueForSlot(db, old.name);
      const cutting = cuttingOffOnce(context.server, () => existsSync(path.join(box.home, "stopped")));

      await withCloudPrep(box.home, projects, async (fired) => {
        const woke = await prepWake.act({ dir: box.dir }, { ...context, server: cutting }, WORDS);

        assert.deepEqual(await systemctl.stops(), [`--user stop ${old.unit}`], woke.text);
        assert.equal(fired.length, 1, woke.text);
        const all = await journalsOf(box.dir);
        const gone = all.find(({ name }) => name === old.name)!;
        const next = all.find(({ name }) => name !== old.name)!;
        assert.deepEqual({ count: all.length, withdrawn: gone.withdrawn !== undefined, outcome: gone.outcome }, { count: 2, withdrawn: true, outcome: undefined }, woke.text);
        assert.deepEqual(await prepTickets(db, question), [next.leaseTicket]);

        const later = await prepWake.act({ dir: box.dir }, context, WORDS);

        assert.deepEqual({ concerns: later.data?.concerns, standing: later.data?.standing, fired: fired.length }, { concerns: [], standing: [], fired: 1 }, later.text);
        assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), []);
        assert.deepEqual(await workRecords(library).listFyis(), []);
      });
    });
  });
});

test("6.12 · `schedule prep-wake` with no cloud drops a waiting attempt whose question is prepped, retired, or settled with nothing left to score, this project's or another's, and keeps one settled and still to be scored, one open and unprepped, and one no library holds", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withLibrary(async (other) => {
      await writeProcess(library);
      const [prepped, retired, scored, unpredicted, unscored, open, unheld] = await raiseOpen(library, "Prepped", "Retired", "Scored", "Unpredicted", "Unscored", "Open", "Unheld");
      const [theirScored, theirUnscored] = await raiseOpen(other, "Scored", "Unscored");
      const there = (id: string) => `${other.name}:${id}`;
      const own = [prepped, retired, scored, unpredicted, unscored, open, unheld];
      const all = [...own, there(theirScored), there(theirUnscored)];
      const db = await leaseCore.leasesPool(context.server);
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        const systemctl = await withFakeSystemctl(box.home);
        await mkdir(box.dir);
        await withPoolRecord([{ name: context.project }, { name: other.name, checkout: "~/code/other" }], async () => {
          const first = await prepWake.act({ questions: all, dir: box.dir }, context, WORDS);
          assert.equal(first.data?.state, "started", first.text);
          const attempts = new Map<string, DoorJournal>();
          const slots = new Map<string, string>();
          for (const id of all) {
            attempts.set(id, await attemptFor(box.dir, id));
            slots.set(id, await queueForSlot(db, attempts.get(id)!.name));
          }
          const predict = (of: Library, id: string) => workRecords(of).predictQuestion(id, { pick: 1, confidence: "high", why: "Simplest" });
          const settle = async (of: Library, id: string) => {
            await predict(of, id);
            await workRecords(of).settleQuestion(id, { answer: "Mailgun" });
          };
          const score = (of: Library, id: string) => workRecords(of).scoreQuestion(id, { prediction: "match", recommendation: "match", by: "lane" });
          await predict(library, prepped);
          await workRecords(library).prepQuestion(prepped, { stance: "agrees" });
          await predict(library, retired);
          await workRecords(library).retireQuestion(retired, "wrong to ask");
          await settle(library, scored);
          await score(library, scored);
          await workRecords(library).settleQuestion(unpredicted, { answer: "Mailgun" });
          await settle(library, unscored);
          await settle(other, theirScored);
          await score(other, theirScored);
          await settle(other, theirUnscored);
          const file = path.join(box.dir, `${attempts.get(unheld)!.name}.questions.json`);
          await writeFile(file, JSON.stringify({ ...(JSON.parse(await readFile(file, "utf8")) as object), questions: ["question_6a1000000001"] }));
          const dropped = [prepped, retired, scored, unpredicted, there(theirScored)];
          const kept = [unscored, open, unheld, there(theirUnscored)];
          await writeFile(path.join(box.dir, "pending.json"), JSON.stringify(dropped));

          const woke = await prepWake.act({ dir: box.dir }, context, WORDS);

          assert.deepEqual(sorted(await systemctl.stops()), dropped.map((id) => `--user stop ${attempts.get(id)!.unit}`).sort(), woke.text);
          assert.deepEqual({ state: woke.data?.state, runs: woke.data?.runs, pending: woke.data?.pending, notNeeded: sorted(woke.data?.notNeeded) }, { state: "idle", runs: [], pending: [], notNeeded: sorted(dropped) }, woke.text);
          assert.deepEqual(await slotTickets(db), kept.map((id) => slots.get(id)!).sort());
          for (const id of dropped) {
            assert.ok(woke.text.includes(id), `the reply names ${id}: ${woke.text}`);
            assert.deepEqual(await prepTickets(db, id), [], `${id}'s lease is released`);
          }
          for (const id of kept) assert.deepEqual(await prepTickets(db, id), [attempts.get(id)!.leaseTicket], `${id} keeps its lease`);
          const journals = await journalsOf(box.dir);
          assert.equal(journals.length, all.length, "nothing new starts");
          assert.deepEqual(journals.filter(({ withdrawn }) => withdrawn !== undefined).map(({ name }) => name).sort(), dropped.map((id) => attempts.get(id)!.name).sort());
          assert.deepEqual(JSON.parse(await readFile(path.join(box.dir, "pending.json"), "utf8")), []);
        });
      });
    });
  });
});
