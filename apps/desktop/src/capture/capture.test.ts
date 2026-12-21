import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import type { Page } from "playwright-core";

import type { Line, NewLine } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";
import { removeTemp } from "@storytree/test-waits";

import { buildCapture, buildFolder, captureOutput, fakeBridge, fallbackChromium, installedUpdates, launch, launchFailure, launchPlan, outputFolder, seedWorkStates, visibleGlobeTargets, zoomGlobe } from "./index.js";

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

test("on Windows, launch finds Playwright and Chromium from the checkout, with no /home path", () => {
  const plan = launchPlan({ env: {}, platform: "win32" });
  assert.equal(plan.module, "playwright-core");
  assert.equal(plan.options.executablePath, undefined);
  assert.doesNotMatch(JSON.stringify(plan), /\/home\//);
});

test("on Windows, a Playwright named by path is imported by its file URL", () => {
  const plan = launchPlan({ env: { CAPTURE_PLAYWRIGHT: "C:\\tools\\playwright-core\\index.mjs", CAPTURE_CHROMIUM: "C:\\tools\\chrome.exe" }, platform: "win32" });
  assert.equal(plan.module, "file:///C:/tools/playwright-core/index.mjs");
  assert.equal(plan.options.executablePath, "C:\\tools\\chrome.exe");
});

test("a capture launches an installed browser channel when one is named, and a Chromium named by path wins over it", () => {
  assert.equal(launchPlan({ env: { CAPTURE_CHANNEL: "chrome" }, platform: "linux" }).options.channel, "chrome");
  assert.equal(launchPlan({ env: {}, platform: "linux" }).options.channel, undefined);
  const named = launchPlan({ env: { CAPTURE_CHANNEL: "chrome", CAPTURE_CHROMIUM: "/opt/chromium" }, platform: "linux" }).options;
  assert.equal(named.executablePath, "/opt/chromium");
  assert.equal(named.channel, undefined);
});

test("14.10 · when the Chromium Playwright pins is missing, a capture launches the newest one its browsers folder holds, unless one is named", t => {
  const browsers = mkdtempSync(path.join(tmpdir(), "capture-browsers-"));
  t.after(() => rmSync(browsers, { recursive: true, force: true }));
  const install = (relative: string) => {
    mkdirSync(path.dirname(path.join(browsers, relative)), { recursive: true });
    writeFileSync(path.join(browsers, relative), "");
  };
  const pinned = path.join(browsers, "chromium-1223", "chrome-linux64", "chrome");
  const plain = launchPlan({ env: {}, platform: "linux" }).options;
  assert.equal(fallbackChromium(plain, path.join(browsers, "absent", "chromium-1223", "chrome-linux64", "chrome")), undefined);
  install("chromium-1194/chrome-linux64/chrome");
  install("chromium-1243/chrome-linux64/chrome");
  assert.equal(fallbackChromium(plain, pinned), path.join(browsers, "chromium-1243", "chrome-linux64", "chrome"));
  install("chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell");
  assert.equal(fallbackChromium(plain, pinned), path.join(browsers, "chromium_headless_shell-1243", "chrome-headless-shell-linux64", "chrome-headless-shell"));
  assert.equal(fallbackChromium(launchPlan({ env: { CAPTURE_CHROMIUM: "/opt/chromium" }, platform: "linux" }).options, pinned), undefined);
  assert.equal(fallbackChromium(launchPlan({ env: { CAPTURE_CHANNEL: "chrome" }, platform: "linux" }).options, pinned), undefined);
  install("chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell");
  assert.equal(fallbackChromium(plain, pinned), undefined);
});

test("14.11 · a launch that finds no Chromium in the pinned one's place fails naming CAPTURE_CHROMIUM and what the browsers folder holds", async t => {
  const browsers = mkdtempSync(path.join(tmpdir(), "capture-browsers-"));
  t.after(() => rmSync(browsers, { recursive: true, force: true }));
  const pinned = path.join(browsers, "chromium-1223", "chrome-linux64", "chrome");
  const plain = launchPlan({ env: {}, platform: "linux" }).options;
  const playwrights = new Error("browserType.launch: Executable doesn't exist");
  const message = (error: unknown) => (error as Error).message;
  assert.match(message(launchFailure(playwrights, plain, pinned)), /chromium_headless_shell-1223.*which is empty.*CAPTURE_CHROMIUM/s);
  mkdirSync(path.join(browsers, "firefox-1490"));
  mkdirSync(path.join(browsers, "chromium-1243"));
  const failure = launchFailure(playwrights, plain, pinned);
  assert.match(message(failure), /which holds chromium-1243, firefox-1490.*CAPTURE_CHROMIUM.*Executable doesn't exist/s);
  assert.equal((failure as Error).cause, playwrights);
  assert.equal(launchFailure(playwrights, launchPlan({ env: { CAPTURE_CHROMIUM: "/opt/chromium" }, platform: "linux" }).options, pinned), playwrights);
  const stand = path.join(browsers, "playwright.mjs");
  writeFileSync(path.join(browsers, "pinned.txt"), pinned);
  writeFileSync(stand, `import { readFileSync } from "node:fs";\nconst pinned = readFileSync(new URL("./pinned.txt", import.meta.url), "utf8");\nexport const chromium = { executablePath: () => pinned, launch: async () => { throw new Error("Executable doesn't exist"); } };`);
  await assert.rejects(launch({ env: { CAPTURE_PLAYWRIGHT: stand }, platform: process.platform }), /which holds chromium-1243, firefox-1490.*CAPTURE_CHROMIUM/s);
  mkdirSync(path.join(browsers, "chromium_headless_shell-1223"));
  assert.equal(launchFailure(playwrights, plain, pinned), playwrights);
});

test("14.31 · a capture's browser launch that dies before any page loads is tried once more, and a second death fails naming the first crash, on the pinned Chromium and on a fallback one", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "capture-launch-retry-"));
  t.after(() => removeTemp(folder));
  const stand = (name: string, crashes: number, pinned = "/nowhere/chrome") => {
    const home = path.join(folder, name);
    mkdirSync(home);
    const calls = path.join(home, "calls.txt");
    writeFileSync(calls, "");
    writeFileSync(path.join(home, "playwright.mjs"), `import { appendFileSync, readFileSync } from "node:fs";\nconst calls = ${JSON.stringify(calls)};\nexport const chromium = { executablePath: () => ${JSON.stringify(pinned)}, launch: async options => { appendFileSync(calls, "x"); const call = readFileSync(calls, "utf8").length; if (call <= ${crashes}) throw new Error("browserType.launch: Target page, context or browser has been closed (crash " + call + ", signal=SIGSEGV)"); return { launched: call, executablePath: options.executablePath }; } };`);
    return { module: path.join(home, "playwright.mjs"), calls: () => readFileSync(calls, "utf8").length };
  };
  const run = (module: string) => launch({ env: { CAPTURE_PLAYWRIGHT: module }, platform: process.platform });
  const once = stand("once", 1);
  assert.deepEqual(await run(once.module), { launched: 2, executablePath: undefined });
  assert.equal(once.calls(), 2);
  const twice = stand("twice", 2);
  await assert.rejects(run(twice.module), /crash 1, signal=SIGSEGV/);
  assert.equal(twice.calls(), 2);
  const never = stand("never", 0);
  assert.deepEqual(await run(never.module), { launched: 1, executablePath: undefined });
  assert.equal(never.calls(), 1);

  const browsers = path.join(folder, "browsers");
  const fallback = path.join(browsers, "chromium-1243", "chrome-linux64", "chrome");
  mkdirSync(path.dirname(fallback), { recursive: true });
  writeFileSync(fallback, "");
  const pinned = path.join(browsers, "chromium-1223", "chrome-linux64", "chrome");
  const fallbackOnce = stand("fallback-once", 1, pinned);
  assert.deepEqual(await run(fallbackOnce.module), { launched: 2, executablePath: fallback });
  assert.equal(fallbackOnce.calls(), 2);
  const fallbackTwice = stand("fallback-twice", 2, pinned);
  await assert.rejects(run(fallbackTwice.module), /crash 1, signal=SIGSEGV/);
  assert.equal(fallbackTwice.calls(), 2);
});

