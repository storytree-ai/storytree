import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture } from '../../../../../apps/desktop/src/capture/index.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';
import { DETAIL_ZOOM } from '../../../src/map/zoom-detail.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/map/evidence', 'panel-open-work');
const dist = buildFolder(here);
await buildCapture({ dist });

const seeded = process.argv.includes('--seed');
const at = new Date().toISOString();
const stamp = (id, type, fields, created = at) => ({ id, type, fields, version: 1, createdAt: created, updatedAt: created });
const seededArcs = tree => { const claimed = new Set(); return tree.stories.flatMap((each, index) => {
  const work = new Map();
  for (const one of each.capabilities) for (const open of one.openWork ?? []) if (!claimed.has(open.increment)) work.set(open.increment, { open, capabilities: [...(work.get(open.increment)?.capabilities ?? []), one.id] });
  if (work.size === 0) return [];
  for (const key of work.keys()) claimed.add(key);
  const id = `arc_seed${each.id.slice(-12)}`, created = new Date(Date.parse(at) - (index + 1) * 60_000).toISOString();
  return [{
    arc: stamp(id, 'arc', { title: `${each.title}: open work`, intent: 'Seeded for the capture', endState: 'Its open work lands' }, created),
    state: 'active', questions: [],
    increments: [...work.values()].map(({ open, capabilities }) => stamp(open.increment, 'increment', { arc: id, title: open.title, objective: 'Seeded', status: open.active === true ? 'active' : 'proposal', capabilities }, created)),
  }];
}); };
let live, storytree, source, tree, ground = () => true;
if (seeded) {
  const { seed, survey } = captureSeed('code-rows');
  tree = seed.tree;
  ground = (each, one) => !each.capabilities.some(other => other.parent === one.id) && (survey[each.id]?.files ?? []).some(file => file.capability === one.id);
  const arcs = seededArcs(tree);
  source = { seed, survey, answers: { boardArcs: async () => arcs } };
} else {
  const { connect } = await import('@storytree/library');
  const { contractHealth } = await import('@storytree/contract-health');
  const { route } = await import('@storytree/project-and-caller/routing');
  const { liveAnswers } = await import('../../../../../apps/desktop/src/capture/live.ts');
  const routed = route(path.join(here, '../../../../..'));
  if (routed.status !== 'routed') throw new Error(`no library to read: ${routed.message ?? routed.status}`);
  storytree = await connect(routed.library);
  tree = await contractHealth(await storytree.openProject(routed.project)).projectTree();
  live = await liveAnswers({ storytree, project: routed.project });
  source = { live, answers: live.answers };
}
const candidates = tree.stories.flatMap(each => each.capabilities.map(one => [each, one]))
  .filter(([each, one]) => one.parent === undefined && ground(each, one) && (one.openWork?.length ?? 0) >= 2)
  .sort(([, a], [, b]) => Number(b.openWork.some(({ active }) => active)) - Number(a.openWork.some(({ active }) => active)) || b.openWork.length - a.openWork.length);
assert.ok(candidates.length > 0, 'some top-level capability (one with ground of its own) has two or more open increments to list');
let story, capability, expected;
const results = {};
const choose = ([chosen, one]) => {
  [story, capability, expected] = [chosen, one, one.openWork];
  Object.assign(results, { story: story.title, capability: capability.title, library: expected });
};
choose(candidates[0]);

