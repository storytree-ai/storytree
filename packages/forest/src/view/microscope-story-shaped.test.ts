import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import { microscope, type ScopeSurvey } from "../drill-down/microscope.js";
import { publishIsland } from "../territories/drawn-islands.js";
import { islandRoads } from "../territories/island-roads.js";
import { linkLayout, LIBRARY_LAND, type Link, type LinkDock } from "../territories/link-layout.js";
import type { Coast, Point } from "../territories/territories.js";
import { scopeDrawing } from "./microscope.js";
import { capabilityPlates } from "./nameplates.js";

const STORY = "storyroot";
const RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const SIDES = 96;
const rim = (angle: number): Point => {
  const r = RADIUS * (1 + 0.18 * Math.cos(3 * angle));
  return { x: 1.4 * r * Math.cos(angle), z: 0.85 * r * Math.sin(angle) };
};
const coast: Coast = [Array.from({ length: SIDES }, (_, i) => rim((2 * Math.PI * i) / SIDES))];
const degrees = (d: number) => (d * Math.PI) / 180;
const beyond = (angle: number): Point => { const p = rim(degrees(angle)); return { x: p.x * 1.04, z: p.z * 1.04 }; };

const survey = (edges: NonNullable<ScopeSurvey["edges"]>): ScopeSurvey => ({
  files: [
    { path: "src/a.ts", lines: 900, capability: "a" },
    { path: "src/b.ts", lines: 700, capability: "b" },
    { path: "src/c.ts", lines: 500, capability: "c" },
    { path: "src/d.ts", lines: 300, capability: "d" },
    { path: "src/e.ts", lines: 200, capability: "e" },
  ],
  edges,
});
const reach = (story: string, from: string, to: string) => ({ story, from, to, typeOnly: false, files: [{ from: `src/${from}.ts`, to: `src/${to}.ts`, typeOnly: false }] });
const surveys: Record<string, ScopeSurvey> = {
  [STORY]: survey([reach(STORY, "d", "a"), reach(STORY, "a", "c"), reach(STORY, "e", "d"), reach(STORY, "e", "b")]),
  one: { files: [], edges: [reach(STORY, "x1", "a")] },
  two: { files: [], edges: [reach(STORY, "x2", "e")] },
  three: { files: [], edges: [reach(STORY, "x3", "c")] },
};
const plan = {
  story: STORY, title: "Story root",
  capabilities: ["a", "b", "c", "d", "e"].map((id) => ({ id, title: `The ${id}`, status: "healthy" as const })),
  edges: [{ from: "d", to: "a" }, { from: "a", to: "c" }, { from: "e", to: "d" }, { from: "e", to: "b" }],
  names: new Map([[STORY, "Story root"], ["a", "The a"], ["b", "The b"], ["c", "The c"], ["d", "The d"], ["e", "The e"], ["one", "Neighbour one"], ["two", "Neighbour two"], ["three", "Neighbour three"]]),
};
const level = microscope(plan, surveys).levels[STORY]!;

const shares = [
  { capability: "a", title: "The a", lines: 900 }, { capability: "b", title: "The b", lines: 700 }, { capability: "c", title: "The c", lines: 500 },
  { capability: "d", title: "The d", lines: 300 }, { capability: "e", title: "The e", lines: 200 }, { lines: 150 },
];
const islandLinks: Link[] = [{ from: "d", to: "a" }, { from: "a", to: "c" }, { from: "e", to: "d" }, { from: "e", to: "b" }];
const docks: LinkDock[] = [{ local: beyond(80), links: ["x1->a"] }, { local: beyond(200), links: ["x2->e"] }];
const map = linkLayout(shares, coast, islandLinks, docks);
const roads = islandRoads(map, islandLinks, docks, capabilityPlates(map));

const subpaths = (d: string | null | undefined): Point[][] => (d ?? "").split(/(?=M)/).filter((part) => part.trim() !== "").map((part) => part.split(/[MLZ]/).filter((pair) => pair.trim() !== "").map((pair) => { const [x, z] = pair.trim().split(/[ ,]/).map(Number); return { x: x!, z: z! }; }));
const box = (points: readonly Point[]) => {
  const xs = points.map((p) => p.x), zs = points.map((p) => p.z);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
};
const centroid = (points: readonly Point[]): Point => ({ x: points.reduce((s, p) => s + p.x, 0) / points.length, z: points.reduce((s, p) => s + p.z, 0) / points.length });
const far = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.z - q.z);
const toSegment = (p: Point, a: Point, b: Point) => {
  const dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
};
const nearestOn = (rings: Coast, p: Point): Point => {
  let best = p, least = Infinity;
  for (const ring of rings) ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length]!, dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const q = { x: a.x + t * dx, z: a.z + t * dz };
    if (far(p, q) < least) { least = far(p, q); best = q; }
  });
  return best;
};
const coastGap = (path: readonly (readonly Point[])[], p: Point) => Math.min(...path.flatMap((ring) => ring.map((q, k) => toSegment(p, q, ring[(k + 1) % ring.length]!))));
const COAST_TO_THE_PIXEL = 0.25;

