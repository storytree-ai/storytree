import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import type { ForestScene, Island } from '../scene.js';
import { buildPlanetPathways, laneDrawSeconds, laneProgress, laneRoutes, SEA_LANE } from '../geometry.js';
import { advanceLaneClock, LANE_MIN_PX, laneScale, SEA_LANE_ONE, laneDrawn, laneHead, laneHeads, laneShown, LANE_SPEED, restLanes, restShown, SEA_LANE_FILL, type LaneRoute, type LitLink } from './lanes.js';
import * as rules from './lanes.js';
import { clearOfLand, gentleCurve, type PlanetLanes, type PlanetPathways } from './pathways.js';
import { plateTransform } from './planet.js';

const R = 218;
const island = (story: string, capabilities: string[]): Island => ({
  story, title: story, x: 0, z: 0, key: story,
  trees: capabilities.map((capability, i) => ({ capability, form: 'green', status: 'healthy', contracts: 1, x: i, z: 0, scale: 1, turn: 0 })),
});
const scene: ForestScene = { islands: [island('a', ['a1', 'a2']), island('b', ['b1', 'b2'])],
  links: [{ from: 'a2', to: 'a1' }, { from: 'b1', to: 'a1' }, { from: 'b2', to: 'b1' }, { from: 'b2', to: 'a2' }] };
const spots = new Map([['a', { x: R * Math.sin(0.3), y: 0, z: R * Math.cos(0.3) }], ['b', { x: -R * Math.sin(0.3), y: 0, z: R * Math.cos(0.3) }]]);

test('4.8 a selected story\'s lit lanes are one unbroken solid pale strand per linked story at sea, routed on its own from the dock of the island built on to the dock of the island building on it, one pale tone in and out alike, all of a story pair\'s links one strand', () => {
  const plan = buildPlanetPathways(scene, spots, R);
  const lit: LitLink[] = [{ from: 'b1', to: 'a1', dir: 'down' }, { from: 'b2', to: 'a2', dir: 'up' }, { from: 'a2', to: 'a1', dir: 'up' }];
  const strands = laneRoutes(plan.lanes, lit);
  assert.deepEqual(strands.map(l => [l.from, l.to, l.dir, l.colour, l.links]), [['b1', 'a1', 'down', SEA_LANE_FILL, ['b1->a1', 'b2->a2']]],
    'a link within one island lights nothing, both ways between b and a are one strand in one tone, named by its first link');
  const segments = new Map(plan.lanes.segments.map(s => [s.id, s]));
  const dock = (story: string, link: string) => plan.lanes.docks.find(d => d.story === story && d.links.includes(link))!.point;
  for (const lane of strands) {
    const chain = plan.lanes.edges.find(e => e.from === lane.from && e.to === lane.to)!.segments;
    assert.ok(chain.length > 0);
    const route = chain.flatMap(ref => segments.get(ref.id)!.points);
    lane.points.forEach((p, i) => assert.ok(route.some(q => q.distanceTo(p) < 1e-9), `down the middle of its own route at point ${i}`));
    assert.ok(route.every(q => lane.points.some(p => p.distanceTo(q) < 1e-9)), 'the whole of its route');
    lane.points.slice(1).forEach((p, i) => assert.ok(p.distanceTo(lane.points[i]!) <= 1 + 1e-9, 'unbroken: no gap longer than a unit'));
    const link = `${lane.from}->${lane.to}`;
    assert.ok(lane.points[0]!.distanceTo(dock('a', link)) < 1e-9, 'starts on the dock of the island built on');
    assert.ok(lane.points.at(-1)!.distanceTo(dock('b', link)) < 1e-9, 'ends on the dock of the island building on it');
    assert.equal(lane.widths.length, lane.points.length);
    assert.ok(Math.abs(lane.length - lane.points.slice(1).reduce((sum, p, i) => sum + p.distanceTo(lane.points[i]!), 0)) < 1e-6);
  }
  const [alone] = laneRoutes(plan.lanes, [{ from: 'b1', to: 'a1', dir: 'down' }]);
  assert.ok(alone!.widths.length > 0 && alone!.widths.every(w => w === rules.LANE_STRAND.width), 'a strand is one width wherever it runs');
  assert.deepEqual(laneRoutes(plan.lanes, [{ from: 'x', to: 'y', dir: 'up' }]), [], 'a link with no route lights nothing');
});

function againstLand(plan: PlanetPathways, story: string, spot: { x: number; y: number; z: number }, p: Vector3) {
  const transform = plateTransform(spot, R), local = p.clone().sub(new Vector3(...transform.position)).applyQuaternion(transform.quaternion.clone().invert());
  let into = false, off = Infinity;
  for (const ring of plan.plates.get(story)!.coast) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a.z > local.z) !== (b.z > local.z) && local.x < (b.x - a.x) * (local.z - a.z) / (b.z - a.z) + a.x) into = !into;
    const dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((local.x - a.x) * dx + (local.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    off = Math.min(off, Math.hypot(local.x - a.x - t * dx, local.z - a.z - t * dz));
  }
  return { into, off };
}

test('4.33 in a recorded growth a lane shows once both its islands have risen, never before', () => {
  const [lane] = laneRoutes(buildPlanetPathways(scene, spots, R).lanes, [{ from: 'b1', to: 'a1', dir: 'down' }]);
  const rising = (progress: Record<string, number>) => (story: string) => progress[story] ?? 1;
  assert.equal(laneShown(lane!, rising({ a: 1, b: 0.4 })), false, 'hidden while its far island rises');
  assert.equal(laneShown(lane!, rising({ a: 0.2, b: 1 })), false, 'hidden while its near island rises');
  assert.equal(laneShown(lane!, rising({ a: 1, b: 1, c: 0 })), true, 'shown once both stand, whatever another island does');
  assert.equal(laneDrawn(lane!, rising({ a: 1, b: 0.4 }), 9, 1, false), 0, 'nothing of it is drawn while it waits, however long it was lit');
  assert.equal(laneDrawn(lane!, rising({ a: 1, b: 1 }), 9, 1, false), 1, 'and it is drawn as lit once both stand');
});

test('4.41 a lane never crosses another island\'s land: it is routed around an island lying between its two, clear of its coast', () => {
  const ring = (angle: number) => ({ x: R * Math.sin(angle), y: 0, z: R * Math.cos(angle) });
  const between = new Map([['a', ring(0.34)], ['c', ring(0)], ['b', ring(-0.34)]]);
  const three: ForestScene = { islands: [island('a', ['a1']), island('b', ['b1']), island('c', ['c1'])], links: [{ from: 'b1', to: 'a1' }] };
  const plan = buildPlanetPathways(three, between, R);
  const [lane] = laneRoutes(plan.lanes, [{ from: 'b1', to: 'a1', dir: 'down' }]);
  assert.ok(lane && lane.points.length > 1);
  for (const p of lane.points) {
    const { into, off } = againstLand(plan, 'c', between.get('c')!, p);
    assert.ok(!into && off > 1, `never on c's land, nor within a unit of its coast (${off.toFixed(2)} off)`);
  }
});

test('4.42 lanes heading the same way share a channel: two islands\' lanes to a far one merge into one trunk', () => {
  const at = (angle: number, lean: number) => ({ x: R * Math.sin(angle) * Math.cos(lean), y: R * Math.sin(lean), z: R * Math.cos(angle) * Math.cos(lean) });
  const fan = new Map([['a', at(0.45, 0)], ['b', at(-0.3, 0.1)], ['c', at(-0.3, -0.1)]]);
  const three: ForestScene = { islands: [island('a', ['a1']), island('b', ['b1']), island('c', ['c1'])], links: [{ from: 'b1', to: 'a1' }, { from: 'c1', to: 'a1' }] };
  const plan = buildPlanetPathways(three, fan, R);
  const trunk = plan.lanes.segments.filter(s => s.links.includes('b1->a1') && s.links.includes('c1->a1'));
  const length = (points: readonly Vector3[]) => points.slice(1).reduce((sum, p, i) => sum + p.distanceTo(points[i]!), 0);
  const lanes = laneRoutes(plan.lanes, [{ from: 'b1', to: 'a1', dir: 'down' }, { from: 'c1', to: 'a1', dir: 'down' }]);
  const shared = trunk.reduce((sum, s) => sum + length(s.points), 0);
  assert.ok(shared > 0.3 * Math.min(...lanes.map(l => l.length)), `they share a trunk for a good part of the way (${shared.toFixed(0)} of ${lanes.map(l => l.length.toFixed(0))})`);
  const on = trunk[0]!.points[Math.floor(trunk[0]!.points.length / 2)]!;
  for (const lane of lanes) {
    const i = lane.points.findIndex(p => p.distanceTo(on) < 1e-9);
    assert.ok(i >= 0, 'both run down the trunk\'s one line');
    assert.equal(lane.widths[i], rules.LANE_STRAND.width, 'each a strand wide there, the trunk no widening the strand it carries');
  }
});

