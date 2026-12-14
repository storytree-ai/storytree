export type RailTab = "sessions" | "arcs";

const NAMES: Readonly<Record<RailTab, string>> = { sessions: "Sessions", arcs: "Arcs" };
const key = (project: string) => `storytree.app.rail-tab.v1:${project}`;
const SIZE_KEY = "storytree.app.rail.v1";
export const RAIL_MIN = 220;
const RAIL_MOST = 720;
export const RAIL_DEFAULT = 432;
const MAP_LEAST = 360;
const STEP = 16;

export function railBounds(windowWidth: number): { min: number; max: number; initial: number } {
  const max = Math.max(RAIL_MIN, Math.min(RAIL_MOST, windowWidth - MAP_LEAST));
  return { min: RAIL_MIN, max, initial: Math.min(max, Math.max(RAIL_MIN, Math.round(Math.min(RAIL_DEFAULT, windowWidth * 0.4)))) };
}

export function railDragged(x: number, bounds: { min: number; max: number }): { collapsed: true } | { collapsed: false; width: number } {
  if (x < bounds.min / 2) return { collapsed: true };
  return { collapsed: false, width: Math.round(Math.min(bounds.max, Math.max(bounds.min, x))) };
}

const TOGGLE_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/></svg>`;

export interface Rail {
  panel(tab: RailTab): HTMLElement;
  lower(): HTMLElement;
  badge(count: number): void;
  show(tab: RailTab): void;
  stop(): void;
}

type RailStorage = Pick<Storage, "getItem" | "setItem">;

interface Tabs {
  rail: HTMLElement;
  buttons: HTMLButtonElement[];
  badge: HTMLElement | null;
  choose(tab: RailTab): void;
}

function mountTabs(content: HTMLElement, tabs: readonly RailTab[], storage: RailStorage | undefined, project: string): Tabs {
  const document = content.ownerDocument;
  const kept = (() => { try { return storage?.getItem(key(project)); } catch { return null; } })();
  let shown: RailTab = tabs.find((tab) => tab === kept) ?? (tabs.includes("arcs") ? "arcs" : tabs[0]!);
  const rail = document.createElement("aside");
  rail.className = "side-rail";
  rail.id = "side-rail";
  rail.setAttribute("aria-label", "Sessions and arcs");
  rail.innerHTML = `<div class="side-rail-tabs" role="tablist" aria-label="Rail">${tabs.map((tab) =>
    `<button type="button" role="tab" id="rail-tab-${tab}" data-rail-tab="${tab}" aria-controls="rail-${tab}">${NAMES[tab]}${tab === "arcs" ? `<span class="side-rail-badge" data-rail-badge hidden></span>` : ""}</button>`).join("")}</div>`
    + tabs.map((tab) => `<div role="tabpanel" class="side-rail-panel" id="rail-${tab}" aria-labelledby="rail-tab-${tab}"></div>`).join("")
    + `<div class="side-rail-lower"></div>`;
  content.prepend(rail);
  const buttons = [...rail.querySelectorAll<HTMLButtonElement>("[data-rail-tab]")];
  const show = (tab: RailTab): void => {
    shown = tab;
    rail.dataset.surfaceId = tab;
    for (const button of buttons) {
      const on = button.dataset.railTab === tab;
      button.setAttribute("aria-selected", String(on));
      button.tabIndex = on ? 0 : -1;
    }
    for (const panel of rail.querySelectorAll<HTMLElement>("[role=tabpanel]")) panel.hidden = panel.id !== `rail-${tab}`;
  };
  show(shown);
  const choose = (tab: RailTab): void => {
    show(tab);
    try { storage?.setItem(key(project), tab); } catch { }
  };
  for (const button of buttons) button.addEventListener("click", () => choose(button.dataset.railTab as RailTab));
  rail.querySelector(".side-rail-tabs")!.addEventListener("keydown", (event) => {
    const { key: pressed } = event as KeyboardEvent;
    if (pressed !== "ArrowLeft" && pressed !== "ArrowRight") return;
    event.preventDefault();
    const next = tabs[(tabs.indexOf(shown) + (pressed === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
    choose(next);
    buttons.find((button) => button.dataset.railTab === next)?.focus();
  });
  return { rail, buttons, badge: rail.querySelector<HTMLElement>("[data-rail-badge]"), choose };
}

interface Sizing {
  content: HTMLElement;
  rail: HTMLElement;
  handle: HTMLElement;
  toggle: HTMLButtonElement | undefined;
  storage: RailStorage | undefined;
  view: Window;
  width: number;
  collapsed: boolean;
  dragging: { pointer: number; from: number } | undefined;
}

const boundsOf = (z: Sizing) => railBounds(z.view.innerWidth);

function readSize(storage: RailStorage | undefined): { width: number | undefined; collapsed: boolean } {
  try {
    const read = JSON.parse(storage?.getItem(SIZE_KEY) ?? "null") as { width?: unknown; collapsed?: unknown } | null;
    return { width: typeof read?.width === "number" && Number.isFinite(read.width) ? read.width : undefined, collapsed: read?.collapsed === true };
  } catch { return { width: undefined, collapsed: false }; }
}

function mountHandle(rail: HTMLElement): HTMLElement {
  const handle = rail.ownerDocument.createElement("div");
  handle.className = "side-rail-handle";
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-controls", rail.id);
  handle.setAttribute("aria-label", "Resize the sidebar");
  handle.tabIndex = 0;
  rail.after(handle);
  return handle;
}

function mountToggle(rail: HTMLElement, host: HTMLElement | undefined): HTMLButtonElement | undefined {
  if (host === undefined) return undefined;
  const toggle = rail.ownerDocument.createElement("button");
  toggle.type = "button";
  toggle.className = "side-rail-toggle";
  toggle.setAttribute("aria-controls", rail.id);
  toggle.innerHTML = TOGGLE_ICON;
  host.prepend(toggle);
  return toggle;
}

function lay(z: Sizing, shownWidth: number, hide: boolean): void {
  const { min, max } = boundsOf(z);
  const at = Math.round(Math.min(max, Math.max(min, shownWidth)));
  z.rail.hidden = hide;
  z.content.style.setProperty("--rail-width", hide ? "0px" : `${at}px`);
  z.content.toggleAttribute("data-rail-collapsed", hide);
  z.handle.setAttribute("aria-valuemin", String(min));
  z.handle.setAttribute("aria-valuemax", String(max));
  z.handle.setAttribute("aria-valuenow", hide ? "0" : String(at));
  if (z.toggle) {
    z.toggle.setAttribute("aria-expanded", String(!hide));
    z.toggle.setAttribute("aria-label", hide ? "Show sidebar" : "Hide sidebar");
    z.toggle.title = hide ? "Show sidebar (Ctrl+B)" : "Hide sidebar (Ctrl+B)";
  }
}

const settle = (z: Sizing): void => { lay(z, z.width, z.collapsed); };

function keep(z: Sizing): void {
  try { z.storage?.setItem(SIZE_KEY, JSON.stringify({ width: z.width, collapsed: z.collapsed })); } catch { }
}

function setCollapsed(z: Sizing, hide: boolean): void {
  z.collapsed = hide;
  settle(z);
  keep(z);
}

const left = (z: Sizing): number => z.content.getBoundingClientRect().left;

function onMove(z: Sizing, event: Event): void {
  const { clientX, pointerId } = event as PointerEvent;
  if (z.dragging === undefined || pointerId !== z.dragging.pointer) return;
  const next = railDragged(clientX - left(z), boundsOf(z));
  if (next.collapsed) lay(z, z.width, true);
  else { z.width = next.width; lay(z, z.width, false); }
}

function onUp(z: Sizing, event: Event): void {
  const { clientX, pointerId } = event as PointerEvent;
  if (z.dragging === undefined || pointerId !== z.dragging.pointer) return;
  const { from } = z.dragging;
  z.dragging = undefined;
  z.content.removeAttribute("data-rail-dragging");
  const next = railDragged(clientX - left(z), boundsOf(z));
  if (next.collapsed) { z.collapsed = true; z.width = from; }
  else { z.width = next.width; z.collapsed = false; }
  settle(z);
  keep(z);
}

function onPointerDown(z: Sizing, event: Event): void {
  const { button, pointerId } = event as PointerEvent;
  if (button !== 0) return;
  event.preventDefault();
  z.dragging = { pointer: pointerId, from: z.width };
  z.content.setAttribute("data-rail-dragging", "");
}

function onHandleKey(z: Sizing, event: Event): void {
  const { key: pressed } = event as KeyboardEvent;
  if (pressed === "Enter") { event.preventDefault(); setCollapsed(z, !z.collapsed); return; }
  if (pressed !== "ArrowLeft" && pressed !== "ArrowRight") return;
  event.preventDefault();
  if (z.collapsed) { if (pressed === "ArrowRight") setCollapsed(z, false); return; }
  const { min, max } = boundsOf(z);
  z.width = Math.min(max, Math.max(min, z.width + (pressed === "ArrowRight" ? STEP : -STEP)));
  settle(z);
  keep(z);
}

function onShortcut(z: Sizing, event: Event): void {
  const pressed = event as KeyboardEvent;
  if (!(pressed.ctrlKey || pressed.metaKey) || pressed.altKey || pressed.shiftKey || pressed.key.toLowerCase() !== "b") return;
  const target = pressed.target as HTMLElement | null;
  if (target?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
  event.preventDefault();
  setCollapsed(z, !z.collapsed);
}

function mountSizing(content: HTMLElement, rail: HTMLElement, storage: RailStorage | undefined, toggleHost: HTMLElement | undefined): { collapsed(): boolean; setCollapsed(hide: boolean): void; stop(): void } {
  const document = content.ownerDocument;
  const view = document.defaultView!;
  const size = readSize(storage);
  const z: Sizing = { content, rail, handle: mountHandle(rail), toggle: undefined, storage, view, width: size.width ?? railBounds(view.innerWidth).initial, collapsed: size.collapsed, dragging: undefined };
  z.toggle = mountToggle(rail, toggleHost);
  settle(z);
  z.toggle?.addEventListener("click", () => setCollapsed(z, !z.collapsed));
  const move = (event: Event): void => onMove(z, event);
  const up = (event: Event): void => onUp(z, event);
  const shortcut = (event: Event): void => onShortcut(z, event);
  const resize = (): void => settle(z);
  z.handle.addEventListener("pointerdown", (event) => onPointerDown(z, event));
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", up);
  z.handle.addEventListener("keydown", (event) => onHandleKey(z, event));
  document.addEventListener("keydown", shortcut);
  view.addEventListener("resize", resize);
  return {
    collapsed: () => z.collapsed,
    setCollapsed: (hide) => setCollapsed(z, hide),
    stop() {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("keydown", shortcut);
      view.removeEventListener("resize", resize);
      rail.remove();
      z.handle.remove();
      z.toggle?.remove();
      content.style.removeProperty("--rail-width");
      content.removeAttribute("data-rail-collapsed");
      content.removeAttribute("data-rail-dragging");
    },
  };
}

export function mountRail(content: HTMLElement, options: { project: string; tabs: readonly RailTab[]; storage?: RailStorage; toggleHost?: HTMLElement }): Rail | undefined {
  const tabs = (["sessions", "arcs"] as const).filter((tab) => options.tabs.includes(tab));
  if (tabs.length === 0) return undefined;
  const storage = options.storage ?? content.ownerDocument.defaultView?.localStorage;
  const { rail, buttons, badge, choose } = mountTabs(content, tabs, storage, options.project);
  const sizing = mountSizing(content, rail, storage, options.toggleHost);

  return {
    panel: (tab) => rail.querySelector<HTMLElement>(`#rail-${tab}`)!,
    lower: () => rail.querySelector<HTMLElement>(".side-rail-lower")!,
    show(tab) {
      if (tabs.includes(tab)) choose(tab);
      if (sizing.collapsed()) sizing.setCollapsed(false);
    },
    badge(count) {
      if (!badge) return;
      badge.hidden = count === 0;
      badge.innerHTML = `<span class="side-rail-badge-mark" aria-hidden="true">?</span>${count}`;
      badge.title = `${count} waiting on you`;
      buttons.find((button) => button.dataset.railTab === "arcs")?.setAttribute("aria-label", count === 0 ? "Arcs" : `Arcs, ${count} waiting on you`);
    },
    stop: sizing.stop,
  };
}
