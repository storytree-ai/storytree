import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import type { StorySurvey } from "@storytree/library";

import { microscope } from "../drill-down/microscope.js";
import { sceneParts, type SceneParts } from "../render/scene-parts.js";
import { topId } from "../render/top-parts.js";
import { publishIsland } from "../territories/drawn-islands.js";
import { islandRoads } from "../territories/island-roads.js";
import { linkLayout, LIBRARY_LAND, type LinkDock } from "../territories/link-layout.js";
import type { Coast, Point } from "../territories/territories.js";
import { regionOf } from "../territories/nested-territories.js";
import { scopeDrawing } from "./microscope.js";
import { capabilityPlates } from "./nameplates.js";

const STORY = "plannedparent";
const TOP = topId(STORY, "p");
const RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const SIDES = 96;
const coast: Coast = [Array.from({ length: SIDES }, (_, i) => {
  const angle = (2 * Math.PI * i) / SIDES, r = RADIUS * (1 + 0.18 * Math.cos(3 * angle));
  return { x: 1.4 * r * Math.cos(angle), z: 0.85 * r * Math.sin(angle) } as Point;
})];

const survey: StorySurvey = {
  files: [
    { path: "src/p/p.ts", lines: 400, capability: "p" },
    { path: "src/p/inner/a.ts", lines: 200, capability: "p" },
    { path: "src/p/inner/b.ts", lines: 200, capability: "p" },
    { path: "src/p1/x.ts", lines: 500, capability: "p1" },
    { path: "src/p2/x.ts", lines: 300, capability: "p2" },
  ],
  imports: [],
  edges: [],
  parts: { capabilities: { p: [{ folder: "src/p/inner", entry: "src/p/inner/a.ts", files: ["src/p/inner/a.ts", "src/p/inner/b.ts"], parts: [] }] }, clashes: [] },
};
const neighbour = { files: [], edges: [{ story: STORY, from: "x1", to: "p1", typeOnly: false, files: [{ from: "src/x1.ts", to: "src/p1/x.ts", typeOnly: false }] }] };
const titles = new Map([["p", "The parent"], ["p1", "First child"], ["p2", "Second child"]]);
const plan = {
  story: STORY, title: "Planned parent",
  capabilities: [
    { id: "p", title: "The parent", status: "unhealthy" as const },
    { id: "p1", title: "First child", status: "healthy" as const, parent: "p" },
    { id: "p2", title: "Second child", status: "healthy" as const, parent: "p" },
  ],
  edges: [],
  names: new Map([[STORY, "Planned parent"], ["one", "Neighbour one"], ...titles]),
};
const level = microscope(plan, { [STORY]: survey, one: neighbour as never }).levels["p"]!;

const topPart: SceneParts = {
  story: STORY,
  capability: TOP,
  shares: [{ capability: "src/p/p.ts", title: "p.ts", lines: 400 }, { capability: "src/p/inner/a.ts", title: "a.ts", lines: 200 }, { capability: "src/p/inner/b.ts", title: "b.ts", lines: 200 }, { capability: "p1", title: "First child", lines: 500 }, { capability: "p2", title: "Second child", lines: 300 }],
  links: [],
  lanes: { [`x1->${TOP}`]: ["p1"] },
};
const parts = [...sceneParts({ [STORY]: survey }, titles), topPart];
const dock: LinkDock = { local: { x: 0.05 * RADIUS, z: 1.4 * RADIUS }, links: [`x1->${TOP}`] };

function drawn() {
  const map = linkLayout([{ capability: TOP, title: "The parent", lines: 1600 }, { lines: 150 }], coast, [], [dock]);
  publishIsland(STORY, { map, roads: islandRoads(map, [], [dock], capabilityPlates(map)), docks: [dock], parts });
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(level);
  return { host, map };
}

const numbers = (d: string | null | undefined): Point[] => (d ?? "").split(/[MLZ]/).filter((pair) => pair.trim() !== "").map((pair) => { const [x, z] = pair.trim().split(/[ ,]/).map(Number); return { x: x!, z: z! }; });
const box = (points: readonly Point[]) => ({ w: Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x)), h: Math.max(...points.map((p) => p.z)) - Math.min(...points.map((p) => p.z)) });

