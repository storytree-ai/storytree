import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type BrowserServer, type Page } from "playwright-core";
import { waitUntil } from "@storytree/test-waits";

const MAP = path.join(import.meta.dirname, "..");
const bundles = new Map<string, Promise<string>>();

export function mapBundle(linked = false, { late = false, unclaimed = false, parted = false }: { late?: boolean; unclaimed?: boolean; parted?: boolean } = {}): Promise<string> {
  const key = JSON.stringify([linked, late, unclaimed, parted]);
  if (!bundles.has(key)) bundles.set(key, bundleMap(linked, late, unclaimed, parted));
  return bundles.get(key)!;
}
const PENDING_WORK = `globalThis.__pending = 0; {
  const frames = new Set(), turns = new Set(), frame = requestAnimationFrame.bind(globalThis), unframe = cancelAnimationFrame.bind(globalThis);
  const later = setTimeout.bind(globalThis), unlater = clearTimeout.bind(globalThis), count = () => { globalThis.__pending = frames.size + turns.size; };
  globalThis.requestAnimationFrame = run => { const id = frame(at => { frames.delete(id); count(); run(at); }); frames.add(id); count(); return id; };
  globalThis.cancelAnimationFrame = id => { frames.delete(id); count(); unframe(id); };
  globalThis.setTimeout = (run, ms, ...rest) => {
    if (ms) return later(run, ms, ...rest);
    const id = later(() => { turns.delete(id); count(); run(...rest); }); turns.add(id); count(); return id;
  };
  globalThis.clearTimeout = id => { turns.delete(id); count(); unlater(id); };
}
`;
async function bundleMap(linked: boolean, late: boolean, unclaimed: boolean, parted = false): Promise<string> {
  const entry = `import { createElement } from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync as flushPage } from "react-dom";
    import { flushSync } from "@react-three/fiber";
    import { workStates } from "@storytree/arc-surface";
    import { createKnowledgeCore } from "@storytree/knowledge-core/view";
    import { forestScene, storyNodes } from "@storytree/forest";
    import { PlanetView } from ${JSON.stringify(path.join(MAP, "planet-view.tsx"))};
    import { LayoutProgress } from ${JSON.stringify(path.join(MAP, "layout-progress.tsx"))};
    import { sheetEyeZoom } from "@storytree/forest-world/planet";
    const linked = ${JSON.stringify(linked)};
    // Unclaimed: story one is surveyed with as much code in no part as in its part, so its island has land no part's.
    const survey = ${JSON.stringify(unclaimed)} ? { one: { files: [{ path: "a.ts", lines: 100, capability: "one-cap" }, { path: "b.ts", lines: 100 }], imports: [] } }
      // Parted: story one's capability holds two code parts, which it opens into at the parts level (3.112).
      : ${JSON.stringify(parted)} ? { one: { files: [{ path: "src/a/index.ts", lines: 100, capability: "one-cap" }, { path: "src/b/index.ts", lines: 80, capability: "one-cap" }], imports: [{ from: "src/a/index.ts", to: "src/b/index.ts" }],
        parts: { capabilities: { "one-cap": [{ folder: "src/a", entry: "src/a/index.ts", files: ["src/a/index.ts"], parts: [] }, { folder: "src/b", entry: "src/b/index.ts", files: ["src/b/index.ts"], parts: [] }] }, clashes: [] } } } : {};
    const health = { reported: { state: "passing" }, verified: { state: "passing" } };
    const capability = (id, dependsOn = []) => ({ id: id + "-cap", title: "1 · " + id, dependsOn, proposed: false, status: "healthy", contracts: [], health });
    const capabilities = id => !linked ? [capability(id)]
      : [capability(id, [id + "-b-cap", ...(id === "one" ? ["two-cap"] : [])]), { ...capability(id + "-b"), title: "2 · " + id }];
    const ids = added => ["one", "two", ...added];
    const plan = (titles, added = []) => ({ arcs: [], stories: ids(added).map((id, index) => ({ id, title: titles[index] ?? id, health, capabilities: capabilities(id) })) });
    const history = added => ids(added).map((id, index) => ({ seq: index + 1, recordId: id, type: "story", action: "created",
      record: { id, type: "story", version: 1, fields: { title: id }, createdAt: new Date(index).toISOString(), updatedAt: new Date(index).toISOString() } }));
    const placed = added => new Map(storyNodes(plan(["one", "two"], added), history(added)).map(node => [node.id, node.place]));
    const places = placed([]);
    const core = globalThis.__core = createKnowledgeCore("app"), root = createRoot(document.querySelector("#map"));
    // The map's top-left mark over the same islands, as the forest view mounts it (3.96, 3.98, 3.101).
    const mark = createRoot(document.body.appendChild(document.createElement("div")));
    const onControls = controls => { if (controls !== undefined) globalThis.__controls = controls; };
    globalThis.__show = (titles, selected, { added = [], ...more } = {}) => {
      const scene = forestScene(plan(titles, added), history(added), workStates([]), survey);
      root.render(createElement(PlanetView, { core, scene, places: added.length === 0 ? places : placed(added), wisps: [], selected, onPick: () => {}, onNote: () => {}, onControls, ...more }));
      mark.render(createElement(LayoutProgress, { islands: scene.islands.map(island => ({ story: island.story, territories: island.land?.territories })) }));
    };
    globalThis.__flushSync = flushSync;
    globalThis.__showNow = (...args) => flushSync(() => flushPage(() => globalThis.__show(...args)));
    globalThis.__picks = [];
    globalThis.__pick = (...pick) => globalThis.__picks.push(pick);
    globalThis.__zoom = () => sheetEyeZoom(globalThis.__globe.camera, globalThis.__globe.size);
    if (${JSON.stringify(late)}) {
      root.render(createElement(PlanetView, { core, scene: forestScene({ arcs: [], stories: [] }, [], workStates([])), places: new Map(), wisps: [],
        selected: undefined, onPick: () => {}, onNote: () => {} }));
      setTimeout(() => globalThis.__show(["one", "two"]), 1500);
    } else globalThis.__show(["one", "two"]);`;
  const result = await build({
    stdin: { contents: entry, resolveDir: MAP, loader: "js" }, bundle: true, write: false, format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }, loader: { ".glb": "binary" },
    banner: { js: PENDING_WORK + "globalThis.__renders = 0; globalThis.__storytreeCaptureGlobe = get => Object.defineProperty(globalThis, '__globe', { get, configurable: true }); globalThis.__storytreeCaptureNavigation = nav => { globalThis.__renders++; globalThis.__nav = nav; };" },
  });
  return result.outputFiles[0]!.text;
}

