import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import { drawingOf, drillDown, forestScene, type ForestReadingOptions, type ForestScene } from "@storytree/forest";
import type { Change, StorySurvey } from "@storytree/library";

import { drawnScene } from "../map/drawn-scene.js";
import { storyPanel } from "../story-panel/panel-state.js";
import { openProjectMap, type ForestGlobe } from "./project-map.js";

type AnnotatedTree = Parameters<typeof drawingOf>[0];
type AnnotatedStory = AnnotatedTree["stories"][number];
type AnnotatedCapability = AnnotatedStory["capabilities"][number];
type Parts = Parameters<typeof openProjectMap>[0];
type PartStates = Parameters<typeof forestScene>[2];
type Lines = Parameters<ForestReadingOptions["onTree"]>[1]["lines"];
type Shown = { scene: ForestScene; places: ReadonlyMap<string, number> };

const HEALTHY = { reported: { state: "passing" as const }, verified: { state: "not-checked" as const } };

const capability = (id: string, extra: Partial<AnnotatedCapability> = {}): AnnotatedCapability => ({ id, title: `The ${id}`, dependsOn: [], status: "proposed", contracts: [], health: HEALTHY, ...extra }) as AnnotatedCapability;
const story = (id: string, capabilities: AnnotatedCapability[], extra: Partial<AnnotatedStory> = {}): AnnotatedStory => ({ id, title: `Story ${id}`, capabilities, health: HEALTHY, ...extra }) as AnnotatedStory;
const planOf = (...stories: AnnotatedStory[]): AnnotatedTree => ({ stories, arcs: [] });

const created = (...ids: string[]): Change[] => ids.map((id, index) => {
  const at = new Date(Date.UTC(2026, 11, 1, 12, 0, index)).toISOString();
  return { seq: index + 1, recordId: id, type: "story", action: "created", record: { id, type: "story", version: 1, fields: { title: id }, createdAt: at, updatedAt: at } };
});

const landed = (capabilityId: string) => ({ kind: "landed", session: "s1", source: "tool", capability: capabilityId, seq: 1, project: "shop", at: new Date(0).toISOString() }) as unknown as Lines[number];

function landedStates(): PartStates & { add(lines: Lines): void; heard: Lines[] } {
  const done = new Set<string>();
  const heard: Lines[] = [];
  return {
    heard,
    part: (id) => done.has(id) ? "landed" : "planned",
    add(lines) { heard.push(lines); for (const line of lines) if ("capability" in line && line.kind === "landed") done.add(line.capability as string); },
  };
}

function standInGlobe() {
  const shown: Shown[] = [];
  const view: ForestGlobe = {
    show: (scene: ForestScene, places: ReadonlyMap<string, number>) => { shown.push({ scene, places }); },
    drawn: async () => {},
    select: () => {},
    circle: () => {},
    dispose: () => {},
  };
  return { view, shown };
}

function kept<T>(first?: T) {
  let value = first;
  let reads = 0;
  return { read: () => { reads++; return value; }, write: (next: T) => { value = next; }, get value() { return value; }, get reads() { return reads; } };
}

function setup(options: { tree?: AnnotatedTree; drawing?: ReturnType<typeof readShape>; history?: Change[]; details?: boolean; states?: ReturnType<typeof landedStates> } = {}) {
  const states = options.states ?? landedStates();
  const tree = kept<AnnotatedTree>(options.tree);
  const drawing = kept<unknown>(options.drawing);
  const history = options.history ?? [];
  const rendered: { drilled: unknown; selected: string | undefined; options: unknown }[] = [];
  const stores: { store: { address: string }; plan: AnnotatedTree | undefined }[] = [];
  const parts = {
    states,
    kept: tree,
    drawing: { read: drawing.read as never, write: drawing.write },
    history: () => history,
    renderPanel: (drilled: unknown, selected: string | undefined, panel: unknown) => { rendered.push({ drilled, selected, options: panel }); return `<h2>${selected ?? "story"}</h2>`; },
    renderStore: (store: { address: string }, plan: AnnotatedTree | undefined) => { stores.push({ store, plan }); return `<h2>${store.address}</h2><p class="store-plan">${plan === undefined ? "no plan" : plan.stories.map((each) => each.id).join(" ")}</p><button type="button" class="panel-close">×</button>`; },
    details: options.details ?? true,
  } as unknown as Parts;
  return { map: openProjectMap(parts), states, tree, drawing, rendered, stores, history };
}

