import assert from "node:assert/strict";
import path from "node:path";
import { after, test } from "node:test";
import { build } from "esbuild";
import { chromium, type Browser, type BrowserServer } from "playwright-core";
import { endChrome } from "./end-chrome.js";
import { quietFor, scaled } from "@storytree/test-waits";

function viewBundle(): Promise<string> {
  return bundled ??= bundleView();
}
let bundled: Promise<string> | undefined;

async function bundleView(): Promise<string> {
  const entry = `import { workStates } from "@storytree/arc-surface";
    import { createKnowledgeCore } from "@storytree/knowledge-core/view";
    import { forestScene, storyNodes } from ${JSON.stringify(path.join(import.meta.dirname, "../index.ts"))};
    import { openForestView } from ${JSON.stringify(path.join(import.meta.dirname, "forest-view.tsx"))};
    const health = { reported: { state: "passing" }, verified: { state: "passing" } };
    const capability = id => ({ id: id + "-cap", title: "1 · " + id, dependsOn: [], proposed: false, status: "healthy", contracts: [], health });
    const plan = { arcs: [], stories: ["one", "two"].map(id => ({ id, title: id, health, capabilities: [capability(id)] })) };
    plan.stories[0].capabilities.push({ ...capability("one-next"), dependsOn: ["one-cap"] });
    plan.stories[0].edges = [{ id: "edge-1", from: "one-next-cap", to: "one-cap", contracts: [{ id: "contract_edge", title: "next asks one by id", health }] }];
    const history = ["one", "two"].map((id, index) => ({ seq: index + 1, recordId: id, type: "story", action: "created",
      record: { id, type: "story", version: 1, fields: { title: id }, createdAt: new Date(index).toISOString(), updatedAt: new Date(index).toISOString() } }));
    const places = new Map(storyNodes(plan, history).map(node => [node.id, node.place]));
    globalThis.__painted = 0;
    globalThis.__guided = 0;
    openForestView(document.querySelector("#map"), () => {}, createKnowledgeCore("app"), { library: globalThis.__library === true, libraryBarAfterMs: globalThis.__library === true ? 0 : undefined, openGuide: () => { globalThis.__guided++; } }).then(view => {
      globalThis.__show = () => view.show(forestScene(plan, history, workStates([])), places);
      globalThis.__showEmpty = () => view.show({ islands: [] }, new Map());
      globalThis.__circle = (capabilities, contracts) => view.circle(capabilities, contracts);
      globalThis.__drawn = ms => Promise.race([view.drawn().then(() => { globalThis.__painted++; }),
        new Promise((_, no) => setTimeout(() => no(new Error("the globe said nothing of its frame in " + ms / 1000 + " s")), ms))]);
      globalThis.__ready = true;
    });`;
  const result = await build({
    stdin: { contents: entry, resolveDir: import.meta.dirname, loader: "js" }, bundle: true, write: false, format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }, loader: { ".glb": "binary", ".css": "empty" },
  });
  return result.outputFiles[0]!.text;
}

let server: Promise<BrowserServer> | undefined;
let launched: Promise<Browser> | undefined;
after(async () => { endChrome(await server, await launched); });
async function freshPage(t: { after(run: () => Promise<void>): void }) {
  server ??= chromium.launchServer({ channel: "chrome", headless: true });
  launched ??= server.then(running => chromium.connect(running.wsEndpoint()));
  const page = await (await launched).newPage({ viewport: { width: 800, height: 600 } });
  t.after(() => page.context().close());
  return page;
}

type Page = { __show(): void; __showEmpty(): void; __guided: number; __circle(capabilities: string[] | undefined, contracts: string[] | undefined): void; __drawn(ms: number): Promise<void>; __painted: number; __ready?: boolean };

test("3.75 · the globe says when it has painted a frame of the scene on show, including a show that changed nothing", async t => {
  const page = await freshPage(t);
  await page.setContent(`<div id="map" style="position:fixed;inset:0"></div>`);
  await page.addScriptTag({ content: await viewBundle() });
  await page.waitForFunction(() => (window as unknown as Page).__ready === true, undefined, { timeout: 60_000 });
  const frame = scaled(20_000);
  await page.evaluate(ms => { const win = window as unknown as Page; win.__show(); return win.__drawn(ms); }, frame);
  assert.ok(await page.evaluate(() => document.querySelector("#map canvas") !== null), "the globe is on the page once its scene is drawn");
  await page.evaluate(ms => { const win = window as unknown as Page; win.__show(); return win.__drawn(ms); }, frame);
  assert.equal(await page.evaluate(() => (window as unknown as Page).__painted), 2);
});

test("3.75 · after a circle with no new show, the globe says it has painted only once a frame has painted after the circle, and a circle that changes nothing says so at once", async t => {
  const page = await freshPage(t);
  await page.setContent(`<div id="map" style="position:fixed;inset:0"></div>`);
  await page.evaluate(() => {
    const win = window as unknown as { __frames: number };
    win.__frames = 0;
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => frame(time => { win.__frames++; callback(time); });
  });
  await page.addScriptTag({ content: await viewBundle() });
  await page.waitForFunction(() => (window as unknown as Page).__ready === true, undefined, { timeout: 60_000 });
  const frame = scaled(20_000);
  await page.evaluate(ms => { const win = window as unknown as Page; win.__show(); return win.__drawn(ms); }, frame);
  await page.evaluate(ms => { const win = window as unknown as Page; win.__circle(["one-cap"], ["contract_edge"]); return win.__drawn(ms); }, frame);
  const first = await page.evaluate(async ms => {
    const win = window as unknown as Page & { __frames: number };
    const before = win.__frames;
    win.__circle(["one-cap", "one-next-cap"], ["contract_edge"]);
    await win.__drawn(ms);
    return win.__frames - before;
  }, frame);
  assert.ok(first >= 1, `a frame painted after the circle before the globe said so (frames run: ${first})`);
  const again = await page.evaluate(async ms => {
    const win = window as unknown as Page & { __frames: number };
    const before = win.__frames;
    win.__circle(["one-cap", "one-next-cap"], ["contract_edge"]);
    await win.__drawn(ms);
    return win.__frames - before;
  }, frame);
  assert.equal(again, 0, "a circle that changes nothing needs no frame");
});

