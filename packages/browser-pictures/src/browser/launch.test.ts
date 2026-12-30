import assert from "node:assert/strict";
import type { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium, errors, type Browser } from "playwright-core";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { browserProcess, closeBrowser, fallbackChromium, launch, launchFailure, launchPlan } from "./index.js";

setTimeout(() => process.exit(), 600_000).unref();

async function launchChrome(): Promise<Browser> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await chromium.launch({ channel: "chrome", headless: true, timeout: 60_000 });
    } catch (error) {
      if (attempt === 3 || !(error instanceof errors.TimeoutError)) throw error;
    }
  }
}

test("2.1 · when the Chromium Playwright pins is missing, a capture launches the newest one its browsers folder holds, unless one is named", t => {
  const browsers = mkdtempSync(path.join(tmpdir(), "capture-browsers-"));
  t.after(() => removeTemp(browsers));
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

test("2.1 · a launch that takes another Chromium in the pinned one's place says on stderr which executable it launched", async t => {
  const browsers = mkdtempSync(path.join(tmpdir(), "capture-browsers-"));
  t.after(() => removeTemp(browsers));
  const pinned = path.join(browsers, "chromium-1223", "chrome-linux64", "chrome");
  const installed = path.join(browsers, "chromium-1243", "chrome-linux64", "chrome");
  mkdirSync(path.dirname(installed), { recursive: true });
  writeFileSync(installed, "");
  const stand = path.join(browsers, "playwright.mjs");
  writeFileSync(stand, `export const chromium = { executablePath: () => ${JSON.stringify(pinned)}, launch: async options => ({ executablePath: options.executablePath }) };`);
  const said: string[] = [];
  const write = t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { said.push(String(chunk)); return true; });
  const launched = await launch({ env: { CAPTURE_PLAYWRIGHT: stand }, platform: process.platform });
  write.mock.restore();
  assert.deepEqual(launched, { executablePath: installed });
  assert.ok(said.join("").includes(`launching ${installed}\n`), JSON.stringify(said));
});

test("2.2 · a launch that finds no Chromium in the pinned one's place fails naming CAPTURE_CHROMIUM and what the browsers folder holds", async t => {
  const browsers = mkdtempSync(path.join(tmpdir(), "capture-browsers-"));
  t.after(() => removeTemp(browsers));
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

test("2.3 · a capture's browser launch that dies before any page loads is tried once more, and a second death fails naming the first crash, on the pinned Chromium and on a fallback one", async t => {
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

test("2.4 · a real capture browser whose close hangs after disconnect is killed, so its pipes no longer hold the run open", async t => {
  const browser = await launchChrome();
  const child = browserProcess(browser);
  const close = browser.close.bind(browser);
  t.after(async () => {
    if (child?.pid === undefined) await close();
    else if (child.exitCode === null && child.signalCode === null) process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL");
  });
  assert.ok(child?.pid, "the kit finds the process Playwright launched");
  browser.close = () => { setImmediate(() => (browser as unknown as EventEmitter).emit("disconnected")); return new Promise<void>(() => {}); };
  assert.equal(await closeBrowser(browser, { afterDisconnectMs: 0 }), "killed");
  assert.ok(child.stdio.every(stream => stream == null || stream.destroyed), "the browser's pipes are let go");
  await waitUntil(() => child.exitCode !== null || child.signalCode !== null, 10_000, "the browser process to end");
  if (process.platform === "win32") assert.notEqual(child.exitCode, 0, "the browser process was ended, and did not leave of its own accord");
  else assert.equal(child.signalCode, "SIGKILL", "the browser process was killed, and did not leave of its own accord");
});

test("2.5 · on Windows, launch finds Playwright and Chromium from the checkout, with no /home path", () => {
  const plan = launchPlan({ env: {}, platform: "win32" });
  assert.equal(plan.module, "playwright-core");
  assert.equal(plan.options.executablePath, undefined);
  assert.doesNotMatch(JSON.stringify(plan), /\/home\//);
});

test("2.5 · on Windows, a Playwright named by path is imported by its file URL", () => {
  const plan = launchPlan({ env: { CAPTURE_PLAYWRIGHT: "C:\\tools\\playwright-core\\index.mjs", CAPTURE_CHROMIUM: "C:\\tools\\chrome.exe" }, platform: "win32" });
  assert.equal(plan.module, "file:///C:/tools/playwright-core/index.mjs");
  assert.equal(plan.options.executablePath, "C:\\tools\\chrome.exe");
});

test("2.5 · a capture launches an installed browser channel when one is named, and a Chromium named by path wins over it", () => {
  assert.equal(launchPlan({ env: { CAPTURE_CHANNEL: "chrome" }, platform: "linux" }).options.channel, "chrome");
  assert.equal(launchPlan({ env: {}, platform: "linux" }).options.channel, undefined);
  const named = launchPlan({ env: { CAPTURE_CHANNEL: "chrome", CAPTURE_CHROMIUM: "/opt/chromium" }, platform: "linux" }).options;
  assert.equal(named.executablePath, "/opt/chromium");
  assert.equal(named.channel, undefined);
});

test("2.5 · the older PLANET_ and STORYTREE_ names name the Playwright and the Chromium too, and a CAPTURE_ name wins over them", () => {
  const plan = (env: Record<string, string>) => launchPlan({ env, platform: "linux" });
  const older = { PLANET_PLAYWRIGHT: "/planet/playwright.mjs", STORYTREE_PLAYWRIGHT: "/storytree/playwright.mjs" };
  assert.equal(plan({ PLANET_PLAYWRIGHT: older.PLANET_PLAYWRIGHT }).module, "file:///planet/playwright.mjs");
  assert.equal(plan({ STORYTREE_PLAYWRIGHT: older.STORYTREE_PLAYWRIGHT }).module, "file:///storytree/playwright.mjs");
  assert.equal(plan(older).module, "file:///planet/playwright.mjs");
  assert.equal(plan({ ...older, CAPTURE_PLAYWRIGHT: "/capture/playwright.mjs" }).module, "file:///capture/playwright.mjs");
  assert.equal(plan({ PLANET_CHROMIUM: "/planet/chrome" }).options.executablePath, "/planet/chrome");
  assert.equal(plan({ PLANET_CHROMIUM: "/planet/chrome", CAPTURE_CHROMIUM: "/capture/chrome" }).options.executablePath, "/capture/chrome");
  assert.equal(plan({ PLANET_CHROMIUM: "/planet/chrome", CAPTURE_CHANNEL: "chrome" }).options.channel, undefined);
});

test("2.6 · a launch asked to draw in software keeps GPU work in the browser process, as does a macOS launch naming no drawing, and one asked not to leaves it to Chromium", () => {
  assert.ok(launchPlan({ env: {}, platform: "darwin" }).options.args?.includes("--in-process-gpu"));
  assert.ok(launchPlan({ env: {}, platform: "darwin" }, { softwareGL: true }).options.args?.includes("--in-process-gpu"));
  assert.ok(!launchPlan({ env: {}, platform: "darwin" }, { softwareGL: false }).options.args?.includes("--in-process-gpu"));
});

test("2.7 · with the environment asking for the graphics card, a launch that names no drawing is set to draw on it; unasked, or asked for software, it draws in software, and asked not to, neither", () => {
  const drawing = (env: Record<string, string>, graphics?: { softwareGL?: boolean }) =>
    launchPlan({ env, platform: "linux" }, graphics).options.args?.filter(arg => !["--no-sandbox", "--disable-dev-shm-usage"].includes(arg)).toSorted();
  const software = ["--enable-unsafe-swiftshader", "--in-process-gpu", "--use-angle=swiftshader-webgl", "--use-gl=angle"];
  const card = { CAPTURE_GRAPHICS: "card" };
  assert.deepEqual(drawing(card), ["--ignore-gpu-blocklist", "--use-angle=gl-egl", "--use-gl=angle"]);
  assert.deepEqual(drawing({}), software);
  assert.deepEqual(drawing({ CAPTURE_GRAPHICS: "software" }), software);
  assert.deepEqual(drawing(card, { softwareGL: true }), software);
  assert.deepEqual(drawing(card, { softwareGL: false }), []);
});
