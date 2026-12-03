// Capability 3 · Story node render
import assert from "node:assert/strict";
import path from "node:path";
import { after, test } from "node:test";
import { build } from "esbuild";
import { chromium, type Browser, type BrowserServer } from "playwright-core";
import { endChrome } from "./end-chrome.js";
import { scaled, waitUntil } from "@storytree/test-waits";

const STORIES = 20, ROWS = 5;

async function bundleView(pointed = false): Promise<string> {
  const entry = `import { workStates } from "@storytree/arc-surface";
    import { createKnowledgeCore } from "@storytree/knowledge-core/view";
    import { forestScene, storyNodes } from ${JSON.stringify(path.join(import.meta.dirname, "../index.ts"))};
    import { openForestView } from ${JSON.stringify(path.join(import.meta.dirname, "forest-view.tsx"))};
    const health = { reported: { state: "passing" }, verified: { state: ${JSON.stringify(pointed ? "passing" : "failing")} } };
    const ids = Array.from({ length: ${STORIES} }, (_, index) => "s" + index);
    const plan = { arcs: [], stories: ids.map((id, index) => ({ id, title: id, health, capabilities: [{ id: id + "-cap", title: "1 · " + id, dependsOn: index >= ${ROWS} ? ["s" + (index - ${ROWS}) + "-cap"] : [], proposed: false, status: "unhealthy", contracts: [], health }] })) };
    const history = ids.map((id, index) => ({ seq: index + 1, recordId: id, type: "story", action: "created",
      record: { id, type: "story", version: 1, fields: { title: id }, createdAt: new Date(index).toISOString(), updatedAt: new Date(index).toISOString() } }));
    const places = new Map(storyNodes(plan, history).map(node => [node.id, node.place]));
    openForestView(document.querySelector("#map"), () => {}, createKnowledgeCore("app")).then(view => {
      const survey = ${JSON.stringify(pointed)} ? Object.fromEntries(ids.map(id => [id, { files: [{ path: "a.ts", lines: 100, capability: id + "-cap" }], imports: [] }])) : {};
      view.show(forestScene(plan, history, workStates([]), survey), places);
      if (${JSON.stringify(pointed)}) view.showWisps(ids.map(id => ({ session: "session-" + id, story: id, colour: "#56b4e9", faded: false, capabilities: [], pointer: { capability: id + "-cap", question: "q-" + id } })));
      globalThis.__ready = true;
    });`;
  const result = await build({
    stdin: { contents: entry, resolveDir: import.meta.dirname, loader: "js" }, bundle: true, write: false, format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }, loader: { ".glb": "binary", ".css": "empty" },
  });
  return result.outputFiles[0]!.text;
}

let bundled: Promise<string> | undefined;
let bundledPointed: Promise<string> | undefined;
let server: Promise<BrowserServer> | undefined;
let launched: Promise<Browser> | undefined;
after(async () => { endChrome(await server, await launched); });

test("3.11 · with the story panel open, every edge marker takes a real click: the top row's Stories and Library switch and the compass never cover it, and the click pans its island into view", async t => {
  server ??= chromium.launchServer({ channel: "chrome", headless: true });
  launched ??= server.then(running => chromium.connect(running.wsEndpoint()));
  const page = await (await launched).newPage({ viewport: { width: 1440, height: 960 } });
  t.after(() => page.context().close());
  await page.setContent(`<div style="position:fixed;inset:48px 0 0 0"><div id="map" style="position:absolute;inset:0"></div><aside class="story-panel" style="position:absolute;top:0;right:0;bottom:0;width:492px"></aside></div>`);
  await page.addStyleTag({ path: path.join(import.meta.dirname, "styles.css") });
  await page.addScriptTag({ content: await (bundled ??= bundleView()) });
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true, undefined, { timeout: 60_000 });
  await page.waitForSelector("canvas");
  const markers = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".planet-edge-marker[data-failing-story]")].map(marker => {
    const box = marker.getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { story: marker.dataset.failingStory!, at: hit === marker || marker.contains(hit) ? undefined : `${hit?.tagName.toLowerCase()}.${hit?.getAttribute("class") ?? ""}` };
  }));
  const standing = async () => {
    let last = "", now = "";
    await waitUntil(async () => { now = JSON.stringify(await markers()); const still = now === last; last = now; return still; }, 15_000, "the edge markers to stand still");
    return JSON.parse(now) as Awaited<ReturnType<typeof markers>>;
  };
  await page.mouse.move(455, 500);
  for (let step = 0; step < 26; step++) { await page.mouse.wheel(0, -240); await page.evaluate(() => new Promise(requestAnimationFrame)); }
  const covered: string[] = [];
  let shown = 0;
  for (const [phase, by] of [-365, 150, 150].entries()) {
    await page.mouse.move(455, 500);
    await page.mouse.down();
    for (let step = 1; step <= 10; step++) await page.mouse.move(455 + by * step / 10, 500);
    await page.mouse.up();
    const now = await standing();
    shown = Math.max(shown, now.length);
    covered.push(...now.filter(marker => marker.at !== undefined).map(marker => `${marker.story} in view ${phase + 1} under ${marker.at}`));
  }
  assert.ok(shown >= 6, `the map shows its failing islands' edge markers (${shown})`);
  assert.deepEqual(covered, [], "every edge marker's centre hits the marker itself, not the controls over the canvas");
  for (const story of (await standing()).map(marker => marker.story).slice(0, 2)) {
    const marker = page.locator(`.planet-edge-marker[data-failing-story="${story}"]`);
    if (await marker.count() === 0) continue;
    await marker.click({ timeout: scaled(5_000) });
    await waitUntil(async () => await marker.count() === 0, 15_000, `island ${story} to pan into view after its marker was clicked`);
  }
});

