import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Mesh, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { drawDashes, drawLane, laneDashMaterial, laneDashes, laneMaterial, laneRibbon, worldPerPixel } from './PlanetTrailRibbons.js';
import { LANE_DASH, laneDashSpans, laneScale, SEA_LANE, type RestStretch } from './lanes.js';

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
  { id: 's', width: 0.16, points: [0, 0.5, 3].map(x => new Vector3(x, 100, 0)), along: [0, 0.5, 3], length: 3, islands: [['a', 'b'] as const] },
  { id: 't', width: 0.2, points: [5, 9].map(x => new Vector3(x, 100, 0)), along: [0, 4], length: 4, islands: [['c', 'd'] as const] },
];

test('4.44 · the dashed line at rest is ribbon quads only over each stretch\'s dash spans, in the lane blue, half its stretch\'s width across the route, one set of dashes a stretch, doubling at scale 2, dimmed while a story is selected and hidden while their islands rise', () => {
  const expected = (scale: number) => stretches.map(stretch => laneDashSpans(stretch.length, scale).map(([from, to]) =>
    [from, ...stretch.along.filter(d => d > from && d < to), to]));
  const shape = (scale: number) => expected(scale).map(spans => spans.map(span => span.length));
  assert.deepEqual(shape(1), [[3, 2, 2], [2, 2, 2, 2]], 'at scale 1: three dashes on the first stretch (the first holding a route point), four on the second');
  assert.deepEqual(shape(2), [[3, 2], [2, 2]], 'at scale 2 the dashes are twice as long and twice as far apart, so fewer');
  for (const scale of [1, 2]) {
    const geometry = laneDashes(stretches, scale);
    const position = geometry.getAttribute('position'), sideways = geometry.getAttribute('sideways');
    const along = geometry.getAttribute('along'), length = geometry.getAttribute('length'), shown = geometry.getAttribute('shown');
    const spans = expected(scale).flatMap((perStretch, s) => perStretch.map(distances => ({ s, distances })));
    const vertices = spans.reduce((sum, span) => sum + 2 * span.distances.length, 0);
    assert.equal(position.count, vertices, `scale ${scale}: two vertices for each end and each route point inside a dash`);
    const ranges: [number, number][] = [];
    let at = 0;
    for (const { s, distances } of spans) {
      ranges.push([at, at + 2 * distances.length]);
      distances.forEach((distance, i) => {
        const stretch = stretches[s]!, k = at + 2 * i;
        const centre = new Vector3(s === 0 ? distance : 5 + distance, 100, 0);
        centre.addScaledVector(centre.clone().normalize(), 0.08);
        const a = new Vector3().fromBufferAttribute(position, k), b = new Vector3().fromBufferAttribute(position, k + 1);
        assert.ok(a.clone().add(b).multiplyScalar(0.5).distanceTo(centre) < 1e-4, `${stretch.id} ${distance} is on the route, lifted off the sea`);
        assert.ok(Math.abs(a.distanceTo(b) - stretch.width) < 1e-4, `${stretch.id} is its own width across, not scaled`);
        assert.ok(Math.abs(b.clone().sub(a).normalize().x) < 1e-4, 'across the route');
        for (const v of [k, k + 1]) {
          assert.ok(Math.abs(new Vector3().fromBufferAttribute(sideways, v).length() - stretch.width / 2) < 1e-5, 'half its width sideways');
          assert.ok(Math.abs(along.getX(v) - distance) < 1e-6, `${stretch.id} vertex ${v} is ${distance} along, inside its dash`);
          assert.ok(Math.abs(length.getX(v) - stretch.length) < 1e-6, 'its stretch\'s length');
          assert.equal(shown.getX(v), 1);
        }
      });
      at += 2 * distances.length;
    }
    const triangles = Array.from(geometry.index!.array);
    assert.equal(triangles.length, 6 * spans.reduce((sum, span) => sum + span.distances.length - 1, 0), 'two triangles a step along each dash');
    for (let k = 0; k < triangles.length; k += 3) {
      const inside = ranges.filter(([from, to]) => triangles.slice(k, k + 3).every(v => v >= from && v < to));
      assert.equal(inside.length, 1, `triangle ${k / 3} lies within one dash, never bridging two`);
    }
    geometry.dispose();
  }
  assert.equal(laneDashes(stretches).getAttribute('position').count, laneDashes(stretches, 1).getAttribute('position').count, 'scale 1 is the default');
});

