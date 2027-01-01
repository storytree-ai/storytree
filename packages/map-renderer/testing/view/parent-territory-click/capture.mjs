import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture } from '../../../../../apps/desktop/src/capture/index.ts';
import { topId } from '@storytree/forest';
import { DETAIL_ZOOM } from '../../../src/map/zoom-detail.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/map/evidence', 'parent-territory-click');
const name = process.argv.slice(2).find(a => !a.startsWith('--')) ?? 'after';
const committed = captureSeed('code-rows', { islands: ['Session management'] });
const story = committed.seed.tree.stories.find(s => s.title === 'Session management');
const seed = { ...committed.seed, tree: { ...committed.seed.tree, stories: [story] } }, survey = { [story.id]: committed.survey[story.id] };
const sessions = story.capabilities.find(c => c.title === '4 · Sessions'), schedules = story.capabilities.find(c => c.title.startsWith('18 · '));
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
const panel = page => page.evaluate(() => {
  const aside = document.querySelector('aside.story-panel');
  return { open: aside !== null && !aside.hidden, detail: aside?.querySelector('.panel-detail')?.dataset.capabilityId, title: aside?.querySelector('.panel-head h2')?.textContent, selected: document.body.dataset.selected };
});
const landAt = (page, territory) => page.evaluate(({ story, territory }) => {
  const { scene, camera } = window.__globe, box = document.querySelector('canvas').getBoundingClientRect();
  scene.updateMatrixWorld(true);
  const mesh = scene.getObjectByName(`planet:${story}`)?.getObjectByName(`territory:${territory}`);
  if (mesh === undefined) return undefined;
  const p = mesh.geometry.getAttribute('position'), spots = [];
  for (let t = 0; t + 2 < p.count; t += 3) {
    const v = [0, 1, 2].map(k => new mesh.position.constructor(p.getX(t + k), p.getY(t + k), p.getZ(t + k)));
    const c = v[0].clone().add(v[1]).add(v[2]).divideScalar(3).applyMatrix4(mesh.matrixWorld).project(camera);
    if (Math.abs(c.x) < 0.9 && Math.abs(c.y) < 0.9) spots.push({ x: box.left + (c.x + 1) / 2 * box.width, y: box.top + (1 - c.y) / 2 * box.height });
  }
  const middle = axis => spots.reduce((sum, spot) => sum + spot[axis], 0) / spots.length, x = middle('x'), y = middle('y');
  return spots.sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
}, { story: story.id, territory });
const results = {};
const clickOn = async (page, settle, territory, label) => {
  for (const spot of (await landAt(page, territory)) ?? []) {
    if (await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('aside, .planet-nameplate, button'), spot)) continue;
    await page.mouse.click(spot.x, spot.y);
    await settle(page, 8);
    results[label] = { clicked: territory, at: spot, ...(await panel(page)) };
    return;
  }
  results[label] = { clicked: territory, noLand: true };
};
const view = (zoom, label, pick, aimed) => ({
  name: `${name}-${label}`,
  prepare: async ({ page, settle }) => {
    if (await page.evaluate(() => document.body.dataset.selected !== undefined)) { await page.keyboard.press('Escape'); await until(page, () => document.body.dataset.selected === undefined, undefined, 60_000); }
    console.error(label, 'facing');
    if (!await page.evaluate(id => window.storytreeGlobe.face({ kind: 'story', story: id }), story.id)) throw new Error('no camera stop');
    await until(page, () => window.storytreeGlobe.still(), undefined, 60_000).catch(() => console.error(label, 'never still'));
    console.error(label, 'faced');
    await settle(page, 6);
    const plate = await page.locator(`.planet-nameplate[data-story-id="${story.id}"]`).first().boundingBox();
    await page.mouse.click(plate.x + plate.width / 2, plate.y + plate.height / 2);
    await settle(page, 6);
    await zoomTo(page, settle, zoom);
    console.error(label, 'zoomed', await panel(page));
    await clickOn(page, settle, pick, label);
    console.error(label, results[label]);
    await settle(page, 12);
  },
  expect: () => assert.equal(results[label].detail, aimed, `${label}: the click picks the capability it aimed at, not ${JSON.stringify(results[label])}`),
});
await runCapture({
  folder: pictures, dist, seed, survey, name, viewport: { width: 2400, height: 1700 }, layouts: committed.layouts,
  prepare: async ({ page }) => {
    await until(page, () => document.body.dataset.state === 'ready');
    await until(page, () => document.querySelector('[data-layout="laying-out"]') === null, undefined, 1_200_000);
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
    await until(page, id => !!window.__globe.scene.getObjectByName(`planet:${id}`)?.getObjectByName('island-roads'), story.id, 1_200_000);
  },
  views: [
    view(DETAIL_ZOOM.near * 1.5, 'near-sessions', topId(story.id, sessions.id), sessions.id),
    view(DETAIL_ZOOM.near * 1.5, 'near-schedules', schedules.id, schedules.id),
  ],
});
writeFileSync(path.join(captureOutput(pictures, { name }), `${name}-measurements.json`), JSON.stringify({ sessions: sessions.id, schedules: schedules.id, results }, null, 1) + '\n');
console.log(JSON.stringify({ sessions: sessions.id, schedules: schedules.id, results }, null, 1));
