import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { Window } from "happy-dom";
import type { BoardReads } from "../board/reads.js";
import { stubMarks } from "../testing/marks.js";
import { scriptedReading } from "../testing/reading.js";
import { record } from "../testing/records.js";
import { mountArcSurface } from "./index.js";

test("3.1 · the arcs fill the rail's tab and keep reading; an arc's row click selects it and opens its expansion under the row, the selected row's click closes it, and nothing opens over the map", async (t) => {
  const page = new Window({ url: "https://storytree.test" });
  const document = page.document as unknown as Document;
  let surface: ReturnType<typeof mountArcSurface> | undefined;
  const globals = { document: page.document, HTMLElement: page.HTMLElement, localStorage: page.localStorage };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(async () => {
    surface?.stop();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await page.happyDOM.abort();
  });
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  const other = record("arc_2", "arc", { title: "Tidy the docs", intent: "Read easily", endState: "Docs tidy" });
  const asking = (title: string) => record(`q_${title}`, "question", { arc: "arc_1", title, lifecycle: "open", statement: "s", stakes: "s", context: "c", options: "o" });
  let answer!: (arcs: Awaited<ReturnType<BoardReads["boardArcs"]>>) => void;
  const pending = new Promise<Awaited<ReturnType<BoardReads["boardArcs"]>>>((resolve) => { answer = resolve; });
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: () => pending, closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const ticks = new Map<number, () => void>();
  const reading = scriptedReading();
  const waiting: number[] = [];
  const tab = document.createElement("div");
  document.body.append(tab);
  surface = mountArcSurface(tab, {
    project: "p", reads, reading, marks: stubMarks, onWaiting: (count) => { waiting.push(count); },
    timers: { now: () => Date.parse("2026-10-02T00:00:00Z"), every: (ms, tick) => {
      ticks.set(ms, tick);
      return () => { ticks.delete(ms); };
    } },
  });
  const rail = tab.querySelector<HTMLElement>(".arc-rail")!;
  assert.equal(rail.querySelector("[role=status]")?.textContent, "Reading arcs…", "it reads as soon as it is mounted, with nothing to press");
  answer([{ arc, increments: [], questions: [asking("Which vendor?"), asking("Which day?")], state: "active" }, { arc: other, increments: [], questions: [], state: "active" }]);
  await settle();
  assert.equal(rail.dataset.arcState, "ready");
  const row = (id: string) => rail.querySelector<HTMLButtonElement>(`[data-arc-select="${id}"]`)!;
  assert.match(row("arc_1").textContent ?? "", /Ship the board/);
  assert.ok(rail.querySelector(".arc-under") === null, "no arc opens on its own");
  assert.deepEqual(waiting, [2], "the Arcs tab's badge hears what waits on the owner");

  const under = (id: string) => rail.querySelector<HTMLElement>(`.arc-row[data-arc-id="${id}"] .arc-under`);
  row("arc_1").click();
  assert.match(under("arc_1")?.textContent ?? "", /See the work.*Which vendor\?/s, "its intent and questions open under its row");
  assert.equal(row("arc_1").getAttribute("aria-pressed"), "true");
  row("arc_2").click();
  assert.equal(row("arc_2").getAttribute("aria-pressed"), "true", "another row's click selects that arc");
  assert.match(under("arc_2")?.textContent ?? "", /Read easily/);
  row("arc_2").click();
  assert.equal(row("arc_2").getAttribute("aria-pressed"), "false", "the selected row's click deselects it");
  assert.ok(under("arc_2") === null, "and closes what is under it");
  assert.ok(document.querySelector('.arc-card, aside, [data-surface-layer="overlay"]') === null, "nothing is drawn over the map");

  reads.boardArcs = async () => { throw new Error("Library unavailable"); };
  await reading.news({ changes: [{ seq: 1, recordId: "arc_1", type: "arc", action: "updated" as const, record: arc }] });
  await settle();
  assert.match(rail.querySelector('[role="alert"]')?.textContent ?? "", /Arcs could not be read: Library unavailable/);
  assert.equal(rail.querySelector('[role="alert"]')?.textContent, "Arcs could not be read: Library unavailable. Retrying…");
  assert.ok(row("arc_1"), "a failed refresh keeps the last board visible");
  reads.boardArcs = async () => { throw new Error("Library unavailable."); };
  await reading.news({ changes: [{ seq: 2, recordId: "arc_1", type: "arc", action: "updated" as const, record: arc }] });
  await settle();
  assert.equal(rail.querySelector('[role="alert"]')?.textContent, "Arcs could not be read: Library unavailable. Retrying…");
  assert.match(row("arc_1").textContent ?? "", /Ship the board/, "the kept board still shows its arc after an error already ending in a full stop gains no second one");
  surface.stop();
  assert.equal(tab.childElementCount, 0);
  assert.equal(ticks.size, 0, "stopped, it reads no more");
  assert.equal(reading.listening, 0, "and hears no more");
});

