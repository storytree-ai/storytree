import assert from "node:assert/strict";
import { test } from "node:test";

import type { Line } from "@storytree/library";

import { pageReading, type News } from "./index.js";
import { App, Clock, KeptStandIn, ReturningApp, settle, StartingApp } from "./testing/fakes.js";

const BACKLOG = 200_000;

const ends = (items: readonly { seq: number }[]) => [items.length, items[0]?.seq, items.at(-1)?.seq];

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
  assert.deepEqual(app.asked, [`changes shop ${BACKLOG + 1}`, `lines shop ${BACKLOG + 1}`]);
  next.stop();
});

test("15.3 · news of 200,000 lines from a session the fold has never seen asks for its lines once and folds them first, so it shows its name, first folder and start, with no error", async () => {
  const app = new ReturningApp();
  const at = (minute: number) => new Date(minute * 60_000).toISOString();
  const line = (seq: number, session: string, kind: string, minute: number, more: Record<string, unknown> = {}) => ({ seq, session, source: "hook", project: "shop", at: at(minute), kind, ...more }) as Line;
  app.earlier = [line(2, "back", "session-started", 2, { folder: "/back" }), line(3, "back", "session-named", 3, { title: "Fix the rail" })];
  app.given = { lines: [], sessions: [line(1, "here", "session-started", 1, { folder: "/here" })], claims: [], cursor: 12 };
  const clock = new Clock();
  const reading = pageReading({ project: "shop", reads: app, timers: clock });
  const heard: News[] = [];
  const errors: unknown[] = [];
  reading.subscribe({ onNews: (news) => heard.push(news), onError: (error) => errors.push(error) });
  await settle();

  const later = at(10);
  for (let seq = 13; seq < 13 + BACKLOG; seq++) app.lines.push({ seq, session: "back", source: "hook", project: "shop", at: later, kind: "prompt-submitted", folder: "/back/.wt/x" } as Line);
  app.asked.length = 0;
  await clock.advance(2_000);

  assert.deepEqual(errors, [], "the news is heard with no error");
  assert.deepEqual(app.asked, ["changes shop 0", "lines shop 12", "session lines shop back"]);
  assert.deepEqual(reading.held().fold.sessions({ now: new Date(15 * 60_000) }).map(({ session, name, folder, startedAt }) => [session, name, folder, startedAt]),
    [["here", undefined, "/here", at(1)], ["back", "Fix the rail", "/back", at(2)]]);
  assert.deepEqual(heard.map(({ lines }) => ends(lines)), [[0, undefined, undefined], [BACKLOG, 13, 12 + BACKLOG]], "and the surfaces hear the whole batch");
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
  assert.deepEqual(app.asked, ["changes shop 0", `lines shop ${BACKLOG - 1}`], "the next start reads what was kept and asks from where it got to");
});
