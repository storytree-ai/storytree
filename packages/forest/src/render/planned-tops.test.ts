import assert from "node:assert/strict";
import { test } from "node:test";

import { workStates } from "@storytree/arc-surface";
import type { CapabilityWord } from "@storytree/forest-world/scene";
import type { AnnotatedTree, StorySurvey } from "@storytree/library";
import { forestScene } from "./forest-scene.js";

const health = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
const planned = (id: string, status: CapabilityWord, more: { parent?: string; dependsOn?: string[]; parked?: boolean } = {}) =>
  ({ id, title: `${id} · t`, dependsOn: more.dependsOn ?? [], proposed: false, status, contracts: [], health, ...(more.parent === undefined ? {} : { parent: more.parent }), ...(more.parked === true ? { parkedOn: [{ arc: "arc-1", title: "Later" }] } : {}) });
const capabilities = [
  planned("A", "healthy"),
  planned("B", "untested", { dependsOn: ["A1"] }),
  planned("A1", "unhealthy", { parent: "A" }),
  planned("A2", "healthy", { parent: "A", dependsOn: ["A1", "C1"] }),
  planned("A1a", "healthy", { parent: "A1" }),
  planned("C", "proposed", { parked: true }),
  planned("C1", "proposed", { parent: "C", parked: true }),
  planned("C2", "proposed", { parent: "C", parked: true }),
  planned("D", "healthy"),
  planned("D1", "healthy", { parent: "D" }),
  planned("D2", "untested", { parent: "D" }),
  planned("D3", "unhealthy", { parent: "D", parked: true }),
];
const tree: AnnotatedTree = { arcs: [], stories: [{ id: "plan", title: "plan", health, capabilities }] };
const flatTree: AnnotatedTree = { arcs: [], stories: [{ ...tree.stories[0]!, capabilities: capabilities.map(({ parent: _parent, ...capability }) => capability) }] };
const files = [
  { path: "a.ts", lines: 10, capability: "A" }, { path: "a1.ts", lines: 20, capability: "A1" }, { path: "a1a.ts", lines: 5, capability: "A1a" },
  { path: "a2.ts", lines: 30, capability: "A2" }, { path: "b.ts", lines: 7, capability: "B" }, { path: "c.ts", lines: 4, capability: "C" },
  { path: "scripts/x.ts", lines: 50 },
];
const survey: Record<string, StorySurvey> = { plan: { files, imports: [] } };
const scene = forestScene(tree, [], workStates([]), survey);
const territories = (drawn: ReturnType<typeof forestScene>) => drawn.islands[0]!.land!.territories.map(({ capability, title, status, parked, lines }) => JSON.parse(JSON.stringify({ capability, title, status, parked, lines })) as unknown);

test("3.126 · a planned island draws one territory per top capability, a top capability with capabilities inside it as one top part sized by every line inside with its word rolled up as 3.50's, the unclaimed rest once", () => {
  assert.deepEqual(territories(scene), [
    { capability: "top:plan:A", title: "A · t", status: "unhealthy", lines: 65 },
    { capability: "B", title: "B · t", status: "untested", lines: 7 },
    { capability: "top:plan:C", title: "C · t", status: "proposed", parked: true, lines: 6 },
    { capability: "top:plan:D", title: "D · t", status: "untested", lines: 4 },
    { lines: 50 },
  ], "A holds A1, A2 and A1a (10+20+5+30), red because A1 is; B has nothing inside and keeps its territory; C is grey, all parked, each counting 1 line at least; D is yellow, its parked red one not counted; the rest once");
});

test("3.126 · a planned island with nothing nested draws as before: a territory per capability, no parts", () => {
  const alone: AnnotatedTree = { arcs: [], stories: [{ ...tree.stories[0]!, capabilities: [planned("A", "healthy"), planned("B", "unhealthy")] }] };
  const drawn = forestScene(alone, [], workStates([]), survey);
  assert.deepEqual(territories(drawn), [
    { capability: "A", title: "A · t", status: "healthy", lines: 10 },
    { capability: "B", title: "B · t", status: "unhealthy", lines: 7 },
    { lines: 50 },
  ]);
  assert.equal(drawn.parts, undefined);
});

test("3.126 · with no survey a planned top part's lines are the count of capabilities inside it, and the island's area is the same as drawn flat", () => {
  const bare = forestScene(tree, [], workStates([]));
  assert.deepEqual(territories(bare).map((territory) => (territory as { capability: string; lines: number })).map(({ capability, lines }) => [capability, lines]), [["top:plan:A", 4], ["B", 1], ["top:plan:C", 3], ["top:plan:D", 4]]);
  assert.equal(bare.islands[0]!.area, forestScene(flatTree, [], workStates([])).islands[0]!.area, "unsurveyed area unchanged by the nesting");
  assert.equal(scene.islands[0]!.area, forestScene(flatTree, [], workStates([]), survey).islands[0]!.area, "surveyed area unchanged by the nesting");
});

