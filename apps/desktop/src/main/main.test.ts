import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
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
setImmediate(() => process.exit(0));
`;

const RUNNING_STAND_IN = `
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const perf = require("node:perf_hooks");
const path = require("node:path");
const dir = path.dirname(process.argv[2]);
const anything = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : anything, apply: () => anything, construct: () => anything });
const standIn = (target) => new Proxy(target, { get: (own, key) => key === "then" ? undefined : key in own ? own[key] : anything });
const startCheck = process.argv.includes("--start-check");
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;
const heldWaits = new Map();
let exitOnceSettled = false;
let waitsAtQuit;
let trays = 0;
let triesAfterQuit = 0;
let letToolEnd;
let exitedWhileHeld;
const childProcess = require("node:child_process");
const holdingPostgres = { ...childProcess, spawn: (command, ...rest) => {
  const tool = path.basename(command).replace(/\\.exe$/i, "");
  if (exitedWhileHeld !== undefined || !["initdb", "pg_ctl", "postgres"].includes(tool)) return childProcess.spawn(command, ...rest);
  const held = new EventEmitter();
  exitedWhileHeld = false;
  letToolEnd = () => {
    letToolEnd = undefined;
    held.emit("exit", 1);
  };
  process.send({ held: tool });
  return held;
} };
const fs = require("node:fs");
const readFile = fs.readFileSync;
fs.readFileSync = (file, ...rest) => {
  if (exitOnceSettled && String(file).endsWith("settings.json")) triesAfterQuit += 1;
  return readFile(file, ...rest);
};
const quitAndEndTheHeldWaits = () => {
  exitOnceSettled = true;
  waitsAtQuit = heldWaits.size;
  globalThis.setTimeout = realSetTimeout;
  app.emit("before-quit", { preventDefault() {} });
  for (const [timer, end] of heldWaits) {
    realClearTimeout(timer);
    end();
  }
  heldWaits.clear();
};
let libraryFailed = false;
const sayError = console.error;
console.error = (...parts) => {
  sayError(...parts);
  if (String(parts[0]).includes("library could not be opened")) libraryFailed = true;
};
const windows = [];
const powerMonitor = standIn(new EventEmitter());
const BrowserWindow = function () {
  let destroyed = false;
  const window = Object.assign(new EventEmitter(), {
    webContents: standIn({ executeJavaScript: async () => "" }),
    loadURL: async (url) => { process.send({ loaded: url }); if (startCheck) window.emit("unresponsive"); },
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
  getAppPath: () => {
    if (process.env.STAND_IN_QUITS_AS_BUILD_IS_READ && libraryFailed && waitsAtQuit === undefined) quitAndEndTheHeldWaits();
    return process.env.STAND_IN_APP_PATH ?? dir;
  },
  getPath: () => dir,
  isReady: () => true,
  requestSingleInstanceLock: () => true,
  whenReady: () => Promise.resolve(),
  exit: (code) => {
    if (letToolEnd !== undefined) exitedWhileHeld = true;
    if (!startCheck && !exitOnceSettled) process.exit(code);
    process.exitCode = code;
    process.channel.unref();
  },
}));
const Tray = function () { trays += 1; return anything; };
const electron = standIn({ app, BrowserWindow, powerMonitor, Tray });
process.on("exit", () => {
  const write = (file, value) => fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
  write("destroyed.json", windows.map((window) => window.isDestroyed()));
  write("quit.json", { waitsAtQuit, triesAfterQuit, trays, exitedWhileHeld });
});
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return electron;
  if (request === "node:child_process" && process.env.STAND_IN_HOLDS_POSTGRES) return holdingPostgres;
  return load.call(this, request, ...rest);
};
const delays = [];
perf.monitorEventLoopDelay = (options) => {
  const resolution = options?.resolution ?? 10;
  let enabled = false;
  const delay = {
    max: 0,
    enable: () => { enabled = true; return true; },
    disable: () => { enabled = false; return true; },
    reset: () => { if (delay.max > 0) process.send({ stallRead: true }); delay.max = 0; },
    meet: (ms) => { if (enabled) delay.max = Math.max(delay.max, (ms + resolution) * 1e6); },
  };
  delays.push(delay);
  return delay;
};
const meet = (ms) => delays.forEach((delay) => delay.meet(ms));
process.on("message", ([say, ms]) => {
  if (say === "stop responding") windows[0].emit("unresponsive");
  if (say === "sleep through a delay") {
    powerMonitor.emit("suspend");
    meet(ms);
    powerMonitor.emit("resume");
  }
  if (say === "delay") meet(ms);
  if (say === "quit, ending the pending waits at once") quitAndEndTheHeldWaits();
  if (say === "quit, then let the held tool end") {
    app.emit("before-quit", { preventDefault() {} });
    setImmediate(() => letToolEnd?.());
  }
  if (say === "delay, then quit") {
    meet(ms);
    app.emit("before-quit", { preventDefault() {} });
  }
});
require(process.argv[2]);
if (process.env.STAND_IN_HOLDS_WAITS) {
  globalThis.setTimeout = (run, ms, ...rest) => {
    if (!(ms >= 1000)) return realSetTimeout(run, ms, ...rest);
    const timer = realSetTimeout(() => {}, 2 ** 31 - 1);
    heldWaits.set(timer, () => run(...rest));
    return timer;
  };
  globalThis.clearTimeout = (timer) => { heldWaits.delete(timer); realClearTimeout(timer); };
}
`;

const unresponsive = { name: "freeze", response: 0, longFrames: 0, longestFrame: 0, settled: 0, progress: false, freeze: { side: "main", kind: "unresponsive" } };
const stall = (longestFrame: number) => ({ name: "freeze", response: 0, longFrames: 1, longestFrame, settled: 0, progress: false, freeze: { side: "main", kind: "stall" } });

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

async function libraryThatRefusesThePassword(t: TestContext) {
  const fields = Buffer.from("SFATAL\0C28P01\0Mpassword authentication failed\0\0");
  const head = Buffer.from("E\0\0\0\0");
  head.writeInt32BE(fields.length + 4, 1);
  const server = createServer((connection) => {
    connection.on("error", () => {});
    connection.once("data", () => connection.end(Buffer.concat([head, fields])));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  return `postgres://nobody@127.0.0.1:${(server.address() as AddressInfo).port}/none`;
}

