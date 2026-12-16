import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import { waitUntil } from "@storytree/test-waits";

import type { StorySurvey } from "@storytree/library";

import { microscope } from "../drill-down/microscope.js";
import { sceneParts, type SceneParts } from "../render/scene-parts.js";
import { topId } from "../render/top-parts.js";
import { publishIsland } from "../territories/drawn-islands.js";
import { islandRoads, shelveRoadsOn } from "../territories/island-roads.js";
import { linkLayout, LIBRARY_LAND, type LinkDock } from "../territories/link-layout.js";
import type { Coast, Point } from "../territories/territories.js";
import { panelScope, scopeSection } from "./microscope.js";
import { capabilityPlates } from "./nameplates.js";

const RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const SIDES = 96;
const coast: Coast = [Array.from({ length: SIDES }, (_, i) => {
  const angle = (2 * Math.PI * i) / SIDES, r = RADIUS * (1 + 0.18 * Math.cos(3 * angle));
  return { x: 1.4 * r * Math.cos(angle), z: 0.85 * r * Math.sin(angle) } as Point;
})];

const FOLDER = "p1:src/p1/inner";
const FILES = ["src/p1/inner/a.ts", "src/p1/inner/b.ts", "src/p1/inner/c.ts"];

const surveyOf = (story: string): StorySurvey => ({
  files: [
    { path: "src/p/p.ts", lines: 400, capability: "p" },
    { path: "src/p/inner/a.ts", lines: 200, capability: "p" },
    { path: "src/p/inner/b.ts", lines: 200, capability: "p" },
    { path: "src/p1/x.ts", lines: 300, capability: "p1" },
    { path: FILES[0]!, lines: 200, capability: "p1" },
    { path: FILES[1]!, lines: 200, capability: "p1" },
    { path: FILES[2]!, lines: 100, capability: "p1" },
    { path: "src/p2/x.ts", lines: 300, capability: "p2" },
  ],
  imports: [{ from: "src/p1/x.ts", to: FILES[0]! }, { from: FILES[0]!, to: FILES[1]! }, { from: FILES[1]!, to: FILES[2]! }],
  edges: [],
  parts: {
    capabilities: {
      p: [{ folder: "src/p/inner", entry: "src/p/inner/a.ts", files: ["src/p/inner/a.ts", "src/p/inner/b.ts"], parts: [] }],
      p1: [{ folder: "src/p1/inner", entry: FILES[0]!, files: FILES, parts: [] }],
    },
    clashes: [],
  },
});
const neighbourOf = (story: string) => ({
  files: [],
  edges: [{ story, from: "x1", to: "p1", typeOnly: false, files: [{ from: "src/x1.ts", to: "src/p1/x.ts", typeOnly: false }, { from: "src/x1.ts", to: FILES[2]!, typeOnly: false }] }],
});
const titles = new Map([["p", "The parent"], ["p1", "First child"], ["p2", "Second child"]]);

let counter = 0;
function fixture() {
  const story = `deeplevels${counter++}`;
  const top = topId(story, "p");
  const survey = surveyOf(story);
  const surveys = { [story]: survey, one: neighbourOf(story) as never };
  const plan = {
    story, title: "Deep levels",
    capabilities: [
      { id: "p", title: "The parent", status: "unhealthy" as const },
      { id: "p1", title: "First child", status: "healthy" as const, parent: "p" },
      { id: "p2", title: "Second child", status: "healthy" as const, parent: "p" },
    ],
    edges: [],
    names: new Map([[story, "Deep levels"], ["one", "Neighbour one"], ["x1", "Neighbour one"], ...titles]),
  };
  const scope = microscope(plan, surveys);
  const topPart: SceneParts = {
    story,
    capability: top,
    shares: [{ capability: "src/p/p.ts", title: "p.ts", lines: 400 }, { capability: "src/p/inner/a.ts", title: "a.ts", lines: 200 }, { capability: "src/p/inner/b.ts", title: "b.ts", lines: 200 }, { capability: "p1", title: "First child", lines: 800 }, { capability: "p2", title: "Second child", lines: 300 }],
    links: [],
    lanes: { [`x1->${top}`]: ["p1"] },
  };
  const dock: LinkDock = { local: { x: 0.05 * RADIUS, z: 1.4 * RADIUS }, links: [`x1->${top}`] };
  const map = linkLayout([{ capability: top, title: "The parent", lines: 1900 }, { lines: 150 }], coast, [], [dock]);
  publishIsland(story, { map, roads: islandRoads(map, [], [dock], capabilityPlates(map)), docks: [dock], parts: [...sceneParts(surveys, titles), topPart] });
  return { story, scope };
}

