import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureSeed, runCapture } from '../../../../apps/desktop/src/capture/index.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../src/planet/PlanetWorldCanvas.tsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../src/planet/evidence', process.env.SMOOTH_LANES_FOLDER ?? 'smooth-lanes');
const label = process.env.SMOOTH_LANES_LABEL ?? 'after';
const { seed, survey } = captureSeed('code-rows');
const dist = buildFolder(here, label);
await buildCapture({ dist });

const started = performance.now();
const phase = message => console.error(`[smooth lanes ${label} +${Math.round(performance.now() - started)}ms] ${message}`);
const until = async (page, what, predicate, arg, timeout = 300_000) => { phase(`wait for ${what}`); await page.waitForFunction(predicate, arg, { timeout, polling: 250 }); };
const eye = { radius: SHEET_RADIUS + PLATE_CLEARANCE, fov: SHEET_FOV };
const story = seed.tree.stories.find(one => one.title === (process.env.SMOOTH_LANES_STORY ?? 'Plugin loader')).id;
const zoomTo = async (page, settle, zoom) => {
  await page.evaluate(({ zoom, radius, fov }) => {
    const { camera, size, invalidate } = window.__globe;
    camera.position.setLength(radius + Math.max(size.height, 1) / 2 / Math.tan(fov * Math.PI / 360) / zoom);
    camera.updateMatrixWorld(); invalidate();
  }, { zoom, ...eye });
  await settle(page, 12);
};
const face = async (page, settle, zoom) => {
  if (!await page.evaluate(id => window.storytreeGlobe.face({ kind: 'story', story: id }), story)) throw new Error('no camera stop for the story');
  await until(page, 'the globe still', () => window.storytreeGlobe.still());
  await zoomTo(page, settle, zoom);
};
const select = async (page, settle) => {
  const island = await page.evaluate(id => window.storytreeGlobe.islands().find(i => i.story === id), story);
  await page.mouse.click(island.x, island.y);
  await until(page, 'the story selected, its lanes lit', id => document.body.dataset.selected === id
    && (window.__globe.scene.getObjectByName('pathways:selection-lanes')?.userData.lanes.length ?? 0) > 0, story);
  await until(page, 'the globe still', () => window.storytreeGlobe.still());
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('aside, section, [role="dialog"], div')) {
      const box = element.getBoundingClientRect(), style = getComputedStyle(element);
      if (style.position !== 'static' && box.left > innerWidth * 0.5 && box.height > innerHeight * 0.6 && box.width < innerWidth * 0.6) element.style.visibility = 'hidden';
    }
  });
  await settle(page, 12);
};
const lit = page => page.evaluate(() => (window.__globe.scene.getObjectByName('pathways:selection-lanes')?.userData.lanes ?? []).length);
const zooms = (process.env.SMOOTH_LANES_ZOOMS ?? '2.2,4.5').split(',').map(Number);

await runCapture({
  folder: pictures, dist, seed, survey,
  prepare: async ({ page, settle }) => {
    await until(page, 'the ready map', () => document.body.dataset.state === 'ready');
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
    await page.keyboard.press('Control+B');
    await until(page, 'the lanes at rest', () => window.__globe.scene.getObjectByName('pathways:rest-lanes') !== undefined);
    await settle(page);
  },
  views: [...zooms.map(zoom => ({
    name: `${label}-rest-${zoom}`, prepare: async ({ page, settle }) => { await page.keyboard.press('Escape'); await face(page, settle, zoom); },
    measure: async ({ page }) => lit(page), expect: found => assert.equal(found, 0, 'nothing selected at rest'),
  })), ...zooms.map((zoom, i) => ({
    name: `${label}-selected-${zoom}`, prepare: async ({ page, settle }) => { if (i === 0) await select(page, settle); await face(page, settle, zoom); },
    measure: async ({ page }) => lit(page), expect: found => assert.ok(found > 0, 'the selected story lights its lanes'),
  }))],
});