async function running(t: TestContext, args: string[] = [], set: Record<string, string> = {}, address = "postgres://nobody@127.0.0.1:1/none") {
  const { dist, runner, home, bundle, stopWith } = await bundledMain(t, RUNNING_STAND_IN);
  mkdirSync(home);
  const library = address === "local" ? { location: "local" } : { location: "postgres", address };
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library }));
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
  let held: string | undefined;
  child.on("message", (heard: { loaded?: string; stallRead?: boolean; held?: string }) => {
    if (heard.held !== undefined) held = heard.held;
    if (heard.loaded !== undefined) loaded.push(heard.loaded);
    if (heard.stallRead) stallRead = true;
  });
  const freezes = () => {
    const file = path.join(home, "lag-readings.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").split("\n").slice(0, -1).map((line) => {
      const { at: _at, version: _version, ...reading } = JSON.parse(line) as { at: string; version: string };
      return reading;
    });
  };
  const until = <T>(check: () => T, what: string, budgetMs = 10_000) => waitUntil(() => {
    const found = check();
    if (!found && child.exitCode !== null) throw new Error(`the app exited with code ${child.exitCode} before ${what}: ${said}`);
    return found;
  }, budgetMs, what);
  const destroyed = () => JSON.parse(readFileSync(path.join(dist, "destroyed.json"), "utf8")) as boolean[];
  const atExit = () => JSON.parse(readFileSync(path.join(dist, "quit.json"), "utf8")) as { waitsAtQuit?: number; triesAfterQuit: number; trays: number; exitedWhileHeld?: boolean };
  return { say: (what: string, ms = 0) => child.send([what, ms]), until, loaded, freezes, stallRead: () => stallRead, held: () => held, destroyed, atExit, exited, said: () => said };
}

test("1.27 · a second start while the app is open hands over to it: it quits at once, never waiting to be ready, so it opens no window and starts no database", { timeout: 120_000 }, async (t) => {
  const { dist, runner, home, bundle } = await bundledMain(t, STAND_IN);
  const out = execFileSync(process.execPath, [runner, bundle], { encoding: "utf8", env: { ...process.env, STORYTREE_HOME: home }, cwd: dist });
  const asked = JSON.parse(/^ASKED (.*)$/m.exec(out)![1]!) as string[];
  assert.deepEqual(asked.filter((one) => one !== "requestSingleInstanceLock"), ["quit"]);
  assert.ok(!existsSync(path.join(home, "pgdata")), "no database was started");
  assert.ok(!existsSync(path.join(home, "app.json")), "the open app's launch record is left alone");
});

