import assert from "node:assert/strict";
import { test } from "node:test";
import type { Increment, Question } from "../work-states/work-reads.js";
import { boardView } from "../board/board.js";
import type { BoardClaim, BoardSession } from "../agents/board-log.js";
import { boardLog } from "../testing/board-log.js";
import { stubMarks } from "../testing/marks.js";
import { renderBoard as drawBoard } from "../view/render.js";

type Drawn = Parameters<typeof drawBoard> extends [unknown, unknown, ...infer Rest] ? Rest : never;
const renderBoard = (board: Parameters<typeof drawBoard>[0], ...rest: Drawn): string => drawBoard(board, stubMarks, ...rest);
import { record } from "../testing/records.js";
import { briefing, incrementRows, questionReading } from "./briefing.js";

const fields: Question["fields"] = {
  arc: "a", title: "Choose the view", lifecycle: "open", statement: "Choose a view", stakes: "Readers need clarity",
  context: "Full detail stays here", analogy: "Like a map", diagram: "A → B",
  options: "A. Compact FOR: quick scan AGAINST: less detail\n\nB. Whole FOR: full detail AGAINST: more reading\n\nKeep this older option intact.",
  recommendation: "Try the compact view",
};
const question = { id: "q", fields };

test("5.1 and 5.3 briefing starts with intent, lists every question in one list, open first, each with its status", () => {
  const settled = { id: "answered", fields: { ...fields, lifecycle: "settled" as const, answer: "Use the whole view", settledAt: "2026-09-27T00:00:00Z" } };
  const read = briefing("Make the work legible.", [settled, question]);
  assert.equal(read.intent, "Make the work legible.");
  assert.deepEqual(read.questions.map(({ id, status, answer }) => [id, status, answer]), [["q", "open", undefined], ["answered", "settled", "Use the whole view"]]);
  assert.equal(read.parkedNote, undefined);
});

test("5.4 a parked arc's briefing says once that its open questions are parked with the arc, above its questions in the rail", () => {
  const read = briefing("Intent", [question], { parked: true });
  assert.deepEqual(read.questions.map(({ id }) => id), ["q"]);
  assert.match(read.parkedNote ?? "", /parked with the arc/i);
  assert.equal(briefing("Intent", [question], { parked: false }).parkedNote, undefined);
  assert.equal(briefing("Intent", [], { parked: true }).parkedNote, undefined);
  const parked = { arc: record("a", "arc", { title: "Arc a", intent: "a", endState: "Done" }), state: "parked" as const, increments: [], questions: [record("q", "question", fields)] };
  const under = renderBoard(boardView({ arcs: [parked], waits: {}, heldOn: {} }, boardLog(), new Date(), "parked"), undefined, new Set(["a"]));
  assert.equal(under.match(/arc-parked-note/g)?.length, 1);
  assert.ok(under.indexOf("arc-parked-note") < under.indexOf("arc-rail-questions"));
});

test("5.2 a question is read statement first with trade-offs, a non-binding recommendation and measured folds; unstructured options survive", () => {
  const read = questionReading(question);
  assert.deepEqual(read.lead.map(({ label, text }) => [label, text]), [["Statement", "Choose a view"], ["Stakes", "Readers need clarity"]]);
  assert.equal(read.diagram, "A → B");
  assert.equal(read.hasDiagram, true);
  assert.deepEqual(read.options, [
    { summary: "A. Compact", for: "quick scan", against: "less detail" },
    { summary: "B. Whole", for: "full detail", against: "more reading" },
    { summary: "Keep this older option intact.", for: "", against: "" },
  ]);
  assert.deepEqual(read.recommendation, { label: "Recommendation (not binding)", text: "Try the compact view" });
  assert.deepEqual(read.folds, [
    { label: "Analogy", text: "Like a map", words: 3 },
    { label: "Context", text: "Full detail stays here", words: 4 },
  ]);
  assert.equal(read.words, 41);
  const noDiagram = questionReading({ id: "q", fields: { ...fields, diagram: undefined } });
  assert.equal(noDiagram.diagram, "No diagram stored");
  assert.equal(noDiagram.hasDiagram, false);

  const hostile = `A. Long FOR:${" ".repeat(400_000)}no case against`;
  const started = performance.now();
  const long = questionReading({ id: "q", fields: { ...fields, options: hostile } });
  assert.ok(performance.now() - started < 1000, "an option with a long run of spaces and no AGAINST: is read in one pass");
  assert.deepEqual(long.options, [{ summary: hostile, for: "", against: "" }]);
});

