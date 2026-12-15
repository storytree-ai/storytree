import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import { microscope, type ScopeSurvey } from "../drill-down/microscope.js";
import { topId } from "../render/top-parts.js";
import { publishIsland } from "../territories/drawn-islands.js";
import { islandRoads } from "../territories/island-roads.js";
import { linkLayout, LIBRARY_LAND } from "../territories/link-layout.js";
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
const level = microscope(plan, { [STORY]: survey }).levels[STORY]!;

const map = linkLayout([
  { capability: topId(STORY, "p"), title: "The parent", lines: 1200 },
  { capability: "q", title: "The plain one", lines: 600 },
  { lines: 150 },
], coast, [], []);

function drawn() {
  publishIsland(STORY, { map, roads: islandRoads(map, [], [], capabilityPlates(map)), docks: [], parts: [] });
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(level);
  return host;
}

test("4.55 · a parent capability whose island territory carries its top: id is drawn at story level as that territory's cells, in its health colour, and opens when clicked", () => {
  assert.deepEqual(level.children.map(({ id }) => id).sort(), ["p", "q"], "the story's level holds the parent and the plain capability, not the nested children");
  const host = drawn();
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
  const host = drawn();
  const name = host.querySelector('[data-scope-name="p"]');
  assert.ok(name !== null, "the parent's name is written on its land");
  assert.equal(name.textContent, "The parent");
});