test('4.8 a strand all of whose links are type-only stays marked on its lane', () => {
  const typed: ForestScene = { ...scene, links: [{ from: 'b1', to: 'a1' }, { from: 'b2', to: 'a2', typeOnly: true }, { from: 'b2', to: 'a1', typeOnly: true }] };
  const plan = buildPlanetPathways(typed, spots, R);
  for (const segment of plan.lanes.segments) {
    assert.equal(segment.typeOnlyLinks ?? 0, segment.links.filter(link => link !== 'b1->a1').length, `${segment.id} counts its type-only links`);
  }
  assert.deepEqual(plan.lanes.edges.map(e => [e.from, e.to, e.typeOnly === true]), [['b1', 'a1', false], ['b2', 'a2', true], ['b2', 'a1', true]]);
  const mixed = laneRoutes(plan.lanes, [{ from: 'b1', to: 'a1', dir: 'up' }, { from: 'b2', to: 'a2', dir: 'up' }]);
  assert.deepEqual(mixed.map(lane => [lane.links, lane.typeOnly === true]), [[['b1->a1', 'b2->a2'], false]], 'a strand with any link that is more than a type is not type-only');
  const typed2 = laneRoutes(plan.lanes, [{ from: 'b2', to: 'a2', dir: 'up' }, { from: 'b2', to: 'a1', dir: 'up' }]);
  assert.deepEqual(typed2.map(lane => [lane.links, lane.typeOnly === true]), [[['b2->a1', 'b2->a2'], true]], 'a strand all of whose links are type-only stays marked');
});

const sheet = (x: number, y: number) => new Vector3(x, y, R);
const stepped = (point: (t: number) => [number, number], steps: number) => Array.from({ length: steps + 1 }, (_, i) => sheet(...point(i / steps)));

function bundle(tips: readonly number[], fork: 'near' | 'far', order: readonly number[] = tips.map((_, i) => i)) {
  const names = tips.map((_, i) => `s${i}`);
  const plan: PlanetLanes = {
    docks: [],
    segments: [{ id: 'trunk', links: names.map(name => `${name}1->a1`), points: stepped(t => [-160 + 160 * t, 0], 320) },
      ...tips.map((tip, i) => ({ id: names[i]!, links: [`${names[i]}1->a1`], points: stepped(t => [20 * t, tip * t * t], 40) }))],
    edges: tips.map((_, i) => ({ from: `${names[i]}1`, to: 'a1',
      segments: fork === 'near' ? [{ id: names[i]!, reversed: true }, { id: 'trunk', reversed: true }] : [{ id: 'trunk', reversed: false }, { id: names[i]!, reversed: false }],
      islands: [names[i]!, 'a'] as const })),
  };
  const routes = laneRoutes(plan, order.map(i => ({ from: `${names[i]}1`, to: 'a1', dir: 'down' as const })));
  return { plan, routes, names, index: (route: LaneRoute) => names.findIndex(name => route.from === `${name}1`) };
}
const lateral = (points: readonly Vector3[], x: number) => points.reduce((best, p) => Math.abs(p.x - x) < Math.abs(best.x - x) ? p : best).y;
const spread = (tips: readonly number[], scale: number, at = -80) => {
  const { plan, routes, index } = bundle(tips, 'near');
  const strands = rules.strandPoints(plan, routes, scale);
  return routes.map((route, i) => ({ story: index(route), y: lateral(strands[i]!, at) })).sort((a, b) => a.story - b.story).map(s => s.y);
};
const fanned = (count: number) => Array.from({ length: count }, (_, i) => ((count - 1) / 2 - i) * 2);
const extent = (ys: readonly number[]) => Math.max(...ys) - Math.min(...ys);
const biggestTurn = (points: readonly Vector3[]) => {
  const steps = points.slice(1).map((p, i) => p.clone().sub(points[i]!)).filter(step => step.length() > 1e-9);
  return Math.max(0, ...steps.slice(1).map((step, i) => Math.acos(Math.min(1, step.clone().normalize().dot(steps[i]!.clone().normalize()))) * 180 / Math.PI));
};

test('4.8 one lit story pair is one strand: its links both ways, grouped in the order the selection first names them, each carrying its links, the segment under each point, one strand width, type-only only when all its links are', () => {
  const trunk = { id: 'trunk', links: ['b1->a1', 'a2->b2', 'c1->a1'], points: stepped(t => [-30 + 30 * t, 0], 30) };
  const arm = (id: string, link: string, tip: number) => ({ id, links: [link], points: stepped(t => [20 * t, tip * t], 20) });
  const plan: PlanetLanes = {
    docks: [],
    segments: [trunk, arm('b', 'b1->a1', 10), arm('c', 'c1->a1', -10)],
    edges: [
      { from: 'b1', to: 'a1', segments: [{ id: 'b', reversed: true }, { id: 'trunk', reversed: true }], islands: ['b', 'a'] },
      { from: 'a2', to: 'b2', segments: [{ id: 'trunk', reversed: false }, { id: 'b', reversed: false }], islands: ['a', 'b'] },
      { from: 'c1', to: 'a1', segments: [{ id: 'c', reversed: true }, { id: 'trunk', reversed: true }], islands: ['c', 'a'] },
    ],
  };
  const strands = laneRoutes(plan, [{ from: 'c1', to: 'a1', dir: 'down' }, { from: 'a2', to: 'b2', dir: 'up' }, { from: 'b1', to: 'a1', dir: 'down' }]);
  assert.deepEqual(strands.map(s => [s.from, s.to, s.dir, s.links]), [['c1', 'a1', 'down', ['c1->a1']], ['a2', 'b2', 'up', ['a2->b2', 'b1->a1']]],
    'one strand for c, one for b whatever way its links run, named by the first link lit, the c strand first as lit first');
  const [, both] = strands;
  assert.ok(both!.points[0]!.distanceTo(sheet(20, 10)) < 1e-9 && both!.points.at(-1)!.distanceTo(sheet(-30, 0)) < 1e-9, 'it runs down the route of its first link: b\'s tip to the trunk\'s far end');
  assert.equal(both!.stretches.length, both!.points.length, 'a segment named for every point');
  both!.points.forEach((p, i) => {
    if (p.x > 1e-9) assert.equal(both!.stretches[i], 'b', `point ${i} lies on b's arm`);
    if (p.x < -1e-9) assert.equal(both!.stretches[i], 'trunk', `point ${i} lies on the trunk`);
  });
  assert.ok(strands.every(s => s.widths.length === s.points.length && s.widths.every(w => w === rules.LANE_STRAND.width)), 'every strand one width all along');
});

test('4.8 strands share a stretch side by side, a strand gap apart and centred on its line, where the whole bundle fits, at each lane scale; one alone stays on its line', () => {
  assert.deepEqual(rules.LANE_STRAND, { width: 1.5 / 17.6, gap: 2.4 / 17.6, fit: 15, minPx: 1.2 });
  for (const scale of [1, 4]) for (const count of [1, 2, 3, 4]) {
    const ys = spread(fanned(count), scale), gap = rules.LANE_STRAND.gap * scale;
    ys.forEach((y, i) => assert.ok(Math.abs(y - ((count - 1) / 2 - i) * gap) < 2e-3, `${count} strands at scale ${scale}: strand ${i} stands ${y.toFixed(4)} off the line, not ${(((count - 1) / 2 - i) * gap).toFixed(4)}`));
  }
});

