import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';
import { buildCapture, buildFolder, captureSeed, fakeBridge, withCapture } from '../../../../../apps/desktop/src/capture/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = buildFolder(here);
const { seed, survey } = captureSeed('code-rows');
const viewport = { width: 1440, height: 960 };
await buildCapture({ dist });
const log = (...a) => console.error('[verify]', ...a);
const tree = structuredClone(seed.tree);
const failing = tree.stories.find(s => s.title === 'Keys');
const bad = { reported: { state: 'failing', at: '2026-11-08T00:00:00.000Z' }, verified: { state: 'failing', at: '2026-11-08T00:00:00.000Z' } };
for (const story of tree.stories) if (!['The library'].includes(story.title)) { story.health = bad; for (const c of story.capabilities) { c.health = bad; c.status = 'unhealthy'; c.proposed = false; } }
const selected = tree.stories.find(s => s.title === 'The library');

const result = await withCapture({ folder: path.join(here, 'out'), dist }, async ({ browser, origin, out, settle }) => {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1, colorScheme: 'dark' });
  const copy = v => structuredClone(v);
  const bridge = fakeBridge({
    projectSelection: async () => ({ projects: seed.projects, current: 'storytree' }),
    chooseProject: async () => ({ projects: seed.projects, current: 'storytree' }),
    listProjects: async () => copy(seed.projects), projectTree: async () => copy(tree),
    changesSince: async (_, c) => c === 0 ? copy(seed.changes) : { changes: [], cursor: seed.changes.cursor },
    linesSince: async (_, c) => c === 0 ? copy(seed.lines) : { lines: [], cursor: seed.lines.cursor },
    frontCovers: async (_, id) => copy(seed.covers[id] ?? []),
    ...(survey === undefined ? {} : { codeSurvey: async () => copy(survey) }),
  });
  await bridge.install(page);
  await page.goto(`${origin}/index.html`, { timeout: 180000, waitUntil: 'domcontentloaded' });
  await bridge.ready(page);
  await page.waitForFunction(ids => document.body.dataset.state === 'ready' && window.__globe && ids.every(id => !!window.__globe.scene.getObjectByName(`planet:${id}`)?.getObjectByName('island-ground')), tree.stories.map(s => s.id), { timeout: 180000 });
  for (const name of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
  await page.evaluate(() => { for (const m of document.querySelectorAll('[popover]')) if (m.matches(':popover-open')) m.hidePopover(); });
  await page.waitForFunction(() => !document.body.innerText.includes('laying out'), undefined, { timeout: 180000 });
  await settle(page, 12);
  const islands = await page.evaluate(() => window.storytreeGlobe.islands());
  const lib = islands.find(i => i.story === selected.id);
  log('click island', lib.x, lib.y);
  await page.mouse.click(lib.x, lib.y);
  await settle(page, 20);
  await page.waitForTimeout(1500);
  const panelOpen = await page.evaluate(() => { const a = document.querySelector('aside.story-panel'); return !!a && !a.hidden; });
  log('panel open', panelOpen);
  const zoomIn = async () => { await page.evaluate(story => window.storytreeGlobe.face({ kind: 'story', story }), selected.id); await page.waitForFunction(() => window.storytreeGlobe.still(), undefined, { timeout: 60000 }); await page.evaluate(({ radius, fov }) => { const { camera, size, invalidate } = window.__globe; camera.position.setLength(radius + Math.max(size.height, 1) / 2 / Math.tan(fov * Math.PI / 360) / 4); camera.updateMatrixWorld(); invalidate(); }, { radius: SHEET_RADIUS + PLATE_CLEARANCE, fov: SHEET_FOV }); await settle(page, 20); await page.waitForTimeout(1500); };
  await zoomIn();
  const boxes = await page.evaluate(() => {
    const r = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); };
    return { library: r('[data-globe-switch="library"]'), views: r('.forest-views'), top: r('.forest-top'), compass: r('.sheet-compass'), panel: r('aside.story-panel'), markers: [...document.querySelectorAll('.planet-edge-marker')].map(e => { const b = e.getBoundingClientRect(); return [e.dataset.failingStory, ...[b.left, b.top, b.right, b.bottom].map(Math.round)]; }) };
  });
  log(JSON.stringify(boxes));
  await page.screenshot({ path: path.join(here, 'panel-open.png') });
  const tryClick = async (what, locator) => {
    try { await locator.click({ timeout: 8000 }); return 'reached'; } catch (e) { return String(e.message).split('\n').filter(l => /intercept|waiting|retrying|Timeout/.test(l)).slice(0, 6).join(' | '); }
  };
  const markerResult = [];
  for (const [story] of boxes.markers) {
    if (!story) continue;
    const m = page.locator(`[data-failing-story="${story}"]`);
    if (!await m.count()) { markerResult.push([story, 'gone']); continue; }
    markerResult.push([story, await m.boundingBox().then(b => b && [b.x, b.y].map(Math.round)), await tryClick('marker', m)]);
    log('marker', JSON.stringify(markerResult.at(-1)));
    await page.waitForFunction(() => window.storytreeGlobe.still(), undefined, { timeout: 60000 }).catch(() => {});
    await zoomIn();
  }
  const libResult = await tryClick('library', page.locator('[data-globe-switch="library"]'));
  log('library', libResult);
  const pressed = await page.evaluate(() => document.querySelector('[data-globe-switch="library"]').getAttribute('aria-pressed'));
  return { panelOpen, boxes, markerResult, libResult, pressed };
});
console.log(JSON.stringify(result));
