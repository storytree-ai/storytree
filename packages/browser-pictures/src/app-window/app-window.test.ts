import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp, scaled, waitUntil } from "@storytree/test-waits";

interface StandIn {
  readonly events: string[];
  readonly launches: { executablePath?: string; args?: string[]; env?: Record<string, string>; timeout?: number }[];
  readonly waits: unknown[];
  readonly app: object;
  readonly window: object;
  readonly hooks: { launching(options: { env?: Record<string, string> }): Promise<void>; closing(): Promise<void> };
}

const NAMED = { DISPLAY: ":4242" };

async function standInElectron(t: TestContext, firstWindow = "return window;"): Promise<StandIn> {
  const folder = mkdtempSync(path.join(tmpdir(), "app-window-"));
  t.after(() => removeTemp(folder));
  const module = path.join(folder, "playwright.mjs");
  writeFileSync(module, `export const events = [];
export const launches = [];
export const waits = [];
export const window = { name: "the first window" };
export const hooks = { launching: async () => {}, closing: async () => {} };
export const app = {
  firstWindow: async options => { events.push("window"); waits.push(options); ${firstWindow} },
  close: async () => { await new Promise(setImmediate); await hooks.closing(); events.push("closed"); },
  process: () => ({ pid: undefined, stdio: [] }),
  on() {}, once() {}, off() {},
};
export const _electron = { launch: async options => { events.push("launched"); launches.push(options); await hooks.launching(options); return app; } };
`);
  const before = process.env.CAPTURE_PLAYWRIGHT;
  process.env.CAPTURE_PLAYWRIGHT = module;
  t.after(() => {
    if (before === undefined) delete process.env.CAPTURE_PLAYWRIGHT;
    else process.env.CAPTURE_PLAYWRIGHT = before;
  });
  return import(pathToFileURL(module).href) as Promise<StandIn>;
}

test("7.1 · an app's window is opened from the executable, arguments and environment its caller names and handed to the caller, whose result comes back once the app is closed", async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  const executablePath = path.join(tmpdir(), "my app", "electron");
  const args = ["main file.js", "--profile=two words"];
  let handed: { app: unknown; window: unknown } | undefined;
  const result = await experimentalAppWindow({ executablePath, args, env: { ...NAMED, APP_DATA: "/the caller's data" } }, async opened => {
    handed = opened;
    electron.events.push("work started");
    await new Promise(setImmediate);
    electron.events.push("work ended");
    return { pictured: 2 };
  });
  assert.deepEqual(result, { pictured: 2 });
  assert.deepEqual(electron.events, ["launched", "window", "work started", "work ended", "closed"]);
  assert.equal(handed?.app, electron.app);
  assert.equal(handed?.window, electron.window);
  const [launched] = electron.launches;
  assert.equal(launched?.executablePath, executablePath);
  assert.deepEqual(launched?.args, args);
  assert.equal(launched?.env?.APP_DATA, "/the caller's data");
});

test("7.1 · when the caller's work fails, the app is closed and the work's own error comes back", async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  const failure = new Error("the button never appeared");
  await assert.rejects(experimentalAppWindow({ executablePath: "electron", env: NAMED }, async () => {
    await new Promise(setImmediate);
    throw failure;
  }), error => error === failure);
  assert.deepEqual(electron.events, ["launched", "window", "closed"]);
});

test("7.1 · an app that shows no window is closed and that failure comes back, the caller's work never started", async t => {
  const electron = await standInElectron(t, `throw new Error("no window appeared");`);
  const { experimentalAppWindow } = await import("./index.js");
  let started = false;
  await assert.rejects(experimentalAppWindow({ executablePath: "electron", env: NAMED }, async () => { started = true; }), /no window appeared/);
  assert.equal(started, false);
  assert.deepEqual(electron.events, ["launched", "window", "closed"]);
});

test("7.1 · a time limit the caller names bounds both the app's launch and the wait for its first window, and neither is given one when the caller names none", async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  await experimentalAppWindow({ executablePath: "electron", env: NAMED, timeoutMs: 4321 }, async () => {});
  await experimentalAppWindow({ executablePath: "electron", env: NAMED }, async () => {});
  assert.deepEqual(electron.launches.map(launched => [launched.timeout, "timeout" in launched]), [[4321, true], [undefined, false]]);
  assert.deepEqual(electron.waits, [{ timeout: 4321 }, {}]);
});

const linux = { timeout: scaled(60_000), skip: process.platform !== "linux" && "platform:linux: a virtual display is Linux's" };

function environment(t: TestContext, changes: Record<string, string | undefined>): void {
  const before = Object.keys(changes).map(name => [name, process.env[name]] as const);
  const set = ([name, value]: readonly [string, string | undefined]) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  t.after(() => before.forEach(set));
  Object.entries(changes).forEach(set);
}

