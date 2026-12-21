import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import type { LagReading } from "./bridge.js";
import { mountLagRecorder, type RecorderWindow } from "./view.js";

function page(search: string) {
  const dom = new Window();
  dom.document.body.innerHTML = `<div data-forest-mode="forest"><canvas></canvas></div><aside class="story-panel" hidden></aside>`;
  let now = 0;
  const frames: FrameRequestCallback[] = [];
  const after: (() => void)[] = [];
  const listeners = new Map<string, EventListener>();
  const timers: (() => void)[] = [];
  const win = {
    location: { search }, document: dom.document as unknown as Document, performance: { now: () => now },
    addEventListener: (type: string, listener: EventListener) => { listeners.set(type, listener); },
    removeEventListener: (type: string) => { listeners.delete(type); },
    requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
    setTimeout: (callback: () => void) => { after.push(callback); },
    setInterval: (callback: () => void) => timers.push(callback), clearInterval: () => {},
    storytreeGlobe: { islands: () => [{ story: "story_lib", title: "The library", capabilities: 14, x: 0, y: 0, visible: true }], notes: () => [], face: () => true, still: () => true },
  } as unknown as RecorderWindow;
  return {
    win, listeners, timers,
    click(at: number) { now = at; listeners.get("pointerdown")?.({ isTrusted: true, timeStamp: at } as unknown as Event); },
    scriptClick(at: number) { now = at; listeners.get("click")?.({ type: "click", isTrusted: false, timeStamp: at } as unknown as Event); },
    pointer(type: string, at: number, press: { button?: number; ctrlKey?: boolean } = {}) {
      now = at;
      listeners.get(type)?.({ type, isTrusted: true, timeStamp: at, button: 0, ctrlKey: false, isPrimary: true, target: dom.document.querySelector("canvas"), ...press } as unknown as Event);
    },
    frame(at: number) {
      now = at;
      frames.splice(0).forEach((callback) => callback(at));
      after.splice(0).forEach((callback) => callback());
    },
    openIsland(story: string) {
      dom.document.body.dataset.selected = story;
      (dom.document.querySelector(".story-panel") as unknown as HTMLElement).hidden = false;
    },
    closePanel() {
      delete dom.document.body.dataset.selected;
      (dom.document.querySelector(".story-panel") as unknown as HTMLElement).hidden = true;
    },
  };
}

test("5.2 · switched off, the recorder makes no call at all; switched on, a click's reading reaches the app at the next flush, not before", () => {
  const off = page("?lag-recorder=off");
  const sent: LagReading[][] = [];
  const bridge = { recordLag: async (readings: LagReading[]) => { sent.push(readings); } };
  assert.equal(mountLagRecorder(bridge, off.win), undefined);
  assert.equal(off.listeners.size, 0, "no input is listened to");
  assert.equal(off.timers.length, 0, "no flush is scheduled");

  const on = page("");
  const recorder = mountLagRecorder(bridge, on.win);
  assert.ok(recorder !== undefined);
  on.click(1000);
  on.openIsland("story_lib");
  on.frame(1040);
  on.frame(1056);
  on.frame(1073);
  assert.deepEqual(sent, [], "nothing is sent until the flush");
  on.timers.forEach((flush) => flush());
  assert.deepEqual(sent, [[{ name: "open-island", response: 0, longFrames: 0, longestFrame: 0, settled: 40, progress: false, size: 14 }]]);
  recorder.stop();
  assert.equal(on.listeners.size, 0);
});

test("5.1 · a panel a script closes after its user's click is no reading of that click; the user's own close is", () => {
  const sent: LagReading[][] = [];
  const on = page("");
  const recorder = mountLagRecorder({ recordLag: async (readings: LagReading[]) => { sent.push(readings); } }, on.win)!;
  on.openIsland("story_lib");
  on.click(1000);
  for (const at of [1016, 1033]) on.frame(at);
  on.scriptClick(3037);
  on.closePanel();
  for (const at of [3050, 3066, 3083]) on.frame(at);
  on.openIsland("story_lib");
  on.click(5000);
  on.closePanel();
  for (const at of [5016, 5033, 5050]) on.frame(at);
  on.timers.forEach((flush) => flush());
  assert.deepEqual(sent.flat().map((reading) => [reading.name, reading.settled]), [["close-panel", 16]]);
  recorder.stop();
  assert.equal(on.listeners.size, 0);
});