const readShape = (drawing: ReturnType<typeof drawingOf>) => ({ survey: drawing.survey, created: drawing.created.map((recordId) => ({ type: "story" as const, action: "created" as const, recordId })), states: { part: (id: string) => drawing.parts[id] ?? "planned" as const } });

const shop = planOf(story("story_a", [capability("cap_a1"), capability("cap_a2", { dependsOn: ["cap_a1"] })]), story("story_b", [capability("cap_b1")]));
const shape = (scene: ForestScene) => drawnScene(scene).islands.map((island) => [island.story, island.area, Math.sign(island.x)]);
const survey: Record<string, StorySurvey> = { story_a: { files: [{ path: "src/a.ts", lines: 120, capability: "cap_a1" }], imports: [] } };

test("14.2 · a project's map draws the kept tree at once with the drawing kept beside it: the scene is the kept tree drawn with the kept created order, parts and survey, and its story nodes' places", () => {
  const history = created("story_b", "story_a");
  const done = landedStates();
  done.add([landed("cap_a1")]);
  const drawing = readShape(drawingOf(shop, history, done, survey));
  const { view, shown } = standInGlobe();
  const opened = setup({ tree: shop, drawing, history: created("story_a") });
  const { last, drawnWith } = opened.map.showLastRead(view);

  assert.equal(shown.length, 1, "the kept tree is drawn once, before any read");
  assert.equal(last, shop, "it answers the tree kept");
  assert.equal(drawnWith, drawing, "and the drawing kept beside it");
  const trees = shown[0]!.scene.islands.flatMap((island) => island.trees.map(({ capability: id, form }) => [id, form]));
  assert.deepEqual(trees, [["cap_a1", "green"], ["cap_a2", "seedling"], ["cap_b1", "seedling"]], "drawn with the kept parts: the landed capability is a green tree");
  assert.deepEqual(shape(shown[0]!.scene), [["story_a", 800, -1], ["story_b", 800, 1]], "the kept survey sizes story_a's island as surveyed, and the kept created order puts story_a left of story_b");
  assert.deepEqual(shown[0]!.scene.links, [{ from: "cap_a2", to: "cap_a1" }]);
  assert.deepEqual([...shown[0]!.places], [["story_a", 1], ["story_b", 2]], "the places follow the kept created order, not today's history");
});

test("14.2 · with a tree kept and no drawing beside it, a project's map draws it with today's history, states and an empty survey", () => {
  const history = created("story_b", "story_a");
  const done = landedStates();
  done.add([landed("cap_b1")]);
  const { view, shown } = standInGlobe();
  const opened = setup({ tree: shop, history, states: done });
  const result = opened.map.showLastRead(view);

  assert.equal(result.last, shop);
  assert.equal(result.drawnWith, undefined);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0]!.scene.islands.flatMap((island) => island.trees.map(({ capability: id, form }) => [id, form])), [["cap_a1", "seedling"], ["cap_a2", "seedling"], ["cap_b1", "green"]], "today's states: the landed capability is a green tree");
  assert.deepEqual(shape(shown[0]!.scene), [["story_a", 1600, -1], ["story_b", 800, 1]], "an empty survey leaves story_a's island at the planned size, in today's created order");
  assert.deepEqual([...shown[0]!.places], [["story_a", 1], ["story_b", 2]]);
});

