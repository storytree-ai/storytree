import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChangesFilter, Line } from "@storytree/library";

import { pageReading, type News } from "./index.js";
import { App, Clock, KeptStandIn, ReturningApp, settle, StartingApp } from "./testing/fakes.js";

const BACKLOG = 200_000;
const MISSED_AT_MOST = 10_000;
const AFTER_A_REAL_ABSENCE = 163_363;

const drained = () => new Promise<void>((resolve) => setImmediate(resolve));

const ends = (items: readonly { seq: number }[]) => [items.length, items[0]?.seq, items.at(-1)?.seq];

const unbroken = (items: readonly { seq: number }[]) => [...ends(items), items.every(({ seq }, at) => seq === items[0]!.seq + at)];

test("15.6 · a start whose kept reading is 200,000 lines and 200,000 changes behind hears and holds the whole gap with no error, and asks on from the new cursors", async () => {
  const app = new App();
  app.story("Visitor signs up");
  app.claim("cap_a");
  const kept = new KeptStandIn();
  const clock = new Clock();
  const first = pageReading({ project: "shop", reads: app, timers: clock, kept });
  await settle();
  first.stop();

  for (let written = 0; written < BACKLOG; written++) {
    app.story("Visitor signs up");
    app.claim("cap_a");
  }
  const next = pageReading({ project: "shop", reads: app, timers: clock, kept });
  const heard: News[] = [];
  const errors: unknown[] = [];
  next.subscribe({ onNews: (news) => heard.push(news), onError: (error) => errors.push(error) });
  await settle();

  assert.deepEqual(errors, [], "the gap is read with no error");
  const whole = [BACKLOG + 1, 1, BACKLOG + 1];
  assert.deepEqual(heard.map(({ changes, lines }) => [ends(changes), ends(lines)]), [[whole, whole]], "the surfaces hear the kept reading and the whole gap");
  assert.deepEqual([ends(next.held().changes), ends(next.held().lines)], [whole, whole], "and all of it is held");
  app.asked.length = 0;
  await clock.advance(2_000);
  assert.deepEqual(app.asked, [`changes shop ${BACKLOG + 1}`, `lines shop ${BACKLOG + 1} at most 10000`]);
  next.stop();
});

test("15.3 · a session the fold has never seen, with 200,000 lines of history and 200,000 of news, is asked for once: its history is folded in one go before the first part of the news, so it shows its name, first folder and start from then on, and all the news is heard with no error", async () => {
  const app = new ReturningApp();
  const at = (minute: number) => new Date(minute * 60_000).toISOString();
  const line = (seq: number, session: string, kind: string, minute: number, more: Record<string, unknown> = {}) => ({ seq, session, source: "hook", project: "shop", at: at(minute), kind, ...more }) as Line;
  app.earlier = [line(2, "back", "session-started", 2, { folder: "/back" }), line(3, "back", "session-named", 3, { title: "Fix the rail" })];
  for (let seq = 4; seq < 2 + BACKLOG; seq++) app.earlier.push(line(seq, "back", "prompt-submitted", 4, { folder: "/back" }));
  const cursor = BACKLOG + 12;
  app.given = { lines: [], sessions: [line(1, "here", "session-started", 1, { folder: "/here" })], claims: [], cursor };
  const clock = new Clock();
  const reading = pageReading({ project: "shop", reads: app, timers: clock });
  const heard: News[] = [];
  const errors: unknown[] = [];
  reading.subscribe({ onNews: (news) => heard.push(news), onError: (error) => errors.push(error) });
  await settle();

  for (let seq = cursor + 1; seq <= cursor + BACKLOG; seq++) app.lines.push(line(seq, "back", "prompt-submitted", 10, { folder: "/back/.wt/x" }));
  const shown = () => reading.held().fold.sessions({ now: new Date(15 * 60_000) }).map(({ session, name, folder, startedAt }) => [session, name, folder, startedAt]);
  const whole = [["here", undefined, "/here", at(1)], ["back", "Fix the rail", "/back", at(2)]];
  app.asked.length = 0;
  await clock.advance(2_000);
  await drained();

  assert.deepEqual(errors, [], "the first part is heard with no error");
  assert.deepEqual(app.asked, ["changes shop 0", `lines shop ${cursor} at most 10000`, "session lines shop back"]);
  assert.deepEqual(shown(), whole, "the history is folded before the first part");

  const asks = [...app.asked];
  for (let part = 1; part < BACKLOG / MISSED_AT_MOST; part++) {
    asks.push("changes shop 0", `lines shop ${cursor + part * MISSED_AT_MOST} at most 10000`);
    await clock.advance(2_000);
    await drained();
  }

  assert.deepEqual(errors, [], "the news is heard with no error");
  assert.deepEqual(app.asked, asks, "the session is asked for once");
  assert.deepEqual(shown(), whole);
  assert.deepEqual(heard.map(({ lines }) => unbroken(lines)), [unbroken([]), ...Array.from({ length: BACKLOG / MISSED_AT_MOST }, (_, part) => [MISSED_AT_MOST, cursor + part * MISSED_AT_MOST + 1, cursor + (part + 1) * MISSED_AT_MOST, true])], "and the surfaces hear all of it, part by part");
  reading.stop();
});

