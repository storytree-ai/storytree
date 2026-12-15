import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import { waitUntil } from "@storytree/test-waits";

import type { StorySurvey } from "@storytree/library";

import { microscope } from "../drill-down/microscope.js";
import { publishIsland } from "../territories/drawn-islands.js";
import { islandRoads, shelveRoadsOn } from "../territories/island-roads.js";
import { linkLayout, LIBRARY_LAND, type Link } from "../territories/link-layout.js";
import { regionOf } from "../territories/nested-territories.js";
import type { Coast, Point } from "../territories/territories.js";
import { panelScope, scopeDrawing, scopeSection } from "./microscope.js";
import { capabilityPlates } from "./nameplates.js";

const RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const round = (radius: number): Coast => [Array.from({ length: 96 }, (_, i) => ({ x: radius * Math.cos(i * Math.PI / 48), z: radius * Math.sin(i * Math.PI / 48) }))];

const names = ["f", "g", "h"];
const surveyOf = (story: string): StorySurvey => ({
  files: [
    { path: "src/f/big.ts", lines: 800, capability: "f" },
    { path: "src/f/mid.ts", lines: 200, capability: "f" },
    { path: "src/f/small.ts", lines: 100, capability: "f" },
    { path: "src/g.ts", lines: 500, capability: "g" },
    { path: "src/h.ts", lines: 400, capability: "h" },
  ],
  imports: [{ from: "src/f/big.ts", to: "src/f/mid.ts" }, { from: "src/f/mid.ts", to: "src/f/small.ts" }],
  edges: [
    { story, from: "g", to: "f", typeOnly: false, files: [{ from: "src/g.ts", to: "src/f/big.ts", typeOnly: false }] },
    { story, from: "f", to: "h", typeOnly: false, files: [{ from: "src/f/small.ts", to: "src/h.ts", typeOnly: false }] },
  ],
  parts: { capabilities: {}, clashes: [] },
});
const planOf = (story: string) => ({
  story, title: `Story ${story}`,
  capabilities: names.map((id) => ({ id, title: `The ${id}`, status: "healthy" as const })),
  edges: [{ from: "g", to: "f" }, { from: "f", to: "h" }],
  names: new Map([[story, `Story ${story}`], ...names.map((id) => [id, `The ${id}`] as const)]),
});

const shares = [{ capability: "f", title: "The f", lines: 1100 }, { capability: "g", title: "The g", lines: 500 }, { capability: "h", title: "The h", lines: 400 }, { lines: 100 }];
const links: Link[] = [{ from: "g", to: "f" }, { from: "f", to: "h" }];

let counter = 0;
function fixture() {
  const story = `flat${counter++}`;
  const map = linkLayout(shares, round(RADIUS), links, []);
  const roads = islandRoads(map, links, [], capabilityPlates(map));
  const region = regionOf(map, map.territories.findIndex((t) => t.capability === "f"));
  const surveys = { [story]: surveyOf(story) };
  const scope = microscope(planOf(story), surveys);
  const level = scope.levels["f"]!;
  const island = { map, roads, docks: [], parts: [] };
  return { story, map, region, scope, level, island };
}

const subpaths = (d: string | null | undefined): Point[][] => (d ?? "").split(/(?=M)/).filter((part) => part.trim() !== "").map((part) => part.split(/[MLZ]/).filter((pair) => pair.trim() !== "").map((pair) => { const [x, z] = pair.trim().split(/[ ,]/).map(Number); return { x: x!, z: z! }; }));
const box = (points: readonly Point[]) => {
  const xs = points.map((p) => p.x), zs = points.map((p) => p.z);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
};
const far = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.z - q.z);
const area = (ring: readonly Point[]) => Math.abs(ring.reduce((sum, p, k) => { const q = ring[(k + 1) % ring.length]!; return sum + p.x * q.z - q.x * p.z; }, 0)) / 2;
const toSegment = (p: Point, a: Point, b: Point) => {
  const dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
};

function drawn(level: ReturnType<typeof fixture>["level"]) {
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(level);
  return host;
}

function coastOf(host: HTMLElement, region: Coast) {
  const coast = host.querySelector(".scope-coast");
  assert.ok(coast !== null, "the microscope draws a coast");
  assert.equal(coast.tagName.toLowerCase(), "path", "the coast is a traced outline, not a circle");
  const path = subpaths(coast.getAttribute("d"));
  const [there, here] = [box(path.flat()), box(region.flat())];
  const k = (there.x1 - there.x0) / (here.x1 - here.x0);
  return { path, there, here, k, place: (p: Point): Point => ({ x: there.x0 + (p.x - here.x0) * k, z: there.z0 + (p.z - here.z0) * k }) };
}