test("5.3 · a trusted Ctrl+drag or right-drag on the map's canvas is recorded as one turn of the view on show; a plain drag is no turn", () => {
  const sent: LagReading[][] = [];
  const on = page("");
  const recorder = mountLagRecorder({ recordLag: async (readings: LagReading[]) => { sent.push(readings); } }, on.win)!;
  on.pointer("pointerdown", 0);
  on.pointer("pointermove", 10);
  for (const at of [16, 33]) on.frame(at);
  on.pointer("pointerup", 40);
  on.frame(10_050);
  on.pointer("pointerdown", 11_000, { ctrlKey: true });
  for (const at of [11_016, 11_033]) on.frame(at);
  on.pointer("pointermove", 11_040, { ctrlKey: true });
  for (const at of [11_050, 11_066]) on.frame(at);
  on.pointer("pointerup", 11_070);
  for (const at of [11_083, 11_100]) on.frame(at);
  (on.win.document.querySelector("[data-forest-mode]") as HTMLElement).dataset.forestMode = "library";
  on.pointer("pointerdown", 13_000, { button: 2 });
  on.pointer("pointermove", 13_010, { button: 2 });
  for (const at of [13_016, 13_033]) on.frame(at);
  on.pointer("pointercancel", 13_040);
  for (const at of [13_050, 13_066]) on.frame(at);
  on.timers.forEach((flush) => flush());
  assert.deepEqual(sent.flat().map((reading) => [reading.name, reading.frames]), [
    ["turn-forest", { p50: 17, p95: 17, max: 17, over: 0 }],
    ["turn-library", { p50: 17, p95: 17, max: 17, over: 0 }],
  ]);
  recorder.stop();
  assert.equal(on.listeners.size, 0);
});

function leftPanel(on: ReturnType<typeof page>) {
  const doc = on.win.document;
  doc.body.insertAdjacentHTML("beforeend", `<aside id="side-rail" data-surface-id="sessions"><div role="tabpanel" id="rail-sessions"><div class="sessions-list"></div></div><div role="tabpanel" id="rail-arcs" hidden></div></aside>`);
  const side = doc.querySelector<HTMLElement>("#side-rail")!;
  const lane = (id: string, pressed: boolean, open: string[]) => `<section class="arc-row" data-arc-id="${id}"><button type="button" class="arc-lane" data-arc-select="${id}" aria-pressed="${pressed}"></button>`
    + ["question_a", "question_b"].map((question) => `<details class="arc-question-row" data-rail-question="${question}"${open.includes(question) ? " open" : ""}><summary>Why</summary><article class="arc-question">${question}</article></details>`).join("") + `</section>`;
  return {
    showTab(tab: "sessions" | "arcs") {
      side.dataset.surfaceId = tab;
      for (const panel of side.querySelectorAll<HTMLElement>("[role=tabpanel]")) panel.hidden = panel.id !== `rail-${tab}`;
    },
    drawLanes(pressed: string | undefined, open: string[] = []) {
      doc.querySelector("#rail-arcs")!.innerHTML = `<div class="arc-lanes">${lane("arc_a", pressed === "arc_a", open)}${lane("arc_b", pressed === "arc_b", open)}</div>`;
    },
    rings(state: "drawing" | "drawn" | undefined) { if (state === undefined) delete doc.body.dataset.rings; else doc.body.dataset.rings = state; },
    unfold(question: string) { doc.querySelector(`[data-rail-question=${question}]`)!.setAttribute("open", ""); },
    hideAnswer(question: string, hidden: boolean) { (doc.querySelector(`[data-rail-question=${question}] .arc-question`) as unknown as HTMLElement).hidden = hidden; },
  };
}

function recording() {
  const sent: LagReading[][] = [];
  const on = page("");
  const recorder = mountLagRecorder({ recordLag: async (readings: LagReading[]) => { sent.push(readings); } }, on.win)!;
  const left = leftPanel(on);
  const names = () => { on.timers.forEach((flush) => flush()); return sent.flat().map((reading) => [reading.name, reading.settled]); };
  return { on, recorder, left, names };
}