test("3.92 · the forest view draws an arc's open work on an edge's contracts, and no arc, without a fault", async t => {
  const page = await freshPage(t);
  const faults: string[] = [];
  page.on("pageerror", error => faults.push(error.message));
  await page.setContent(`<div id="map" style="position:fixed;inset:0"></div>`);
  await page.addScriptTag({ content: await viewBundle() });
  await page.waitForFunction(() => (window as unknown as Page).__ready === true, undefined, { timeout: 60_000 });
  const frame = scaled(20_000);
  await page.evaluate(ms => { const win = window as unknown as Page; win.__show(); return win.__drawn(ms); }, frame);
  for (const [capabilities, contracts] of [[[], ["contract_edge"]], [undefined, undefined]] as const) {
    await page.evaluate(([given, ms]) => { const win = window as unknown as Page; win.__circle(given[0], given[1]); win.__show(); return win.__drawn(ms); },
      [[capabilities === undefined ? undefined : [...capabilities], contracts === undefined ? undefined : [...contracts]], frame] as const);
  }
  assert.deepEqual(faults, [], "the page drew both with no error");
  assert.ok(await page.evaluate(() => document.querySelector("#map canvas") !== null));
});

test("3.107 · the map says why it is empty once a read finds no stories, its button opens the first-run guide, and it goes when stories arrive", async t => {
  const page = await freshPage(t);
  await page.setContent(`<div id="map" style="position:fixed;inset:0"></div>`);
  await page.addStyleTag({ path: path.join(import.meta.dirname, "styles.css") });
  await page.addScriptTag({ content: await viewBundle() });
  await page.waitForFunction(() => (window as unknown as Page).__ready === true, undefined, { timeout: 60_000 });
  const box = page.locator("#map .forest-empty-map");
  await page.waitForFunction(() => document.querySelector("#map .forest-views") !== null, undefined, { timeout: 60_000 });
  assert.equal(await box.count(), 0, "nothing before the project is read");
  await page.evaluate(ms => { const win = window as unknown as Page; win.__showEmpty(); return win.__drawn(ms); }, scaled(20_000));
  await box.waitFor({ timeout: 10_000 });
  assert.match(await box.innerText(), /Nothing on the map yet/);
  await page.evaluate(() => {
    const shown = document.querySelector("#map .forest-empty-map")!;
    const win = window as unknown as Page & { __boxChanged: () => boolean };
    let changed = false;
    new MutationObserver(records => { changed ||= records.some(record => shown.contains(record.target) || record.target.contains(shown)); })
      .observe(document.querySelector("#map")!, { subtree: true, childList: true, attributes: true, characterData: true });
    win.__boxChanged = () => changed || document.querySelector("#map .forest-empty-map") !== shown;
    win.__showEmpty();
    win.__showEmpty();
  });
  await quietFor(() => page.evaluate(() => (window as unknown as { __boxChanged: () => boolean }).__boxChanged()), 200, "unchanged news redrawing the empty map");
  if (process.env.STORYTREE_EMPTY_MAP_PICTURE) await page.screenshot({ path: process.env.STORYTREE_EMPTY_MAP_PICTURE });
  await box.getByRole("button", { name: "First-run guide" }).click();
  assert.equal(await page.evaluate(() => (window as unknown as Page).__guided), 1, "the button opens the guide");
  await page.evaluate(ms => { const win = window as unknown as Page; win.__show(); return win.__drawn(ms); }, scaled(20_000));
  assert.equal(await box.count(), 0, "gone once stories are on the map");
});

test("3.116 · pressing Library shows its loading bar while its notes are being hung, and takes it away once they are", async t => {
  const page = await freshPage(t);
  const faults: string[] = [];
  page.on("pageerror", error => faults.push(error.message));
  await page.setContent(`<div id="map" style="position:fixed;inset:0"></div>`);
  await page.addStyleTag({ path: path.join(import.meta.dirname, "styles.css") });
  await page.evaluate(() => { (window as unknown as { __library: boolean }).__library = true; });
  await page.addScriptTag({ content: await viewBundle() });
  await page.waitForFunction(() => (window as unknown as Page).__ready === true, undefined, { timeout: 60_000 });
  await page.evaluate(ms => { const win = window as unknown as Page; win.__show(); return win.__drawn(ms); }, scaled(20_000));
  await page.evaluate(() => {
    const win = window as unknown as { __barShown: boolean };
    win.__barShown = false;
    new MutationObserver(() => { win.__barShown ||= document.querySelector("#map .forest-library-progress[role=progressbar]") !== null; })
      .observe(document.querySelector("#map")!, { subtree: true, childList: true });
  });
  await page.locator("#map [data-globe-switch=library]").click();
  await page.waitForFunction(() => (window as unknown as { __barShown: boolean }).__barShown, undefined, { timeout: scaled(10_000) });
  await page.waitForFunction(() => document.querySelector("#map .forest-library-progress") === null, undefined, { timeout: scaled(20_000) });
  assert.deepEqual(faults, [], "the Library opened with no error");
});
