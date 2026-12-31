import assert from "node:assert/strict";
import { test } from "node:test";

import { type News, type Timers } from "@storytree/forest/page-reading";

import { forestReading } from "@storytree/forest";

type AnnotatedTree = Parameters<Parameters<typeof forestReading>[0]["onTree"]>[0];

const tree: AnnotatedTree = { arcs: [], stories: [] } as unknown as AnnotatedTree;

function handTimers(): Timers & { tick(): Promise<void> } {
  const runs: (() => void)[] = [];
  return {
    now: () => 0,
    every(ms, run) {
      if (ms === 2_000) runs.push(run);
      return () => runs.splice(runs.indexOf(run), 1);
    },
    async tick() {
      for (const run of runs) run();
      await settle();
    },
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
}

function clockTimers(): Timers & { at: number; tick(): Promise<void> } {
  const runs: (() => void)[] = [];
  return {
    at: 0,
    now() { return this.at; },
    every(ms, run) {
      if (ms === 2_000) runs.push(run);
      return () => runs.splice(runs.indexOf(run), 1);
    },
    async tick() {
      for (const run of [...runs]) run();
      await settle();
    },
  };
}

const survey = { "story-shop": { files: [{ path: "src/claim.ts", lines: 1 }], imports: [] } };

const merged = {
  seq: 1, project: "shop", at: "2026-10-06T00:00:00Z", session: "observer", source: "tool",
  kind: "merged", increment: "increment_1", holder: "builder", branch: "work", pr: 1,
} satisfies News["lines"][number];
const closed = {
  seq: 2, project: "shop", at: merged.at, session: "builder", source: "tool",
  kind: "closed", increment: "increment_1", disposition: "landed",
} satisfies News["lines"][number];
const increment: News["changes"][number] = {
  seq: 1, recordId: "increment_1", type: "increment", action: "updated",
  record: {
    id: "increment_1", type: "increment", version: 2, createdAt: merged.at, updatedAt: merged.at,
    fields: { arc: "arc_1", title: "New code", objective: "New code", body: "New code", status: "closed", outcome: { date: "2026-10-06", disposition: "landed", pr: "1" } },
  },
};

test("3.119 · the pins are read at the start and handed on with the tree, and read again when news holds a pin's change; news without one draws the pins held", async () => {
  const pin = (n: number) => ({ pin: { id: `pin_${n}` } }) as never;
  let pinReads = 0;
  let next: unknown[] = [];
  const timers = handTimers();
  const drawn: unknown[] = [];
  const reading = forestReading({
    project: "shop",
    reads: {
      changesSince: async () => { const changes = next; next = []; return { changes: changes as never, cursor: 0 }; },
      linesSince: async () => ({ lines: [], cursor: 0 }),
      projectTree: async () => tree,
      pins: async () => [pin(++pinReads)],
    },
    timers,
    onTree: (_tree, _news, _survey, pins) => { drawn.push(pins); },
    onError: () => {},
  });
  await settle();
  assert.deepEqual(drawn, [[pin(1)]], "read at the start");
  next = [{ seq: 1, type: "note", recordId: "note_1", action: "created", record: { fields: {} } }];
  await timers.tick();
  assert.equal(pinReads, 1, "a note's change reads no pins");
  next = [{ seq: 2, type: "pin", recordId: "pin_2", action: "created", record: { fields: {} } }];
  await timers.tick();
  assert.equal(pinReads, 2);
  assert.deepEqual(drawn.at(-1), [pin(2)], "a pin's change reads them again");
  reading.stop();
});

test("3.119 · the pins are read again with each survey, after it, so each is judged against it; pins read the same draw nothing again, a pin gone stale draws again", async () => {
  const live = { pin: { id: "pin_1" } } as never, stale = { pin: { id: "pin_1" }, stale: "gone" } as never;
  const answers = [[live], [live], [live], [stale]];
  let reads = 0;
  let poke = true;
  let cursor = 0;
  const order: string[] = [];
  const timers = clockTimers();
  const landed: unknown[] = [];
  const reading = forestReading({
    project: "shop",
    reads: {
      changesSince: async () => poke ? (poke = false, { changes: [{ seq: ++cursor, type: "capability" } as never], cursor }) : { changes: [], cursor },
      linesSince: async () => ({ lines: [], cursor: 0 }),
      projectTree: async () => tree,
      codeSurvey: async () => { order.push("survey"); return survey; },
      pins: async () => { order.push("pins"); return answers[Math.min(reads++, answers.length - 1)]!; },
    },
    timers,
    onTree: (_read, news, _survey, pins) => { if (news.changes.length === 0) landed.push(pins); },
    onError: () => {},
  });
  await settle();
  await settle();
  assert.deepEqual(order.slice(1), ["survey", "pins", "survey", "pins"], "after the start's read, each survey's pins are read once it is in");
  assert.deepEqual(landed, [[live]], "the first survey draws with its pins; the second, its pins read the same, draws nothing again");

  poke = true;
  timers.at = 10_000;
  await timers.tick();
  await timers.tick();
  await settle();
  assert.deepEqual(landed, [[live], [stale]], "the survey unchanged, a pin gone stale draws again");
  reading.stop();
});

test("3.119 · of pins reads overlapping, only the newest asked is drawn; a failed read is reported, and one landing after the reading stops draws nothing", async () => {
  const pin = (id: string) => ({ pin: { id } }) as never;
  const asked: { resolve: (pins: readonly never[]) => void; reject: (error: Error) => void }[] = [];
  let next: unknown[] = [];
  const timers = handTimers();
  const drawn: unknown[] = [];
  const errors: unknown[] = [];
  const reading = forestReading({
    project: "shop",
    reads: {
      changesSince: async () => { const changes = next; next = []; return { changes: changes as never, cursor: 0 }; },
      linesSince: async () => ({ lines: [], cursor: 0 }),
      projectTree: async () => tree,
      pins: () => new Promise((resolve, reject) => { asked.push({ resolve, reject }); }),
    },
    timers,
    onTree: (_tree, _news, _survey, pins) => { drawn.push(pins); },
    onError: (error) => errors.push(error),
  });
  const pinNews = async () => {
    next = [{ seq: 1, type: "pin", recordId: "pin_1", action: "created", record: { fields: {} } }];
    await timers.tick();
  };
  await settle();
  await pinNews();
  assert.equal(asked.length, 2);
  asked[1]!.resolve([pin("newer")]);
  await settle();
  asked[0]!.resolve([pin("older")]);
  await settle();
  assert.deepEqual(drawn.at(-1), [pin("newer")], "the older read landing last is not drawn");

  await pinNews();
  asked[2]!.reject(new Error("library gone"));
  await settle();
  assert.deepEqual(errors.map((error) => (error as Error).message), ["library gone"]);

  await pinNews();
  const before = drawn.length;
  reading.stop();
  asked[3]!.resolve([pin("late")]);
  await settle();
  assert.equal(drawn.length, before, "a read landing after the stop draws nothing");
});
