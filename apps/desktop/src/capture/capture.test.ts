import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import type { Page } from "playwright-core";

import type { Line, NewLine } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";
import { removeTemp } from "@storytree/test-waits";

import { buildCapture, buildFolder, fakeBridge, installedUpdates, seedWorkStates, visibleGlobeTargets, zoomGlobe } from "./index.js";

const checkout = path.resolve(import.meta.dirname, "../../../..");

test("14.23 · a capture finds front-facing dots and islands in canvas coordinates, excluding hidden and off-screen targets, with the eye's zoom", async () => {
  const { Scene, Group, Object3D, PerspectiveCamera } = createRequire(path.join(checkout, "packages/map-renderer/package.json"))("three");
  const scene = new Scene(), globe = new Group();
  globe.name = "globe";
  scene.add(globe);
  const camera = new PerspectiveCamera(90, 4 / 3, 0.1, 100);
  camera.position.z = 20;
  camera.updateMatrixWorld();
  const target = (name: string, x: number, z: number, parent = globe) => {
    const object = new Object3D();
    object.name = name;
    object.userData.id = name.split(":")[1];
    object.position.set(x, 0, z);
    parent.add(object);
    return object;
  };
  target("knowledge-point:front", 4, 2);
  target("knowledge-point:back", 0, -2);
  target("knowledge-point:offscreen", 30, 2);
  target("planet:island", -9, 8);
  const hidden = new Group();
  hidden.visible = false;
  globe.add(hidden);
  target("knowledge-point:hidden", 0, 2, hidden);
  scene.updateMatrixWorld(true);
  const state = { scene, camera, controls: { target: { x: 0, y: 0, z: 0 } }, size: { width: 800, height: 600 },
    gl: { domElement: { getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }) } } };
  const page = { evaluate: async (source: string) => runInNewContext(source, { globalThis: { __globe: state } }) } as unknown as Page;
  const found = await visibleGlobeTargets(page);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  assert.deepEqual(JSON.parse(JSON.stringify(found), (_key, value) => typeof value === "number" ? round(value) : value), {
    zoom: 15,
    dots: [{ id: "front", x: round(500 + 400 / 6), y: 350 }],
    islands: [{ id: "island", x: 275, y: 350 }],
  });
  assert.equal((await visibleGlobeTargets(page, { x: 0.1, y: 0.6 })).dots.length, 0);
  globe.rotation.y = Math.PI;
  scene.updateMatrixWorld(true);
  assert.deepEqual(Array.from((await visibleGlobeTargets(page)).dots, dot => dot.id), ["back"]);
  await assert.rejects(visibleGlobeTargets({ evaluate: async (source: string) => runInNewContext(source, { globalThis: {} }) } as unknown as Page), /capture.*globe/i);
});

test("14.23 · a capture wheels the perspective eye to a target zoom and back, and refuses an unreachable zoom", async () => {
  const camera = { isPerspectiveCamera: true, fov: 90, zoom: 1, position: { x: 0, y: 0, z: 3 + 150 } };
  const state = { camera, controls: { target: { x: 0, y: 0, z: 3 }, minDistance: 10, maxDistance: 3000 }, size: { width: 800, height: 600 },
    gl: { domElement: { getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }) } } };
  const evaluate = async (source: string) => runInNewContext(source, { globalThis: { __globe: state } });
  const moves: number[][] = [], wheels: number[] = [];
  const page = { evaluate,
    mouse: { move: async (x: number, y: number) => { moves.push([x, y]); }, wheel: async (_x: number, y: number) => { wheels.push(y); camera.position.z = 3 + (camera.position.z - 3) * (y < 0 ? 0.95 : 1 / 0.95); } },
    waitForFunction: async (source: string) => { assert.ok(await evaluate(source), "wait until the wheel moved the eye"); },
  } as unknown as Page;
  const close = 2 / 0.95 ** 8;
  assert.ok(Math.abs(await zoomGlobe(page, close) - close) < 1e-9);
  assert.equal(wheels.length, 8);
  assert.equal(camera.zoom, 1, "a zoom moves the eye, never the lens");
  assert.deepEqual(moves[0], [500, 350]);
  assert.ok(Math.abs(await zoomGlobe(page, 2, { x: 580, y: 350 }) - 2) < 1e-9);
  assert.equal(wheels.length, 16);
  await assert.rejects(zoomGlobe(page, 31), /outside.*0\.1.*30/);
  await assert.rejects(zoomGlobe(page, Number.NaN), /positive.*finite/);
  assert.equal(wheels.length, 16, "bad targets never send a wheel event");
  page.waitForFunction = async () => { throw new Error("wheel blocked by an overlay"); };
  await assert.rejects(zoomGlobe(page, close), /wheel did not change zoom.*canvas receives the pointer/);
});

test("a call the fake bridge cannot answer fails at once, naming the method", async () => {
  const bridge = fakeBridge({ listProjects: async () => ["storytree"] });
  assert.deepEqual(await bridge.call("listProjects", []), ["storytree"]);
  await assert.rejects(bridge.call("heldOnQuestion", []), /heldOnQuestion/);
  await assert.rejects(bridge.unanswered, /the fake bridge does not answer heldOnQuestion/);
});

test("a bridge method the capture left unanswered gets a safe answer, and the fake records the page asked for it", async () => {
  const bridge = fakeBridge({ listProjects: async () => ["storytree"] });
  await bridge.call("listProjects", []);
  assert.deepEqual(await bridge.call("readSignIn", []), { available: false, on: false });
  const window = await bridge.call("windowReading", ["storytree", "s1"]) as { session: string; absent?: string };
  assert.equal(window?.session, "s1");
  assert.ok(window?.absent);
  assert.deepEqual(bridge.defaulted, ["readSignIn", "windowReading"]);
});