test("3.20 · an opened arc's expansion keeps its nodes across a refresh that changes nothing, and its copy button puts the arc's title on the clipboard as plain text", async (t) => {
  const page = new Window({ url: "https://storytree.test" });
  const document = page.document as unknown as Document;
  let surface: ReturnType<typeof mountArcSurface> | undefined;
  const copied: string[] = [];
  const navigator = { clipboard: { writeText: async (text: string) => { copied.push(text); } } };
  const globals = { document: page.document, HTMLElement: page.HTMLElement, localStorage: page.localStorage, navigator };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(async () => {
    surface?.stop();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await page.happyDOM.abort();
  });
  const arc = record("arc_1", "arc", { title: "Stability & testing <rigour>", intent: "See the work", endState: "Board shipped" });
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => [{ arc, increments: [], questions: [], state: "active" }], closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const reading = scriptedReading();
  surface = mountArcSurface(document.body, {
    project: "p", reads, reading, marks: stubMarks,
    timers: { now: () => Date.parse("2026-10-02T00:00:00Z"), every: () => () => {} },
  });
  await settle();
  document.querySelector<HTMLButtonElement>('[data-arc-select="arc_1"]')!.click();
  const intent = document.querySelector<HTMLElement>(".arc-under .arc-intent")!;
  assert.match(intent.textContent ?? "", /See the work/);
  reading.tick(Date.parse("2026-10-02T00:01:00Z"));
  await settle();
  assert.ok(intent.isConnected, "a refresh that changes nothing keeps the expansion's nodes, so a selection in it holds");

  document.querySelector<HTMLButtonElement>("[data-copy-arc-title]")!.click();
  await settle();
  assert.deepEqual(copied, ["Stability & testing <rigour>"]);
  assert.equal(document.querySelector("[data-copy-arc-title]")?.textContent, "Copied");
});

test("3.1 · the Arcs tab's badge counts what waits on the owner across the active arcs, whatever scope is on show", async (t) => {
  const page = new Window({ url: "https://storytree.test" });
  const document = page.document as unknown as Document;
  let surface: ReturnType<typeof mountArcSurface> | undefined;
  const globals = { document: page.document, HTMLElement: page.HTMLElement, localStorage: page.localStorage };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(async () => {
    surface?.stop();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await page.happyDOM.abort();
  });
  const asking = (id: string, arc: string) => record(id, "question", { arc, title: id, lifecycle: "open", statement: "s", stakes: "s", context: "c", options: "o" });
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => [
      { arc: record("live", "arc", { title: "Live work", intent: "i", endState: "e" }), increments: [], questions: [asking("q1", "live")], state: "active" },
      { arc: record("later", "arc", { title: "Later work", intent: "i", endState: "e" }), increments: [], questions: [asking("q2", "later"), asking("q3", "later")], state: "parked" },
    ],
    closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  page.localStorage.setItem("storytree.arc-surface.v1:p", JSON.stringify({ scope: "parked" }));
  const waiting: number[] = [];
  surface = mountArcSurface(document.body, { project: "p", reads, reading: scriptedReading(), marks: stubMarks, onWaiting: (count) => { waiting.push(count); }, timers: { now: () => Date.parse("2026-11-03T00:00:00Z"), every: () => () => {} } });
  await settle();
  assert.ok(document.querySelector('[data-arc-select="later"]'), "it opened on the kept Parked scope");
  assert.deepEqual(waiting, [1], "the active arc's question, not the parked arc's two");
  document.querySelector<HTMLButtonElement>('[data-arc-scope="closed"]')!.click();
  await settle();
  assert.deepEqual(waiting, [1], "another scope on show changes nothing");
});