test("4.55 · a planned parent opened below story level is drawn inside its top: territory's coast, not the round land circle", () => {
  assert.deepEqual(level.children.filter(({ id }) => id === "p1" || id === "p2").map(({ id }) => id), ["p1", "p2"], "the opened level holds the parent's capability children");
  const { host, map } = drawn();
  const edge = host.querySelector(".scope-coast");
  assert.ok(edge !== null, "the drawing has a coast");
  assert.equal(edge.localName, "path", "the coast is a path following the island's region, not a circle");
  const island = box(regionOf(map, map.territories.findIndex((t) => t.capability === TOP)).flat()), drawnBox = box(numbers(edge.getAttribute("d")));
  assert.ok(Math.abs(drawnBox.w / drawnBox.h - island.w / island.h) < 0.05, `the coast's proportions ${drawnBox.w / drawnBox.h} follow the top: territory's ${island.w / island.h}`);
  assert.ok(host.querySelector("circle.scope-territory") === null, "no round land is drawn");
});

test("4.55 · a gate of a planned parent opened below story level has its road routed from the island's roads, not drawn straight from its post to a child", () => {
  const { host } = drawn();
  const gate = host.querySelector('[data-scope-gate="Neighbour one"]');
  assert.ok(gate !== null, "the neighbour's gate is drawn");
  const post = gate.getAttribute("data-scope-post")!;
  const straight = (host.querySelector(".scope-roads")!.getAttribute("d") ?? "").split("M").filter((run) => run !== "").filter((run) => run.split("L").length === 2);
  assert.deepEqual(straight.filter((run) => run.startsWith(`${post}L`)), [], "no two-point line runs from the gate's post");
});

test("4.55 · a planned parent opened below story level draws each of its capability children in its own land, with cells", () => {
  const { host } = drawn();
  const lands = ["p1", "p2"].map((id) => host.querySelector(`[data-scope-child="${id}"]`));
  for (const [k, land] of lands.entries()) {
    assert.ok(land !== null, `${["p1", "p2"][k]} has a territory`);
    assert.ok((land.getAttribute("d") ?? "").split("M").length - 1 > 0, `${["p1", "p2"][k]}'s territory has cells`);
  }
  assert.notEqual(lands[0]!.getAttribute("d"), lands[1]!.getAttribute("d"), "the two children are in different land");
  const clip = host.querySelector("clipPath#scope-shape path"), coastEdge = host.querySelector(".scope-coast");
  assert.ok(clip !== null && coastEdge !== null, "the drawing clips its land to a shape");
  assert.equal(clip.getAttribute("d"), coastEdge.getAttribute("d"), "the clip is the drawn coast, the top: territory's region");
  const group = host.querySelector('g[clip-path="url(#scope-shape)"]');
  assert.ok(group !== null, "the land sits in the group clipped to the coast");
  assert.deepEqual([...group.querySelectorAll("[data-scope-child]")].map((land) => land.getAttribute("data-scope-child")).filter((id) => id === "p1" || id === "p2"), ["p1", "p2"], "both children's lands sit under the clip, not outside the shape");
});

test("4.55 · a planned parent opened below story level draws each of its own files as its own territory named by its file name, whether loose or in a folder, none named by the parent", () => {
  assert.deepEqual(level.children.filter(({ id }) => id !== "p1" && id !== "p2").map(({ id, title, lines }) => [id, title, lines]).sort(), [["src/p/inner/a.ts", "a.ts", 200], ["src/p/inner/b.ts", "b.ts", 200], ["src/p/p.ts", "p.ts", 400]], "one loose child per own file, none with the parent's id or title");
  const { host } = drawn();
  const own = [...host.querySelectorAll("[data-scope-child]")].filter((land) => !["p1", "p2"].includes(land.getAttribute("data-scope-child")!));
  assert.deepEqual(own.map((land) => land.querySelector("title")!.textContent).sort(), ["a.ts", "b.ts", "p.ts"], "each own file is its own territory titled by its file name");
  const names = [...host.querySelectorAll("[data-scope-name]")].map((name) => name.textContent).filter((name) => name !== "First child" && name !== "Second child");
  assert.deepEqual(names.sort(), ["a.ts", "b.ts", "p.ts"], "each own file is named once, by its file name alone, never by the parent or its folder");
});