test('4.8 where the whole bundle would not fit in 15 ground units, the strands are packed within the resting width curve\'s width for their count less one strand\'s, laid out again at each lane scale', () => {
  const packed = (count: number, scale: number) => (rules.restWidth(count) - rules.LANE_STRAND.width) * scale;
  const seven = spread(fanned(7), 16), eight = spread(fanned(8), 16);
  assert.ok(Math.abs(extent(seven) - 6 * rules.LANE_STRAND.gap * 16) < 2e-3, `seven strands at scale 16 still fit (${(6 * rules.LANE_STRAND.gap * 16).toFixed(2)} wide): ${extent(seven).toFixed(3)}`);
  assert.ok(Math.abs(extent(eight) - packed(8, 16)) < 2e-3, `eight at scale 16 would take ${(7 * rules.LANE_STRAND.gap * 16).toFixed(2)} so they pack to ${packed(8, 16).toFixed(3)}: ${extent(eight).toFixed(3)}`);
  const sixteen = fanned(16);
  assert.ok(Math.abs(extent(spread(sixteen, 1)) - 15 * rules.LANE_STRAND.gap) < 2e-3, 'sixteen at scale 1 stand a gap apart');
  assert.ok(Math.abs(extent(spread(sixteen, 8)) - packed(16, 8)) < 2e-3, `sixteen at scale 8 pack to ${packed(16, 8).toFixed(3)}: ${extent(spread(sixteen, 8)).toFixed(3)}`);
  assert.ok(Math.abs(extent(spread(sixteen, 16)) - packed(16, 16)) < 4e-3, 'and again at scale 16: the width curve\'s width, scaled');
});

test('4.8 on a stretch the strands are ordered by the side each leaves at the fork, whatever order they were lit in, at either end of the route, so they do not cross', () => {
  const tips = [8, 0, -8];
  for (const fork of ['near', 'far'] as const) for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
    const { plan, routes, index } = bundle(tips, fork, order);
    const strands = rules.strandPoints(plan, routes, 4);
    const named = (story: number) => strands[routes.findIndex(route => index(route) === story)]!;
    assert.ok(lateral(named(0), -80) - lateral(named(1), -80) > 0.4, `${fork} fork, lit ${order}: the strand to the upper arm stands above the middle one`);
    assert.ok(lateral(named(1), -80) - lateral(named(2), -80) > 0.4, `${fork} fork, lit ${order}: the middle one above the lower`);
    for (let x = -150; x <= -3; x += 1.5) {
      const [up, mid, down] = [0, 1, 2].map(story => lateral(named(story), x));
      assert.ok(up! >= mid! - 1e-6 && mid! >= down! - 1e-6, `${fork} fork, lit ${order}: no crossing ${x} along the trunk (${up!.toFixed(3)}, ${mid!.toFixed(3)}, ${down!.toFixed(3)})`);
    }
  }
});

test('4.8 strands merge into one line at both ends of their route and ease off and onto the bundle across each junction without a kink', () => {
  for (const fork of ['near', 'far'] as const) {
    const { plan, routes } = bundle([8, 0, -8], fork), strands = rules.strandPoints(plan, routes, 4);
    assert.ok(Math.max(...routes.map((route, i) => Math.abs(lateral(strands[i]!, -80) - lateral(route.points, -80)))) > 0.4, `${fork} fork: the outer strands really are off the line mid-trunk`);
    routes.forEach((route, i) => {
      const strand = strands[i]!;
      assert.ok(strand[0]!.distanceTo(route.points[0]!) < 1e-6 && strand.at(-1)!.distanceTo(route.points.at(-1)!) < 1e-6, `${fork} fork: strand ${i} meets the centre line at both of its ends`);
      assert.ok(biggestTurn(strand) < 10, `${fork} fork: strand ${i} turns at most ${biggestTurn(strand).toFixed(1)} degrees between steps half a unit long, the centre line's own turn being ${biggestTurn(route.points).toFixed(1)}`);
    });
  }
});

test('4.9 lit lanes start together and their fronts keep one steady pace, so the selection settles in its longest lane\'s time; whole at once under reduced motion', () => {
  assert.ok(Math.abs(laneDrawSeconds(600) - 2 * laneDrawSeconds(300)) < 1e-9, 'a lane twice as long takes twice as long');
  assert.equal(laneProgress(0, laneDrawSeconds(100), false), 0, 'nothing drawn when the selection is made');
  for (const t of [0.1, 0.25, 0.5]) {
    const short = laneProgress(t, laneDrawSeconds(300), false) * 300, long = laneProgress(t, laneDrawSeconds(900), false) * 900;
    assert.ok(Math.abs(short - long) < 1e-9, `at ${t} s both fronts are the same distance out`);
    assert.ok(Math.abs(short - t * LANE_SPEED) < 1e-9, 'at the steady pace');
  }
  assert.equal(laneProgress(laneDrawSeconds(100), laneDrawSeconds(100), false), 1);
  assert.equal(laneProgress(99, laneDrawSeconds(100), false), 1);
  assert.equal(laneProgress(0, laneDrawSeconds(100), true), 1);
  assert.equal(laneProgress(0, laneDrawSeconds(0), false), 1, 'a lane with no length is whole');
});

function fork(links: { from: string; arm: 'east' | 'west'; dir: LitLink['dir'] }[]): LaneRoute[] {
  const point = (x: number, y: number) => new Vector3(x, y, R);
  const line = (id: string, from: [number, number], to: [number, number], with_: string[]) => ({
    id, links: with_, points: Array.from({ length: 21 }, (_, i) => point(from[0], from[1]).lerp(point(to[0], to[1]), i / 20)),
  });
  const on = (arm: 'east' | 'west') => links.filter(link => link.arm === arm).map(link => `${link.from}->a1`);
  const plan: PlanetLanes = {
    docks: [],
    segments: [line('trunk', [-20, 0], [0, 0], links.map(link => `${link.from}->a1`)),
      line('east', [0, 0], [10, 10], on('east')), line('west', [0, 0], [10, -10], on('west'))],
    edges: links.map(link => ({ from: link.from, to: 'a1', segments: [{ id: link.arm, reversed: true }, { id: 'trunk', reversed: true }], islands: [link.from, 'a'] as const })),
  };
  return laneRoutes(plan, links.map(link => ({ from: link.from, to: 'a1', dir: link.dir })));
}
const headsAt = (lanes: readonly LaneRoute[], distance: number) => {
  const heads = laneHeads(lanes);
  return lanes.filter((lane, i) => laneHead(distance / LANE_SPEED, lane.length, heads[i]!, false) > 0).length;
};

test('4.9 one head per shared stretch: links over one stretch show one head on it and one each where their routes part, however many links ride it', () => {
  const two = fork([{ from: 'e1', arm: 'east', dir: 'down' }, { from: 'w1', arm: 'west', dir: 'down' }]);
  assert.equal(two[0]!.length, two[1]!.length);
  for (const distance of [1, 10, 19]) assert.equal(headsAt(two, distance), 1, `one head on the shared trunk ${distance} units out`);
  for (const distance of [24, 30, 34]) assert.equal(headsAt(two, distance), 2, `two heads once their routes part, ${distance} units out`);
  const twenty = fork([...Array.from({ length: 19 }, (_, i) => ({ from: `e${i}`, arm: 'east' as const, dir: 'down' as const })),
    { from: 'w1', arm: 'west', dir: 'down' }]);
  assert.equal(twenty.length, 20);
  for (const distance of [1, 10, 19]) assert.equal(headsAt(twenty, distance), 1, `a twentieth link adds no head on the trunk, ${distance} units out`);
  for (const distance of [24, 30, 34]) assert.equal(headsAt(twenty, distance), 2, `nor on an arm others share, ${distance} units out`);
  const settle = (lanes: readonly LaneRoute[]) => Math.max(...lanes.map(lane => laneDrawSeconds(lane.length)));
  assert.equal(settle(twenty), settle(two), 'nor any time to settle');
  assert.deepEqual(laneHeads([...twenty].reverse()).reverse(), laneHeads(twenty), 'who leads does not depend on the order the links come in');
  const both = fork([{ from: 'e1', arm: 'east', dir: 'down' }, { from: 'w1', arm: 'west', dir: 'up' }]);
  assert.equal(headsAt(both, 10), 1, 'a lane in and a lane out sharing a road share one head, being one line');
  assert.equal(laneHead(0, two[0]!.length, laneHeads(two)[0]!, false), 0, 'no head before it sets out');
  assert.equal(headsAt(two, 10) + laneHeads(two).reduce((n, heads, i) => n + laneHead(10 / LANE_SPEED, two[i]!.length, heads, true), 0), 1,
    'never a head under reduced motion');
});

