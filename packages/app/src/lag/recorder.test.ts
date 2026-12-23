import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOGUE, DEFAULT_BUDGET, type LagAction, type PageState } from "@storytree/map-renderer/actions";

import type { LagReading } from "./bridge.js";
import { createRecorder } from "./recorder.js";

const closed: PageState = { selected: undefined, note: undefined, panelOpen: false, mode: "forest", sessionSelected: false, still: true, progress: false, startSettled: true };
const open = (story: string, extra: Partial<PageState> = {}): PageState => ({ ...closed, selected: story, panelOpen: true, ...extra });

function recording(sizes: Record<string, number> = {}) {
  const sent: LagReading[][] = [];
  const recorder = createRecorder({ catalogue: CATALOGUE, send: async (batch) => { sent.push(batch); }, size: (story) => sizes[story] });
  return { sent, recorder };
}

test("5.1 · a catalogue action its user takes becomes one reading of its response, long frames, settled time, progress, name and size", () => {
  const { sent, recorder } = recording({ story_lib: 14 });

  recorder.input(1000, closed);
  recorder.observe({
    events: [{ start: 900, duration: 300 }, { start: 1000, duration: 136 }],
    frames: [{ start: 1020, duration: 80 }, { start: 1200, duration: 64 }, { start: 2000, duration: 400 }],
  });
  recorder.frame(1016, open("story_lib", { still: false, progress: true }));
  recorder.frame(1100, open("story_lib", { still: false }));
  recorder.frame(1350, open("story_lib"));
  recorder.frame(1366, open("story_lib"));
  recorder.frame(1383, open("story_lib"));

  recorder.input(5000, open("story_lib"));
  recorder.frame(5016, closed);
  recorder.frame(5033, closed);
  recorder.frame(5050, closed);

  recorder.input(9000, closed);
  recorder.frame(9016, closed);
  recorder.frame(9000 + 10_001, closed);

  recorder.input(30_000, open("story_lib"));
  recorder.frame(30_005, open("story_lib", { progress: true }));
  recorder.input(30_010, open("story_lib"));
  recorder.frame(30_016, open("story_two"));
  recorder.frame(30_033, open("story_two"));
  recorder.frame(30_050, open("story_two"));

  recorder.input(40_000, closed);
  recorder.frame(40_016, { ...closed, still: false });
  recorder.input(42_000.4, closed);
  recorder.frame(42_120.7, open("story_lib"));
  recorder.frame(42_137, open("story_lib"));
  recorder.frame(42_153, open("story_lib"));

  recorder.flush();
  assert.deepEqual(sent.flat().filter((reading) => reading.name === "freeze").map((reading) => reading.longestFrame), [400]);
  assert.deepEqual(sent.map((batch) => batch.filter((reading) => reading.name !== "freeze")), [[
    { name: "open-island", response: 136, longFrames: 2, longestFrame: 80, settled: 350, progress: true, size: 14 },
    { name: "close-panel", response: 0, longFrames: 0, longestFrame: 0, settled: 16, progress: false },
    { name: "open-island", response: 0, longFrames: 0, longestFrame: 0, settled: 16, progress: true },
    { name: "open-island", response: 0, longFrames: 0, longestFrame: 0, settled: 120, progress: false, size: 14 },
  ]]);
});

test("5.1 · a Library note and a session's row are recognised by what changed, and an action the field cannot tell is never guessed", () => {
  const { sent, recorder } = recording();
  const library: PageState = { ...closed, mode: "library" };
  recorder.input(100, library);
  recorder.frame(150, { ...library, note: "note_a", panelOpen: true });
  recorder.frame(166, { ...library, note: "note_a", panelOpen: true });
  recorder.frame(183, { ...library, note: "note_a", panelOpen: true });
  recorder.input(1000, closed);
  recorder.frame(1016, { ...closed, mode: "library", still: false });
  recorder.frame(1000 + 10_001, { ...closed, mode: "library", still: false });
  recorder.input(20_000, closed);
  recorder.frame(20_040, { ...closed, sessionSelected: true });
  recorder.frame(20_056, { ...closed, sessionSelected: true });
  recorder.frame(20_073, { ...closed, sessionSelected: true });
  recorder.flush();
  assert.deepEqual(sent.flat().map((reading) => [reading.name, reading.settled]), [["open-library-note", 50], ["open-session-row", 40]]);
});