test("3.126 · a planned top part opens into one loose share per file of its root, then one per child, a grandchild's lines counted in the child it sits in, with the roads between the children and the lanes of each rolled-up road", () => {
  assert.deepEqual(scene.parts?.find(({ capability }) => capability === "top:plan:A"), {
    story: "plan", capability: "top:plan:A", root: "A",
    shares: [
      { capability: "a.ts", title: "a.ts", lines: 10, status: "healthy" },
      { capability: "A1", title: "A1 · t", lines: 25, status: "unhealthy" },
      { capability: "A2", title: "A2 · t", lines: 30, status: "healthy" },
    ],
    links: [{ from: "A2", to: "A1" }],
    lanes: { "B->top:plan:A": ["A1"], "top:plan:A->top:plan:C": ["A2"] },
  });
  const parked = scene.parts?.find(({ capability }) => capability === "top:plan:C");
  assert.deepEqual(parked?.shares.map(({ capability, lines, parked }) => [capability, lines, parked]), [["c.ts", 4, true], ["C1", 1, true], ["C2", 1, true]], "a parked root's file share is parked too, and a parked capability inside stays parked");
  assert.deepEqual(parked?.lanes, { "top:plan:A->top:plan:C": ["C1"] });
  assert.equal(parked?.root, "C", "a planned top part's scene part names its root capability, which is no share");
  assert.equal(scene.parts?.some(({ capability }) => capability === "B"), false, "a top capability alone opens into nothing");
});

test("3.126 · roads of the capabilities inside a planned top part roll onto it, none between two inside it", () => {
  assert.deepEqual(new Set(scene.links!.map(({ from, to }) => `${from}->${to}`)), new Set(["B->top:plan:A", "top:plan:A->top:plan:C"]), "B->A1 reaches the top part, A2->C1 leaves it, A2->A1 runs inside");
});

test("3.126 · contract edges of the capabilities inside a planned top part roll onto it, none between two inside it", () => {
  const contract = (id: string) => ({ id, title: id, health });
  const edged: AnnotatedTree = { ...tree, stories: [{ ...tree.stories[0]!, edges: [
    { id: "edge_1", from: "B", to: "A1", contracts: [contract("c1")] },
    { id: "edge_2", from: "A2", to: "A1", contracts: [contract("c2")] },
    { id: "edge_3", from: "A2", to: "C1", contracts: [contract("c3")] },
  ] }] };
  assert.deepEqual(forestScene(edged, [], workStates([]), survey).edges, [
    { from: "B", to: "top:plan:A", contracts: ["c1"] },
    { from: "top:plan:A", to: "top:plan:C", contracts: ["c3"] },
  ]);
});

test("3.126 · a pin on a capability inside a planned top part is drawn on the top part, and on the capability once it opens; one on a lone capability stays on it", () => {
  const pin = (id: string, capability: string) => ({ pin: { id, type: "pin", fields: { anchor: { capability }, icon: "cache", label: id, evidence: "seen", commit: "abc", at: "2026-11-16T00:00:00.000Z" } } }) as never;
  const pinned = forestScene(tree, [], workStates([]), survey, [pin("pin_1", "A2"), pin("pin_2", "B"), pin("pin_3", "A1a"), pin("pin_4", "A")]);
  assert.deepEqual(pinned.pins!.map(({ pin }) => pin.fields.anchor), [{ capability: "top:plan:A", part: "A2" }, { capability: "B" }, { capability: "top:plan:A", part: "A1" }, { capability: "top:plan:A" }], "a pin on a grandchild names the child share it is counted in, as the opened part draws no share for it; one on the root itself is drawn on the top part with no part, the root having no share");
});

test("3.126 · a planned top part whose root has no surveyed files opens into one share per child and none for the root; no share is named by the root's id or title", () => {
  const parts = scene.parts?.find(({ capability }) => capability === "top:plan:D");
  assert.deepEqual(parts?.shares.map(({ capability, title }) => [capability, title]), [["D1", "D1 · t"], ["D2", "D2 · t"], ["D3", "D3 · t"]]);
});

const nested: AnnotatedTree = { arcs: [], stories: [{ id: "plan", title: "plan", health, capabilities: [
  planned("A", "healthy"), planned("A1", "unhealthy", { parent: "A", dependsOn: ["A"] }), planned("B", "untested", { dependsOn: ["A"] }),
] }] };
const ownSurvey = { plan: { files: [
  { path: "src/a/two.ts", lines: 7, capability: "A" }, { path: "src/a/one.ts", lines: 3, capability: "A" }, { path: "src/a1.ts", lines: 20, capability: "A1" }, { path: "src/b.ts", lines: 5, capability: "B" },
], imports: [] } as StorySurvey };
const openedA = () => forestScene(nested, [], workStates([]), ownSurvey).parts?.find(({ capability }) => capability === "top:plan:A");

test("3.126 · a planned top part's root files are one share each, named by file name, in path order, in the root's word, ahead of the children", () => {
  assert.deepEqual(openedA()?.shares, [
    { capability: "src/a/one.ts", title: "one.ts", lines: 3, status: "healthy" },
    { capability: "src/a/two.ts", title: "two.ts", lines: 7, status: "healthy" },
    { capability: "A1", title: "A1 · t", lines: 20, status: "unhealthy" },
  ]);
});

test("3.126 · a link between a planned top part's root and one of its children draws no road inside it", () => {
  assert.deepEqual(openedA()?.links, []);
});

test("3.126 · a lane from outside reaching a planned top part's root reaches each of the root's file shares", () => {
  assert.deepEqual(openedA()?.lanes, { "B->top:plan:A": ["src/a/one.ts", "src/a/two.ts"] });
});
