import assert from "node:assert/strict";
import test from "node:test";
import { CATALOGUE, chooseIsland, DEFAULT_BUDGET, isSettled, turnFrames, type PageState } from "./catalogue.js";

test("13.1 the lag catalogue names each action by what it opens, picks its island by name or size, and knows settled from what the page shows", () => {
  assert.deepEqual(DEFAULT_BUDGET, { responseMs: 100, frameMs: 50, settledMs: 1000 });
  const islands = [{ story: "story_a", title: "The library", capabilities: 9 }, { story: "story_b", title: "The forest", capabilities: 2 },
    { story: "story_c", title: "Shop", capabilities: 14 }];
  assert.equal(chooseIsland("fewest", islands), "story_b");
  assert.equal(chooseIsland("most", islands), "story_c");
  assert.equal(chooseIsland({ story: "The library" }, islands), "story_a", "by title");
  assert.equal(chooseIsland({ story: "story_c" }, islands), "story_c", "by id");
  assert.equal(chooseIsland({ story: "Nowhere" }, islands), undefined);
  assert.equal(chooseIsland("most", []), undefined);

  const page: PageState = { selected: "story_c", note: undefined, panelOpen: true, mode: "forest", sessionSelected: false, still: true, progress: false, startSettled: true };
  assert.equal(isSettled({ selected: "island", panel: "open", still: true }, page, "story_c"), true);
  assert.equal(isSettled({ selected: "island", panel: "open" }, page, "story_a"), false, "another island is selected");
  assert.equal(isSettled({ selected: "island", panel: "open" }, { ...page, panelOpen: false }, "story_c"), false, "the panel is not yet on show");
  assert.equal(isSettled({ selected: "island", still: true }, { ...page, still: false }, "story_c"), false, "the glide is not over");
  assert.equal(isSettled({ selected: "none", panel: "closed" }, { ...page, selected: undefined, panelOpen: false }), true);
  assert.equal(isSettled({ note: "any" }, page), false);
  assert.equal(isSettled({ note: "any" }, { ...page, note: "note_1" }), true);
  assert.equal(isSettled({ mode: "library" }, page), false);
  assert.equal(isSettled({ session: "selected" }, { ...page, sessionSelected: true }), true);
  assert.equal(isSettled({}, page), true, "an action with no settled condition is settled once performed");
  assert.equal(isSettled({ start: "settled" }, page), true);
  assert.equal(isSettled({ start: "settled" }, { ...page, startSettled: false }), false, "the start's survey is still to come");

  const by = new Map(CATALOGUE.map(action => [action.name, action]));
  assert.deepEqual([...by.keys()], ["open-fewest-island", "open-most-island", "open-named-island", "open-part-after-arc", "open-app-kept", "open-app-fresh", "switch-project", "switch-to-library", "switch-to-stories", "close-panel",
    "click-fold", "drill-microscope", "open-fold", "open-contract", "library-and-back", "open-library-note", "open-session-row", "switch-to-arcs", "switch-to-sessions", "open-arc", "open-arc-question", "open-app-menu", "open-teaching-journal", "open-menu-section", "open-feedback", "hover-sweep", "turn-forest", "turn-library", "whole-map", "idle"]);
  assert.deepEqual(["open-fewest-island", "open-most-island", "open-named-island"].map(name => by.get(name)!.perform),
    [[{ kind: "island", island: "fewest" }], [{ kind: "island", island: "most" }], [{ kind: "island", island: { story: "The library" } }]]);
  assert.deepEqual(by.get("open-named-island")!.settled, { selected: "island", panel: "open", still: true });
  const afterArc = by.get("open-part-after-arc")!;
  assert.deepEqual(afterArc.setup.slice(-3), [{ kind: "idle", ms: 500 }, { kind: "click", selector: ".arc-lane[aria-pressed=false]" }, { kind: "idle", ms: 300 }]);
  assert.deepEqual([afterArc.perform, afterArc.settled, afterArc.owner], [[{ kind: "part", island: { story: "The library" } }], by.get("open-named-island")!.settled,
    { capability: "capability_f0ffead428df", contract: "contract_f93fcab7b3c3" }]);
  assert.deepEqual(by.get("close-panel")!.settled, { selected: "none", panel: "closed" });
  assert.deepEqual(by.get("click-fold")!.perform, [{ kind: "click", selector: ".story-panel [data-fold] > .panel-handle" }]);
  assert.deepEqual(by.get("click-fold")!.setup.slice(-6), [{ kind: "island", island: { story: "The library" } },
    { kind: "wait", until: { selected: "island", panel: "open", still: true } }, { kind: "click", selector: ".story-panel .panel-story-name", optional: true },
    { kind: "wait", until: { selected: "island", panel: "open", still: true } }, { kind: "click", selector: ".story-panel .panel-pick" },
    { kind: "wait", until: { selected: "island", panel: "open", still: true } }]);
  assert.deepEqual(by.get("library-and-back")!.settled, { mode: "forest", still: true });
  assert.deepEqual(by.get("open-library-note")!.perform, [{ kind: "note" }]);
  assert.deepEqual(by.get("open-app-kept")!.perform, [{ kind: "start", forget: [] }]);
  assert.deepEqual(by.get("open-app-fresh")!.perform, [{ kind: "start", forget: ["storytree.forest.tree.v1:", "storytree.forest.drawing.v1:"] }]);
  assert.deepEqual(by.get("open-app-fresh")!.settled, { start: "settled" });
  for (const [name, view] of [["turn-forest", "forest"], ["turn-library", "library"]] as const) {
    assert.deepEqual([by.get(name)!.perform, by.get(name)!.settled, by.get(name)!.turns, by.get(name)!.field], [[{ kind: "turn" }], {}, view, name]);
  }
  assert.deepEqual(by.get("turn-library")!.setup.at(-1), { kind: "wait", until: { mode: "library", still: true } }, "turned once the Library is on show");
  assert.deepEqual([by.get("whole-map")!.setup.slice(-2), by.get("whole-map")!.perform, by.get("whole-map")!.settled],
    [[{ kind: "key", key: "ArrowRight" }, { kind: "wait", until: { still: true } }], [{ kind: "click", selector: "button.whole-map" }], { away: false, still: true }]);

  const times = [0, 16, 33, 50, 66, 150, 166, 183, 200, 216, 233, 250, 266, 283, 300, 316, 333, 350, 366, 383, 400];
  assert.deepEqual(turnFrames(times, 50), { p50: 17, p95: 17, max: 84, over: 1 });
  assert.deepEqual(turnFrames([0, 16, 120, 136], 50), { p50: 16, p95: 104, max: 104, over: 1 });
  assert.deepEqual(turnFrames([10], 50), { p50: 0, p95: 0, max: 0, over: 0 }, "one frame has no interval");
});