const subpaths = (d: string | null | undefined): Point[][] => (d ?? "").split(/(?=M)/).filter((part) => part.trim() !== "").map((part) => part.split(/[MLZ]/).filter((pair) => pair.trim() !== "").map((pair) => { const [x, z] = pair.trim().split(/[ ,]/).map(Number); return { x: x!, z: z! }; }));
const box = (points: readonly Point[]) => {
  const xs = points.map((p) => p.x), zs = points.map((p) => p.z);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
};
const far = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.z - q.z);
const area = (ring: readonly Point[]) => Math.abs(ring.reduce((sum, p, k) => { const q = ring[(k + 1) % ring.length]!; return sum + p.x * q.z - q.x * p.z; }, 0)) / 2;
const total = (rings: readonly Point[][]) => rings.reduce((sum, ring) => sum + area(ring), 0);
const toSegment = (p: Point, a: Point, b: Point) => {
  const dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
};
const signature = (rings: readonly Point[][]) => {
  const b = box(rings.flat()), w = b.x1 - b.x0, h = b.z1 - b.z0;
  return { aspect: w / h, fill: total(rings) / (w * h) };
};

function section(scope: ReturnType<typeof fixture>["scope"], base: string, root: string) {
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeSection(scope, base, root);
  const svg = host.querySelector(".panel-microscope svg");
  assert.ok(svg !== null, `the microscope draws level ${root}`);
  return svg;
}

function assertDrawnInOutline(svg: Element, childIds: readonly string[]) {
  assert.ok(svg.querySelector("circle.scope-coast") === null, "no round coast");
  assert.ok(svg.querySelector("circle.scope-territory") === null, "no round land");
  const edge = svg.querySelector(".scope-coast"), clip = svg.querySelector("clipPath#scope-shape path");
  assert.ok(edge !== null && clip !== null, "the drawing has a coast and clips its land to it");
  assert.equal(edge.localName, "path", "the coast is a traced outline, not a circle");
  assert.equal(clip.getAttribute("d"), edge.getAttribute("d"), "the clip is the drawn coast");
  const group = svg.querySelector('g[clip-path="url(#scope-shape)"]');
  assert.ok(group !== null, "the land sits in the group clipped to the coast");
  assert.deepEqual([...group.querySelectorAll("[data-scope-child]")].map((land) => land.getAttribute("data-scope-child")).sort(), [...childIds].sort(), "each child is one territory under the clip");
  for (const id of childIds) assert.ok(subpaths(group.querySelector(`[data-scope-child="${id}"]`)?.getAttribute("d")).length > 0, `${id} has land`);
  return edge;
}

const insideAll = (rings: readonly Point[][], p: Point) => rings.reduce((count, ring) => count + ring.reduce((crossed, a, k) => {
  const b = ring[(k + 1) % ring.length]!;
  return a.z > p.z !== b.z > p.z && p.x < a.x + ((p.z - a.z) * (b.x - a.x)) / (b.z - a.z) ? crossed + 1 : crossed;
}, 0), 0) % 2 === 1;
const SAMPLES = 240;
function visibleSignature(land: readonly Point[][], shore: readonly Point[][]) {
  const b = box(shore.flat()), dx = (b.x1 - b.x0) / SAMPLES, dz = (b.z1 - b.z0) / SAMPLES;
  const seen: Point[] = [];
  for (let i = 0; i < SAMPLES; i++) for (let j = 0; j < SAMPLES; j++) {
    const p = { x: b.x0 + (i + 0.5) * dx, z: b.z0 + (j + 0.5) * dz };
    if (insideAll(shore, p) && land.some((ring) => insideAll([ring], p))) seen.push(p);
  }
  const v = box(seen);
  return { aspect: (v.x1 - v.x0 + dx) / (v.z1 - v.z0 + dz), fill: (seen.length * dx * dz) / ((v.x1 - v.x0 + dx) * (v.z1 - v.z0 + dz)) };
}

function assertFollows(coastEdge: Element, land: Element | null, shore: Element | null, what: string) {
  assert.ok(land !== null && shore !== null, `the level above draws ${what} inside a coast`);
  assert.equal(coastEdge.localName, "path", "the coast is a traced outline, not a circle");
  const above = visibleSignature(subpaths(land.getAttribute("d")), subpaths(shore.getAttribute("d"))), here = signature(subpaths(coastEdge.getAttribute("d")));
  assert.ok(Math.abs(above.aspect - 1) > 0.05 || Math.abs(above.fill - Math.PI / 4) > 0.05, `the visible territory ${JSON.stringify(above)} is not itself round, so a circle cannot pass`);
  assert.ok(Math.abs(here.aspect / above.aspect - 1) < 0.06, `the coast's proportions ${here.aspect} follow ${what}'s ${above.aspect}`);
  assert.ok(Math.abs(here.fill - above.fill) < 0.06, `the coast's fill ${here.fill} follows ${what}'s ${above.fill}`);
}

