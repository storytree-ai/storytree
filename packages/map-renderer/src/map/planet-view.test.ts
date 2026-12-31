import assert from "node:assert/strict";
import { test } from "node:test";
import { Color, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Quaternion, Raycaster, SphereGeometry, SRGBColorSpace, Vector2, Vector3 } from "three";
import { workStates } from "@storytree/arc-surface";
import { forestDrawn, forestScene, MAPPED_ISLAND_CAP, MIN_ISLAND_AREA, storyNodes } from "@storytree/forest";
import type { Change } from "@storytree/library";
import { globeFraming, globeHover, isGlobeDrag, markerSpot, markersApart, pickGlobe, pickIsland } from "./planet-navigation.js";
import { sheetLayout, sheetMarkers } from "./sheet-navigation.js";
import { drawnScene } from "./drawn-scene.js";
import { bindPointer, type PointerEnv } from "./sheet-pointer.js";
import { sheetPoint } from "@storytree/forest-world/planet";
import { lightTerritories, MAPPED_FILL, PARKED_FILL, territoryLand, WORD_FILL } from "./territory-land.js";
import type { CapabilityWord } from "@storytree/forest-world/scene";
import { ClaimMarks } from "./claim-flag.js";
import { territories } from "@storytree/forest/territories";

type AnnotatedTree = Parameters<typeof forestScene>[0];

test("3.12 hovering an eligible artifact shows its title and pointer in either mode; empty space clears both", () => {
  const world = new Group();
  const note = new Group();
  note.name = "knowledge-point:note";
  note.userData.title = "The artifact title";
  world.add(note);
  const camera = new OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
  camera.position.z = 40;
  const box = { left: 20, top: 30, width: 400, height: 400 };
  for (const mode of ["forest", "library"] as const) {
    assert.deepEqual(globeHover(world, camera, box, { x: 220, y: 230 }, mode), { cursor: "pointer", title: "The artifact title" });
    assert.deepEqual(globeHover(world, camera, box, { x: 240, y: 230 }, mode), { cursor: "", title: undefined });
  }
});

test("3.12 movement of five CSS pixels is a drag, including diagonal movement", () => {
  const from = { x: 100, y: 100 };
  assert.equal(isGlobeDrag(from, { x: 104.9, y: 100 }), false);
  assert.equal(isGlobeDrag(from, { x: 105, y: 100 }), true);
  assert.equal(isGlobeDrag(from, { x: 103, y: 104 }), true);
  assert.equal(isGlobeDrag(from, { x: 100, y: 94 }), true);
});

test("3.128 the sheet opens every story in the library with its grove at its place in the rows, a retired story with none, readable by the smoke check", () => {
  const health = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
  const tree: AnnotatedTree = { arcs: [], stories: [
    { id: "new", title: "A new story", health, capabilities: [] },
    { id: "kept", title: "An older story", health, capabilities: [
      { id: "cap", title: "Its capability", dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health },
    ] },
  ] };
  const history = ["retired", "kept", "new"].map((id, index): Change => ({
    seq: index + 1, recordId: id, type: "story", action: "created",
    record: { id, type: "story", version: 1, fields: { title: id }, createdAt: new Date(index).toISOString(), updatedAt: new Date(index).toISOString() },
  }));
  const scene = forestScene(tree, history, workStates([]));
  const places = new Map(storyNodes(tree, history).map(node => [node.id, node.place]));
  const layout = sheetLayout(scene, places);
  assert.deepEqual([...layout.spots.keys()], ["new", "kept"]);
  assert.equal(sheetPoint(layout.spots.get("new")!).x, sheetPoint(layout.spots.get("kept")!).x, "neither depends on anything: one depth, one column");
  assert.deepEqual(layout.scene.islands.map(i => i.trees.map(t => t.capability)), [[undefined], ["cap"]]);
  const drawn = forestDrawn(layout.scene);
  assert.deepEqual([drawn.stories, drawn.capabilities], [["new", "kept"], ["cap"]], "what the page drew names every story and capability");
});

test("3.3 a click picks the turned island mesh, and empty space picks none", () => {
  const world = new Group();
  const globe = new Group();
  globe.rotation.y = Math.PI / 2;
  world.add(globe);
  const plate = new Group();
  plate.name = "planet:story";
  plate.position.x = -11;
  plate.rotation.y = -Math.PI / 2;
  plate.add(new Mesh(new PlaneGeometry(4, 4), new MeshBasicMaterial({ side: DoubleSide })));
  globe.add(plate);
  const camera = new OrthographicCamera(-15, 15, 15, -15, 0.1, 100);
  camera.position.z = 40;
  camera.updateMatrixWorld();
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(0, 0), camera);
  world.updateMatrixWorld(true);
  assert.equal(pickIsland(ray, world), "story");
  ray.setFromCamera(new Vector2(0.95, 0.95), camera);
  assert.equal(pickIsland(ray, world), undefined, "empty space clears selection too");
});

test("3.11 the edge marker reads storytree's verified word, never the agent's report alone", () => {
  const health = (reported: "passing" | "failing" | "not-checked", verified: "passing" | "failing" | "not-checked") => ({ reported: { state: reported }, verified: { state: verified } });
  const capability = (id: string, status: "healthy" | "unhealthy" | "untested", reported: "passing" | "failing" | "not-checked") =>
    ({ id, title: id, dependsOn: [], proposed: false, status, contracts: [], health: health(reported, status === "unhealthy" ? "failing" : "not-checked") });
  const tree: AnnotatedTree = { arcs: [], stories: [
    { id: "verified", title: "Verified failing", health: health("not-checked", "failing"), capabilities: [capability("cap-v", "unhealthy", "not-checked")] },
    { id: "reported", title: "Reported failing", health: health("failing", "not-checked"), capabilities: [capability("cap-r", "untested", "failing")] },
  ] };
  const scene = forestScene(tree, [], workStates([]));
  const layout = sheetLayout(scene, new Map([["verified", 1], ["reported", 2]]));
  const pastTheEdge = () => ({ left: 2000, top: 400 });
  assert.deepEqual(sheetMarkers(layout.islands, pastTheEdge, { width: 1440, height: 900 }).map(m => m.story), ["verified"]);
});