test("a software-GL capture keeps GPU work in the browser process, and a hardware capture leaves it to Chromium", () => {
  assert.ok(launchPlan({ env: {}, platform: "darwin" }).options.args?.includes("--in-process-gpu"));
  assert.ok(!launchPlan({ env: {}, platform: "darwin" }, { softwareGL: false }).options.args?.includes("--in-process-gpu"));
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

test("a capture run to check it writes to a scratch folder, and re-takes into its own folder only when named", () => {
  const folder = path.join(checkout, "packages", "forest", "evidence", "sessions-list");
  const scratch = outputFolder(folder, { argv: ["node", "capture.mjs"], tmp: "/scratch" });
  assert.notEqual(scratch, folder);
  assert.ok(scratch.startsWith(path.join("/scratch", "")), scratch);
  assert.notEqual(outputFolder(path.join(checkout, "packages", "forest", "evidence", "wisps"), { argv: [], tmp: "/scratch" }), scratch, "two evidence folders get two scratch folders");
  assert.equal(outputFolder(folder, { argv: ["node", "capture.mjs", "--retake"], tmp: "/scratch" }), folder);
});

test("14.7 · a retaken capture names the evidence upload for its pictures, never a commit, as a check run names --retake", t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-retake-"));
  t.after(() => removeTemp(folder));
  const said: string[] = [];
  t.mock.method(console, "error", (line: string) => { said.push(line); });
  assert.equal(captureOutput(folder, { argv: ["node", "capture.mjs", "--retake"], tmp: folder }), folder);
  assert.match(said.join("\n"), /pnpm evidence:upload --pr <n>/, "a retake says its pictures go up with the evidence upload");
  said.length = 0;
  captureOutput(folder, { argv: ["node", "capture.mjs"], tmp: folder });
  assert.match(said.join("\n"), /--retake/, "a check run says how to retake");
  assert.match(said.join("\n"), /pnpm evidence:upload --pr <n>/, "and that a retake's pictures are uploaded");
});

test("14.19 · a capture run to check it starts its scratch folder empty, and keeps what it takes for the rest of the run", t => {
  const tmp = mkdtempSync(path.join(tmpdir(), "storytree-scratch-"));
  t.after(() => removeTemp(tmp));
  t.mock.method(console, "error", () => {});
  const run = { argv: ["node", "capture.mjs"], tmp };
  const folder = path.join(checkout, "packages", "forest", "evidence", "panel-picked-on-island");
  const scratch = outputFolder(folder, run);
  mkdirSync(path.join(scratch, "older"), { recursive: true });
  writeFileSync(path.join(scratch, "a-shot-no-longer-taken.png"), "stale");
  writeFileSync(path.join(scratch, "older", "measurements.json"), "stale");
  assert.equal(captureOutput(folder, run), scratch);
  assert.deepEqual(readdirSync(scratch), [], "an older run's pictures are gone before this run takes any");
  writeFileSync(path.join(scratch, "this-run.png"), "taken");
  captureOutput(folder, run);
  assert.deepEqual(readdirSync(scratch), ["this-run.png"], "a later call in the same run keeps what the run took");
});

test("14.19 · a capture run named by a prefix or label clears only its own scratch files, so side-by-side runs keep each other's", t => {
  const tmp = mkdtempSync(path.join(tmpdir(), "storytree-scratch-"));
  t.after(() => removeTemp(tmp));
  t.mock.method(console, "error", () => {});
  const run = { argv: ["node", "capture.mjs"], tmp, name: "before" };
  const folder = path.join(checkout, "packages", "forest", "evidence", "tunnel-depth");
  const scratch = outputFolder(folder, run);
  mkdirSync(scratch, { recursive: true });
  for (const file of ["before-tunnel-1.png", "before-measurements.json", "measurements-before.json", "after-tunnel-1.png", "after-measurements.json", "measurements-after.json"]) writeFileSync(path.join(scratch, file), "earlier");
  captureOutput(folder, run);
  assert.deepEqual(readdirSync(scratch).sort(), ["after-measurements.json", "after-tunnel-1.png", "measurements-after.json"], "the other run's pictures stay, this run's older ones go");
});

test("14.19 · a retake never empties the evidence folder it writes into", t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-retake-"));
  t.after(() => removeTemp(folder));
  t.mock.method(console, "error", () => {});
  writeFileSync(path.join(folder, "README.md"), "kept");
  captureOutput(folder, { argv: ["node", "capture.mjs", "--retake"], tmp: folder });
  assert.deepEqual(readdirSync(folder), ["README.md"]);
});

test("14.7 an evidence build writes its bundle to the checkout's ignored build folder, leaving nothing new beside the evidence it serves", () => {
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
