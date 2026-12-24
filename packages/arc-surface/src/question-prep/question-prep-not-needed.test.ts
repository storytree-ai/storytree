import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { Q, SECOND, T0, withBox, type Box } from "./testing/question-prep.js";

const HOUR = 3_600;

const amongThose = (done: readonly string[]) => async (asked: readonly string[]) => asked.filter((question) => done.includes(question));

const sorted = (ids: readonly string[] | undefined): string[] | undefined => (ids === undefined ? undefined : [...ids].sort());

const journalled = async (box: Box, name: string) => box.journal({ ...box.launched[0]!, name });

test("6.10 · a wake asks once, after earlier attempts settle and before anything starts, about the ids earlier wakes left whose own attempt is not running, never an id it is given; those it is answered start nothing, leave pending.json and are named in notNeeded and the said line, while the rest start and a running one stays pending unasked", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], Q[1], Q[2]]);
    const [first, second, third] = box.launched;
    await box.unitStarts(first!, 4242);
    await box.unitStarts(second!, 4343);
    await box.unitStarts(third!, 4444);
    await box.wake([Q[0], Q[1], Q[2]], { at: 30 });
    await box.unitEnds(second!, 0);
    await box.unitEnds(third!, 0);

    const asked: { ids: readonly string[]; settled: (string | undefined)[]; launches: number }[] = [];
    const woke = await box.wake([Q[3], Q[4]], {
      at: 60,
      notNeeded: async (ids) => {
        asked.push({ ids, settled: [(await box.journal(second!)).outcome?.state, (await box.journal(third!)).outcome?.state], launches: box.launched.length });
        return amongThose([Q[0], Q[1], Q[3]])(ids);
      },
    });

    assert.deepEqual(asked.map((one) => ({ ...one, ids: sorted(one.ids) })), [{ ids: [Q[1], Q[2]], settled: ["succeeded", "succeeded"], launches: 3 }]);
    assert.deepEqual(box.launched.slice(3).map(({ questions }) => questions), [[Q[2]], [Q[3]], [Q[4]]]);
    assert.deepEqual(
      { state: woke.state, runs: woke.runs, pending: woke.pending, notNeeded: woke.notNeeded },
      { state: "started", runs: box.launched.slice(3).map(({ name }) => name), pending: [Q[0]], notNeeded: [Q[1]] },
      woke.said,
    );
    assert.deepEqual(await box.pending(), [Q[0]]);
    assert.ok(woke.said.includes(Q[1]), `the said line names ${Q[1]}: ${woke.said}`);
  });
});

test("6.10 · an id a wake is given is never asked about and starts, even when also left in pending.json or put back by a failed cloud attempt, whose failure stays unresolved in Concerns", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    const old = box.fired[0]!.run;
    await writeFile(path.join(box.dir, "pending.json"), JSON.stringify([Q[1], Q[2]]));
    const asked: (readonly string[])[] = [];

    const woke = await box.wake([Q[0], Q[1], Q[3]], {
      at: 2 * HOUR + 1,
      cloud: { room: 0 },
      reported: () => undefined,
      notNeeded: async (ids) => {
        asked.push(ids);
        return ids;
      },
    });

    assert.deepEqual(asked.map(sorted), [[Q[2]]], woke.said);
    assert.deepEqual(box.launched.flatMap(({ questions }) => questions).sort(), [Q[0], Q[1], Q[3]], woke.said);
    assert.deepEqual({ state: woke.state, pending: woke.pending, notNeeded: woke.notNeeded }, { state: "started", pending: [], notNeeded: [Q[2]] }, woke.said);
    assert.deepEqual(woke.concerns?.map(({ run }) => run), [old.name], woke.said);
    assert.equal((await box.journal(old)).resolvedAt, undefined);
    assert.deepEqual(await box.pending(), []);
  });
});

test("6.10 · an id given again while its own attempt runs stays pending; once that attempt succeeds and the question needs no prep, the end-mark wake with no ids starts no second attempt, drops it from pending.json and names it", async () => {
  await withBox(async (box) => {
    const first = await box.wake([Q[0]]);
    assert.deepEqual(first.notNeeded, [], "a wake given no way to read the need drops nothing");
    const run = box.launched[0]!;
    await box.unitStarts(run, 4242);

    const during = await box.wake([Q[0]], { at: 60, notNeeded: amongThose([Q[0]]) });
    assert.deepEqual({ state: during.state, pending: during.pending, notNeeded: during.notNeeded }, { state: "running", pending: [Q[0]], notNeeded: [] }, during.said);
    assert.deepEqual(await box.pending(), [Q[0]]);

    await box.unitEnds(run, 0);
    const woke = await box.wake([], { at: 180, notNeeded: amongThose([Q[0]]) });

    assert.equal((await box.journal(run)).outcome?.state, "succeeded");
    assert.equal(box.launched.length, 1, "no second attempt");
    assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending, notNeeded: woke.notNeeded }, { state: "idle", runs: [], pending: [], notNeeded: [Q[0]] }, woke.said);
    assert.ok(woke.said.includes(Q[0]), woke.said);
    assert.deepEqual(await box.pending(), []);
  });
});

