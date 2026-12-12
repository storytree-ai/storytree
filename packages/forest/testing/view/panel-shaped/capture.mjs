import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture } from '../../../../../apps/desktop/src/capture/index.ts';
import { seedHolding } from '../../../../../apps/desktop/src/capture/fresh-seed.ts';
import { topId } from '../../../src/render/top-parts.ts';
import { DETAIL_ZOOM } from '../../../src/view/zoom-detail.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/view/evidence', 'panel-shaped');
const arg = flag => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined);
const name = process.argv.slice(2).find(a => !a.startsWith('--') && a !== arg('--prefix') && a !== arg('--zoom')) ?? 'after';
const fresh = await seedHolding(['The library'], { committed: () => ({ seed: { tree: { stories: [] } }, survey: {} }) });
const library = fresh.seed.tree.stories.find(story => story.title === 'The library');
const seed = { ...fresh.seed, tree: { ...fresh.seed.tree, stories: [library] } }, survey = { [library.id]: fresh.survey[library.id] };
const capability = library.capabilities.find(c => c.title.startsWith(arg('--prefix') ?? '33 '));
const opened = topId(library.id, capability.id);
const dist = buildFolder(here);
await buildCapture({ dist });

const until = async (page, predicate, arg, timeout = 300_000) => page.waitForFunction(predicate, arg, { timeout, polling: 200 });
const eye = { radius: SHEET_RADIUS + PLATE_CLEARANCE, fov: SHEET_FOV };
const zoomTo = async (page, settle, zoom) => {
  await page.evaluate(({ zoom, radius, fov }) => {
    const { camera, size, invalidate } = window.__globe;
    camera.position.setLength(radius + Math.max(size.height, 1) / 2 / Math.tan(fov * Math.PI / 360) / zoom);
    camera.updateMatrixWorld(); invalidate();
  }, { zoom, ...eye });
  await settle(page, 12);
};
const results = {};
const shape = page => page.evaluate(() => {
  const section = document.querySelector('aside.story-panel .panel-microscope');
  if (section === null) return undefined;
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const coast = section.querySelector('.scope-coast');
  return {
    root: section.dataset.scopeRoot,
    coast: coast.tagName, coastBox: box(coast),
    territories: section.querySelectorAll('[data-scope-child]').length,
    roads: (section.querySelector('.scope-roads')?.getAttribute('d') ?? '').split('M').filter(Boolean).length,
    gates: [...section.querySelectorAll('[data-scope-gate]')].map(g => g.dataset.scopeGate),
  };
});

await runCapture({
  folder: pictures, dist, seed, survey, name, viewport: { width: 2400, height: 1700 }, layouts: captureSeed('code-rows').layouts,
  prepare: async ({ page }) => {
    await until(page, () => document.body.dataset.state === 'ready');
    await until(page, () => document.querySelector('[data-layout="laying-out"]') === null, undefined, 1_200_000);
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
    await until(page, story => !!window.__globe.scene.getObjectByName(`planet:${story}`)?.getObjectByName('island-roads'), library.id, 1_200_000);
  },
  views: [{
    name: `${name}-panel`,
    prepare: async ({ page, settle }) => {
      if (await page.evaluate(() => document.body.dataset.selected !== undefined)) { await page.keyboard.press('Escape'); await until(page, () => document.body.dataset.selected === undefined, undefined, 60_000); }
      if (!await page.evaluate(story => window.storytreeGlobe.face({ kind: 'story', story }), library.id)) throw new Error('no camera stop for The library');
      await until(page, () => window.storytreeGlobe.still());
      const box = await page.locator(`.planet-nameplate[data-story-id="${library.id}"]`).first().boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await settle(page, 6);
      await until(page, () => { const s = document.querySelector('aside.story-panel .panel-microscope'); return s !== null && s.querySelector('[data-scope-pending]') === null; }, undefined, 60_000).catch(async () => console.error('story pending', await page.evaluate(() => { const a = document.querySelector('aside.story-panel'); const s = a?.querySelector('.panel-microscope'); return JSON.stringify({ panel: a === null ? null : a.hidden, section: s?.outerHTML.slice(0, 400) }); })));
      await page.locator(`aside.story-panel .panel-microscope [data-pick-capability="${capability.id}"]`).dispatchEvent('click');
      await settle(page, 6);
      await until(page, () => { const s = document.querySelector('aside.story-panel .panel-microscope'); return s !== null && s.querySelector('[data-scope-pending]') === null; });
      await until(page, () => (document.querySelector('aside.story-panel .scope-roads')?.getAttribute('d') ?? '') !== '', undefined, 90_000).catch(() => console.error('the panel drew no roads'));
      await settle(page, 12);
    },
    measure: async ({ page, out }) => {
      await page.locator('aside.story-panel').screenshot({ path: path.join(out, `${name}-panel-only.png`) });
      await page.locator('aside.story-panel .scope-land').screenshot({ path: path.join(out, `${name}-panel-land.png`) });
      writeFileSync(path.join(out, `${name}-panel.svg`), await page.evaluate(() => document.querySelector('aside.story-panel .scope-land').outerHTML));
      return (results.panel = await shape(page));
    },
  }, {
    name: `${name}-map-opened`,
    prepare: async ({ page, settle }) => {
      if (await page.evaluate(() => document.body.dataset.selected !== undefined)) { await page.keyboard.press('Escape'); await until(page, () => document.body.dataset.selected === undefined, undefined, 60_000); }
      if (!await page.evaluate(id => window.storytreeGlobe.face({ kind: 'capability', capability: id }), opened)) throw new Error(`no camera stop for ${capability.title}`);
      await until(page, () => window.storytreeGlobe.still());
      await zoomTo(page, settle, DETAIL_ZOOM.parts * 1.6);
      const routed = id => window.__globe.scene.getObjectByName(`opened-capability:${id}`)?.userData.routed === true;
      await until(page, routed, opened);
      await zoomTo(page, settle, DETAIL_ZOOM.parts * Number(arg('--zoom') ?? 1));
      await until(page, routed, opened);
      await settle(page, 12);
    },
  }],
});
writeFileSync(path.join(captureOutput(pictures, { name }), `${name}-measurements.json`), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results, null, 1));
