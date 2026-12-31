import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import type { Line } from "@storytree/library";
import type { DayWindow } from "../work-states/work-reads.js";
import { readBoard } from "./reads.js";
import { watchBoard } from "./live-board.js";
import type { BoardSnapshot } from "./board.js";
import type { BoardState } from "./live-board.js";
import type { BoardReads } from "./reads.js";
import { record } from "../testing/records.js";
import { scriptedReading } from "../testing/reading.js";

function until(check: () => boolean): Promise<boolean> {
  return waitUntil(check, 10_000, `the board to reach ${check}`);
}

test("8.3 the public watched board ages a holder at the user's idle-after setting without new lines", async () => {
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  const increment = record("inc_1", "increment", { arc: "arc_1", title: "Draw lanes", objective: "Draw", body: "Draw", status: "active" });
  const start = Date.parse("2026-09-29T10:00:00Z");
  const at = new Date(start).toISOString();
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 1 }),
    linesSince: async () => ({ lines: [], cursor: 2 }),
    boardArcs: async () => [{ arc, increments: [increment], questions: [], state: "active" }], closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
    idleAfterMs: async () => 10 * 60_000,
  };
  const reading = scriptedReading();
  reading.fold = {
    sessions: () => [{ session: "s", label: "Codex", startedAt: at, lastSeenAt: at, hooksRunning: true }],
    claims: ({ now, quietMs = 5 * 60_000 }) => [{ session: "s", label: "Codex", increment: "inc_1", reason: "draw the lanes", since: at, holder: now.getTime() - start > quietMs ? "idle" : "live" }],
    openPull: () => undefined,
  };
  let now = start + 5 * 60_000;
  let state: BoardState | undefined;
  const watcher = watchBoard({ project: "p", reads, reading, timers: { now: () => now, every: () => () => {} }, onState: (next) => { state = next; } });
  try {
    await until(() => state?.board?.lanes[0]?.agents.length === 1);
    assert.equal(state?.board?.lanes[0]?.state, "in-progress");
    now = start + 15 * 60_000;
    reading.tick(now);
    assert.equal(state?.board?.lanes[0]?.state, "idle");
    assert.equal(state?.board?.lanes[0]?.chip, "in progress · idle 15 min");
  } finally {
    watcher.stop();
  }
});

test("8.4 the open board re-reads the work only when its news holds an arc, increment or question change: lines alone, or other records, redraw it from what it has; the board reads the work itself at once, and again for news past what the page held when it opened", async () => {
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  const increment = record("inc_1", "increment", { arc: "arc_1", title: "Draw lanes", objective: "Draw", body: "Draw", status: "active" });
  const start = Date.parse("2026-09-29T10:00:00Z");
  const at = new Date(start).toISOString();
  let seq = 0;
  const line = (kind: "session-started" | "claimed"): Line => (kind === "claimed"
    ? { kind, source: "tool", harness: "codex", session: "s", increment: "inc_1", reason: "draw the lanes", seq: ++seq, at, project: "p" }
    : { kind, source: "hook", harness: "codex", session: "s", seq: ++seq, at, project: "p" });
  const change = (type: string, recordId: string) => ({ seq: ++seq, recordId, type, action: "updated" as const, record: record(recordId, type as never, {} as never) });
  const holding = { claims: [{ session: "s", label: "Codex", increment: "inc_1", reason: "draw the lanes", since: at, holder: "live" as const }],
    sessions: [{ session: "s", label: "Codex", startedAt: at, lastSeenAt: at, hooksRunning: true }] };
  const reading = scriptedReading();
  const asked = { boardArcs: 0, holds: 0 };
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => { asked.boardArcs++; return [{ arc, increments: [increment], questions: [], state: "active" }]; }, closedArcs: async () => [],
    holds: async () => { asked.holds++; return { waits: {}, heldOn: {} }; },
  };
  let state: BoardState | undefined;
  let drawn = 0;
  const watcher = watchBoard({ project: "p", reads, reading, timers: { now: () => start + 60_000, every: () => () => {} },
    onState: (next) => { state = next; drawn++; } });
  try {
    await until(() => state?.status === "ready" && asked.boardArcs === 1);
    await reading.news({ lines: [line("session-started")], changes: [change("arc", "arc_1")] });
    await until(() => asked.boardArcs === 2);
    assert.deepEqual(asked, { boardArcs: 2, holds: 2 }, "the board reads the work at once, and again for the first news's arc change, which may be newer");

    let before = drawn;
    await reading.news({ lines: [line("claimed")] }, holding);
    await until(() => drawn > before);
    assert.equal(state?.board?.lanes[0]?.agents.length, 1, "the new claim is drawn");
    assert.deepEqual(asked, { boardArcs: 2, holds: 2 }, "lines alone read no work");

    before = drawn;
    await reading.news({ changes: [change("health", "health_contract_1_verified")] });
    await until(() => drawn > before);
    assert.deepEqual(asked, { boardArcs: 2, holds: 2 }, "a health change reads no work");

    before = drawn;
    await reading.news({ changes: [change("increment", "inc_1")] });
    await until(() => asked.boardArcs === 3 && drawn > before);
    assert.deepEqual(asked, { boardArcs: 3, holds: 3 }, "an increment change reads the work again");
  } finally {
    watcher.stop();
  }
});