test("13.1 the lag catalogue opens a contract on the panel of the library's first capability, picked by its name, settles on the fold the page shows open, and keeps it through news", () => {
  const page: PageState = { selected: "story_a", note: undefined, panelOpen: true, mode: "forest", sessionSelected: false, still: true, progress: false, startSettled: true, folds: ["open-work"] };
  assert.equal(isSettled({ fold: "contract" }, page), false, "no contract is open yet");
  assert.equal(isSettled({ fold: "contract" }, { ...page, folds: ["open-work", "contract"] }), true);

  const by = new Map(CATALOGUE.map(action => [action.name, action]));
  const fold = by.get("open-fold")!;
  const contract = by.get("open-contract")!;
  for (const action of [fold, contract]) {
    assert.deepEqual(action.perform, [{ kind: "click", selector: ".story-panel .panel-fold[data-fold=contract] > .panel-handle" }]);
    assert.deepEqual(action.settled, { fold: "contract" });
    assert.deepEqual(action.setup.slice(-7), [{ kind: "wait", until: { mode: "forest", panel: "closed", still: true } }, { kind: "island", island: { story: "The library" } },
      { kind: "wait", until: { selected: "island", panel: "open", still: true } }, { kind: "click", selector: ".story-panel .panel-story-name", optional: true },
      { kind: "wait", until: { selected: "island", panel: "open", still: true } }, { kind: "click", selector: ".story-panel .panel-pick" },
      { kind: "wait", until: { selected: "island", panel: "open", still: true } }]);
    assert.deepEqual(action.owner, { capability: "capability_f0ffead428df", contract: "contract_e2f4b79c7350" });
  }
  assert.equal(fold.keptThroughNews, undefined);
  assert.equal(contract.keptThroughNews, true, "a contract opened is still open once news has arrived");
});

