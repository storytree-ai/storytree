import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { forestScene, selectionLanes, sheetPlaces, storyNodes } from '@storytree/forest';
import { workStates } from '@storytree/arc-surface';
import { sheetLayout } from './sheet-navigation.js';
import { drawnScene } from './drawn-scene.js';
import { territories, territoryAt } from '@storytree/forest/territories';
import type { InstanceDescriptor } from '@storytree/forest-world';
import { buildPlanetPathways, growthPlan, islandCoastReach, linkKey, planetPathwayDrawing, clipToCoast, plateTransform, rimLoops, routeTrails, SHIPPED_COAST } from '@storytree/forest-world/geometry';
import { SHEET_RADIUS, sheetSpot } from '@storytree/forest-world/planet';
import { fc, propertyCheck } from '@storytree/property-checks';

const health = { reported: { state: 'not-checked' as const }, verified: { state: 'not-checked' as const } };
const capability = (id: string, dependsOn: string[]) => ({ id, title: id, dependsOn, proposed: true, status: "proposed" as const, contracts: [], health });
const tree = { arcs: [], stories: [
  { id: 'a', title: 'A', health, capabilities: [capability('a1', []), capability('a2', ['a1'])] },
  { id: 'b', title: 'B', health, capabilities: [capability('b1', ['a1']), capability('b2', ['b1', 'a2'])] },
  { id: 'c', title: 'C', health, capabilities: [capability('c1', ['a1', 'b2']), capability('c2', ['c1'])] },
] };
const built = forestScene(tree, [], workStates([]));
const scene = drawnScene(built);
const { spots, radius: RADIUS } = sheetLayout(built, new Map(storyNodes(tree, []).map(({ id, place }) => [id, place])));
const owner = new Map(tree.stories.flatMap(s => s.capabilities.map(c => [c.id, s.id])));
const links = tree.stories.flatMap(s => s.capabilities.flatMap(c => c.dependsOn.filter(to => owner.get(to) !== s.id).map(to => `${c.id}->${to}`))).sort();

test('3.6 every recorded builds-on link between stories has one continuous lane chain, with shared trunks routed once', () => {
  const plan = buildPlanetPathways(scene, spots, RADIUS);
  assert.deepEqual(plan.lanes.edges.map(e => `${e.from}->${e.to}`).sort(), links);
  const segments = new Map(plan.lanes.segments.map(s => [s.id, s]));
  assert.equal(segments.size, plan.lanes.segments.length, 'a shared segment is drawn once');
  const users = new Map<string, Set<string>>();
  for (const edge of plan.lanes.edges) {
    assert.ok(edge.segments.length, 'no empty trail stands for a link');
    let end: Vector3 | undefined;
    for (const ref of edge.segments) {
      const segment = segments.get(ref.id)!;
      assert.ok(segment && segment.points.length >= 2, 'every chain ref is drawable');
      const points = ref.reversed ? [...segment.points].reverse() : segment.points;
      if (end) assert.ok(end.distanceTo(points[0]!) < 0.05, 'the chain has no break at a junction or shore');
      end = points.at(-1)!;
      const set = users.get(ref.id) ?? new Set<string>();
      set.add(`${edge.from}->${edge.to}`); users.set(ref.id, set);
    }
  }
  for (const segment of plan.lanes.segments) {
    assert.deepEqual([...segment.links].sort(), [...users.get(segment.id)!].sort(), 'no invented or orphan trail');
  }
  assert.ok(plan.lanes.segments.some(s => s.links.length > 1), 'the cost-grid still merges lanes');
  assert.equal(buildPlanetPathways(drawnScene(forestScene({ arcs: [], stories: [] }, [], workStates([]))), new Map(), RADIUS).lanes.edges.length, 0);
});