test('4.9 a lane\'s head fades once the lane is whole, and grows in over a short distance where it turns off alone rather than popping on', () => {
  const [alone] = fork([{ from: 'e1', arm: 'east', dir: 'down' }]), heads = laneHeads([alone!])[0]!, whole = laneDrawSeconds(alone!.length);
  assert.equal(laneHead(whole, alone!.length, heads, false), 1);
  assert.ok(laneHead(whole + 0.2, alone!.length, heads, false) > 0 && laneHead(whole + 0.2, alone!.length, heads, false) < 1, 'fading once whole');
  assert.equal(laneHead(whole + 0.5, alone!.length, heads, false), 0);
  const two = fork([{ from: 'e1', arm: 'east', dir: 'down' }, { from: 'w1', arm: 'west', dir: 'down' }]), led = laneHeads(two);
  const follower = led.findIndex(ranges => ranges[0]![0] > 0);
  const at = (distance: number) => laneHead(distance / LANE_SPEED, two[follower]!.length, led[follower]!, false);
  assert.ok(at(20.2) > 0 && at(20.2) < at(30), 'a follower\'s head grows in where it turns off alone');
  assert.equal(at(30), 1);
});

test('4.9 slow rendered frames leave visible intermediate lane growth, while normal frame steps keep their real time', () => {
  let elapsed = 0;
  for (let i = 0; i < 4; i++) {
    const next = advanceLaneClock(elapsed, 0.016);
    assert.ok(Math.abs((next - elapsed) - 0.016) < 1e-9, 'normal frames retain their actual elapsed time');
    elapsed = next;
  }
  assert.equal(advanceLaneClock(0, 0.6), 0.08, 'a slow frame cannot complete a short route at once');
  assert.ok(laneProgress(advanceLaneClock(0, 1.5), laneDrawSeconds(100), false) < 0.3, 'the first slow frame leaves most of the route still to grow');
  assert.equal(advanceLaneClock(0.1, -1), 0.1, 'a negative frame delta cannot wind growth backwards');
});

function trunkOfThree(): PlanetLanes {
  const point = (x: number, y: number) => new Vector3(x, y, R);
  const line = (id: string, from: [number, number], to: [number, number], links: string[]) => ({
    id, links, points: Array.from({ length: 41 }, (_, i) => point(from[0], from[1]).lerp(point(to[0], to[1]), i / 40)),
  });
  const arms = { b: [20, 10], c: [20, 0], d: [20, -10] } as const;
  return {
    docks: [],
    segments: [line('trunk', [-30, 0], [0, 0], ['b1->a1', 'c1->a1', 'd1->a1']),
      ...Object.entries(arms).map(([story, end]) => line(story, [0, 0], [...end], [`${story}1->a1`]))],
    edges: Object.keys(arms).map(story => ({ from: `${story}1`, to: 'a1', segments: [{ id: story, reversed: true }, { id: 'trunk', reversed: true }], islands: [story, 'a'] as const })),
  };
}

test('4.44 at rest every stretch of every lane is one solid line, wider where more linked story pairs ride it: the trunk three pairs share is drawn once, wider than an arm, along its route, its distances measured, with no strands, dots or brightness', () => {
  const plan = trunkOfThree(), stretches = restLanes(plan);
  assert.deepEqual(stretches.map(s => s.id).sort(), plan.segments.map(s => s.id).sort(), 'one stretch for every segment of the plan, each once');
  for (const stretch of stretches) {
    const segment = plan.segments.find(s => s.id === stretch.id)!;
    assert.deepEqual(stretch.points, segment.points, `${stretch.id} runs along its segment's route`);
    assert.deepEqual(Object.keys(stretch).sort(), ['along', 'id', 'islands', 'length', 'pairs', 'points', 'width'], 'a line and where it is, with no strands, dots or brightness');
    const walk = segment.points.map((_, i) => segment.points.slice(1, i + 1).reduce((sum, p, k) => sum + p.distanceTo(segment.points[k]!), 0));
    assert.equal(stretch.along.length, segment.points.length);
    stretch.along.forEach((distance, i) => assert.ok(Math.abs(distance - walk[i]!) < 1e-9, `${stretch.id} point ${i} is ${walk[i]} along, not ${distance}`));
    assert.equal(stretch.along[0], 0);
    assert.ok(Math.abs(stretch.length - walk.at(-1)!) < 1e-9 && stretch.along.at(-1) === stretch.length, `${stretch.id} is ${walk.at(-1)} long`);
  }
  assert.equal(stretches.find(s => s.id === 'trunk')!.length, 30);
  const trunk = stretches.find(s => s.id === 'trunk')!, arm = stretches.find(s => s.id === 'b')!;
  assert.deepEqual([trunk.pairs, arm.pairs], [3, 1], 'three story pairs ride the trunk, one an arm');
  assert.equal(trunk.width, rules.restWidth(3));
  assert.equal(arm.width, rules.restWidth(1));
  assert.ok(trunk.width > arm.width, 'the trunk three pairs share is wider than an arm');
  assert.deepEqual(trunk.islands, [['b', 'a'], ['c', 'a'], ['d', 'a']], 'the trunk keeps every island pair of the lanes riding it');
  assert.ok(restShown(trunk, () => 1) && !restShown(stretches.find(s => s.id === 'b')!, story => story === 'b' ? 0.5 : 1), 'in a growth a stretch shows once both islands of a lane on it have risen (4.33)');
  assert.ok(restShown(trunk, story => story === 'b' ? 0.5 : 1), 'the trunk shows while another of its lanes stands');
  const bare = { docks: [], edges: [], segments: [{ id: 'still', links: ['x->y'], points: [new Vector3(0, 0, R), new Vector3(0, 0, R)] }] };
  assert.deepEqual(restLanes(bare), [], 'a stretch of no length draws nothing');
});

test('4.44 a stretch\'s width counts the distinct linked story pairs riding it, never its capability links: two stories with any number of links between them, either way round, count once', () => {
  const plan = trunkOfThree(), trunk = plan.segments.find(s => s.id === 'trunk')!, arm = plan.segments.find(s => s.id === 'b')!;
  trunk.links.push('b2->a2', 'a3->b3');
  arm.links.push('b2->a2', 'a3->b3');
  plan.edges.push(
    { from: 'b2', to: 'a2', segments: [{ id: 'b', reversed: true }, { id: 'trunk', reversed: true }], islands: ['b', 'a'] },
    { from: 'a3', to: 'b3', segments: [{ id: 'trunk', reversed: false }, { id: 'b', reversed: false }], islands: ['a', 'b'] },
  );
  const stretches = restLanes(plan);
  assert.deepEqual(stretches.map(s => [s.id, s.pairs]).sort(), [['b', 1], ['c', 1], ['d', 1], ['trunk', 3]], 'three links between b and a, two of them against the grain, are one pair');
  assert.deepEqual(stretches.map(s => [s.id, s.width]).sort(), [['b', rules.restWidth(1)], ['c', rules.restWidth(1)], ['d', rules.restWidth(1)], ['trunk', rules.restWidth(3)]]);
});