export let server: Promise<BrowserServer> | undefined;
export let launched: Promise<Browser> | undefined;
export async function freshPage(t: { after(run: () => Promise<void>): void }, viewport: { width: number; height: number }): Promise<Page> {
  server ??= chromium.launchServer({ channel: "chrome", headless: true });
  launched ??= server.then(running => chromium.connect(running.wsEndpoint()));
  const page = await (await launched).newPage({ viewport });
  t.after(() => page.context().close());
  return page;
}

export async function openedMap(t: { after(run: () => Promise<void>): void }, linked = false, viewport = { width: 800, height: 600 }, contents: { unclaimed?: boolean; parted?: boolean } = {}) {
  return openedOn(await freshPage(t, viewport), linked, contents);
}

export async function openedOn(page: Page, linked = false, { unclaimed = false, parted = false } = {}) {
  await page.setContent(`<div id="map" style="position:fixed;inset:0"></div>`);
  await page.addScriptTag({ content: await mapBundle(linked, { unclaimed, parted }) });
  await page.waitForFunction(() => {
    const { __globe: globe, __nav: nav } = window as unknown as { __globe?: { scene: { getObjectByName(name: string): unknown } }; __nav?: unknown };
    return nav !== undefined && globe?.scene.getObjectByName("planet:two") !== undefined;
  }, undefined, { timeout: 60_000 }).catch((error: Error) => { throw new Error(`the map did not open with its second island drawn: ${error.message}`, { cause: error }); });
  const renders = () => page.evaluate(() => (window as unknown as { __renders: number }).__renders);
  const built = () => page.evaluate(() => {
    type Part = { uuid: string; geometry?: { drawRange: { count: number } } };
    const { __globe: globe, __renders: renders, __pending: pending } = window as unknown as { __renders: number; __pending: number; __globe: { scene: { getObjectByName(name: string): { getObjectByName(name: string): Part | undefined } | undefined } } };
    const lands = ["one", "two"].map(story => globe.scene.getObjectByName(`planet:${story}`));
    const drawn = lands.map(island => island?.getObjectByName("territory-land")?.uuid);
    const routed = lands.every(island => island?.getObjectByName("island-roads") !== undefined);
    const whole = lands.every(island => (island?.getObjectByName("territory-borders")?.geometry?.drawRange.count ?? Infinity) === Infinity);
    return pending === 0 && drawn.every(uuid => uuid !== undefined) && routed && whole ? JSON.stringify([renders, drawn]) : undefined;
  });
  let last: string | undefined;
  await waitUntil(async () => { const now = await built(); const still = now !== undefined && now === last; last = now; return still; }, 30_000, "the map view to stop rendering after it opens, its islands' land built");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.evaluate(() => new Promise(requestAnimationFrame));
  return { page, renders };
}

export async function settled<T>(page: Page, read: () => Promise<T>, what: string): Promise<T> {
  let last: string | undefined, now: { pending: number; renders: number; read: T } | undefined;
  try {
    await waitUntil(async () => {
      now = { ...await page.evaluate(() => { const { __pending: pending, __renders: renders } = window as unknown as { __pending: number; __renders: number }; return { pending, renders }; }), read: await read() };
      const text = JSON.stringify(now), still = now.pending === 0 && text === last;
      last = text;
      return still;
    }, 10_000, what);
  } catch (error) {
    throw new Error(`${(error as Error).message}; last read ${last}`);
  }
  return now!.read;
}
