import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import type { StorySurvey } from "@storytree/library";

import { microscope } from "../drill-down/microscope.js";
import { sceneParts } from "../render/scene-parts.js";
import { publishIsland } from "../territories/drawn-islands.js";
import { islandRoads } from "../territories/island-roads.js";
import { linkLayout, LIBRARY_LAND, type Link } from "../territories/link-layout.js";
import { keptPartSeeds, nestedLayout, partCrossings, regionOf, type NestedLayout } from "../territories/nested-territories.js";
import type { Coast, Point } from "../territories/territories.js";
import { scopeDrawing } from "./microscope.js";
import { capabilityPlates } from "./nameplates.js";

const STORY = "shaped";
const RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const round = (radius: number): Coast => [Array.from({ length: 96 }, (_, i) => ({ x: radius * Math.cos(i * Math.PI / 48), z: radius * Math.sin(i * Math.PI / 48) }))];

const survey: StorySurvey = {
  files: [
    { path: "src/a/index.ts", lines: 50, capability: "a" },
    { path: "src/a/one/index.ts", lines: 400, capability: "a" },
    { path: "src/a/two/index.ts", lines: 300, capability: "a" },
    { path: "src/a/three/index.ts", lines: 150, capability: "a" },
    { path: "src/b.ts", lines: 700, capability: "b" },
    { path: "src/c.ts", lines: 500, capability: "c" },
    { path: "src/d.ts", lines: 300, capability: "d" },
    { path: "src/e.ts", lines: 200, capability: "e" },
  ],
  imports: [
    { from: "src/a/index.ts", to: "src/a/one/index.ts" },
    { from: "src/a/one/index.ts", to: "src/a/two/index.ts" },
    { from: "src/a/two/index.ts", to: "src/a/three/index.ts" },
  ],
  edges: [
    { story: STORY, from: "d", to: "a", typeOnly: false, files: [{ from: "src/d.ts", to: "src/a/one/index.ts", typeOnly: false }] },
    { story: STORY, from: "a", to: "c", typeOnly: false, files: [{ from: "src/a/two/index.ts", to: "src/c.ts", typeOnly: false }] },
    { story: STORY, from: "e", to: "d", typeOnly: false, files: [{ from: "src/e.ts", to: "src/d.ts", typeOnly: false }] },
    { story: STORY, from: "e", to: "b", typeOnly: false, files: [{ from: "src/e.ts", to: "src/b.ts", typeOnly: false }] },
  ],
  parts: {
    capabilities: {
      a: ["one", "two", "three"].map((name) => ({ folder: `src/a/${name}`, entry: `src/a/${name}/index.ts`, files: [`src/a/${name}/index.ts`], parts: [] })),
    },
    clashes: [],
  },
};
const surveys = { [STORY]: survey };
const titles = new Map([["a", "The a"], ["b", "The b"], ["c", "The c"], ["d", "The d"], ["e", "The e"]]);
const plan = {
  story: STORY, title: "Story shaped",
  capabilities: ["a", "b", "c", "d", "e"].map((id) => ({ id, title: `The ${id}`, status: "healthy" as const })),
  edges: [{ from: "d", to: "a" }, { from: "a", to: "c" }, { from: "e", to: "d" }, { from: "e", to: "b" }],
  names: new Map([[STORY, "Story shaped"], ...titles]),
};

const shares = [
  { capability: "a", title: "The a", lines: 900 }, { capability: "b", title: "The b", lines: 700 }, { capability: "c", title: "The c", lines: 500 },
  { capability: "d", title: "The d", lines: 300 }, { capability: "e", title: "The e", lines: 200 }, { lines: 150 },
];
const islandLinks: Link[] = [{ from: "d", to: "a" }, { from: "a", to: "c" }, { from: "e", to: "d" }, { from: "e", to: "b" }];

const map = linkLayout(shares, round(RADIUS), islandLinks, []);
const islandRouted = islandRoads(map, islandLinks, [], capabilityPlates(map));
const [opened] = sceneParts(surveys, titles);
const level = microscope(plan, surveys).levels["a"]!;

const crossings = partCrossings(map, islandRouted, "a", opened!.lanes, []);
const region = regionOf(map, map.territories.findIndex((t) => t.capability === "a"));
const layout = nestedLayout(region, opened!.shares, opened!.links, crossings, keptPartSeeds(STORY, "a")) as NestedLayout;
const innerAsk = {
  map: layout.map,
  links: [...opened!.links, ...crossings.flatMap((crossing) => crossing.links.map((key) => { const [from, to] = key.split("->") as [string, string]; return { from, to }; }))],
  docks: crossings.map((crossing) => ({ local: { x: crossing.local.x - layout.centre.x, z: crossing.local.z - layout.centre.z }, links: crossing.links })),
  names: capabilityPlates(layout.map),
};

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

function drawn(fromLevel = level) {
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(fromLevel);
  return host;
}