test('3.7 cross-story chains land at both actual clipped shores', () => {
  const plan = buildPlanetPathways(scene, spots, RADIUS);
  for (const edge of plan.lanes.edges) {
    const key = `${edge.from}->${edge.to}`;
    const docks = plan.lanes.docks.filter(d => d.links.includes(key));
    assert.deepEqual(docks.map(d => d.story).sort(), [owner.get(edge.from), owner.get(edge.to)].sort());
    for (const dock of docks) {
      const plate = plan.plates.get(dock.story)!;
      const cells = clipToCoast(plate.descriptors.filter((d): d is InstanceDescriptor => d.kind === 'cell-ground'), SHIPPED_COAST);
      const rings = rimLoops(cells.map(c => c.points!));
      let distance = Infinity;
      for (const ring of rings) for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
        const dx = b.x-a.x, dz = b.z-a.z;
        const t = Math.max(0, Math.min(1, ((dock.local.x-a.x)*dx+(dock.local.z-a.z)*dz)/(dx*dx+dz*dz)));
        distance = Math.min(distance, Math.hypot(dock.local.x-a.x-t*dx, dock.local.z-a.z-t*dz));
      }
      assert.ok(distance < 1e-7, `dock on ${dock.story} is on the coast, not the enclosing disc`);
      const transform = plateTransform(spots.get(dock.story)!, RADIUS);
      const local = dock.point.clone().sub(new Vector3(...transform.position)).applyQuaternion(transform.quaternion.clone().invert());
      assert.ok(Math.hypot(local.x-dock.local.x, local.z-dock.local.z) < 1e-7);
      const cross = plan.lanes.segments.filter(s => s.links.includes(key));
      assert.ok(cross.some(s => [s.points[0]!, s.points.at(-1)!].some(p => p.distanceTo(dock.point) < 1e-7)));
    }
  }
});

test('3.6 routing failure is visible while every island and its failing trees still draw', async () => {
  const { planetPathwayDrawing } = await import('@storytree/forest-world/geometry');
  const broken = { ...scene, links: [{ from: 'a1', to: 'missing-capability' }],
    islands: scene.islands.map(island => ({ ...island, trees: island.trees.map(t => ({ ...t, form: 'dead' as const })) })) };
  const drawing = planetPathwayDrawing(broken, spots, RADIUS);
  assert.match(drawing.issue ?? '', /missing-capability/);
  assert.deepEqual([...drawing.plan.plates.keys()], tree.stories.map(s => s.id));
  assert.ok([...drawing.plan.plates.values()].every(plate => plate.descriptors.some(d => d.kind === 'cell-ground')));
  assert.equal(drawing.plan.lanes.edges.length, 0, 'the failure must not invent a completed trail');
});

test('3.6 a change on one island routes nothing again (ADR-0836 D1)', () => {
  const routed: string[] = [];
  const route: typeof routeTrails = (...args) => { routed.push(args[2]); return routeTrails(...args); };
  const before = buildPlanetPathways(scene, spots, RADIUS, route);
  const healthy = { ...tree, stories: tree.stories.map(s => s.id !== 'c' ? s : { ...s, capabilities: s.capabilities.map(c => c.id !== 'c2' ? c : { ...c, proposed: false, status: 'healthy' as const }) }) };
  const changed = drawnScene(forestScene(healthy, [], workStates([])));
  const next = { ...changed, islands: changed.islands.map(island => scene.islands.find(old => old.key === island.key) ?? island) };
  assert.notEqual(next.islands[2], scene.islands[2], 'island c changed');
  routed.length = 0;
  const after = buildPlanetPathways(next, spots, RADIUS, route);
  assert.deepEqual(routed, []);
  assert.deepEqual(after.lanes.edges, before.lanes.edges, 'the same pathways are drawn');
});

