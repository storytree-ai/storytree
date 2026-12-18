import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture } from '../../../../../apps/desktop/src/capture/index.ts';
import { freshFromCheckout } from '../../../../../apps/desktop/src/capture/fresh-seed.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';
import { DETAIL_ZOOM } from '../../../src/view/zoom-detail.ts';
import { sceneParts } from '../../../src/render/scene-parts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/view/evidence', 'agent-pins');
const name = process.argv.slice(2).find(a => !a.startsWith('--')) ?? 'after';
const fresh = await freshFromCheckout();
const plainParts = story => { const nested = new Set(story.capabilities.flatMap(c => c.parent === undefined || c.parent === null ? [] : [c.id, c.parent])); return sceneParts({ [story.id]: fresh.survey[story.id] }).filter(p => p.story === story.id && !nested.has(p.capability) && p.shares.some(share => share.capability.includes('/'))).map(p => ({ ...p, nested })); };
const candidates = fresh.seed.tree.stories.filter(s => fresh.survey[s.id] !== undefined).map(story => ({ story, plain: plainParts(story) })).filter(c => c.plain.length > 0 && c.story.capabilities.some(cap => !c.plain[0].nested.has(cap.id) && cap.id !== c.plain[0].capability)).sort((a, b) => a.story.capabilities.length - b.story.capabilities.length || (a.story.title < b.story.title ? -1 : 1));
assert.ok(candidates.length > 0, 'no story holds a plain capability with surveyed parts and a plain neighbour');
const { story: island, plain } = candidates[0];
const seed = { ...fresh.seed, tree: { ...fresh.seed.tree, stories: [island] } }, survey = { [island.id]: fresh.survey[island.id] };
const titles = new Map(island.capabilities.map(c => [c.id, c.title]));
const [opened] = plain.sort((a, b) => b.shares.length - a.shares.length);
const capability = opened.capability, part = opened.shares.find(share => share.capability.includes('/')).capability;
const other = island.capabilities.find(c => c.id !== capability && !opened.nested.has(c.id)).id;
const gone = `${part.slice(0, part.lastIndexOf('/'))}/gone-from-the-code`;
console.error(`pinning ${titles.get(capability)} (part ${part}) and ${titles.get(other)}`);
const STORE = 'postgres://db/library';
island.capabilities.find(c => c.id === other).storeLinks = [{ store: STORE, table: 'records', direction: 'read', cites: ['src/records.ts:1'] }];
const at = '2026-11-16T00:00:00.000Z';
const pin = (n, anchor, icon, label, stale) => ({ pin: { id: `pin_${String(n).padStart(12, '0')}`, type: 'pin', version: 1, createdAt: at, updatedAt: at,
  fields: { anchor, icon, label, evidence: 'read in the code', commit: 'f'.repeat(40), at } }, ...(stale === undefined ? {} : { stale }) });
const pins = [
  pin(1, { capability, part }, 'cache', 'Search results cached'),
  pin(2, { capability }, 'config', 'Library settings'),
  pin(3, { capability, part: gone }, 'job', 'Nightly reindex', `${capability} has no part ${gone}`),
  pin(4, { capability: other }, 'api', 'Public read routes'),
  pin(5, { store: STORE, table: 'records' }, 'store', 'Every record'),
];
const dist = buildFolder(here);
await buildCapture({ dist });

