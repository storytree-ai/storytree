import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Mesh, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { drawLane, laneMaterial, laneRibbon, worldPerPixel } from './PlanetTrailRibbons.js';
import * as ribbons from './PlanetTrailRibbons.js';
import { laneScale, SEA_LANE, type RestStretch } from '../layout/index.js';

test('4.9 · The rendered lane front crosses unevenly sampled road sections by physical distance, including between samples', () => {
  const geometry = laneRibbon({ points: [0, 1, 2, 10].map(x => new Vector3(x, 100, 0)), widths: [0.5, 0.5, 0.5, 0.5] });
  const material = laneMaterial(SEA_LANE, 1);
  const along = geometry.getAttribute('along'), position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) assert.ok(Math.abs(along.getX(i) - position.getX(i)) < 1e-5, `vertex ${i} carries its distance along the route`);
  drawLane(material, 0, 0, 10);
  assert.ok(material.uniforms.uDrawn!.value < 0, 'normal motion begins undrawn');
  for (const progress of [0.05, 0.15, 0.5, 0.7, 1, 0.3, 1]) {
    drawLane(material, progress, 1, 10);
    assert.ok(Math.abs(material.uniforms.uDrawn!.value - progress * 10) < 1e-9, `${progress * 100}% of a ten-unit route ends at ${progress * 10}`);
  }
  geometry.dispose();
  material.dispose();
});

const stretches: RestStretch[] = [
  { id: 's', pairs: 1, width: 0.16, points: [0, 0.5, 3].map(x => new Vector3(x, 100, 0)), along: [0, 0.5, 3], length: 3, islands: [['a', 'b'] as const] },
  { id: 't', pairs: 4, width: 0.3, points: [5, 9].map(x => new Vector3(x, 100, 0)), along: [0, 4], length: 4, islands: [['c', 'd'] as const] },
];

const covers = (geometry: BufferGeometry, x: number, z: number) => {
  const position = geometry.getAttribute('position'), index = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: position.count }, (_, i) => i);
  const side = (a: number, b: number, c: number) => (position.getX(b) - position.getX(a)) * (z - position.getZ(a)) - (position.getZ(b) - position.getZ(a)) * (x - position.getX(a));
  for (let k = 0; k < index.length; k += 3) {
    const [a, b, c] = [index[k]!, index[k + 1]!, index[k + 2]!], signs = [side(a, b, c), side(b, c, a), side(c, a, b)];
    if (signs.every(v => v >= -1e-9) || signs.every(v => v <= 1e-9)) return true;
  }
  return false;
};

test('4.44 · the line at rest is one solid ribbon over each stretch, as wide across the route as the stretch is at the lane scale, with rounded ends', () => {
  for (const scale of [1, 2]) {
    const geometry = ribbons.laneRest(stretches, scale);
    for (const { points, width } of stretches) {
      const half = width * scale / 2, [from, to] = [points[0]!.x, points.at(-1)!.x];
      for (let x = from; x <= to + 1e-9; x += 0.05) {
        assert.ok(covers(geometry, x, 0), `scale ${scale}: ${x.toFixed(2)} along the stretch is drawn, no dash gap`);
        assert.ok(covers(geometry, x, half * 0.98) && covers(geometry, x, -half * 0.98), `scale ${scale}: ${x.toFixed(2)} along is as wide as the stretch (${(width * scale).toFixed(2)})`);
        assert.ok(!covers(geometry, x, half * 1.05) && !covers(geometry, x, -half * 1.05), `scale ${scale}: ${x.toFixed(2)} along is no wider than the stretch`);
      }
      for (const [end, away] of [[from, -1], [to, 1]] as const) {
        assert.ok(covers(geometry, end + away * half * 0.5, 0), `scale ${scale}: the end at ${end} is rounded on past the stretch's end`);
        assert.ok(!covers(geometry, end + away * half * 0.8, half * 0.8) && !covers(geometry, end + away * half * 1.3, 0), `scale ${scale}: and rounded off, not square, nor longer than half its width`);
      }
    }
    geometry.dispose();
  }
  assert.equal(ribbons.laneRest(stretches).getAttribute('position').count, ribbons.laneRest(stretches, 1).getAttribute('position').count, 'scale 1 is the default');
});

test('4.44 · on a bent, unevenly sampled stretch the ribbon covers the whole route, its bend included, and stops at the stretch\'s width either side of it', () => {
  const spots: [number, number][] = [[0, 0], [0.3, 0], [2, 0], [2, 0.6], [2, 3]];
  const points = spots.map(([x, z]) => new Vector3(x, 100, z));
  const bent: RestStretch = { id: 'bent', pairs: 2, width: 0.2, points, along: [0, 0.3, 2, 2.6, 5], length: 5, islands: [['a', 'b'] as const] };
  const geometry = ribbons.laneRest([bent]);
  for (let x = 0; x <= 2; x += 0.05) assert.ok(covers(geometry, x, 0), `${x.toFixed(2)} along the first leg is drawn`);
  for (let z = 0; z <= 3; z += 0.05) assert.ok(covers(geometry, 2, z), `${z.toFixed(2)} along the second leg is drawn`);
  assert.ok(covers(geometry, 1, 0.09) && !covers(geometry, 1, 0.15), 'the first leg is 0.2 across');
  assert.ok(covers(geometry, 2.09, 1.5) && !covers(geometry, 2.15, 1.5), 'and the second');
  geometry.dispose();
});