const listed = page => page.evaluate(() => [...document.querySelectorAll('.story-panel .panel-open-work li')].map(li => ({
  increment: li.dataset.incrementId, title: li.querySelector('[data-open-increment]').childNodes[0].textContent.trimEnd(), active: li.classList.contains('active'),
})));
const closeUp = async (page, settle) => {
  await page.evaluate(({ zoom, radius, fov }) => {
    const { camera, size, invalidate } = window.__globe;
    camera.position.setLength(radius + Math.max(size.height, 1) / 2 / Math.tan(fov * Math.PI / 360) / zoom);
    camera.updateMatrixWorld(); invalidate();
  }, { zoom: DETAIL_ZOOM.near * 1.4, radius: SHEET_RADIUS + PLATE_CLEARANCE, fov: SHEET_FOV });
  await settle(page, 12);
};
try {
  await runCapture({
    folder: pictures, dist, ...source,
    prepare: async ({ page, settle }) => {
      await page.waitForFunction(() => document.body.dataset.state === 'ready', undefined, { timeout: 180_000, polling: 200 });
      for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
      await settle(page);
      if (seeded) {
        const onScreen = await page.evaluate(() => window.storytreeGlobe.islands().filter(i => i.x > 0 && i.x < innerWidth && i.y > 0 && i.y < innerHeight).map(i => i.story));
        const chosen = candidates.find(([each]) => onScreen.includes(each.id));
        assert.ok(chosen !== undefined, 'a candidate story has its island in the window');
        choose(chosen);
      }
    },
    views: [{
      name: 'capability-open-work',
      prepare: async ({ page, settle }) => {
        const island = await page.evaluate(id => window.storytreeGlobe.islands().find(i => i.story === id), story.id);
        await page.mouse.click(island.x, island.y);
        await page.waitForFunction(id => document.body.dataset.selected === id, story.id, { timeout: 60_000 });
        await page.waitForFunction(id => window.__globe.scene.getObjectByName(`territory:${id}`) !== undefined, capability.id, { timeout: 600_000, polling: 500 });
        await page.evaluate(id => window.storytreeGlobe.face({ kind: 'story', story: id }), story.id);
        await page.waitForFunction(() => window.storytreeGlobe.still(), undefined, { timeout: 60_000, polling: 200 });
        await closeUp(page, settle);
        await page.waitForFunction(() => window.storytreeGlobe.still(), undefined, { timeout: 60_000, polling: 200 });
        const territory = await page.evaluate(id => {
          const { scene, camera } = window.__globe, box = document.querySelector('canvas').getBoundingClientRect();
          scene.updateMatrixWorld(true);
          const mesh = scene.getObjectByName(`territory:${id}`), points = mesh.geometry.getAttribute('position');
          const corner = k => camera.position.clone().fromBufferAttribute(points, k);
          let largest = 0, at = camera.position.clone();
          for (let k = 0; k + 2 < points.count; k += 3) {
            const [a, b, c] = [corner(k), corner(k + 1), corner(k + 2)], area = b.clone().sub(a).cross(c.clone().sub(a)).length();
            if (area > largest) { largest = area; at = a.clone().add(b).add(c).divideScalar(3); }
          }
          at.applyMatrix4(mesh.matrixWorld).project(camera);
          const panel = document.querySelector('.story-panel').getBoundingClientRect();
          return { x: box.left + (at.x + 1) / 2 * box.width, y: box.top + (1 - at.y) / 2 * box.height, left: box.left, top: box.top, right: Math.min(box.right, panel.left), bottom: box.bottom };
        }, capability.id);
        assert.ok(territory.x > territory.left && territory.x < territory.right && territory.y > territory.top && territory.y < territory.bottom,
          `the territory lies on the globe beside the panel: ${JSON.stringify(territory)}`);
        await page.mouse.click(territory.x, territory.y);
        await page.locator(`.story-panel .panel-detail[data-capability-id="${capability.id}"]`).waitFor({ timeout: 60_000 });
        await page.locator(`.story-panel .panel-detail[data-capability-id="${capability.id}"] [data-fold="open-work"] .panel-handle`).click();
        const list = page.locator('.story-panel .panel-open-work');
        await list.waitFor({ timeout: 30_000 });
        await page.locator(`.story-panel .panel-detail[data-capability-id="${capability.id}"]`).scrollIntoViewIfNeeded();
        await settle(page, 12);
      },
      measure: async ({ page, out }) => {
        await page.locator('.story-panel').screenshot({ path: path.join(out, 'capability-open-work-panel.png') });
        return (results.panel = await listed(page));
      },
      expect: found => assert.deepEqual(found, expected.map(({ increment, title, active }) => ({ increment, title, active: active === true }))),
    }, {
      name: 'open-work-row-opens',
      prepare: async ({ page, settle }) => {
        await page.locator('[data-rail-tab="sessions"]').click().catch(() => undefined);
        await page.locator(`.story-panel [data-open-increment="${expected[0].increment}"]`).click();
        await page.locator(`details[data-fold-key$=":increment:${expected[0].increment}"][open]`).waitFor({ timeout: 120_000 });
        await settle(page, 12);
      },
      measure: async ({ page }) => (results.opened = await page.evaluate(id => ({
        tab: document.querySelector('[data-rail-tab][aria-selected="true"]')?.dataset.railTab,
        open: document.querySelector(`details[data-fold-key$=":increment:${id}"]`)?.open === true,
        selected: document.querySelector('.arc-lane[aria-pressed="true"], .arc-queue-chip[aria-pressed="true"]')?.dataset.arcSelect,
        arcInView: (() => {
          const lanes = document.querySelector('.arc-lanes')?.getBoundingClientRect();
          const head = document.querySelector('.arc-lane[aria-pressed="true"], .arc-queue-chip[aria-pressed="true"]')?.getBoundingClientRect();
          return lanes !== undefined && head !== undefined && head.top >= lanes.top - 1 && head.bottom <= lanes.bottom + 1;
        })(),
        arcNamed: [...document.querySelectorAll(`details[data-fold-key$=":increment:${id}"] .arc-increment-detail dt`)].find(dt => dt.textContent === 'Arc')?.nextElementSibling?.textContent,
      }), expected[0].increment)),
      expect: opened => assert.deepEqual({ tab: opened.tab, open: opened.open, named: typeof opened.arcNamed === 'string' && opened.arcNamed.length > 0 }, { tab: 'arcs', open: true, named: true }),
    }],
  });
} finally {
  await live?.close();
  await storytree?.close();
}
writeFileSync(path.join(captureOutput(pictures), 'measurements.json'), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results));