test("5.2 · readings reach the app in batches, never between an action's input and its settling", () => {
  const { sent, recorder } = recording();
  recorder.flush();
  assert.equal(sent.length, 0, "nothing recorded, nothing sent");

  recorder.input(1000, open("story_a"));
  recorder.frame(1016, closed);
  recorder.frame(1033, closed);
  recorder.frame(1050, closed);
  recorder.input(2000, closed);
  recorder.frame(2016, open("story_a", { still: false }));
  assert.equal(recorder.pending, true);
  recorder.flush();
  assert.equal(sent.length, 0, "an action is under way: the reading already taken waits");
  recorder.frame(2100, open("story_a"));
  recorder.frame(2116, open("story_a"));
  assert.equal(recorder.pending, true, "settled, but its Event Timing entries are still to come");
  recorder.flush();
  assert.equal(sent.length, 0);
  recorder.frame(2133, open("story_a"));
  assert.equal(recorder.pending, false);
  assert.equal(sent.length, 1, "the flush asked for while the action was under way goes as soon as it ends");
  assert.deepEqual(sent[0]!.map((reading) => reading.name), ["close-panel", "open-island"]);
  recorder.flush();
  assert.equal(sent.length, 1, "none for an empty batch");

  recorder.input(3000, closed);
  recorder.frame(3016, closed);
  recorder.frame(3100, open("story_a"));
  recorder.frame(3116, open("story_a"));
  recorder.frame(3133, open("story_a"));
  recorder.input(20_000, closed);
  recorder.flush();
  assert.equal(sent.length, 1);
  recorder.frame(20_000 + 10_001, closed);
  assert.equal(sent.length, 2);
});

test("5.3 · a drag that turns the map becomes one reading of its frames, named by the view it turned; a press that never moved records none", () => {
  const { sent, recorder } = recording();
  recorder.turnStart(1000, "forest");
  for (const at of [1016, 1033, 1050, 1066]) recorder.turnFrame(at);
  recorder.turnMove();
  for (const at of [1150, 1166, 1183]) recorder.turnFrame(at);
  recorder.observe({ frames: [{ start: 1066, duration: 84 }, { start: 5000, duration: 90 }] });
  recorder.turnEnd(1190);
  assert.equal(recorder.pending, true, "its Long Animation Frame entries are still to come");
  recorder.flush();
  assert.deepEqual(sent, [], "nothing is sent while a turn is under way");
  recorder.turnFrame(1200);
  recorder.turnFrame(1216);
  assert.equal(recorder.pending, false);
  assert.deepEqual(sent, [[{ name: "turn-forest", response: 0, longFrames: 1, longestFrame: 84, settled: 0, progress: false, frames: { p50: 17, p95: 84, max: 84, over: 1 } }]]);

  recorder.turnStart(2000, "library");
  recorder.turnFrame(2016);
  recorder.turnEnd(2020);
  recorder.turnFrame(2033);
  recorder.turnFrame(2050);
  recorder.turnStart(3000, "library");
  recorder.turnMove();
  for (const at of [3016, 3033, 3050]) recorder.turnFrame(at);
  recorder.turnEnd(3060);
  recorder.turnFrame(3066);
  recorder.turnFrame(3083);
  recorder.flush();
  assert.deepEqual(sent.slice(1), [[{ name: "turn-library", response: 0, longFrames: 0, longestFrame: 0, settled: 0, progress: false, frames: { p50: 17, p95: 17, max: 17, over: 0 } }]]);
});