test("3.11 an edge marker is kept 20px inside the canvas, and one already inside stays where it is", () => {
  const size = { width: 1440, height: 920 };
  assert.deepEqual(markerSpot({ left: 720, top: 930 }, size), { left: 720, top: 900 }, "past the bottom it stays 20px inside the canvas");
  assert.deepEqual(markerSpot({ left: -5, top: -40 }, size), { left: 20, top: 20 }, "past the top-left corner it comes 20px inside both edges");
  assert.deepEqual(markerSpot({ left: 720, top: 400 }, size), { left: 720, top: 400 }, "a marker inside the canvas does not move");
});

const MARKER_RADIUS = 18;
const KEEP_OUT = [{ left: 444, top: 12, right: 864, bottom: 55 }, { left: 876, top: 8, right: 940, bottom: 72 }, { left: 12, top: 12, right: 166, bottom: 52 }];
const clearOf = (at: { left: number; top: number }, box: (typeof KEEP_OUT)[number]): boolean =>
  at.left + MARKER_RADIUS <= box.left || at.left - MARKER_RADIUS >= box.right || at.top + MARKER_RADIUS <= box.top || at.top - MARKER_RADIUS >= box.bottom;

test("3.11 · an edge marker under a control on the canvas's top edge moves straight down clear of it, one already clear stays where markerSpot alone puts it", () => {
  const size = { width: 1440, height: 912 };
  const [row, compass] = KEEP_OUT;
  const below = (at: { left: number; top: number }, box: NonNullable<typeof row>) => assert.ok(at.top >= box.bottom + MARKER_RADIUS && at.top <= box.bottom + MARKER_RADIUS + 20, `${JSON.stringify(at)} sits just below the box ending at ${box.bottom}`);
  const underRow = markerSpot({ left: 600, top: -40 }, size, KEEP_OUT);
  assert.equal(underRow.left, 600, "it moves straight inward, along no edge");
  below(underRow, row!);
  const underCompass = markerSpot({ left: 910, top: 5 }, size, KEEP_OUT);
  assert.equal(underCompass.left, 910);
  below(underCompass, compass!);
  for (const stays of [{ left: 300, top: -40 }, { left: 1000, top: -40 }, { left: 600, top: 400 }, { left: 1500, top: 300 }]) {
    assert.deepEqual(markerSpot(stays, size, KEEP_OUT), markerSpot(stays, size), `${JSON.stringify(stays)} is clear of every box`);
  }
  const corner = markerSpot({ left: -30, top: -30 }, size, KEEP_OUT);
  for (const box of KEEP_OUT) assert.ok(clearOf(corner, box), `the top-left corner's marker ${JSON.stringify(corner)} clears the box at ${box.left},${box.top}`);
  assert.ok(corner.left >= 20 && corner.top >= 20 && corner.left <= size.width - 20 && corner.top <= size.height - 20, "and stays inside the canvas's 20px inset");
  assert.deepEqual(markerSpot({ left: 600, top: -40 }, size, []), markerSpot({ left: 600, top: -40 }, size), "no boxes, no change");
  const side = { left: 0, top: 300, right: 70, bottom: 420 };
  const fromSide = markerSpot({ left: -50, top: 360 }, size, [side]);
  assert.equal(fromSide.top, 360, "a left-edge marker under a box on that edge moves straight right");
  assert.ok(fromSide.left >= side.right + MARKER_RADIUS && fromSide.left <= side.right + MARKER_RADIUS + 20, `clear of the box (${fromSide.left})`);
});

test("3.11 · edge markers crowded along the top edge are set apart without one being spread into a control, and stay inside the canvas's 20px inset", () => {
  const size = { width: 1440, height: 912 };
  const crowded = Array.from({ length: 9 }, (_, index) => ({ story: `s${index}`, left: 380 + index, top: -10 }));
  const apart = markersApart(crowded.map(marker => ({ ...marker, ...markerSpot(marker, size, KEEP_OUT) })), size, KEEP_OUT);
  assert.deepEqual(apart.map(marker => marker.story), crowded.map(marker => marker.story), "every marker is kept, in its order");
  for (const [index, marker] of apart.entries()) {
    for (const box of KEEP_OUT) assert.ok(clearOf(marker, box), `${marker.story} at ${marker.left},${marker.top} clears the box at ${box.left},${box.top}`);
    assert.ok(marker.left >= 20 && marker.left <= size.width - 20 && marker.top >= 20 && marker.top <= size.height - 20, `${marker.story} stays inside the inset`);
    for (const other of apart.slice(index + 1)) assert.ok(Math.abs(other.left - marker.left) >= 36 || Math.abs(other.top - marker.top) >= 36, `${marker.story} and ${other.story} are set apart`);
  }
  assert.deepEqual(markersApart([{ left: 467, top: 20 }, { left: 477, top: 20 }], size), [{ left: 467, top: 20 }, { left: 513, top: 20 }], "with no boxes, unchanged");
});