test("15.1 · a first start with 200,000 lines read one by one, and the next start from the reading it kept, hear and hold them all with no error", async () => {
  const app = new StartingApp();
  app.story("Visitor signs up");
  for (let written = 0; written < BACKLOG; written++) app.claim("cap_a");
  app.given = { lines: app.lines, sessions: [], claims: [app.lines.at(-1)!], cursor: BACKLOG };
  const kept = new KeptStandIn();
  const clock = new Clock();
  const all = [BACKLOG, 1, BACKLOG];
  const hearing = async () => {
    const reading = pageReading({ project: "shop", reads: app, timers: clock, kept });
    const heard: News[] = [];
    const errors: unknown[] = [];
    reading.subscribe({ onNews: (news) => heard.push(news), onError: (error) => errors.push(error) });
    await settle();
    assert.deepEqual(errors, [], "the start is read with no error");
    assert.deepEqual(heard.map(({ changes, lines }) => [ends(changes), ends(lines)]), [[[1, 1, 1], all]]);
    assert.deepEqual(ends(reading.held().lines), all);
    reading.stop();
  };

  await hearing();
  app.asked.length = 0;
  await hearing();
  assert.deepEqual(app.asked, [thinnedAsk(0), `lines shop ${BACKLOG - 1} at most 10000`], "the next start reads what was kept and asks from where it got to");
});

function thinnedAsk(cursor: number): string {
  return `changes shop ${cursor} only 20 fields, health reported`;
}

const START_ASK = "start shop claimed,closed,landed,merged,note-read,released,subagent-ended,subagent-started";

const seqs = (items: readonly { seq: number }[]) => items.map(({ seq }) => seq);

async function keptAfterAFirstStart() {
  const app = new StartingApp();
  app.story("Visitor signs up");
  for (let written = 0; written < 3; written++) app.claim("cap_old");
  app.given = { lines: [...app.lines], sessions: [...app.lines], claims: [app.lines.at(-1)!], cursor: 3 };
  const filters: (ChangesFilter | undefined)[] = [];
  const changesSince = app.changesSince.bind(app);
  app.changesSince = async (project, cursor, filter) => {
    filters.push(filter);
    return changesSince(project, cursor, filter);
  };
  const kept = new KeptStandIn();
  const clock = new Clock();
  const first = pageReading({ project: "shop", reads: app, timers: clock, kept });
  await drained();
  first.stop();
  app.asked.length = 0;
  const firstStartFilter = filters.splice(0)[0];
  return { app, kept, clock, filters, firstStartFilter };
}

function missing(app: StartingApp, lines: number): Line {
  app.story("Visitor pays");
  for (let written = 0; written < lines; written++) app.claim("cap_new");
  const latest = app.lines.at(-1)!;
  app.given = { lines: [latest], sessions: [latest], claims: [latest], cursor: latest.seq };
  return latest;
}

async function startedAgain(app: App, kept: KeptStandIn, clock: Clock) {
  const reading = pageReading({ project: "shop", reads: app, timers: clock, kept });
  const heard: News[] = [];
  const errors: string[] = [];
  reading.subscribe({ onNews: (news) => heard.push(news), onError: (error) => errors.push((error as Error).message) });
  await drained();
  return { reading, heard, errors };
}