test("13.1 · 13.31 · 13.32 · 3.64 · the lag catalogue times switching the left panel's tab, opening an arc and opening an arc's question, each settled on what the page shows of it", () => {
  const page: PageState = { selected: undefined, note: undefined, panelOpen: false, mode: "forest", sessionSelected: false, still: true, progress: false, startSettled: true };
  assert.equal(isSettled({ tab: "arcs" }, page), false, "no tab is drawn yet");
  assert.equal(isSettled({ tab: "arcs" }, { ...page, tab: "sessions" }), false, "the other tab is on show");
  assert.equal(isSettled({ tab: "arcs" }, { ...page, tab: "arcs" }), true);
  assert.equal(isSettled({ tab: "sessions" }, { ...page, tab: "sessions" }), true);
  assert.equal(isSettled({ arc: "pressed" }, page), false, "no arc is pressed");
  assert.equal(isSettled({ arc: "pressed" }, { ...page, arc: "arc_a" }), true);
  assert.equal(isSettled({ arc: "none" }, { ...page, arc: "arc_a" }), false, "an arc is still pressed");
  assert.equal(isSettled({ arc: "none" }, page), true);
  assert.equal(isSettled({ rings: "drawn" }, page), false);
  assert.equal(isSettled({ rings: "drawn" }, { ...page, rings: false }), false, "the rings are not yet painted");
  assert.equal(isSettled({ rings: "drawn" }, { ...page, rings: true }), true);
  assert.equal(isSettled({ question: "open" }, page), false);
  assert.equal(isSettled({ question: "open" }, { ...page, questions: [] }), false, "none unfolded");
  assert.equal(isSettled({ question: "open" }, { ...page, questions: ["question_a"] }), true);
  assert.equal(isSettled({ arc: "pressed", rings: "drawn", still: true }, { ...page, arc: "arc_a", rings: true, still: false }), false, "the glide is not over");

  const by = new Map(CATALOGUE.map(action => [action.name, action]));
  const reset = by.get("hover-sweep")!.setup;
  const arcsTab = { kind: "click", selector: "[data-rail-tab=arcs][aria-selected=false]", optional: true };
  const sessionsTab = { kind: "click", selector: "[data-rail-tab=sessions][aria-selected=false]", optional: true };
  const owners = { project: "capability_fbf7bd5f7a98", arcSurface: "capability_d077e76e50d7" };
  const ringsWritten = [
    { kind: "click", selector: ".arc-lane[aria-pressed=false]" }, { kind: "wait", until: { arc: "pressed", rings: "drawn", still: true } },
    { kind: "click", selector: ".arc-lane[aria-pressed=true]" }, { kind: "wait", until: { arc: "none", rings: "drawn", still: true } },
  ];

  const toArcs = by.get("switch-to-arcs")!;
  assert.deepEqual([toArcs.setup, toArcs.perform, toArcs.settled, toArcs.field, toArcs.owner], [
    [...reset, sessionsTab, { kind: "wait", until: { tab: "sessions" } }], [{ kind: "click", selector: "[data-rail-tab=arcs]" }], { tab: "arcs" }, "switch-to-arcs",
    { capability: owners.project, contract: "contract_efbcae0d58f6" }]);
  const toSessions = by.get("switch-to-sessions")!;
  assert.deepEqual([toSessions.setup, toSessions.perform, toSessions.settled, toSessions.field, toSessions.owner], [
    [...reset, arcsTab, { kind: "wait", until: { tab: "arcs" } }], [{ kind: "click", selector: "[data-rail-tab=sessions]" }], { tab: "sessions" }, "switch-to-sessions",
    { capability: owners.project, contract: "contract_efbcae0d58f6" }]);

  const openArc = by.get("open-arc")!;
  assert.deepEqual([openArc.setup, openArc.perform, openArc.settled, openArc.field, openArc.owner], [
    [...reset, arcsTab, { kind: "wait", until: { tab: "arcs" } }, ...ringsWritten],
    [{ kind: "click", selector: ".arc-lane[aria-pressed=false]" }], { arc: "pressed", rings: "drawn", still: true }, "open-arc",
    { capability: owners.project, contract: "contract_b6fdfe31acec" }]);

  const openQuestion = by.get("open-arc-question")!;
  assert.deepEqual([openQuestion.setup, openQuestion.perform, openQuestion.settled, openQuestion.field, openQuestion.owner], [
    [...reset, arcsTab, { kind: "wait", until: { tab: "arcs" } }, ...ringsWritten, { kind: "click", selector: ".arc-lane[aria-pressed=false]" },
      { kind: "wait", until: { arc: "pressed", still: true } }, { kind: "click", selector: ".arc-question-row[open] > summary", optional: true }],
    [{ kind: "click", selector: ".arc-question-row:not([open]) > summary" }], { question: "open" }, "open-arc-question",
    { capability: owners.arcSurface, contract: "contract_23e27a9b7e41" }]);

  for (const name of ["switch-to-arcs", "switch-to-sessions", "open-arc", "open-arc-question"]) {
    assert.deepEqual([by.get(name)!.budget, by.get(name)!.limitMs], [DEFAULT_BUDGET, 10_000], name);
  }
});

