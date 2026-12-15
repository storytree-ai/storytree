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

const STORY = "crowdedroot";
const RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const SIDES = 96;
const rim = (angle: number): Point => {
  const r = RADIUS * (1 + 0.18 * Math.cos(3 * angle));
  return { x: 1.4 * r * Math.cos(angle), z: 0.85 * r * Math.sin(angle) };
};
const coast: Coast = [Array.from({ length: SIDES }, (_, i) => rim((2 * Math.PI * i) / SIDES))];
const beyond = (degrees: number): Point => { const p = rim((degrees * Math.PI) / 180); return { x: p.x * 1.04, z: p.z * 1.04 }; };

const caps = ["a", "b", "c", "d", "e"];
const neighbours = ["n1", "n2", "n3", "n4", "n5", "n6"];
const reach = (story: string, from: string, to: string) => ({ story, from, to, typeOnly: false, files: [{ from: `src/${from}.ts`, to: `src/${to}.ts`, typeOnly: false }] });
const surveys: Record<string, ScopeSurvey> = {
  [STORY]: {
    files: caps.map((id, i) => ({ path: `src/${id}.ts`, lines: 900 - 150 * i, capability: id })),
    edges: [reach(STORY, "d", "a"), reach(STORY, "a", "c"), reach(STORY, "e", "d"), reach(STORY, "e", "b")],
  },
  ...Object.fromEntries(neighbours.map((n, i) => [n, { files: [], edges: [reach(STORY, `x${n}`, caps[i % caps.length]!)] } as ScopeSurvey])),
};
const names = new Map<string, string>([[STORY, "Crowded root"], ...caps.map((id) => [id, `The ${id}`] as [string, string]), ...neighbours.map((n, i) => [n, `Neighbouring story number ${i + 1} with a long name`] as [string, string])]);
const plan = {
  story: STORY, title: "Crowded root",
  capabilities: caps.map((id) => ({ id, title: `The ${id}`, status: "healthy" as const })),
  edges: [{ from: "d", to: "a" }, { from: "a", to: "c" }, { from: "e", to: "d" }, { from: "e", to: "b" }],
  names,
};
const level = microscope(plan, surveys).levels[STORY]!;

const shares = [...caps.map((id, i) => ({ capability: id, title: `The ${id}`, lines: 900 - 150 * i })), { lines: 150 }];
const islandLinks: Link[] = [{ from: "d", to: "a" }, { from: "a", to: "c" }, { from: "e", to: "d" }, { from: "e", to: "b" }];
const dockedAt = (degrees: number[]): LinkDock[] => {
  const crowd = neighbours.map((n, i) => `${n}->${caps[i % caps.length]}`);
  return degrees.map((d, k) => ({ local: beyond(d), links: crowd.filter((_, i) => i % degrees.length === k) }));
};

const LETTER = 0.6 * 6.5, LINE = 6.5;
const boxOf = (text: Element) => {
  const x = Number(text.getAttribute("x")), y = Number(text.getAttribute("y")), anchor = text.getAttribute("text-anchor");
  const shown = text.childNodes[0]!.textContent!.length * LETTER;
  const left = anchor === "end" ? x - shown : anchor === "middle" ? x - shown / 2 : x;
  return { left, right: left + shown, top: y - LINE, bottom: y };
};

function crowded(degrees: number[]) {
  const docks = dockedAt(degrees), map = linkLayout(shares, coast, islandLinks, docks);
  publishIsland(STORY, { map, roads: islandRoads(map, islandLinks, docks, capabilityPlates(map)), docks, parts: [] });
  const host = new Window().document.createElement("div") as unknown as HTMLElement;
  host.innerHTML = scopeDrawing(level);
  return host;
}

function assertApart(host: HTMLElement) {
  assert.equal(level.gates.length, neighbours.length, "the fixture's story has a gate for each of six neighbours");
  const gates = [...host.querySelectorAll(".scope-gate")];
  assert.equal(gates.length, neighbours.length, "every gate is drawn");
  const titles = gates.map((gate) => gate.querySelector("text title")?.textContent).sort();
  assert.deepEqual(titles, level.gates.map(({ name }) => name).sort(), "each gate keeps its full name in its title");
  const boxes = gates.map((gate) => ({ gate: gate.getAttribute("data-scope-gate"), ...boxOf(gate.querySelector("text")!) }));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    const across = Math.min(a.right, b.right) - Math.max(a.left, b.left), down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    assert.ok(across <= 0 || down <= 0, `${a.gate} and ${b.gate} are written over each other (${across.toFixed(1)} across, ${down.toFixed(1)} down)`);
  }
}

test("4.55 · gates whose roads all cross the coast at one dock have their names drawn with no two text boxes overlapping, each gate keeping its full name in its title", () => {
  assertApart(crowded([80]));
});

test("4.55 · gates whose roads cross the coast at two docks a few degrees apart have their names drawn with no two text boxes overlapping, each gate keeping its full name in its title", () => {
  assertApart(crowded([80, 86]));
});
