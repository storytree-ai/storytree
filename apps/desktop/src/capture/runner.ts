import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import type { Browser, Page, ViewportSize } from "playwright-core";

import type { StorytreeBridge } from "../bridge.js";
import { fakeBridge, type FakeBridge, type FakeBridgeOptions } from "./fake-bridge.js";
import { closeBrowser, launch } from "./launch.js";
import { captureOutput } from "./output.js";

export interface CaptureSeed {
  projects: string[];
  tree: Awaited<ReturnType<StorytreeBridge["projectTree"]>>;
  changes: Awaited<ReturnType<StorytreeBridge["changesSince"]>>;
  lines: Awaited<ReturnType<StorytreeBridge["linesSince"]>>;
  covers: Record<string, Awaited<ReturnType<StorytreeBridge["frontCovers"]>>>;
}

export interface CaptureContext {
  browser: Browser;
  origin: string | undefined;
  out: string;
  settle: typeof settle;
}

export interface CapturePage extends CaptureContext {
  page: Page;
  bridge: FakeBridge;
  errors: string[];
  warnings: string[];
  failed: string[];
}

export interface CaptureView {
  name: string;
  prepare?: (context: CapturePage) => unknown | Promise<unknown>;
  measure?: (context: CapturePage) => unknown | Promise<unknown>;
  expect?: (value: unknown, context: CapturePage) => unknown | Promise<unknown>;
  picture?: false;
  measurement?: string;
}

interface CaptureOptions {
  folder: string;
  name?: string;
  dist?: string;
  softwareGL?: boolean;
  closeGraceMs?: number;
}

export interface SeededCaptureOptions extends CaptureOptions {
  dist: string;
  seed?: CaptureSeed;
  survey?: Awaited<ReturnType<StorytreeBridge["codeSurvey"]>>;
  answers?: Partial<StorytreeBridge>;
  guide?: FakeBridgeOptions["guide"];
  teaching?: FakeBridgeOptions["teaching"];
  layouts?: FakeBridgeOptions["layouts"];
  live?: LiveLayouts;
  viewport?: ViewportSize;
  prepare?: (context: CapturePage) => unknown | Promise<unknown>;
  views: CaptureView[];
}

const LIVE_SETTLING_MS = 3_600_000;

export interface LiveLayouts {
  layouts: Readonly<Record<string, string>>;
  keep(storage: Record<string, string>): Promise<unknown>;
}

export async function settle(page: Page, frames = 12, timeoutMs?: number): Promise<void> {
  await page.evaluate(`(async frames => {
    for (let i = 0; i < frames; i++) {
      globalThis.__globe?.invalidate();
      await new Promise(requestAnimationFrame);
    }
  })(${JSON.stringify(frames)})`);
  if (await page.evaluate(`document.querySelector('[data-layout="laying-out"]') !== null`)) await settledMap(page, timeoutMs === undefined ? { frames } : { frames, timeoutMs });
}

export async function settledMap(page: Page, { frames = 12, timeoutMs = 180_000 }: { frames?: number; timeoutMs?: number } = {}): Promise<void> {
  const held = await page.evaluate(`(async ({ frames, timeoutMs }) => {
    const until = performance.now() + timeoutMs;
    for (let run = 0; run < frames;) {
      if (performance.now() > until) return false;
      globalThis.__globe?.invalidate();
      await new Promise(requestAnimationFrame);
      run = document.querySelector('[data-layout="settled"]') === null ? 0 : run + 1;
    }
    return true;
  })(${JSON.stringify({ frames, timeoutMs })})`);
  if (held !== true) {
    const diagnostics = await page.evaluate<{ progress: string; islands: string[] }>(`(() => {
      const mark = document.querySelector('[data-layout="laying-out"]');
      const titles = new Map((globalThis.storytreeGlobe?.islands?.() ?? []).map(island => [island.story, island.title]));
      const islands = JSON.parse(mark?.dataset.layoutIslands ?? "[]").map(island =>
        titles.get(island.story) + " (" + island.story + "): " + island.state);
      return { progress: mark?.textContent ?? "no layout mark on the page", islands };
    })()`);
    const unsettled = diagnostics.islands.length === 0 ? "" : `\n${diagnostics.islands.map((island: string) => `  ${island}`).join("\n")}`;
    throw new Error(`the map did not say it had settled within ${timeoutMs} ms: ${diagnostics.progress}${unsettled}; a seed's \`layouts\`, given to the bridge, open its islands laid out`);
  }
}