test('4.44 · the resting line is in the lane blue at 0.78, dimmed to 0.38 while a story is selected and hidden, stretch by stretch, while its islands rise', () => {
  const geometry = ribbons.laneRest(stretches, 2), material = ribbons.laneRestMaterial();
  const shown = geometry.getAttribute('shown');
  assert.equal(`#${material.uniforms.uColour!.value.getHexString()}`, SEA_LANE);
  assert.deepEqual(Object.keys(material.uniforms).sort(), ['uColour', 'uMin', 'uOpacity', 'uScale'], 'a colour, an opacity, the lane scale and the least width: no dashes, fan, brightening or shader pattern');
  assert.equal(material.uniforms.uOpacity!.value, 0.78);
  assert.equal(ribbons.drawRest(material, geometry, stretches, false, () => 1, 2), false, 'nothing to redraw while all stand');
  assert.equal(material.uniforms.uOpacity!.value, 0.78);
  ribbons.drawRest(material, geometry, stretches, true, () => 1, 2);
  assert.equal(material.uniforms.uOpacity!.value, 0.38, 'dim while a story is selected');
  const rising = (story: string) => story === 'a' ? 0.3 : 1;
  assert.equal(ribbons.drawRest(material, geometry, stretches, true, rising, 2), true, 'a change to redraw');
  const flags = Array.from({ length: shown.count }, (_, i) => shown.getX(i)), firstShown = flags.indexOf(1);
  assert.ok(firstShown > 0 && flags.slice(0, firstShown).every(v => v === 0) && flags.slice(firstShown).every(v => v === 1), 'the stretch whose island rises is hidden whole, the other standing');
  assert.equal(ribbons.drawRest(material, geometry, stretches, true, rising, 2), false);
  assert.equal(ribbons.drawRest(material, geometry, stretches, false, () => 1, 2), true);
  assert.ok(Array.from({ length: shown.count }, (_, i) => i).every(i => shown.getX(i) === 1), 'shown again once risen');
  geometry.dispose();
  material.dispose();
});

test('4.44 · zoomed out, the fills scale with the lane scale and the map\'s pixel reading is the drawing\'s own units a pixel across', () => {
  const geometry = ribbons.laneRest(stretches, 2);
  const lane = laneMaterial(SEA_LANE, 1);
  drawLane(lane, 1, 0, 10, 8);
  assert.equal(lane.uniforms.uScale!.value, 8, 'a fill scales with the line');
  const mesh = new Mesh(geometry);
  mesh.scale.setScalar(2);
  mesh.updateMatrixWorld();
  const centre = mesh.localToWorld(geometry.boundingSphere!.center.clone());
  const camera = new PerspectiveCamera(50, 1.5, 0.1, 1000);
  camera.position.copy(centre).add(new Vector3(0, 0, 300));
  camera.zoom = 2;
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const pixels = (centre.clone().add(new Vector3(0, 2, 0)).project(camera).y - centre.clone().project(camera).y) * 900 / 2;
  assert.ok(Math.abs(worldPerPixel(mesh, geometry, camera, 900) - 1 / pixels) < 1e-9, 'the drawing\'s own units a pixel across');
  assert.equal(worldPerPixel(mesh, geometry, new OrthographicCamera(), 900), 0, 'no reading but through a perspective eye');
  assert.equal(worldPerPixel(mesh, geometry, camera, 0), 0, 'nor on a canvas with no height');
  assert.equal(worldPerPixel(mesh, new BufferGeometry(), camera, 900), 0, 'nor of a drawing with no extent yet');
  assert.equal(laneScale(0), 1, 'and with no reading, lanes are their ground width');
  geometry.dispose();
  lane.dispose();
});

test('4.44 · neither the resting line nor a strand draws under 1.2 px: each material carries the least width, 1.2 pixels of ground, set by what the draw is told of the zoom and none when it is told nothing', () => {
  const lane = laneMaterial(SEA_LANE, 1);
  assert.equal(lane.uniforms.uMin!.value, 0, 'no floor before it is told the zoom');
  drawLane(lane, 1, 0, 10, 2, 0.5);
  assert.ok(Math.abs(lane.uniforms.uMin!.value - 0.6) < 1e-9, `a strand's floor is 1.2 px of ground at 0.5 units a pixel: ${lane.uniforms.uMin!.value}`);
  drawLane(lane, 1, 0, 10, 2);
  assert.equal(lane.uniforms.uMin!.value, 0, 'told no zoom, no floor');
  const line = ribbons.laneRestMaterial(), geometry = ribbons.laneRest(stretches, 2);
  assert.equal(line.uniforms.uMin!.value, 0);
  ribbons.drawRest(line, geometry, stretches, false, () => 1, 2, 0.25);
  assert.ok(Math.abs(line.uniforms.uMin!.value - 0.3) < 1e-9, `the line's floor is 1.2 px of ground at 0.25 units a pixel: ${line.uniforms.uMin!.value}`);
  ribbons.drawRest(line, geometry, stretches, false, () => 1, 2);
  assert.equal(line.uniforms.uMin!.value, 0, 'told no zoom, no floor');
  geometry.dispose();
  lane.dispose();
  line.dispose();
});
