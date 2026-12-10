import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Mesh, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { drawDashes, drawLane, laneDashMaterial, laneDashes, laneMaterial, laneRibbon, worldPerPixel } from './PlanetTrailRibbons.js';
import { LANE_DASH, laneScale, SEA_LANE, type RestStretch } from './lanes.js';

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

test('4.44 · the dashed line at rest is one ribbon a stretch in the lane blue, half its stretch\'s width across the route, carrying each point\'s distance along and the stretch\'s length for the dash shader, scaled together, dimmed while a story is selected and hidden while their islands rise', () => {
  const stretches: RestStretch[] = [
    { id: 's', width: 0.16, points: [0, 1, 3].map(x => new Vector3(x, 100, 0)), along: [0, 1, 3], length: 3, islands: [['a', 'b'] as const] },
    { id: 't', width: 0.2, points: [5, 9].map(x => new Vector3(x, 100, 0)), along: [0, 4], length: 4, islands: [['c', 'd'] as const] },
  ];
  const geometry = laneDashes(stretches), material = laneDashMaterial();
  const position = geometry.getAttribute('position'), sideways = geometry.getAttribute('sideways');
  const along = geometry.getAttribute('along'), length = geometry.getAttribute('length'), shown = geometry.getAttribute('shown');
  assert.equal(position.count, 10, 'two vertices a point');
  const points = stretches.flatMap(s => s.points.map((p, i) => ({ p, s, i })));
  points.forEach(({ p, s, i }, k) => {
    const a = new Vector3().fromBufferAttribute(position, 2 * k), b = new Vector3().fromBufferAttribute(position, 2 * k + 1);
    assert.ok(a.clone().add(b).multiplyScalar(0.5).distanceTo(p.clone().addScaledVector(p.clone().normalize(), 0.08)) < 1e-4, `${s.id} point ${i} ribbon centred on the route, lifted off the sea`);
    assert.ok(Math.abs(a.distanceTo(b) - s.width) < 1e-4, `${s.id} is its own width across`);
    for (const v of [2 * k, 2 * k + 1]) {
      assert.ok(Math.abs(new Vector3().fromBufferAttribute(sideways, v).length() - s.width / 2) < 1e-5, 'half its width sideways');
      assert.ok(Math.abs(along.getX(v) - s.along[i]!) < 1e-6, 'its distance along the stretch');
      assert.ok(Math.abs(length.getX(v) - s.length) < 1e-6, 'its stretch\'s length');
      assert.equal(shown.getX(v), 1);
    }
  });
  const triangles = Array.from(geometry.index!.array);
  assert.equal(triangles.length, 6 * (2 + 1), 'two triangles a step along each stretch');
  triangles.forEach((vertex, k) => {
    const first = Math.floor(k / 6) < 2 ? 0 : 6;
    assert.ok(vertex >= first && vertex < first + (first === 0 ? 6 : 4), 'a triangle never joins two stretches');
  });
  assert.equal(`#${material.uniforms.uColour!.value.getHexString()}`, SEA_LANE);
  assert.deepEqual(Object.keys(material.uniforms).sort(), ['uColour', 'uDash', 'uGap', 'uOpacity', 'uScale'], 'a colour, dashes and their scale: no fan or brightening');
  assert.equal(material.uniforms.uDash!.value, LANE_DASH.dash);
  assert.equal(material.uniforms.uGap!.value, LANE_DASH.gap);
  assert.equal(material.uniforms.uScale!.value, 1);
  assert.equal(material.uniforms.uOpacity!.value, LANE_DASH.opacity);
  assert.equal(drawDashes(material, geometry, stretches, false, () => 1, 8), false, 'nothing to redraw while all stand');
  assert.equal(material.uniforms.uOpacity!.value, LANE_DASH.opacity);
  assert.equal(material.uniforms.uScale!.value, 8, 'scaled with every lane');
  drawDashes(material, geometry, stretches, true, () => 1);
  assert.equal(material.uniforms.uOpacity!.value, LANE_DASH.opacity * LANE_DASH.dim, 'dim while a story is selected');
  assert.equal(material.uniforms.uScale!.value, 1);
  const rising = (story: string) => story === 'a' ? 0.3 : 1;
  assert.equal(drawDashes(material, geometry, stretches, true, rising), true, 'a change to redraw');
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => shown.getX(i)), [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], 'hidden while an island of its lane rises, the others standing');
  assert.equal(drawDashes(material, geometry, stretches, true, rising), false);
  assert.equal(drawDashes(material, geometry, stretches, false, () => 1), true);
  assert.ok(Array.from({ length: 10 }, (_, i) => i).every(i => shown.getX(i) === 1), 'shown again once risen');
  const lane = laneMaterial(SEA_LANE, 1);
  drawLane(lane, 1, 0, 10, 8);
  assert.equal(lane.uniforms.uScale!.value, 8, 'a fill scales with the dashes');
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
  material.dispose();
  lane.dispose();
});