test("4.55 · a flat capability on a drawn island is drawn on its territory's outline from the island map, a traced coast and no circle", () => {
  const { story, region, level, island } = fixture();
  assert.ok(level.children.length === 3 && level.children.every(({ opens }) => opens === undefined), "the fixture's capability is flat: its children are its three files");
  publishIsland(story, island);
  const host = drawn(level);
  assert.ok(host.querySelector("circle.scope-coast") === null, "no circle coast");
  const { path, there, here, k, place } = coastOf(host, region);
  assert.equal(path.flat().length, region.flat().length, "one vertex for each vertex of the territory's outline");
  assert.ok(Math.abs((here.x1 - here.x0) / (here.z1 - here.z0) - 1) > 0.03, "the territory is not itself round, so a circle cannot pass");
  assert.ok(Math.abs((there.z1 - there.z0) / (here.z1 - here.z0) / k - 1) < 0.01, "the outline keeps the territory's proportions");
  for (const p of region.flat()) assert.ok(path.flat().some((q) => far(q, place(p)) < 0.5), `the outline's corner ${p.x.toFixed(1)},${p.z.toFixed(1)} is on the coast`);
});

test("4.55 · a flat capability on a drawn island has one territory per file inside its coast, each file's share following its lines of code", () => {
  const { story, region, level, island } = fixture();
  publishIsland(story, island);
  const host = drawn(level);
  const { path } = coastOf(host, region);
  const found = [...host.querySelectorAll("[data-scope-child]")];
  assert.deepEqual(found.map((child) => child.getAttribute("data-scope-child")).sort(), level.children.map(({ id }) => id).sort(), "a territory for each file");
  const landOf = (id: string) => subpaths(host.querySelector(`[data-scope-child="${id}"]`)?.getAttribute("d")).reduce((sum, ring) => sum + area(ring), 0);
  const [big, mid, small] = ["big", "mid", "small"].map((name) => landOf(`src/f/${name}.ts`));
  assert.ok(Math.abs((big! + mid! + small!) / path.reduce((sum, ring) => sum + area(ring), 0) - 1) < 0.05, "the files' land fills the territory's outline");
  assert.ok(small! > 0, "the smallest file has land");
  assert.ok(big! > mid! && mid! > small!, "the land is ordered as the files' lines are");
  assert.ok(big! / small! > 4, `the 800-line file has clearly more land than the 100-line file (${big! / small!} times)`);
});

test("4.55 · a flat capability on a drawn island draws no road before the map has routed them and, once routed, only routed roads: never a straight line from a gate post to a file's anchor", async () => {
  shelveRoadsOn(undefined);
  const { story, scope, level, island } = fixture();
  publishIsland(story, island);
  assert.equal(subpaths(drawn(level).querySelector(".scope-roads")?.getAttribute("d")).length, 0, "no road drawn before routing, and no straight one in its place");

  const host = new Window().document.createElement("aside") as unknown as HTMLElement;
  host.ownerDocument.body.appendChild(host as never);
  host.innerHTML = scopeSection(scope, "f");
  panelScope().draw(host);
  const section = () => host.querySelector<HTMLElement>(".panel-microscope")!;
  await waitUntil(() => section().querySelector("[data-scope-pending]") === null && (section().querySelector(".scope-roads")?.getAttribute("d") ?? "") !== "", 10_000, "the flat capability's roads routed and drawn on the panel");
  const roads = subpaths(section().querySelector(".scope-roads")?.getAttribute("d"));
  const posts = [...section().querySelectorAll(".scope-gate")].map((gate) => subpaths(`M${gate.getAttribute("data-scope-post")}`).flat()[0]!);
  const anchors = [...section().querySelectorAll("[data-scope-junction]")].map((junction) => ({ x: Number(junction.getAttribute("cx")), z: Number(junction.getAttribute("cy")) }));
  assert.ok(roads.length > 0, "roads are drawn once routed");
  assert.ok(posts.length === level.gates.length && anchors.length > 0, "the gates and the files' anchors are drawn");
  for (const road of roads) {
    const straight = road.length === 2 && posts.some((post) => far(post, road[0]!) < 0.2 || far(post, road[1]!) < 0.2) && anchors.some((anchor) => far(anchor, road[0]!) < 0.2 || far(anchor, road[1]!) < 0.2);
    assert.ok(!straight, "no road is a straight line joining a gate post and a file's anchor");
  }
});

test("4.55 · a flat capability on a drawn island has its gates on its coast, one for each neighbour", () => {
  const { story, region, level, island } = fixture();
  publishIsland(story, island);
  const host = drawn(level);
  const { path } = coastOf(host, region);
  const gates = [...host.querySelectorAll(".scope-gate")];
  assert.deepEqual(gates.map((gate) => gate.getAttribute("data-scope-gate")).sort(), level.gates.map(({ name }) => name).sort(), "a gate for each neighbour");
  assert.ok(gates.length >= 2, "the fixture's capability has neighbours on both sides");
  for (const gate of gates) {
    const [at] = subpaths(`M${gate.getAttribute("data-scope-post")}`).flat();
    assert.ok(path.some((ring) => ring.some((p, k) => toSegment(at!, p, ring[(k + 1) % ring.length]!) < 0.5)), `the gate post ${gate.getAttribute("data-scope-post")} sits on the coast`);
  }
});

test("4.55 · the same flat capability with no island published is drawn on the round land", () => {
  const { level } = fixture();
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(level);
  assert.ok(host.querySelector("circle.scope-coast") !== null, "a circle coast, as no island is drawn");
  assert.equal(host.querySelectorAll("[data-scope-child]").length, level.children.length, "a territory for each file");
});
