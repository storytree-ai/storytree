import { createElement } from "react";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { SessionsList } from "./sessions-list.js";
import type { SessionRow } from "../sessions-list/sessions-list.js";

const FORCE_EXIT_AFTER_MS = 5000;
after(() => { setTimeout(() => process.exit(), FORCE_EXIT_AFTER_MS).unref(); });

const row: SessionRow = { id: "lane", label: "Session row labels where owner chose", agent: "Claude Code", state: "working", idle: false,
  lastSeenAt: "2026-11-04T12:00:00Z", totalTokens: 120_000, stories: [], worktrees: [], description: [], children: [], machine: "mint" };
const { machine: _, ...plain } = { ...row, id: "plain" };

const forestStyles = fileURLToPath(import.meta.resolve("@storytree/map-renderer/styles.css"));

type Fit = { machineShown: boolean; label: number; plainLabel: number; context: number };

test("7.13 · a row's machine label shows beside its name at every width the rail takes; on a narrow row the name is cut to make room for it, and the context bar keeps its width while the name still has room to give", async t => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const css = (await Promise.all([forestStyles, path.join(import.meta.dirname, "sessions-list.css")].map(file => readFile(file, "utf8")))).join("\n");
  await page.setContent(`<style>${css}</style><div id="rail" style="width:384px;height:400px">${renderToStaticMarkup(createElement(SessionsList, { rows: [row, plain], onHighlight() {} }))}</div>`);
  const fit = (width: number): Promise<Fit & { machineWhole: boolean; machineWidth: number }> => page.evaluate(width => {
    document.querySelector<HTMLElement>("#rail")!.style.width = `${width}px`;
    const element = document.querySelector<HTMLElement>(".session-machine")!;
    const [rowBox, machine, label, context, plainLabel] = [".session-row", ".session-machine", ".session-label", ".session-context-slot",
      '[data-session-id="plain"] .session-label'].map(selector => document.querySelector(selector)!.getBoundingClientRect());
    return { machineShown: machine!.width > 0 && machine!.top >= rowBox!.top && machine!.bottom <= rowBox!.bottom && machine!.right <= rowBox!.right && machine!.left >= rowBox!.left,
      machineWhole: element.scrollWidth <= element.clientWidth && element.textContent === "mint", machineWidth: machine!.width,
      label: label!.width, plainLabel: plainLabel!.width, context: context!.width };
  }, width);
  const wide = await fit(384);
  assert.ok(wide.machineShown, "the rail at its widest has room for the machine");
  assert.ok(wide.label >= 100, `the name keeps its room beside it (${wide.label}px)`);
  for (const width of [360, 340, 320, 300, 290]) {
    const narrow = await fit(width);
    assert.ok(narrow.machineShown, `a ${width}px row still shows the machine label inside it`);
    assert.ok(narrow.machineWhole, `a ${width}px row shows the machine label whole, not cut`);
    assert.equal(narrow.machineWidth, wide.machineWidth, `the machine label keeps its size at ${width}px`);
    assert.equal(narrow.context, wide.context, `the context bar keeps its width at ${width}px while the name still gives`);
  }
  const narrow = await fit(290);
  assert.ok(narrow.label < narrow.plainLabel, `the name is cut to give the machine room (${narrow.label}px against ${narrow.plainLabel}px for a row with none)`);
  assert.ok(narrow.label > 0, "the name is cut, not removed, while the context bar has not given");
  const narrowest = await fit(240);
  assert.ok(narrowest.machineShown, "even the narrowest row keeps the machine label inside it");
  assert.ok(narrowest.machineWhole, "and whole");
});

