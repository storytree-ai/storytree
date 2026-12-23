import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { mainBuild } from "./bundles.js";

const STAND_IN = `
const Module = require("node:module");
const asked = [];
const record = (name) => (...args) => { asked.push(name); return undefined; };
const anything = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : anything, apply: () => anything, construct: () => anything });
const app = new Proxy({
  isPackaged: false,
  getVersion: () => "0.0.0",
  getAppPath: () => process.cwd(),
  isReady: () => false,
  requestSingleInstanceLock: () => { asked.push("requestSingleInstanceLock"); return false; },
  quit: record("quit"),
  exit: record("exit"),
  whenReady: () => { asked.push("whenReady"); return new Promise(() => {}); },
}, { get: (target, key) => key in target ? target[key] : anything });
const BrowserWindow = function () { asked.push("new BrowserWindow"); return anything; };
BrowserWindow.getAllWindows = () => [];
const electron = new Proxy({ app, BrowserWindow }, { get: (target, key) => key in target ? target[key] : anything });
const load = Module._load;
Module._load = function (request, ...rest) { return request === "electron" ? electron : load.call(this, request, ...rest); };
process.on("exit", () => process.stdout.write("\\nASKED " + JSON.stringify(asked) + "\\n"));
require(process.argv[2]);
setTimeout(() => process.exit(0), 500);
`;

const RUNNING_STAND_IN = `
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const perf = require("node:perf_hooks");
const path = require("node:path");
const dir = path.dirname(process.argv[2]);
const anything = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : anything, apply: () => anything, construct: () => anything });
const standIn = (target) => new Proxy(target, { get: (own, key) => key === "then" ? undefined : key in own ? own[key] : anything });
const windows = [];
const powerMonitor = standIn(new EventEmitter());
const BrowserWindow = function () {
  let destroyed = false;
  const window = Object.assign(new EventEmitter(), {
    webContents: standIn({ executeJavaScript: async () => "" }),
    loadURL: async (url) => { process.send({ loaded: url }); },
    isDestroyed: () => destroyed,
    destroy: () => { destroyed = true; },
    isVisible: () => false,
  });
  windows.push(window);
  return standIn(window);
};
BrowserWindow.getAllWindows = () => windows.map(standIn);
const app = standIn(Object.assign(new EventEmitter(), {
  isPackaged: false,
  getVersion: () => "0.0.0",
  getAppPath: () => dir,
  getPath: () => dir,
  isReady: () => true,
  requestSingleInstanceLock: () => true,
  whenReady: () => Promise.resolve(),
  exit: (code) => process.exit(code),
}));
const electron = standIn({ app, BrowserWindow, powerMonitor });
process.on("exit", () => require("node:fs").writeFileSync(path.join(dir, "destroyed.json"), JSON.stringify(windows.map((window) => window.isDestroyed()))));
const load = Module._load;
Module._load = function (request, ...rest) { return request === "electron" ? electron : load.call(this, request, ...rest); };
let histogram, held = false;
const monitor = perf.monitorEventLoopDelay;
perf.monitorEventLoopDelay = (options) => {
  histogram = monitor(options);
  const reset = histogram.reset.bind(histogram);
  histogram.reset = () => { reset(); if (held) process.send({ stallRead: true }); };
  return histogram;
};
const whenMeasuring = (then) => histogram === undefined || histogram.count === 0 ? setImmediate(whenMeasuring, then) : then();
const block = (ms) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};
process.on("message", (say) => {
  if (say === "stop responding") windows[0].emit("unresponsive");
  if (say === "sleep, then hold the loop") whenMeasuring(() => {
    powerMonitor.emit("suspend");
    block(2000);
    powerMonitor.emit("resume");
    whenMeasuring(() => { block(400); held = true; });
  });
  if (say === "quit") app.emit("before-quit", { preventDefault() {} });
});
require(process.argv[2]);
`;

async function bundledMain(t: TestContext, standIn: string) {
  const dist = mkdtempSync(path.join(tmpdir(), "storytree-main-"));
  let ended: (() => Promise<unknown>) | undefined;
  t.after(async () => {
    await ended?.();
    await removeTemp(dist);
  });
  const main = mainBuild(dist);
  await build({
    ...main,
    entryPoints: [fileURLToPath(new URL("../door/main.ts", import.meta.url))],
    define: { ...main.define, STORYTREE_JOURNEY_KEY: "undefined", STORYTREE_WORKOS_CLIENT_ID: "undefined" },
    logLevel: "silent",
  });
  const runner = path.join(dist, "run.cjs");
  writeFileSync(runner, standIn);
  return { dist, runner, home: path.join(dist, "home"), bundle: path.join(dist, "main.cjs"), stopWith: (end: () => Promise<unknown>) => { ended = end; } };
}

const recorderAsked = (url: string) => new URL(url).searchParams.get("lag-recorder");

