import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "@storytree/browser-pictures/runner";

import { removeTemp } from "./testing.mjs";
import { NotRun, READ_PAGE, performRound, startMeasuring } from "./desktop-lag.mjs";

test("8.54 pnpm lag:desktop's page read gives the app menu's pressed section while the menu is open and whether its pane is drawn, the teaching journal shown and the feedback corner shown", async ({ page }) => {
  const { READ_PAGE } = await import("./desktop-lag.mjs");
  assert.equal(typeof READ_PAGE, "string", "desktop-lag.mjs does not export READ_PAGE");
  const read = async (body, script = "") => {
    await page.setContent(body);
    if (script) await page.evaluate(script);
    const state = await page.evaluate(READ_PAGE);
    return { menu: state.menu, menuDrawn: state.menuDrawn, journal: state.journal, feedback: state.feedback };
  };
  const menu = (library = "", plan = "") => `<button data-app-section="decoy" aria-pressed="true"></button>
    <div id="app-menu" popover><button data-app-section="plan" aria-pressed="false"></button><button data-app-section="library" aria-pressed="true"></button></div>
    <section id="app-plan" ${plan}><p>plan</p></section><section id="app-library" ${library}><div class="inner"><p>library</p></div></section>`;
  const show = `document.querySelector("#app-menu").showPopover()`;
  const base = { journal: false, feedback: false };

  assert.deepEqual(await read(menu()), { ...base, menu: undefined, menuDrawn: false }, "a closed menu reads no pressed section");
  assert.deepEqual(await read(menu(), show), { ...base, menu: "library", menuDrawn: true }, "an open menu reads its pressed section, not the decoy outside it, and its drawn pane");
  assert.deepEqual(await read(menu("hidden"), show), { ...base, menu: "library", menuDrawn: false }, "a hidden pane is not drawn");
  assert.deepEqual(await read(menu('aria-busy="true"'), show), { ...base, menu: "library", menuDrawn: false }, "a busy pane is not drawn");
  assert.deepEqual(await read(`${menu()}`.replace('<div class="inner">', '<div class="inner" aria-busy="true">'), show), { ...base, menu: "library", menuDrawn: false }, "a pane with a busy descendant is not drawn");
  assert.deepEqual(await read(menu("", 'aria-busy="true"'), show), { ...base, menu: "library", menuDrawn: true }, "another section's busy pane does not count");

  assert.equal((await read(`<div class="teaching-journal"><p>none yet</p></div>`)).journal, false, "a journal with no h3 is not shown");
  assert.equal((await read(`<h3>elsewhere</h3><div class="teaching-journal"></div>`)).journal, false, "an h3 outside the journal is not its h3");
  assert.equal((await read(`<div class="teaching-journal"><h3>Journal</h3></div>`)).journal, true, "a journal holding an h3 is shown");

  const corner = (picker, composer) => `<div class="feedback-corner"><div data-corner-picker ${picker}></div><form data-corner-composer ${composer}></form></div>`;
  assert.equal((await read(corner("hidden", "hidden"))).feedback, false, "a corner with its picker and composer hidden is not shown");
  assert.equal((await read(corner("", "hidden"))).feedback, true, "a shown picker shows the corner");
  assert.equal((await read(corner("hidden", ""))).feedback, true, "a shown composer shows the corner");
  assert.equal((await read(`<div data-corner-picker></div>`)).feedback, false, "a picker outside the feedback corner is not the corner's");
});

const SWITCHER_PAGE = (options) => `<select id="project">${options}</select>
  <script>
    document.body.dataset.project = "alpha";
    window.changes = [];
    document.querySelector("#project").addEventListener("change", (event) => {
      const chosen = event.target.value;
      window.changes.push([chosen, document.body.dataset.project]);
      setTimeout(() => { document.body.dataset.project = chosen; }, 300);
    });
  </script>`;
const SWITCHER_OPTIONS = `<option value="">Choose</option><option value="__new" data-app-new-project>New project</option>`
  + `<option value="alpha" selected>alpha</option><option value="beta">beta</option><option value="gamma">gamma</option>`;
const SWITCH_ROUND = { name: "switch-and-back", setup: [{ kind: "switch", to: "other" }], perform: [{ kind: "switch", to: "home" }], settled: { still: true },
  budget: { responseMs: 100, frameMs: 50, settledMs: 1000 }, limitMs: 10_000 };

async function withSwitcherPage(browser, options, use) {
  const page = await browser.newPage();
  try {
    await page.setContent(SWITCHER_PAGE(options));
    return await use(page);
  } finally {
    await page.close();
  }
}