test("5.1 · a user's tab click becomes a reading once the tab's list is drawn in its shown panel, and the tab clicked back to is a reading too", () => {
  const { on, left, names } = recording();
  on.click(1000);
  left.showTab("arcs");
  on.frame(1016);
  left.drawLanes(undefined);
  for (const at of [1040, 1056, 1073]) on.frame(at);
  on.click(5000);
  left.showTab("sessions");
  for (const at of [5025, 5041, 5058]) on.frame(at);
  assert.deepEqual(names(), [["switch-to-arcs", 40], ["switch-to-sessions", 25]]);
});

test("5.1 · an arc lane its user clicks is a reading once the body says the map's rings are drawn, none for a click that presses no other arc", () => {
  const { on, left, names } = recording();
  left.showTab("arcs");
  left.drawLanes(undefined);
  on.click(1000);
  left.drawLanes("arc_a");
  left.rings("drawing");
  on.frame(1016);
  left.rings("drawn");
  for (const at of [1040, 1056, 1073]) on.frame(at);
  on.click(5000);
  left.drawLanes(undefined);
  for (const at of [5016, 5033, 5050]) on.frame(at);
  on.click(9000);
  left.drawLanes("arc_b");
  for (const at of [9016, 9033, 9050]) on.frame(at);
  assert.deepEqual(names(), [["open-arc", 40], ["open-arc", 16]]);
});

test("5.1 · a question its user unfolds is a reading once its text is shown, named by the question's own id; one already unfolded at the click is none", () => {
  const { on, left, names } = recording();
  left.showTab("arcs");
  left.drawLanes("arc_a", ["question_a"]);
  left.rings("drawn");
  on.click(1000);
  left.unfold("question_b");
  left.hideAnswer("question_b", true);
  on.frame(1016);
  left.hideAnswer("question_b", false);
  for (const at of [1040, 1056, 1073]) on.frame(at);
  on.click(5000);
  for (const at of [5016, 5033, 5050, 5000 + 10_001]) on.frame(at);
  assert.deepEqual(names(), [["open-arc-question", 40]]);
});

test("5.1 · a lane click that unfolds a question kept open is read as open-arc, once the rings are drawn", () => {
  const { on, left, names } = recording();
  left.showTab("arcs");
  left.drawLanes(undefined, ["question_a"]);
  on.click(1000);
  left.drawLanes("arc_b", ["question_a"]);
  left.rings("drawing");
  on.frame(1016);
  left.rings("drawn");
  for (const at of [1040, 1056, 1073]) on.frame(at);
  assert.deepEqual(names(), [["open-arc", 40]]);
});

function storyPanel(on: ReturnType<typeof page>) {
  const panel = on.win.document.querySelector<HTMLElement>(".story-panel")!;
  const fold = (kind: string, expanded: boolean) => `<section class="panel-fold" data-fold="${kind}"><button type="button" class="panel-handle" aria-expanded="${expanded}"></button></section>`;
  return {
    folds(open: string[]) { panel.innerHTML = ["contract", "open-work"].map((kind) => fold(kind, open.includes(kind))).join(""); },
    part(capability: string | undefined) {
      panel.querySelector(".panel-detail")?.remove();
      if (capability !== undefined) panel.insertAdjacentHTML("beforeend", `<div class="panel-detail" data-capability-id="${capability}"></div>`);
    },
    wholeMap(shown: boolean) {
      on.win.document.querySelector("button.whole-map")?.remove();
      if (shown) on.win.document.body.insertAdjacentHTML("beforeend", `<button type="button" class="whole-map">Whole map</button>`);
    },
  };
}

function recordingStory() {
  const sent: LagReading[][] = [];
  const on = page("");
  const recorder = mountLagRecorder({ recordLag: async (readings: LagReading[]) => { sent.push(readings); } }, on.win)!;
  on.openIsland("story_lib");
  const panel = storyPanel(on);
  const names = () => { on.timers.forEach((flush) => flush()); return sent.flat().map((reading) => [reading.name, reading.settled]); };
  return { on, recorder, panel, names };
}