test("3.66 the zoom a stop at the whole map frames it at: 1.18 radii across half the short side by default; close up fills more, room around less (ADR-0750)", () => {
  const fills = (choice: Parameters<typeof globeFraming>[0]) => 1 / globeFraming(choice);
  assert.equal(globeFraming("whole-planet"), 1.18, "today's framing: half the short side is 1.18 radii");
  assert.ok(fills("close") > 1, "close up: the planet runs past the short side");
  assert.ok(fills("far") < 0.7, "room around: the planet stands well inside the window");
});

test("3.15 a click on a capability's territory picks its story with that capability; land in no capability picks the story alone", () => {
  const land = {
    radius: 2,
    territories: [{ capability: "cap-a" }, {}],
    cells: [
      { polygon: [{ x: -2, z: -2 }, { x: 0, z: -2 }, { x: 0, z: 2 }, { x: -2, z: 2 }], territory: 0 },
      { polygon: [{ x: 0, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: 0, z: 2 }], territory: 1 },
    ],
    borders: [{ from: { x: 0, z: -2 }, to: { x: 0, z: 2 } }],
  };
  const world = new Group();
  const plate = new Group();
  plate.name = "planet:story";
  plate.rotation.x = Math.PI / 2;
  plate.add(territoryLand(land, (p) => new Vector3(p.x, 0, p.z)));
  world.add(plate);
  world.updateMatrixWorld(true);
  const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 40;
  camera.updateMatrixWorld();
  const box = { left: 0, top: 0, width: 800, height: 800 };
  assert.deepEqual(pickGlobe(world, camera, box, { x: 300, y: 400 }, "forest"), { kind: "story", id: "story", capability: "cap-a" });
  assert.deepEqual(pickGlobe(world, camera, box, { x: 500, y: 400 }, "forest"), { kind: "story", id: "story" });
  assert.equal(world.getObjectByName("territory-borders")?.userData.borders, 1);
});

test("3.15 · a click on a planned top part's territory hands onPick the top part's id as its capability, as a click on a plain capability's territory hands onPick that capability", () => {
  const land = {
    radius: 2,
    territories: [{ capability: "top:story:cap-a" }, { capability: "cap-b" }],
    cells: [
      { polygon: [{ x: -2, z: -2 }, { x: 0, z: -2 }, { x: 0, z: 2 }, { x: -2, z: 2 }], territory: 0 },
      { polygon: [{ x: 0, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: 0, z: 2 }], territory: 1 },
    ],
    borders: [{ from: { x: 0, z: -2 }, to: { x: 0, z: 2 } }],
  };
  const scene = new Group();
  const plate = new Group();
  plate.name = "planet:story";
  plate.rotation.x = Math.PI / 2;
  plate.add(territoryLand(land, (p) => new Vector3(p.x, 0, p.z)));
  scene.add(plate);
  scene.updateMatrixWorld(true);
  const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 40;
  camera.updateMatrixWorld();
  const element = Object.assign(new EventTarget(), { style: { cursor: "" }, parentElement: null, setPointerCapture: () => undefined, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }) });
  const picks: unknown[] = [];
  const frame = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (run: () => void) => { run(); return 0; };
  const stop = bindPointer({
    three: { camera, scene, gl: { domElement: element } },
    modeNow: { current: "forest" }, arcNow: { current: false },
    guide: { current: undefined }, turn: { current: undefined },
    titles: new Map(), holdTilt: () => undefined, touch: () => undefined, spinBy: () => undefined, spinTiltBy: () => undefined,
    panBy: () => { throw new Error("a click pans nothing"); }, middleOfView: () => ({ x: 0, y: 0 }), turnTo: () => undefined,
    onPick: (...args: unknown[]) => { picks.push(args); }, onGate: () => undefined, onNote: () => undefined, onStore: () => undefined, setHover: () => undefined,
  } as unknown as PointerEnv);
  const click = (x: number, y: number) => {
    const at = { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, ctrlKey: false, isPrimary: true };
    element.dispatchEvent(Object.assign(new Event("pointerdown"), at));
    element.dispatchEvent(Object.assign(new Event("pointerup"), at));
  };
  click(300, 400);
  click(500, 400);
  stop();
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = frame;
  assert.deepEqual(picks, [["story", "top:story:cap-a", undefined], ["story", "cap-b", undefined]]);
});

test("3.32 pointing at a capability's territory shows its full name, without its number, and its description's first paragraph", () => {
  const land = {
    radius: 2,
    territories: [{ capability: "cap-a", title: "6 · Agent tools (the MCP server)", description: "The tools an agent calls to read and write the plan.\r\n\r\nAs built: notes for the agents who build it." }, { capability: "cap-b", title: "7 · Instructions" }],
    cells: [
      { polygon: [{ x: -2, z: -2 }, { x: 0, z: -2 }, { x: 0, z: 2 }, { x: -2, z: 2 }], territory: 0 },
      { polygon: [{ x: 0, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: 0, z: 2 }], territory: 1 },
    ],
    borders: [{ from: { x: 0, z: -2 }, to: { x: 0, z: 2 } }],
  };
  const world = new Group();
  const plate = new Group();
  plate.name = "planet:story";
  plate.rotation.x = Math.PI / 2;
  plate.add(territoryLand(land, (p) => new Vector3(p.x, 0, p.z)));
  world.add(plate);
  world.updateMatrixWorld(true);
  const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
  camera.position.z = 40;
  camera.updateMatrixWorld();
  const box = { left: 0, top: 0, width: 800, height: 800 };
  assert.deepEqual(globeHover(world, camera, box, { x: 300, y: 300 }, "forest"),
    { cursor: "pointer", title: "Agent tools (the MCP server)", detail: "The tools an agent calls to read and write the plan." });
  assert.deepEqual(globeHover(world, camera, box, { x: 500, y: 400 }, "forest"), { cursor: "pointer", title: "Instructions" }, "no description: the name alone");
});

