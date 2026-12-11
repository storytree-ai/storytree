import assert from "node:assert/strict";
import { test } from "node:test";
import { Box3, Color, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, PerspectiveCamera, Raycaster, Vector3, type Object3D } from "three";

import { islandRoads } from "../territories/island-roads.js";
import { islandRelief } from "../territories/island-relief.js";
import { linkLayout, LIBRARY_LAND } from "../territories/link-layout.js";
import type { Coast, Point } from "../territories/territories.js";
import { capabilityPlates } from "./nameplates.js";
import { presentTerritories } from "./globe-surfaces.js";
import { gateOf, islandRoadMarks, landFill, LIT, PORTAL, ringGate, ROAD, WALL_SHADE } from "./island-roads.js";
import { openWorkLayer, openWorkMarks, RING_PX, sizeOpenWork } from "./open-work.js";
import { answerFeedbackPicks, FEEDBACK_PICK_EVENT, feedbackPick, gateAfterSelection, pickClick } from "./planet-navigation.js";
import { territoryLand } from "./territory-land.js";

const R = Math.sqrt(LIBRARY_LAND / Math.PI);
const coast: Coast = [Array.from({ length: 96 }, (_, i) => ({ x: R * Math.cos(i * Math.PI / 48), z: R * Math.sin(i * Math.PI / 48) }))];
const shares = [{ capability: "a", title: "1 · Alpha", lines: 900 }, { capability: "b", title: "2 · Beta", lines: 700 }, { capability: "c", title: "3 · Gamma", lines: 500 }, { capability: "d", title: "4 · Delta", lines: 300 }];
const links = [{ from: "z1", to: "a" }, { from: "z2", to: "b" }, { from: "c", to: "a" }, { from: "d", to: "c" }];
const docks = [{ local: { x: R, z: 0 }, links: ["z1->a", "z2->b"] }];
const map = linkLayout(shares, coast, links, docks);
const roads = islandRoads(map, links, docks, capabilityPlates(map));
const sixShares = ["a", "b", "c", "d", "e", "f"].map((capability, i) => ({ capability, title: `${i + 1} · ${capability.toUpperCase()}`, lines: 900 - 120 * i }));
const sixLinks = [{ from: "z1", to: "a" }, { from: "z2", to: "b" }, { from: "a", to: "b" }, { from: "c", to: "a" }, { from: "b", to: "e" }, { from: "a", to: "f" },
  { from: "e", to: "c" }, { from: "b", to: "a" }, { from: "c", to: "e" }];
const sixMap = linkLayout(sixShares, coast, sixLinks, docks);
const flat = (p: Point) => new Vector3(p.x, 0, p.z);
const toSegment = (p: Point, a: Point, b: Point) => {
  const dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
};

test("3.77 the selected island's borders are quietened and cut open at every gate and every stretch of open road; any other island's are whole", () => {
  assert.ok(roads.gates.length > 0);
  const ground = (lines: LineSegments) => { const g = lines.userData.ground as number[]; return Array.from({ length: g.length / 4 }, (_, i) => [{ x: g[4 * i]!, z: g[4 * i + 1]! }, { x: g[4 * i + 2]!, z: g[4 * i + 3]! }] as const); };
  const sixRoads = islandRoads(sixMap, sixLinks, docks, capabilityPlates(sixMap));
  assert.ok(sixRoads.passes.length > 0, "open road to cut");
  for (const [island, routed] of [[map, roads], [sixMap, sixRoads]] as const) {
    const whole = territoryLand(island, flat, coast).getObjectByName("territory-borders") as LineSegments;
    const cut = territoryLand(island, flat, coast, new Map(), routed).getObjectByName("territory-borders") as LineSegments;
    const openings = [...routed.gates, ...routed.passes], wholeEnds = ground(whole).flat();
    for (const opening of openings) {
      assert.ok(ground(whole).some(([a, b]) => toSegment(opening.at, a, b) < 1e-6), "it stands on a border");
      for (const [a, b] of ground(cut)) assert.ok(toSegment(opening.at, a, b) > opening.opening / 2 - 1e-6, "no border line across its opening");
    }
    for (const end of ground(cut).flat()) if (!wholeEnds.some((p) => Math.hypot(p.x - end.x, p.z - end.z) < 1e-9)) {
      assert.ok(openings.some((o) => Math.abs(Math.hypot(o.at.x - end.x, o.at.z - end.z) - o.opening / 2) < 1e-6), "a border line stops at the edge of an opening");
    }
    assert.ok((cut.material as LineBasicMaterial).opacity < (whole.material as LineBasicMaterial).opacity, "quieter under the roads");
  }
});