test("14.13 · a capture that seeds its lines through linesSince shows them on a first start that asks linesStart", async () => {
  const claimed = { seq: 1, session: "s1", kind: "claimed" };
  const asked = { seq: 2, session: "s1", kind: "asked" };
  const bridge = fakeBridge({ linesSince: async (_, cursor) => (cursor === 0 ? { lines: [claimed, asked], cursor: 2 } : { lines: [], cursor }) as never });
  assert.deepEqual(await bridge.call("linesStart", ["storytree", ["claimed"]]), { lines: [claimed], sessions: [claimed, asked], claims: [claimed, asked], cursor: 2 });
  assert.deepEqual(bridge.defaulted, ["linesStart"]);
  assert.deepEqual(await fakeBridge({}).call("linesStart", ["storytree", ["claimed"]]), { lines: [], sessions: [], claims: [], cursor: 0 });
});

test("14.14 · a capture's stand-in bridge answers a page's ask for a session's deciding lines from the capture's linesSince lines of that session", async () => {
  const back = { seq: 1, session: "back", kind: "session-named" };
  const other = { seq: 2, session: "other", kind: "asked" };
  const bridge = fakeBridge({ linesSince: async (_, cursor) => (cursor === 0 ? { lines: [back, other], cursor: 2 } : { lines: [], cursor }) as never });
  assert.deepEqual(await bridge.call("sessionLines", ["storytree", ["back"]]), [back]);
  assert.deepEqual(bridge.defaulted, ["sessionLines"]);
  assert.deepEqual(await fakeBridge({}).call("sessionLines", ["storytree", ["back"]]), []);
});

test("14.18 · a capture can answer as an installed copy whose updater is idle or has a build waiting, every update choice available", async () => {
  const idle = fakeBridge(installedUpdates("idle"));
  assert.equal((await idle.call("checkForUpdates", ["status"]) as { phase: string }).phase, "idle");
  for (const read of ["readInstallChoice", "readReleaseChannel", "readSignIn"]) assert.equal((await idle.call(read, []) as { available: boolean }).available, true, read);
  assert.deepEqual(idle.defaulted, []);
  const waiting = await fakeBridge(installedUpdates("waiting")).call("checkForUpdates", ["status"]) as { phase: string; nextBuild?: string };
  assert.equal(waiting.phase, "pending");
  assert.ok(waiting.nextBuild, "the build waiting is named");
});

test("seeding a capability landed makes the work states read it landed", async () => {
  const lines: Line[] = [];
  const log = { append: async (project: string, line: NewLine) => { const kept = { ...line, project, seq: lines.length + 1, at: new Date().toISOString() } as Line; lines.push(kept); return kept; } };
  await seedWorkStates(log, "storytree", { capability_a: "landed", capability_b: "in-progress", capability_c: "planned" });
  const states = workStates(lines);
  assert.equal(states.part("capability_a"), "landed");
  assert.equal(states.part("capability_b"), "in-progress");
  assert.equal(states.part("capability_c"), "planned");
});

test("browser-pictures 4.1 · an evidence build writes its bundle to the checkout's ignored build folder, leaving nothing new beside the evidence it serves", () => {
  const files = (folder: string) => readdirSync(folder, { recursive: true }).map(String).sort();
  for (const [name, args, build] of [["sessions-list", [], "production"], ["view/pathway-repair", [checkout, "2-18-check"], "2-18-check"]] as const) {
    const folder = path.join(checkout, "packages", "map-renderer", "testing", name);
    const before = files(folder);
    execFileSync(process.execPath, ["--import", "tsx", path.join(folder, "build.mjs"), ...args], { cwd: checkout, stdio: "pipe" });
    try {
      assert.deepEqual(files(folder), before, `${name}'s build left files beside its evidence`);
      const built = buildFolder(folder, build);
      assert.ok(files(built).includes("renderer.js"), `${name}'s bundle is in ${built}`);
      assert.ok(path.relative(path.join(checkout, "packages"), built).startsWith(".."), "the build folder is outside every package");
      execFileSync("git", ["check-ignore", "-q", built], { cwd: checkout });
    } finally { rmSync(buildFolder(folder, build), { recursive: true, force: true }); }
  }
  assert.notEqual(buildFolder(path.join(checkout, "packages", "forest", "evidence", "a")), buildFolder(path.join(checkout, "packages", "forest-world", "evidence", "a")), "two evidence folders get two build folders");
});

test("14.8 · the capture kit's build holds every file its page names, the road worker's script included", { timeout: 120_000 }, async t => {
  const dist = mkdtempSync(path.join(tmpdir(), "storytree-capture-build-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  await buildCapture({ dist });
  const page = readFileSync(path.join(dist, "index.html"), "utf8");
  const named = [...page.matchAll(/(?:src|href)="([^"]+)"|name="storytree-road-worker" content="([^"]+)"/g)].map(m => m[1] ?? m[2] ?? "");
  assert.ok(named.includes("road-worker.js"), "the page names its road worker");
  assert.deepEqual(named.filter(file => !existsSync(path.join(dist, file))), [], "every file the page names is built beside it");
});

test("14.9 · the capture kit's page runs React's production build, as the shipped app's does", { timeout: 120_000 }, async t => {
  const dist = mkdtempSync(path.join(tmpdir(), "storytree-capture-build-"));
  t.after(() => removeTemp(dist));
  await buildCapture({ dist });
  const bundle = readFileSync(path.join(dist, "renderer.js"), "utf8");
  assert.ok(bundle.includes("react-dom.production"), "the capture's page carries React DOM's production build");
  assert.ok(!bundle.includes("react-dom.development"), "and not its development build");
});
