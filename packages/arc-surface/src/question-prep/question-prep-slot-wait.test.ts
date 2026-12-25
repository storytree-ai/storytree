import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import type { PrepRun } from "./question-prep.js";
import { inMemoryLeaseGuard, Q, SECOND, slotQueue, T0, unitOf, withBox, type Box, type PrepLeaseGuard, type SlotQueue } from "./testing/question-prep.js";

const places = [
  { project: "storytree", checkout: "/srv/checkouts/storytree03" },
  { project: "other", checkout: "/srv/checkouts/other" },
];

async function started(box: Box, question: string, options: Parameters<Box["wake"]>[1] = {}): Promise<PrepRun> {
  const before = box.launched.length;
  await box.wake([question], options);
  assert.equal(box.launched.length, before + 1, `a box attempt starts for ${question}`);
  const run = box.launched[before]!;
  await box.unitStarts(run, 4000 + before);
  return run;
}

async function waitingAttempt(box: Box, queue: SlotQueue, question: string, options: Parameters<Box["wake"]>[1] = {}): Promise<PrepRun> {
  const run = await started(box, question, options);
  queue.queued.add(run.name);
  return run;
}

function watchedGuard(release: (ticket: string) => void | Promise<void>, events: string[] = []): PrepLeaseGuard {
  const guard = inMemoryLeaseGuard();
  return {
    takeLease: async (run) => {
      const lease = await guard.takeLease(run);
      if (lease !== undefined) events.push(`take ${lease.ticket}`);
      return lease;
    },
    releaseLease: async (ticket) => {
      await release(ticket);
      events.push(`release ${ticket}`);
      await guard.releaseLease(ticket);
    },
  };
}

const quiet = { reported: () => undefined };

const firedFor = (box: Box) => box.fired.map(({ run }) => run.questions);

test("6.11, 6.2 · a later wake with cloud room withdraws an attempt waiting for a box engine slot, its question written pending, its unit stopped, its journal marked withdrawn and only then its lease released, and starts that question once on the cloud in the same wake, given the question or not, with no failure then or later", async () => {
  for (const raised of [[], [Q[0]]]) {
    const events: string[] = [];
    let box!: Box;
    let old!: PrepRun;
    const atLeave: { pending: boolean; withdrawn: boolean; released: boolean }[] = [];
    const atRelease: { withdrawn: boolean; unit: string | undefined }[] = [];
    const guard = watchedGuard(async () => {
      atRelease.push({ withdrawn: (await box.journal(old)).withdrawn !== undefined, unit: box.units.get(unitOf(old)) });
    }, events);

    await withBox(async (one) => {
      box = one;
      const queue = slotQueue(box, async (run) => {
        atLeave.push({ pending: (await box.pending()).includes(Q[0]), withdrawn: (await box.journal(run)).withdrawn !== undefined, released: events.includes("release 1") });
        events.push(`leave ${run.name}`);
      });
      old = await waitingAttempt(box, queue, Q[0]);
      assert.deepEqual(await box.pending(), []);
      events.length = 0;

      const woke = await box.wake(raised, {
        at: 60,
        slotWaits: queue,
        cloud: {
          room: 2,
          fire: async (run, payload) => {
            events.push(`fire ${run.name}`);
            box.fired.push({ run, payload });
            return { session: "session_1" };
          },
        },
      });

      assert.deepEqual(firedFor(box), [[Q[0]]], woke.said);
      const next = box.fired[0]!.run;
      assert.notEqual(next.name, old.name);
      assert.equal(box.launched.length, 1, "no second box session for the question");
      assert.deepEqual(queue.left, [{ run: old.name, unit: unitOf(old) }]);
      assert.deepEqual(events, [`leave ${old.name}`, "release 1", "take 2", `fire ${next.name}`]);
      assert.deepEqual(atLeave, [{ pending: true, withdrawn: false, released: false }]);
      assert.deepEqual(atRelease, [{ withdrawn: true, unit: "terminal" }]);
      assert.deepEqual(
        { state: woke.state, runs: woke.runs, pending: woke.pending, failed: woke.failed, notNeeded: woke.notNeeded, concerns: woke.concerns, standing: woke.standing },
        { state: "started", runs: [next.name], pending: [], failed: [], notNeeded: [], concerns: [], standing: [] },
        woke.said,
      );
      assert.ok(woke.said.includes(old.name), `the reply names the withdrawn attempt: ${woke.said}`);
      assert.doesNotMatch(woke.said, /Concerns|Standing/);
      assert.deepEqual(await box.pending(), []);
      const gone = await box.journal(old);
      assert.equal(gone.withdrawn?.at, new Date(T0.getTime() + 60 * SECOND).toISOString());
      assert.equal(gone.withdrawn?.reason, "moved to a free cloud place");
      assert.equal(gone.outcome, undefined);
      const moved = await box.journal(next);
      assert.deepEqual({ route: moved.route, questions: moved.questions, ticket: moved.leaseTicket, keepOnBox: moved.keepOnBox }, { route: "cloud", questions: [Q[0]], ticket: "2", keepOnBox: undefined });

      for (const [at, reported] of [[600, undefined], [660, "ok"], [720, undefined]] as const) {
        const later = await box.wake([], { at, slotWaits: queue, cloud: { room: 2 }, reported: () => reported });

        assert.deepEqual({ concerns: later.concerns, standing: later.standing, runs: later.runs }, { concerns: [], standing: [], runs: [] }, later.said);
      }
      assert.deepEqual({ fired: box.fired.length, launched: box.launched.length, left: queue.left.length }, { fired: 1, launched: 1, left: 1 });
      assert.deepEqual({ recorded: box.recorded, told: box.told }, { recorded: [], told: [] });
      assert.equal((await box.journal(old)).outcome, undefined);
    }, guard);
  }
});

