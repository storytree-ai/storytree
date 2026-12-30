import assert from "node:assert/strict";
import { test } from "node:test";

import { workStates } from "@storytree/arc-surface";
import type { InstanceDescriptor } from "@storytree/forest-world";
import { buildPlanetPathways } from "@storytree/forest-world/geometry";

import { forestScene, islandArea, LAND_PER_LINE, MIN_ISLAND_AREA, storyNodes } from "@storytree/forest";
import { SHEET_RADIUS } from "@storytree/forest-world/planet";
import { PLACE_WIDTH, type CapabilityWord } from "@storytree/forest-world/scene";
import { sheetLayout } from "./sheet-navigation.js";
import type { AnnotatedCapability, AnnotatedStory, AnnotatedTree, StorySurvey } from "@storytree/library";

type Seam = typeof import("./drawn-scene.js");
const seam: Partial<Seam> & { refused?: string } = await import("./drawn-scene.js").catch((error: Error) => ({ refused: error.message }));
function drawnScene(scene: Parameters<Seam["drawnScene"]>[0]): ReturnType<Seam["drawnScene"]> {
  assert.equal(typeof seam.drawnScene, "function", `drawn-scene.ts exports drawnScene(scene) ${seam.refused ?? ""}`);
  return seam.drawnScene!(scene);
}

const health = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
const capability = (id: string) => ({ id, title: id, dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health });
const tree = { arcs: [], stories: ["big", "small", "tiny", "unsurveyed"].map(id => ({ id, title: id, health, capabilities: [capability(`${id}1`), capability(`${id}2`), capability(`${id}3`)] })) };
const survey = (lines: number): StorySurvey => ({ files: [{ path: "src/a.ts", lines }], imports: [] });
const surveys = { big: survey(9000), small: survey(1500), tiny: survey(20) };

function drawnArea(descriptors: readonly { kind: string; points?: readonly { x: number; z: number }[] }[]): number {
  let area = 0;
  for (const d of descriptors) {
    if (d.kind !== "cell-ground" || d.points === undefined) continue;
    let twice = 0;
    d.points.forEach((p, i) => { const q = d.points![(i + 1) % d.points!.length]!; twice += p.x * q.z - q.x * p.z; });
    area += Math.abs(twice) / 2;
  }
  return area;
}

test("3.19 a surveyed island's area follows its lines, a tiny story keeps a floor, and an unsurveyed island grows in step: a floor's worth of land for each capability", () => {
  assert.ok(LAND_PER_LINE > 0 && MIN_ISLAND_AREA > 0);
  assert.equal(islandArea(9000), 9000 * LAND_PER_LINE);
  assert.ok(islandArea(9000) > islandArea(1500), "more lines, more land");
  assert.equal(islandArea(20), MIN_ISLAND_AREA);

  const built = forestScene(tree, [], workStates([]), surveys);
  const scene = drawnScene(built);
  const areaOf = (story: string) => scene.islands.find(i => i.story === story)!.area;
  assert.equal(areaOf("big"), islandArea(9000));
  assert.equal(areaOf("small"), islandArea(1500));
  assert.equal(areaOf("tiny"), MIN_ISLAND_AREA);
  assert.equal(areaOf("unsurveyed"), 3 * MIN_ISLAND_AREA, "no survey: one floor's worth of land for each of its three capabilities");

  const spots = sheetLayout(built, new Map(storyNodes(tree, []).map(({ id, place }) => [id, place]))).spots;
  const plates = buildPlanetPathways(scene, spots, SHEET_RADIUS).plates;
  const drawn = (story: string) => drawnArea(plates.get(story)!.descriptors as InstanceDescriptor[]);
  for (const story of ["big", "small", "tiny"]) assert.ok(Math.abs(drawn(story) - areaOf(story)! ) < 1e-3 * areaOf(story)!, `${story} draws the land its lines give it`);
  assert.ok(drawn("big") > drawn("small") && drawn("small") > drawn("tiny"), "drawn land follows lines, though each has three capabilities");
  assert.ok(Math.abs(drawn("unsurveyed") - 3 * MIN_ISLAND_AREA) < 1e-3 * 3 * MIN_ISLAND_AREA, "an unsurveyed island is its capabilities times the ratio; the floor is one capability's worth");
  assert.ok(Math.abs(drawn("tiny") - MIN_ISLAND_AREA) < 1e-3 * MIN_ISLAND_AREA);
});

test("3.19 an island of many small files keeps the land its lines give it: it never grows to make room for its files", () => {
  const crowded = { arcs: [], stories: [{ id: "crowded", title: "crowded", health, capabilities: [capability("c1"), capability("c2"), capability("c3")] }] };
  const files = Array.from({ length: 400 }, (_, at) => ({ path: `src/${at}.ts`, lines: 1, capability: `c${(at % 3) + 1}` }));
  const scene = drawnScene(forestScene(crowded, [], workStates([]), { crowded: { files, imports: [] } }));
  assert.equal(scene.islands[0]!.area, islandArea(400));
});

