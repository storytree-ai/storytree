import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import { errors, chromium } from "playwright-core";

import { retryStep } from "@storytree/test-waits";

import { appMenuStyles } from "../view/styles.js";

const FORCE_EXIT_AFTER_MS = 5000;
const CLOSE_AFTER_MS = 5000;
after(() => { setTimeout(() => process.exit(), FORCE_EXIT_AFTER_MS).unref(); });

type Box = { top: number; bottom: number; height: number };
type Laid = { rail: Box; panel: Box; lower: Box; lowerShown: boolean; list: { scrollHeight: number; clientHeight: number } };

test("13.29 · the left rail's lower section sits after its tab panels, takes no height empty, and filled leaves the panels the rest to scroll in; collapsing the rail hides it", async t => {
  const source = await readFile(path.join(import.meta.dirname, "rail.ts"), "utf8");
  const browser = await retryStep(
    { diagnostic: message => t.diagnostic(message), ...(t.filePath === undefined ? {} : { filePath: t.filePath }) },
    "launch Chrome",
    () => chromium.launch({ channel: "chrome", headless: true, timeout: 60_000 }),
    { retryable: error => error instanceof errors.TimeoutError },
  );
  t.after(async () => {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<void>(resolve => { timer = setTimeout(resolve, CLOSE_AFTER_MS); });
    try { await Promise.race([browser.close(), expired]); } finally { clearTimeout(timer); }
  });
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  await page.setContent(`<style>${appMenuStyles}</style><header id="bar"></header><main style="position:relative;height:700px"></main>`);
  await page.addScriptTag({ content: "window.__name = (fn) => fn;" });
  await page.addScriptTag({ type: "module", content: `${stripTypeScriptTypes(source)}
    const kept = new Map();
    const storage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); } };
    window.__rail = mountRail(document.querySelector("main"), { project: "site", tabs: ["sessions", "arcs"], storage, toggleHost: document.querySelector("#bar") });
    window.__ready = true;` });
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true);

  const lay = (): Promise<Laid> => page.evaluate(() => {
    const rail = (window as unknown as { __rail: { lower(): HTMLElement; panel(tab: string): HTMLElement } }).__rail;
    const box = (element: Element): Box => { const { top, bottom, height } = element.getBoundingClientRect(); return { top, bottom, height }; };
    const list = document.querySelector<HTMLElement>("#list");
    return {
      rail: box(document.querySelector(".side-rail")!), panel: box(rail.panel("arcs")), lower: box(rail.lower()),
      lowerShown: rail.lower().getClientRects().length > 0,
      list: { scrollHeight: list?.scrollHeight ?? 0, clientHeight: list?.clientHeight ?? 0 },
    };
  });

  const placed = await page.evaluate(() => {
    const rail = (window as unknown as { __rail: { lower(): HTMLElement; panel(tab: string): HTMLElement } }).__rail;
    const lower = rail.lower();
    const follows = (tab: string) => Boolean(rail.panel(tab).compareDocumentPosition(lower) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { inRail: lower.parentElement?.classList.contains("side-rail") === true, afterSessions: follows("sessions"), afterArcs: follows("arcs") };
  });
  assert.deepEqual(placed, { inRail: true, afterSessions: true, afterArcs: true }, "the lower section is inside the rail, after both tab panels");

  const empty = await lay();
  assert.equal(empty.lower.height, 0, "an empty lower section takes no height");
  assert.equal(Math.round(empty.panel.bottom), Math.round(empty.rail.bottom), "the shown panel reaches the rail's bottom");

  await page.evaluate(() => {
    const rail = (window as unknown as { __rail: { lower(): HTMLElement; panel(tab: string): HTMLElement } }).__rail;
    const rows = Array.from({ length: 200 }, (_, at) => `<div style="height:24px">row ${at}</div>`).join("");
    rail.panel("arcs").innerHTML = `<div id="list" style="height:100%;overflow:auto">${rows}</div>`;
    rail.lower().innerHTML = `<div id="filled" style="height:300px"></div>`;
  });
  const filled = await lay();
  assert.equal(Math.round(filled.lower.height), 300, "the filled section takes its content's height");
  assert.equal(Math.round(filled.lower.bottom), Math.round(filled.rail.bottom), "it sits at the rail's bottom");
  assert.equal(Math.round(filled.panel.bottom), Math.round(filled.lower.top), "the shown panel ends where the section begins");
  assert.ok(filled.list.clientHeight > 0 && filled.list.clientHeight <= filled.panel.height, `the list keeps the room left (${filled.list.clientHeight}px of ${filled.panel.height}px)`);
  assert.ok(filled.list.scrollHeight > filled.list.clientHeight, `the list scrolls in it (${filled.list.scrollHeight}px of content in ${filled.list.clientHeight}px)`);

  await page.click(".side-rail-toggle");
  assert.equal((await lay()).lowerShown, false, "collapsing the rail by its toggle hides the lower section");
  await page.click(".side-rail-toggle");
  assert.equal((await lay()).lowerShown, true, "showing the rail shows it again");
  await page.keyboard.press("Control+b");
  assert.equal((await lay()).lowerShown, false, "collapsing the rail by Ctrl+B hides it");
});