test("3.77 each road is a sandy ribbon as wide as the links it carries, its sand mixed into the land under it, with a post either side of every gate", () => {
  const land = territoryLand(map, flat, coast, new Map(), roads);
  const marks = islandRoadMarks(roads, flat, landFill(map, land), islandRelief(map, roads));
  const ribbons = marks.children.filter((o) => o.name.startsWith("road:")) as Mesh[];
  assert.equal(ribbons.length, roads.segments.length);
  ribbons.forEach((ribbon, i) => {
    const at = ribbon.geometry.getAttribute("position"), colour = ribbon.geometry.getAttribute("color");
    assert.ok(Math.abs(Math.hypot(at.getX(1) - at.getX(0), at.getZ(1) - at.getZ(0)) - roads.segments[i]!.width) < 1e-4, "its width");
    const shown = new Color(colour.getX(0), colour.getY(0), colour.getZ(0)), sand = new Color(ROAD.colour);
    assert.ok(Math.abs(shown.r - sand.r) < 0.25 && Math.abs(shown.g - sand.g) < 0.25 && !shown.equals(sand), "sand mixed into the land");
  });
  const discs = marks.children.filter((o) => o.name.startsWith("road-junction:")) as Mesh[];
  assert.ok(roads.junctions.length > 0 && discs.length === roads.junctions.length, "a disc at each junction");
  discs.forEach((disc, i) => {
    const { at, width } = roads.junctions[i]!, rim = disc.geometry.getAttribute("position");
    assert.ok(Math.abs(Math.hypot(rim.getX(1) - at.x, rim.getZ(1) - at.z) - width / 2) < 1e-4, "as wide as the widest road meeting there");
    assert.ok(roads.segments.some((s) => s.width >= width - 1e-9 && s.pts.some((p) => Math.hypot(p.x - at.x, p.z - at.z) < 1e-6)));
    const colour = (disc.material as MeshBasicMaterial).color, sand = new Color(ROAD.colour);
    assert.ok(Math.abs(colour.r - sand.r) < 0.25 && !colour.equals(sand), "the road's sand mixed into the land");
  });
  assert.equal(marks.children.filter((o) => o.name.startsWith("gate-post:")).length, roads.gates.length * 2, "a post either side of every gate");
  assert.equal(marks.children.filter((o) => o.name.startsWith("gate-face:")).length, roads.gates.length * 2, "each with its paper face");
});

test("3.77 a gate where a tunnel's road comes up into the territory it calls has no posts: the portal stands for it, and every other gate keeps its two (Mick, 2026-11-06)", () => {
  const tunnelled = islandRoads(sixMap, sixLinks, docks, capabilityPlates(sixMap)), relief = islandRelief(sixMap, tunnelled);
  const drawn = islandRoadMarks(tunnelled, flat, landFill(sixMap, territoryLand(sixMap, flat, coast, new Map(), tunnelled)), relief);
  const atMouth = (g: { at: Point }) => tunnelled.portals.some((p) => Math.hypot(p.border.x - g.at.x, p.border.z - g.at.z) < 1e-6);
  assert.ok(tunnelled.gates.some(atMouth), "b's road comes out of its tunnel by its own gate into e");
  assert.ok(tunnelled.gates.some((g) => !atMouth(g)), "and the island has gates on open land too");
  tunnelled.gates.forEach((g, i) => {
    const posts = [-1, 1].filter((sign) => drawn.getObjectByName(`gate-post:${i}:${sign}`) !== undefined).length;
    assert.equal(posts, atMouth(g) ? 0 : 2, atMouth(g) ? "no posts beside a tunnel's mouth" : "a post either side of any other gate");
  });
  tunnelled.portals.forEach((_, i) => assert.ok(drawn.getObjectByName(`tunnel-portal:${i}`), "every portal still drawn"));
});