test("5.2 · a turn whose let-go never comes holds a flush only until the pointer has been still past the action limit", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, open("story_a"));
  recorder.frame(1016, closed);
  recorder.frame(1033, closed);
  recorder.frame(1050, closed);
  recorder.turnStart(2000, "forest");
  recorder.turnMove();
  for (const at of [2016, 2033, 2050]) recorder.turnFrame(at);
  recorder.flush();
  recorder.turnFrame(2050 + 9_000);
  assert.equal(recorder.pending, true, "a pointer held still under the limit is still a turn");
  assert.equal(sent.length, 0);
  recorder.turnFrame(2050 + 10_001);
  assert.equal(recorder.pending, false, "held still past the limit, the turn ends unrecorded");
  assert.deepEqual(sent.flat().map((reading) => reading.name), ["close-panel"], "and the flush waiting on it goes");

  recorder.input(20_000, open("story_a"));
  recorder.frame(20_016, closed);
  recorder.frame(20_033, closed);
  recorder.frame(20_050, closed);
  recorder.flush();
  assert.deepEqual(sent.flat().map((reading) => reading.name), ["close-panel", "close-panel"]);
});

const arcsTab: PageState = { ...closed, tab: "arcs", arc: undefined, rings: true, questions: [] };
const names = (sent: LagReading[][]) => sent.flat().map((reading) => [reading.name, reading.settled]);
function takeAll(recorder: ReturnType<typeof createRecorder>, at: number, page: PageState, frames = 3) {
  for (let n = 0; n < frames; n++) recorder.frame(at + n * 16, page);
}

test("5.1 · a user's switch of the left panel's tab becomes one reading named for the tab it went to, and a tab already on show at the click is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, { ...closed, tab: "sessions" });
  recorder.frame(1016, { ...closed });
  takeAll(recorder, 1040, { ...closed, tab: "arcs" });
  recorder.input(5000, { ...closed, tab: "arcs" });
  takeAll(recorder, 5025, { ...closed, tab: "sessions" });
  recorder.input(9000, { ...closed, tab: "sessions" });
  takeAll(recorder, 9016, { ...closed, tab: "sessions" });
  recorder.input(20_000, { ...closed, tab: "sessions" });
  recorder.frame(20_000 + 10_001, { ...closed, tab: "sessions" });
  recorder.flush();
  assert.deepEqual(names(sent), [["switch-to-arcs", 40], ["switch-to-sessions", 25]]);
});

test("5.1 · an arc lane its user clicks is a reading of open-arc once the map's rings are drawn and the map is still, and only when the arc pressed is not the one pressed at the click", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, arcsTab);
  recorder.frame(1016, { ...arcsTab, arc: "arc_a", rings: false, still: false });
  recorder.frame(1100, { ...arcsTab, arc: "arc_a", rings: true, still: false });
  recorder.frame(1250, { ...arcsTab, arc: "arc_a", rings: true });
  recorder.frame(1266, { ...arcsTab, arc: "arc_a", rings: true });
  recorder.frame(1283, { ...arcsTab, arc: "arc_a", rings: true });

  const pressed = { ...arcsTab, arc: "arc_a" };
  recorder.input(5000, pressed);
  takeAll(recorder, 5016, { ...pressed, arc: undefined });
  recorder.input(9000, pressed);
  takeAll(recorder, 9016, pressed);
  recorder.input(12_000, pressed);
  takeAll(recorder, 12_030, { ...pressed, arc: "arc_b" });
  recorder.input(20_000, arcsTab);
  recorder.frame(20_000 + 10_001, { ...arcsTab, arc: "arc_c", rings: false });
  recorder.flush();
  assert.deepEqual(names(sent), [["open-arc", 250], ["open-arc", 30]]);
});

test("5.1 · a question its user unfolds is a reading of open-arc-question when it was not unfolded at the click and the same arc stays pressed", () => {
  const { sent, recorder } = recording();
  const pressed: PageState = { ...arcsTab, arc: "arc_a" };
  recorder.input(1000, pressed);
  takeAll(recorder, 1050, { ...pressed, questions: ["question_a"] });
  recorder.input(5000, { ...pressed, questions: ["question_a"] });
  takeAll(recorder, 5016, { ...pressed, questions: ["question_a"] });
  recorder.input(7000, { ...pressed, questions: ["question_a"] });
  takeAll(recorder, 7016, pressed);
  recorder.input(9000, { ...pressed, questions: ["question_a"] });
  takeAll(recorder, 9033, { ...pressed, questions: ["question_a", "question_b"] });
  recorder.flush();
  assert.deepEqual(names(sent), [["open-arc-question", 50], ["open-arc-question", 33]]);
});

