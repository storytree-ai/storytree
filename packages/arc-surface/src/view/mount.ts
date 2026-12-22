import type { BoardReads } from "../board/reads.js";
import { isBoardSnapshot, watchBoard, type BoardReading, type BoardState } from "../board/live-board.js";
import { pageKept } from "../live-reading/kept.js";
import { openCapabilities, openContracts, type BoardScope } from "../board/board.js";
import type { BoardView } from "../board/board.js";
import type { ClosedRange } from "../board/closed-range.js";
import type { ArcDrawn } from "../board/smoke.js";
import { pageTimers, type Timers } from "../board/timers.js";
import type { CiExpected } from "../board/ci-bars.js";
import { copyIcon, renderBoard, renderCiBars, type ClaimMarks } from "./render.js";
import { readPreferences, writePreferences } from "./preferences.js";
import type { ArcQueue } from "../waits/waits.js";

export interface ArcSurface {
  stop(): void;
  openIncrement(id: string): void;
}

interface ArcSurfaceOptions {
  project: string;
  reads: BoardReads;
  timers?: Timers;
  reading: BoardReading;
  marks: ClaimMarks;
  startAfter?: PromiseLike<unknown>;
  onFreshDraw?: () => void;
  onWaiting?: (count: number) => void;
  onOpened?: (capabilities: readonly string[] | undefined, contracts: readonly string[] | undefined) => void;
  ciExpected?: () => PromiseLike<CiExpected | undefined>;
}

interface Mounted {
  readonly options: ArcSurfaceOptions;
  readonly root: HTMLElement;
  readonly rail: HTMLElement;
  readonly body: HTMLElement;
  readonly status: HTMLElement;
  readonly ciDrawn: Map<string, string>;
  readonly folds: Set<string>;
  readonly queues: Set<string>;
  scope: BoardScope;
  opened: string | undefined;
  closedRange: ClosedRange;
  state: BoardState | undefined;
  readFresh: boolean;
  drawn: string | undefined;
  waiting: number | undefined;
  toldOpened: string | undefined;
  perRow: number | undefined;
  asked: string | undefined;
  named: string | undefined;
}

type Focus = { attribute: string | undefined; key: string | null | undefined; fold: string | undefined };

const holds = (queue: ArcQueue, arc: string): boolean => queue.arc.id === arc || queue.queued.some((queued) => holds(queued, arc));
const EXPECTED_EVERY_MS = 10 * 60_000;
const FOCUS_ATTRIBUTES = ["data-arc-select", "data-arc-scope", "data-arc-queue", "data-closed-range", "data-copy-arc-title"];
const FOLDS = "details[data-fold-key]";

function tellOpened(m: Mounted, work: { capabilities: readonly string[]; contracts: readonly string[] } | undefined): void {
  const key = work === undefined ? undefined : JSON.stringify(work);
  if (key === m.toldOpened) return;
  m.toldOpened = key;
  m.options.onOpened?.(work?.capabilities, work?.contracts);
}

function measure(m: Mounted): number | undefined {
  const width = m.body.querySelector<HTMLElement>(".arc-lane .arc-bars")?.clientWidth ?? 0;
  return width > 0 ? Math.floor((width + 3) / 19) : m.perRow;
}

function take(m: Mounted, board: BoardView): string | undefined {
  const id = m.asked;
  const lane = id === undefined ? undefined : board.lanes.find(({ view }) => view.increments.some((work) => work.id === id));
  if (!lane) return undefined;
  m.asked = undefined;
  m.named = id;
  m.opened = lane.id;
  const head = board.queues.find((queue) => holds(queue, lane.id));
  if (head) m.queues.add(head.arc.id);
  const key = `rail:${lane.id}:increment:${id}`;
  m.folds.add(key);
  return key;
}

function sayDrawn(drawn?: ArcDrawn): void {
  const current = JSON.parse(document.body.dataset.drew ?? "{}");
  if (drawn) current.arcSurface = drawn; else delete current.arcSurface;
  document.body.dataset.drew = JSON.stringify(current);
}

function paintStatus(m: Mounted, next: BoardState): void {
  m.rail.dataset.arcState = next.status;
  m.status.textContent = next.status === "loading" ? "Reading arcs…" : next.status === "refreshing" ? "Showing the arcs as last read. Refreshing…"
    : next.status === "error" ? `Arcs could not be read: ${next.error}${next.error?.endsWith(".") ? "" : "."} Retrying…` : "";
  m.status.setAttribute("role", next.status === "error" ? "alert" : "status");
}

function focusOf(): Focus {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const attribute = FOCUS_ATTRIBUTES.find((name) => focused?.hasAttribute(name));
  const key = attribute ? focused?.getAttribute(attribute) : undefined;
  const fold = focused?.tagName === "SUMMARY" ? focused.parentElement?.dataset.foldKey : undefined;
  return { attribute, key, fold };
}