test('4.44 the resting line\'s width is 1.8 x pairs^0.42 px at 17.6 px a ground unit, drawn solid in the lane blue at 0.78, dimmed to 0.38 while a story is selected, never under 1.2 px', () => {
  assert.deepEqual(rules.LANE_REST, { opacity: 0.78, dimmed: 0.38, minPx: 1.2 });
  for (const [pairs, px] of [[1, 1.8], [6, 3.82], [61, 10.12]] as const) {
    assert.ok(Math.abs(rules.restWidth(pairs) * 17.6 - px) < 0.05, `${pairs} pairs are ${(rules.restWidth(pairs) * 17.6).toFixed(2)} px at the mock's closer zoom, not ${px}`);
  }
  assert.ok(rules.restWidth(2) > rules.restWidth(1) && rules.restWidth(2) - rules.restWidth(1) > rules.restWidth(3) - rules.restWidth(2), 'each pair more adds less than the last');
});

test('4.44 a lane\'s route bends in gentle curves, not corners: a right-angle bend becomes an arc that keeps its ends and stays near the route', () => {
  const corner = [...Array.from({ length: 51 }, (_, i) => ({ x: i * 0.8 - 40, y: 0 })), ...Array.from({ length: 50 }, (_, i) => ({ x: 0, y: (i + 1) * 0.8 }))];
  const curve = gentleCurve(corner, 6, 0.8);
  assert.deepEqual([curve[0], curve.at(-1)], [corner[0], corner.at(-1)], 'its ends kept exactly, so a junction\'s stretches still meet');
  const walk = [0];
  for (let i = 1; i < curve.length; i++) walk.push(walk[i - 1]! + Math.hypot(curve[i]!.x - curve[i - 1]!.x, curve[i]!.y - curve[i - 1]!.y));
  let sharpest = 0;
  for (let i = 0, j = 0, k = 0; i < curve.length; i++) {
    while (j < curve.length - 1 && walk[j]! - walk[i]! < 2) j++;
    while (k < curve.length - 1 && walk[k]! - walk[j]! < 2) k++;
    if (walk[k]! - walk[j]! < 1.9 || j === i) continue;
    const a = Math.atan2(curve[j]!.y - curve[i]!.y, curve[j]!.x - curve[i]!.x), b = Math.atan2(curve[k]!.y - curve[j]!.y, curve[k]!.x - curve[j]!.x);
    sharpest = Math.max(sharpest, Math.abs(b - a) * 180 / Math.PI);
  }
  assert.ok(sharpest < 35, `no turn sharper than ${sharpest.toFixed(0)}° over two units (the corner turned 90° at once)`);
  const off = Math.max(...curve.map(p => Math.min(...corner.map(q => Math.hypot(p.x - q.x, p.y - q.y)))));
  assert.ok(off < 2, `never more than ${off.toFixed(2)} off the route, well within its clearance of a coast`);
  assert.deepEqual(gentleCurve(corner.slice(0, 10), 6, 0.8), corner.slice(0, 10), 'a stretch too short to bend is left as it is');
});

test('4.41 a curved lane still keeps off land: each stretch takes the widest curve that stays two units off every coast away from its docks, and its routed line where none does', () => {
  const corner = [...Array.from({ length: 51 }, (_, i) => ({ x: i * 0.8 - 40, y: 0 })), ...Array.from({ length: 50 }, (_, i) => ({ x: 0, y: (i + 1) * 0.8 }))];
  const square = (x0: number, y0: number, x1: number, y1: number) => ({ centre: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, r: Math.hypot(x1 - x0, y1 - y0) / 2,
    chartRings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x!, y: y!, local: { x: x!, z: y! } }))] });
  const coast = (p: { x: number; y: number }, ring: readonly { x: number; y: number }[]) => Math.min(...ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!, dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  }));
  const cut = (curve: readonly { x: number; y: number }[]) => Math.max(...curve.map(p => Math.min(...corner.map(q => Math.hypot(p.x - q.x, p.y - q.y)))));
  const open = clearOfLand(corner, new Map());
  assert.ok(cut(open) > 4, `in open sea the bend is a wide curve (cut by ${cut(open).toFixed(1)})`);
  const elbow = square(-30, 4, -4, 30), near = clearOfLand(corner, new Map([['c', elbow]]));
  assert.ok(near.every(p => !(p.x > -30 && p.x < -4 && p.y > 4 && p.y < 30) && coast(p, elbow.chartRings[0]!) >= 2 - 1e-9), 'beside an island, never on its land nor within two units of its coast');
  assert.ok(cut(near) > 0.5 && cut(near) < cut(open), `still a curve, a tighter one (cut by ${cut(near).toFixed(1)})`);
  const across = square(-20, -3, -10, 3);
  assert.deepEqual(clearOfLand(corner, new Map([['c', across]])), corner, 'where no curve keeps clear, the routed line as it is');
});

test('4.44 zoomed out past the mock\'s one-lane width on screen, every lane size scales up together by a power of two, so lanes stay seen', () => {
  assert.equal(laneScale(0.01), 1, 'zoomed in, lanes are their ground width');
  for (const worldPerPixel of [0.2, 0.5, 1, 1.7, 4]) {
    const scale = laneScale(worldPerPixel), px = SEA_LANE_ONE * scale / worldPerPixel;
    assert.equal(Math.log2(scale) % 1, 0, `a power of two at ${worldPerPixel}`);
    assert.ok(px >= LANE_MIN_PX / Math.SQRT2 - 1e-9 && px <= LANE_MIN_PX * Math.SQRT2 + 1e-9, `one lane ${px.toFixed(1)} px across at ${worldPerPixel} units a pixel`);
  }
  assert.equal(laneScale(1), laneScale(1.1), 'a little zoom keeps the step');
});

const evenly = (points: readonly Vector3[], step: number) => {
  const out = [points[0]!.clone()];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, length = a.distanceTo(b);
    let d = step - carry;
    for (; d <= length; d += step) out.push(a.clone().lerp(b, d / length));
    carry = length - (d - step);
  }
  return out;
};
const leaning = (angle: number, lean: number) => ({ x: R * Math.sin(angle) * Math.cos(lean), y: R * Math.sin(lean), z: R * Math.cos(angle) * Math.cos(lean) });
const ownLanes = (stories: Record<string, { x: number; y: number; z: number }>, links: { from: string; to: string }[]) => {
  const lit = links.map(link => ({ ...link, dir: 'down' as const }));
  const plan = buildPlanetPathways({ islands: Object.keys(stories).map(story => island(story, [`${story}1`])), links }, new Map(Object.entries(stories)), R);
  return { plan, routes: laneRoutes(plan.lanes, lit) };
};

test('4.48 a lane route runs on one heading through a junction: two islands\' lanes to a far one fork off their trunk, and neither the route nor its strands, at either lane scale, turns more than 10 degrees between steps half a unit long', () => {
  const forks = [[0.1, -0.5], [0.2, -0.3], [0.2, -0.5], [0.3, -0.5]] as const;
  for (const [lean, west] of forks) {
    const { plan, routes } = ownLanes({ a: leaning(0.45, 0), b: leaning(west, lean), c: leaning(west, -lean) }, [{ from: 'b1', to: 'a1' }, { from: 'c1', to: 'a1' }]);
    assert.equal(routes.length, 2, 'both lanes are lit');
    assert.ok(new Set(routes.flatMap(route => route.stretches)).size >= 3, `the lanes share a trunk and fork off it (lean ${lean}, west ${west})`);
    for (const route of routes) {
      const turn = biggestTurn(evenly(route.points, 0.5));
      assert.ok(turn < 10, `${route.from}->${route.to} (lean ${lean}, west ${west}) turns ${turn.toFixed(1)} degrees between steps half a unit long`);
    }
    for (const scale of [1, 4]) rules.strandPoints(plan.lanes, routes, scale).forEach((strand, i) => {
      const turn = biggestTurn(evenly(strand, 0.5));
      assert.ok(turn < 10, `${routes[i]!.from}->${routes[i]!.to}'s strand at scale ${scale} (lean ${lean}, west ${west}) turns ${turn.toFixed(1)} degrees between steps half a unit long`);
    });
  }
});