test("5.1 · a lane click that unfolds a question kept open reads as open-arc once the rings are drawn, never as open-arc-question", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, arcsTab);
  recorder.frame(1016, { ...arcsTab, arc: "arc_b", questions: ["question_kept"], rings: false });
  recorder.frame(1032, { ...arcsTab, arc: "arc_b", questions: ["question_kept"], rings: false });
  takeAll(recorder, 1070, { ...arcsTab, arc: "arc_b", questions: ["question_kept"], rings: true });
  recorder.flush();
  assert.deepEqual(names(sent), [["open-arc", 70]]);
});

test("5.1 · a change of tab, of the arc pressed or of the questions unfolded is the page answering, so a second click while the page is still working does not start the reading over", () => {
  const settledOn = (settled: LagAction["settled"]): LagAction => ({ name: "probe", field: "probe", setup: [], perform: [], settled, budget: DEFAULT_BUDGET, limitMs: 10_000, owner: { capability: "capability_x", contract: "contract_x" } });
  const cases: [string, PageState, PageState, LagAction["settled"]][] = [
    ["tab", { ...closed, tab: "sessions" }, { ...closed, tab: "arcs" }, { tab: "arcs", still: true }],
    ["arc", arcsTab, { ...arcsTab, arc: "arc_a" }, { arc: "pressed", still: true }],
    ["questions", { ...arcsTab, arc: "arc_a" }, { ...arcsTab, arc: "arc_a", questions: ["question_a"] }, { question: "open", still: true }],
  ];
  for (const [what, start, working, settled] of cases) {
    const sent: LagReading[][] = [];
    const recorder = createRecorder({ catalogue: [settledOn(settled)], send: async (batch) => { sent.push(batch); } });
    recorder.input(1000, start);
    recorder.frame(1016, { ...working, still: false });
    recorder.input(1020, { ...working, still: false });
    takeAll(recorder, 1100, working);
    recorder.flush();
    assert.deepEqual(names(sent), [["probe", 100]], `a change of ${what} is the page answering`);
  }
});

const story = (extra: Partial<PageState> = {}): PageState => open("story_lib", { still: true, ...extra });

test("5.1 · switching the map's face to the Library is one reading of switch-to-library, and back one of switch-to-stories, once the map is still", () => {
  const { sent, recorder } = recording();
  const library: PageState = { ...closed, mode: "library" };
  recorder.input(1000, closed);
  recorder.frame(1016, { ...library, still: false });
  recorder.frame(1100, { ...library, still: false });
  takeAll(recorder, 1200, library);
  recorder.input(5000, library);
  recorder.frame(5016, { ...closed, still: false });
  takeAll(recorder, 5300, closed);
  recorder.input(9000, closed);
  takeAll(recorder, 9016, closed);
  recorder.input(12_000, closed);
  recorder.frame(12_000 + 10_001, closed);
  recorder.flush();
  assert.deepEqual(names(sent), [["switch-to-library", 200], ["switch-to-stories", 300]]);
});

test("5.1 · a switch of the map's face that also closes the open story panel reads as the switch, never as close-panel", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, story());
  recorder.frame(1016, { ...closed, mode: "library", still: false });
  recorder.frame(1100, { ...closed, mode: "library", still: false });
  takeAll(recorder, 1200, { ...closed, mode: "library" });
  recorder.input(5000, { ...story({ mode: "library" }) });
  recorder.frame(5016, { ...closed, mode: "forest", still: false });
  takeAll(recorder, 5300, closed);
  recorder.flush();
  assert.deepEqual(names(sent), [["switch-to-library", 200], ["switch-to-stories", 300]]);
});