test("3.14 a territory's land and borders stop at its island's coast", () => {
  const land = {
    radius: 2,
    territories: [{ capability: "cap-a" }, {}],
    cells: [
      { polygon: [{ x: -2, z: -2 }, { x: 0, z: -2 }, { x: 0, z: 2 }, { x: -2, z: 2 }], territory: 0 },
      { polygon: [{ x: 0, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: 0, z: 2 }], territory: 1 },
    ],
    borders: [{ from: { x: 0, z: -2 }, to: { x: 0, z: 2 } }],
  };
  const coast = [[{ x: 1, z: 0 }, { x: 0, z: 1 }, { x: -1, z: 0 }, { x: 0, z: -1 }]];
  const drawn = territoryLand(land, (p) => new Vector3(p.x, 0, p.z), coast);
  const onLand = (x: number, z: number) => Math.abs(x) + Math.abs(z) <= 1 + 1e-6;
  drawn.traverse((object) => {
    const position = (object as Mesh).geometry?.getAttribute("position");
    for (let at = 0; position !== undefined && at < position.count; at++) assert.ok(onLand(position.getX(at), position.getZ(at)), `${object.name} stays on the land`);
  });
  const area = (mesh: Mesh) => { const p = mesh.geometry.getAttribute("position"); let sum = 0; for (let at = 0; at < p.count; at += 3) sum += Math.abs((p.getX(at + 1) - p.getX(at)) * (p.getZ(at + 2) - p.getZ(at)) - (p.getX(at + 2) - p.getX(at)) * (p.getZ(at + 1) - p.getZ(at))) / 2; return sum; };
  assert.ok(Math.abs(area(drawn.getObjectByName("territory:cap-a") as Mesh) - 1) < 1e-6, "the half of the diamond west of the border");
  const bay = [[{ x: -2, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: -2, z: 2 }, { x: -2, z: 1 }, { x: 1, z: 1 }, { x: 1, z: -1 }, { x: -2, z: -1 }]];
  const inBay = (x: number, z: number) => x < 1 - 1e-6 && z > -1 + 1e-6 && z < 1 - 1e-6;
  const cut = territoryLand(land, (p) => new Vector3(p.x, 0, p.z), bay);
  const west = cut.getObjectByName("territory:cap-a") as Mesh;
  const p = west.geometry.getAttribute("position");
  for (let at = 0; at < p.count; at += 3) {
    const [x, z] = [(p.getX(at) + p.getX(at + 1) + p.getX(at + 2)) / 3, (p.getZ(at) + p.getZ(at + 1) + p.getZ(at + 2)) / 3];
    assert.ok(!inBay(x, z), "no land is drawn in the bay");
  }
  assert.ok(Math.abs(area(west) - 4) < 1e-6, "the western half less the bay's western part");
});

const flat = { onSurface: (p: { x: number; z: number }) => new Vector3(p.x, 0, p.z), normalAt: () => new Vector3(0, 1, 0) };
const colourOf = (object: Mesh) => (object.material as MeshBasicMaterial).color.getHexString();

test("3.18 a capability the selected session opened fills its territory in the session's colour, faintly lighter when compacted, and letting go restores its tint", () => {
  const land = {
    radius: 2,
    territories: [{ capability: "cap-a" }, { capability: "cap-b" }],
    cells: [
      { polygon: [{ x: -2, z: -2 }, { x: 0, z: -2 }, { x: 0, z: 2 }, { x: -2, z: 2 }], territory: 0 },
      { polygon: [{ x: 0, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: 0, z: 2 }], territory: 1 },
    ],
    borders: [],
  };
  const drawn = territoryLand(land, (p) => new Vector3(p.x, 0, p.z));
  const [a, b] = ["cap-a", "cap-b"].map((id) => drawn.getObjectByName(`territory:${id}`) as Mesh);
  const resting = [colourOf(a!), (a!.material as MeshBasicMaterial).opacity];
  lightTerritories(drawn, new Map([["cap-a", "in-window" as const], ["cap-b", "faded" as const]]), "#e69f00");
  const [litA, litB] = [a!.getObjectByName("territory-lit:cap-a") as Mesh, b!.getObjectByName("territory-lit:cap-b") as Mesh];
  assert.equal(colourOf(litA), "e69f00");
  assert.ok((litB.material as MeshBasicMaterial).opacity < (litA.material as MeshBasicMaterial).opacity, "a compacted read is fainter");
  assert.ok(new Color(`#${colourOf(litB)}`).getHSL({ h: 0, s: 0, l: 0 }).l > new Color("#e69f00").getHSL({ h: 0, s: 0, l: 0 }).l, "and lighter");
  assert.equal(a!.userData.window, "in-window");
  assert.equal(b!.userData.window, "faded");
  assert.equal(litA.userData.traversal, true);
  assert.equal(a!.userData.capability, "cap-a", "picking still names it");
  assert.deepEqual([colourOf(a!), (a!.material as MeshBasicMaterial).opacity], resting, "the tint itself is untouched");
  lightTerritories(drawn, new Map(), "#e69f00");
  assert.deepEqual([a!.getObjectByName("territory-lit:cap-a"), b!.getObjectByName("territory-lit:cap-b"), a!.userData.window], [undefined, undefined, undefined]);
});

