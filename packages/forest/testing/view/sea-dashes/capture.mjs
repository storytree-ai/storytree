import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture, zoomGlobe } from '../../../../../apps/desktop/src/capture/index.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../../src/view/evidence', 'sea-dashes');
const { seed, survey } = captureSeed('code-rows');
const dist = buildFolder(here);
await buildCapture({ dist });

const started = performance.now();
const phase = message => console.error(`[sea lanes +${Math.round(performance.now() - started)}ms] ${message}`);
const until = async (page, what, predicate, arg, timeout = 300_000) => { phase(`wait for ${what}`); await page.waitForFunction(predicate, arg, { timeout, polling: 250 }); };
const eye = { radius: SHEET_RADIUS + PLATE_CLEARANCE, fov: SHEET_FOV };
const story = title => seed.tree.stories.find(one => one.title === title).id;
const ZOOMS = { opening: 0.36, middle: 0.9, closer: 2.2 };

const sea = page => page.evaluate(({ radius, fov }) => {
  const { camera, size, scene } = window.__globe;
  const rest = scene.getObjectByName('pathways:rest-lanes'), line = rest?.getObjectByName('lane-rest');
  const selection = scene.getObjectByName('pathways:selection-lanes');
  const strands = [];
  selection?.traverse(object => { if (object.isMesh) strands.push(object); });
  const zoom = Math.max(size.height, 1) / 2 / Math.tan(fov * Math.PI / 360) / (camera.position.length() - radius);
  const reach = mesh => { const side = mesh.geometry.getAttribute('sideways'); let most = 0; for (let i = 0; i < side.count; i++) most = Math.max(most, Math.hypot(side.getX(i), side.getY(i), side.getZ(i))); return most; };
  const floorPx = mesh => {
    mesh.geometry.boundingSphere ?? mesh.geometry.computeBoundingSphere();
    mesh.updateWorldMatrix(true, false);
    const centre = mesh.geometry.boundingSphere.center.clone().applyMatrix4(mesh.matrixWorld);
    const scale = Math.hypot(mesh.matrixWorld.elements[0], mesh.matrixWorld.elements[1], mesh.matrixWorld.elements[2]) || 1;
    const ground = 2 * centre.distanceTo(camera.position) * Math.tan(camera.fov * Math.PI / 360) / camera.zoom / Math.max(size.height, 1) / scale;
    return Number((mesh.material.uniforms.uMin.value / ground).toFixed(2));
  };
  let meshes = 0;
  rest?.traverse(object => { if (object.isMesh) meshes++; });
  return { zoom: Number(zoom.toFixed(3)),
    rest: { stretches: rest?.userData.stretches ?? 0, meshes, dashes: rest?.userData.dashes ?? null, dashMesh: rest?.getObjectByName('lane-dashes') !== undefined,
      scale: line?.material.uniforms.uScale.value ?? 0, opacity: line?.material.uniforms.uOpacity.value ?? 0,
      widestPx: line ? Number((2 * reach(line) * zoom).toFixed(2)) : 0, floorPx: line ? floorPx(line) : 0 },
    strands: { count: strands.length, scale: strands[0]?.material.uniforms.uScale.value ?? 0, floorPx: strands[0] ? floorPx(strands[0]) : 0,
      colours: [...new Set(strands.map(mesh => mesh.material.uniforms.uColour.value.getHexString()))], links: strands.map(mesh => mesh.userData.links.length).reduce((a, b) => a + b, 0) } };
}, eye);
const zoomTo = async (page, settle, zoom) => {
  await zoomGlobe(page, zoom);
  await settle(page, 12);
  await until(page, 'the globe still', () => window.storytreeGlobe.still());
  await settle(page, 12);
};
const face = async (page, id, title) => {
  if (!await page.evaluate(id => window.storytreeGlobe.face({ kind: 'story', story: id }), id)) throw new Error(`no camera stop for ${title}`);
  await until(page, 'the globe still', () => window.storytreeGlobe.still());
};
const hidePanels = page => page.evaluate(() => {
  for (const panel of document.querySelectorAll('.story-panel, aside')) panel.style.visibility = 'hidden';
  const rail = [...document.querySelectorAll('[role="tab"], button')].find(b => b.textContent.trim() === 'Sessions')?.closest('aside, nav, div[class*="rail"]');
  if (rail) rail.style.visibility = 'hidden';
});
const results = {};