function answers(display: string | undefined): Promise<boolean> {
  const number = /^:(\d+)(?:\.\d+)?$/.exec(display ?? "")?.[1];
  if (number === undefined) return Promise.resolve(false);
  return new Promise(resolve => {
    const socket = connect(`/tmp/.X11-unix/X${number}`);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

const ended = (display: string | undefined) => waitUntil(async () => !await answers(display), 10_000, `the virtual display ${display} to end`);

function opensWith(electron: StandIn): () => Record<string, string | undefined> {
  let opened: Record<string, string | undefined> = {};
  electron.hooks.launching = async options => { opened = { ...(options.env ?? process.env) }; };
  return () => opened;
}

test("7.2 · on Linux with no DISPLAY in the environment an app opens with, the app is given a virtual display that answers while its work runs and while it closes, and has ended afterwards", linux, async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  environment(t, { DISPLAY: ":4242", STORYTREE_STAND_IN: "the process's own" });
  const opened = opensWith(electron);
  for (const env of [{ APP_DATA: "the caller's data" }, undefined]) {
    if (env === undefined) delete process.env.DISPLAY;
    const answered: Record<string, boolean> = {};
    electron.hooks.closing = async () => { answered.closing = await answers(opened().DISPLAY); };
    await experimentalAppWindow({ executablePath: "electron", ...(env === undefined ? {} : { env }) }, async () => { answered.working = await answers(opened().DISPLAY); });
    const { DISPLAY } = opened();
    assert.match(DISPLAY ?? "no DISPLAY", /^:\d+(\.0)?$/);
    assert.notEqual(DISPLAY, ":4242");
    assert.deepEqual(answered, { working: true, closing: true }, DISPLAY);
    if (env === undefined) assert.equal(opened().STORYTREE_STAND_IN, "the process's own");
    else assert.equal(opened().APP_DATA, "the caller's data");
    await ended(DISPLAY);
  }
});

test("7.2 · the virtual display ends too when the app does not launch, shows no window, or the caller's work fails, and that failure comes back", linux, async t => {
  const failure = new Error("it failed");
  const fail = async () => { throw failure; };
  environment(t, { DISPLAY: undefined });
  for (const [stage, firstWindow] of [["launch", "return window;"], ["window", `throw new Error("no window appeared");`], ["work", "return window;"]] as const) {
    const electron = await standInElectron(t, firstWindow);
    const { experimentalAppWindow } = await import("./index.js");
    let display: string | undefined;
    let up = false;
    electron.hooks.launching = async options => {
      display = options.env?.DISPLAY ?? process.env.DISPLAY;
      up = await answers(display);
      if (stage === "launch") await fail();
    };
    await assert.rejects(experimentalAppWindow({ executablePath: "electron", env: {} }, stage === "work" ? fail : async () => {}),
      stage === "window" ? /no window appeared/ : error => error === failure);
    assert.equal(up, true, `${stage}: no display answered at ${display}`);
    await ended(display);
  }
});

test("7.2 · each app opened with no DISPLAY has a virtual display of its own, and one app ending leaves another's answering", linux, async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  environment(t, { DISPLAY: undefined });
  const opened = opensWith(electron);
  const open = (run: (display: string | undefined) => Promise<void>) =>
    experimentalAppWindow({ executablePath: "electron", env: {} }, async () => run(opened().DISPLAY));
  await open(async first => {
    let second: string | undefined;
    await open(async display => {
      second = display;
      assert.deepEqual([await answers(first), await answers(second)], [true, true], `${first} and ${second}`);
    });
    assert.notEqual(second, first);
    await ended(second);
    assert.equal(await answers(first), true, `${first} ended with ${second}`);
  });
});

test("7.2 · a virtual display that cannot start fails naming it, the app never launched; where a display is named, or on another system, none is started", linux, async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  const folder = mkdtempSync(path.join(tmpdir(), "app-window-xvfb-"));
  t.after(() => removeTemp(folder));
  const record = path.join(folder, "started.log");
  environment(t, { DISPLAY: undefined, PATH: folder });
  const opened = opensWith(electron);
  const open = (env?: Record<string, string>) => experimentalAppWindow({ executablePath: "electron", ...(env === undefined ? {} : { env }) }, async () => {});

  await assert.rejects(open({ PATH: folder }), /Xvfb/);
  const stand = path.join(folder, "Xvfb");
  writeFileSync(stand, `#!/bin/sh\necho started >> '${record}'\necho "no screens" >&2\nexit 1\n`);
  chmodSync(stand, 0o755);
  await assert.rejects(open({ PATH: folder }), /Xvfb/);
  await assert.rejects(open(), /Xvfb/);
  assert.deepEqual(electron.events, []);
  assert.equal(readFileSync(record, "utf8"), "started\nstarted\n");

  rmSync(record);
  await open({ PATH: folder, DISPLAY: ":4242" });
  assert.equal(opened().DISPLAY, ":4242");
  process.env.DISPLAY = ":4243";
  await open();
  assert.equal(opened().DISPLAY, ":4243");
  delete process.env.DISPLAY;
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  t.after(() => Object.defineProperty(process, "platform", platform));
  for (const other of ["win32", "darwin"]) {
    Object.defineProperty(process, "platform", { ...platform, value: other });
    await open({ PATH: folder });
    assert.equal(opened().DISPLAY, undefined, other);
  }
  assert.equal(existsSync(record), false, "a virtual display was started where a display is named, or on another system");
});

test("7.2 · a virtual display that ends before it names its number fails saying how it ended and what it wrote, a number it names in pieces is read whole, and the call returns only once the display has ended", linux, async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  const folder = mkdtempSync(path.join(tmpdir(), "app-window-pieces-"));
  t.after(() => removeTemp(folder));
  const record = path.join(folder, "ended.log");
  const stand = path.join(folder, "Xvfb");
  environment(t, { DISPLAY: undefined, PATH: folder });
  const opened = opensWith(electron);
  const open = () => experimentalAppWindow({ executablePath: "electron", env: {} }, async () => {});

  writeFileSync(stand, `#!/bin/sh\necho "no screens" >&2\nexit 3\n`);
  chmodSync(stand, 0o755);
  await assert.rejects(open(), /Xvfb could not start: it ended with 3: no screens/);

  writeFileSync(stand, `#!/bin/sh\ntrap '/bin/sleep 0.5; echo ended > "${record}"; exit 0' TERM\nprintf 1 >&3\n/bin/sleep 0.3\nprintf '23\\n' >&3\nwhile :; do /bin/sleep 0.05; done\n`);
  await open();
  assert.equal(opened().DISPLAY, ":123");
  assert.equal(readFileSync(record, "utf8"), "ended\n");
});