test("13.1 · the lag catalogue times each half of switching the map's face as its own action, each named in the field and settled on the mode it reaches", () => {
  const by = new Map(CATALOGUE.map(action => [action.name, action]));
  const reset = by.get("hover-sweep")!.setup;
  const libraryOn = { kind: "wait", until: { mode: "library", still: true } };
  const owner = { capability: "capability_8ffc78a4bad2", contract: "contract_c1a39674d85d" };

  const toLibrary = by.get("switch-to-library");
  assert.ok(toLibrary !== undefined, "switch-to-library is in the catalogue");
  assert.deepEqual([toLibrary.setup, toLibrary.perform, toLibrary.settled, toLibrary.field, toLibrary.owner, toLibrary.budget, toLibrary.limitMs], [
    reset, [{ kind: "click", selector: "[data-globe-switch=library]" }], { mode: "library", still: true }, "switch-to-library", owner, DEFAULT_BUDGET, 10_000]);

  const toStories = by.get("switch-to-stories");
  assert.ok(toStories !== undefined, "switch-to-stories is in the catalogue");
  assert.deepEqual([toStories.setup, toStories.perform, toStories.settled, toStories.field, toStories.owner, toStories.budget, toStories.limitMs], [
    [...reset, { kind: "click", selector: "[data-globe-switch=library]" }, libraryOn], [{ kind: "click", selector: "[data-globe-switch=stories]" }],
    { mode: "forest", still: true }, "switch-to-stories", owner, DEFAULT_BUDGET, 10_000]);

  const both = by.get("library-and-back")!;
  assert.equal(both.field, undefined, "the pair is two acts, so the field does not name it");
  assert.deepEqual(both.settled, { mode: "forest", still: true });
});

test("13.1 · the lag catalogue names the microscope drill, the fold open and the whole map in the field, settles the drill on a part picked and the whole map on the map's coming back, and leaves the fold click unnamed", () => {
  const by = new Map(CATALOGUE.map(action => [action.name, action]));

  const drill = by.get("drill-microscope")!;
  assert.deepEqual([drill.field, drill.settled], ["drill-microscope", { part: "picked", panel: "open", still: true }]);
  assert.deepEqual(drill.owner, { capability: "capability_f0ffead428df", contract: "contract_f93fcab7b3c3" });

  assert.deepEqual([by.get("open-fold")!.field, by.get("open-contract")!.field], ["open-fold", "open-fold"], "one act: opening a fold");
  assert.equal(by.get("click-fold")!.field, undefined, "a click on the first fold may close it, so it is not the open act");

  const whole = by.get("whole-map")!;
  assert.deepEqual([whole.field, whole.settled, whole.owner], ["whole-map", { away: false, still: true }, { capability: "capability_8ffc78a4bad2", contract: "contract_42255f86bb07" }]);

  const order = CATALOGUE.map(action => action.name);
  assert.ok(order.indexOf("drill-microscope") < order.indexOf("open-fold"), "a part picked with a fold open reads as the drill");
  assert.ok(order.indexOf("open-fold") < order.indexOf("open-contract"));
});

