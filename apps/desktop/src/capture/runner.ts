import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Page, ViewportSize } from "playwright-core";

import { pageErrors, pageStorage, withCapture as serveCapture, type CaptureOptions, type PageContext } from "@storytree/browser-pictures";

import type { StorytreeBridge } from "../bridge.js";
import { fakeBridge, type FakeBridge, type FakeBridgeOptions } from "./fake-bridge.js";

export interface CaptureSeed {
  projects: string[];
  tree: Awaited<ReturnType<StorytreeBridge["projectTree"]>>;
  changes: Awaited<ReturnType<StorytreeBridge["changesSince"]>>;
  lines: Awaited<ReturnType<StorytreeBridge["linesSince"]>>;
  covers: Record<string, Awaited<ReturnType<StorytreeBridge["frontCovers"]>>>;
}

export interface CaptureContext extends PageContext {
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

interface LayoutDiagnostics { progress: string; islands: string[] }

async function layoutDiagnostics(page: Page): Promise<LayoutDiagnostics> {
  return page.evaluate<LayoutDiagnostics>(`(() => {
    const mark = document.querySelector('[data-layout="laying-out"]');
    const titles = new Map((globalThis.storytreeGlobe?.islands?.() ?? []).map(island => [island.story, island.title]));
    const islands = JSON.parse(mark?.dataset.layoutIslands ?? "[]").map(island =>
      titles.get(island.story) + " (" + island.story + "): " + island.state);
    return { progress: mark?.textContent ?? "no layout mark on the page", islands };
  })()`);
}

function indented(islands: string[]): string {
  return islands.length === 0 ? "" : `\n${islands.map(island => `  ${island}`).join("\n")}`;
}

function settledLine({ progress, islands }: LayoutDiagnostics): string {
  const counts = /^laying out (\d+) of (\d+)/.exec(progress);
  const settled = counts === null ? progress : `${Number(counts[2]) - Number(counts[1])} of ${counts[2]} islands settled`;
  return `${settled}${indented(islands)}`;
}

interface SettleOptions {
  frames?: number;
  timeoutMs?: number;
  progressMs?: number;
  progress?: (line: string) => void;
}

export async function settledMap(page: Page, { frames = 12, timeoutMs = 180_000, progressMs = 60_000, progress = line => { process.stderr.write(`${line}\n`); } }: SettleOptions = {}): Promise<void> {
  let begin: number | null = null, run = 0, reports = 0;
  for (;;) {
    const chunk: { status: "settled" | "timeout" | "progress"; run: number; begin: number } = await page.evaluate(`(async ({ frames, timeoutMs, reportMs, begin, run }) => {
      begin = begin ?? performance.now();
      for (; run < frames;) {
        const elapsed = performance.now() - begin;
        if (elapsed > timeoutMs) return { status: "timeout", run, begin };
        if (elapsed >= reportMs) return { status: "progress", run, begin };
        globalThis.__globe?.invalidate();
        await new Promise(requestAnimationFrame);
        run = document.querySelector('[data-layout="settled"]') === null ? 0 : run + 1;
      }
      return { status: "settled", run, begin };
    })(${JSON.stringify({ frames, timeoutMs, reportMs: (reports + 1) * progressMs, begin, run })})`);
    ({ begin, run } = chunk);
    if (chunk.status === "settled") return;
    if (chunk.status === "progress") {
      reports++;
      progress(settledLine(await layoutDiagnostics(page)));
      continue;
    }
    const diagnostics = await layoutDiagnostics(page);
    throw new Error(`the map did not say it had settled within ${timeoutMs} ms: ${diagnostics.progress}${indented(diagnostics.islands)}; a seed's \`layouts\`, given to the bridge, open its islands laid out`);
  }
}

export async function withCapture<T>(options: CaptureOptions, run: (context: CaptureContext) => Promise<T>): Promise<T> {
  return serveCapture(options, context => run({ ...context, settle }));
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