function drawn() {
  publishIsland(STORY, { map, roads, docks, parts: [] });
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(level);
  return host;
}

function wrapped(host: HTMLElement) {
  const edge = host.querySelector(".scope-coast");
  assert.ok(edge !== null, "the microscope draws a coast");
  const outline = map.coast!.flat(), here = box(outline);
  const path = edge.tagName.toLowerCase() === "path" ? subpaths(edge.getAttribute("d")) : [];
  const there = path.length === 0 ? undefined : box(path.flat());
  const k = there === undefined ? 200 / Math.max(here.x1 - here.x0, here.z1 - here.z0) : (there.x1 - there.x0) / (here.x1 - here.x0);
  if (there !== undefined) assert.ok(Math.abs((there.z1 - there.z0) / (here.z1 - here.z0) / k - 1) < 0.01, "the outline keeps the island's proportions");
  const from = there ?? { x0: -(here.x1 - here.x0) * k / 2, z0: -(here.z1 - here.z0) * k / 2, x1: 0, z1: 0 };
  const place = (p: Point): Point => ({ x: from.x0 + (p.x - here.x0) * k, z: from.z0 + (p.z - here.z0) * k });
  const side = Math.max(here.x1 - here.x0, here.z1 - here.z0) * k;
  return { path, outline, place, tolerance: side * 0.004 + 0.1 };
}

const gatePosts = (host: HTMLElement) => new Map([...host.querySelectorAll(".scope-gate")].map((gate) => [gate.getAttribute("data-scope-gate")!, subpaths(`M${gate.getAttribute("data-scope-post")}`).flat()[0]!]));
const dockFor = (reaches: readonly string[]) => docks.find(({ links }) => links.some((link) => reaches.some((child) => link.endsWith(`->${child}`))));

test("4.55 · a story the map has drawn is drawn as its island: the coast is the island map's own traced coast, not a round land", () => {
  assert.ok(level.gates.length === 3 && level.children.length === 5, "the fixture's story has five capabilities and three neighbours");
  const host = drawn();
  assert.ok(host.querySelector("circle.scope-coast") === null, "no circle coast");
  const { path, outline, place, tolerance } = wrapped(host);
  assert.equal(host.querySelector(".scope-coast")!.tagName.toLowerCase(), "path", "the coast is a traced outline, not a circle");
  assert.equal(path.flat().length, outline.length, "one vertex for each vertex of the island's coast");
  const here = box(outline);
  assert.ok(Math.abs((here.x1 - here.x0) / (here.z1 - here.z0) - 1) > 0.3, "the island is not itself round, so a circle cannot pass");
  for (const p of outline) assert.ok(path.flat().some((q) => far(q, place(p)) < tolerance), `the coast's corner ${p.x.toFixed(1)},${p.z.toFixed(1)} is drawn`);
});

test("4.55 · a story the map has drawn has each top capability's territory as the island map's own cells for it, cell for cell, not a fresh layout", () => {
  const host = drawn();
  const { place, tolerance } = wrapped(host);
  const children = [...host.querySelectorAll("[data-scope-child]")].map((child) => child.getAttribute("data-scope-child")).sort();
  assert.deepEqual(children, ["a", "b", "c", "d", "e"], "a territory for each top capability");
  for (const id of children) {
    const t = map.territories.findIndex((each) => each.capability === id);
    const expected = map.cells.filter((cell) => cell.territory === t).map(({ polygon }) => polygon.map(place));
    const found = subpaths(host.querySelector(`[data-scope-child="${id}"]`)?.getAttribute("d"));
    assert.equal(found.length, expected.length, `${id} has the island map's cells`);
    for (const cell of expected) {
      const [near] = found.filter((each) => far(centroid(each), centroid(cell)) < tolerance);
      assert.ok(near !== undefined && near.length === cell.length, `${id} has the cell at ${centroid(cell).x.toFixed(1)},${centroid(cell).z.toFixed(1)}`);
    }
  }
});