test("6.11, 6.2 · a withdrawal cut off after its journal says withdrawn and before its lease is released is finished by the next wake, which releases the lease, records and tells no failure and starts the question again", async () => {
  const events: string[] = [];
  let failures = 1;
  const guard = watchedGuard(() => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("the lease store is unavailable");
    }
  }, events);

  await withBox(async (box) => {
    const queue = slotQueue(box);
    const old = await waitingAttempt(box, queue, Q[0]);

    await box.wake([], { at: 60, slotWaits: queue, cloud: { room: 1 } }).catch(() => undefined);

    assert.notEqual((await box.journal(old)).withdrawn, undefined, "the journal says withdrawn before the release is tried");
    assert.equal(events.includes("release 1"), false);
    assert.deepEqual(await box.pending(), [Q[0]]);
    assert.equal(box.fired.length, 0);

    const woke = await box.wake([], { at: 600, slotWaits: queue });

    assert.ok(events.includes("release 1"), events.join(" | "));
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [Q[0]]], woke.said);
    assert.deepEqual({ state: woke.state, pending: woke.pending, concerns: woke.concerns, standing: woke.standing }, { state: "started", pending: [], concerns: [], standing: [] }, woke.said);
    assert.deepEqual({ recorded: box.recorded, told: box.told }, { recorded: [], told: [] });
    assert.equal((await box.journal(old)).outcome, undefined);
  }, guard);
});

test("6.11 · with fewer cloud places than waiting attempts, the oldest move first, ahead of a question not yet started, and the rest keep their box attempts", async () => {
  await withBox(async (box) => {
    const queue = slotQueue(box);
    const questions = Array.from({ length: 11 }, (_, at) => `question_31${String(at + 1).padStart(10, "0")}`);
    const runs: PrepRun[] = [];
    for (const [at, question] of questions.entries()) runs.push(await started(box, question, { at }));
    for (const run of [runs[1]!, runs[2]!, runs[9]!]) queue.queued.add(run.name);
    const fresh = "question_310000000099";

    const woke = await box.wake([fresh], { at: 60, slotWaits: queue, cloud: { room: 2 } });

    assert.deepEqual(firedFor(box), [[questions[1]], [questions[2]]], woke.said);
    assert.deepEqual(box.launched.slice(11).map(({ questions: ids }) => ids), [[fresh]], "the unstarted question takes a box session");
    assert.deepEqual(queue.left.map(({ run }) => run), [runs[1]!.name, runs[2]!.name]);
    assert.equal((await box.journal(runs[9]!)).withdrawn, undefined);
    assert.ok(woke.said.includes(runs[1]!.name) && woke.said.includes(runs[2]!.name), woke.said);
    assert.deepEqual(woke.pending, []);
  });
});