test("3.21 · a question's row under an opened arc unfolds its reading in place, and the opened caret and its folds survive the live redraw", async (t) => {
  const page = new Window({ url: "https://storytree.test" });
  const document = page.document as unknown as Document;
  let surface: ReturnType<typeof mountArcSurface> | undefined;
  const globals = { document: page.document, HTMLElement: page.HTMLElement, localStorage: page.localStorage };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(async () => {
    surface?.stop();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await page.happyDOM.abort();
  });
  const question = record("q1", "question", { arc: "arc_1", title: "Which vendor?", lifecycle: "open", statement: "Pick the vendor for the board", stakes: "s", context: "c", options: "o" });
  const work = record("i1", "increment", { arc: "arc_1", title: "Build the board", objective: "A board", body: "b", status: "proposal" });
  let title = "Ship the board";
  const arc = () => record("arc_1", "arc", { title, intent: "See the work", endState: "e" });
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => [{ arc: arc(), increments: [work], questions: [question], state: "active" }],
    closedArcs: async () => [],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const reading = scriptedReading();
  surface = mountArcSurface(document.body, { project: "p", reads, reading, marks: stubMarks, timers: { now: () => Date.parse("2026-11-03T00:00:00Z"), every: () => () => {} } });
  await settle();
  document.querySelector<HTMLButtonElement>('[data-arc-queue="arc_1"]')!.click();
  const fold = document.querySelector<HTMLDetailsElement>('details[data-fold-key="rail:arc_1:increment:i1"]')!;
  fold.open = true;
  fold.dispatchEvent(new page.Event("toggle") as unknown as Event);
  assert.equal(document.querySelector('[data-arc-select="arc_1"]')!.getAttribute("aria-pressed"), "false", "the caret selects nothing");
  const asked = document.querySelector<HTMLDetailsElement>('details[data-rail-question="q1"]')!;
  asked.open = true;
  asked.dispatchEvent(new page.Event("toggle") as unknown as Event);
  assert.match(asked.textContent ?? "", /Pick the vendor for the board/, "the question's reading is under its row");
  const intent = document.querySelector<HTMLDetailsElement>('details[data-fold-key="rail:arc_1:intent"]')!;
  intent.open = true;
  intent.dispatchEvent(new page.Event("toggle") as unknown as Event);
  title = "Ship the whole board";
  await reading.news({ changes: [{ seq: 1, recordId: "arc_1", type: "arc", action: "updated" as const, record: arc() }] });
  await settle(); await settle();
  assert.match(document.querySelector('[data-arc-select="arc_1"]')!.textContent ?? "", /Ship the whole board/, "the rail was drawn again");
  assert.equal(document.querySelector('[data-arc-queue="arc_1"]')!.getAttribute("aria-expanded"), "true", "the caret is still open after the redraw");
  assert.equal(document.querySelector<HTMLDetailsElement>('details[data-fold-key="rail:arc_1:increment:i1"]')!.open, true, "and so is its increment row");
  assert.equal(document.querySelector<HTMLDetailsElement>('details[data-rail-question="q1"]')!.open, true, "its question's reading");
  assert.equal(document.querySelector<HTMLDetailsElement>('details[data-fold-key="rail:arc_1:intent"]')!.open, true, "and its intent");
});

