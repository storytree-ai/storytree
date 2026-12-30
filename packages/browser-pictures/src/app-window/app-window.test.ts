import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

interface StandIn {
  readonly events: string[];
  readonly launches: { executablePath?: string; args?: string[]; env?: Record<string, string>; timeout?: number }[];
  readonly waits: unknown[];
  readonly app: object;
  readonly window: object;
}

async function standInElectron(t: TestContext, firstWindow = "return window;"): Promise<StandIn> {
  const folder = mkdtempSync(path.join(tmpdir(), "app-window-"));
  t.after(() => removeTemp(folder));
  const module = path.join(folder, "playwright.mjs");
  writeFileSync(module, `export const events = [];
export const launches = [];
export const waits = [];
export const window = { name: "the first window" };
export const app = {
  firstWindow: async options => { events.push("window"); waits.push(options); ${firstWindow} },
  close: async () => { await new Promise(setImmediate); events.push("closed"); },
  process: () => ({ pid: undefined, stdio: [] }),
  on() {}, once() {}, off() {},
};
export const _electron = { launch: async options => { events.push("launched"); launches.push(options); return app; } };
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
  const result = await experimentalAppWindow({ executablePath, args, env: { APP_DATA: "/the caller's data" } }, async opened => {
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
  await assert.rejects(experimentalAppWindow({ executablePath: "electron" }, async () => {
    await new Promise(setImmediate);
    throw failure;
  }), error => error === failure);
  assert.deepEqual(electron.events, ["launched", "window", "closed"]);
});

test("7.1 · an app that shows no window is closed and that failure comes back, the caller's work never started", async t => {
  const electron = await standInElectron(t, `throw new Error("no window appeared");`);
  const { experimentalAppWindow } = await import("./index.js");
  let started = false;
  await assert.rejects(experimentalAppWindow({ executablePath: "electron" }, async () => { started = true; }), /no window appeared/);
  assert.equal(started, false);
  assert.deepEqual(electron.events, ["launched", "window", "closed"]);
});

test("7.1 · a time limit the caller names bounds both the app's launch and the wait for its first window, and neither is given one when the caller names none", async t => {
  const electron = await standInElectron(t);
  const { experimentalAppWindow } = await import("./index.js");
  await experimentalAppWindow({ executablePath: "electron", timeoutMs: 4321 }, async () => {});
  await experimentalAppWindow({ executablePath: "electron" }, async () => {});
  assert.deepEqual(electron.launches.map(launched => [launched.timeout, "timeout" in launched]), [[4321, true], [undefined, false]]);
  assert.deepEqual(electron.waits, [{ timeout: 4321 }, {}]);
});