test("5.1 · opening any kind of fold not open at the click is one reading of open-fold, a kind opened beside one kept open included, and a fold closed or kept is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, story({ folds: [] }));
  takeAll(recorder, 1030, story({ folds: ["open-work"] }));
  recorder.input(5000, story({ folds: ["contract"] }));
  takeAll(recorder, 5040, story({ folds: ["contract", "open-work"] }));
  recorder.input(9000, story({ folds: ["contract"] }));
  takeAll(recorder, 9016, story({ folds: ["contract"] }));
  recorder.input(12_000, story({ folds: ["contract", "open-work"] }));
  takeAll(recorder, 12_016, story({ folds: ["open-work"] }));
  recorder.input(15_000, story({ folds: ["open-work"] }));
  takeAll(recorder, 15_020, story({ folds: ["extra-checks", "open-work"] }));
  recorder.input(20_000, story({ folds: [] }));
  recorder.frame(20_000 + 10_001, story({ folds: [] }));
  recorder.flush();
  assert.deepEqual(names(sent), [["open-fold", 30], ["open-fold", 40], ["open-fold", 20]]);
});

test("5.1 · picking a part is one reading of drill-microscope, even when a fold opens with it, and the part already shown at the click is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, story());
  takeAll(recorder, 1030, story({ part: "capability_a" }));
  recorder.input(5000, story({ part: "capability_a" }));
  takeAll(recorder, 5025, story({ part: "capability_b" }));
  recorder.input(9000, story({ part: undefined, folds: ["contract"] }));
  takeAll(recorder, 9035, story({ part: "capability_a", folds: ["contract", "open-work"] }));
  recorder.input(12_000, story({ part: "capability_a" }));
  takeAll(recorder, 12_016, story({ part: "capability_a" }));
  recorder.input(14_000, story({ part: "capability_a" }));
  takeAll(recorder, 14_016, story({ part: undefined }));
  recorder.frame(14_000 + 10_001, story({ part: undefined }));
  recorder.flush();
  assert.deepEqual(names(sent), [["drill-microscope", 30], ["drill-microscope", 25], ["drill-microscope", 35]]);
});

test("5.1 · an input made while the map is away that brings it back is one reading of whole-map once the map is still, and an input made while it is not away is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, story({ away: true }));
  recorder.frame(1016, story({ away: false, still: false }));
  takeAll(recorder, 1200, story({ away: false }));
  recorder.input(5000, story({ away: false }));
  takeAll(recorder, 5016, story({ away: false }));
  recorder.input(9000, story({ away: true }));
  takeAll(recorder, 9016, story({ away: true }));
  recorder.input(12_000, story({ away: false }));
  takeAll(recorder, 12_016, story({ away: true }));
  recorder.frame(12_000 + 10_001, story({ away: true }));
  recorder.flush();
  assert.deepEqual(names(sent), [["whole-map", 200]]);
});

test("5.1 · a change of folds, of the part shown or of the map's being away is the page answering, so a second click while the page is still working does not start the reading over", () => {
  const settledOn = (settled: LagAction["settled"]): LagAction => ({ name: "probe", field: "probe", setup: [], perform: [], settled, budget: DEFAULT_BUDGET, limitMs: 10_000, owner: { capability: "capability_x", contract: "contract_x" } });
  const cases: [string, PageState, PageState, LagAction["settled"]][] = [
    ["folds", story({ folds: [] }), story({ folds: ["open-work"] }), { fold: "open-work", still: true }],
    ["part", story(), story({ part: "capability_a" }), { part: "picked", still: true }],
    ["away", story({ away: true }), story({ away: false }), { away: false, still: true }],
  ];
  for (const [what, start, working, settled] of cases) {
    const sent: LagReading[][] = [];
    const recorder = createRecorder({ catalogue: [settledOn(settled)], send: async (batch) => { sent.push(batch); } });
    recorder.input(1000, start);
    recorder.frame(1016, { ...working, still: false });
    recorder.input(1020, { ...working, still: false });
    takeAll(recorder, 1100, working);
    recorder.flush();
    assert.deepEqual(names(sent), [["probe", 100]], `a change of ${what} is the page answering`);
  }
});

const menuOn = (section: string, extra: Partial<PageState> = {}): PageState => ({ ...closed, menu: section, menuDrawn: true, ...extra });