test("4.55 · a nested capability below a planned parent's top: territory is drawn on a traced coast, each child one territory under the clip, no round land", () => {
  const { scope } = fixture();
  const level = scope.levels["p1"]!;
  assert.deepEqual(level.children.map(({ id }) => id).sort(), ["src/p1/inner", "src/p1/x.ts"], "the nested capability's children are its folder and its loose file, none with the capability's own id");
  assertDrawnInOutline(section(scope, "p1", "p1"), level.children.map(({ id }) => id));
});

test("4.55 · a nested capability's coast follows the outline of its own territory in its parent's drawing", () => {
  const { scope } = fixture();
  const above = section(scope, "p", "p");
  const svg = section(scope, "p1", "p1");
  assertFollows(svg.querySelector(".scope-coast")!, above.querySelector('[data-scope-child="p1"]'), above.querySelector(".scope-coast"), "the nested capability's territory in its parent's drawing");
});

test("4.55 · a folder of a nested capability opened to its files is drawn on a traced coast, one territory per file under the clip, filling the coast", () => {
  const { scope } = fixture();
  const level = scope.levels[FOLDER]!;
  assert.deepEqual(level.children.map(({ id }) => id).sort(), FILES, "the folder level's children are its files");
  const svg = section(scope, "p1", FOLDER);
  const edge = assertDrawnInOutline(svg, FILES);
  const lands = FILES.map((file) => total(subpaths(svg.querySelector(`[data-scope-child="${file}"]`)?.getAttribute("d"))));
  assert.ok(Math.abs(lands.reduce((sum, land) => sum + land, 0) / total(subpaths(edge.getAttribute("d"))) - 1) < 0.1, "the files' land fills the folder's coast");
});

test("4.55 · a folder level's coast follows the outline of that folder's territory in the level above's drawing", () => {
  const { scope } = fixture();
  const above = section(scope, "p1", "p1");
  const svg = section(scope, "p1", FOLDER);
  assertFollows(svg.querySelector(".scope-coast")!, above.querySelector('[data-scope-child="src/p1/inner"]'), above.querySelector(".scope-coast"), "the folder's territory in the level above");
});

test("4.55 · a folder level's gates sit on its coast and, once its roads are routed, no road is a straight line from a gate post to a child's junction", async () => {
  shelveRoadsOn(undefined);
  const { scope } = fixture();
  const window = new Window();
  const host = window.document.createElement("aside") as unknown as HTMLElement;
  window.document.body.appendChild(host as never);
  host.innerHTML = scopeSection(scope, "p1");
  panelScope().draw(host);
  const here = () => host.querySelector<HTMLElement>(".panel-microscope")!;
  const door = here().querySelector('[data-scope-to="' + FOLDER + '"]');
  assert.ok(door !== null, "the nested capability's drawing offers its folder to open");
  door.dispatchEvent(new window.MouseEvent("click", { bubbles: true }) as never);
  await waitUntil(() => here().dataset.scopeRoot === FOLDER && here().querySelector("[data-scope-pending]") === null && (here().querySelector(".scope-roads")?.getAttribute("d") ?? "") !== "", 10_000, "the folder level drawn with its roads");
  const level = scope.levels[FOLDER]!;
  const edge = here().querySelector(".scope-coast");
  assert.ok(edge !== null && edge.localName === "path", "the folder level's coast is a traced outline, not a circle");
  const rings = subpaths(edge.getAttribute("d"));
  const gates = [...here().querySelectorAll(".scope-gate")];
  assert.deepEqual(gates.map((gate) => gate.getAttribute("data-scope-gate")).sort(), level.gates.map(({ name }) => name).sort(), "a gate for each neighbour");
  assert.ok(gates.length >= 2, "the folder level has a gate beside it in its own capability and one for the neighbouring story");
  const posts = gates.map((gate) => subpaths(`M${gate.getAttribute("data-scope-post")}`).flat()[0]!);
  for (const post of posts) assert.ok(rings.some((ring) => ring.some((p, k) => toSegment(post, p, ring[(k + 1) % ring.length]!) < 0.5)), `the gate post ${post.x},${post.z} sits on the coast`);
  const anchors = [...here().querySelectorAll("[data-scope-junction]")].map((junction) => ({ x: Number(junction.getAttribute("cx")), z: Number(junction.getAttribute("cy")) }));
  const roads = subpaths(here().querySelector(".scope-roads")?.getAttribute("d"));
  assert.ok(roads.length > 0 && anchors.length > 0, "roads and the children's junctions are drawn");
  for (const road of roads) {
    const straight = road.length === 2 && posts.some((post) => far(post, road[0]!) < 0.2 || far(post, road[1]!) < 0.2) && anchors.some((anchor) => far(anchor, road[0]!) < 0.2 || far(anchor, road[1]!) < 0.2);
    assert.ok(!straight, "no road is a straight line joining a gate post and a child's junction");
  }
});