test('4.44 · on a bent, unevenly sampled stretch every dash end lies on the route segment it falls on, across that segment\'s direction', () => {
  const spots: [number, number][] = [[0, 0], [0.3, 0], [2, 0], [2, 0.6], [2, 3]];
  const points = spots.map(([x, z]) => new Vector3(x, 100, z));
  const along = [0, 0.3, 2, 2.6, 5];
  const bent: RestStretch = { id: 'bent', width: 0.16, points, along, length: 5, islands: [['a', 'b'] as const] };
  const onRoute = (distance: number) => {
    const i = Math.max(1, along.findIndex(d => d >= distance));
    const t = (distance - along[i - 1]!) / (along[i]! - along[i - 1]!);
    return { at: points[i - 1]!.clone().lerp(points[i]!, t), direction: points[i]!.clone().sub(points[i - 1]!).normalize() };
  };
  const geometry = laneDashes([bent]), position = geometry.getAttribute('position'), distance = geometry.getAttribute('along');
  assert.ok(position.count >= 2 * 2 * laneDashSpans(5).length, 'a pair of vertices at each end of every dash');
  for (let k = 0; k < position.count; k += 2) {
    const d = distance.getX(k), a = new Vector3().fromBufferAttribute(position, k), b = new Vector3().fromBufferAttribute(position, k + 1);
    const { at, direction } = onRoute(d), route = at.clone().addScaledVector(at.clone().normalize(), 0.08);
    assert.ok(a.clone().add(b).multiplyScalar(0.5).distanceTo(route) < 1e-4, `${d} along sits on the route at ${at.toArray().map(n => n.toFixed(3))}`);
    if (!along.includes(Number(d.toFixed(5)))) assert.ok(Math.abs(b.clone().sub(a).normalize().dot(direction)) < 1e-4, `${d} along is across its own segment's direction`);
  }
  geometry.dispose();
});

test('4.44 · the dashed line at rest is in the lane blue, scaled together, dimmed while a story is selected and hidden, dash by dash, while its islands rise, and the fills and the map\'s pixel reading scale with it', () => {
  const geometry = laneDashes(stretches, 2), material = laneDashMaterial();
  const shown = geometry.getAttribute('shown');
  assert.equal(`#${material.uniforms.uColour!.value.getHexString()}`, SEA_LANE);
  assert.deepEqual(Object.keys(material.uniforms).sort(), ['uColour', 'uOpacity', 'uScale'], 'a colour, an opacity and the lane scale: the dashes are geometry, with no fan, brightening or shader pattern');
  assert.equal(material.uniforms.uScale!.value, 1);
  assert.equal(material.uniforms.uOpacity!.value, LANE_DASH.opacity);
  assert.equal(drawDashes(material, geometry, stretches, false, () => 1, 2), false, 'nothing to redraw while all stand');
  assert.equal(material.uniforms.uOpacity!.value, LANE_DASH.opacity);
  assert.equal(material.uniforms.uScale!.value, 2, 'scaled with every lane');
  drawDashes(material, geometry, stretches, true, () => 1, 2);
  assert.equal(material.uniforms.uOpacity!.value, LANE_DASH.opacity * LANE_DASH.dim, 'dim while a story is selected');
  const rising = (story: string) => story === 'a' ? 0.3 : 1;
  assert.equal(drawDashes(material, geometry, stretches, true, rising, 2), true, 'a change to redraw');
  assert.deepEqual(Array.from({ length: 18 }, (_, i) => shown.getX(i)), [...Array(10).fill(0), ...Array(8).fill(1)], 'every dash of the stretch whose island rises is hidden, the others standing');
  assert.equal(drawDashes(material, geometry, stretches, true, rising, 2), false);
  assert.equal(drawDashes(material, geometry, stretches, false, () => 1, 2), true);
  assert.ok(Array.from({ length: 18 }, (_, i) => i).every(i => shown.getX(i) === 1), 'shown again once risen');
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
