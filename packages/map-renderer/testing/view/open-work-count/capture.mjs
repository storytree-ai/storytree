import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { buildFolder, captureOutput, pageErrors, withCapture } from '@storytree/browser-pictures';
import { waitUntil } from '@storytree/test-waits';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/map/evidence', 'open-work-count');
const root = path.join(here, '../../..');
const rows = path.join(root, '../forest/testing/view/code-rows');
const read = file => JSON.parse(file.endsWith('.gz') ? gunzipSync(readFileSync(path.join(rows, file))) : readFileSync(path.join(rows, file)));
const seed = read('seed.json.gz'), survey = read('survey.json'), layouts = read('layouts.json.gz');
const dist = buildFolder(here);
const bundle = { absWorkingDir: root, bundle: true, format: 'iife', target: 'es2023', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning' };
await build({ ...bundle, outdir: dist, entryPoints: { 'road-worker': '@storytree/forest-world/road-worker', 'territory-worker': '@storytree/forest/territory-worker' } });
await build({
  ...bundle, outfile: path.join(dist, 'page.js'), jsx: 'automatic', loader: { '.glb': 'binary' },
  banner: { js: "globalThis.__storytreeCaptureGlobe = get => Object.defineProperty(globalThis, '__globe', { get, configurable: true });" },
  stdin: { resolveDir: root, contents: `
    import { workStates, openCapabilities, openContracts } from '@storytree/arc-surface';
    import { forestScene, storyNodes } from '@storytree/forest';
    import { createKnowledgeCore } from '@storytree/knowledge-core/view';
    import { openForestView } from './src/map/forest-view.tsx';
    fetch('seed.json').then(answer => answer.json()).then(async ({ tree, changes, survey }) => {
      const core = createKnowledgeCore('storytree');
      const view = await openForestView(document.querySelector('.forest'), selection => {
        delete document.body.dataset.selected;
        if (selection?.kind === 'story') document.body.dataset.selected = selection.id;
      }, core);
      core.take(changes, []);
      view.show(forestScene(tree, changes, workStates([]), survey), new Map(storyNodes(tree, changes, survey).map(node => [node.id, node.place])));
      globalThis.__openArc = arc => view.circle(openCapabilities(arc), openContracts(arc));
      await view.drawn();
      document.body.dataset.state = 'ready';
    });
  ` },
});
copyFileSync(path.join(root, 'src/map/styles.css'), path.join(dist, 'forest.css'));
writeFileSync(path.join(dist, 'index.html'), `<!doctype html>
<meta charset="utf-8">
<meta name="storytree-road-worker" content="road-worker.js">
<meta name="storytree-territory-worker" content="territory-worker.js">
<link rel="stylesheet" href="forest.css">
<main class="forest-workspace" data-theme="dark" style="position: fixed; inset: 0; background: var(--bg)"><div class="forest"></div></main>
<script src="page.js"></script>
`);

const settle = async (page, frames = 12) => {
  const draw = () => page.evaluate(async frames => {
    let settled = true;
    for (let i = 0; i < frames; i++) {
      window.__globe?.invalidate();
      await new Promise(requestAnimationFrame);
      settled &&= document.querySelector('[data-layout="settled"]') !== null;
    }
    return { settled, layingOut: document.querySelector('[data-layout="laying-out"]') !== null };
  }, frames);
  if ((await draw()).layingOut) await waitUntil(async () => (await draw()).settled, 180_000, 'the map to say it had settled');
};

const capture = views => withCapture({ folder: pictures, dist }, async ({ browser, origin, out }) => {
  writeFileSync(path.join(dist, 'seed.json'), JSON.stringify({ tree: seed.tree, changes: seed.changes.changes, survey }));
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  const errors = pageErrors(page), failed = [];
  page.on('response', response => { if (response.status() >= 400) failed.push(response.url()); });
  await page.addInitScript(kept => { for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value); }, layouts);
  await page.goto(`${origin}/index.html`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => document.body.dataset.state === 'ready', undefined, { timeout: 180_000 })
    .catch(error => { throw new Error(`${error.message}\n${errors.join('\n')}`); });
  await settle(page);
  for (const view of views) {
    await view.prepare?.(page);
    await settle(page);
    const value = await view.measure?.(page);
    view.expect?.(value);
    if (view.picture !== false) await page.screenshot({ path: path.join(out, `${view.name}.png`), timeout: 180_000 });
    if (value !== undefined) writeFileSync(path.join(out, `${view.name}.json`), JSON.stringify(value, null, 2) + '\n');
  }
  assert.deepEqual(errors, [], 'the captured page has no script or console errors');
  assert.deepEqual(failed, [], 'the captured page loads its assets');
});

const at = '2026-11-12T00:00:00.000Z';
const record = (id, type, fields) => ({ id, type, fields, version: 1, createdAt: at, updatedAt: at });
const work = (id, arc, title, status, capabilities) => record(id, 'increment', { arc, title, objective: title, status, parked: at, capabilities });
const tree = record('arc_tree', 'arc', { title: 'Capability tree: a map of capabilities', intent: 'See where work lands', endState: 'The look landed' });
const arcs = [{ arc: tree, state: 'active', questions: [], increments: [
  work('inc_ring', 'arc_tree', 'Open work: a hollow selection ring on arc select', 'active', ['capability_3c5ed8b3ca70', 'capability_6133809a4139', 'capability_8ffc78a4bad2', 'capability_d077e76e50d7']),
  work('inc_map', 'arc_tree', 'The map shows a transaction the library retries', 'proposal', ['capability_5a80222c88c4', 'capability_8ffc78a4bad2']),
  work('inc_3c', 'arc_tree', 'Rollout 2, step 3c: a picked link lights its way', 'closed', ['capability_33812c1d778b']),
] }];
const WORDS = "The arc's open work rings 5 capabilities and no link.";

const count = page => page.evaluate(() => document.querySelector('.forest-open-work')?.textContent ?? null);
const results = {};
await capture([{
    name: 'no-arc-selected',
    measure: async page => (results.none = await count(page)),
    expect: found => assert.equal(found, null),
  }, {
    name: 'arc-selected',
    prepare: async page => {
      await page.evaluate(arc => window.__openArc(arc), arcs[0]);
      await page.waitForFunction(() => document.querySelector('.forest-open-work') !== null, undefined, { timeout: 60_000 });
      await settle(page, 12);
    },
    measure: async page => (results.selected = await count(page)),
    expect: found => assert.equal(found, WORDS),
  }, {
    name: 'arc-selected-top-row',
    prepare: async page => {
      const box = await page.locator('.forest-top').boundingBox();
      await page.screenshot({ path: path.join(captureOutput(pictures), 'arc-selected-top-row.png'), clip: { x: 0, y: 0, width: box.x + box.width + 120, height: box.y + box.height + 60 } });
    },
    picture: false,
  }]);
writeFileSync(path.join(captureOutput(pictures), 'measurements.json'), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results));