test("8.4 the board draws fresh from its own read of the work at once, without waiting on the page reading's first read of the whole history", async () => {
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  const reading = scriptedReading();
  const asked = { boardArcs: 0 };
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => { asked.boardArcs++; return [{ arc, increments: [], questions: [], state: "active" }]; }, closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  let state: BoardState | undefined;
  const watcher = watchBoard({ project: "p", reads, reading, timers: { now: () => Date.parse("2026-10-19T10:00:00Z"), every: () => () => {} }, onState: (next) => { state = next; } });
  try {
    await until(() => state?.status === "ready");
    assert.deepEqual(state?.board?.lanes.map(({ id }) => id), ["arc_1"], "drawn while the history is still on the way");
    assert.equal(asked.boardArcs, 1);
    await reading.news({ changes: [{ seq: 1, recordId: "arc_1", type: "arc", action: "updated", record: arc }] });
    await until(() => asked.boardArcs === 2);
  } finally {
    watcher.stop();
  }
});

test("8.4 a board told to start after the page's start reads nothing until then, drawing the kept board as refreshing, and then reads the work once, past all the page held by then", async () => {
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  const view = { arc, increments: [], questions: [], state: "active" as const };
  const asked = { boardArcs: 0, holds: 0 };
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => { asked.boardArcs++; return [view]; }, closedArcs: async () => [],
    holds: async () => { asked.holds++; return { waits: {}, heldOn: {} }; },
  };
  const timers = { now: () => Date.parse("2026-10-19T10:00:00Z"), every: () => () => {} };
  const page = scriptedReading();
  await page.news({ changes: [{ seq: 1, recordId: "arc_1", type: "arc", action: "updated", record: arc }] });
  let settle!: () => void;
  const startAfter = new Promise<void>((resolve) => { settle = resolve; });
  const kept = { read: (): BoardSnapshot => ({ arcs: [view], waits: {}, heldOn: {} }), write() {} };
  let state: BoardState | undefined;
  const watcher = watchBoard({ project: "p", reads, timers, reading: page, kept, startAfter, onState: (next) => { state = next; } });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(asked, { boardArcs: 0, holds: 0 }, "nothing is read before the start settles");
    assert.equal(state?.status, "refreshing");
    assert.deepEqual(state?.board?.lanes.map(({ id }) => id), ["arc_1"]);
    settle();
    await until(() => state?.status === "ready");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(asked, { boardArcs: 1, holds: 1 }, "one read, which holds what the page heard before it");
  } finally {
    watcher.stop();
  }
});

