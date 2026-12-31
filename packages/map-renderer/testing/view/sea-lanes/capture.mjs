import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { buildFolder, captureOutput, pageErrors, withCapture } from '@storytree/browser-pictures';
import { waitUntil } from '@storytree/test-waits';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/map/evidence', 'sea-lanes');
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
    import { workStates } from '@storytree/arc-surface';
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

const capture = (surveyed, views) => withCapture({ folder: pictures, dist }, async ({ browser, origin, out }) => {
  writeFileSync(path.join(dist, 'seed.json'), JSON.stringify({ tree: seed.tree, changes: seed.changes.changes, survey: surveyed }));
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

const started = performance.now();
const phase = message => console.error(`[sea lanes +${Math.round(performance.now() - started)}ms] ${message}`);
const until = async (page, what, predicate, arg, timeout = 180_000) => { phase(`wait for ${what}`); await page.waitForFunction(predicate, arg, { timeout, polling: 200 }); };
const library = seed.tree.stories.find(story => story.title === 'The library').id;
const measure = page => page.evaluate(() => {
  const lanes = window.__globe.scene.getObjectByName('pathways:selection-lanes')?.userData.lanes ?? [];
  const lengths = lanes.map(lane => lane.length);
  return { lanes: lanes.length, longest: Math.round(Math.max(0, ...lengths)), total: Math.round(lengths.reduce((a, b) => a + b, 0)) };
});
const atRest = page => page.evaluate(() => {
  const group = window.__globe.scene.getObjectByName('globe-lanes');
  let meshes = 0;
  group?.traverse(object => { if (object.isMesh && object.name !== 'lane-rest') meshes++; });
  let roads = 0;
  window.__globe.scene.traverse(object => { if (object.name.startsWith('pathway:')) roads++; });
  return { lanes: group?.getObjectByName('pathways:selection-lanes')?.userData.lanes.length ?? 0, meshes, roads };
});
const results = {};

const selectLibrary = async page => {
  const island = await page.evaluate(story => window.storytreeGlobe.islands().find(i => i.story === story), library);
  await page.mouse.click(island.x, island.y);
  await until(page, 'The library selected, its lanes lit', story => document.body.dataset.selected === story
    && (window.__globe.scene.getObjectByName('pathways:selection-lanes')?.userData.lanes.length ?? 0) > 0, library);
  await until(page, 'the globe still', () => window.storytreeGlobe.still());
  await settle(page, 12);
};
const still = async page => { await until(page, 'the globe still', () => window.storytreeGlobe.still()); await settle(page, 12); };

await capture(survey, [{
    name: 'at-rest', prepare: still,
    measure: async page => (results.rest = await atRest(page)),
    expect: found => assert.deepEqual(found, { lanes: 0, meshes: 0, roads: 0 }, 'at rest no lane is lit and no road is drawn between islands'),
  }, {
    name: 'the-library-selected', prepare: selectLibrary,
    measure: async page => (results.library = await measure(page)),
    expect: found => assert.ok(found.lanes > 0, 'The library lights its lanes'),
  }]);

const story = title => seed.tree.stories.find(one => one.title === title).id;
const plumbed = { ...survey, [library]: { ...survey[library], edges: [...survey[library].edges ?? [],
  { story: story('The command line'), typeOnly: false, files: [{ from: 'src/build-step.ts', typeOnly: false, plumbing: 'build step' }] },
  { story: story('Desktop app'), typeOnly: false, files: [{ from: 'src/cleanup.ts', typeOnly: false, plumbing: 'cleanup' }] }] } };
const plumbing = (page, ends) => page.evaluate(ends => {
  const group = window.__globe.scene.getObjectByName('pathways:selection-lanes');
  const lit = (group?.userData.lanes ?? []).flatMap(lane => lane.links);
  const colours = new Set(), others = [];
  group?.traverse(object => { if (!object.isMesh) return; if (!object.name.startsWith('lane:')) others.push(object.name); colours.add(object.material.uniforms.uColour.value.getHexString()); });
  return { lanes: ends.filter(end => lit.includes(end)), others, colours: colours.size };
}, ends);
const plumbingEnds = [`${library}->${story('The command line')}`, `${library}->${story('Desktop app')}`];
await capture(plumbed, [{
    name: 'plumbing-at-rest', prepare: still,
    measure: async page => (results.plumbingRest = await plumbing(page, plumbingEnds)),
    expect: found => assert.deepEqual(found, { lanes: [], others: [], colours: 0 }, 'at rest the sea carries no line'),
  }, {
    name: 'plumbing-the-library-selected', prepare: selectLibrary,
    measure: async page => (results.plumbing = { ...await plumbing(page, plumbingEnds), labels: await page.evaluate(() => document.querySelectorAll('[data-plumbing]').length) }),
    expect: found => assert.deepEqual(found, { lanes: plumbingEnds, others: [], colours: 1, labels: 0 }, 'The library lights its two plumbing calls as lanes like the rest, one colour, no label'),
  }]);
writeFileSync(path.join(captureOutput(pictures), 'measurements.json'), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results));