test("3.14, 3.20 an unsurveyed user project's land draws a territory per capability in its word's colour before any verification, shows verified health, updates with it, and gains code when surveyed", () => {
  const words = ["healthy", "unhealthy", "untested"] as const;
  const health = { reported: { state: "passing" as const }, verified: { state: "not-checked" as const } };
  const tree: AnnotatedTree = { arcs: [], stories: [{ id: "shop", title: "Browsing", health, capabilities: words.map((status, at) =>
    ({ id: `cap-${at}`, title: `${at + 1} · ${status}`, description: `Browse ${at}`, dependsOn: [], proposed: false, status, contracts: [], health })) }] };
  const unverified: AnnotatedTree = { ...tree, unverified: true, stories: tree.stories.map(story => ({ ...story,
    capabilities: story.capabilities.map(capability => ({ ...capability, status: "untested", reportOnly: true })) })) };
  const beforeCI = forestScene(unverified, [], workStates([])).islands[0]!;
  assert.deepEqual(beforeCI.land, { territories: words.map((word, at) => ({ capability: `cap-${at}`, title: `${at + 1} · ${word}`, description: `Browse ${at}`, status: "untested", lines: 1 })), files: [] },
    "before any verification or code survey, each capability holds a plan-only territory carrying its word, and no files are invented");
  assert.deepEqual(forestScene(unverified, [], workStates([]), { shop: { files: [], imports: [] } }).islands[0]!.land, beforeCI.land, "an empty survey draws the same territories");
  const unverifiedDrawn = territoryLand(territories(beforeCI.land!.territories, 20), p => new Vector3(p.x, 0, p.z));
  assert.deepEqual(words.map((_, at) => ((unverifiedDrawn.getObjectByName(`territory:cap-${at}`) as Mesh).material as MeshBasicMaterial).color.getHexString()), ["f2d16b", "f2d16b", "f2d16b"], "each is drawn untested yellow, never bare ground");
  const quiet = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
  const mono: AnnotatedTree = { arcs: [], unverified: true, stories: [{ id: "audit", title: "Audit checklist prototype", health: quiet, capabilities: ["list", "tick", "export"].map((id, at) =>
    ({ id: `cap-${id}`, title: `${at + 1} · ${id}`, dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health: quiet, ...(id === "export" ? { parkedOn: [{ arc: "arc-1", title: "Sharing" }] } : {}) })) }] };
  const monoLand = forestScene(mono, [], workStates([])).islands[0]!.land;
  assert.deepEqual(monoLand, { territories: [
    { capability: "cap-list", title: "1 · list", status: "proposed", lines: 1 },
    { capability: "cap-tick", title: "2 · tick", status: "proposed", lines: 1 },
    { capability: "cap-export", title: "3 · export", status: "proposed", parked: true, lines: 1 },
  ], files: [] }, "three proposed capabilities, nothing verified and no survey: three plan-only territories, the parked one marked");
  const monoMap = territories(monoLand!.territories, 20);
  assert.deepEqual([0, 1, 2].map(at => monoMap.cells.filter(cell => cell.territory === at).length), [40, 40, 40], "the three share the island's land equally");
  const monoDrawn = territoryLand(monoMap, p => new Vector3(p.x, 0, p.z));
  assert.deepEqual(["list", "tick", "export"].map(id => ((monoDrawn.getObjectByName(`territory:cap-${id}`) as Mesh).material as MeshBasicMaterial).color.getHexString()),
    ["f2d16b", "f2d16b", "86939d"], "proposed yellow, and parked slate grey");
  const read = (survey = {}) => forestScene(tree, [], workStates([]), survey).islands[0]!;
  const island = read();
  assert.ok(island.land, "health has land to colour before a code survey is available");
  assert.notEqual(island.key, beforeCI.key, "the first CI health redraws the territories without a reload");
  assert.deepEqual(island.land.files, [], "no files are invented");
  assert.deepEqual(read({ shop: { files: [], imports: [] } }).land, island.land, "an empty survey still draws health");
  const map = territories(island.land.territories, 20);
  const drawn = territoryLand(map, p => new Vector3(p.x, 0, p.z));
  assert.deepEqual(words.map((_, at) => {
    const mesh = drawn.getObjectByName(`territory:cap-${at}`) as Mesh;
    assert.ok(mesh.geometry.attributes.position!.count > 0, "each capability has visible land");
    assert.equal(mesh.userData.title, `${at + 1} · ${words[at]}`);
    assert.equal(mesh.userData.description, `Browse ${at}`);
    return (mesh.material as MeshBasicMaterial).color.getHexString();
  }), ["97c459", "e24b4a", "f2d16b"], "the verified word wins over a passing agent report");
  assert.deepEqual([0, 1, 2].map(at => map.cells.filter(cell => cell.territory === at).length), [40, 40, 40], "unsurveyed capabilities share the land equally");

  tree.stories[0]!.capabilities[0]!.status = "unhealthy";
  const changed = read();
  assert.notEqual(changed.key, island.key, "fresh verified health redraws the island");
  assert.equal(changed.land!.territories[0]!.status, "unhealthy");
  const surveyed = read({ shop: { files: [{ path: "src/browse.ts", lines: 100, capability: "cap-0" }], imports: [] } });
  assert.notEqual(surveyed.key, changed.key);
  assert.deepEqual(surveyed.land!.territories.map(({ capability, lines }) => [capability, lines]), [["cap-0", 100], ["cap-1", 1], ["cap-2", 1]], "real code replaces equal shares, and a capability with no code yet keeps the least land");
  assert.equal(surveyed.land!.files.length, 1);
});

