import { isSettled, turnFrames, type LagAction, type PageState } from "@storytree/map-renderer/actions";

import type { FreezeInput, LagReading } from "./bridge.js";
import { FREEZE_MS, freezeReading } from "./freeze.js";
import { opensTheApp } from "./start.js";

export type Entry = { start: number; duration: number };

const FRAMES_AFTER_SETTLED = 2;
const KEEP_ENTRIES_MS = 30_000;
const KEEP_INPUTS = 50;

function fieldActions(catalogue: readonly LagAction[]): (LagAction & { field: string })[] {
  const byField = new Map<string, LagAction & { field: string }>();
  for (const action of catalogue) if (action.field !== undefined && !opensTheApp(action) && !byField.has(action.field)) byField.set(action.field, { ...action, field: action.field });
  return [...byField.values()];
}

const unfoldedSince = (start: PageState, page: PageState) => (page.questions ?? []).some((question) => start.questions?.includes(question) !== true);

const foldOpened = (start: PageState, page: PageState) => (page.folds ?? []).some((kind) => start.folds?.includes(kind) !== true);

const sectionOpened = (start: PageState, page: PageState) => start.menu !== undefined && page.menu !== undefined && page.menu !== start.menu && page.menuDrawn === true;

export function settledFrom(action: LagAction, start: PageState, page: PageState): { island?: string } | false {
  const island = action.settled.selected === "island" ? page.selected : undefined;
  if (action.settled.project === undefined ? page.project !== start.project : page.project === start.project) return false;
  if (action.settled.selected === "island" && (island === undefined || island === start.selected)) return false;
  if (action.settled.note === "any" && page.note === start.note) return false;
  if (action.settled.arc === "pressed" && page.arc === start.arc) return false;
  if (action.settled.question === "open" && (page.arc !== start.arc || !unfoldedSince(start, page))) return false;
  if (action.settled.mode === undefined && action.settled.project === undefined && page.mode !== start.mode) return false;
  if (action.settled.fold !== undefined && !foldOpened(start, page)) return false;
  if (action.settled.part === "picked" && page.part === start.part) return false;
  if (action.settled.menu === "drawn" && start.menu !== undefined) return false;
  if (action.settled.section !== undefined && !sectionOpened(start, page)) return false;
  if (action.settled.journal === "shown" && start.journal === true) return false;
  if (action.settled.feedback === "shown" && start.feedback === true) return false;
  const { fold: _fold, section: _section, ...rest } = action.settled;
  if (!isSettled(rest, page, island)) return false;
  const differs = action.settled.arc === "pressed" || action.settled.question === "open" || action.settled.fold !== undefined || action.settled.part === "picked"
    || action.settled.menu !== undefined || action.settled.section !== undefined || action.settled.journal !== undefined || action.settled.feedback !== undefined
    || action.settled.project !== undefined;
  if (island === undefined && action.settled.note === undefined && !differs && isSettled(action.settled, start)) return false;
  return island === undefined ? {} : { island };
}

export interface RecorderOptions {
  catalogue: readonly LagAction[];
  send(readings: LagReading[]): Promise<void>;
  size?(story: string): number | undefined;
  surface?(): string;
}

type Pending = {
  at: number;
  start: PageState;
  progress: boolean;
  answered: boolean;
  last?: PageState;
  settled?: { action: LagAction & { field: string }; at: number; island?: string; frames: number };
};

const answered = (start: PageState, page: PageState) => page.progress || page.selected !== start.selected || page.note !== start.note
  || page.panelOpen !== start.panelOpen || page.mode !== start.mode || page.sessionSelected !== start.sessionSelected
  || page.tab !== start.tab || page.arc !== start.arc || (page.questions ?? []).join() !== (start.questions ?? []).join()
  || (page.folds ?? []).join() !== (start.folds ?? []).join() || page.part !== start.part || page.away !== start.away
  || page.menu !== start.menu || page.journal !== start.journal || page.feedback !== start.feedback
  || page.project !== start.project;

type Turning = { at: number; view: "forest" | "library"; moved: boolean; frames: number[]; movedAt: number; stirred: boolean; ended?: { at: number; frames: number } };

type Made = { at: number; kind: FreezeInput["kind"] };

type RecorderState = {
  options: RecorderOptions;
  actions: (LagAction & { field: string })[];
  turnActions: (LagAction & { field: string })[];
  limitMs: number;
  switchLimitMs: number;
  events: Entry[];
  frames: Entry[];
  inputs: Made[];
  readings: LagReading[];
  pending?: Pending | undefined;
  turning?: Turning | undefined;
  flushWanted: boolean;
};

function sendReadings(s: RecorderState): void {
  s.flushWanted = false;
  if (s.readings.length === 0) return;
  const batch = s.readings;
  s.readings = [];
  void s.options.send(batch).catch(() => { });
}

function endPending(s: RecorderState): void {
  s.pending = undefined;
  if (s.flushWanted && s.turning === undefined) sendReadings(s);
}

function endTurn(s: RecorderState, done: Turning): void {
  s.turning = undefined;
  const action = s.turnActions.find((one) => one.turns === done.view), ended = done.ended;
  if (done.moved && ended !== undefined && action !== undefined) {
    const loaf = s.frames.filter((e) => e.start + e.duration >= done.at && e.start <= ended.at);
    const read = turnFrames(done.frames, action.budget.frameMs);
    s.readings.push({
      name: action.field, response: 0, longFrames: loaf.length, longestFrame: Math.round(Math.max(0, ...loaf.map((e) => e.duration))), settled: 0, progress: false,
      frames: { p50: Math.round(read.p50), p95: Math.round(read.p95), max: Math.round(read.max), over: read.over },
    });
  }
  if (s.flushWanted && s.pending === undefined) sendReadings(s);
}