test("3.89 · with the story panel open, every session-pointer edge marker takes a real click: the top row's Stories and Library switch and the compass never cover it, and the click pans its island into view", async t => {
  server ??= chromium.launchServer({ channel: "chrome", headless: true });
  launched ??= server.then(running => chromium.connect(running.wsEndpoint()));
  const page = await (await launched).newPage({ viewport: { width: 1440, height: 960 } });
  t.after(() => page.context().close());
  await page.setContent(`<div style="position:fixed;inset:48px 0 0 0"><div id="map" style="position:absolute;inset:0"></div><aside class="story-panel" style="position:absolute;top:0;right:0;bottom:0;width:492px"></aside></div>`);
  await page.addStyleTag({ path: path.join(import.meta.dirname, "styles.css") });
  await page.addScriptTag({ content: await (bundledPointed ??= bundleView(true)) });
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true, undefined, { timeout: 60_000 });
  await page.waitForSelector("canvas");
  const markers = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".planet-edge-pointer[data-pointer]")].map(marker => {
    const box = marker.getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { pointer: marker.dataset.pointer!, at: hit === marker || marker.contains(hit) ? undefined : `${hit?.tagName.toLowerCase()}.${hit?.getAttribute("class") ?? ""}` };
  }));
  const standing = async () => {
    let last = "", now = "";
    await waitUntil(async () => { now = JSON.stringify(await markers()); const still = now === last; last = now; return still; }, 15_000, "the pointer markers to stand still");
    return JSON.parse(now) as Awaited<ReturnType<typeof markers>>;
  };
  await page.mouse.move(455, 500);
  for (let step = 0; step < 26; step++) { await page.mouse.wheel(0, -240); await page.evaluate(() => new Promise(requestAnimationFrame)); }
  const covered: string[] = [];
  let shown = 0;
  for (const [phase, by] of [-365, 150, 150].entries()) {
    await page.mouse.move(455, 500);
    await page.mouse.down();
    for (let step = 1; step <= 10; step++) await page.mouse.move(455 + by * step / 10, 500);
    await page.mouse.up();
    const now = await standing();
    shown = Math.max(shown, now.length);
    covered.push(...now.filter(marker => marker.at !== undefined).map(marker => `${marker.pointer} in view ${phase + 1} under ${marker.at}`));
  }
  assert.ok(shown >= 6, `the map shows its pointed capabilities' edge markers (${shown})`);
  assert.deepEqual(covered, [], "every pointer marker's centre hits the marker itself, not the controls over the canvas");
  for (const pointer of (await standing()).map(marker => marker.pointer).slice(0, 2)) {
    const marker = page.locator(`.planet-edge-pointer[data-pointer="${pointer}"]`);
    if (await marker.count() === 0) continue;
    await marker.click({ timeout: scaled(15_000) });
    await waitUntil(async () => await marker.count() === 0, 15_000, `the capability ${pointer} to pan into view after its marker was clicked`);
  }
});