function writeBoard(m: Mounted, board: NonNullable<BoardState["board"]>): void {
  const html = renderBoard(board, m.options.marks, m.opened, m.queues, m.perRow, true, m.named);
  if (html !== m.drawn) { m.body.innerHTML = html; m.drawn = html; m.ciDrawn.clear(); }
  for (const holder of m.body.querySelectorAll<HTMLElement>("[data-ci-lane]")) {
    const id = holder.dataset.ciLane!;
    const lane = board.lanes.find((one) => one.id === id);
    const bars = lane ? renderCiBars(lane) : "";
    if (m.ciDrawn.get(id) !== bars) { holder.innerHTML = bars; m.ciDrawn.set(id, bars); }
  }
}

function openFolds(m: Mounted, shown: string | undefined): HTMLDetailsElement | undefined {
  const row = shown === undefined ? undefined : [...m.root.querySelectorAll<HTMLDetailsElement>(FOLDS)].find((detail) => detail.dataset.foldKey === shown);
  for (let fold = row?.parentElement?.closest<HTMLElement>(FOLDS); fold; fold = fold.parentElement?.closest<HTMLElement>(FOLDS)) m.folds.add(fold.dataset.foldKey!);
  for (const detail of m.root.querySelectorAll<HTMLDetailsElement>(FOLDS)) detail.open = m.folds.has(detail.dataset.foldKey!);
  return row;
}

function restoreFocus(m: Mounted, focus: Focus): void {
  if (focus.attribute) [...m.root.querySelectorAll<HTMLElement>("button")].find((button) => button.getAttribute(focus.attribute!) === focus.key)?.focus({ preventScroll: true });
  if (focus.fold) [...m.root.querySelectorAll<HTMLElement>(FOLDS)].find((detail) => detail.dataset.foldKey === focus.fold)?.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
}

function keepRowInView(m: Mounted, row: HTMLElement, lanes: Element | null): void {
  const headTop = [...m.body.querySelectorAll<HTMLElement>("[data-arc-select]")].find((button) => button.dataset.arcSelect === m.opened)?.getBoundingClientRect().top;
  if (lanes && headTop !== undefined && row.getBoundingClientRect().bottom - headTop <= lanes.clientHeight) lanes.scrollTop += headTop - lanes.getBoundingClientRect().top;
  else row.scrollIntoView?.({ block: "nearest" });
}

function drawnOf(body: HTMLElement): ArcDrawn {
  const folded = [...body.querySelectorAll<HTMLElement>("[data-folded-ids]")].flatMap((node) => node.dataset.foldedIds!.split(" "));
  return {
    arcs: [...new Set([...body.querySelectorAll<HTMLElement>("[data-arc-id]")].map((node) => node.dataset.arcId!))],
    increments: [...new Set([...body.querySelectorAll<HTMLElement>("[data-increment-id]")].map((node) => node.dataset.incrementId!).concat(folded))],
    holders: [...body.querySelectorAll<HTMLElement>("[data-agent-session]")].map((node) => ({ work: node.dataset.workId!, session: node.dataset.agentSession!, label: node.dataset.agentLabel! })),
    ...(folded.length ? { folded } : {}),
  };
}

function draw(m: Mounted, next: BoardState): void {
  const sameScope = m.state?.board?.scope === next.board?.scope;
  m.state = next;
  const firstFresh = next.status === "ready" && !m.readFresh;
  if (next.status === "ready") m.readFresh = true;
  paintStatus(m, next);
  const board = next.board;
  if (!board) return;
  const shown = take(m, board);
  const lane = board.lanes.find(({ id }) => id === m.opened);
  if (!lane) m.opened = undefined;
  tellOpened(m, lane === undefined ? undefined : { capabilities: openCapabilities(lane.view), contracts: openContracts(lane.view) });
  if (next.waiting !== undefined && next.waiting !== m.waiting) { m.waiting = next.waiting; m.options.onWaiting?.(m.waiting); }
  const focus = focusOf();
  const lanesTop = sameScope ? m.body.querySelector(".arc-lanes")?.scrollTop ?? 0 : 0;
  writeBoard(m, board);
  const measured = measure(m);
  if (measured !== m.perRow) { m.perRow = measured; writeBoard(m, board); }
  const row = openFolds(m, shown);
  restoreFocus(m, focus);
  const lanes = m.body.querySelector(".arc-lanes");
  if (lanes) lanes.scrollTop = lanesTop;
  if (row) keepRowInView(m, row, lanes);
  sayDrawn(drawnOf(m.body));
  if (firstFresh) m.options.onFreshDraw?.();
}