test("8.4 news the page reading already held when the board opened reads no work beyond the board's own read", async () => {
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  const asked = { boardArcs: 0 };
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => { asked.boardArcs++; return [{ arc, increments: [], questions: [], state: "active" }]; }, closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const timers = { now: () => Date.parse("2026-10-19T10:00:00Z"), every: () => () => {} };
  const page = scriptedReading();
  await page.news({ changes: [{ seq: 1, recordId: "arc_1", type: "arc", action: "updated", record: arc }] });
  let state: BoardState | undefined;
  const watcher = watchBoard({ project: "p", reads, timers, reading: page, onState: (next) => { state = next; } });
  try {
    assert.equal(asked.boardArcs, 1, "the held arc change is already in the board's own read");
    await until(() => state?.status === "ready");
    assert.equal(asked.boardArcs, 1);
  } finally {
    watcher.stop();
  }
});

test("8.5 the board reads live arcs and those closed yesterday and today; the Closed tab's Today and Yesterday draw from that, and 7 days or a From–to asks the library for its window when it changes, the kept board holding only the routine read", async () => {
  const closedOn = (id: string, day: string) => ({ arc: record(id, "arc", { title: id, intent: "See the work", endState: "Shipped" }), increments: [], questions: [], state: "closed" as const, closed: day });
  const live = { arc: record("arc_live", "arc", { title: "live", intent: "See the work", endState: "Shipped" }), increments: [], questions: [], state: "active" as const };
  const asked: { board: DayWindow[]; closed: DayWindow[] } = { board: [], closed: [] };
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 1 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async (_project, window) => { asked.board.push(window); return [live, closedOn("arc_today", "2026-10-19"), closedOn("arc_yesterday", "2026-10-18")]; },
    closedArcs: async (_project, window) => { asked.closed.push(window); return [closedOn("arc_old", "2026-10-14")]; },
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const written: BoardSnapshot[] = [];
  let state: BoardState | undefined;
  const now = new Date(2026, 9, 19, 12).getTime();
  const watcher = watchBoard({ project: "p", reads, reading: scriptedReading(), timers: { now: () => now, every: () => () => {} }, kept: { read: () => undefined, write: (value) => { written.push(value); } },
    onState: (next) => { state = next; } });
  const lanes = () => state?.board?.lanes.map(({ id }) => id);
  try {
    await until(() => state?.status === "ready");
    assert.deepEqual(asked.board, [{ from: "2026-10-18", to: "2026-10-20" }], "the routine read asks live arcs and those closed yesterday and today");
    assert.deepEqual(lanes(), ["arc_live"]);
    assert.deepEqual(written.at(-1)?.arcs.map(({ arc }) => arc.id), ["arc_live", "arc_today", "arc_yesterday"], "the kept board holds the routine read alone");

    watcher.setScope("closed");
    assert.deepEqual(lanes(), ["arc_today"], "Today is the closed tab's first range, drawn from the routine read");
    assert.deepEqual(state?.board?.closed, { range: { preset: "today" }, from: "2026-10-19", to: "2026-10-19", reading: false });
    watcher.setClosedRange({ preset: "yesterday" });
    assert.deepEqual(lanes(), ["arc_yesterday"]);
    assert.deepEqual(asked.closed, [], "today and yesterday ask nothing more");

    watcher.setClosedRange({ preset: "week" });
    assert.equal(state?.board?.closed?.reading, true, "a wider range reads while it is asked");
    await until(() => state?.board?.closed?.reading === false);
    assert.deepEqual(asked.closed, [{ from: "2026-10-13", to: "2026-10-20" }], "7 days asks the library for its window");
    assert.deepEqual(lanes(), ["arc_old"]);

    watcher.setClosedRange({ from: "2026-10-01", to: "2026-10-05" });
    await until(() => asked.closed.length === 2 && state?.board?.closed?.reading === false);
    assert.deepEqual(asked.closed[1], { from: "2026-10-01", to: "2026-10-06" }, "a From–to asks its days, the last one included");
    assert.equal(written.length, 1, "a range read is never kept");
  } finally {
    watcher.stop();
  }
});