test("3.20 each territory is filled by its capability's word, green, red or yellow, or slate grey when it is not proven and parked, and a claim leaves the fill alone", () => {
  const words = ["healthy", "unhealthy", "proposed", "untested"] as const;
  const health = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
  const tree: AnnotatedTree = { arcs: [], stories: [{ id: "story", title: "The shop", health, capabilities: [...words.map((status, at) =>
    ({ id: `cap-${status}`, title: `${at + 1} · ${status}`, dependsOn: [], proposed: status === "proposed", status, contracts: [], health })),
    { id: "cap-parked", title: "5 · parked", dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health, parkedOn: [{ arc: "arc-1", title: "Identity" }] }] }] };
  const survey = { story: { files: [...[...words, "parked"].map((status) => ({ path: `src/${status}.ts`, lines: 10, capability: `cap-${status}` })), { path: "src/loose.ts", lines: 10 }], imports: [] } };
  const land = forestScene(tree, [], workStates([]), survey).islands[0]!.land!;
  assert.deepEqual(land.territories.map(({ status }) => status), [...words, "proposed", undefined], "the scene carries each capability's word to its territory");
  assert.deepEqual(land.territories.map(({ parked }) => parked), [undefined, undefined, undefined, undefined, true, undefined], "and whether it is parked");

  const cells = land.territories.map((_, territory) => ({ polygon: [{ x: 2 * territory, z: 0 }, { x: 2 * territory + 2, z: 0 }, { x: 2 * territory + 2, z: 2 }, { x: 2 * territory, z: 2 }], territory }));
  const flat = (p: { x: number; z: number }) => new Vector3(p.x, 0, p.z);
  const fill = (group: Group, name: string) => (group.getObjectByName(name) as Mesh).material as MeshBasicMaterial;
  const drawn = territoryLand({ territories: land.territories, cells, borders: [] }, flat);
  const expected = { healthy: "#97c459", unhealthy: "#e24b4a", proposed: "#f2d16b", untested: "#f2d16b" };
  for (const word of words) {
    assert.equal(`#${fill(drawn, `territory:cap-${word}`).color.getHexString()}`, expected[word], `${word} fills its territory`);
    assert.equal(drawn.getObjectByName(`territory:cap-${word}`)!.userData.word, word);
  }
  const parked = fill(drawn, "territory:cap-parked");
  assert.equal(`#${parked.color.getHexString()}`, "#86939d", "a parked capability is filled slate grey, not yellow");
  assert.equal(parked.opacity, fill(drawn, "territory:cap-proposed").opacity);
  assert.equal(drawn.getObjectByName("territory:cap-parked")!.userData.word, "proposed", "its word is unchanged");
  assert.equal(drawn.getObjectByName("territory:cap-parked")!.userData.parked, true, "and it says it is parked");
  assert.equal("parked" in drawn.getObjectByName("territory:cap-proposed")!.userData, false);
  const ground = new Color("#edf3f5");
  assert.ok(ground.getHSL({ h: 0, s: 0, l: 0 }).l - parked.color.getHSL({ h: 0, s: 0, l: 0 }).l > 0.3, "dark enough to read as a territory on the island's ground");
  drawn.traverse((object) => {
    const material = (object as Mesh).material as MeshBasicMaterial | undefined;
    if (!(object instanceof Mesh) || material === undefined || object.name === "territory:unclaimed" || object.name === "territory:cap-parked") return;
    const hsl = material.color.getHSL({ h: 0, s: 0, l: 0 });
    assert.ok(hsl.s > 0.3, `${object.name} is drawn in a colour, not grey`);
  });
  const uncharted = fill(drawn, "territory:unclaimed");
  const unchartedHsl = uncharted.color.getHSL({ h: 0, s: 0, l: 0 });
  assert.ok(uncharted.opacity > 0.5, "Unclaimed code's land is drawn, so the island's grey ground does not show through");
  assert.ok(!(unchartedHsl.s < 0.1 && unchartedHsl.l > 0.3 && unchartedHsl.l < 0.75), "and its fill is not a mid grey");
  assert.ok(unchartedHsl.l < parked.color.getHSL({ h: 0, s: 0, l: 0 }).l - 0.2, "uncharted land stays far darker than parked grey");
  for (const word of words) assert.ok(!uncharted.color.equals(fill(drawn, `territory:cap-${word}`).color), `nor ${word}'s colour`);
  assert.deepEqual(drawn.getObjectByName("territory:unclaimed")!.userData, { territory: true }, "it stays pickable as land");
  const hatch = drawn.getObjectByName("territory-hatch:unclaimed") as LineSegments;
  const at = hatch.geometry.attributes.position!;
  const ends = Array.from({ length: at.count }, (_, i) => ({ x: at.getX(i), z: at.getZ(i) }));
  assert.ok(ends.length >= 4, "a hatch lies across Unclaimed code's land");
  assert.ok(ends.every(({ x, z }) => x >= 10 - 1e-6 && x <= 12 + 1e-6 && z >= -1e-6 && z <= 2 + 1e-6), "every hatch line stays inside that territory's cell");
  assert.ok(ends.some((p, i) => i % 2 === 0 && Math.abs((ends[i + 1]!.x - p.x) * (ends[i + 1]!.z - p.z)) > 1e-6), "the hatch runs diagonally");
  assert.equal((hatch.material as LineBasicMaterial).opacity < 0.85 && hatch.renderOrder > 1 && hatch.renderOrder < 2, true, "fainter than the white borders, between fill and borders");
  assert.equal(drawn.getObjectByName("territory-hatch:cap-healthy"), undefined, "only land no contract has surveyed is hatched");

  const claimed = territoryLand({ territories: land.territories, cells, borders: [] }, flat, undefined, new Map([["cap-healthy", { colour: "hsl(200, 80%, 68%)", faded: false }]]));
  assert.ok(fill(claimed, "territory:cap-healthy").color.equals(fill(drawn, "territory:cap-healthy").color), "a claim never changes the fill");
  assert.equal(fill(claimed, "territory:cap-healthy").opacity, fill(drawn, "territory:cap-healthy").opacity);
});