test("5.1 · a fold its user opens is a reading of open-fold, read from the expanded handles' parents on the story panel, and a fold closed or kept is none", () => {
  const { on, panel, names } = recordingStory();
  panel.folds(["contract"]);
  on.click(1000);
  panel.folds(["contract", "open-work"]);
  for (const at of [1030, 1046, 1063]) on.frame(at);
  on.click(5000);
  panel.folds(["open-work"]);
  for (const at of [5016, 5033, 5050]) on.frame(at);
  on.click(9000);
  panel.folds(["open-work"]);
  for (const at of [9016, 9033, 9050, 9000 + 10_001]) on.frame(at);
  assert.deepEqual(names(), [["open-fold", 30]]);
});

test("5.1 · a part its user picks is a reading of drill-microscope, read from the story panel's detail capability id, and the part already shown is none", () => {
  const { on, panel, names } = recordingStory();
  on.click(1000);
  panel.part("capability_a");
  for (const at of [1025, 1041, 1058]) on.frame(at);
  on.click(5000);
  for (const at of [5016, 5033, 5050]) on.frame(at);
  on.click(9000);
  panel.part("capability_b");
  for (const at of [9040, 9056, 9073]) on.frame(at);
  assert.deepEqual(names(), [["drill-microscope", 25], ["drill-microscope", 40]]);
});

test("5.1 · the whole-map button's going is a reading of whole-map, and a click made with the button not shown is none", () => {
  const { on, panel, names } = recordingStory();
  panel.wholeMap(true);
  on.click(1000);
  panel.wholeMap(false);
  for (const at of [1030, 1046, 1063]) on.frame(at);
  on.click(5000);
  for (const at of [5016, 5033, 5050]) on.frame(at);
  on.click(9000);
  panel.wholeMap(true);
  for (const at of [9016, 9033, 9050, 9000 + 10_001]) on.frame(at);
  assert.deepEqual(names(), [["whole-map", 30]]);
});

const SECTIONS = ["projects", "sessions", "sharing", "library", "surfaces", "updates", "help"];

function appMenu(on: ReturnType<typeof page>) {
  const doc = on.win.document;
  doc.body.insertAdjacentHTML("beforeend", `<header><button type="button" class="app-gear" aria-expanded="false"></button></header>
    <div id="app-menu"><nav>${SECTIONS.map((id) => `<button type="button" data-app-section="${id}" aria-pressed="${id === "projects"}"></button>`).join("")}</nav>
    <div class="app-menu-content">${SECTIONS.map((id) => `<section id="app-${id}"${id === "projects" ? "" : " hidden"}><div data-read></div></section>`).join("")}</div></div>`);
  const menu = doc.querySelector<HTMLElement>("#app-menu")!;
  const gear = doc.querySelector<HTMLElement>(".app-gear")!;
  const matches = menu.matches.bind(menu);
  let shown = false;
  Object.assign(menu, { matches: (selector: string) => selector === ":popover-open" ? shown : matches(selector) });
  const pane = (id: string) => doc.querySelector<HTMLElement>(`#app-${id}`)!;
  return {
    open() { shown = true; gear.setAttribute("aria-expanded", "true"); },
    close() { shown = false; gear.setAttribute("aria-expanded", "false"); },
    press(section: string) {
      for (const button of doc.querySelectorAll<HTMLElement>("[data-app-section]")) button.setAttribute("aria-pressed", String(button.dataset.appSection === section));
      for (const id of SECTIONS) pane(id).hidden = id !== section;
    },
    busy(section: string, on: boolean, within = false) {
      const target = within ? pane(section).querySelector<HTMLElement>("[data-read]")! : pane(section);
      if (on) target.setAttribute("aria-busy", "true"); else target.removeAttribute("aria-busy");
    },
  };
}

function overlays(on: ReturnType<typeof page>) {
  const doc = on.win.document;
  doc.body.insertAdjacentHTML("beforeend", `<section class="teaching-journal"></section>
    <div class="feedback-corner"><section data-corner-composer hidden></section><div data-corner-picker hidden></div><button type="button" data-corner-button></button></div>`);
  const journal = doc.querySelector<HTMLElement>(".teaching-journal")!;
  const hide = (selector: string, hidden: boolean) => { doc.querySelector<HTMLElement>(selector)!.hidden = hidden; };
  return {
    journal(shown: boolean) { journal.innerHTML = shown ? `<h3>What you've learned</h3><p>Cards appear here.</p>` : ""; },
    bare() { journal.innerHTML = `<p>Cards appear here.</p>`; },
    composer(shown: boolean) { hide("[data-corner-composer]", !shown); },
    picker(shown: boolean) { hide("[data-corner-picker]", !shown); },
  };
}