test("6.11 · only a waiting attempt on a question the cloud can take moves: one holding a slot or in no queue, and one for another project's question, keep their box sessions", async () => {
  await withBox(async (box) => {
    const queue = slotQueue(box);
    const holding = await started(box, Q[0], { places });
    const theirs = await waitingAttempt(box, queue, `other:${Q[1]}`, { places });
    const own = await waitingAttempt(box, queue, Q[2], { places });

    const woke = await box.wake([Q[0], `other:${Q[1]}`], { at: 60, places, slotWaits: queue, cloud: { room: 3 } });

    assert.deepEqual(firedFor(box), [[Q[2]]], woke.said);
    assert.deepEqual(queue.left.map(({ run }) => run), [own.name]);
    assert.equal(box.launched.length, 3);
    assert.deepEqual(woke.pending, [Q[0], `other:${Q[1]}`]);
    assert.deepEqual([(await box.journal(holding)).withdrawn, (await box.journal(theirs)).withdrawn], [undefined, undefined]);
  });
});

for (const { when, cloud, unreadable, taken } of [
  { when: "the cloud has no room", cloud: { room: 0 }, unreadable: false, taken: false },
  { when: "there is no cloud", cloud: undefined, unreadable: false, taken: false },
  { when: "the cloud's one place is held by a live cloud prep", cloud: { room: 1 }, unreadable: false, taken: true },
  { when: "the engine-slots queue cannot be read", cloud: { room: 2 }, unreadable: true, taken: false },
]) {
  test(`6.11 · a waiting attempt keeps its box session and its question stays pending while ${when}; a later wake with room and a readable queue moves it`, async () => {
    await withBox(async (box) => {
      const queue = slotQueue(box);
      if (taken) await box.wake([Q[1]], { cloud: { room: 1 } });
      const fires = box.fired.length;
      const run = await waitingAttempt(box, queue, Q[0], taken ? { cloud: { room: 1 } } : {});
      queue.unreadable = unreadable;

      const kept = await box.wake([Q[0]], { ...quiet, at: 60, slotWaits: queue, ...(cloud === undefined ? {} : { cloud }) });

      assert.deepEqual({ state: kept.state, pending: kept.pending, left: queue.left, fired: box.fired.length, launched: box.launched.length }, { state: "running", pending: [Q[0]], left: [], fired: fires, launched: 1 }, kept.said);
      assert.equal((await box.journal(run)).withdrawn, undefined);

      queue.unreadable = false;
      const moved = await box.wake([], { ...quiet, at: 120, slotWaits: queue, cloud: { room: 2 } });

      assert.deepEqual(queue.left.map((one) => one.run), [run.name], moved.said);
      assert.deepEqual(firedFor(box).slice(fires), [[Q[0]]], moved.said);
      assert.deepEqual(moved.pending, []);
    });
  });
}

test("6.11 · an attempt started on the box because its question's cloud attempt failed, or whose cloud fire failed, is journaled to stay there and is never moved back, while an ordinary waiting one moves", async () => {
  await withBox(async (box) => {
    const queue = slotQueue(box);
    await box.wake([Q[0]], { cloud: { room: 2 } });
    const failed = box.fired[0]!.run;
    await box.wake([], { at: 60, cloud: { room: 0 }, reported: (attempt) => (attempt === failed.name ? "failed" : undefined) });
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]]], "the failed cloud attempt's question starts on the box");
    const retried = box.launched[0]!;
    await box.unitStarts(retried, 4100);
    queue.queued.add(retried.name);
    const unfired = await waitingAttempt(box, queue, Q[1], { at: 70, cloud: { room: 2, fire: async () => { throw new Error("HTTP 503"); } } });
    const ordinary = await waitingAttempt(box, queue, Q[2], { at: 80 });

    assert.deepEqual(
      [(await box.journal(retried)).keepOnBox, (await box.journal(unfired)).keepOnBox, (await box.journal(ordinary)).keepOnBox],
      [true, true, undefined],
    );

    const woke = await box.wake([], { ...quiet, at: 120, slotWaits: queue, cloud: { room: 3 } });

    assert.deepEqual(queue.left.map(({ run }) => run), [ordinary.name], woke.said);
    assert.deepEqual(firedFor(box).slice(1), [[Q[2]]], woke.said);
    assert.equal(box.launched.length, 3);
  });
});

