import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { chromium, type Browser, type LaunchOptions, type Page } from "playwright-core";

import { removeTemp, scaled, waitUntil } from "@storytree/test-waits";

import { launch } from "../browser/index.js";
import { outputFolder } from "../output/index.js";
import { contactSheet, pageErrors, withCapture } from "./index.js";

setTimeout(() => process.exit(), 600_000).unref();

function readPage(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    let failure: Error | undefined;
    const request = get(url, { agent: false }, response => {
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("error", error => { failure = error; });
    });
    request.on("error", error => { failure = error; });
    request.on("close", () => { if (failure) reject(failure); else resolve(body); });
  });
}

function withoutHostPlaywright(t: TestContext): void {
  for (const name of ["CAPTURE_PLAYWRIGHT", "PLANET_PLAYWRIGHT", "STORYTREE_PLAYWRIGHT"]) {
    const before = process.env[name];
    if (before === undefined) continue;
    delete process.env[name];
    t.after(() => { process.env[name] = before; });
  }
}

function askingGraphics(t: TestContext, value: string | undefined): void {
  const before = process.env.CAPTURE_GRAPHICS;
  const set = (next: string | undefined) => {
    if (next === undefined) delete process.env.CAPTURE_GRAPHICS;
    else process.env.CAPTURE_GRAPHICS = next;
  };
  set(value);
  t.after(() => set(before));
}

test("3.1 · a capture whose browser disconnects but whose close never returns still ends, its server closed", { timeout: 10_000 }, async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-hung-close-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  writeFileSync(path.join(folder, "index.html"), "<body>hung close</body>");
  const events = new EventEmitter();
  const browser = Object.assign(events, {
    isConnected: () => true,
    close() { setImmediate(() => events.emit("disconnected")); return new Promise<void>(() => {}); },
  }) as unknown as Browser;
  withoutHostPlaywright(t);
  t.mock.method(chromium, "launch", async () => browser);
  let origin = "";
  assert.equal(await withCapture({ folder, dist: folder, closeGraceMs: 0 }, async context => { origin = context.origin!; return "captured"; }), "captured");
  await assert.rejects(readPage(origin), "the capture's server is closed too");
});

test("4.2 · a capture named by its prefix or label keeps the other side-by-side run's scratch pictures", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-named-"));
  const scratch = outputFolder(folder);
  t.after(async () => { await removeTemp(folder); await removeTemp(scratch); });
  t.mock.method(console, "error", () => {});
  mkdirSync(scratch, { recursive: true });
  for (const file of ["before-tunnel-1.png", "after-tunnel-1.png"]) writeFileSync(path.join(scratch, file), "earlier");
  const browser = Object.assign(new EventEmitter(), { isConnected: () => true, async close() {} }) as unknown as Browser;
  withoutHostPlaywright(t);
  t.mock.method(chromium, "launch", async () => browser);
  assert.equal(await withCapture({ folder, name: "before" }, async ({ out }) => out), scratch);
  assert.deepEqual(readdirSync(scratch), ["after-tunnel-1.png"]);
});

test("2.6 · a whole capture asked to draw in software launches its browser to draw so in its own process, and one asked not to leaves drawing to Chromium", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-drawing-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  t.mock.method(console, "error", () => {});
  const asked: string[][] = [];
  withoutHostPlaywright(t);
  askingGraphics(t, undefined);
  t.mock.method(chromium, "launch", async (options: LaunchOptions) => {
    asked.push(options.args ?? []);
    return Object.assign(new EventEmitter(), { isConnected: () => true, async close() {} }) as unknown as Browser;
  });
  await withCapture({ folder, softwareGL: true }, async () => {});
  await withCapture({ folder, softwareGL: false }, async () => {});
  assert.deepEqual(asked.map(args => ["--use-angle=swiftshader-webgl", "--in-process-gpu"].map(flag => args.includes(flag))), [[true, true], [false, false]]);
});

test("2.7 · with the environment asking for the graphics card, a whole capture that names no drawing launches its browser to draw on it; unasked, or asked for software, it draws in software", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-card-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  t.mock.method(console, "error", () => {});
  const asked: string[][] = [];
  withoutHostPlaywright(t);
  askingGraphics(t, "card");
  t.mock.method(chromium, "launch", async (options: LaunchOptions) => {
    asked.push(options.args ?? []);
    return Object.assign(new EventEmitter(), { isConnected: () => true, async close() {} }) as unknown as Browser;
  });
  await withCapture({ folder }, async () => {});
  await withCapture({ folder, softwareGL: true }, async () => {});
  delete process.env.CAPTURE_GRAPHICS;
  await withCapture({ folder }, async () => {});
  const software = ["--enable-unsafe-swiftshader", "--in-process-gpu", "--use-angle=swiftshader-webgl", "--use-gl=angle"];
  assert.deepEqual(asked.map(args => args.filter(arg => !["--no-sandbox", "--disable-dev-shm-usage"].includes(arg)).toSorted()),
    [["--ignore-gpu-blocklist", "--use-angle=gl-egl", "--use-gl=angle"], software, software]);
});

