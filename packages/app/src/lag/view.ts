import { CATALOGUE, sheetDrag, type PageState } from "@storytree/map-renderer/actions";
import type { LagBridge } from "./bridge.js";
import { createRecorder, type Entry } from "./recorder.js";

const FLUSH_EVERY_MS = 30_000;

export type RecorderWindow = Pick<Window, "addEventListener" | "removeEventListener" | "requestAnimationFrame" | "setTimeout" | "setInterval" | "clearInterval" | "location" | "document" | "performance">
  & { PerformanceObserver?: typeof PerformanceObserver; storytreeGlobe?: GlobeSeam };

type GlobeSeam = { islands(): { story: string; capabilities: number }[]; still(): boolean };

function readLeftPanel(document: Document): Pick<PageState, "tab" | "arc" | "questions"> {
  const open = (element: Element | null) => element !== null && !(element as HTMLElement).hidden;
  const tab = document.querySelector<HTMLElement>("#side-rail")?.dataset.surfaceId;
  const drawn = (tab === "arcs" || tab === "sessions") && open(document.querySelector(`#rail-${tab}`)) && document.querySelector(tab === "arcs" ? "#rail-arcs .arc-lanes" : "#rail-sessions .sessions-list") !== null;
  const shown = [...document.querySelectorAll<HTMLElement>("details.arc-question-row[open]")].filter((row) => open(row.querySelector(".arc-question")));
  return {
    tab: drawn ? tab : undefined,
    arc: document.querySelector<HTMLElement>(".arc-lane[aria-pressed=true]")?.dataset.arcSelect,
    questions: shown.map((row) => row.dataset.railQuestion ?? ""),
  };
}

function readOverlays(document: Document): Pick<PageState, "menu" | "menuDrawn" | "journal" | "feedback"> {
  const menu = document.querySelector<HTMLElement>("#app-menu")?.matches(":popover-open") === true
    ? document.querySelector<HTMLElement>("#app-menu [data-app-section][aria-pressed=true]")?.dataset.appSection : undefined;
  const pane = menu === undefined ? null : document.querySelector<HTMLElement>(`#app-${menu}`);
  const open = (selector: string) => document.querySelector(`.feedback-corner ${selector}:not([hidden])`) !== null;
  return {
    menu,
    menuDrawn: pane !== null && !pane.hidden && !pane.matches("[aria-busy=true]") && pane.querySelector("[aria-busy=true]") === null,
    journal: document.querySelector(".teaching-journal h3") !== null,
    feedback: open("[data-corner-picker]") || open("[data-corner-composer]"),
  };
}

function readSurface(document: Document): string {
  const { menu, journal, feedback } = readOverlays(document);
  if (menu !== undefined) return `menu:${menu}`;
  if (journal) return "journal";
  if (feedback) return "feedback";
  const panel = document.querySelector<HTMLElement>(".story-panel");
  if (panel !== null && !panel.hidden) return "story-panel";
  if (document.body.dataset.start === "settling") return "opening";
  return document.querySelector<HTMLElement>("[data-forest-mode]")?.dataset.forestMode ?? "app";
}

function readPage(win: RecorderWindow, withProgress: boolean): PageState {
  const document = win.document;
  const panel = document.querySelector<HTMLElement>(".story-panel");
  const shown = (element: Element) => !(element as HTMLElement).hidden && element.getClientRects().length > 0;
  return {
    selected: document.body.dataset.selected, note: document.body.dataset.note, panelOpen: panel !== null && !panel.hidden,
    mode: document.querySelector<HTMLElement>("[data-forest-mode]")?.dataset.forestMode,
    sessionSelected: document.querySelector(".session-row[data-selected]") !== null, still: win.storytreeGlobe?.still() ?? true,
    progress: withProgress && [...document.querySelectorAll("[role=progressbar], [aria-busy=true]")].some(shown),
    startSettled: document.body.dataset.start === "settled",
    rings: document.body.dataset.rings === "drawn",
    folds: [...document.querySelectorAll<HTMLElement>(".story-panel .panel-fold > .panel-handle[aria-expanded=true]")].flatMap((handle) => handle.parentElement?.dataset.fold ?? []),
    part: document.querySelector<HTMLElement>(".story-panel .panel-detail[data-capability-id]")?.dataset.capabilityId,
    away: document.querySelector("button.whole-map") !== null,
    project: document.body.dataset.project,
    ...readLeftPanel(document),
    ...readOverlays(document),
  };
}