function recordingMenu() {
  const { on, recorder, names } = recording();
  return { on, recorder, names, menu: appMenu(on), overlay: overlays(on) };
}

test("5.1 · the gear opened is a reading of open-app-menu once the pressed section's pane holds no busy read, and a menu closed or a pressed section read while it is closed is none", () => {
  const { on, menu, names } = recordingMenu();
  on.click(1000);
  menu.open();
  menu.busy("projects", true);
  on.frame(1016);
  menu.busy("projects", false);
  for (const at of [1040, 1056, 1073]) on.frame(at);
  on.click(5000);
  for (const at of [5016, 5033, 5050]) on.frame(at);
  menu.close();
  menu.press("projects");
  on.click(9000);
  menu.press("sessions");
  for (const at of [9016, 9033, 9050, 9000 + 10_001]) on.frame(at);
  assert.deepEqual(names(), [["open-app-menu", 40]]);
});

test("5.1 · a section pressed in the open menu is a reading of open-menu-section once its pane, and anything read inside it, holds no aria-busy, and the section already pressed is none", () => {
  const { on, menu, names } = recordingMenu();
  menu.open();
  on.click(1000);
  menu.press("sessions");
  menu.busy("sessions", true);
  on.frame(1016);
  menu.busy("sessions", false);
  for (const at of [1090, 1106, 1123]) on.frame(at);
  on.click(5000);
  for (const at of [5016, 5033, 5050]) on.frame(at);
  on.click(9000);
  menu.press("library");
  menu.busy("library", true, true);
  on.frame(9016);
  menu.busy("library", false, true);
  for (const at of [9060, 9076, 9093]) on.frame(at);
  assert.deepEqual(names(), [["open-menu-section", 90], ["open-menu-section", 60]]);
});

test("5.1 · a Help click that draws the teaching journal's heading is a reading of open-teaching-journal, never of open-menu-section; a shelf with no heading, or a journal already shown at the click, is none", () => {
  const { on, menu, overlay, names } = recordingMenu();
  menu.open();
  overlay.journal(false);
  on.click(1000);
  menu.press("help");
  overlay.journal(true);
  for (const at of [1040, 1056, 1073]) on.frame(at);
  on.click(5000);
  for (const at of [5016, 5033, 5050]) on.frame(at);
  menu.close();
  overlay.journal(false);
  on.click(9000);
  overlay.bare();
  for (const at of [9016, 9033, 9050]) on.frame(at);
  overlay.journal(true);
  for (const at of [9100, 9116, 9133]) on.frame(at);
  assert.deepEqual(names(), [["open-teaching-journal", 40], ["open-teaching-journal", 100]]);
});

test("5.1 · the feedback corner's picker or composer shown after a click is a reading of open-feedback, and one already shown at the click is none", () => {
  const { on, overlay, names } = recordingMenu();
  on.click(1000);
  overlay.composer(true);
  for (const at of [1030, 1046, 1063]) on.frame(at);
  overlay.composer(false);
  on.click(5000);
  overlay.picker(true);
  for (const at of [5025, 5041, 5058]) on.frame(at);
  on.click(9000);
  for (const at of [9016, 9033, 9050, 9000 + 10_001]) on.frame(at);
  assert.deepEqual(names(), [["open-feedback", 30], ["open-feedback", 25]]);
});

test("5.1 · a click that changes body[data-project] is a reading of switch-project once the new project's start is settled and the map is still, never earlier, and a click leaving the project as it was is none", () => {
  const { on, names } = recording();
  const body = on.win.document.body;
  body.dataset.project = "home";
  body.dataset.start = "settled";
  on.click(1000);
  body.dataset.project = "other";
  body.dataset.start = "settling";
  for (const at of [1016, 1033, 1050]) on.frame(at);
  body.dataset.start = "settled";
  for (const at of [1100, 1116, 1133]) on.frame(at);
  on.click(5000);
  for (const at of [5016, 5033, 5050, 5000 + 10_001]) on.frame(at);
  assert.deepEqual(names(), [["switch-project", 100]]);
});