for (const missed of [MISSED_AT_MOST - 1, AFTER_A_REAL_ABSENCE]) {
  test(`15.7 · a start ${missed} lines behind, whose missed lines fill the limit of 10,000, drops the kept reading and takes the bounded first start: it holds, hands on and keeps only that start, and the next start asks from it`, async () => {
    const { app, kept, clock } = await keptAfterAFirstStart();
    const latest = missing(app, missed);

    const { reading, heard, errors } = await startedAgain(app, kept, clock);

    assert.deepEqual(errors, [], "the start is read with no error");
    assert.deepEqual(app.asked, [thinnedAsk(0), "lines shop 2 at most 10000", thinnedAsk(0), START_ASK]);
    assert.deepEqual(heard.map(({ changes, lines }) => [seqs(changes), seqs(lines)]), [[[1, 2], [latest.seq]]], "the surfaces hear the bounded start and nothing of the old reading");
    assert.deepEqual([seqs(reading.held().changes), seqs(reading.held().lines)], [[1, 2], [latest.seq]], "nothing is held from the old reading, and nothing twice");
    assert.deepEqual(reading.held().fold.claims({ now: new Date(0) }).map(({ capability }) => capability), ["cap_new"]);
    const keeping = await kept.read();
    assert.deepEqual([seqs(keeping?.changes ?? []), seqs(keeping?.lines ?? []), keeping?.last?.seq], [[1, 2], [latest.seq], latest.seq], "the bounded start replaces the kept reading");
    app.asked.length = 0;
    await clock.advance(2_000);
    assert.deepEqual(app.asked, ["changes shop 2", `lines shop ${latest.seq} at most 10000`], "it asks on from the start's cursors, at most 10,000 lines at the tick");
    reading.stop();

    app.asked.length = 0;
    const next = await startedAgain(app, kept, clock);
    assert.deepEqual(app.asked, [thinnedAsk(1), `lines shop ${latest.seq - 1} at most 10000`], "the next start resumes from what was kept");
    assert.deepEqual([seqs(next.reading.held().changes), seqs(next.reading.held().lines)], [[1, 2], [latest.seq]]);
    next.reading.stop();
  });
}

test("15.7 · a start whose missed lines come to one short of the limit of 10,000 asks for its changes with a first start's filter and resumes from the kept reading, holding the whole gap", async () => {
  const { app, kept, clock, filters, firstStartFilter } = await keptAfterAFirstStart();
  const latest = missing(app, MISSED_AT_MOST - 2);

  const { reading, heard, errors } = await startedAgain(app, kept, clock);

  assert.deepEqual(errors, [], "the start is read with no error");
  assert.deepEqual(app.asked, [thinnedAsk(0), "lines shop 2 at most 10000"], "no bounded first start is taken");
  assert.deepEqual(filters, [firstStartFilter]);
  const whole = [latest.seq, 1, latest.seq];
  assert.deepEqual(heard.map(({ changes, lines }) => [seqs(changes), ends(lines)]), [[[1, 2], whole]]);
  assert.deepEqual([seqs(reading.held().changes), ends(reading.held().lines)], [[1, 2], whole]);
  app.asked.length = 0;
  await clock.advance(2_000);
  assert.deepEqual(app.asked, ["changes shop 2", `lines shop ${latest.seq} at most 10000`]);
  reading.stop();
});