test("3.77 the selected island's roads show and hide with its territories", () => {
  const land = territoryLand(map, flat, coast, new Map(), roads);
  const marks = islandRoadMarks(roads, flat, landFill(map, land), islandRelief(map, roads));
  land.add(marks);
  presentTerritories(land, false);
  assert.equal(marks.visible, false, "hidden with the territories");
  presentTerritories(land, "plain");
  assert.equal(marks.visible, true);
  presentTerritories(land, "health");
  assert.equal(marks.visible, true);
});

test("3.79 · no settlement symbol is drawn: each territory's roads meet at a junction where they end, a small plaza of the road's sand standing a low step above them, wider than its widest road and smaller than the symbol was (ADR-1339 D2)", () => {
  const land = territoryLand(map, flat, coast, new Map(), roads);
  const relief = islandRelief(map, roads);
  const marks = islandRoadMarks(roads, flat, landFill(map, land), relief);
  const symbols: string[] = [];
  marks.traverse((o) => { if (o.name.startsWith("settlement")) symbols.push(o.name); });
  assert.deepEqual(symbols, [], "no settlement symbol");
  assert.ok(roads.settlements.size > 0);
  const sand = new Color(ROAD.colour), light = (c: Color) => c.r + c.g + c.b;
  for (const [capability, { at, size }] of roads.settlements) {
    const ending = roads.segments.filter((s) => [s.pts[0]!, s.pts.at(-1)!].some((p) => Math.hypot(p.x - at.x, p.z - at.z) < 1e-6));
    const junction = marks.getObjectByName(`territory-junction:${capability}`) as Mesh | undefined;
    if (ending.length === 0) { assert.equal(junction, undefined, `${capability}: no road ends there, so no junction`); continue; }
    assert.ok(junction, `${capability}: its roads meet at a junction`);
    const p = junction.geometry.getAttribute("position"), c = junction.geometry.getAttribute("color");
    const ground = relief.raise(at);
    let reach = 0, topReach = 0, high = -Infinity;
    const lit: Color[] = [], away: Color[] = [];
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k) - at.x, z = p.getZ(k) - at.z, d = Math.hypot(x, z), raised = p.getY(k) - relief.raise({ x: p.getX(k), z: p.getZ(k) });
      reach = Math.max(reach, d);
      assert.ok(p.getY(k) > 0, "on the land");
      high = Math.max(high, p.getY(k));
      if (raised > relief.scale * 0.1) topReach = Math.max(topReach, d);
      const toward = d > 0 ? (x * -Math.SQRT1_2 + z * -Math.SQRT1_2) / d : 0, colour = new Color(c.getX(k), c.getY(k), c.getZ(k));
      if (raised < 1e-6 && toward > 0.9) lit.push(colour);
      if (raised < 1e-6 && toward < -0.9) away.push(colour);
    }
    const widest = Math.max(...ending.map((s) => s.width));
    assert.ok(reach > widest / 2 * 1.2, `${capability}: wider than its widest road (${reach.toFixed(2)} round, road ${widest.toFixed(2)} wide)`);
    assert.ok(reach < size / 2, `${capability}: smaller than the symbol was, ${size.toFixed(2)} across`);
    assert.ok(high - ground > relief.scale * 0.1, `${capability}: its top stands above the land it is on`);
    assert.ok(topReach > widest / 2 && topReach < reach, `${capability}: its top takes the roads and is narrower than its foot, so its step slopes up`);
    assert.ok(lit.length > 0 && away.length > 0 && Math.min(...lit.map(light)) > Math.max(...away.map(light)), `${capability}: its step is lit toward the light and shaded away from it`);
    const top = new Color(c.getX(c.count - 1), c.getY(c.count - 1), c.getZ(c.count - 1));
    assert.ok(Math.abs(top.r - sand.r) + Math.abs(top.g - sand.g) + Math.abs(top.b - sand.b) < 0.6, "its top in the road's sand");
    assert.ok(junction.renderOrder >= (marks.getObjectByName("road:0") as Mesh).renderOrder && junction.renderOrder < 3.5, "drawn after the roads, as part of them, before the gates' shadows");
  }
});