function finish(s: RecorderState, done: NonNullable<Pending["settled"]>, from: Pending): void {
  const ev = s.events.filter((e) => e.start >= from.at && e.start <= done.at);
  const loaf = s.frames.filter((e) => e.start + e.duration >= from.at && e.start <= done.at);
  const size = done.island === undefined ? undefined : s.options.size?.(done.island);
  s.readings.push({
    name: done.action.field,
    response: Math.round(Math.max(0, ...ev.map((e) => e.duration))),
    longFrames: loaf.length,
    longestFrame: Math.round(Math.max(0, ...loaf.map((e) => e.duration))),
    settled: Math.round(done.at - from.at),
    progress: from.progress,
    ...(size === undefined ? {} : { size }),
  });
}

function turnFrame(s: RecorderState, at: number): void {
  const under = s.turning;
  if (under === undefined) return;
  if (under.ended !== undefined) {
    if (++under.ended.frames >= FRAMES_AFTER_SETTLED) endTurn(s, under);
    return;
  }
  if (under.stirred) [under.movedAt, under.stirred] = [at, false];
  if (at - under.movedAt > s.limitMs) endTurn(s, under);
  else under.frames.push(at);
}

function pageFrame(s: RecorderState, at: number, page: PageState): void {
  const under = s.pending;
  if (under === undefined) return;
  if (under.settled !== undefined) {
    if (++under.settled.frames < FRAMES_AFTER_SETTLED) return;
    finish(s, under.settled, under);
    endPending(s);
    return;
  }
  if (page.progress) under.progress = true;
  if (answered(under.start, page)) under.answered = true;
  under.last = page;
  for (const action of s.actions) {
    const settled = settledFrom(action, under.start, page);
    if (settled === false) continue;
    under.settled = { action, at, frames: 0, ...settled };
    return;
  }
  if (at - under.at > (page.project !== under.start.project ? s.switchLimitMs : s.limitMs)) endPending(s);
}

function pageFreeze(s: RecorderState, frame: Entry): LagReading {
  const input = s.inputs.findLast((one) => one.at <= frame.start + frame.duration);
  return freezeReading(Math.round(frame.duration), {
    side: "page",
    surface: s.options.surface?.() ?? "app",
    ...(input === undefined ? {} : { input: { kind: input.kind, ago: Math.round(Math.max(0, frame.start - input.at)) } }),
  });
}

function observeEntries(s: RecorderState, entries: { events?: readonly Entry[]; frames?: readonly Entry[] }): void {
  const latest = Math.max(0, ...[...(entries.events ?? []), ...(entries.frames ?? [])].map((e) => e.start));
  const kept = (e: Entry) => e.start >= latest - KEEP_ENTRIES_MS;
  s.events = [...s.events, ...(entries.events ?? [])].filter(kept);
  s.frames = [...s.frames, ...(entries.frames ?? [])].filter(kept);
  for (const frame of entries.frames ?? []) if (frame.duration >= FREEZE_MS) s.readings.push(pageFreeze(s, frame));
}

export function createRecorder(options: RecorderOptions) {
  const actions = fieldActions(options.catalogue);
  const s: RecorderState = {
    options,
    actions,
    turnActions: options.catalogue.filter((action): action is LagAction & { field: string } => action.turns !== undefined && action.field !== undefined),
    limitMs: Math.max(0, ...actions.filter((action) => action.settled.project === undefined).map((action) => action.limitMs)),
    switchLimitMs: Math.max(0, ...actions.map((action) => action.limitMs)),
    events: [],
    frames: [],
    inputs: [],
    readings: [],
    flushWanted: false,
  };

  return {
    get pending(): boolean {
      return s.pending !== undefined || s.turning !== undefined;
    },
    turnStart(at: number, view: "forest" | "library"): void {
      s.turning = { at, view, moved: false, frames: [], movedAt: at, stirred: false };
    },
    turnMove(): void {
      if (s.turning !== undefined && s.turning.ended === undefined) s.turning.moved = s.turning.stirred = true;
    },
    turnFrame(at: number): void {
      turnFrame(s, at);
    },
    turnEnd(at: number): void {
      if (s.turning !== undefined && s.turning.ended === undefined) s.turning.ended = { at, frames: 0 };
    },
    made(at: number, kind: Made["kind"]): void {
      s.inputs = [...s.inputs, { at, kind }].slice(-KEEP_INPUTS);
    },
    input(at: number, start: PageState): void {
      const pending = s.pending;
      const working = pending !== undefined && pending.answered && pending.last !== undefined && (!pending.last.still || pending.last.progress);
      if (pending?.settled === undefined && !working) s.pending = { at, start, progress: false, answered: false };
    },
    scripted(): void {
      if (s.pending !== undefined && s.pending.settled === undefined) endPending(s);
    },
    frame(at: number, page: PageState): void {
      pageFrame(s, at, page);
    },
    observe(entries: { events?: readonly Entry[]; frames?: readonly Entry[] }): void {
      observeEntries(s, entries);
    },
    flush(): void {
      if (s.pending === undefined && s.turning === undefined) sendReadings(s);
      else s.flushWanted = true;
    },
  };
}

export type Recorder = ReturnType<typeof createRecorder>;