function copyTitle(m: Mounted, button: HTMLButtonElement): void {
  const title = m.state?.board?.lanes.find(({ id }) => id === button.dataset.copyArcTitle)?.title;
  if (!title) return;
  const say = (text: string) => {
    button.textContent = text;
    setTimeout(() => { if (button.isConnected) button.innerHTML = copyIcon; }, 1500);
  };
  void Promise.resolve().then(() => navigator.clipboard.writeText(title)).then(() => say("Copied"), () => say("Copy failed"));
}

function onClick(m: Mounted, watching: ReturnType<typeof watchBoard>, event: Event): void {
  const button = (event.target as Element).closest<HTMLButtonElement>("button");
  if (!button) return;
  if (button.hasAttribute("data-copy-arc-title")) copyTitle(m, button);
  const picked = button.dataset.arcSelect;
  if (picked) {
    m.named = undefined;
    const row = button.classList.contains("arc-lane");
    if (m.opened === picked) { m.opened = undefined; if (row) m.queues.delete(picked); }
    else { m.opened = picked; if (row) m.queues.add(picked); }
    if (m.state) draw(m, m.state);
  }
  if (button.dataset.arcScope) { m.scope = button.dataset.arcScope as BoardScope; m.opened = undefined; m.named = undefined; watching.setScope(m.scope); writePreferences(m.options.project, { scope: m.scope }); }
  if (button.dataset.closedRange) { m.closedRange = { preset: button.dataset.closedRange as "today" | "yesterday" | "week" }; m.opened = undefined; m.named = undefined; watching.setClosedRange(m.closedRange); }
  if (button.dataset.arcQueue) {
    const id = button.dataset.arcQueue;
    if (m.queues.has(id)) m.queues.delete(id); else m.queues.add(id);
    if (m.state) draw(m, m.state);
  }
}

function onChange(m: Mounted, watching: ReturnType<typeof watchBoard>, event: Event): void {
  const input = event.target as HTMLInputElement;
  if (!input.matches("[data-closed-from], [data-closed-to]") || !input.value) return;
  const shown = m.state?.board?.closed;
  if (!shown) return;
  m.closedRange = input.hasAttribute("data-closed-from") ? { from: input.value, to: shown.to } : { from: shown.from, to: input.value };
  m.opened = undefined; m.named = undefined; watching.setClosedRange(m.closedRange);
}

function mountedIn(host: HTMLElement, options: ArcSurfaceOptions): Mounted {
  const root = document.createElement("div");
  root.className = "arc-surface-mount";
  root.innerHTML = `<section class="arc-rail" aria-label="Arcs" data-surface-id="arcs"><div class="arc-status" role="status"></div><div class="arc-body"></div></section>`;
  host.append(root);
  return {
    options,
    root,
    rail: root.querySelector<HTMLElement>(".arc-rail")!,
    body: root.querySelector<HTMLElement>(".arc-body")!,
    status: root.querySelector<HTMLElement>(".arc-status")!,
    ciDrawn: new Map<string, string>(),
    folds: new Set<string>(),
    queues: new Set<string>(),
    scope: readPreferences(options.project).scope,
    opened: undefined,
    closedRange: { preset: "today" },
    state: undefined,
    readFresh: false,
    drawn: undefined,
    waiting: undefined,
    toldOpened: undefined,
    perRow: undefined,
    asked: undefined,
    named: undefined,
  };
}

export function mountArcSurface(host: HTMLElement, options: ArcSurfaceOptions): ArcSurface {
  const m = mountedIn(host, options);
  const resizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (m.state && measure(m) !== m.perRow) draw(m, m.state); }) : undefined;
  resizes?.observe(m.body);
  const watching = watchBoard({ ...options, kept: pageKept(`storytree.arc-surface.board.v1:${options.project}`, isBoardSnapshot), scope: m.scope, closedRange: m.closedRange, onState: (next) => draw(m, next) });
  const readExpected = () => { if (options.ciExpected) void Promise.resolve(options.ciExpected()).then((read) => { if (read) watching.setExpected(read); }, () => undefined); };
  readExpected();
  const stopExpected = options.ciExpected ? (options.timers ?? pageTimers).every(EXPECTED_EVERY_MS, readExpected) : () => undefined;
  m.root.addEventListener("click", (event) => onClick(m, watching, event));
  m.body.addEventListener("change", (event) => onChange(m, watching, event));
  m.root.addEventListener("toggle", (event) => {
    const detail = event.target as HTMLDetailsElement;
    if (!detail.isConnected || !detail.dataset.foldKey) return;
    if (detail.open) m.folds.add(detail.dataset.foldKey); else m.folds.delete(detail.dataset.foldKey);
  }, true);
  return {
    stop() { watching.stop(); stopExpected(); resizes?.disconnect(); sayDrawn(); m.root.remove(); },
    openIncrement(id) { m.asked = id; if (m.state) draw(m, m.state); },
  };
}