const CHROME_HERE = { env: { CAPTURE_CHANNEL: "chrome", ...process.env }, platform: process.platform };
const NO_BUFFER_SPACE = "Failed to load resource: net::ERR_NO_BUFFER_SPACE";

test("3.2 · a real page's script errors and console errors are collected in order as they happen, except the net::ERR_NO_BUFFER_SPACE line, and no warning or log is", { timeout: scaled(120_000) }, async t => {
  const browser = await launch(CHROME_HERE);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const collected = pageErrors(page);
  assert.deepEqual(collected, [] as string[], "nothing is collected before the page logs");

  await page.evaluate(() => console.error("a read failed"));
  await waitUntil(() => collected.length > 0, 10_000, "the page's first console error to be collected");
  assert.deepEqual(collected, ["a read failed"], "the list handed back grows as the page logs");

  await page.evaluate(() => { setTimeout(() => { throw new Error("the page broke"); }, 0); });
  await waitUntil(() => collected.length > 1, 10_000, "the page's script error to be collected");

  await page.evaluate(line => {
    console.warn("a deprecated call");
    console.log("a plain log");
    console.error(line);
    console.error("Failed to load resource: net::ERR_CONNECTION_REFUSED");
    console.error(`${line} (extra)`);
  }, NO_BUFFER_SPACE);
  await waitUntil(() => collected.includes(`${NO_BUFFER_SPACE} (extra)`), 10_000, "the page's last console error to be collected");
  assert.deepEqual(collected, [
    "a read failed",
    "Error: the page broke",
    "Failed to load resource: net::ERR_CONNECTION_REFUSED",
    `${NO_BUFFER_SPACE} (extra)`,
  ]);
});

async function readSheet(page: Page, file: string, cells: { x: number; y: number; width: number; height: number }[]): Promise<{ colour: number[]; captionWidth: number }[]> {
  return page.evaluate(`(async ({ src, cells }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return cells.map(({ x, y, width, height }) => {
      const colour = Array.from(context.getImageData(Math.round(x + width / 2), Math.round(y + height / 2), 1, 1).data.slice(0, 3));
      const band = context.getImageData(Math.round(x), Math.round(y) - 30, Math.floor(width), 26);
      let captionWidth = 0;
      for (let at = 0; at < band.data.length; at += 4) if (band.data[at] > 128 && band.data[at + 1] > 128) captionWidth = Math.max(captionWidth, at / 4 % band.width + 1);
      return { colour, captionWidth };
    });
  })(${JSON.stringify({ src: `data:image/png;base64,${readFileSync(file).toString("base64")}`, cells })})`);
}

test("3.3 · a contact sheet holds every picture it is given, in reading order, each under its own caption", { timeout: scaled(120_000) }, async t => {
  const browser = await launch(CHROME_HERE);
  t.after(() => browser.close());
  const out = mkdtempSync(path.join(tmpdir(), "browser-pictures-sheet-"));
  t.after(() => removeTemp(out));
  const colours = [[220, 40, 40], [40, 200, 60], [50, 70, 230], [230, 210, 40], [200, 50, 200]];
  const painter = await browser.newPage({ viewport: { width: 240, height: 160 }, deviceScaleFactor: 1 });
  const files: string[] = [];
  for (const [index, colour] of colours.entries()) {
    await painter.setContent(`<body style="margin:0;background:rgb(${colour.join(",")})">`);
    const picture = path.join(out, `picture-${index + 1}.png`);
    await painter.screenshot({ path: picture });
    files.push(picture);
  }
  const lengths = [3, 12, 6, 15, 9];
  const captions = lengths.map(length => "M".repeat(length));
  const file = path.join(out, "sheet.png");

  const sheet = await contactSheet(browser, files, captions, file);

  assert.equal(sheet.file, file);
  assert.equal(sheet.width, 2576);
  assert.equal(readFileSync(file).readUInt32BE(16), 2576, "the picture written is as wide as the sheet says");
  assert.deepEqual(sheet.cells.map(({ step, caption }) => ({ step, caption })), captions.map((caption, index) => ({ step: index + 1, caption })));
  assert.deepEqual(sheet.cells.toSorted((a, b) => a.y - b.y || a.x - b.x).map(cell => cell.step), [1, 2, 3, 4, 5], "the cells stand in reading order");
  const drawn = await readSheet(painter, file, sheet.cells);
  assert.deepEqual(drawn.map(cell => cell.colour), colours, "each cell holds its own picture");
  const byWidth = drawn.map((cell, index) => ({ width: cell.captionWidth, length: lengths[index]! })).toSorted((a, b) => a.width - b.width);
  assert.ok(byWidth[0]!.width > 0, "each picture has a caption drawn above it");
  assert.deepEqual(byWidth.map(cell => cell.length), [3, 6, 9, 12, 15], "the text above each picture is as long as its own caption");
});