test("5.3 a settled question published with only its title and answer opens on those two, with no empty headings", () => {
  const kept = record("kept", "question", { arc: "a", title: "Which way?", lifecycle: "settled", answer: "The short way" } as Question["fields"]);
  const arc = { arc: record("a", "arc", { title: "Arc a", intent: "a", endState: "Done" }), state: "active" as const, increments: [], questions: [kept] };
  const under = renderBoard(boardView({ arcs: [arc], waits: {}, heldOn: {} }, boardLog(), new Date()), undefined, new Set(["a"]));
  const reading = under.match(/<details class="arc-question-row" data-rail-question="kept"[^]*?<\/article><\/details>/)![0];
  assert.match(reading, /<summary>.*?Which way\?.*?settled.*?<\/summary><article[^>]*><div class="arc-answer">.*?The short way/s);
  assert.doesNotMatch(reading, /<h4>|diagram stored|arc-fold|(?<!\d)\d+ words|undefined/i);
});

const work = (id: string, extra: Partial<Increment["fields"]> = {}) => record(id, "increment", { arc: "a", title: `Build ${id}`, objective: `Objective of ${id}`, body: "planning body", status: "proposal", parked: "2026-09-27T00:00:00Z", ...extra });
const closed = (id: string, disposition: "landed" | "failed", pr?: string) => work(id, { status: "closed", outcome: { date: "2026-09-20", disposition, ...(pr ? { pr } : {}), note: `Closed ${id}` } });

test("5.5 the increments table gives each increment one short cell of chips, open work first (waiting, in progress, to take), then not completed, then landed; a holder reads active now, or idle for its minutes", () => {
  const arc = { arc: record("a", "arc", { title: "Arc a", intent: "a", endState: "Done" }), state: "active" as const,
    questions: [record("q1", "question", { arc: "a", title: "Which release?", lifecycle: "open", statement: "s", stakes: "s", context: "c", options: "o" })],
    increments: [closed("l1", "landed", "storytree-ai/storytree#131"), closed("l2", "landed"), closed("f1", "failed"), work("free"), work("held"), work("owner", { heldOn: ["q1"] }),
      work("other"), work("event"), work("passed"), work("blocked", { capabilities: ["c1"] }), work("holder", { capabilities: ["c1"] }), work("busy")] };
  const claim = (increment: string, session: string, at = "2026-09-27T00:00:00Z"): [BoardClaim, BoardSession] => [
    { session, label: "Claude Code", increment, reason: "Working", since: at, holder: "live" },
    { session, label: "Claude Code", startedAt: at, lastSeenAt: at, hooksRunning: true },
  ];
  const claimed = [claim("held", "s1"), claim("holder", "s2"), claim("busy", "s3", "2026-09-27T00:11:40Z")];
  const board = boardView({ arcs: [arc], heldOn: { owner: ["q1"] }, waits: { other: [{ on: "event", reason: "after event", forGood: false }, { on: "free", reason: "after free", forGood: false }] },
    waitsFor: { event: [{ releaser: "event", note: "vendor ships", checkBack: "2999-01-02", holds: true }], passed: [{ releaser: "event", note: "review window", checkBack: "2020-01-01", holds: false }] } },
    boardLog({ claims: claimed.map(([held]) => held), sessions: claimed.map(([, window]) => window) }), new Date("2026-09-27T00:12:00Z"));
  const rows = incrementRows(board.lanes[0]!);
  const cells = Object.fromEntries(rows.map(({ id, chips }) => [id, chips.map(({ text }) => text)]));
  assert.deepEqual(cells.owner, ["you"]);
  assert.deepEqual(cells.other, ["2 increments"]);
  assert.deepEqual(cells.event, ["event"]);
  assert.deepEqual(cells.passed, ["check-back passed"]);
  assert.deepEqual(cells.blocked, ["blocked"]);
  assert.match(cells.held!.join(), / · idle 12 min$/);
  assert.match(cells.busy!.join(), / · active now$/, "a holder heard from this minute is active, never \"0 min quiet\"");
  assert.deepEqual(cells.free, ["to take"]);
  assert.deepEqual(cells.f1, ["not completed"]);
  assert.deepEqual(cells.l1, ["#131"]);
  assert.deepEqual(cells.l2, ["landed"]);
  const order = rows.map(({ id }) => id);
  assert.deepEqual(order.slice(-3), ["f1", "l1", "l2"]);
  assert.ok(order.indexOf("blocked") < order.indexOf("held") && order.indexOf("owner") < order.indexOf("held") && order.indexOf("held") < order.indexOf("free"));
  assert.deepEqual(rows.filter(({ landed }) => landed).map(({ id }) => id), ["l1", "l2"]);
  assert.equal(rows.find(({ id }) => id === "l1")!.color, "green");
});