test("6.11, 6.2 · a waiting attempt whose unit cannot be stopped keeps running and its lease, is not marked withdrawn or failed and is named in the reply, and the cloud place goes to the next waiting one", async () => {
  const events: string[] = [];
  await withBox(async (box) => {
    const queue = slotQueue(box);
    const stuck = await waitingAttempt(box, queue, Q[0]);
    await waitingAttempt(box, queue, Q[1], { at: 10 });
    queue.unstoppable.add(stuck.name);
    events.length = 0;

    const woke = await box.wake([Q[0]], { at: 60, slotWaits: queue, cloud: { room: 1 } });

    assert.deepEqual(firedFor(box), [[Q[1]]], woke.said);
    assert.deepEqual(events, ["release 2", "take 3"], "only the stopped attempt's lease is released");
    const journal = await box.journal(stuck);
    assert.deepEqual({ withdrawn: journal.withdrawn, outcome: journal.outcome }, { withdrawn: undefined, outcome: undefined });
    assert.deepEqual({ pending: woke.pending, failed: woke.failed, concerns: woke.concerns }, { pending: [Q[0]], failed: [], concerns: [] }, woke.said);
    assert.deepEqual({ recorded: box.recorded, told: box.told }, { recorded: [], told: [] });
    assert.ok(woke.said.includes(stuck.name), `the reply names the attempt it could not stop: ${woke.said}`);
  }, watchedGuard(() => undefined, events));
});

for (const { why, refuse } of [
  { why: "another machine holds its lease", refuse: async () => undefined },
  { why: "the lease store is out", refuse: async () => { throw new Error("the lease store is unavailable"); } },
]) {
  test(`6.11, 6.2 · a withdrawn attempt's question whose next attempt cannot start because ${why} stays in pending.json and pending, with no failure, and a later wake starts it`, async () => {
    const guard = inMemoryLeaseGuard();
    let refusing = false;
    await withBox(async (box) => {
      const queue = slotQueue(box);
      const old = await waitingAttempt(box, queue, Q[0]);
      refusing = true;

      const woke = await box.wake([], { at: 60, slotWaits: queue, cloud: { room: 1 } });

      assert.notEqual((await box.journal(old)).withdrawn, undefined, woke.said);
      assert.deepEqual({ pending: woke.pending, saved: await box.pending(), fired: box.fired.length, launched: box.launched.length }, { pending: [Q[0]], saved: [Q[0]], fired: 0, launched: 1 }, woke.said);

      refusing = false;
      const later = await box.wake([], { at: 120, slotWaits: queue, cloud: { room: 1 } });

      assert.deepEqual(firedFor(box), [[Q[0]]], later.said);
      assert.deepEqual({ pending: later.pending, saved: await box.pending(), concerns: later.concerns, standing: later.standing }, { pending: [], saved: [], concerns: [], standing: [] }, later.said);
      assert.deepEqual({ recorded: box.recorded, told: box.told }, { recorded: [], told: [] });
    }, { takeLease: async (run) => (refusing ? refuse() : guard.takeLease(run)), releaseLease: guard.releaseLease });
  });
}

for (const cloud of [undefined, { room: 2 }]) {
  test(`6.12 · with ${cloud === undefined ? "no cloud" : "cloud room"}, a later wake withdraws a waiting attempt whose question needs no prep, starts nothing for it, takes the question out of pending.json and names it in notNeeded and the reply, leaving an attempt that is not waiting alone`, async () => {
    const events: string[] = [];
    await withBox(async (box) => {
      const queue = slotQueue(box);
      const closed = await waitingAttempt(box, queue, Q[0]);
      const running = await started(box, Q[1], { at: 10 });
      await box.wake([Q[0]], { at: 20 });
      assert.deepEqual(await box.pending(), [Q[0]]);
      queue.closed.add(Q[0]);
      queue.closed.add(Q[1]);
      events.length = 0;

      const woke = await box.wake([], { at: 60, slotWaits: queue, ...(cloud === undefined ? {} : { cloud }) });

      assert.deepEqual(queue.left, [{ run: closed.name, unit: unitOf(closed) }], woke.said);
      assert.deepEqual(events, ["release 1"]);
      assert.deepEqual({ fired: box.fired.length, launched: box.launched.length }, { fired: 0, launched: 2 });
      assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending, notNeeded: woke.notNeeded }, { state: "idle", runs: [], pending: [], notNeeded: [Q[0]] }, woke.said);
      assert.ok(woke.said.includes(Q[0]), woke.said);
      assert.deepEqual(await box.pending(), []);
      const journal = await box.journal(closed);
      assert.equal(journal.withdrawn?.at, new Date(T0.getTime() + 60 * SECOND).toISOString());
      assert.equal(journal.withdrawn?.reason, "its question no longer needs prep");
      assert.equal(journal.outcome, undefined);
      assert.equal((await box.journal(running)).withdrawn, undefined);

      const later = await box.wake([], { at: 600, slotWaits: queue, ...(cloud === undefined ? {} : { cloud }) });

      assert.deepEqual({ concerns: later.concerns, standing: later.standing, launched: box.launched.length, fired: box.fired.length }, { concerns: [], standing: [], launched: 2, fired: 0 }, later.said);
      assert.deepEqual({ recorded: box.recorded, told: box.told }, { recorded: [], told: [] });
    }, watchedGuard(() => undefined, events));
  });
}