test("14.2 · with no tree kept a project's map draws nothing, and the drawing kept alone is not read into a drawing", () => {
  const { view, shown } = standInGlobe();
  const opened = setup({ drawing: readShape(drawingOf(shop, [], landedStates(), survey)) });
  const result = opened.map.showLastRead(view);

  assert.equal(result.last, undefined);
  assert.equal(result.drawnWith, undefined, "a drawing without its tree is not offered");
  assert.equal(shown.length, 0, "nothing is drawn");
  assert.equal(opened.drawing.reads, 0, "the drawing is read only beside a tree");
});

test("14.2 · each fresh tree a project's map takes is drawn with the states its news adds, with its places, and answers what was drawn", () => {
  const history = created("story_b", "story_a");
  const done = landedStates();
  const { view, shown } = standInGlobe();
  const opened = setup({ history, states: done });
  const news = [landed("cap_a1"), landed("cap_b1")];
  const result = opened.map.takeTree(view, shop, news, survey, []);

  assert.deepEqual(done.heard, [news], "the news' lines are added to the states once");
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0]!.scene.islands.flatMap((island) => island.trees.map(({ capability: id, form }) => [id, form])), [["cap_a1", "green"], ["cap_a2", "seedling"], ["cap_b1", "green"]], "the states its news adds are in the scene");
  assert.deepEqual(shape(shown[0]!.scene), [["story_a", 800, -1], ["story_b", 800, 1]], "the survey taken with the tree sizes story_a's island as surveyed");
  assert.deepEqual([...shown[0]!.places], [["story_a", 1], ["story_b", 2]]);
  assert.deepEqual(result, {
    surface: "forest",
    stories: ["story_a", "story_b"],
    capabilities: ["cap_a1", "cap_a2", "cap_b1"],
    labels: ["Story story_a", "Story story_b"],
    trees: [{ capability: "cap_a1", form: "green" }, { capability: "cap_a2", form: "seedling" }, { capability: "cap_b1", form: "green" }],
  });
});

test("14.2 · each fresh tree is kept with its drawing for the next start, and the next start draws what was kept", () => {
  const history = created("story_b", "story_a");
  const first = standInGlobe();
  const opened = setup({ history });
  opened.map.takeTree(first.view, shop, [landed("cap_a1")], survey, []);

  assert.equal(opened.tree.value, shop, "the fresh tree is kept");
  assert.deepEqual(opened.drawing.value, drawingOf(shop, history, opened.states, survey), "with its drawing beside it");
  assert.deepEqual(opened.drawing.value, { survey: { story_a: { files: [{ path: "src/a.ts", lines: 120, capability: "cap_a1" }], imports: [] } }, created: ["story_b", "story_a"], parts: { cap_a1: "landed" } });

  const second = standInGlobe();
  const restarted = setup({ tree: opened.tree.value, drawing: readShape(opened.drawing.value as ReturnType<typeof drawingOf>), history });
  restarted.map.showLastRead(second.view);
  assert.deepEqual(second.shown[0]!.scene, first.shown[0]!.scene, "the next start draws the kept tree as the fresh one was drawn");
  assert.deepEqual([...second.shown[0]!.places], [...first.shown[0]!.places]);
});

test("14.2 · a tree taken replaces the one before it: the scene drawn is the new tree's, with the states its own news adds on top of the earlier news", () => {
  const done = landedStates();
  const { view, shown } = standInGlobe();
  const opened = setup({ history: created("story_a", "story_b"), states: done });
  opened.map.takeTree(view, shop, [landed("cap_a1")], {}, []);
  const next = planOf(story("story_c", [capability("cap_c1")]), shop.stories[0]!);
  opened.map.takeTree(view, next, [landed("cap_c1")], {}, []);

  assert.equal(shown.length, 2);
  assert.deepEqual(shown[1]!.scene.islands.map(({ story: id }) => id), ["story_c", "story_a"]);
  assert.deepEqual(shown[1]!.scene.islands.flatMap((island) => island.trees.map(({ capability: id, form }) => [id, form])), [["cap_c1", "green"], ["cap_a1", "green"], ["cap_a2", "seedling"]]);
  assert.equal(opened.tree.value, next);
  assert.equal(done.heard.length, 2);
});