export function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(String(error)));
  page.on("console", message => {
    if (message.type() === "error" && message.text() !== "Failed to load resource: net::ERR_NO_BUFFER_SPACE") errors.push(message.text());
  });
  return errors;
}

export async function pageStorage(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key) ?? ""])));
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".map": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".glb": "model/gltf-binary" };

export async function withCapture<T>({ folder, name, dist, softwareGL = true, closeGraceMs }: CaptureOptions, run: (context: CaptureContext) => Promise<T>): Promise<T> {
  const out = captureOutput(folder, name === undefined ? {} : { name });
  const server = dist === undefined ? undefined : createServer((request, response) => {
    try {
      const name = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
      if (name === "/favicon.ico") { response.writeHead(204).end(); return; }
      const root = path.resolve(dist);
      const file = path.resolve(root, `.${name === "/" ? "/index.html" : name}`);
      if (!file.startsWith(root + path.sep)) { response.writeHead(404).end(); return; }
      const bytes = readFileSync(file);
      response.setHeader("Content-Type", MIME[path.extname(file)] ?? "application/octet-stream");
      response.end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  let browser: Browser | undefined;
  try {
    if (server !== undefined) await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server?.address();
    const origin = address && typeof address === "object" ? `http://127.0.0.1:${address.port}` : undefined;
    browser = await launch(undefined, { softwareGL });
    return await run({ browser, origin, out, settle });
  } finally {
    try { if (browser !== undefined) await closeBrowser(browser, { afterDisconnectMs: closeGraceMs }); }
    finally {
      if (server?.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    }
  }
}

export async function runCapture(options: SeededCaptureOptions): Promise<unknown[]> {
  return withCapture(options, async context => {
    const { seed, survey, answers = {} } = options;
    const bridge = fakeBridge({
      ...(seed === undefined ? {} : seeded(seed)),
      ...(survey === undefined ? {} : { codeSurvey: async () => survey }),
      ...answers,
    }, { guide: options.guide, teaching: options.teaching, layouts: options.layouts ?? options.live?.layouts });
    return views(options.live === undefined ? context : { ...context, settle: (page, frames) => settle(page, frames, LIVE_SETTLING_MS) }, bridge, options);
  });
}

function seeded(seed: CaptureSeed): Partial<StorytreeBridge> {
  let current = seed.projects[0];
  return {
    projectSelection: async () => ({ projects: seed.projects, current }),
    chooseProject: async name => ({ projects: seed.projects, current: current = name }),
    listProjects: async () => seed.projects,
    projectTree: async () => seed.tree,
    changesSince: async (_, cursor) => cursor === 0 ? seed.changes : { changes: [], cursor: seed.changes.cursor },
    linesSince: async (_, cursor) => cursor === 0 ? seed.lines : { lines: [], cursor: seed.lines.cursor },
    frontCovers: async (_, id) => seed.covers[id] ?? [],
  };
}

async function views(context: CaptureContext, bridge: FakeBridge, options: SeededCaptureOptions): Promise<unknown[]> {
  const page = await context.browser.newPage({ viewport: options.viewport ?? { width: 1440, height: 960 }, deviceScaleFactor: 1, colorScheme: "dark" });
  const warnings: string[] = [], failed: string[] = [];
  page.on("console", message => { if (message.type() === "warning") warnings.push(message.text()); });
  const errors = pageErrors(page);
  page.on("response", response => { if (response.status() >= 400) failed.push(response.url()); });
  const viewContext = { ...context, page, bridge, errors, warnings, failed };
  await bridge.install(page);
  await page.goto(`${context.origin}/index.html`, { waitUntil: "domcontentloaded", timeout: 180_000 });
  try {
    await bridge.ready(page);
  } catch (error) {
    if (errors.length === 0) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nthe page logged meanwhile:\n${errors.map(each => `  ${each}`).join("\n")}`, { cause: error });
  }
  await options.prepare?.(viewContext);
  const values: unknown[] = [];
  for (const view of options.views) {
    await view.prepare?.(viewContext);
    await viewContext.settle(page);
    await options.live?.keep(await pageStorage(page));
    const value = await view.measure?.(viewContext);
    await view.expect?.(value, viewContext);
    if (view.picture !== false) await page.screenshot({ path: path.join(context.out, `${view.name}.png`), timeout: 180_000 });
    if (value !== undefined) writeFileSync(path.join(context.out, view.measurement ?? `${view.name}.json`), JSON.stringify(value, null, 2) + "\n");
    values.push(value);
  }
  assert.deepEqual(errors, [], "the captured page has no script or console errors");
  assert.deepEqual(failed, [], "the captured page loads its assets");
  return values;
}