test('4.48 a lit lane between two branches of a fork never doubles back at the junction: three islands linked in a triangle, all three lit, no route nor strand at either lane scale turns more than 10 degrees between steps half a unit long', () => {
  const triangles = [[0.45, -0.3, 0.3, 0], [0.45, -0.7, 0.05, 0]] as const;
  for (const [east, west, lean, tilt] of triangles) {
    const where = `(a at ${east}, b and c at ${west}, lean ${lean}, tilt ${tilt})`;
    const { plan, routes } = ownLanes({ a: leaning(east, tilt), b: leaning(west, lean), c: leaning(west, -lean) }, [{ from: 'b1', to: 'a1' }, { from: 'c1', to: 'a1' }, { from: 'b1', to: 'c1' }]);
    assert.equal(routes.length, 3, `all three lanes are lit ${where}`);
    for (const route of routes) {
      const others = routes.filter(other => other !== route).flatMap(other => other.stretches);
      assert.ok(route.stretches.some(id => id !== undefined && others.includes(id)), `${route.from}->${route.to} runs on a stretch another lane shares, so it meets them at a junction ${where}`);
      const turn = biggestTurn(evenly(route.points, 0.5));
      assert.ok(turn < 10, `${route.from}->${route.to} ${where} turns ${turn.toFixed(1)} degrees between steps half a unit long`);
    }
    for (const scale of [1, 4]) rules.strandPoints(plan.lanes, routes, scale).forEach((strand, i) => {
      const turn = biggestTurn(evenly(strand, 0.5));
      assert.ok(turn < 10, `${routes[i]!.from}->${routes[i]!.to}'s strand at scale ${scale} ${where} turns ${turn.toFixed(1)} degrees between steps half a unit long`);
    });
  }
});

test('4.48 a junction of three lanes squares its through pair and its third: lit as a triangle, the two arms of the through pair leave the junction 180 degrees apart and the third leaves at a right angle to both, whichever arm is the third', () => {
  const triangles = [[-0.2, 0.5, 0], [-0.3, 0.5, 0.1], [-1, 0.5, 0], [-0.3, 0.3, 0], [-0.5, 0.5, 0], [-0.7, 0.3, 0.1], [-1, 0.5, 0.1]] as const;
  const thirds = new Set<string>();
  for (const [west, lean, tilt] of triangles) {
    const where = `(a at 0.45 tilted ${tilt}, b and c at ${west} leaning ${lean})`;
    const { plan, routes } = ownLanes({ a: leaning(0.45, tilt), b: leaning(west, lean), c: leaning(west, -lean) }, [{ from: 'b1', to: 'a1' }, { from: 'c1', to: 'a1' }, { from: 'b1', to: 'c1' }]);
    assert.equal(routes.length, 3, `all three lanes are lit ${where}`);
    const [ba, ca, bc] = routes.map(route => new Set(route.stretches.filter((id): id is string => id !== undefined)));
    const arms = { trunk: [...ba!].filter(id => ca!.has(id) && !bc!.has(id)), b: [...ba!].filter(id => bc!.has(id) && !ca!.has(id)), c: [...ca!].filter(id => bc!.has(id) && !ba!.has(id)) };
    assert.deepEqual(Object.values(arms).map(ids => ids.length), [1, 1, 1], `the three lanes meet at one junction of three stretches ${where}`);
    const stretch = (id: string) => plan.lanes.segments.find(segment => segment.id === id)!;
    const [trunk, b, c] = [arms.trunk[0]!, arms.b[0]!, arms.c[0]!].map(stretch) as [ReturnType<typeof stretch>, ReturnType<typeof stretch>, ReturnType<typeof stretch>];
    const ends = (segment: typeof trunk) => [segment.points[0]!, segment.points.at(-1)!];
    let junction: Vector3[] = [], gap = Infinity;
    for (const at of ends(trunk)) for (const toB of ends(b)) for (const toC of ends(c)) {
      const apart = at.distanceTo(toB) + at.distanceTo(toC);
      if (apart < gap) { gap = apart; junction = [at, toB, toC]; }
    }
    assert.ok(gap < 1e-6, `the three stretches meet at one point ${where}`);
    const leaves = (segment: typeof trunk, at: Vector3) => {
      const points = at.distanceTo(segment.points[0]!) < at.distanceTo(segment.points.at(-1)!) ? segment.points : [...segment.points].reverse();
      let k = 1, walked = 0;
      while (k < points.length - 1 && walked < 3) { walked += points[k]!.distanceTo(points[k - 1]!); k++; }
      return points[k]!.clone().sub(points[0]!).normalize();
    };
    const headings = [leaves(trunk, junction[0]!), leaves(b, junction[1]!), leaves(c, junction[2]!)];
    const between = (x: number, y: number) => Math.acos(Math.min(1, Math.max(-1, headings[x]!.dot(headings[y]!)))) * 180 / Math.PI;
    const opposed = [[1, 2, 0], [0, 2, 1], [0, 1, 2]].find(([x, y]) => between(x!, y!) > 170);
    assert.ok(opposed, `two of the three arms leave 180 degrees apart ${where} (trunk-b ${between(0, 1).toFixed(0)}, trunk-c ${between(0, 2).toFixed(0)}, b-c ${between(1, 2).toFixed(0)})`);
    thirds.add(['trunk', 'b', 'c'][opposed![2]!]!);
    const [x, y, third] = opposed as number[];
    assert.ok(Math.abs(between(x!, y!) - 180) < 5, `the through pair is straight ${where} (${between(x!, y!).toFixed(1)} degrees)`);
    for (const arm of [x!, y!]) assert.ok(Math.abs(between(arm, third!) - 90) < 5, `the third meets the through pair at a right angle ${where} (${between(arm, third!).toFixed(1)} degrees)`);
  }
  assert.deepEqual([...thirds].sort(), ['b', 'c', 'trunk'], 'each of the three arms is the third in one of the triangles');
});

test('4.48 a lane route comes onto its dock without a kink: the last 8 units at each end turn at most 10 degrees between steps half a unit long and never move away from the dock', () => {
  const scenes = [[0.22, 0.02], [0.22, 0.05], [0.23, 0.05], [0.25, 0.05]] as const;
  for (const [sep, lean] of scenes) {
    const { routes } = ownLanes({ a: leaning(sep / 2, lean), b: leaning(-sep / 2, -lean) }, [{ from: 'b1', to: 'a1' }]);
    const [route] = routes;
    assert.ok(route && route.length > 16, `a lane longer than its two approaches (sep ${sep}, lean ${lean})`);
    for (const [end, points] of [['start', route.points], ['end', [...route.points].reverse()]] as const) {
      const near = evenly(points, 0.5).filter((_, i) => i * 0.5 <= 8), dock = points[0]!;
      const turn = biggestTurn(near);
      assert.ok(turn < 10, `the ${end} of the lane (sep ${sep}, lean ${lean}) turns ${turn.toFixed(1)} degrees within 8 units of its dock`);
      near.slice(1).forEach((p, i) => assert.ok(p.distanceTo(dock) >= near[i]!.distanceTo(dock) - 1e-6, `the ${end} of the lane (sep ${sep}, lean ${lean}) moves away from its dock at ${((i + 1) * 0.5).toFixed(1)} units`));
    }
  }
});