test("14.3 · before a tree is taken the story panel's drill drills nothing and a store address finds none, though a tree was kept and drawn", () => {
  const withStore = planOf(story("story_a", [capability("cap_a1", { storeLinks: [{ store: "postgres://db/shop", table: "orders", direction: "read", cites: ["src/orders.ts:3"] }] })]));
  const { view } = standInGlobe();
  const opened = setup({ tree: withStore });
  opened.map.showLastRead(view);

  assert.equal(opened.map.panel.drill("story_a"), undefined);
  assert.equal(opened.map.panel.store("postgres://db/shop"), undefined);
  assert.deepEqual(opened.stores, [], "no store panel is drawn");
});

test("14.3 · a picked story drills the story of the tree last taken, drawn with the states, history and survey it was taken with, and a story not in it drills nothing", () => {
  const mapped = planOf(story("story_a", [capability("cap_a1"), capability("cap_a2", { dependsOn: ["cap_a1"] })], { mapped: { from: "src", package: "pkg", folders: ["src"] } }), story("story_b", [capability("cap_b1")]));
  const history = created("story_a", "story_b");
  const done = landedStates();
  const { view } = standInGlobe();
  const opened = setup({ history, states: done });
  opened.map.takeTree(view, mapped, [landed("cap_a1")], survey, []);

  const drilled = opened.map.panel.drill("story_a")!;
  assert.deepEqual(drilled, drillDown(mapped, "story_a", done, history as Change[], survey)!);
  assert.equal(drilled.story, "story_a");
  assert.deepEqual(drilled.capabilities.map(({ id }) => id), ["cap_a1", "cap_a2"]);
  assert.deepEqual(drilled.mapped, { files: 1, lines: 120 }, "the survey taken with the tree is the drill's");
  assert.equal(opened.map.panel.drill("story_b")?.story, "story_b");
  assert.equal(opened.map.panel.drill("story_missing"), undefined);
});

test("14.3 · the drill reads the tree last taken, so a story the earlier tree held drills nothing once a later tree lacks it", () => {
  const { view } = standInGlobe();
  const opened = setup();
  opened.map.takeTree(view, shop, [], {}, []);
  assert.equal(opened.map.panel.drill("story_b")?.story, "story_b");
  opened.map.takeTree(view, planOf(shop.stories[0]!), [], {}, []);
  assert.equal(opened.map.panel.drill("story_b"), undefined);
  assert.equal(opened.map.panel.drill("story_a")?.story, "story_a");
});

test("14.3 · the panel renders a drilled story with the capability-details flag passed in, the selection and gate, and the contracts the opened arc links", () => {
  const gate = ["cap_a1", "cap_b1"] as const;
  for (const details of [true, false]) {
    const { view } = standInGlobe();
    const opened = setup({ details });
    opened.map.takeTree(view, shop, [], {}, []);
    const drilled = opened.map.panel.drill("story_a")!;

    assert.equal(opened.map.panel.render(drilled, "cap_a1", undefined), "<h2>cap_a1</h2>", "it answers what the render part drew");
    assert.deepEqual(opened.rendered.at(-1), { drilled, selected: "cap_a1", options: { details, gate: undefined, open: undefined } }, `details ${details}, no arc open`);

    opened.map.open(["contract_1", "contract_2"]);
    opened.map.panel.render(drilled, undefined, gate);
    assert.deepEqual(opened.rendered.at(-1), { drilled, selected: undefined, options: { details, gate, open: ["contract_1", "contract_2"] } }, "the gate and the opened arc's contracts reach the render");

    opened.map.takeTree(view, shop, [], {}, []);
    opened.map.panel.render(drilled, undefined, undefined);
    assert.deepEqual((opened.rendered.at(-1)!.options as { open: unknown }).open, ["contract_1", "contract_2"], "a fresh tree does not close the arc's contracts");

    opened.map.open(undefined);
    opened.map.panel.render(drilled, undefined, undefined);
    assert.equal((opened.rendered.at(-1)!.options as { open: unknown }).open, undefined, "an arc closed links none");
  }
});

