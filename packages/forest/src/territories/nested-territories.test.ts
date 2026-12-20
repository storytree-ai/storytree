import assert from "node:assert/strict";
import { test } from "node:test";

import { islandRoads } from "./island-roads.js";
import { linkLayout, LIBRARY_LAND, type Link } from "./link-layout.js";
import { keepPartSeeds, keptPartSeeds, nestedLayout, nestedLayoutSteps, partCrossings, regionOf, shelvePartsOn } from "./nested-territories.js";
import type { ArrangementShelf, KeptArrangement } from "./kept-layout.js";
import { type Coast, type Point, type TerritoryMap } from "./territories.js";

const round = (radius: number): Coast => [Array.from({ length: 96 }, (_, i) => ({ x: radius * Math.cos(i * Math.PI / 48), z: radius * Math.sin(i * Math.PI / 48) }))];
const LIBRARY_RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const shares = [
  { capability: "a", title: "1 · Alpha", lines: 900 }, { capability: "b", title: "2 · Beta", lines: 700 }, { capability: "c", title: "3 · Gamma", lines: 500 },
  { capability: "d", title: "4 · Delta", lines: 300 }, { capability: "e", title: "5 · Epsilon", lines: 200 }, { lines: 150 },
];
const links = [{ from: "z1", to: "a" }, { from: "z2", to: "a" }, { from: "z3", to: "b" }, { from: "c", to: "y" },
  { from: "d", to: "a" }, { from: "e", to: "d" }, { from: "e", to: "b" }, { from: "a", to: "c" }];
const docks = [{ local: { x: LIBRARY_RADIUS, z: 0 }, links: ["z1->a", "z2->a", "z3->b"] }, { local: { x: -LIBRARY_RADIUS, z: 0 }, links: ["c->y"] }];
const names = (map: TerritoryMap) => map.territories.flatMap((t, at) => {
  const sites = map.cells.filter((c) => c.territory === at).map((c) => c.site);
  return t.capability === undefined || sites.length === 0 ? [] : [{ capability: t.capability, title: t.title ?? t.capability, x: sites.reduce((s, p) => s + p.x, 0) / sites.length, z: sites.reduce((s, p) => s + p.z, 0) / sites.length }];
});
const island = linkLayout(shares, round(LIBRARY_RADIUS), links, docks);
const roads = islandRoads(island, links, docks, names(island));
const A = island.territories.findIndex((t) => t.capability === "a");
const parts = [{ capability: "p", title: "p", lines: 400 }, { capability: "q", title: "q", lines: 300 }, { capability: "r", title: "r", lines: 150 }, { capability: "a", title: "1 · Alpha", lines: 50 }];
const partLinks: Link[] = [{ from: "p", to: "q" }, { from: "q", to: "r" }];
const lanes = { "d->a": ["p", "r"], "z1->a": ["p"], "z2->a": ["q"], "a->c": ["q"] };
const far = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.z - q.z);

test("11.4 · opening a capability lays its parts out on its land as drawn, and moves nothing on the island", () => {
  const before = JSON.stringify(island);
  nestedLayout(regionOf(island, A), parts, partLinks, partCrossings(island, roads, "a", lanes, docks));
  assert.equal(JSON.stringify(island), before, "the island's layout is as it was");
  const region = regionOf(island, A), crossings = partCrossings(island, roads, "a", lanes, docks);
  nestedLayout(region, parts, partLinks, crossings);
  const again = nestedLayoutSteps(region, parts, partLinks, crossings);
  assert.equal(again.next().done, true, "asked again, it takes no step: laid out once");
});

test("11.4 · a part added or dropped is laid out with the others' kept seeds, so each part kept still grows from its own place", () => {
  const region = regionOf(island, A), crossings = partCrossings(island, roads, "a", lanes, docks);
  const first = nestedLayout(region, parts, partLinks, crossings)!;
  assert.ok(first.seeds !== undefined);
  const holder = (laid: NonNullable<ReturnType<typeof nestedLayout>>, p: Point) => {
    const at = { x: p.x - laid.centre.x, z: p.z - laid.centre.z };
    return laid.map.cells.reduce((best, cell) => (far(cell.site, at) < far(best.site, at) ? cell : best)).territory;
  };
  const added = [{ capability: "o", title: "o", lines: 700 }, ...parts];
  const grown = nestedLayout(region, added, [...partLinks, { from: "o", to: "r" }, { from: "o", to: "a" }], crossings, first.seeds)!;
  for (const part of parts) assert.equal(grown.map.territories[holder(grown, first.seeds[part.capability]!)]?.capability, part.capability, `${part.capability} still holds its kept seed with o added`);
  const dropped = parts.filter((part) => part.capability !== "q");
  const shrunk = nestedLayout(region, dropped, partLinks.filter((l) => l.from !== "q" && l.to !== "q"), crossings, first.seeds)!;
  for (const part of dropped) assert.equal(shrunk.map.territories[holder(shrunk, first.seeds[part.capability]!)]?.capability, part.capability, `${part.capability} still holds its kept seed with q dropped`);
});

test("11.4 · each opened capability's part seeds are kept on the page's storage, merged, so a later run and a part dropped and back keep their places", () => {
  const stored = new Map<string, KeptArrangement>();
  const shelf: ArrangementShelf = { read: (key) => stored.get(key), write: (key, kept) => { stored.set(key, kept); } };
  shelvePartsOn(shelf);
  keepPartSeeds("s", "a", { p: { x: 1, z: 2 }, q: { x: 3, z: 4 } });
  keepPartSeeds("s", "a", { p: { x: 5, z: 6 } });
  shelvePartsOn(shelf);
  assert.deepEqual(keptPartSeeds("s", "a"), { p: { x: 5, z: 6 }, q: { x: 3, z: 4 } }, "a later run reads them back, q's kept while it was not laid out");
  assert.equal(keptPartSeeds("s", "b"), undefined, "another capability's are its own");
  shelvePartsOn(undefined);
});