test("15.7 · a warm start's failed ask is tried again as the same bounded ask, and a failed bounded first start is tried again without asking for the missed lines", async () => {
  const { app, kept, clock } = await keptAfterAFirstStart();
  const latest = missing(app, AFTER_A_REAL_ABSENCE);
  const linesStart = app.linesStart.bind(app);
  let startFails = true;
  app.linesStart = async (project, kinds) => {
    const given = await linesStart(project, kinds);
    if (!startFails) return given;
    startFails = false;
    throw new Error("the app did not answer");
  };
  app.failing = true;
  const bounded = [thinnedAsk(0), "lines shop 2 at most 10000"];

  const { reading, heard, errors } = await startedAgain(app, kept, clock);
  assert.deepEqual(app.asked, bounded);
  await clock.advance(2_000);
  await drained();
  assert.deepEqual(app.asked, [...bounded, ...bounded], "the failed ask is made again as it was");

  app.failing = false;
  await clock.advance(2_000);
  await drained();
  assert.deepEqual(app.asked, [...bounded, ...bounded, ...bounded, thinnedAsk(0), START_ASK]);
  await clock.advance(2_000);
  await drained();
  assert.deepEqual(app.asked, [...bounded, ...bounded, ...bounded, thinnedAsk(0), START_ASK, thinnedAsk(0), START_ASK], "only the bounded start is asked again");

  assert.deepEqual(errors, ["the app did not answer", "the app did not answer", "the app did not answer"]);
  assert.deepEqual(heard.map(({ changes, lines }) => [seqs(changes), seqs(lines)]), [[[1, 2], [latest.seq]]]);
  reading.stop();
});

test("15.7 · a host without the bounded start is asked with no limit and no filter, and reads a gap of 10,000 lines whole", async () => {
  const app = new App();
  app.story("Visitor signs up");
  app.claim("cap_a");
  const kept = new KeptStandIn();
  const clock = new Clock();
  const first = pageReading({ project: "shop", reads: app, timers: clock, kept });
  await drained();
  first.stop();
  for (let written = 0; written < MISSED_AT_MOST; written++) app.claim("cap_a");
  const limits: (number | undefined)[] = [];
  const filters: (ChangesFilter | undefined)[] = [];
  const linesSince = app.linesSince.bind(app);
  const changesSince = app.changesSince.bind(app);
  app.linesSince = async (project, cursor, limit) => {
    limits.push(limit);
    return linesSince(project, cursor, limit);
  };
  app.changesSince = async (project: string, cursor: number, filter?: ChangesFilter) => {
    filters.push(filter);
    return changesSince(project, cursor);
  };

  const { reading, errors } = await startedAgain(app, kept, clock);

  assert.deepEqual(errors, [], "the gap is read with no error");
  assert.deepEqual([limits, filters], [[undefined], [undefined]]);
  assert.deepEqual(ends(reading.held().lines), [MISSED_AT_MOST + 1, 1, MISSED_AT_MOST + 1]);
  reading.stop();
});

async function leftOpen() {
  const app = new StartingApp();
  app.story("Visitor signs up");
  for (let written = 0; written < 3; written++) app.claim("cap_old");
  app.given = { lines: [...app.lines], sessions: [...app.lines], claims: [app.lines.at(-1)!], cursor: 3 };
  const kept = new KeptStandIn();
  const clock = new Clock();
  const reading = pageReading({ project: "shop", reads: app, timers: clock, kept });
  const heard: News[] = [];
  const errors: string[] = [];
  reading.subscribe({ onNews: (news) => heard.push(news), onError: (error) => errors.push((error as Error).message) });
  await drained();
  app.asked.length = 0;
  heard.length = 0;
  return { app, kept, clock, reading, heard, errors };
}

async function tick(clock: Clock) {
  await clock.advance(2_000);
  await drained();
}

test("15.8 · a page reading left open that falls 163,363 lines behind asks for at most 10,000 of them at each tick, oldest first: 17 ticks hand on each part and reach the newest line, with every line heard, held and kept once", async () => {
  const { app, kept, clock, reading, heard, errors } = await leftOpen();
  for (let written = 0; written < AFTER_A_REAL_ABSENCE; written++) app.claim("cap_new");
  const newest = 3 + AFTER_A_REAL_ABSENCE;

  for (let from = 3; from < newest; from += MISSED_AT_MOST) {
    const parts = heard.length;
    app.asked.length = 0;
    await tick(clock);
    const to = Math.min(from + MISSED_AT_MOST, newest);
    assert.deepEqual(app.asked, ["changes shop 1", `lines shop ${from} at most 10000`], "one bounded ask a tick, from where the last part ended");
    assert.deepEqual(heard.slice(parts).map(({ lines }) => unbroken(lines)), [[to - from, from + 1, to, true]], "that part is handed on at its own tick, oldest first");
  }

  assert.deepEqual(errors, [], "the gap is read with no error");
  assert.equal(heard.length, 17);
  assert.deepEqual(unbroken(reading.held().lines), [newest, 1, newest, true], "every line is held once");
  assert.deepEqual(unbroken((await kept.read())?.lines ?? []), [newest, 1, newest, true], "and kept once");
  app.asked.length = 0;
  await tick(clock);
  assert.deepEqual(app.asked, ["changes shop 1", `lines shop ${newest} at most 10000`], "it goes on from the newest line");
  assert.equal(heard.length, 17, "and hears nothing again");
  reading.stop();
});