test("7.36 · a row's model label shows beside its name at every width the rail takes; on a narrow row the name is cut to make room for it and the model label stays whole at its size", async t => {
  const { machine: _machine, ...bare } = row;
  const modelled: SessionRow = { ...bare, model: "opus" };
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const css = (await Promise.all([forestStyles, path.join(import.meta.dirname, "sessions-list.css")].map(file => readFile(file, "utf8")))).join("\n");
  await page.setContent(`<style>${css}</style><div id="rail" style="width:384px;height:400px">${renderToStaticMarkup(createElement(SessionsList, { rows: [modelled, { ...bare, id: "plain" }], onHighlight() {} }))}</div>`);
  const fit = (width: number) => page.evaluate(width => {
    document.querySelector<HTMLElement>("#rail")!.style.width = `${width}px`;
    const element = document.querySelector<HTMLElement>(".session-model")!;
    const [rowBox, model, label, plainLabel] = [".session-row", ".session-model", ".session-label", '[data-session-id="plain"] .session-label'].map(selector => document.querySelector(selector)!.getBoundingClientRect());
    return { shown: model!.width > 0 && model!.top >= rowBox!.top && model!.bottom <= rowBox!.bottom && model!.right <= rowBox!.right && model!.left >= rowBox!.left,
      whole: element.scrollWidth <= element.clientWidth && element.textContent === "opus", width: model!.width, label: label!.width, plainLabel: plainLabel!.width };
  }, width);
  const wide = await fit(384);
  assert.ok(wide.shown, "the rail at its widest has room for the model label");
  assert.ok(wide.label >= 100, `the name keeps its room beside it (${wide.label}px)`);
  for (const width of [360, 320, 290, 240]) {
    const narrow = await fit(width);
    assert.ok(narrow.shown, `a ${width}px row still shows the model label inside it`);
    assert.ok(narrow.whole, `a ${width}px row shows the model label whole, not cut`);
    assert.equal(narrow.width, wide.width, `the model label keeps its size at ${width}px`);
  }
  const narrow = await fit(290);
  assert.ok(narrow.label < narrow.plainLabel, `the name is cut to give the model room (${narrow.label}px against ${narrow.plainLabel}px for a row with none)`);
});

test("7.1, 7.13 a row working in two worktrees counts them by a number beside a small icon, so at the rail's default width its machine name still shows", async t => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const css = (await Promise.all([forestStyles, path.join(import.meta.dirname, "sessions-list.css")].map(file => readFile(file, "utf8")))).join("\n");
  const trees: SessionRow = { ...row, label: "A session row counts its worktrees by a…", machine: "studio-mac", totalTokens: 412_000,
    worktrees: [{ path: "/code/storytree03/.claude/worktrees/one", branches: [] }, { path: "/code/storytree03/.claude/worktrees/two", branches: [] }] };
  await page.setContent(`<style>${css}</style><div style="width:432px;height:400px">${renderToStaticMarkup(createElement(SessionsList, { rows: [trees], onHighlight() {} }))}</div>`);
  const seen = await page.evaluate(() => {
    const [rowBox, machine] = [".session-row", ".session-machine"].map(selector => document.querySelector(selector)!.getBoundingClientRect());
    const badge = document.querySelector(".session-worktrees")!;
    return { machineShown: machine!.width > 0 && machine!.top >= rowBox!.top && machine!.bottom <= rowBox!.bottom && machine!.right <= rowBox!.right,
      text: badge.textContent, icon: badge.querySelector("svg") !== null, label: badge.getAttribute("aria-label"), title: badge.getAttribute("title") };
  });
  assert.ok(seen.machineShown, "the machine name shows beside the badge");
  assert.equal(seen.text, "2");
  assert.ok(seen.icon, "the number sits beside an icon");
  assert.equal(seen.label, "works in 2 worktrees");
  assert.equal(seen.title, "/code/storytree03/.claude/worktrees/one\n/code/storytree03/.claude/worktrees/two");
});

test("7.8 a row's expander draws its chevron as a shape, not a glyph, so the first row opened makes Windows search no fallback font for it", async t => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const css = (await Promise.all([forestStyles, path.join(import.meta.dirname, "sessions-list.css")].map(file => readFile(file, "utf8")))).join("\n");
  await page.setContent(`<style>${css}</style><div style="width:432px;height:400px">${renderToStaticMarkup(createElement(SessionsList, { rows: [row], onHighlight() {} }))}</div>`);
  const chevron = () => page.evaluate(() => {
    const drawn = getComputedStyle(document.querySelector(".session-children-toggle")!, "::before");
    return { content: drawn.content, ink: Math.max(parseFloat(drawn.borderTopWidth), parseFloat(drawn.borderLeftWidth)), transform: drawn.transform };
  });
  const folded = await chevron();
  assert.equal(folded.content, '""', "no character to draw, so no font to find");
  assert.ok(folded.ink > 0, "the chevron is drawn by its borders");
  await page.evaluate(() => document.querySelector(".session-children-toggle")!.setAttribute("aria-expanded", "true"));
  const open = await chevron();
  assert.equal(open.content, '""');
  assert.notEqual(open.transform, folded.transform, "an open row's chevron turns to point down");
});