test("3.88 · a gate picks the pair of capabilities whose territories it joins, whichever way their links run", () => {
  const land = territoryLand(map, flat, coast, new Map(), roads);
  const marks = islandRoadMarks(roads, flat, landFill(map, land), islandRelief(map, roads));
  roads.gates.forEach((g, i) => assert.deepEqual(gateOf(marks.getObjectByName(`gate-post:${i}:1`)!), { gate: i, between: g.between }, "every gate picks itself and its two sides"));
  const sideAt = (m: typeof map, p: Point) => { const cell = m.cells.reduce((b, c) => (Math.hypot(c.site.x - p.x, c.site.z - p.z) < Math.hypot(b.site.x - p.x, b.site.z - p.z) ? c : b)); return cell.territory < 0 ? "open" : m.territories[cell.territory]!.capability!; };
  const sides = (m: typeof map, g: (typeof roads.gates)[number]) => [-1, 1].map((k) => sideAt(m, { x: g.at.x - g.along.z * k * 0.8, z: g.at.z + g.along.x * k * 0.8 })).sort();
  roads.gates.forEach((g) => assert.deepEqual(g.between, sides(map, g), "a gate joins the two territories either side of it"));
  const into = (link: string) => roads.gates.find((g) => g.entrances.includes(link))!;
  assert.deepEqual(into("d->c").between, ["c", "d"], "d depends on c: the gate joins c and d");
  assert.deepEqual(into("c->a").between, ["a", "c"], "c depends on a: the gate joins a and c");
  const through = [...links, { from: "d", to: "a" }], laid = linkLayout(shares, coast, through, docks), more = islandRoads(laid, through, docks, capabilityPlates(laid));
  const shared = more.gates.findIndex((g) => g.entrances.length > 1);
  assert.deepEqual(more.gates[shared]!.entrances, ["c->a", "d->a"], "two links' gates together shared");
  const posts = islandRoadMarks(more, flat, landFill(laid, territoryLand(laid, flat, coast, new Map(), more)), islandRelief(laid, more));
  assert.deepEqual(more.gates[shared]!.between, sides(laid, more.gates[shared]!));
  assert.deepEqual(gateOf(posts.getObjectByName(`gate-post:${shared}:-1`)!), { gate: shared, between: more.gates[shared]!.between }, "a gate two links enter by picks the pair it joins");
});

test("3.88 · a picked gate is ringed: one hollow gold ring round its posts, its line one width on screen at any zoom; none picked puts it out", () => {
  const relief = islandRelief(map, roads);
  const marks = islandRoadMarks(roads, flat, landFill(map, territoryLand(map, flat, coast, new Map(), roads)), relief);
  const rings = () => marks.getObjectByName("gate-ring")!.children.map((o) => o.name);
  assert.deepEqual(rings(), [], "no ring until a gate is picked");
  const i = roads.gates.findIndex((g) => g.entrances.includes("d->c")), gate = roads.gates[i]!;
  ringGate(marks, roads, { gate: i, between: gate.between }, 2);
  assert.deepEqual(rings(), [`gate-ring:${i}`], "the picked gate's ring alone");
  const ring = marks.getObjectByName(`gate-ring:${i}`) as Mesh;
  assert.equal(`#${(ring.material as MeshBasicMaterial).color.getHexString()}`, LIT.gold, "in the pick's gold");
  const spread = (m: Mesh) => { const a = m.geometry.getAttribute("position"); return Array.from({ length: a.count }, (_, k) => Math.hypot(a.getX(k) - gate.at.x, a.getZ(k) - gate.at.z)); };
  const posts = [-1, 1].flatMap((sign) => spread(marks.getObjectByName(`gate-post:${i}:${sign}`) as Mesh));
  const width = (m: Mesh) => Math.max(...spread(m)) - Math.min(...spread(m));
  assert.ok(Math.min(...spread(ring)) > Math.max(...posts), "round the gate's posts, clear of them");
  assert.ok(Math.abs(width(ring) - RING_PX / 2) < 1e-3, "hollow: a line RING_PX wide on screen at zoom 2");
  assert.ok(sizeOpenWork(marks.getObjectByName("gate-ring") as Group, 8));
  assert.ok(Math.abs(width(marks.getObjectByName(`gate-ring:${i}`) as Mesh) - RING_PX / 8) < 1e-3, "and still RING_PX wide on screen at zoom 8");
  ringGate(marks, roads, { gate: i, between: gate.between });
  ringGate(marks, roads, undefined);
  assert.deepEqual(rings(), [], "nothing picked: no ring");
});