function wrapped(host: HTMLElement) {
  const coast = host.querySelector(".scope-coast");
  assert.ok(coast !== null, "the microscope draws a coast");
  assert.equal(coast.tagName.toLowerCase(), "path", "the coast is a traced outline, not a circle");
  const path = subpaths(coast.getAttribute("d"));
  const outline = region.flat();
  const [there, here] = [box(path.flat()), box(outline)];
  const side = Math.max(there.x1 - there.x0, there.z1 - there.z0);
  const k = (there.x1 - there.x0) / (here.x1 - here.x0);
  assert.ok(Math.abs((there.z1 - there.z0) / (here.z1 - here.z0) / k - 1) < 0.01, "the outline keeps the territory's proportions");
  const tolerance = side * 0.004 + 0.1;
  const place = (p: Point): Point => ({ x: there.x0 + (p.x - here.x0) * k, z: there.z0 + (p.z - here.z0) * k });
  const inLayout = (p: Point): Point => place({ x: p.x + layout.centre.x, z: p.z + layout.centre.z });
  return { path, outline, place, inLayout, tolerance };
}

test("4.55 · a capability the map can open is drawn on the land the map draws for it: its coast is the territory's outline, not a round land", () => {
  assert.ok(crossings.length > 0 && level.gates.length > 0 && region.length >= 1, "the fixture opens capability a with roads crossing its border");
  publishIsland(STORY, { map, roads: islandRouted, docks: [], parts: [opened!] });
  const host = drawn();
  assert.ok(host.querySelector("circle.scope-coast") === null, "no circle coast");
  const { path, outline, place, tolerance } = wrapped(host);
  assert.equal(path.flat().length, outline.length, "one vertex for each vertex of the territory's outline");
  const here = box(outline);
  assert.ok(Math.abs((here.x1 - here.x0) / (here.z1 - here.z0) - 1) > 0.03, "the territory is not itself round, so a circle cannot pass");
  for (const p of outline) assert.ok(path.flat().some((q) => far(q, place(p)) < tolerance), `the outline's corner ${p.x.toFixed(1)},${p.z.toFixed(1)} is on the coast`);
});

test("4.55 · a capability the map can open has the parts' territories the opened map lays out inside its coast, one territory per part, cell for cell", () => {
  publishIsland(STORY, { map, roads: islandRouted, docks: [], parts: [opened!] });
  const host = drawn();
  const { inLayout, tolerance } = wrapped(host);
  const children = [...host.querySelectorAll("[data-scope-child]")].map((child) => child.getAttribute("data-scope-child")).sort();
  assert.deepEqual(children, opened!.shares.map(({ capability }) => capability).sort(), "a territory for each part");
  for (const { capability } of opened!.shares) {
    const t = layout.map.territories.findIndex((each) => each.capability === capability);
    const expected = layout.map.cells.filter((cell) => cell.territory === t).map(({ polygon }) => polygon.map(inLayout));
    const found = subpaths(host.querySelector(`[data-scope-child="${capability}"]`)?.getAttribute("d"));
    assert.equal(found.length, expected.length, `${capability} has the opened map's cells`);
    for (const cell of expected) {
      const [near] = found.filter((each) => far(centroid(each), centroid(cell)) < tolerance);
      assert.ok(near !== undefined && near.length === cell.length, `${capability} has the cell at ${centroid(cell).x.toFixed(1)},${centroid(cell).z.toFixed(1)}`);
    }
  }
});

test("4.55 · a capability the map can open draws its roads as the map routes them and no straight line joining two parts; none until they are routed", () => {
  const stand = { map, roads: islandRouted, docks: [], parts: [opened!] };
  publishIsland(STORY, stand);
  assert.equal(subpaths(drawn().querySelector(".scope-roads")?.getAttribute("d")).length, 0, "no road is drawn before the map has routed them, and no straight one in its place");

  const reachable = islandRoads(innerAsk.map, innerAsk.links, innerAsk.docks, innerAsk.names);
  assert.ok(reachable.segments.length > 0, "the opened map's inner roads have segments");
  publishIsland(STORY, stand);
  const host = drawn();
  const { inLayout, tolerance } = wrapped(host);
  const found = subpaths(host.querySelector(".scope-roads")?.getAttribute("d"));
  assert.equal(found.length, reachable.segments.length, "a road for each routed segment and no other");
  for (const segment of reachable.segments) {
    const expected = segment.pts.map(inLayout);
    assert.ok(found.some((each) => each.length === expected.length && each.every((p, k) => far(p, expected[k]!) < tolerance)), `the routed segment of ${segment.links.join(" ")} is drawn`);
  }
});

test("4.55 · a capability the map can open has its gates on the land's edge, the coast the map's territory outline draws", () => {
  publishIsland(STORY, { map, roads: islandRouted, docks: [], parts: [opened!] });
  const host = drawn();
  const { path, tolerance } = wrapped(host);
  const posts = [...host.querySelectorAll(".scope-gate")].map((gate) => gate.getAttribute("data-scope-post")!);
  assert.deepEqual([...host.querySelectorAll(".scope-gate")].map((gate) => gate.getAttribute("data-scope-gate")).sort(), level.gates.map(({ name }) => name).sort(), "a gate for each neighbour");
  for (const post of posts) {
    const [at] = subpaths(`M${post}`).flat();
    const onEdge = path.some((ring) => ring.some((p, k) => toSegment(at!, p, ring[(k + 1) % ring.length]!) < tolerance * 1.5));
    assert.ok(onEdge, `the gate post ${post} sits on the coast`);
  }
});