test("6.10, 6.5 · a cloud attempt past its deadline whose question needs no prep starts no box attempt: its failure is recorded and told once and it is resolved, standing in neither Concerns nor Standing on that wake or a later one", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    const old = box.fired[0]!.run;
    const quiet = { cloud: { room: 2 }, reported: () => undefined, notNeeded: amongThose([Q[0]]) };

    const woke = await box.wake([], { ...quiet, at: 2 * HOUR + 1 });

    assert.deepEqual({ launched: box.launched.length, fired: box.fired.length }, { launched: 0, fired: 1 });
    assert.deepEqual({ state: woke.state, pending: woke.pending, notNeeded: woke.notNeeded }, { state: "idle", pending: [], notNeeded: [Q[0]] }, woke.said);
    assert.deepEqual(box.recorded.map(({ outcome, attempt }) => ({ outcome, attempt })), [{ outcome: "failed", attempt: old.name }]);
    assert.deepEqual(box.told.map(({ about, attempt }) => ({ about, attempt })), [{ about: Q[0], attempt: old.name }]);
    assert.deepEqual({ concerns: woke.concerns, standing: woke.standing }, { concerns: [], standing: [] }, woke.said);
    assert.doesNotMatch(woke.said, /Concerns|Standing/);
    assert.equal((await box.journal(old)).resolvedAt, new Date(T0.getTime() + (2 * HOUR + 1) * SECOND).toISOString());

    const later = await box.wake([], { ...quiet, at: 3 * HOUR });

    assert.deepEqual({ concerns: later.concerns, standing: later.standing }, { concerns: [], standing: [] }, later.said);
    assert.equal(box.told.length, 1);
  });
});

test("6.10, 6.5 · a cloud attempt past its deadline whose question still needs prep is retried on the box and stands in Concerns, then Standing", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    const old = box.fired[0]!.run;
    const quiet = { cloud: { room: 2 }, reported: () => undefined, notNeeded: amongThose([]) };

    const woke = await box.wake([], { ...quiet, at: 2 * HOUR + 1 });

    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]]]);
    assert.deepEqual({ concerns: woke.concerns?.map(({ run }) => run), notNeeded: woke.notNeeded }, { concerns: [old.name], notNeeded: [] });
    assert.equal((await box.journal(old)).resolvedAt, undefined);

    await box.unitStarts(box.launched[0]!, 4242);
    const later = await box.wake([], { ...quiet, at: 2 * HOUR + 60 });

    assert.deepEqual(later.standing?.map(({ run }) => run), [old.name]);
  });
});

test("6.10 · a wake that drops questions resolves each earlier failed attempt all of whose questions it dropped, taking it out of Standing, and leaves one holding a question it did not drop", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], Q[1], Q[2]], { launch: (run) => { box.launched.push(run); throw new Error("spawn EAGAIN"); } });
    const [alone, untouched, shared] = box.launched.map(({ name }) => name) as [string, string, string];
    const file = path.join(box.dir, `${shared}.questions.json`);
    const journal = JSON.parse(await readFile(file, "utf8")) as { outcome: object };
    const both = [Q[2], Q[3]];
    await writeFile(file, JSON.stringify({ ...journal, questions: both, outcome: { ...journal.outcome, questions: both }, surfacedQuestions: both }));

    await writeFile(path.join(box.dir, "pending.json"), JSON.stringify([Q[0], Q[2]]));
    const woke = await box.wake([], { at: 60, notNeeded: amongThose([Q[0], Q[2]]) });

    assert.deepEqual(woke.standing?.map(({ run }) => run), [untouched, shared], woke.said);
    assert.equal((await journalled(box, alone)).resolvedAt, new Date(T0.getTime() + 60 * SECOND).toISOString());
    assert.equal((await journalled(box, untouched)).resolvedAt, undefined);
    assert.equal((await journalled(box, shared)).resolvedAt, undefined);

    await writeFile(path.join(box.dir, "pending.json"), JSON.stringify(both));
    const whole = await box.wake([], { at: 120, notNeeded: amongThose(both) });

    assert.deepEqual(whole.standing?.map(({ run }) => run), [untouched], whole.said);
    assert.equal((await journalled(box, shared)).resolvedAt, new Date(T0.getTime() + 120 * SECOND).toISOString());
    assert.equal(box.launched.length, 3, "none of the dropped ids started");
  });
});