test("14.3 · a store address finds that store in the tree's store links and draws it with the tree last taken, and another address or a tree without it finds none", () => {
  const link = (store: string) => ({ store, table: "orders", direction: "read" as const, cites: ["src/orders.ts:3"] });
  const linked = planOf(story("story_a", [capability("cap_a1", { storeLinks: [link("postgres://db/shop")] }), capability("cap_a2", { storeLinks: [link("redis://cache")] })]));
  const { view } = standInGlobe();
  const opened = setup();
  opened.map.takeTree(view, linked, [], {}, []);

  assert.equal(opened.map.panel.store("redis://cache"), '<h2>redis://cache</h2><p class="store-plan">story_a</p><button type="button" class="panel-close">×</button>');
  assert.equal(opened.stores.at(-1)!.store.address, "redis://cache");
  assert.equal(opened.stores.at(-1)!.plan, linked, "drawn with the tree last taken");
  assert.equal(opened.map.panel.store("postgres://db/unknown"), undefined);
  assert.equal(opened.stores.length, 1, "an unknown address draws no panel");

  opened.map.takeTree(view, shop, [], {}, []);
  assert.equal(opened.map.panel.store("redis://cache"), undefined, "the store is not in the tree last taken");
});

test("14.4 · a project's map draws the shared stores the plan's store links name, and a picked store opens its panel in the story panel's slot, drawn with the plan last taken so it says who touches it, whose close deselects it", () => {
  const window = new Window();
  const document = window.document;
  const host = document.createElement("aside") as unknown as HTMLElement;
  host.hidden = true;
  const body = document.createElement("div") as unknown as HTMLElement;
  document.body.append(host as never);
  const { view, shown } = standInGlobe();
  const opened = setup();
  const deselected: number[] = [];
  const panel = storyPanel(host, {
    body,
    drill: opened.map.panel.drill,
    render: opened.map.panel.render,
    store: opened.map.panel.store,
    folds: () => {},
    libraryCard: () => () => {},
    deselect: () => { deselected.push(deselected.length); delete body.dataset.store; },
    openIncrement: () => {},
  });

  const address = "postgres://db/shop";
  const [first, ...rest] = shop.stories;
  const linked: AnnotatedTree = { ...shop, stories: [{ ...first!, capabilities: first!.capabilities.map((each, k) => k === 0 ? { ...each, storeLinks: [{ store: address, table: "orders", direction: "read" as const, cites: ["src/orders.ts:3"] }] } : each) }, ...rest] };
  opened.map.takeTree(view, linked, [], {}, []);
  assert.deepEqual((shown.at(-1)!.scene as unknown as { stores?: { address: string }[] }).stores?.map((store) => store.address), [address], "the store is drawn");

  body.dataset.store = address;
  panel.choose(undefined);
  assert.equal(host.hidden, false);
  assert.equal(host.querySelector("h2")?.textContent, address, "the store's panel is on show");
  assert.equal(host.querySelector(".store-plan")?.textContent, shop.stories.map((each) => each.id).join(" "), "its panel is drawn with the plan last taken");
  assert.equal(body.dataset.selected, undefined, "no story is selected with it");

  opened.map.takeTree(view, linked, [], {}, []);
  panel.show();
  assert.equal(host.querySelector("h2")?.textContent, address, "a redraw keeps it");
  host.querySelector<HTMLButtonElement>(".panel-close")!.click();
  assert.deepEqual(deselected, [0], "its close deselects");
  panel.show();
  assert.equal(host.hidden, true);
});
