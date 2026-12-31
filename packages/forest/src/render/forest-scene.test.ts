import assert from "node:assert/strict";
import { test } from "node:test";

import type { Change, Line, NewLine } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";

import type { AnnotatedCapability, AnnotatedStory, AnnotatedTree } from "../story-nodes/plan-health.js";
import { forestDrawn, forestScene } from "./forest-scene.js";

const NO_HEALTH = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };

function project(): { tree: AnnotatedTree; history: Change[] } {
  const capability = (id: string): AnnotatedCapability => ({ id, title: `The ${id}`, dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health: NO_HEALTH });
  const story = (id: string, title: string, ...capabilities: AnnotatedCapability[]): AnnotatedStory => ({ id, title, capabilities, health: NO_HEALTH });
  const stories = [
    story("story_1", "Visitor can sign up", capability("cap_1a"), capability("cap_1b")),
    story("story_2", "Visitor can log in", capability("cap_2a")),
    story("story_3", "Admin sees sign-ups"),
  ];
  const history = stories.map(({ id, title }, index): Change => {
    const at = new Date(Date.UTC(2026, 8, 27, 12, 0, index)).toISOString();
    return { seq: index + 1, recordId: id, type: "story", action: "created", record: { id, type: "story", version: 1, fields: { title }, createdAt: at, updatedAt: at } };
  });
  return { tree: { stories, arcs: [] }, history };
}

function log(...written: NewLine[]): Line[] {
  return written.map((line, index) => ({ ...line, seq: index + 1, project: "shop", at: new Date(0).toISOString() }));
}

test("10.1 every story is drawn as a story node with its capability tree, and what the page drew names them all", () => {
  const { tree, history } = project();
  const scene = forestScene(tree, history, workStates([]));
  assert.deepEqual(scene.islands.map(({ story, trees }) => [story, trees.map(({ capability }) => capability)]), [
    ["story_1", ["cap_1a", "cap_1b"]],
    ["story_2", ["cap_2a"]],
    ["story_3", [undefined]],
  ]);
  const drawn = forestDrawn(scene);
  assert.equal(drawn.surface, "forest");
  assert.deepEqual(drawn.stories, ["story_1", "story_2", "story_3"]);
  assert.deepEqual(drawn.capabilities, ["cap_1a", "cap_1b", "cap_2a"]);
});

test("10.5 each plumbing call the survey marks between two stories is one island-to-island entry per kind, with its files, and is a link like any other", () => {
  const { tree, history } = project();
  const file = (from: string, extra: object = {}) => ({ from, typeOnly: false, ...extra });
  const survey = {
    story_1: { files: [], imports: [], edges: [
      { story: "story_2", typeOnly: false, files: [file("src/build.ts", { plumbing: "build step" }), file("src/run.ts", { plumbing: "build step" }), file("src/sell.ts")] },
      { story: "story_2", from: "cap_1a", to: "cap_2a", typeOnly: false, files: [file("src/old.ts", { forwarder: true })] },
      { story: "story_2", from: "cap_1b", to: "cap_2a", typeOnly: false, files: [file("src/old.ts", { forwarder: true }), file("src/cart.ts")] },
      { story: "story_3", typeOnly: false, files: [file("src/remove.ts", { plumbing: "cleanup" })] },
    ] },
  };
  const scene = forestScene(tree, history, workStates([]), survey);
  assert.deepEqual(scene.plumbing, [
    { from: "story_1", to: "story_2", kind: "build step", files: ["src/build.ts", "src/run.ts"] },
    { from: "story_1", to: "story_2", kind: "forwarder", files: ["src/old.ts"] },
    { from: "story_1", to: "story_3", kind: "cleanup", files: ["src/remove.ts"] },
  ]);
  assert.deepEqual(scene.links, [
    { from: "story_1", to: "story_2" },
    { from: "cap_1a", to: "cap_2a" },
    { from: "cap_1b", to: "cap_2a" },
    { from: "story_1", to: "story_3" },
  ]);
});