test("3.88 · a click on a gate picks the gate, and the selection that click makes keeps its ring; another selection puts it out", () => {
  const world = new Group();
  world.name = "planet:story";
  const land = territoryLand(map, flat, coast, new Map(), roads);
  world.add(land, islandRoadMarks(roads, flat, landFill(map, land), islandRelief(map, roads)));
  const i = roads.gates.findIndex((g) => g.entrances.includes("d->c")), gate = roads.gates[i]!;
  const post = (world.getObjectByName(`gate-post:${i}:1`) as Mesh).geometry;
  post.computeBoundingBox();
  const on = post.boundingBox!.getCenter(new Vector3()), camera = new PerspectiveCamera(30, 1, 0.1, 1000);
  camera.position.set(on.x, 300, on.z);
  camera.up.set(0, 0, -1);
  camera.lookAt(camera.position.x, 0, camera.position.z);
  const clicked = pickClick(world, camera, { left: 0, top: 0, width: 100, height: 100 }, { x: 50, y: 50 }, "forest");
  assert.deepEqual(clicked, { gate: { story: "story", pick: { gate: i, between: ["c", "d"] } }, hit: { kind: "story", id: "story", gate: ["c", "d"] } },
    "the gate and its two sides, and its island selected with that pair");
  const picked = clicked.gate!;
  assert.equal(gateAfterSelection(picked, "story"), picked, "selecting the gate's own island keeps its ring");
  assert.equal(gateAfterSelection(picked, "other"), undefined, "selecting another puts it out");
});

const clickAt = (world: Object3D, at: Point) => {
  const camera = new PerspectiveCamera(30, 1, 0.1, 1000);
  camera.position.set(at.x, 300, at.z);
  camera.up.set(0, 0, -1);
  camera.lookAt(at.x, 0, at.z);
  return pickClick(world, camera, { left: 0, top: 0, width: 100, height: 100 }, { x: 50, y: 50 }, "forest");
};

test("3.15 · a road takes no click: a click on one picks the capability's territory, or the island, under it, and lights nothing", () => {
  const land = territoryLand(map, flat, coast, new Map(), roads), marks = islandRoadMarks(roads, flat, landFill(map, land), islandRelief(map, roads));
  const world = new Group(), bare = new Group();
  world.name = bare.name = "planet:story";
  world.add(land, marks);
  bare.add(territoryLand(map, flat, coast, new Map(), roads));
  const clear = (p: Point) => roads.gates.every((g) => Math.hypot(g.at.x - p.x, g.at.z - p.z) > 4) && [...roads.settlements.values()].every((s) => Math.hypot(s.at.x - p.x, s.at.z - p.z) > s.size);
  const onRoads = roads.segments.flatMap((s) => s.pts.slice(1, -1)).filter(clear);
  assert.ok(onRoads.length > 0, "roads clear of gates and settlements to click on");
  const picked = onRoads.map((p) => clickAt(world, p));
  picked.forEach((clicked, k) => assert.deepEqual(clicked, { gate: undefined, hit: clickAt(bare, onRoads[k]!).hit }, "what the land under the road picks, as if the road were not there"));
  assert.ok(picked.some(({ hit }) => hit?.kind === "story" && hit.capability !== undefined), "a road on a capability's territory selects that capability");
  const ribbon = marks.getObjectByName("road:0")!;
  assert.equal(gateOf(ribbon), undefined, "a road picks nothing of its own");
  const named: string[] = [];
  marks.traverse((o) => named.push(o.name));
  assert.deepEqual(named.filter((n) => n.startsWith("road-lit")), [], "no road is drawn to be lit gold");
  assert.ok(roads.gates.every((_, i) => `#${((marks.getObjectByName(`gate-face:${i}:1`) as Mesh).material as MeshBasicMaterial).color.getHexString()}` !== LIT.gold), "and no gate face is gold");
});