test('3.6 the lanes are the survey\'s derived capability edges with the recorded dependsOn, each saying whether it is type-only (ADR-0991 D1, D3)', () => {
  const edge = (story: string, from: string | undefined, to: string | undefined, typeOnly: boolean) =>
    ({ story, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }), typeOnly, files: [] });
  const survey = {
    b: { files: [], imports: [], edges: [edge('a', 'b1', 'a1', true), edge('a', 'b1', 'a2', true)] },
    c: { files: [], imports: [], edges: [edge('a', 'c1', undefined, false)] },
  };
  const small = { arcs: [], stories: [
    { id: 'a', title: 'A', health, capabilities: [capability('a1', []), capability('a2', [])] },
    { id: 'b', title: 'B', health, capabilities: [capability('b1', ['a1'])] },
    { id: 'c', title: 'C', health, capabilities: [capability('c1', [])] },
  ] };
  const derived = forestScene(small, [], workStates([]), survey);
  assert.deepEqual([...derived.links!].sort((m, n) => `${m.from}${m.to}`.localeCompare(`${n.from}${n.to}`)), [
    { from: 'b1', to: 'a1' },
    { from: 'b1', to: 'a2', typeOnly: true },
  ], 'a recorded link is drawn by value; the code\'s types alone are type-only; an edge with no capability end has no lane');
  assert.equal('rowLinks' in derived, false, 'nothing else is handed on to draw');
  assert.deepEqual(forestScene(small, [], workStates([])).links, [{ from: 'b1', to: 'a1' }], 'with no survey the recorded links stand');
});

test('3.43 a built story whose package depends on an imported story\'s has a lane from its island to the imported island as a whole, lit when either is selected', () => {
  const mapped = { id: 'old', title: 'old', health, capabilities: [], mapped: { from: '/code/shop', package: 'packages/old', folders: ['packages/old'] } };
  const built = { id: 'new', title: 'new', health, capabilities: [capability('n1', [])] };
  const other = { id: 'b', title: 'b', health, capabilities: [capability('b1', [])] };
  const survey = { new: { files: [], imports: [], dependsOn: ['old', 'b'] }, old: { files: [], imports: [], dependsOn: [], mapped: { folder: '/code/shop' } } };
  const scene = forestScene({ arcs: [], stories: [mapped, built, other] }, [], workStates([]), survey);
  assert.deepEqual(scene.links, [{ from: 'new', to: 'old' }], 'one lane, island to island; a built-to-built package dependency draws none');
  assert.deepEqual(selectionLanes(scene, 'new'), [{ from: 'new', to: 'old', dir: 'up' }]);
  assert.deepEqual(selectionLanes(scene, 'old'), [{ from: 'new', to: 'old', dir: 'down' }]);
});

test('3.6 every recorded builds-on link to a capability drawn inside a group has its lane chain, and nothing is left out', () => {
  const nested = { arcs: [], stories: [
    { id: 'lib', title: 'lib', health, capabilities: [capability('G', []), { ...capability('G1', []), parent: 'G' }] },
    { id: 'app', title: 'app', health, capabilities: [capability('p1', ['G1'])] },
  ] };
  const drawn = forestScene(nested, [], workStates([]));
  const layout = sheetLayout(drawn, new Map(storyNodes(nested, []).map(({ id, place }) => [id, place])));
  const drawing = planetPathwayDrawing(drawnScene(drawn), layout.spots, layout.radius);
  assert.equal(drawing.issue, undefined);
  assert.deepEqual(drawing.plan.lanes.edges.map(e => `${e.from}->${e.to}`), ['p1->top:lib:G']);
});