const atRest = (name, zoom) => ({
  name: `rest-${name}`,
  prepare: async ({ page, settle }) => {
    await page.keyboard.press('Escape');
    await until(page, 'nothing selected', () => !document.body.dataset.selected);
    await face(page, story('Knowledge graph'), 'Knowledge graph');
    await zoomTo(page, settle, zoom);
  },
  measure: async ({ page }) => (results[`rest-${name}`] = await sea(page)),
  expect: found => {
    assert.ok(found.rest.stretches > 0 && found.rest.meshes === 1, `one mesh for the resting line over ${found.rest.stretches} stretches`);
    assert.ok(found.rest.dashes === null && !found.rest.dashMesh, 'no dashes object at rest');
    assert.ok(found.rest.opacity === 0.78 && found.strands.count === 0, 'solid at 0.78, no strand drawn');
    assert.ok(found.rest.floorPx >= 1.1 && found.rest.floorPx <= 1.3, `the resting line never under 1.2 px (floor ${found.rest.floorPx} px)`);
  },
});
const selected = (title, name, label, zoom) => ({
  name: `${name}-${label}`,
  prepare: async ({ page, settle }) => {
    const id = story(title);
    const now = await page.evaluate(() => document.body.dataset.selected ?? '');
    if (now !== id) {
      await page.keyboard.press('Escape');
      await face(page, id, title);
      await zoomTo(page, settle, ZOOMS.middle);
      const island = await page.evaluate(id => window.storytreeGlobe.islands().find(i => i.story === id), id);
      await page.mouse.click(island.x, island.y);
      await until(page, `${title} selected, its lanes lit`, id => document.body.dataset.selected === id
        && (window.__globe.scene.getObjectByName('pathways:selection-lanes')?.userData.lanes.length ?? 0) > 0, id);
      await until(page, 'the globe still', () => window.storytreeGlobe.still());
    }
    await hidePanels(page);
    await face(page, id, title);
    await zoomTo(page, settle, zoom);
  },
  measure: async ({ page }) => (results[`${name}-${label}`] = await sea(page)),
  expect: found => {
    assert.ok(found.strands.count > 0, `${title} draws ${found.strands.count} strands`);
    assert.ok(found.strands.colours.length === 1 && found.strands.colours[0] === 'd2ecf5', 'one pale tone');
    assert.ok(found.rest.opacity === 0.38 && found.rest.dashes === null, 'the resting line dimmed under them, still solid');
    assert.ok(found.strands.floorPx >= 1.1 && found.strands.floorPx <= 1.3, `a strand never under 1.2 px (floor ${found.strands.floorPx} px)`);
  },
});

await runCapture({
  folder: pictures, dist, seed, survey,
  prepare: async ({ page, settle }) => {
    await until(page, 'the ready map', () => document.body.dataset.state === 'ready');
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
    await page.keyboard.press('Control+B');
    await until(page, 'the lanes at rest', () => (window.__globe.scene.getObjectByName('pathways:rest-lanes')?.userData.stretches ?? 0) > 0, undefined, 240_000);
    await settle(page);
  },
  views: [
    ...Object.entries(ZOOMS).map(([name, zoom]) => atRest(name, zoom)),
    ...Object.entries(ZOOMS).map(([label, zoom]) => selected('Knowledge graph', 'knowledge-core', label, zoom)),
    ...Object.entries(ZOOMS).map(([label, zoom]) => selected('The library', 'library', label, zoom)),
  ],
});
writeFileSync(path.join(captureOutput(pictures), 'measurements.json'), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results));