test("15.8 · a part whose ask fails, for its lines or for its changes, is reported and asked again from the same place at the next tick, and every line is still heard once", async () => {
  const { app, clock, reading, heard, errors } = await leftOpen();
  for (let written = 0; written < 25_000; written++) app.claim("cap_new");
  let failing: "lines" | "changes" | undefined;
  const linesSince = app.linesSince.bind(app);
  const changesSince = app.changesSince.bind(app);
  app.linesSince = async (project, cursor, limit) => {
    const answer = await linesSince(project, cursor, limit);
    if (failing === "lines") throw new Error("no lines answered");
    return answer;
  };
  app.changesSince = async (project, cursor, filter) => {
    const answer = await changesSince(project, cursor, filter);
    if (failing === "changes") throw new Error("no changes answered");
    return answer;
  };
  const askedAtATick = async (fails?: "lines" | "changes") => {
    failing = fails;
    app.asked.length = 0;
    await tick(clock);
    return [...app.asked];
  };
  const parts = () => heard.map(({ lines }) => unbroken(lines));
  const firstPart = [10_000, 4, 10_003, true];
  const secondPart = ["changes shop 1", "lines shop 10003 at most 10000"];

  assert.deepEqual(await askedAtATick(), ["changes shop 1", "lines shop 3 at most 10000"]);
  assert.deepEqual(await askedAtATick("lines"), secondPart);
  assert.deepEqual(await askedAtATick("changes"), secondPart, "a part whose lines ask failed is asked again from the same place");
  assert.deepEqual(parts(), [firstPart], "nothing of a failed part is handed on");
  assert.deepEqual(await askedAtATick(), secondPart, "and so is a part whose changes ask failed");
  assert.deepEqual(await askedAtATick(), ["changes shop 1", "lines shop 20003 at most 10000"]);

  assert.deepEqual(errors, ["no lines answered", "no changes answered"]);
  assert.deepEqual(parts(), [firstPart, [10_000, 10_004, 20_003, true], [5_000, 20_004, 25_003, true]]);
  assert.deepEqual(unbroken(reading.held().lines), [25_003, 1, 25_003, true]);
  reading.stop();
});

test("15.8 · a host without the bounded start reads its first read whole, asked again with no limit while it fails, and asks in parts of 10,000 once it has landed", async () => {
  const app = new App();
  for (let written = 0; written < MISSED_AT_MOST + 1; written++) app.claim("cap_a");
  app.failing = true;
  const clock = new Clock();
  const reading = pageReading({ project: "shop", reads: app, timers: clock });
  const heard: News[] = [];
  const errors: string[] = [];
  reading.subscribe({ onNews: (news) => heard.push(news), onError: (error) => errors.push((error as Error).message) });
  await drained();
  await tick(clock);
  app.failing = false;
  await tick(clock);

  const whole = ["changes shop 0", "lines shop 0"];
  assert.deepEqual(app.asked, [...whole, ...whole, ...whole], "no limit until the first read lands");
  assert.deepEqual(errors, ["the app did not answer", "the app did not answer"]);
  assert.deepEqual(heard.map(({ lines }) => unbroken(lines)), [[10_001, 1, 10_001, true]]);

  for (let written = 0; written < 12_000; written++) app.claim("cap_b");
  app.asked.length = 0;
  await tick(clock);
  await tick(clock);

  assert.deepEqual(app.asked, ["changes shop 0", "lines shop 10001 at most 10000", "changes shop 0", "lines shop 20001 at most 10000"]);
  assert.deepEqual(heard.slice(1).map(({ lines }) => unbroken(lines)), [[10_000, 10_002, 20_001, true], [2_000, 20_002, 22_001, true]]);
  reading.stop();
});