test("13.1 · the lag catalogue judges a part picked by the open panel showing a capability, and the map back as it opened by the whole-map button being gone", () => {
  const page: PageState = { selected: "story_a", note: undefined, panelOpen: true, mode: "forest", sessionSelected: false, still: true, progress: false, startSettled: true };
  assert.equal(isSettled({ part: "picked" }, page), false, "no part is shown");
  assert.equal(isSettled({ part: "picked" }, { ...page, part: undefined }), false);
  assert.equal(isSettled({ part: "picked" }, { ...page, part: "capability_a" }), true);
  assert.equal(isSettled({ away: false }, page), false, "no reading of the whole-map button is no word that it is gone");
  assert.equal(isSettled({ away: false }, { ...page, away: true }), false, "the button is still shown");
  assert.equal(isSettled({ away: false }, { ...page, away: false }), true);
  assert.equal(isSettled({ away: false, still: true }, { ...page, away: false, still: false }), false, "the glide back is not over");
  assert.equal(isSettled({}, { ...page, away: true }), true, "an action naming neither is not held by them");
  assert.equal(isSettled({ panel: "open", still: true }, { ...page, part: undefined }), true);
});

test("13.1 · 12.14 · 12.15 · 3.11 · the lag catalogue times opening the app menu, the teaching journal, a menu section and the feedback corner, each named in the field, the menu, journal and section owned by the contract that draws it and the feedback corner by its own budget contract", () => {
  const by = new Map(CATALOGUE.map(action => [action.name, action]));
  const reset = by.get("hover-sweep")!.setup;
  const menuDrawn = { kind: "wait", until: { menu: "drawn" } };
  const owners = {
    "open-app-menu": { capability: "capability_dbafdca3d022", contract: "contract_0e1240b3e677" },
    "open-teaching-journal": { capability: "capability_197728799767", contract: "contract_977c12203d93" },
    "open-menu-section": { capability: "capability_dbafdca3d022", contract: "contract_737fde274bff" },
    "open-feedback": { capability: "capability_5316acb58631", contract: "contract_f97f8284b6f8" },
  };
  const performs = {
    "open-app-menu": [{ kind: "click", selector: ".app-gear" }],
    "open-teaching-journal": [{ kind: "click", selector: "[data-app-section=help]" }],
    "open-menu-section": [{ kind: "click", selector: "[data-app-section=sessions]" }],
    "open-feedback": [{ kind: "click", selector: ".feedback-corner [data-corner-button]" }],
  };
  const settled = { "open-app-menu": { menu: "drawn" }, "open-teaching-journal": { journal: "shown" }, "open-menu-section": { section: "sessions" }, "open-feedback": { feedback: "shown" } };
  for (const name of ["open-app-menu", "open-teaching-journal", "open-menu-section", "open-feedback"] as const) {
    const action = by.get(name);
    assert.ok(action !== undefined, `${name} is in the catalogue`);
    assert.deepEqual([action.perform, action.settled, action.field, action.owner, action.budget, action.limitMs],
      [performs[name], settled[name], name, owners[name], DEFAULT_BUDGET, 10_000], name);
  }
  assert.deepEqual(by.get("open-app-menu")!.setup, reset);
  assert.deepEqual(by.get("open-feedback")!.setup, reset);
  for (const name of ["open-teaching-journal", "open-menu-section"]) {
    const setup = by.get(name)!.setup;
    assert.deepEqual(setup.slice(0, reset.length), reset, `${name} starts from the reset`);
    assert.ok(setup.some(step => step.kind === "click" && step.selector === ".app-gear"), `${name} opens the menu first`);
    assert.deepEqual(setup.at(-1), menuDrawn, `${name} waits for the menu's section to be drawn`);
  }
  const order = CATALOGUE.map(action => action.name);
  assert.deepEqual(order.slice(order.indexOf("open-arc-question") + 1, order.indexOf("hover-sweep")), ["open-app-menu", "open-teaching-journal", "open-menu-section", "open-feedback"]);
});