test("3.39 an imported story is one brown island, whole: no territories, file circles or hatch; its land follows its lines up to a cap; with no survey it is still brown land", () => {
  const health = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
  const tree: AnnotatedTree = { arcs: [], stories: [
    { id: "cart", title: "cart", health, capabilities: [], mapped: { from: "/code/shop", package: "packages/cart", folders: ["packages/cart"] } },
    { id: "shop", title: "The shop", health, capabilities: [{ id: "cap", title: "1 · Browse", dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health }] },
  ] };
  const files = (lines: number) => [{ path: "packages/cart/src/a.ts", lines: lines / 2 }, { path: "packages/cart/src/b.ts", lines: lines / 2 }];
  const survey = (lines: number) => ({ cart: { files: files(lines), imports: [], mapped: { folder: "/code/shop" } }, shop: { files: [{ path: "src/browse.ts", lines: 400, capability: "cap" }], imports: [] } });
  const scene = (lines?: number, read: AnnotatedTree = tree) => drawnScene(forestScene(read, [], workStates([]), lines === undefined ? {} : survey(lines)));
  const cart = scene(2_000).islands[0]!;
  assert.deepEqual(cart.land, { territories: [{ mapped: true, lines: 2_000 }], files: [] }, "one mapped territory, and no file circles");
  assert.equal(cart.area, 3_000, "a small imported island's land follows its lines as a built island's does: 1.5 ground units² a line");
  const huge = scene(200_000).islands;
  assert.equal(huge[0]!.area, MAPPED_ISLAND_CAP, "a very large one is capped");
  assert.ok(MAPPED_ISLAND_CAP < 300_000, "below the 300,000 ground units² 200,000 lines would have uncapped");
  assert.equal(huge[1]!.area, scene(2_000).islands[1]!.area, "and its built neighbour keeps its own land");
  assert.notEqual(huge[0]!.key, cart.key, "an imported island redraws when its code grows");
  const unsurveyed = scene(undefined, { ...tree, unverified: true }).islands[0]!;
  assert.deepEqual(unsurveyed.land, { territories: [{ mapped: true, lines: 1 }], files: [] });
  assert.equal(unsurveyed.area, MIN_ISLAND_AREA);

  const map = territories(cart.land!.territories, 20);
  const drawn = territoryLand(map, (p) => new Vector3(p.x, 0, p.z));
  const mesh = drawn.getObjectByName("territory:mapped") as Mesh;
  const at = mesh.geometry.attributes.position!;
  const brownArea = Array.from({ length: at.count / 3 }, (_, t) => {
    const [a, b, c] = [0, 1, 2].map(k => ({ x: at.getX(3 * t + k), z: at.getZ(3 * t + k) }));
    return Math.abs((b!.x - a!.x) * (c!.z - a!.z) - (c!.x - a!.x) * (b!.z - a!.z)) / 2;
  }).reduce((sum, area) => sum + area, 0);
  const landArea = map.cells.reduce((sum, { polygon }) => sum + Math.abs(polygon.reduce((twice, p, i) => { const q = polygon[(i + 1) % polygon.length]!; return twice + p.x * q.z - q.x * p.z; }, 0)) / 2, 0);
  assert.ok(landArea > 0 && Math.abs(brownArea - landArea) < landArea * 1e-6, "the whole island is brown land: the brown covers every cell");
  assert.deepEqual(mesh.userData, { territory: true, mapped: true }, "picked as land, with no capability and no word");
  assert.equal(drawn.getObjectByName("territory:unclaimed"), undefined, "never the uncharted look");
  assert.equal(drawn.getObjectByName("territory-hatch:unclaimed"), undefined, "and never hatched");
  const brown = (mesh.material as MeshBasicMaterial).color.getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace);
  assert.ok(brown.h > 15 / 360 && brown.h < 45 / 360 && brown.s > 0.25 && brown.l > 0.25 && brown.l < 0.6, "brown: an earthy orange, muted and mid-dark");
  const parked = new Color("#86939d").getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace);
  assert.ok(Math.abs(brown.h - parked.h) > 0.3 && brown.s - parked.s > 0.1, "warm and plainly apart from parked's cool slate grey");
});