async function running(t: TestContext, args: string[] = [], set: Record<string, string> = {}) {
  const { dist, runner, home, bundle, stopWith } = await bundledMain(t, RUNNING_STAND_IN);
  mkdirSync(home);
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: "postgres://nobody@127.0.0.1:1/none" } }));
  const inherited = Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR"].flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]]));
  const env = { ...inherited, HOME: dist, USERPROFILE: dist, APPDATA: dist, LOCALAPPDATA: dist, XDG_CONFIG_HOME: dist, STORYTREE_HOME: home, PGPASSWORD: "none", ...set };
  const child = spawn(process.execPath, [runner, bundle, ...args], { env, cwd: dist, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let said = "";
  child.stdout!.on("data", (chunk: Buffer) => { said += chunk.toString("utf8"); });
  child.stderr!.on("data", (chunk: Buffer) => { said += chunk.toString("utf8"); });
  const exited = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
  stopWith(async () => {
    child.kill("SIGKILL");
    await exited;
  });
  const loaded: string[] = [];
  let stallRead = false;
  child.on("message", (heard: { loaded?: string; stallRead?: boolean }) => {
    if (heard.loaded !== undefined) loaded.push(heard.loaded);
    if (heard.stallRead) stallRead = true;
  });
  const freezes = () => {
    const file = path.join(home, "lag-readings.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").split("\n").filter((line) => line !== "").map((line) => {
      const { at: _at, version: _version, ...reading } = JSON.parse(line) as { at: string; version: string; longestFrame: number; freeze?: { side: string; kind: string } };
      return reading;
    });
  };
  const until = <T>(check: () => T, what: string, budgetMs = 10_000) => waitUntil(() => {
    const found = check();
    if (!found && child.exitCode !== null) throw new Error(`the app exited with code ${child.exitCode} before ${what}: ${said}`);
    return found;
  }, budgetMs, what);
  const destroyed = () => JSON.parse(readFileSync(path.join(dist, "destroyed.json"), "utf8")) as boolean[];
  return { say: (what: string) => child.send(what), until, loaded, freezes, stallRead: () => stallRead, destroyed, exited, said: () => said };
}

test("1.27 · a second start while the app is open hands over to it: it quits at once, never waiting to be ready, so it opens no window and starts no database", { timeout: 120_000 }, async (t) => {
  const { dist, runner, home, bundle } = await bundledMain(t, STAND_IN);
  const out = execFileSync(process.execPath, [runner, bundle], { encoding: "utf8", env: { ...process.env, STORYTREE_HOME: home }, cwd: dist });
  const asked = JSON.parse(/^ASKED (.*)$/m.exec(out)![1]!) as string[];
  assert.deepEqual(asked.filter((one) => one !== "requestSingleInstanceLock"), ["quit"]);
  assert.ok(!existsSync(path.join(home, "pgdata")), "no database was started");
  assert.ok(!existsSync(path.join(home, "app.json")), "the open app's launch record is left alone");
});

test("5.10 · 5.11 · 5.2 · 5.13 · 1.7 · the desktop app lets every page it loads mount its recorder, records its window that stops responding and a real stall of its main process but none for a loop held while the computer sleeps, hands over the stall it still holds when it quits, and destroys its window as it goes", { timeout: 120_000 }, async (t) => {
  const app = await running(t);
  await app.until(() => app.loaded.length > 1, "a window to open its page and load it again", 30_000);
  assert.deepEqual(app.loaded.map(recorderAsked), app.loaded.map(() => null), app.loaded.join(", "));
  const unresponsive = () => app.freezes().filter((reading) => reading.freeze?.kind === "unresponsive");
  app.say("stop responding");
  await app.until(() => unresponsive().length > 0, "the window's unresponsive reading");
  assert.deepEqual(unresponsive(), [{ name: "freeze", response: 0, longFrames: 0, longestFrame: 0, settled: 0, progress: false, freeze: { side: "main", kind: "unresponsive" } }]);
  app.say("sleep, then hold the loop");
  await app.until(() => app.stallRead(), "the held loop to be read as a stall");
  const before = app.freezes().length;
  app.say("quit");
  assert.equal(await app.exited, 0, app.said());
  const asleep = app.freezes().filter((reading) => reading.freeze?.kind === "stall" && reading.longestFrame >= 1500);
  assert.deepEqual(asleep, [], "the 2000 ms the loop was held while the computer slept is no stall");
  const handedOver = app.freezes().slice(before);
  const stall = handedOver.find((reading) => reading.longestFrame >= 380);
  assert.ok(stall !== undefined, `the stall of 400 ms held until the quit was handed over then: ${JSON.stringify(handedOver)}`);
  assert.deepEqual(stall, { name: "freeze", response: 0, longFrames: 1, longestFrame: stall.longestFrame, settled: 0, progress: false, freeze: { side: "main", kind: "stall" } });
  assert.deepEqual(app.destroyed(), [true], "the one window it opened was destroyed");
});

test("5.13 · 5.2 · a start with the lag recorder off tells every page it loads into its window, the reload included, to mount no recorder", { timeout: 120_000 }, async (t) => {
  const app = await running(t, [], { STORYTREE_LAG_RECORDER: "off" });
  await app.until(() => app.loaded.length > 1, "a window to open its page and load it again", 30_000);
  assert.deepEqual(app.loaded.map(recorderAsked), app.loaded.map(() => "off"), app.loaded.join(", "));
});

test("5.13 · a start check's page is told to mount no lag recorder", { timeout: 120_000 }, async (t) => {
  const app = await running(t, ["--start-check", "--page-check"]);
  assert.equal(await app.exited, 0, app.said());
  assert.deepEqual(app.loaded, ["storytree-app://page/index.html?lag-recorder=off"]);
});