test("5.10 · 5.11 · 5.2 · 5.13 · 1.7 · the desktop app lets every page it loads mount its recorder, records its window that stops responding and a delay of its main process's event loop as a stall of that length, but none for a delay met between the computer's suspend and resume, hands over when it quits the stalls it still holds, one met since its last read included, and destroys its window as it goes", { timeout: 120_000 }, async (t) => {
  const app = await running(t);
  await app.until(() => app.loaded.length > 1, "a window to open its page and load it again", 30_000);
  assert.deepEqual(app.loaded.map(recorderAsked), app.loaded.map(() => null), app.loaded.join(", "));
  app.say("stop responding");
  await app.until(() => app.freezes().length > 0, "the window's unresponsive reading");
  assert.deepEqual(app.freezes(), [unresponsive]);
  app.say("sleep through a delay", 3_600_000);
  app.say("delay", 437);
  await app.until(() => app.stallRead(), "the delay to be read as a stall");
  app.say("delay, then quit", 612);
  assert.equal(await app.exited, 0, app.said());
  assert.deepEqual(app.freezes(), [unresponsive, stall(437), stall(612)], app.said());
  assert.deepEqual(app.destroyed(), [true], "the window it opened was destroyed");
});

test("1.7 · 1.50 · quitting while the app is still trying to reach its library makes no further try and opens no window, even when the pending retry wait ends at once, so it exits with every window it opened destroyed", { timeout: 120_000 }, async (t) => {
  const app = await running(t, [], { STAND_IN_HOLDS_WAITS: "yes" });
  await app.until(() => app.loaded.length > 0, "a window to open its page while the library is being tried", 30_000);
  app.say("quit, ending the pending waits at once");
  assert.equal(await app.exited, 0, app.said());
  assert.deepEqual(app.atExit(), { waitsAtQuit: 1, triesAfterQuit: 0, trays: 0 }, app.said());
  assert.deepEqual(app.destroyed(), [true], app.said());
});

test("1.7 · 1.50 · a quit that comes while the build is being read, after the library failed for good, opens nothing after it: no tray and no window", { timeout: 120_000 }, async (t) => {
  const library = await libraryThatRefusesThePassword(t);
  const app = await running(t, [], { STAND_IN_QUITS_AS_BUILD_IS_READ: "yes" }, library);
  assert.equal(await app.exited, 0, app.said());
  assert.match(app.said(), /library could not be opened.*refused the password/, app.said());
  assert.deepEqual(app.atExit(), { waitsAtQuit: 0, triesAfterQuit: 0, trays: 0 }, app.said());
  assert.deepEqual(app.destroyed(), [], app.said());
});

test("1.51 · a quit asked while the app's local Postgres is still starting does not ask the app to exit until that start has ended", { timeout: 120_000 }, async (t) => {
  const desktop = fileURLToPath(new URL("../..", import.meta.url));
  const app = await running(t, [], { STAND_IN_HOLDS_POSTGRES: "yes", STAND_IN_APP_PATH: desktop }, "local");
  await app.until(() => app.held(), "the start of the local Postgres to run its first tool", 30_000);
  app.say("quit, then let the held tool end");
  assert.equal(await app.exited, 0, app.said());
  assert.equal(app.atExit().exitedWhileHeld, false, `the app asked to exit while ${app.held()} was still running: ${app.said()}`);
});

test("5.13 · 5.2 · a start with the lag recorder off tells every page it loads into its window, the reload included, to mount no recorder, and writes no freeze for a window that stops responding or a delay of its main process's event loop, its quit included", { timeout: 120_000 }, async (t) => {
  const app = await running(t, [], { STORYTREE_LAG_RECORDER: "off" });
  await app.until(() => app.loaded.length > 1, "a window to open its page and load it again", 30_000);
  assert.deepEqual(app.loaded.map(recorderAsked), app.loaded.map(() => "off"), app.loaded.join(", "));
  app.say("stop responding");
  app.say("delay, then quit", 612);
  assert.equal(await app.exited, 0, app.said());
  assert.deepEqual(app.freezes(), [], app.said());
});

test("5.13 · a start check's page is told to mount no lag recorder, and its window that stops responding writes no freeze", { timeout: 120_000 }, async (t) => {
  const app = await running(t, ["--start-check", "--page-check"]);
  assert.equal(await app.exited, 0, app.said());
  assert.deepEqual(app.loaded, ["storytree-app://page/index.html?lag-recorder=off"]);
  assert.deepEqual(app.freezes(), [], app.said());
});