test("3.88 · a click inside a ringed gate's ring, off its tiny posts, picks the gate; a click outside every ring still picks the land under it (3.15)", () => {
  const land = territoryLand(map, flat, coast, new Map(), roads), relief = islandRelief(map, roads);
  const world = new Group();
  world.name = "planet:story";
  const i = roads.gates.findIndex((g) => g.entrances.includes("d->c")), gate = roads.gates[i]!;
  const marks = openWorkMarks(map, new Set(), roads, undefined, new Set(["d->c"]));
  world.add(land, islandRoadMarks(roads, flat, landFill(map, land), relief), openWorkLayer(marks, (p) => new Vector3(p.x, relief.height + 0.05, p.z), 50));
  const ring = marks.gates!.find((g) => g.gate === i)!, across = { x: -gate.along.z, z: gate.along.x };
  const inside = { x: gate.at.x + across.x * ring.radius * 0.7, z: gate.at.z + across.z * ring.radius * 0.7 };
  assert.deepEqual(clickAt(world, inside), { gate: { story: "story", pick: { gate: i, between: ["c", "d"] } }, hit: { kind: "story", id: "story", gate: ["c", "d"] } },
    "inside the ring, off the posts: the gate and its island with the pair it joins");
  for (const sign of [-1, 1]) world.getObjectByName(`gate-post:${i}:${sign}`)!.visible = false;
  assert.equal(clickAt(world, inside).gate, undefined, "zoomed out, where its posts are not drawn, the ring picks no gate");
  for (const sign of [-1, 1]) world.getObjectByName(`gate-post:${i}:${sign}`)!.visible = true;
  const bare = new Group();
  bare.name = "planet:story";
  bare.add(territoryLand(map, flat, coast, new Map(), roads));
  const outside = map.cells.map((c) => c.site).find((p) => (marks.gates ?? []).every((g) => Math.hypot(g.x - p.x, g.z - p.z) > g.radius * 3)
    && roads.gates.every((g) => Math.hypot(g.at.x - p.x, g.at.z - p.z) > 4))!;
  assert.deepEqual(clickAt(world, outside), { gate: undefined, hit: clickAt(bare, outside).hit }, "outside every ring: the land under it");
  const unringed = roads.gates.findIndex((g, k) => k !== i && Math.hypot(g.at.x - gate.at.x, g.at.z - gate.at.z) > ring.radius * 3);
  assert.ok(unringed >= 0, "another gate, far from the ringed one");
  const other = roads.gates[unringed]!, near = { x: other.at.x + across.x * ring.radius * 0.7, z: other.at.z + across.z * ring.radius * 0.7 };
  assert.equal(clickAt(world, near).gate, undefined, "beside a gate no ring marks, the land as before");
});

test("3.88 · a tunnel portal that stands as its road's gate is picked as that gate; any other portal picks nothing of its own", () => {
  const tunnelled = islandRoads(sixMap, sixLinks, docks, capabilityPlates(sixMap));
  const drawn = islandRoadMarks(tunnelled, flat, landFill(sixMap, territoryLand(sixMap, flat, coast, new Map(), tunnelled)), islandRelief(sixMap, tunnelled));
  assert.ok(tunnelled.portals.length > 0);
  let asGate = 0;
  tunnelled.portals.forEach((p, i) => {
    const gate = tunnelled.gates.findIndex((g) => Math.hypot(g.at.x - p.border.x, g.at.z - p.border.z) < 1e-6);
    const arch = drawn.getObjectByName(`tunnel-portal:${i}`)!;
    if (gate < 0) {
      assert.equal(gateOf(arch), undefined, "a portal that is no gate picks nothing");
      const box = new Box3().setFromObject(arch), centre = box.getCenter(new Vector3());
      assert.ok(!box.isEmpty());
      assert.deepEqual(new Raycaster(new Vector3(centre.x, 300, centre.z), new Vector3(0, -1, 0)).intersectObject(arch), [], "and takes no click, so the land under it is picked");
    } else {
      asGate++;
      assert.deepEqual(gateOf(arch), { gate, between: tunnelled.gates[gate]!.between }, "a portal at its road's gate picks that gate");
    }
  });
  assert.ok(asGate > 0, "a portal stands as its road's gate");
});