test('4.48 a lane comes onto its dock without a kink however the pair of islands lies on the globe: turned about their middle, the last 8 units at each end turn at most 10 degrees', () => {
  const middle = new Vector3(0, 0, 1);
  for (const [sep, lean] of [[0.22, 0.02], [0.25, 0.05], [0.4, 0.05]] as const) for (const turn of [0.5, 1, 2, 3, 4, 5]) {
    const at = (angle: number, tilt: number) => { const v = leaning(angle, tilt), { x, y, z } = new Vector3(v.x, v.y, v.z).applyAxisAngle(middle, turn); return { x, y, z }; };
    const { routes: [route] } = ownLanes({ a: at(sep / 2, lean), b: at(-sep / 2, -lean) }, [{ from: 'b1', to: 'a1' }]);
    assert.ok(route && route.length > 16, `a lane longer than its two approaches (sep ${sep}, lean ${lean}, turned ${turn})`);
    for (const [end, points] of [['start', route.points], ['end', [...route.points].reverse()]] as const) {
      const bend = biggestTurn(evenly(points, 0.5).filter((_, i) => i * 0.5 <= 8));
      assert.ok(bend < 10, `the ${end} of the lane (sep ${sep}, lean ${lean}, turned ${turn}) turns ${bend.toFixed(1)} degrees within 8 units of its dock`);
    }
  }
});

test('4.48 a stretch too short for a curve of its own still leaves along a heading it is given at one end only, and keeps both its ends', () => {
  const line = Array.from({ length: 13 }, (_, i) => ({ x: i * 0.8, y: 0 }));
  const first = (curve: readonly { x: number; y: number }[]) => Math.atan2(curve[1]!.y - curve[0]!.y, curve[1]!.x - curve[0]!.x) * 180 / Math.PI;
  const last = (curve: readonly { x: number; y: number }[]) => Math.atan2(curve.at(-1)!.y - curve.at(-2)!.y, curve.at(-1)!.x - curve.at(-2)!.x) * 180 / Math.PI;
  const leaves = gentleCurve(line, 24, 0.8, { start: { x: 0, y: 1 } });
  assert.deepEqual([leaves[0], leaves.at(-1)], [line[0], line.at(-1)], 'both ends kept');
  assert.ok(Math.abs(first(leaves) - 90) < 20, `it leaves along its start heading (${first(leaves).toFixed(0)} degrees, not 90)`);
  const arrives = gentleCurve(line, 24, 0.8, { end: { x: 0, y: -1 } });
  assert.deepEqual([arrives[0], arrives.at(-1)], [line[0], line.at(-1)], 'both ends kept');
  assert.ok(Math.abs(Math.abs(last(arrives)) - 90) < 20 && last(arrives) < 0, `it arrives along its end heading (${last(arrives).toFixed(0)} degrees, not -90)`);
});

const shortStretchEnds = (routes: ReturnType<typeof laneRoutes>) => routes.flatMap(route => {
  const walk = [0];
  route.points.slice(1).forEach((p, i) => walk.push(walk[i]! + p.distanceTo(route.points[i]!)));
  const runs: { id: string; from: number; to: number }[] = [];
  route.stretches.forEach((id, i) => {
    const last = runs.at(-1);
    if (last && last.id === id) last.to = walk[i]!;
    else runs.push({ id: id!, from: last ? last.to : 0, to: walk[i]! });
  });
  const steps = evenly(route.points, 0.5).map((p, i, all) => (i ? p.clone().sub(all[i - 1]!).normalize() : null)).slice(1) as Vector3[];
  const between = (a: Vector3, b: Vector3) => Math.acos(Math.min(1, a.dot(b))) * 180 / Math.PI;
  return runs.filter(run => run.to - run.from < 16).flatMap(run => [run.from, run.to].map(at => {
    const inside = steps.map((_, i) => i).filter(i => i * 0.5 >= at - 8 && i * 0.5 <= at + 8);
    const half = inside.slice(1).map(i => between(steps[i]!, steps[i - 1]!));
    const four = inside.filter(i => i + 8 < steps.length).map(i => between(steps[i]!, steps[i + 8]!));
    return {
      name: `${route.from}->${route.to} stretch ${run.id} (${(run.to - run.from).toFixed(1)} units) at ${at.toFixed(1)}`,
      dock: run.from === 0 || run.to === walk.at(-1), length: run.to - run.from,
      half: Math.max(0, ...half), four: Math.max(0, ...four),
    };
  }));
});
const crowded = (islands: readonly (readonly [string, number, number, number])[], links: readonly string[]) => {
  const pairs = links.map(link => { const [from, to] = link.split('>'); return { from: from!, to: to! }; });
  const fourTrees = (story: string): Island => ({ ...island(story, []), trees: Array.from({ length: 4 }, (_, i) => ({ capability: `${story}${i + 1}`, form: 'green' as const, status: 'healthy' as const, contracts: 1, x: i % 3, z: Math.floor(i / 3), scale: 1, turn: 0 })) });
  const plan = buildPlanetPathways({ islands: islands.map(([story]) => fourTrees(story)), links: pairs }, new Map(islands.map(([story, x, y, z]) => [story, { x, y, z }])), R);
  return { plan, routes: laneRoutes(plan.lanes, pairs.map(link => ({ ...link, dir: 'down' as const }))) };
};
const expectGentle = (scenes: readonly (readonly [readonly (readonly [string, number, number, number])[], readonly string[]])[], dock: boolean) => {
  const bends: string[] = [];
  let measured = 0;
  scenes.forEach(([islands, links], scene) => {
    const { plan, routes } = crowded(islands, links);
    assert.ok(islands.every(([story]) => plan.plates.has(story)), `every island of scene ${scene} is laid`);
    const ends = shortStretchEnds(routes).filter(end => end.dock === dock);
    assert.ok(ends.length > 0, `scene ${scene} leaves a stretch under 16 units ${dock ? 'into a dock' : 'between two junctions'}`);
    for (const end of ends) {
      measured++;
      assert.ok(end.half < 150, `${end.name} in scene ${scene} is a U-turn, which the contract leaves out`);
      if (end.half > 10) bends.push(`${end.name} in scene ${scene} turns ${end.half.toFixed(1)} degrees in one half-unit step`);
      if (end.four > 30) bends.push(`${end.name} in scene ${scene} turns ${end.four.toFixed(1)} degrees over 4 units`);
    }
  });
  assert.ok(measured > 0);
  assert.deepEqual(bends, [], 'within 8 units of a junction or dock of a stretch under 16 units, no half-unit step turns over 10 degrees and no 4 units over 30');
};

test('4.49 a stretch under 16 units from a junction into a dock bends gently: within 8 units of either end no half-unit step turns more than 10 degrees from the one before and none more than 30 degrees from the step 4 units on', () => {
  expectGentle([
    [[['a', 13.73, -64.17, 207.89], ['b', 127.23, 71.41, 161.98], ['c', 98.93, -51.46, 187.32], ['d', -105.22, -91.69, 167.47], ['e', -102.81, 18.38, 191.35]],
      ['a1>b1', 'b1>e1', 'b1>a1', 'c1>e1', 'd1>a1', 'e1>a1']],
    [[['a', 78.84, -23.43, 201.89], ['b', -32.16, 17.29, 214.92], ['c', -79.88, 101.74, 175.47], ['d', 0.14, 108.09, 189.31]],
      ['a1>b1', 'a1>d1', 'b1>a1', 'c1>a1', 'd1>c1']],
  ], true);
});

test('4.49 a stretch under 16 units between two junctions bends gently: within 8 units of either end no half-unit step turns more than 10 degrees from the one before and none more than 30 degrees from the step 4 units on', () => {
  expectGentle([
    [[['a', 69.6, -129, 161.36], ['b', -0.84, 41.66, 213.98], ['c', 123.4, -37.74, 175.7]],
      ['a1>b1', 'b1>c1', 'c1>a1']],
    [[['a', 26.28, -113.32, 184.37], ['b', -33.18, -60.26, 206.86], ['c', -86.84, -128.89, 152.87], ['d', 86.38, -55.03, 192.44]],
      ['b1>a1', 'b1>d1', 'c1>d1', 'd1>a1', 'd1>c1']],
  ], false);
});