test("4.55 · a story the map has drawn has the island's routed roads, one for each routed segment and no straight line from a gate to a capability", () => {
  assert.ok(roads.segments.length > 0, "the island has routed segments");
  const host = drawn();
  const { place, tolerance } = wrapped(host);
  const found = subpaths(host.querySelector(".scope-roads")?.getAttribute("d"));
  assert.equal(found.length, roads.segments.length, "a road for each routed segment and no other");
  for (const segment of roads.segments) {
    const expected = segment.pts.map(place);
    assert.ok(found.some((each) => each.length === expected.length && each.every((p, k) => far(p, expected[k]!) < tolerance)), `the routed segment of ${segment.links.join(" ")} is drawn`);
  }
  const posts = [...gatePosts(host).values()];
  const straight = found.filter((each) => each.length === 2 && posts.some((post) => far(post, each[0]!) < tolerance));
  assert.equal(straight.length, 0, "no straight road leaves a gate post");
});

test("4.55 · a story the map has drawn has each gate on the coast, at the point of the coast nearest where its road crosses it, and a gate with no road crossing on the coast too", () => {
  const host = drawn();
  const { path, place } = wrapped(host);
  const posts = gatePosts(host);
  assert.deepEqual([...posts.keys()].sort(), level.gates.map(({ name }) => name).sort(), "a gate for each neighbour");
  const roaded = level.gates.filter(({ reaches }) => dockFor(reaches) !== undefined);
  assert.equal(roaded.length, 2, "two of the fixture's gates have a road crossing the coast");
  for (const { name, reaches } of roaded) {
    const crossing = place(nearestOn(map.coast!, dockFor(reaches)!.local)), post = posts.get(name)!;
    const k = level.gates.findIndex((gate) => gate.name === name), angle = -Math.PI / 2 + (2 * Math.PI * k) / level.gates.length;
    assert.ok(far(crossing, { x: 100 * Math.cos(angle), z: 100 * Math.sin(angle) }) > 15, `${name}'s crossing is well away from its place around a circle, so a post left there is wrong`);
    assert.ok(coastGap(path, post) < COAST_TO_THE_PIXEL, `${name}'s post ${post.x},${post.z} is on the coast`);
    assert.ok(far(post, crossing) < COAST_TO_THE_PIXEL * 2, `${name}'s post is where its road crosses the coast, ${crossing.x},${crossing.z}, not elsewhere on it`);
  }
  const bare = level.gates.find(({ reaches }) => dockFor(reaches) === undefined)!, k = level.gates.indexOf(bare), angle = -Math.PI / 2 + (2 * Math.PI * k) / level.gates.length;
  const circle = { x: 100 * Math.cos(angle), z: 100 * Math.sin(angle) }, post = posts.get(bare.name)!;
  assert.ok(coastGap(path, circle) > COAST_TO_THE_PIXEL * 2, "the fixture's coast is not at the roadless gate's place, so a post left there is off the coast");
  assert.ok(coastGap(path, post) < COAST_TO_THE_PIXEL, `${bare.name}'s post ${post.x},${post.z} is on the coast`);
});

test("4.55 · a story the map has drawn has its island centred in the drawing: the coast's bounding box is centred on the drawing's origin though the island's own coast is off-centre in its map frame", () => {
  const own = box(map.coast!.flat());
  assert.ok(Math.abs((own.x0 + own.x1) / 2) > RADIUS * 0.2, "the fixture's coast is off-centre on its map origin, so a drawing left in the map's frame is cut off");
  const host = drawn();
  const edge = host.querySelector(".scope-coast");
  assert.ok(edge !== null && edge.tagName.toLowerCase() === "path", "the microscope draws a traced coast");
  const drawnBox = box(subpaths(edge.getAttribute("d")).flat());
  assert.ok(Math.abs((drawnBox.x0 + drawnBox.x1) / 2) < 0.2, `the coast's box is centred across, ${drawnBox.x0} to ${drawnBox.x1}`);
  assert.ok(Math.abs((drawnBox.z0 + drawnBox.z1) / 2) < 0.2, `the coast's box is centred down, ${drawnBox.z0} to ${drawnBox.z1}`);
  const view = host.querySelector("svg")!.getAttribute("viewBox")!.split(" ").map(Number);
  assert.ok(drawnBox.x0 >= view[0]! && drawnBox.x1 <= view[0]! + view[2]! && drawnBox.z0 >= view[1]! && drawnBox.z1 <= view[1]! + view[3]!, "the island sits wholly inside the viewBox");
});