test("5.1 · opening the app menu is one reading of open-app-menu once its first section is drawn, and a menu already open at the click, or never drawn, is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, closed);
  recorder.frame(1016, { ...closed, menu: "projects", menuDrawn: false });
  takeAll(recorder, 1040, menuOn("projects"));
  recorder.input(5000, menuOn("projects"));
  takeAll(recorder, 5016, menuOn("projects"));
  recorder.input(9000, closed);
  recorder.frame(9016, { ...closed, menu: "projects", menuDrawn: false });
  recorder.frame(9000 + 10_001, { ...closed, menu: "projects", menuDrawn: false });
  recorder.flush();
  assert.deepEqual(names(sent), [["open-app-menu", 40]]);
});

test("5.1 · pressing another menu section is one reading of open-menu-section once that section is drawn, and a section already pressed at the click, or never drawn, is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, menuOn("projects"));
  recorder.frame(1016, { ...closed, menu: "sessions", menuDrawn: false });
  takeAll(recorder, 1090, menuOn("sessions"));
  recorder.input(5000, menuOn("sessions"));
  takeAll(recorder, 5016, menuOn("sessions"));
  recorder.input(9000, menuOn("sessions"));
  recorder.frame(9016, { ...closed, menu: "library", menuDrawn: false });
  recorder.frame(9000 + 10_001, { ...closed, menu: "library", menuDrawn: false });
  recorder.input(30_000, menuOn("library"));
  takeAll(recorder, 30_040, menuOn("surfaces"));
  recorder.flush();
  assert.deepEqual(names(sent), [["open-menu-section", 90], ["open-menu-section", 40]]);
});

test("5.1 · a Help click that shows the teaching journal is one reading of open-teaching-journal, never of open-menu-section, and a journal already shown at the click is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, menuOn("projects"));
  takeAll(recorder, 1030, menuOn("help", { journal: true }));
  recorder.input(5000, menuOn("help", { journal: true }));
  takeAll(recorder, 5016, menuOn("help", { journal: true }));
  recorder.input(9000, menuOn("help", { journal: true }));
  takeAll(recorder, 9050, menuOn("projects", { journal: true }));
  recorder.flush();
  assert.deepEqual(names(sent), [["open-teaching-journal", 30], ["open-menu-section", 50]]);
});

test("5.1 · opening the feedback corner is one reading of open-feedback once it is shown, and a corner already shown at the click is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, closed);
  takeAll(recorder, 1020, { ...closed, feedback: true });
  recorder.input(5000, { ...closed, feedback: true });
  takeAll(recorder, 5016, { ...closed, feedback: true });
  recorder.input(9000, closed);
  recorder.frame(9016, { ...closed, feedback: false });
  recorder.frame(9000 + 10_001, { ...closed, feedback: false });
  recorder.flush();
  assert.deepEqual(names(sent), [["open-feedback", 20]]);
});

test("5.1 · a change of the menu, of its section, of the journal or of the feedback corner is the page answering, so a second click while the page is still working does not start the reading over", () => {
  const settledOn = (settled: LagAction["settled"]): LagAction => ({ name: "probe", field: "probe", setup: [], perform: [], settled, budget: DEFAULT_BUDGET, limitMs: 10_000, owner: { capability: "capability_x", contract: "contract_x" } });
  const cases: [string, PageState, PageState, LagAction["settled"]][] = [
    ["menu", closed, menuOn("projects"), { menu: "drawn", still: true }],
    ["section", menuOn("projects"), menuOn("sessions"), { section: "sessions", still: true }],
    ["journal", menuOn("help"), menuOn("help", { journal: true }), { journal: "shown", still: true }],
    ["feedback", closed, { ...closed, feedback: true }, { feedback: "shown", still: true }],
  ];
  for (const [what, start, working, settled] of cases) {
    const sent: LagReading[][] = [];
    const recorder = createRecorder({ catalogue: [settledOn(settled)], send: async (batch) => { sent.push(batch); } });
    recorder.input(1000, start);
    recorder.frame(1016, { ...working, still: false });
    recorder.input(1020, { ...working, still: false });
    takeAll(recorder, 1100, working);
    recorder.flush();
    assert.deepEqual(names(sent), [["probe", 100]], `a change of ${what} is the page answering`);
  }
});

const at = (project: string, extra: Partial<PageState> = {}): PageState => ({ ...closed, project, ...extra });