test("3.77 · a road that must cross a third territory goes under it: at each mouth a hole lying in the land, dark, as wide as the portal, edged by a stone lip, nothing standing up from the land (ADR-1253 D3, ADR-1504 D2)", () => {
  const tunnelled = islandRoads(sixMap, sixLinks, docks, capabilityPlates(sixMap)), relief = islandRelief(sixMap, tunnelled);
  const drawn = islandRoadMarks(tunnelled, flat, landFill(sixMap, territoryLand(sixMap, flat, coast, new Map(), tunnelled)), relief);
  assert.ok(tunnelled.portals.length >= 2, "b's road to e goes under a third territory");
  const stone = new Color(PORTAL.stone), flatTo = 0.1 * relief.scale;
  tunnelled.portals.forEach((p, i) => {
    const lip = drawn.getObjectByName(`tunnel-portal:${i}`) as Mesh, mouth = drawn.getObjectByName(`tunnel-mouth:${i}`) as Mesh, floor = drawn.getObjectByName(`tunnel-floor:${i}`) as Mesh;
    assert.ok(lip !== undefined && mouth !== undefined && floor !== undefined, "a lip, a mouth and a floor at every portal");
    const points = (m: Mesh) => { const a = m.geometry.getAttribute("position"); return Array.from({ length: a.count }, (_, k) => ({ x: a.getX(k), y: a.getY(k), z: a.getZ(k) })); };
    const across = (v: { x: number; z: number }) => Math.abs((v.x - p.at.x) * p.along.x + (v.z - p.at.z) * p.along.z);
    const inward = (v: { x: number; z: number }) => (v.x - p.at.x) * p.into.x + (v.z - p.at.z) * p.into.z;
    for (const [name, m] of [["mouth", mouth], ["lip", lip], ["floor", floor]] as const)
      assert.ok(points(m).every((v) => Math.abs(v.y - relief.height) <= flatTo && Math.abs(relief.raise(v) - relief.height) < 1e-9), `${name} ${i} lies in the land at the plateau's height, nothing standing up from it`);
    const opening = points(mouth), r = p.width / 2;
    assert.ok(opening.every((v) => inward(v) > -1e-4), "its mouth on the side toward the land it goes under");
    assert.ok(Math.max(...opening.map(inward)) - Math.min(...opening.map(inward)) > 0.1 * relief.scale, "a hole with some length into the land, not a line");
    assert.ok(Math.max(...opening.map(across)) >= r * 0.9 && Math.max(...opening.map(across)) <= r * 1.1, "about as wide as the portal");
    assert.ok(Math.max(...points(lip).map(across)) > r, "the stone lip round the mouth");
    assert.ok(Math.max(...points(lip).map(inward)) >= Math.max(...opening.map(inward)), "and beyond its far end");
    assert.ok(p.width < Math.max(...tunnelled.segments.filter((s) => s.links.join() === p.links.join()).map((s) => s.width)) + 1.2, "a little wider than its road: a small footprint");
    assert.equal(`#${((mouth.material as MeshBasicMaterial).color.getHexString())}`, PORTAL.mouth, "its mouth dark");
    const colours = lip.geometry.getAttribute("color");
    for (let k = 0; k < colours.count; k++) {
      const ratio = [colours.getX(k) / stone.r, colours.getY(k) / stone.g, colours.getZ(k) / stone.b];
      assert.ok(Math.abs(ratio[0]! - ratio[1]!) < 1e-3 && Math.abs(ratio[1]! - ratio[2]!) < 1e-3 && ratio[0]! >= WALL_SHADE.away - 1e-3 && ratio[0]! <= WALL_SHADE.lit + 0.1 + 1e-3, "the lip stone, shaded by where it faces");
    }
    for (const m of [mouth, lip]) {
      const position = m.geometry.getAttribute("position"), side = (m.material as MeshBasicMaterial).side;
      for (let k = 0; k + 2 < position.count; k += 3) {
        const a = new Vector3().fromBufferAttribute(position, k), b = new Vector3().fromBufferAttribute(position, k + 1), c = new Vector3().fromBufferAttribute(position, k + 2);
        assert.ok(side === DoubleSide || b.sub(a).cross(c.sub(a)).y > 0, "seen from above, not culled away");
      }
    }
  });
});