test("13.1 · the lag catalogue judges the menu opened by a section drawn, a section opened by that section drawn, and the journal and the feedback corner by being shown", () => {
  const page: PageState = { selected: undefined, note: undefined, panelOpen: false, mode: "forest", sessionSelected: false, still: true, progress: false, startSettled: true };
  assert.equal(isSettled({ menu: "drawn" }, page), false, "no menu is open");
  assert.equal(isSettled({ menu: "drawn" }, { ...page, menu: "projects" }), false, "the section's pane is not drawn");
  assert.equal(isSettled({ menu: "drawn" }, { ...page, menu: "projects", menuDrawn: false }), false, "its reads are still pending");
  assert.equal(isSettled({ menu: "drawn" }, { ...page, menuDrawn: true }), false, "a pane drawn in a menu that is closed");
  assert.equal(isSettled({ menu: "drawn" }, { ...page, menu: "projects", menuDrawn: true }), true);

  assert.equal(isSettled({ section: "sessions" }, page), false);
  assert.equal(isSettled({ section: "sessions" }, { ...page, menu: "projects", menuDrawn: true }), false, "another section is on show");
  assert.equal(isSettled({ section: "sessions" }, { ...page, menu: "sessions", menuDrawn: false }), false, "the section's reads are pending");
  assert.equal(isSettled({ section: "sessions" }, { ...page, menu: "sessions" }), false, "no word that it is drawn");
  assert.equal(isSettled({ section: "sessions" }, { ...page, menu: "sessions", menuDrawn: true }), true);
  assert.equal(isSettled({ section: "library" }, { ...page, menu: "sessions", menuDrawn: true }), false, "the section named is the one that counts");

  assert.equal(isSettled({ journal: "shown" }, page), false);
  assert.equal(isSettled({ journal: "shown" }, { ...page, journal: false }), false);
  assert.equal(isSettled({ journal: "shown" }, { ...page, journal: true }), true);
  assert.equal(isSettled({ feedback: "shown" }, page), false);
  assert.equal(isSettled({ feedback: "shown" }, { ...page, feedback: false }), false);
  assert.equal(isSettled({ feedback: "shown" }, { ...page, feedback: true }), true);

  assert.equal(isSettled({}, { ...page, menu: "sessions", menuDrawn: false, journal: false, feedback: false }), true, "an action naming none of them is not held by them");
  assert.equal(isSettled({ journal: "shown", still: true }, { ...page, journal: true, still: false }), false, "the glide is not over");
});

test("13.1 · 12.16 · the lag catalogue times switching project, named in the field and owned by the contract that switches the forest, from the other project back to the run's own", () => {
  const by = new Map(CATALOGUE.map(action => [action.name, action]));
  const action = by.get("switch-project");
  assert.ok(action !== undefined, "switch-project is in the catalogue");
  const reset = by.get("hover-sweep")!.setup;
  assert.deepEqual(action.setup.slice(0, reset.length), reset, "starts from the reset");
  assert.deepEqual(action.setup.slice(reset.length), [{ kind: "switch", to: "other" }, { kind: "wait", until: { start: "settled", still: true } }]);
  assert.deepEqual([action.perform, action.settled, action.field, action.owner, action.budget, action.limitMs],
    [[{ kind: "switch", to: "home" }], { project: "switched", start: "settled", still: true }, "switch-project", { capability: "capability_dbafdca3d022", contract: "contract_f08c833c4147" }, DEFAULT_BUDGET, 30_000]);
  const order = CATALOGUE.map(one => one.name);
  assert.equal(order.indexOf("switch-project"), order.indexOf("open-app-fresh") + 1);
});

test("13.1 · the lag catalogue judges a project switched by a project on show, the page's start settled again and the map still", () => {
  const page: PageState = { selected: undefined, note: undefined, panelOpen: false, mode: "forest", sessionSelected: false, still: true, progress: false, startSettled: true };
  const want = { project: "switched", start: "settled", still: true } as const;
  assert.equal(isSettled(want, page), false, "no project is named on the page");
  assert.equal(isSettled(want, { ...page, project: "other" }), true);
  assert.equal(isSettled(want, { ...page, project: "other", startSettled: false }), false, "the new project's start is still settling");
  assert.equal(isSettled(want, { ...page, project: "other", still: false }), false, "the map is still moving");
  assert.equal(isSettled({}, page), true, "an action naming no project is not held by it");
});

test("13.1 · the lag catalogue names both kinds of opening the app in the field as open-app, each under the 60 s limit", () => {
  const by = new Map(CATALOGUE.map(action => [action.name, action]));
  assert.deepEqual(["open-app-kept", "open-app-fresh"].map(name => [name, by.get(name)!.field, by.get(name)!.limitMs]),
    [["open-app-kept", "open-app", 60_000], ["open-app-fresh", "open-app", 60_000]]);
});