test("6.12 · a waiting attempt for a question this wake is itself given is kept, however little it is needed; a later wake not given it drops it", async () => {
  await withBox(async (box) => {
    const queue = slotQueue(box);
    const run = await waitingAttempt(box, queue, Q[0]);
    queue.closed.add(Q[0]);

    const given = await box.wake([Q[0]], { at: 60, slotWaits: queue });

    assert.deepEqual({ state: given.state, pending: given.pending, notNeeded: given.notNeeded, left: queue.left }, { state: "running", pending: [Q[0]], notNeeded: [], left: [] }, given.said);

    const later = await box.wake([], { at: 120, slotWaits: queue });

    assert.deepEqual(queue.left.map((one) => one.run), [run.name], later.said);
    assert.deepEqual({ pending: later.pending, notNeeded: later.notNeeded }, { pending: [], notNeeded: [Q[0]] }, later.said);
  });
});

test("6.12 · a waiting attempt whose question needs no prep and whose unit cannot be stopped keeps running and its lease: the question stays pending and out of notNeeded, nothing starts for it and the reply names the attempt", async () => {
  const events: string[] = [];
  await withBox(async (box) => {
    const queue = slotQueue(box);
    const stuck = await waitingAttempt(box, queue, Q[0]);
    await box.wake([Q[0]], { at: 20 });
    queue.closed.add(Q[0]);
    queue.unstoppable.add(stuck.name);
    events.length = 0;

    const woke = await box.wake([], { at: 60, slotWaits: queue, cloud: { room: 2 } });

    assert.deepEqual(queue.left.map(({ run }) => run), [stuck.name], woke.said);
    assert.deepEqual({ notNeeded: woke.notNeeded, pending: woke.pending, saved: await box.pending(), state: woke.state }, { notNeeded: [], pending: [Q[0]], saved: [Q[0]], state: "running" }, woke.said);
    assert.deepEqual(events, [], "its lease is not released");
    assert.deepEqual({ fired: box.fired.length, launched: box.launched.length }, { fired: 0, launched: 1 });
    const journal = await box.journal(stuck);
    assert.deepEqual({ withdrawn: journal.withdrawn, outcome: journal.outcome }, { withdrawn: undefined, outcome: undefined });
    assert.ok(woke.said.includes(stuck.name), `the reply names the attempt it could not stop: ${woke.said}`);
  }, watchedGuard(() => undefined, events));
});

for (const { wanted, closed, cloud } of [
  { wanted: "move", closed: false, cloud: { room: 1 } },
  { wanted: "drop", closed: true, cloud: undefined },
]) {
  test(`6.11, 6.12 · a wake whose only event is an attempt it could not stop to ${wanted} it answers running and names it`, async () => {
    await withBox(async (box) => {
      const queue = slotQueue(box);
      const stuck = await waitingAttempt(box, queue, Q[0]);
      queue.unstoppable.add(stuck.name);
      if (closed) queue.closed.add(Q[0]);

      const woke = await box.wake([], { at: 60, slotWaits: queue, ...(cloud === undefined ? {} : { cloud }) });

      assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending, failed: woke.failed, notNeeded: woke.notNeeded }, { state: "running", runs: [], pending: [], failed: [], notNeeded: [] }, woke.said);
      assert.ok(woke.said.includes(stuck.name), woke.said);
    });
  });
}

test("6.11 · a waiting attempt journaled with several questions keeps its box session though the cloud has room, while a one-question one beside it moves", async () => {
  await withBox(async (box) => {
    const queue = slotQueue(box);
    const shared = await waitingAttempt(box, queue, Q[0]);
    const single = await waitingAttempt(box, queue, Q[2], { at: 10 });
    await writeFile(path.join(box.dir, `${shared.name}.questions.json`), JSON.stringify({ ...(await box.journal(shared)), questions: [Q[0], Q[1]] }));

    const woke = await box.wake([], { at: 60, slotWaits: queue, cloud: { room: 2 } });

    assert.deepEqual(queue.left.map(({ run }) => run), [single.name], woke.said);
    assert.deepEqual(firedFor(box), [[Q[2]]], woke.said);
    assert.equal((await box.journal(shared)).withdrawn, undefined);
    assert.equal(box.launched.length, 2);
  });
});