export function mountLagRecorder(bridge: LagBridge, win: RecorderWindow = window): { stop(): void } | undefined {
  if (new URLSearchParams(win.location.search).get("lag-recorder") === "off") return undefined;
  const recorder = createRecorder({
    catalogue: CATALOGUE,
    send: (readings) => bridge.recordLag(readings),
    size: (story) => win.storytreeGlobe?.islands().find((island) => island.story === story)?.capabilities,
    surface: () => readSurface(win.document),
  });
  let watching = false;
  const watch = () => {
    watching = true;
    win.requestAnimationFrame((time) => {
      recorder.turnFrame(time);
      if (recorder.pending) watch();
      else watching = false;
      win.setTimeout(() => recorder.frame(win.performance.now(), readPage(win, true)), 0);
    });
  };
  const onInput = (event: Event) => {
    if (!event.isTrusted) return recorder.scripted();
    recorder.made(event.timeStamp, event.type as "pointerdown" | "keydown");
    const mode = event.type === "pointerdown" && (event.target as Element | null)?.tagName === "CANVAS" && sheetDrag(event as PointerEvent) === "spin"
      ? readPage(win, false).mode : undefined;
    if (mode === "forest" || mode === "library") recorder.turnStart(event.timeStamp, mode);
    else recorder.input(event.timeStamp, readPage(win, false));
    if (!watching) watch();
  };
  const onClick = (event: Event) => { if (!event.isTrusted) recorder.scripted(); };
  const onMove = (event: Event) => { if (event.isTrusted) recorder.turnMove(); };
  const onLetGo = (event: Event) => { if (event.isTrusted) recorder.turnEnd(event.timeStamp); };
  const turnListeners: [string, (event: Event) => void][] = [["click", onClick], ["pointermove", onMove], ["pointerup", onLetGo], ["pointercancel", onLetGo]];
  const observers: PerformanceObserver[] = [];
  const observe = (type: string, deliver: (entries: Entry[]) => void, options: PerformanceObserverInit) => {
    if (win.PerformanceObserver?.supportedEntryTypes?.includes(type) !== true) return;
    const observer = new win.PerformanceObserver((list) => deliver(list.getEntries().map((e) => ({ start: e.startTime, duration: e.duration }))));
    observer.observe({ type, buffered: false, ...options });
    observers.push(observer);
  };
  observe("event", (events) => recorder.observe({ events }), { durationThreshold: 16 } as PerformanceObserverInit);
  observe("long-animation-frame", (frames) => recorder.observe({ frames }), {});
  const flush = () => recorder.flush();
  const onHide = () => { if (win.document.visibilityState === "hidden") flush(); };
  for (const type of ["pointerdown", "keydown"]) win.addEventListener(type, onInput, { capture: true, passive: true });
  for (const [type, listener] of turnListeners) win.addEventListener(type, listener, { capture: true, passive: true });
  win.addEventListener("pagehide", flush);
  win.document.addEventListener("visibilitychange", onHide);
  const timer = win.setInterval(flush, FLUSH_EVERY_MS);
  return {
    stop() {
      for (const type of ["pointerdown", "keydown"]) win.removeEventListener(type, onInput, { capture: true });
      for (const [type, listener] of turnListeners) win.removeEventListener(type, listener, { capture: true });
      win.removeEventListener("pagehide", flush);
      win.document.removeEventListener("visibilitychange", onHide);
      win.clearInterval(timer);
      for (const observer of observers) observer.disconnect();
      flush();
    },
  };
}