test("3.27 · selecting an arc tells the host the capabilities its open increments name and the contracts they link, once each, and deselecting it tells none", async (t) => {
  const page = new Window({ url: "https://storytree.test" });
  const document = page.document as unknown as Document;
  let surface: ReturnType<typeof mountArcSurface> | undefined;
  const globals = { document: page.document, HTMLElement: page.HTMLElement, localStorage: page.localStorage };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(async () => {
    surface?.stop();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await page.happyDOM.abort();
  });
  const arc = record("arc_1", "arc", { title: "Ship the board", intent: "See the work", endState: "Board shipped" });
  const other = record("arc_2", "arc", { title: "Tidy the docs", intent: "Read easily", endState: "Docs tidy" });
  const work = (id: string, arcId: string, capabilities: string[], status: "proposal" | "active" | "closed" = "proposal", links: string[] = []) => record(id, "increment", { arc: arcId, title: id, objective: id, body: id, status, capabilities, links,
    ...(status === "closed" ? { outcome: { date: "2026-09-20", disposition: "landed" as const } } : {}) });
  const shipped = { arc: record("arc_3", "arc", { title: "Shipped", intent: "Ship", endState: "Shipped" }), increments: [work("inc_4", "arc_3", ["cap_old"], "closed")], questions: [], state: "closed" as const, closed: "2026-10-02" };
  const first = { arc, increments: [work("inc_1", "arc_1", ["cap_b", "cap_a"], "proposal", ["contract_b", "decision_x", "contract_a"]), work("inc_2", "arc_1", ["cap_a", "cap_c"], "active", ["contract_a"]),
    work("inc_3", "arc_1", ["cap_done"], "closed", ["contract_done"])], questions: [], state: "active" as const };
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => [first, { arc: other, increments: [], questions: [], state: "active" }, shipped],
    closedArcs: async () => [shipped],
    holds: async () => ({ waits: {}, heldOn: {} }),
  };
  const told: (readonly string[] | undefined)[] = [];
  const toldContracts: (readonly string[] | undefined)[] = [];
  const reading = scriptedReading();
  surface = mountArcSurface(document.body, {
    project: "p", reads, reading, marks: stubMarks, onOpened: (capabilities, contracts) => { told.push(capabilities); toldContracts.push(contracts); },
    timers: { now: () => Date.parse("2026-10-02T12:00:00Z"), every: () => () => {} },
  });
  await settle();
  assert.deepEqual(told, [], "nothing is open at mount, so nothing is told");
  const row = (id: string) => document.querySelector<HTMLButtonElement>(`[data-arc-select="${id}"]`)!;
  row("arc_1").click();
  assert.deepEqual(told, [["cap_a", "cap_b", "cap_c"]], "the open increments' capabilities, once each; a closed increment's are not open work");
  assert.deepEqual(toldContracts, [["contract_a", "contract_b"]], "the contracts its open increments link, once each, nothing else they cite and no closed increment's");
  row("arc_2").click();
  assert.deepEqual(told.at(-1), [], "an arc with no open work circles nothing");
  assert.deepEqual(toldContracts.at(-1), []);
  row("arc_2").click();
  assert.equal(told.at(-1), undefined, "deselecting it tells none");
  assert.equal(toldContracts.at(-1), undefined);
  assert.equal(told.length, 3);

  row("arc_1").click();
  reads.boardArcs = async () => [{ arc: other, increments: [], questions: [], state: "active" }, shipped];
  await reading.news({ changes: [{ seq: 1, recordId: "arc_1", type: "arc", action: "updated" as const, record: arc }] });
  await settle();
  assert.deepEqual(told.slice(3), [["cap_a", "cap_b", "cap_c"], undefined], "its arc leaving the board tells none");

  document.querySelector<HTMLButtonElement>('[data-arc-scope="closed"]')!.click();
  await settle();
  row("arc_3").click();
  assert.deepEqual(told.at(-1), [], "a closed arc has no open work");
  document.querySelector<HTMLButtonElement>('[data-closed-range="week"]')!.click();
  assert.equal(told.at(-1), undefined, "another range of closed days deselects it, and tells none");
});

test("4.1 · a queued arc's chip selects it and draws its expansion under the chips; its click again deselects it", async (t) => {
  const page = new Window({ url: "https://storytree.test" });
  const document = page.document as unknown as Document;
  let surface: ReturnType<typeof mountArcSurface> | undefined;
  const globals = { document: page.document, HTMLElement: page.HTMLElement, localStorage: page.localStorage };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(async () => {
    surface?.stop();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await page.happyDOM.abort();
  });
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async () => ({ lines: [], cursor: 0 }),
    boardArcs: async () => [
      { arc: record("first", "arc", { title: "First", intent: "Go first", endState: "e" }), increments: [], questions: [], state: "active" },
      { arc: record("next", "arc", { title: "Next", intent: "Go next", endState: "e" }), increments: [], questions: [], state: "active" },
    ],
    closedArcs: async () => [],
    holds: async () => ({ waits: { next: [{ on: "first", reason: "after first", forGood: false }] }, heldOn: {} }),
  };
  const told: (readonly string[] | undefined)[] = [];
  surface = mountArcSurface(document.body, { project: "p", reads, reading: scriptedReading(), marks: stubMarks, onOpened: (capabilities) => { told.push(capabilities); }, timers: { now: () => Date.parse("2026-11-03T00:00:00Z"), every: () => () => {} } });
  await settle();
  document.querySelector<HTMLButtonElement>('[data-arc-queue="first"]')!.click();
  const chip = () => document.querySelector<HTMLButtonElement>('.arc-queue-chip[data-arc-select="next"]')!;
  chip().click();
  assert.equal(chip().getAttribute("aria-pressed"), "true");
  assert.match(document.querySelector(".arc-queued-under")?.textContent ?? "", /Go next/, "the queued arc's intent is under the chips");
  assert.deepEqual(told, [[]], "the host hears the queued arc selected");
  chip().click();
  assert.ok(document.querySelector(".arc-queued-under") === null);
  assert.equal(document.querySelector('[data-arc-queue="first"]')!.getAttribute("aria-expanded"), "true", "its blocker stays open");
});
