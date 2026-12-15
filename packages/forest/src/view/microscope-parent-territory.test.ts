import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import { microscope, type ScopeSurvey } from "../drill-down/microscope.js";
import { topId } from "../render/top-parts.js";
import { publishIsland } from "../territories/drawn-islands.js";
import { islandRoads } from "../territories/island-roads.js";
import { linkLayout, LIBRARY_LAND, type Link, type LinkDock } from "../territories/link-layout.js";
import type { Coast, Point } from "../territories/territories.js";
import { scopeDrawing } from "./microscope.js";
import { capabilityPlates } from "./nameplates.js";
import { WORD_FILL } from "./territory-land.js";

const STORY = "nestroot";
const RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const SIDES = 96;
const coast: Coast = [Array.from({ length: SIDES }, (_, i) => {
  const angle = (2 * Math.PI * i) / SIDES, r = RADIUS * (1 + 0.18 * Math.cos(3 * angle));
  return { x: 1.4 * r * Math.cos(angle), z: 0.85 * r * Math.sin(angle) } as Point;
})];

const survey: ScopeSurvey = {
  files: [
    { path: "src/p/p.ts", lines: 400, capability: "p" },
    { path: "src/p1/x.ts", lines: 500, capability: "p1" },
    { path: "src/p2/x.ts", lines: 300, capability: "p2" },
    { path: "src/q/q.ts", lines: 600, capability: "q" },
  ],
  edges: [],
};
const plan = {
  story: STORY, title: "Nest root",
  capabilities: [
    { id: "p", title: "The parent", status: "unhealthy" as const },
    { id: "p1", title: "First child", status: "healthy" as const, parent: "p" },
    { id: "p2", title: "Second child", status: "healthy" as const, parent: "p" },
    { id: "q", title: "The plain one", status: "healthy" as const },
  ],
  edges: [],
  names: new Map([[STORY, "Nest root"], ["p", "The parent"], ["p1", "First child"], ["p2", "Second child"], ["q", "The plain one"]]),
};
const neighbour: ScopeSurvey = { files: [], edges: [{ story: STORY, from: "x1", to: "p1", typeOnly: false, files: [{ from: "src/x1.ts", to: "src/p1/x.ts", typeOnly: false }] }] };
const level = microscope({ ...plan, names: new Map([...plan.names, ["one", "Neighbour one"]]) }, { [STORY]: survey, one: neighbour }).levels[STORY]!;

const shares = [
  { capability: topId(STORY, "p"), title: "The parent", lines: 1200 },
  { capability: "q", title: "The plain one", lines: 600 },
  { lines: 150 },
];

const alone = microscope(plan, { [STORY]: survey }).levels[STORY]!;

function drawn(links: Link[] = [], docks: LinkDock[] = [], shown = level) {
  const map = linkLayout(shares, coast, links, docks);
  publishIsland(STORY, { map, roads: islandRoads(map, links, docks, capabilityPlates(map)), docks, parts: [] });
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(shown);
  return { host, map };
}

test("4.55 · a parent capability whose island territory carries its top: id is drawn at story level as that territory's cells, in its health colour, and opens when clicked", () => {
  assert.deepEqual(level.children.map(({ id }) => id).sort(), ["p", "q"], "the story's level holds the parent and the plain capability, not the nested children");
  assert.deepEqual(level.gates, [{ name: "Neighbour one", reaches: ["p"] }], "the fixture's neighbour reaches the parent through its child");
  const { host, map } = drawn();
  const parent = host.querySelector('[data-scope-child="p"]');
  assert.ok(parent !== null, "the parent has a territory in the drawing");
  const t = map.territories.findIndex(({ capability }) => capability === topId(STORY, "p"));
  const cells = map.cells.filter(({ territory }) => territory === t).length;
  assert.ok(cells > 0, "the fixture's map gives the parent cells");
  assert.equal((parent.getAttribute("d") ?? "").split("M").length - 1, cells, "the parent's path is the island map's cells for its top: territory, one subpath each");
  assert.equal(parent.getAttribute("fill"), WORD_FILL.unhealthy.colour, "the parent is filled in its health colour, not left to the cream coast");
  assert.equal(parent.getAttribute("data-pick-capability"), "p", "the parent's territory is what opens it");
});

test("4.52 · a parent capability whose island territory carries its top: id is named on its land at story level, where its territory's anchor is", () => {
  const { host } = drawn();
  const name = host.querySelector('[data-scope-name="p"]');
  assert.ok(name !== null, "the parent's name is written on its land");
  assert.equal(name.textContent, "The parent");
});

const subpaths = (d: string | null | undefined): Point[] => (d ?? "").split(/[MLZ]/).filter((pair) => pair.trim() !== "").map((pair) => { const [x, z] = pair.trim().split(/[ ,]/).map(Number); return { x: x!, z: z! }; });
const box = (points: readonly Point[]) => ({ x0: Math.min(...points.map((p) => p.x)), x1: Math.max(...points.map((p) => p.x)), z0: Math.min(...points.map((p) => p.z)), z1: Math.max(...points.map((p) => p.z)) });
const nearestOn = (ring: readonly Point[], p: Point): Point => {
  let best = p, least = Infinity;
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length]!, dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const q = { x: a.x + t * dx, z: a.z + t * dz };
    if (Math.hypot(p.x - q.x, p.z - q.z) < least) { least = Math.hypot(p.x - q.x, p.z - q.z); best = q; }
  });
  return best;
};

test("4.55 · a road segment the island routes between a parent's top: id and a plain capability joins them at the parent's plain id: its junction is drawn", () => {
  assert.deepEqual(alone.gates, [], "the level has no gate, so no gate's reach can draw the parent's junction");
  const { host } = drawn([{ from: topId(STORY, "p"), to: "q" }], [], alone);
  assert.ok(host.querySelector(".scope-roads")!.getAttribute("d")!.length > 0, "the island routes a road between the two");
  assert.ok(host.querySelector('[data-scope-junction="q"]') !== null, "the plain capability's junction is drawn");
  assert.ok(host.querySelector('[data-scope-junction="p"]') !== null, "the parent's junction is drawn where the road joins it");
});

test("4.55 · a gate whose dock link names a parent's top: id has its post where that dock's road crosses the coast, not at the gate's fallback place", () => {
  const dock: LinkDock = { local: { x: 0.05 * RADIUS, z: 1.4 * RADIUS }, links: [`x1->${topId(STORY, "p")}`] };
  const { host, map } = drawn([], [dock]);
  const gate = host.querySelector('[data-scope-gate="Neighbour one"]');
  assert.ok(gate !== null, "the neighbour's gate is drawn");
  const [post] = subpaths(`M${gate.getAttribute("data-scope-post")}`);
  const outline = map.coast![0]!, own = box(outline), edge = host.querySelector(".scope-coast")!;
  const there = box(subpaths(edge.getAttribute("d")));
  const k = (there.x1 - there.x0) / (own.x1 - own.x0);
  const place = (p: Point): Point => ({ x: there.x0 + (p.x - own.x0) * k, z: there.z0 + (p.z - own.z0) * k });
  const crossing = place(nearestOn(outline, dock.local));
  const fallback = nearestOn(subpaths(edge.getAttribute("d")), { x: 0, z: -100 });
  assert.ok(Math.hypot(crossing.x - fallback.x, crossing.z - fallback.z) > 30, "the fixture's crossing is well away from the fallback place");
  assert.ok(Math.hypot(post!.x - crossing.x, post!.z - crossing.z) < 0.5, `the gate's post ${post!.x},${post!.z} is at the dock's crossing ${crossing.x},${crossing.z}`);
});
