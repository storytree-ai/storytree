import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture } from '../../../../../apps/desktop/src/capture/index.ts';
import { seedHolding } from '../../../../../apps/desktop/src/capture/fresh-seed.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';
import { DETAIL_ZOOM } from '../../../src/view/zoom-detail.ts';
import { sceneParts } from '../../../src/render/scene-parts.ts';
import { plannedTops } from '../../../src/render/top-parts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/view/evidence', 'nested-parts');
const arg = name => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const name = process.argv.slice(2).find(a => !a.startsWith('--') && a !== arg('--capabilities')) ?? 'after';
const fresh = await seedHolding(['The library'], { committed: () => ({ seed: { tree: { stories: [] } }, survey: {} }) });
const library = fresh.seed.tree.stories.find(story => story.title === 'The library');
const seed = { ...fresh.seed, tree: { ...fresh.seed.tree, stories: [library] } }, survey = { [library.id]: fresh.survey[library.id] };
const titles = new Map(library.capabilities.map(c => [c.id, c.title]));
const known = new Set(library.capabilities.map(c => c.id));
const nests = new Set(library.capabilities.flatMap(c => c.parent !== undefined && known.has(c.parent) ? [c.parent, c.id] : []));
const tops = plannedTops(library.id, library.capabilities, survey[library.id]);
for (const top of tops) titles.set(top.id, top.folder);
const clashing = process.argv.includes('--clashes'), clashes = p => Object.keys(p.clashes ?? {}).length;
const faced = [...sceneParts(survey, titles).filter(p => p.story === library.id && !nests.has(p.capability)), ...tops.map(top => ({ story: library.id, capability: top.id, shares: top.members }))];
const opened = faced.filter(p => !clashing || clashes(p) > 0)
  .sort((a, b) => (clashing ? clashes(b) - clashes(a) : 0) || b.shares.length - a.shares.length).slice(0, Number(arg('--capabilities') ?? 3));
if (clashing) console.error(opened.map(p => `${titles.get(p.capability)}: ${JSON.stringify(p.clashes)}`).join('\n'));
console.error(`opening ${opened.map(p => `${titles.get(p.capability)} (${p.shares.length} parts)`).join(', ')}`);
const dist = buildFolder(here);
await buildCapture({ dist });

const started = performance.now();
const phase = message => console.error(`[nested parts +${Math.round(performance.now() - started)}ms] ${message}`);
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
const measure = (page, story) => page.evaluate(story => {
  const island = window.__globe.scene.getObjectByName(`planet:${story}`), found = { opened: [], territoryJunctions: 0, rolledUp: 0 };
  const shown = object => { for (let o = object; o; o = o.parent) if (!o.visible) return false; return true; };
  island.traverse(o => {
    if (o.name.startsWith('opened-capability:') && shown(o)) {
      const count = name => o.getObjectByName(name)?.geometry.getAttribute('position').count ?? 0;
      let draws = 0; o.traverse(m => { if (m.isMesh || m.isLineSegments) draws++; });
      const colours = o.getObjectByName('part-gates')?.geometry.getAttribute('color');
      let tinted = 0; for (let k = 0; colours && k < colours.count; k += 36) if (Math.abs(colours.getX(k) - 0xe8 / 255) < 0.02 && Math.abs(colours.getY(k) - 0x87 / 255) < 0.02) tinted++;
      found.opened.push({ capability: o.userData.capability, parts: o.userData.parts, draws, borderPoints: count('part-borders'), roadVertices: count('part-roads'), gatePosts: count('part-gates') / 36, clashPosts: tinted, clashRoads: o.userData.clashRoads });
    }
    if (o.name.startsWith('territory-junction:') && shown(o)) found.territoryJunctions++;
    if (o.name.startsWith('gate-post:') && o.userData.partRoads && o.name.endsWith(':1')) found.rolledUp++;
  });
  found.partNames = [...document.querySelectorAll('.planet-nameplate.part:not(.reach)')].filter(l => l.checkVisibility()).map(l => l.textContent);
  found.reachNames = [...document.querySelectorAll('.planet-nameplate.part.reach')].filter(l => l.checkVisibility()).map(l => l.textContent);
  return found;
}, story);
const results = {};
const views = [
  {
    name: `${name}-the-library-closed`,
    prepare: async ({ page, settle }) => {
      await until(page, 'The library laid out with its roads', story => !!window.__globe.scene.getObjectByName(`planet:${story}`)?.getObjectByName('island-roads'), library.id);
      if (!await page.evaluate(story => window.storytreeGlobe.face({ kind: 'story', story }), library.id)) throw new Error('no camera stop for The library');
      await until(page, 'the globe still', () => window.storytreeGlobe.still());
      await zoomTo(page, settle, DETAIL_ZOOM.near * 4);
    },
    measure: async ({ page }) => (results['the-library-closed'] = await measure(page, library.id)),
  },
  ...opened.map(({ capability }) => {
    const slug = titles.get(capability).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return {
      name: `${name}-${slug}-opened`,
      prepare: async ({ page, settle }) => {
        if (!await page.evaluate(capability => window.storytreeGlobe.face({ kind: 'capability', capability }), capability)) throw new Error(`no camera stop for ${capability}`);
        await until(page, 'the globe still', () => window.storytreeGlobe.still());
        await zoomTo(page, settle, DETAIL_ZOOM.parts * 1.6);
        await until(page, `${slug} opened with its roads`, capability => {
          const marks = window.__globe.scene.getObjectByName(`opened-capability:${capability}`);
          return marks?.userData.routed === true;
        }, capability);
        await settle(page, 12);
      },
      measure: async ({ page }) => (results[`${slug}-opened`] = await measure(page, library.id)),
    };
  }),
];

await runCapture({
  folder: pictures, dist, seed, survey, name, layouts: captureSeed('code-rows').layouts,
  prepare: async ({ page }) => {
    await until(page, 'the ready map', () => document.body.dataset.state === 'ready');
    await until(page, 'every island laid out', () => document.querySelector('[data-layout="laying-out"]') === null, undefined, 1_200_000);
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
  },
  views,
});
writeFileSync(path.join(captureOutput(pictures, { name }), `${name}-measurements.json`), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results, null, 1));