const started = performance.now();
const phase = message => console.error(`[agent pins +${Math.round(performance.now() - started)}ms] ${message}`);
const until = async (page, what, predicate, arg, timeout = 300_000) => { phase(`wait for ${what}`); await page.waitForFunction(predicate, arg, { timeout, polling: 200 }); };
const eye = { radius: SHEET_RADIUS + PLATE_CLEARANCE, fov: SHEET_FOV };
const zoomTo = async (page, settle, zoom) => {
  await page.evaluate(({ zoom, radius, fov }) => {
    const { camera, size, invalidate } = window.__globe;
    camera.position.setLength(radius + Math.max(size.height, 1) / 2 / Math.tan(fov * Math.PI / 360) / zoom);
    camera.updateMatrixWorld(); invalidate();
  }, { zoom, ...eye });
  await settle(page, 12);
};
const face = async (page, target) => {
  if (!await page.evaluate(target => window.storytreeGlobe.face(target), target)) throw new Error(`no camera stop for ${JSON.stringify(target)}`);
  await until(page, 'the globe still', () => window.storytreeGlobe.still());
};
const measure = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.planet-pin')].filter(mark => mark.checkVisibility()).map(mark => [mark.dataset.pinPlace, {
  level: mark.dataset.pinLevel, count: Number(mark.dataset.pinCount), icons: mark.dataset.pinIcons, stale: Number(mark.dataset.pinStale),
  rows: [...mark.querySelectorAll('[data-pin-id]')].map(row => `${row.querySelector('[data-icon]').dataset.icon} ${row.querySelector('.planet-pin-label').textContent}${row.dataset.stale === undefined ? '' : ' (stale)'}`),
}])));
const results = {};
const own = `${capability}/`, onPart = `${capability}/${part}`, onOther = `${other}/`, onStore = `store:${STORE}`;

await runCapture({
  folder: pictures, dist, seed, survey, name, layouts: captureSeed('code-rows').layouts,
  answers: { pins: async () => pins },
  prepare: async ({ page }) => {
    await until(page, 'the ready map', () => document.body.dataset.state === 'ready');
    await until(page, 'every island laid out', () => document.querySelector('[data-layout="laying-out"]') === null, undefined, 1_200_000);
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
  },
  views: [{
    name: `${name}-far`,
    prepare: async ({ page, settle }) => { await face(page, { kind: 'story', story: island.id }); await zoomTo(page, settle, DETAIL_ZOOM.near * 0.7); },
    measure: async ({ page }) => (results.far = await measure(page)),
    expect: found => {
      assert.deepEqual([found[own]?.level, found[own]?.count, found[own]?.icons, found[own]?.stale], ['far', 3, 'cache config job', 1], 'zoomed out, the part\'s pins roll up to the capability: three icons, three pins, one stale');
      assert.deepEqual([found[onOther]?.count, found[onOther]?.icons], [1, 'api']);
      assert.equal(found[onStore]?.icons, 'store', 'the store\'s pin on its slab');
    },
  }, {
    name: `${name}-near`,
    prepare: async ({ page, settle }) => { await face(page, { kind: 'capability', capability }); await zoomTo(page, settle, DETAIL_ZOOM.near * 2); },
    measure: async ({ page }) => (results.near = await measure(page)),
    expect: found => {
      assert.equal(found[own]?.level, 'near');
      assert.deepEqual(found[own]?.rows, ['cache Search results cached', 'config Library settings', 'job Nightly reindex (stale)'], 'near, each pin\'s icon and label, the stale one marked');
    },
  }, {
    name: `${name}-opened`,
    prepare: async ({ page, settle }) => {
      await face(page, { kind: 'capability', capability });
      await zoomTo(page, settle, DETAIL_ZOOM.parts * 1.6);
      await until(page, 'the capability opened with its roads', capability => window.__globe.scene.getObjectByName(`opened-capability:${capability}`)?.userData.routed === true, capability);
      await until(page, 'the part\'s pin on its part', place => !!document.querySelector(`.planet-pin[data-pin-place="${CSS.escape(place)}"]`), onPart);
      await settle(page, 12);
    },
    measure: async ({ page }) => (results.opened = await measure(page)),
    expect: found => {
      assert.deepEqual(found[onPart]?.rows, ['cache Search results cached'], 'opened, the cache stands on its part');
      assert.deepEqual(found[own]?.rows, ['config Library settings', 'job Nightly reindex (stale)'], 'the capability keeps its own and the stale one, whose part is gone');
    },
  }],
});
writeFileSync(path.join(captureOutput(pictures, { name }), `${name}-measurements.json`), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results, null, 1));