test("3.50 an imported island draws each explored capability as a territory of its own beside one brown territory for the unexplored rest, none over another: green or red by its verified health, yellow with no tests tied; each is picked by its capability", () => {
  const health = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
  const explored = (id: string, title: string, status: CapabilityWord, covers: string[]) => ({ id, title, description: `${title}, explored`, dependsOn: [], proposed: status === "proposed", status, contracts: [], health, covers });
  const tree: AnnotatedTree = { arcs: [], stories: [{ id: "app", title: "app", health, mapped: { from: "/code/app", package: ".", folders: ["."] },
    capabilities: [explored("stats", "1 · Stats page", "healthy", ["app/stats", "lib/stats.ts"]), explored("cart", "2 · Cart", "unhealthy", ["app/cart"]), explored("help", "3 · Help", "untested", ["app/help"]), explored("empty", "4 · Not found yet", "proposed", ["app/gone"]), { ...explored("later", "5 · Later", "proposed", ["app/later"]), parkedOn: [{ arc: "arc-1", title: "Later" }] }] }] };
  const files = [{ path: "app/stats/page.tsx", lines: 300, capability: "stats" }, { path: "lib/stats.ts", lines: 100, capability: "stats" }, { path: "app/cart/page.tsx", lines: 200, capability: "cart" }, { path: "app/help/page.tsx", lines: 100, capability: "help" }, { path: "app/later/page.tsx", lines: 100, capability: "later" }, { path: "app/home.tsx", lines: 1_200 }];
  const island = drawnScene(forestScene(tree, [], workStates([]), { app: { files, imports: [], mapped: { folder: "/code/app" } } })).islands[0]!;
  assert.deepEqual(island.land, { territories: [
    { capability: "stats", title: "1 · Stats page", description: "1 · Stats page, explored", status: "healthy", mapped: true, lines: 400 },
    { capability: "cart", title: "2 · Cart", description: "2 · Cart, explored", status: "unhealthy", mapped: true, lines: 200 },
    { capability: "help", title: "3 · Help", description: "3 · Help, explored", status: "untested", mapped: true, lines: 100 },
    { capability: "later", title: "5 · Later", description: "5 · Later, explored", status: "proposed", parked: true, mapped: true, lines: 100 },
    { mapped: true, lines: 1_200 },
  ], files: [] }, "a territory per explored capability with code, carrying its word, then the unexplored rest, all mapped, and no file circles");
  assert.equal(island.area, 3_000, "the island's land still follows all its lines");
  const whole = forestScene({ ...tree, stories: [{ ...tree.stories[0]!, capabilities: [] }] }, [], workStates([]), { app: { files: files.map(({ path, lines }) => ({ path, lines })), imports: [], mapped: { folder: "/code/app" } } }).islands[0]!;
  assert.notEqual(whole.key, island.key, "exploring redraws the island");

  const map = territories(island.land!.territories, 20);
  const drawn = territoryLand(map, (p) => new Vector3(p.x, 0, p.z));
  const colour = (name: string) => ((drawn.getObjectByName(name) as Mesh).material as MeshBasicMaterial).color;
  const stats = drawn.getObjectByName("territory:stats") as Mesh;
  assert.deepEqual(stats.userData, { territory: true, mapped: true, capability: "stats", title: "1 · Stats page", description: "1 · Stats page, explored", word: "healthy" }, "picked by its capability, with its word");
  assert.ok(colour("territory:stats").equals(new Color(WORD_FILL.healthy.colour)), "verified passing: green");
  assert.ok(colour("territory:cart").equals(new Color(WORD_FILL.unhealthy.colour)), "a verified failure: red");
  assert.ok(colour("territory:help").equals(new Color(WORD_FILL.proposed.colour)), "no tests tied: yellow, as proposed");
  assert.ok(colour("territory:later").equals(new Color(PARKED_FILL.colour)), "parked on purpose: grey, as on any island");
  assert.ok(colour("territory:mapped").equals(new Color(MAPPED_FILL.colour)), "the unexplored rest stays brown");
  for (const name of ["territory:stats", "territory:cart", "territory:help", "territory:later"]) assert.ok(!colour(name).equals(colour("territory:mapped")), `${name} is not brown`);
  const cellsOf = (at: number) => map.cells.filter(({ territory }) => territory === at).length;
  assert.ok([0, 1, 2, 3, 4].every((at) => cellsOf(at) > 0), "each has its own land");
  assert.ok(map.cells.every(({ territory }) => territory >= 0 && territory <= 4), "and every cell is one territory's: none drawn over another");
  assert.ok(map.borders.length > 0, "a border runs between them");
  assert.equal(drawn.getObjectByName("territory-hatch:unclaimed"), undefined, "never hatched");
});

const programsEveryFrame = (root: Group): string[] => {
  const found: string[] = [];
  root.traverse(object => {
    for (const material of [(object as Mesh).material ?? []].flat()) if (material.transparent && material.side === DoubleSide && !material.forceSinglePass) found.push(object.name);
  });
  return found;
};

test("3.130 an animating globe redraws a session-lit island's land, tints and claim flags without re-deriving a shader program", () => {
  const land = {
    radius: 2,
    territories: [{ capability: "cap-a", status: "healthy" as const }, { capability: "cap-b" }],
    cells: [
      { polygon: [{ x: -2, z: -2 }, { x: 0, z: -2 }, { x: 0, z: 2 }, { x: -2, z: 2 }], territory: 0 },
      { polygon: [{ x: 0, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: 0, z: 2 }], territory: 1 },
    ],
    borders: [],
  };
  const plate = new Group();
  const drawn = territoryLand(land, flat.onSurface, undefined, new Map([["cap-a", { colour: "#e69f00", faded: false }]]));
  const marks = new ClaimMarks();
  marks.setLand(territories([{ capability: "cap-a", lines: 1 }, { capability: "cap-b", lines: 1 }], 2), flat.onSurface, flat.normalAt, true);
  marks.claims(new Map([["cap-a", { colour: "#e69f00", faded: false }]]), 0, { standing: false, reduced: false });
  marks.frame(0.7, { zoom: 20, eye: new Quaternion(), reduced: false });
  lightTerritories(drawn, new Map([["cap-a", "in-window" as const], ["cap-b", "faded" as const]]), "#e69f00");
  plate.add(drawn, marks.root);
  assert.ok(plate.getObjectByName("territory-claim:cap-a") && plate.getObjectByName("claim-lot:cap-a"), "the fixture draws every kind of mark");
  assert.deepEqual(programsEveryFrame(plate), []);
});