test("8.4 the board carries the library's waits for the owner or an event into its snapshot, and none is an empty reading (ADR-0938)", async () => {
  const reads = (waitsFor?: Record<string, { releaser: "owner"; note: string; holds: boolean }[]>) => ({
    changesSince: async () => ({ changes: [], cursor: 1 }), linesSince: async () => ({ lines: [], cursor: 0 }),
    projectTree: async () => ({ stories: [], arcs: [] }) as never, boardArcs: async () => [], closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {}, ...(waitsFor ? { waitsFor } : {}) }),
  });
  const wait = { releaser: "owner" as const, note: "approve the spend", holds: true };
  assert.deepEqual((await readBoard("p", reads({ i1: [wait] }))).waitsFor, { i1: [wait] });
  assert.deepEqual((await readBoard("p", reads())).waitsFor, {}, "a library built before waits with a note gives none");
});

test("8.4 the board carries the library's repository cut-over into its snapshot, and a reads without one, or with none recorded, gives none", async () => {
  const reads = {
    changesSince: async () => ({ changes: [], cursor: 1 }), linesSince: async () => ({ lines: [], cursor: 0 }),
    projectTree: async () => ({ stories: [], arcs: [] }) as never, boardArcs: async () => [], closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const cutover = { at: "2026-10-20T00:00:00Z", repository: "storytree-ai/storytree", before: "storytree-ai/storytree-history" };
  const asked: string[] = [];
  assert.deepEqual((await readBoard("p", { ...reads, prCutover: async (project) => { asked.push(project); return cutover; } })).cutover, cutover);
  assert.deepEqual(asked, ["p"]);
  assert.equal("cutover" in await readBoard("p", reads), false);
  assert.equal("cutover" in await readBoard("p", { ...reads, prCutover: async () => undefined }), false);
});

const refusal = "record increment_x (increment) was written on schema version 4, which is newer than version 3.";

test("9.1 a board whose first read is refused says so and keeps saying so when news that holds no work change reaches it while that read is on its way", async () => {
  let refuse!: (cause: Error) => void;
  let release!: (ms: number) => void;
  const gate = new Promise<number>((resolve) => { release = resolve; });
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: () => new Promise((_, reject) => { refuse = reject; }), closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
    idleAfterMs: () => gate,
  };
  const reading = scriptedReading();
  let state: BoardState | undefined;
  const watcher = watchBoard({ project: "p", reads, reading, timers: { now: () => Date.parse("2026-10-19T10:00:00Z"), every: () => () => {} }, onState: (next) => { state = next; } });
  try {
    const news = reading.news({ lines: [{ kind: "session-started", source: "hook", harness: "codex", session: "s", seq: 1, at: "2026-10-19T10:00:00Z", project: "p" }] });
    await until(() => refuse !== undefined);
    refuse(new Error(refusal));
    await until(() => state?.status === "error");
    release(5 * 60_000);
    await news;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual({ status: state?.status, error: state?.error }, { status: "error", error: refusal });
  } finally {
    watcher.stop();
  }
});

test("9.1 a board whose re-read for news that holds a work change is refused says so, keeping the board it last drew", async () => {
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  let calls = 0;
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => {
      if (++calls > 1) throw new Error(refusal);
      return [{ arc, increments: [], questions: [], state: "active" }];
    }, closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const page = scriptedReading();
  let listener: Parameters<typeof page.subscribe>[0] | undefined;
  const reading = { held: () => page.held(), subscribe: (ears: Parameters<typeof page.subscribe>[0]) => { listener = ears; return () => {}; } };
  let state: BoardState | undefined;
  const watcher = watchBoard({ project: "p", reads, reading, timers: { now: () => Date.parse("2026-10-19T10:00:00Z"), every: () => () => {} }, onState: (next) => { state = next; } });
  try {
    await until(() => state?.status === "ready");
    await Promise.resolve(listener?.onNews({ changes: [{ seq: 1, recordId: "arc_1", type: "arc", action: "updated", record: arc }], lines: [] })).catch(() => {});
    await until(() => state?.status === "error");
    assert.deepEqual({ status: state?.status, error: state?.error, lanes: state?.board?.lanes.map(({ id }) => id) }, { status: "error", error: refusal, lanes: ["arc_1"] });
  } finally {
    watcher.stop();
  }
});