const STEP = PLACE_WIDTH * Math.sqrt(800 / 318);
const placed: AnnotatedStory[] = [
  { id: "big", title: "big", health, capabilities: [capability("big1")] },
  { id: "tiny", title: "tiny", health, capabilities: [capability("tiny1")] },
  { id: "bare", title: "bare", health, capabilities: [capability("bare1"), capability("bare2"), capability("bare3")] },
  { id: "huge", title: "huge", health, capabilities: [], mapped: { from: "/code/shop", package: "huge", folders: ["huge"] } },
  { id: "cart", title: "cart", health, capabilities: [], mapped: { from: "/code/shop", package: "cart", folders: ["cart"] } },
  { id: "old", title: "old", health, capabilities: [], mapped: { from: "/code/shop", package: "old", folders: ["old"] } },
  { id: "app", title: "app", health, capabilities: [{ ...capability("app1"), dependsOn: ["big1"] }] },
];
const measured = {
  big: survey(9000), tiny: survey(20),
  huge: { files: [{ path: "huge/a.ts", lines: 200_000 }], imports: [], mapped: { folder: "/code/shop" } },
  cart: { files: [{ path: "cart/a.ts", lines: 2000 }], imports: [], mapped: { folder: "/code/shop" } },
};
const placedScene = () => forestScene({ arcs: [], stories: placed }, [], workStates([]), measured);

test("3.19 the drawn scene gives each island its row's centred x, its row's z and its land: lines' worth where surveyed, capped where imported, a floor per capability where not", () => {
  const built = placedScene();
  const scene = drawnScene(built);
  const steps = (value: number) => Math.round((value / STEP) * 1e9) / 1e9 + 0;
  assert.deepStrictEqual(scene.islands.map(({ story, x, z, area }) => [story, steps(x), steps(z), area]), [
    ["big", 0.5, 0, 13_500],
    ["tiny", -0.5, 0, 800],
    ["bare", 1.5, 0, 2400],
    ["huge", -1.5, 0, 12_000],
    ["cart", 2.5, 0, 3000],
    ["old", -2.5, 0, 800],
    ["app", 0, -1, 800],
  ]);
  assert.deepStrictEqual(scene.islands.map(({ x: _x, z: _z, area: _area, ...island }) => island), built.islands, "beside x, z and area each island is as the scene built it");
  const { islands: _drawn, ...rest } = scene, { islands: _built, ...given } = built;
  assert.deepStrictEqual(rest, given, "the scene's links and the rest are handed on");
  assert.deepStrictEqual(built.islands.flatMap((island) => ["x", "z", "area"].filter((key) => key in island)), [], "the scene it was given is left as it was");
});

test("3.19 the same scene or island drawn twice is the same object, and the sheet's layout hands back that drawn scene", () => {
  const built = placedScene();
  const first = drawnScene(built);
  assert.equal(drawnScene(built), first, "the same scene");
  const unlinked = drawnScene({ ...built, links: [] });
  assert.notEqual(unlinked, first);
  assert.deepStrictEqual(unlinked.links, []);
  unlinked.islands.forEach((island, at) => assert.equal(island, first.islands[at], `${island.story}: the same island in another scene`));
  const renamed = drawnScene({ ...built, islands: built.islands.map((island, at) => (at === 0 ? { ...island, title: "renamed" } : island)) });
  assert.equal(renamed.islands[0]!.title, "renamed", "a changed island is drawn again");
  assert.equal(renamed.islands[1], first.islands[1], "and its unchanged neighbour is not");
  const places = new Map(storyNodes({ arcs: [], stories: placed }, []).map(({ id, place }) => [id, place]));
  assert.equal(sheetLayout(built, places).scene, first);
});

test("3.19 nesting a planned island's capabilities leaves its land as drawn flat, surveyed and not", () => {
  const planned = (id: string, status: CapabilityWord, more: { parent?: string; dependsOn?: string[]; parked?: boolean } = {}): AnnotatedCapability =>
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
  const scene = drawnScene(forestScene(tree, [], workStates([]), survey));
  const bare = drawnScene(forestScene(tree, [], workStates([])));
  assert.equal(bare.islands[0]!.area, drawnScene(forestScene(flatTree, [], workStates([]))).islands[0]!.area, "unsurveyed area unchanged by the nesting");
  assert.equal(scene.islands[0]!.area, drawnScene(forestScene(flatTree, [], workStates([]), survey)).islands[0]!.area, "surveyed area unchanged by the nesting");
});