test("3.93 · the feedback pick answers a gate with its story, pair and name, else a capability's territory, else the island, each with its box in the window, and answers nothing in Library or over open water", () => {
  const world = new Group();
  world.name = "planet:story";
  const land = territoryLand(map, flat, coast, new Map(), roads);
  world.add(land, islandRoadMarks(roads, flat, landFill(map, land), islandRelief(map, roads)));
  const titles = new Map([["story", "Story One"]]);
  const box = { left: 0, top: 0, width: 100, height: 100 };
  const above = (at: Point) => {
    const camera = new PerspectiveCamera(30, 1, 0.1, 1000);
    camera.position.set(at.x, 300, at.z);
    camera.up.set(0, 0, -1);
    camera.lookAt(at.x, 0, at.z);
    return camera;
  };
  const i = roads.gates.findIndex((g) => g.entrances.includes("d->c"));
  const post = (world.getObjectByName(`gate-post:${i}:1`) as Mesh).geometry;
  post.computeBoundingBox();
  const on = post.boundingBox!.getCenter(new Vector3());
  const gate = feedbackPick(world, above({ x: on.x, z: on.z }), box, { x: 50, y: 50 }, "forest", titles)!;
  assert.deepEqual({ kind: gate.kind, story: gate.story, between: gate.between, name: gate.name }, { kind: "gate", story: "story", between: ["c", "d"], name: "Gamma ↔ Delta" });
  assert.ok(gate.box.width > 0 && gate.box.height > 0 && gate.box.x < 50 && gate.box.x + gate.box.width > 50 && gate.box.y < 50 && gate.box.y + gate.box.height > 50, "the gate's box is round the pointer");

  const clear = (p: Point) => roads.gates.every((g) => Math.hypot(g.at.x - p.x, g.at.z - p.z) > 6);
  const spot = [...roads.settlements.values()].map((s) => s.at).find(clear)!;
  const territory = feedbackPick(world, above(spot), box, { x: 50, y: 50 }, "forest", titles)!;
  assert.equal(territory.story, "story");
  assert.equal(territory.kind, "capability");
  assert.ok(["a", "b", "c", "d"].includes(territory.capability!), "a territory is named by its capability id");
  assert.ok(territory.name !== "" && !/^\d+ · /.test(territory.name), "named without its number, as the sheet names it");

  assert.equal(feedbackPick(world, above({ x: on.x, z: on.z }), box, { x: 50, y: 50 }, "library", titles), undefined, "Library answers nothing for now");
  assert.equal(feedbackPick(world, above({ x: 9999, z: 9999 }), box, { x: 50, y: 50 }, "forest", titles), undefined, "open water answers nothing");
  assert.equal(FEEDBACK_PICK_EVENT, "storytree:feedback-pick", "the name the picker's package dispatches");
});

test("3.93 · a canvas answering feedback picks writes the drawn object for the pointer on the picker's event, leaves the event unanswered where nothing is drawn, and stops answering once stopped", () => {
  const canvas = new EventTarget();
  const gate = { kind: "gate" as const, story: "story", between: ["c", "d"] as [string, string], name: "Gamma ↔ Delta", box: { x: 40, y: 40, width: 20, height: 20 } };
  const asked: { x: number; y: number }[] = [];
  const stop = answerFeedbackPicks(canvas, (cursor) => { asked.push(cursor); return cursor.x < 100 ? gate : undefined; });
  const ask = (x: number, y: number) => {
    const detail: { x: number; y: number; answer?: unknown } = { x, y };
    canvas.dispatchEvent(new CustomEvent("storytree:feedback-pick", { detail }));
    return detail.answer;
  };
  assert.deepEqual(ask(50, 60), gate);
  assert.deepEqual(asked, [{ x: 50, y: 60 }], "asked with the pointer the event carried");
  assert.equal(ask(500, 60), undefined, "nothing drawn there leaves the event unanswered");
  stop();
  assert.equal(ask(50, 60), undefined, "a stopped canvas answers nothing");
});