const planned = (id: string, more: { dependsOn?: string[]; parent?: string; covers?: string[] } = {}): AnnotatedCapability =>
  ({ id, title: `The ${id}`, dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health: NO_HEALTH, ...more });
const holding = (id: string, capabilities: AnnotatedCapability[], more: Partial<AnnotatedStory> = {}): AnnotatedStory =>
  ({ id, title: `Story ${id}`, capabilities, health: NO_HEALTH, ...more });
const imported = { mapped: { from: "/code/shop", package: ".", folders: ["."] } };

function drawnOf(stories: AnnotatedStory[], survey: Parameters<typeof forestScene>[3] = {}) {
  const history = stories.map(({ id, title }, index): Change => {
    const at = new Date(Date.UTC(2026, 11, 31, 12, 0, index)).toISOString();
    return { seq: index + 1, recordId: id, type: "story", action: "created", record: { id, type: "story", version: 1, fields: { title }, createdAt: at, updatedAt: at } };
  });
  return forestScene({ stories, arcs: [] }, history, workStates([]), survey);
}

test("10.14 · each island says its row, slot and row's slots, its lines of code where surveyed, its capability count and whether it is imported, beside its territories and links, with no x, z, area or colour", () => {
  const files = [
    { path: "src/a.ts", lines: 6000, capability: "cap_base1" }, { path: "src/b.ts", lines: 2500, capability: "cap_base2" },
    { path: "src/loose.ts", lines: 400 }, { path: "src/gone.ts", lines: 100, capability: "cap_gone" },
  ];
  const scene = drawnOf([
    holding("base", [planned("cap_base1"), planned("cap_base2"), planned("cap_base3")]),
    holding("lone", []),
    holding("cart", [planned("cap_cart")], imported),
    holding("old", [], imported),
    holding("app", [planned("cap_app", { dependsOn: ["cap_base1"] })]),
    holding("web", [planned("cap_w"), planned("cap_w1", { parent: "cap_w", dependsOn: ["cap_base1"] })]),
  ], {
    base: { files, imports: [] },
    cart: { files: [{ path: "src/cart.ts", lines: 150_000, capability: "cap_cart" }, { path: "src/rest.ts", lines: 50_000 }], imports: [], mapped: { folder: "/code/shop" } },
    app: { files: [], imports: [] },
  });
  const territory = (capability: string, lines: number, more: object = {}) => ({ capability, title: `The ${capability}`, status: "proposed", ...more, lines });
  assert.deepStrictEqual(scene.islands.map(({ key: _key, trees: _trees, ...island }) => island), [
    { story: "base", title: "Story base", place: { row: 0, slot: 2, slots: 4 }, lines: 9000, capabilities: 3,
      land: { territories: [territory("cap_base1", 6000), territory("cap_base2", 2500), territory("cap_base3", 1), { lines: 400 }], files } },
    { story: "lone", title: "Story lone", place: { row: 0, slot: 1, slots: 4 }, capabilities: 0 },
    { story: "cart", title: "Story cart", place: { row: 0, slot: 3, slots: 4 }, lines: 200_000, capabilities: 1, imported: true,
      land: { territories: [territory("cap_cart", 150_000, { mapped: true }), { mapped: true, lines: 50_000 }], files: [] } },
    { story: "old", title: "Story old", place: { row: 0, slot: 0, slots: 4 }, capabilities: 0, imported: true,
      land: { territories: [{ mapped: true, lines: 1 }], files: [] } },
    { story: "app", title: "Story app", place: { row: 1, slot: 0, slots: 2 }, capabilities: 1,
      land: { territories: [territory("cap_app", 1)], files: [] } },
    { story: "web", title: "Story web", place: { row: 1, slot: 1, slots: 2 }, capabilities: 2,
      land: { territories: [{ capability: "top:web:cap_w", title: "The cap_w", status: "proposed", lines: 2 }], files: [] } },
  ]);
  assert.deepStrictEqual([...new Set(scene.islands.flatMap(({ trees }) => trees.flatMap((tree) => Object.keys(tree))))].sort(), ["capability", "contracts", "form", "status"], "a tree carries no position and no colour");
  assert.deepStrictEqual(scene.links, [{ from: "cap_app", to: "cap_base1" }, { from: "top:web:cap_w", to: "cap_base1" }]);
  assert.doesNotMatch(JSON.stringify(scene), /#[0-9a-f]{3}|rgba?\(|hsla?\(|colou?r/i, "nothing in the scene names a colour");
});

const PAIR = [holding("a", [planned("cap_a1"), planned("cap_a2")]), holding("b", [planned("cap_b")])] as const;
const surveyedA = (first: number, second: number, gone = 10) => ({ a: { files: [
  { path: "src/one.ts", lines: first, capability: "cap_a1" }, { path: "src/two.ts", lines: second, capability: "cap_a2" }, { path: "src/gone.ts", lines: gone, capability: "cap_gone" },
], imports: [] } });
const islandA = (scene: ReturnType<typeof drawnOf>) => scene.islands.find(({ story }) => story === "a")!;

test("10.14 · a neighbour joining an island's row changes its key only when that moves its centred place", () => {
  const [a, b] = PAIR, c = holding("c", [planned("cap_c")]);
  const d = holding("d", [planned("cap_d", { dependsOn: ["cap_a1"] })]);
  const alone = islandA(drawnOf([a])), two = islandA(drawnOf([a, b])), three = islandA(drawnOf([a, b, c]));
  assert.deepStrictEqual([alone.place, two.place, three.place], [{ row: 0, slot: 0, slots: 1 }, { row: 0, slot: 1, slots: 2 }, { row: 0, slot: 1, slots: 3 }]);
  assert.notEqual(three.key, two.key, "a keeps its slot, but a third story in the row moves its centred place");
  assert.equal(three.key, alone.key, "in the middle of three or alone, a stands at the same centred place");
  assert.equal(islandA(drawnOf([a, b, c, d])).key, three.key, "a story in another row leaves a's key");
});

test("10.14 · an island's key changes when its lines of code change, though no territory does", () => {
  const [a] = PAIR;
  const before = islandA(drawnOf([a], surveyedA(100, 200))), after = islandA(drawnOf([a], surveyedA(100, 200, 20)));
  assert.deepStrictEqual(after.land!.territories, before.land!.territories, "only a file of no known capability grew");
  assert.notEqual(after.key, before.key, "the island's lines changed");
});

test("10.14 · an island's key changes with its row, a territory, its capability count or its title, and is equal for equal inputs", () => {
  const [a, b] = PAIR;
  const before = islandA(drawnOf([a, b], surveyedA(100, 200)));
  assert.equal(islandA(drawnOf(structuredClone([a, b]), surveyedA(100, 200))).key, before.key, "equal inputs, equal key");
  assert.notEqual(islandA(drawnOf([a, b], surveyedA(200, 100))).key, before.key, "the territories changed, the lines did not");
  assert.notEqual(islandA(drawnOf([holding("a", [...a.capabilities, planned("cap_a3")]), b], surveyedA(100, 200))).key, before.key, "a capability more");
  assert.notEqual(islandA(drawnOf([{ ...a, title: "Story a renamed" }, b], surveyedA(100, 200))).key, before.key, "a new title");
  const rooted = islandA(drawnOf([a])), raised = islandA(drawnOf([holding("a", [planned("cap_a1", { dependsOn: ["cap_b"] }), planned("cap_a2")]), b]));
  assert.deepStrictEqual([rooted.place, raised.place], [{ row: 0, slot: 0, slots: 1 }, { row: 1, slot: 0, slots: 1 }]);
  assert.notEqual(raised.key, rooted.key, "a moved to another row, at the same centred place in it");
});