test("5.1 · a user's change of project is one reading of switch-project once the new project's start is settled and the map is still, never earlier, and a project already on show at the click is none", () => {
  const { sent, recorder } = recording();
  recorder.input(1000, at("home"));
  recorder.frame(1016, at("other", { startSettled: false }));
  recorder.frame(1033, at("other", { startSettled: false, still: false }));
  recorder.frame(1050, at("other", { startSettled: true, still: false }));
  recorder.frame(1066, at("other", { startSettled: false }));
  takeAll(recorder, 1200, at("other"));
  recorder.input(5000, at("other"));
  takeAll(recorder, 5016, at("other"));
  recorder.input(9000, at("other"));
  recorder.frame(9016, at("other", { startSettled: false }));
  recorder.frame(9000 + 10_001, at("other", { startSettled: false }));
  recorder.flush();
  assert.deepEqual(names(sent), [["switch-project", 200]]);
});

test("5.1 · while the project on show differs from the click's, a closed panel, a remounted tab or a changed mode is no reading of close-panel, switch-to-arcs or switch-to-stories, only the switch is", () => {
  const cases: [string, PageState, PageState][] = [
    ["close-panel", open("story_lib", { project: "home" }), at("other", { startSettled: false })],
    ["switch-to-arcs", at("home", { tab: "sessions" }), at("other", { startSettled: false, tab: "arcs" })],
    ["switch-to-stories", at("home", { mode: "library" }), at("other", { startSettled: false, mode: "forest" })],
  ];
  for (const [what, start, working] of cases) {
    const { sent, recorder } = recording();
    recorder.input(1000, start);
    takeAll(recorder, 1016, working);
    takeAll(recorder, 1100, { ...working, startSettled: true });
    recorder.flush();
    assert.deepEqual(names(sent), [["switch-project", 100]], `${what} is not read for a project switch`);
  }
});

test("5.1 · a change of project is the page answering, so a second click while the new project is still loading does not start the reading over", () => {
  const settledOn: LagAction = { name: "probe", field: "probe", setup: [], perform: [], settled: { project: "switched", still: true }, budget: DEFAULT_BUDGET, limitMs: 10_000, owner: { capability: "capability_x", contract: "contract_x" } };
  const sent: LagReading[][] = [];
  const recorder = createRecorder({ catalogue: [settledOn], send: async (batch) => { sent.push(batch); } });
  recorder.input(1000, at("home"));
  recorder.frame(1016, at("other", { still: false }));
  recorder.input(1020, at("other", { still: false }));
  takeAll(recorder, 1100, at("other"));
  recorder.flush();
  assert.deepEqual(names(sent), [["probe", 100]]);
});

const namedStarts = CATALOGUE.map((action) => (action.perform.some((step) => step.kind === "start") ? { ...action, field: "open-app" } : action));

function recordingWithNamedStarts() {
  const sent: LagReading[][] = [];
  const recorder = createRecorder({ catalogue: namedStarts, send: async (batch) => { sent.push(batch); } });
  return { sent, recorder };
}

test("5.1 · a click made while the app's start is still settling is never a reading of open-app when that start then settles", () => {
  const { sent, recorder } = recordingWithNamedStarts();
  const starting: PageState = { ...closed, startSettled: false };
  recorder.input(1000, starting);
  recorder.frame(1016, starting);
  takeAll(recorder, 4200, closed);
  recorder.flush();
  assert.deepEqual(sent, []);
});

test("5.1 · a field name on the app's start does not lengthen how long an input or a change of project is waited on", () => {
  const { sent, recorder } = recordingWithNamedStarts();
  recorder.input(1000, closed);
  recorder.frame(1000 + 10_001, closed);
  assert.equal(recorder.pending, false, "an input that changed nothing is given up past 10 s");
  takeAll(recorder, 1000 + 12_000, open("story_lib"));
  recorder.input(100_000, at("home"));
  recorder.frame(100_000 + 30_001, at("other", { startSettled: false }));
  assert.equal(recorder.pending, false, "a change of project still loading is given up past 30 s");
  takeAll(recorder, 100_000 + 32_000, at("other"));
  recorder.flush();
  assert.deepEqual(sent, []);
});