test("8.55 pnpm lag:desktop's page read gives the project on show from body's data-project, and none when the page names none", async ({ page }) => {
  await page.setContent(`<p>no project yet</p>`);
  assert.equal((await page.evaluate(READ_PAGE)).project, undefined, "a page naming no project reads none");
  await page.evaluate(`document.body.dataset.project = "lag-standard"`);
  assert.equal((await page.evaluate(READ_PAGE)).project, "lag-standard");
  await page.evaluate(`document.body.dataset.project = "lag-other"`);
  assert.equal((await page.evaluate(READ_PAGE)).project, "lag-other");
});

test("8.55 pnpm lag:desktop's switch step chooses the first other project the switcher lists, or the run's own other, then home, waiting each time until the page names it", async ({ browser }) => {
  const ipc = { mark: async () => 0, since: async () => ({}) };
  await withSwitcherPage(browser, SWITCHER_OPTIONS, async (page) => {
    const round = await performRound(page, SWITCH_ROUND, ipc, { home: "alpha" });
    assert.ok(round, "the round was performed");
    assert.deepEqual(await page.evaluate("window.changes"), [["beta", "alpha"], ["alpha", "beta"]],
      "other is the first project listed that is neither home, the empty choice nor the new-project option");
    assert.equal(await page.evaluate("document.body.dataset.project"), "alpha", "the perform step returned only once the page named home");
  });
  await withSwitcherPage(browser, SWITCHER_OPTIONS, async (page) => {
    await performRound(page, SWITCH_ROUND, ipc, { home: "alpha", other: "gamma" });
    assert.deepEqual(await page.evaluate("window.changes"), [["gamma", "alpha"], ["alpha", "gamma"]], "the run's own other project is the one switched to");
  });
  await withSwitcherPage(browser, SWITCHER_OPTIONS, async (page) => {
    await page.evaluate(`document.querySelector("#project").value = "beta"; document.body.dataset.project = "beta"`);
    await performRound(page, { ...SWITCH_ROUND, setup: [], perform: [{ kind: "switch", to: "home" }] }, ipc, { home: "alpha" });
    assert.deepEqual(await page.evaluate("window.changes"), [["alpha", "beta"]], "home is the project the track keeps, not the one on show");
    assert.equal(await page.evaluate("document.body.dataset.project"), "alpha");
  });
});

test("8.55 pnpm lag:desktop's switch step reads NOT RUN when the switcher lists no other project, and when the page never names the project chosen", async ({ browser }) => {
  const ipc = { mark: async () => 0, since: async () => ({}) };
  const only = `<option value="">Choose</option><option value="__new" data-app-new-project>New project</option><option value="alpha" selected>alpha</option>`;
  await withSwitcherPage(browser, only, async (page) => {
    await assert.rejects(performRound(page, SWITCH_ROUND, ipc, { home: "alpha" }), (error) => error instanceof NotRun && /no other project/.test(error.message));
    assert.deepEqual(await page.evaluate("window.changes"), [], "nothing was chosen");
  });
  await withSwitcherPage(browser, SWITCHER_OPTIONS, async (page) => {
    await page.evaluate(`document.querySelector("#project").addEventListener("change", () => { document.body.dataset.project = "alpha"; }, true)`);
    await page.evaluate(`window.setTimeout = () => 0`);
    await assert.rejects(performRound(page, { ...SWITCH_ROUND, limitMs: 400 }, ipc, { home: "alpha" }), NotRun);
  });
});

test("8.55 pnpm lag:desktop's measuring page keeps the project it showed at ready as home and the run's other project, for the switch steps of its rounds", async ({ browser }) => {
  const out = mkdtempSync(path.join(tmpdir(), "lag-switch-"));
  try {
    const ipc = { mark: async () => 0, since: async () => ({}), all: async () => [] };
    const session = (page, extra = {}) => ({ page, ipc, state: "ready", readyMs: 1, extra: async () => ({}), ...extra });
    await withSwitcherPage(browser, SWITCHER_OPTIONS, async (page) => {
      const { side } = await startMeasuring(session(page, { other: "gamma" }), { out, size: "live" });
      await side.perform(SWITCH_ROUND);
      assert.deepEqual(await page.evaluate("window.changes"), [["gamma", "alpha"], ["alpha", "gamma"]], "home is alpha, which the page showed at ready, and other the session's gamma");
    });
    await withSwitcherPage(browser, SWITCHER_OPTIONS, async (page) => {
      const { side } = await startMeasuring(session(page), { out, size: "live" });
      await side.perform(SWITCH_ROUND);
      assert.deepEqual(await page.evaluate("window.changes"), [["beta", "alpha"], ["alpha", "beta"]], "with no other given, the first other project the switcher lists");
    });
  } finally {
    await removeTemp(out);
  }
});