const plannedStories = fc.record({
  stories: fc.tuple(
    fc.array(fc.nat(), { minLength: 1, maxLength: 2 }).map(picks => [undefined, ...picks]),
    fc.array(fc.option(fc.nat(), { nil: undefined }), { minLength: 1, maxLength: 2 }),
  ),
  anchor: fc.record({ mine: fc.nat(), other: fc.nat(), reversed: fc.boolean() }),
  links: fc.array(fc.record({ from: fc.nat(), to: fc.nat() }), { maxLength: 2 }),
}).map(({ stories, anchor, links: more }) => {
  const other = stories[0].length + anchor.other % stories[1].length;
  const mine = anchor.mine % stories[0].length;
  const links = [anchor.reversed ? { from: other, to: mine } : { from: mine, to: other }, ...more];
  const ids: string[][] = stories.map((parents, s) => parents.map((_, c) => `s${s}c${c}`));
  const parentOf = new Map<string, string | undefined>(stories.flatMap((parents, s) => parents.map((pick, c): [string, string | undefined] => [`s${s}c${c}`, pick === undefined || c === 0 ? undefined : `s${s}c${pick % c}`])));
  const all = ids.flat();
  const deps = new Map<string, string[]>();
  for (const { from, to } of links) {
    const [a, b] = [all[from % all.length]!, all[to % all.length]!];
    if (a !== b) deps.set(a, [...deps.get(a) ?? [], b]);
  }
  const rootOf = (id: string): string => { const up = parentOf.get(id); return up === undefined ? id : rootOf(up); };
  const storyOfCapability = new Map(ids.flatMap((own, s) => own.map(id => [id, `s${s}`] as const)));
  const grouped = new Set(all.flatMap(id => parentOf.get(id) === undefined ? [] : [rootOf(id)]));
  const ownerOf = new Map<string, string>([
    ...storyOfCapability,
    ...[...grouped].map(root => [`top:${storyOfCapability.get(root)}:${root}`, storyOfCapability.get(root)!] as const),
    ...ids.map((_, s) => [`s${s}`, `s${s}`] as const),
  ]);
  const planned = { arcs: [], stories: ids.map((own, s) => ({ id: `s${s}`, title: `s${s}`, health, capabilities: own.map(id => ({ ...capability(id, deps.get(id) ?? []), ...(parentOf.get(id) === undefined ? {} : { parent: parentOf.get(id)! }) })) })) };
  return { planned, ownerOf };
});

test('3.6 · every builds-on link between two islands, its ends nested in a group at any depth included, keeps its lane chain, its selection lanes and its growth road (escape_f5c2158b0896)', async (t) => {
  await propertyCheck(t, { why: { pattern: 'escape_f5c2158b0896' }, runs: 2 }, fc.property(plannedStories, ({ planned, ownerOf }) => {
    const drawn = drawnScene(forestScene(planned, [], workStates([])));
    const crossing = (drawn.links ?? []).filter(link => {
      assert.ok(ownerOf.has(link.from) && ownerOf.has(link.to), `the scene's link ${link.from}->${link.to} names an end the plan knows`);
      return ownerOf.get(link.from) !== ownerOf.get(link.to);
    });
    const places = new Map(storyNodes(planned, []).map(({ id, place }) => [id, place]));
    const { at } = sheetPlaces(drawn.islands.map(island => ({ story: island.story, place: places.get(island.story)!, reach: islandCoastReach(island) })));
    const drawing = planetPathwayDrawing(drawn, new Map([...at].map(([story, point]) => [story, sheetSpot(point)])), SHEET_RADIUS);
    assert.equal(drawing.issue, undefined, 'no link is left out');
    const lanes = new Set(drawing.plan.lanes.edges.map(edge => `${edge.from}->${edge.to}`));
    const roads = growthPlan([{ scene: drawn }]).roads;
    for (const link of crossing) {
      const key = linkKey(link);
      assert.ok(lanes.has(key), `${key} has its lane edge`);
      assert.ok(roads.has(key), `${key} has its growth road`);
      assert.ok(selectionLanes(drawn, ownerOf.get(link.from)).some(lane => linkKey(lane) === key && lane.dir === 'up'), `${key} lights from ${ownerOf.get(link.from)}`);
      assert.ok(selectionLanes(drawn, ownerOf.get(link.to)).some(lane => linkKey(lane) === key && lane.dir === 'down'), `${key} lights from ${ownerOf.get(link.to)}`);
    }
  }));
});