test('4.49 where land crowds a stretch under 16 units so no wide curve keeps two units off it, the stretch still leaves and arrives along the headings it is given, keeps both its ends, stays near its routed line and off the land', () => {
  const line = Array.from({ length: 17 }, (_, i) => ({ x: i * 0.8, y: 0 }));
  const rise = 25 * Math.PI / 180, headings = { start: { x: Math.cos(rise), y: Math.sin(rise) }, end: { x: Math.cos(rise), y: -Math.sin(rise) } };
  const [x0, y0, x1, y1] = [5, 2.4, 8, 5];
  const land = { centre: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, r: Math.hypot(x1 - x0, y1 - y0) / 2,
    chartRings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x!, y: y!, local: { x: x!, z: y! } }))] };
  const coast = (p: { x: number; y: number }) => Math.hypot(Math.max(x0 - p.x, 0, p.x - x1), Math.max(y0 - p.y, 0, p.y - y1));
  const open = clearOfLand(line, new Map(), headings);
  assert.ok(Math.min(...open.filter(p => p.x > 4 && p.x < 9).map(coast)) < 2, 'the same stretch in open sea arches within two units of that land, so no wide curve keeps clear of it');
  const curve = clearOfLand(line, new Map([['c', land]]), headings);
  const degrees = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  assert.deepEqual([curve[0], curve.at(-1)], [line[0], line.at(-1)], 'both ends kept exactly');
  assert.ok(Math.abs(degrees(curve[0]!, curve[1]!) - 25) < 10, `it leaves along its start heading (${degrees(curve[0]!, curve[1]!).toFixed(0)} degrees, not 25)`);
  assert.ok(Math.abs(degrees(curve.at(-2)!, curve.at(-1)!) + 25) < 10, `it arrives along its end heading (${degrees(curve.at(-2)!, curve.at(-1)!).toFixed(0)} degrees, not -25)`);
  assert.ok(curve.every(p => coast(p) > 0), 'never on the land');
  const off = Math.max(...curve.map(p => Math.min(...line.map(q => Math.hypot(p.x - q.x, p.y - q.y)))));
  assert.ok(off > 0.5 && off < 2, `bent to its headings, never ${off.toFixed(2)} units off its routed line, well within its clearance of a coast`);
});

let storytreeMap: { plan: PlanetPathways; owner: Map<string | undefined, string>; links: readonly { from: string; to: string }[] } | undefined;
const mapAsDrawn = () => storytreeMap ??= (() => {
  const { scene: drawn, spots: placed, radius } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/storytree-map.json.gz', import.meta.url))).toString('utf8')) as { scene: ForestScene; spots: [string, { x: number; y: number; z: number }][]; radius: number };
  const owner = new Map(drawn.islands.flatMap(each => each.trees.map(tree => [tree.capability, each.title] as const)));
  return { plan: buildPlanetPathways(drawn, new Map(placed), radius), owner, links: drawn.links ?? [] };
})();
const litAround = (...titles: string[]) => {
  const { plan, owner, links } = mapAsDrawn();
  const lit = links.filter(link => titles.includes(owner.get(link.from) ?? '') || titles.includes(owner.get(link.to) ?? '')).map(link => ({ ...link, dir: 'down' as const }));
  return { plan, owner, routes: laneRoutes(plan.lanes, lit) };
};

test('4.48 on storytree\'s own map every lit lane of Context and of Plugin loader turns smoothly through the junctions of the east-west trunk: neither the route nor its strands at either lane scale turns more than 10 degrees between steps half a unit long', () => {
  const { plan, owner, routes } = litAround('Context', 'Plugin loader');
  assert.ok(routes.length >= 20, `Context and Plugin loader have their lanes lit (${routes.length})`);
  const kinks: string[] = [];
  const check = (what: string, points: readonly Vector3[]) => {
    const steps = evenly(points, 0.5);
    steps.slice(1).map((p, i) => p.clone().sub(steps[i]!).normalize()).forEach((step, i, all) => {
      const turn = i ? Math.acos(Math.min(1, Math.max(-1, step.dot(all[i - 1]!)))) * 180 / Math.PI : 0;
      if (turn > 10) kinks.push(`${what} turns ${turn.toFixed(0)} degrees at ${(i * 0.5 + 0.5).toFixed(1)} units, near (${steps[i + 1]!.x.toFixed(0)},${steps[i + 1]!.y.toFixed(0)})`);
    });
  };
  for (const route of routes) check(`route ${owner.get(route.from)}->${owner.get(route.to)}`, route.points);
  for (const scale of [1, 4]) rules.strandPoints(plan.lanes, routes, scale).forEach((strand, i) => check(`strand at scale ${scale} of ${owner.get(routes[i]!.from)}->${owner.get(routes[i]!.to)}`, strand));
  assert.equal(kinks.length, 0, `${kinks.length} steps turn over 10 degrees, first: ${kinks.slice(0, 6).join('; ')}`);
});

test('4.49 on storytree\'s own map the short stretches at the docks of Context and Plugin loader bend gently: within 8 units of the dock no half-unit step turns more than 10 degrees from the one before and none more than 30 degrees from the step 4 units on', () => {
  const { owner, routes } = litAround('Context', 'Plugin loader');
  const named = (name: string) => name.replace(/(?:top:\w+:)?capability_\w+/g, id => owner.get(id) ?? id);
  const ends = shortStretchEnds(routes).filter(end => end.dock);
  assert.ok(ends.length >= 3, `a stretch under 16 units meets a dock (${ends.length})`);
  const bends = ends.flatMap(end => [
    ...end.half > 10 ? [`${named(end.name)} turns ${end.half.toFixed(1)} degrees in one half-unit step`] : [],
    ...end.four > 30 ? [`${named(end.name)} turns ${end.four.toFixed(1)} degrees over 4 units`] : [],
  ]);
  assert.equal(bends.length, 0, `${bends.length} bends: ${bends.join('; ')}`);
});

test('4.51 on storytree\'s own map at rest, at each junction of three stretches the two carrying the most linked story pairs run straight through: within 8 units either side no half-unit step turns more than 10 degrees', () => {
  const { plan } = mapAsDrawn();
  const stretches = restLanes(plan.lanes);
  const junctions: { at: Vector3; arms: { stretch: (typeof stretches)[number]; out: Vector3[] }[] }[] = [];
  for (const stretch of stretches) for (const end of [0, stretch.points.length - 1]) {
    const at = stretch.points[end]!;
    const out = end === 0 ? stretch.points : [...stretch.points].reverse();
    const junction = junctions.find(j => j.at.distanceTo(at) < 1e-6);
    if (junction) junction.arms.push({ stretch, out });
    else junctions.push({ at, arms: [{ stretch, out }] });
  }
  const within = (out: readonly Vector3[], reach: number) => {
    const kept = [out[0]!];
    let walked = 0;
    for (let i = 1; i < out.length && walked < reach; i++) {
      const step = out[i]!.distanceTo(out[i - 1]!);
      kept.push(walked + step <= reach ? out[i]! : out[i - 1]!.clone().lerp(out[i]!, (reach - walked) / step));
      walked += step;
    }
    return kept;
  };
  const kinks: string[] = [];
  let measured = 0;
  for (const { at, arms } of junctions.filter(j => j.arms.length === 3)) {
    const [first, second, third] = [...arms].sort((a, b) => b.stretch.pairs - a.stretch.pairs);
    if (!(second!.stretch.pairs > third!.stretch.pairs)) continue;
    measured++;
    const chain = [...within(first!.out, 8).reverse(), ...within(second!.out, 8).slice(1)];
    const even = evenly(chain, 0.5);
    const steps = even.slice(1).map((p, i) => p.clone().sub(even[i]!).normalize());
    steps.slice(1).forEach((step, i) => {
      const turn = Math.acos(Math.min(1, Math.max(-1, step.dot(steps[i]!)))) * 180 / Math.PI;
      if (turn > 10) kinks.push(`junction (${at.x.toFixed(1)},${at.y.toFixed(1)}) with ${arms.map(a => a.stretch.pairs).join(',')} pairs turns ${turn.toFixed(0)} degrees between its heaviest two`);
    });
  }
  assert.ok(measured >= 20, `the map has junctions of three stretches whose second heaviest outweighs the third (${measured})`);
  assert.deepEqual(kinks, [], 'the two heaviest stretches of a junction run straight through it');
});