test("5.6 opening an increment row reads its objective, each wait by name with its reason, the questions it waits behind, what it holds up, who holds it and how it closed, never its planning body", () => {
  const arc = { arc: record("a", "arc", { title: "Arc a", intent: "a", endState: "Done" }), state: "active" as const, questions: [],
    increments: [closed("l1", "landed", "131"), work("w1"), work("w2")] };
  const board = boardView({ arcs: [arc], heldOn: {}, waits: { w1: [{ on: "w2", reason: "after w2", forGood: false }] },
    waitsFor: { w2: [{ releaser: "owner", note: "approve the spend", holds: true }] } }, boardLog(), new Date());
  const rows = new Map(incrementRows(board.lanes[0]!).map((row) => [row.id, row]));
  const w1 = rows.get("w1")!.detail;
  assert.equal(w1.objective, "Objective of w1");
  assert.deepEqual(w1.waits, ["Build w2 (Arc a): after w2"]);
  assert.deepEqual(rows.get("w2")!.detail.waits, ["waits for you: approve the spend"]);
  assert.deepEqual(rows.get("w2")!.detail.holdsUp, ["Build w1 (Arc a): after w2"]);
  assert.deepEqual(rows.get("l1")!.detail.close, "landed · PR 131 · Closed l1");
  assert.doesNotMatch(JSON.stringify([...rows.values()]), /planning body/);
});

test("5.6 a wait or a claim with no reason, as the website's snapshot keeps them, reads by name alone in the opened row and the bar's hover", () => {
  const arc = { arc: record("a", "arc", { title: "Arc a", intent: "a", endState: "Done" }), state: "active" as const, questions: [], increments: [work("w1"), work("w2")] };
  const at = new Date().toISOString();
  const log = boardLog({
    claims: [{ session: "s", label: "Codex", increment: "w2", reason: "", since: at, holder: "live" }],
    sessions: [{ session: "s", label: "Codex", startedAt: at, lastSeenAt: at, hooksRunning: true }],
  });
  const board = boardView({ arcs: [arc], heldOn: {}, waits: { w1: [{ on: "w2", reason: "", forGood: false }] } }, log, new Date());
  const rows = new Map(incrementRows(board.lanes[0]!).map((row) => [row.id, row]));
  assert.deepEqual(rows.get("w1")!.detail.waits, ["Build w2 (Arc a)"]);
  assert.deepEqual(rows.get("w2")!.detail.holdsUp, ["Build w1 (Arc a)"]);
  assert.equal(rows.get("w2")!.detail.heldBy.length, 1);
  assert.doesNotMatch(rows.get("w2")!.detail.heldBy[0]!, /:\s*$/);
  const hover = renderBoard(board, "a");
  assert.match(hover, /Waiting for Build w2 \(Arc a\)(?!:)/);
  assert.match(hover, /Holds up Build w1 \(Arc a\)(?!:)/);
  assert.doesNotMatch(hover, /window opened [^\n"]*\n\n/);
});

test("5.5 and 5.6 a landed closure dated before the repository cut-over names the old repository's pull request on its chip and close line; one on or after it reads #n", () => {
  const cutover = { at: "2026-09-20T12:00:00Z", repository: "storytree-ai/storytree", before: "storytree-ai/storytree-history" };
  const landed = (id: string, date: string, pr: string) => work(id, { status: "closed", outcome: { date, disposition: "landed", pr } });
  const arc = { arc: record("a", "arc", { title: "Arc a", intent: "a", endState: "Done" }), state: "active" as const, questions: [],
    increments: [landed("old", "2026-09-19", "131"), landed("new", "2026-09-20", "#12"), landed("gone", "2026-09-19", "7")] };
  const rows = (before: string | null) => new Map(incrementRows(boardView({ arcs: [arc], waits: {}, heldOn: {}, cutover: { ...cutover, before } }, boardLog(), new Date()).lanes[0]!).map((row) => [row.id, row]));
  const read = rows(cutover.before);
  assert.deepEqual(read.get("old")!.chips.map(({ text }) => text), ["storytree-ai/storytree-history#131"]);
  assert.equal(read.get("old")!.detail.close, "landed · PR storytree-ai/storytree-history#131");
  assert.deepEqual(read.get("new")!.chips.map(({ text }) => text), ["#12"]);
  assert.equal(read.get("new")!.detail.close, "landed · PR #12");
  assert.deepEqual(rows(null).get("gone")!.chips.map(({ text }) => text), ["#7, in a deleted repository"]);
  const none = new Map(incrementRows(boardView({ arcs: [arc], waits: {}, heldOn: {} }, boardLog(), new Date()).lanes[0]!).map((row) => [row.id, row]));
  assert.deepEqual(none.get("old")!.chips.map(({ text }) => text), ["#131"], "a library with no cut-over says every number as it is");
});
