import { islandOwn, type ForestScene, type Island } from '../scene.js';
import { Quaternion, Vector3 } from 'three';
import { clipToCoast, rimLoops, SHIPPED_COAST, type CoastPoint } from '../coast-clip.js';
import { routeTrails, type TrailEdgeIn, type TrailEdgeOut, type TrailIsland, type TrailNetwork, type TrailSegment, type TrailTuning } from '../core/routing.js';
import { forestDescriptors } from '../forest-ground/forest-ground.js';
import type { Descriptor3D, InstanceDescriptor } from '../descriptors.js';
import { onIslandSurface } from './island-surface.js';
import { plateTransform, type PlanetSpot } from './planet.js';
import { SEA_LANE_CAP } from './lanes.js';

export interface PlanetPathwayPlate {
  descriptors: Descriptor3D[];
  coast: CoastPoint[][];
}

export interface PlanetLaneSegment {
  id: string;
  points: Vector3[];
  links: string[];
  typeOnlyLinks?: number;
  unrouted?: number;
}

export interface PlanetLanes {
  segments: PlanetLaneSegment[];
  edges: (TrailEdgeOut & { typeOnly?: true; islands: readonly [string, string] })[];
  docks: { story: string; point: Vector3; local: CoastPoint; links: string[] }[];
}

export interface PlanetPathways {
  plates: Map<string, PlanetPathwayPlate>;
  lanes: PlanetLanes;
}

interface Point { x: number; y: number }
interface ChartPoint extends Point { local: CoastPoint }
interface PreparedGround {
  descriptors: Descriptor3D[];
  rings: CoastPoint[][];
  plate: PlanetPathwayPlate;
}
interface Ground extends PreparedGround {
  id: string;
  transform: ReturnType<typeof plateTransform>;
  surface: ReturnType<typeof onIslandSurface>;
  at: Vector3;
  chartRings: ChartPoint[][];
  centre: Point;
  r: number;
}
interface Link extends TrailEdgeIn { source: string; target: string; typeOnly?: true }

export interface CrossRouting {
  islands: TrailIsland[];
  lanes: { edges: TrailEdgeIn[]; seed: string; tuning: Partial<TrailTuning> };
}

export interface PlanetNetworks { lanes: TrailNetwork }

export function routePlanet(routing: CrossRouting, route: typeof routeTrails = routeTrails): PlanetNetworks {
  return { lanes: route(routing.islands, routing.lanes.edges, routing.lanes.seed, routing.lanes.tuning) };
}
interface Dock { story: string; local: CoastPoint; point: Vector3; links: Set<string> }

const preparedGrounds = new WeakMap<Island, PreparedGround>();
let crossRoutes: { key: string; routing: CrossRouting; network: PlanetNetworks } | undefined;
const SHIFT_TOLERANCE = 0.01;

function keptNetwork(key: string, routing: CrossRouting): PlanetNetworks | undefined {
  if (crossRoutes === undefined) return undefined;
  if (crossRoutes.key === key) return crossRoutes.network;
  const shift = chartShift(crossRoutes.routing, routing);
  if (shift === undefined) return undefined;
  const network = { lanes: shiftedNetwork(crossRoutes.network.lanes, shift) };
  crossRoutes = { key, routing, network };
  return network;
}

function chartShift(was: CrossRouting, now: CrossRouting): Point | undefined {
  if (JSON.stringify(was.lanes) !== JSON.stringify(now.lanes)) return undefined;
  if (was.islands.length !== now.islands.length || was.islands.length === 0) return undefined;
  const shift = { x: now.islands[0]!.x - was.islands[0]!.x, y: now.islands[0]!.y - was.islands[0]!.y };
  const moved = (a: Point, b: Point) => Math.abs(b.x - a.x - shift.x) <= SHIFT_TOLERANCE && Math.abs(b.y - a.y - shift.y) <= SHIFT_TOLERANCE;
  return was.islands.every((a, i) => {
    const b = now.islands[i]!, rings = a.outline ?? [], to = b.outline ?? [];
    return a.id === b.id && Math.abs(a.r - b.r) <= SHIFT_TOLERANCE && moved(a, b) && rings.length === to.length
      && rings.every((ring, j) => ring.length === to[j]!.length && ring.every((point, k) => moved(point, to[j]![k]!)));
  }) ? shift : undefined;
}

function shiftedNetwork(network: TrailNetwork, shift: Point): TrailNetwork {
  const along = <P extends Point>(p: P): P => ({ ...p, x: p.x + shift.x, y: p.y + shift.y });
  return {
    ...network,
    segments: network.segments.map(segment => {
      let i = 0;
      const d = segment.d.replace(/-?\d+(?:\.\d+)?/g, n => String(Math.round((Number(n) + (i++ % 2 === 0 ? shift.x : shift.y)) * 100) / 100));
      return { ...segment, d, points: segment.points.map(along) };
    }),
    caves: network.caves.map(along),
  };
}

function prepareGround(island: Island): PreparedGround {
  const old = preparedGrounds.get(island);
  if (old) return old;
  const descriptors = forestDescriptors({ islands: [{ ...island, x: 0, z: 0 }] });
  const cells = clipToCoast(descriptors.filter((d): d is InstanceDescriptor => d.kind === 'cell-ground' && d.points !== undefined), SHIPPED_COAST);
  const rings = rimLoops(cells.map(c => c.points!));
  const prepared = { descriptors, rings, plate: { descriptors, coast: rings } };
  preparedGrounds.set(island, prepared);
  return prepared;
}

export function islandCoastReach(island: Island): number {
  return Math.max(0, ...prepareGround(island).rings.flat().map(point => Math.hypot(point.x, point.z)));
}

export function islandCoast(island: Island): readonly (readonly CoastPoint[])[] {
  return prepareGround(island).rings;
}

const keyOf = (edge: TrailEdgeIn) => JSON.stringify([edge.from, edge.to]);
const displayKey = (edge: TrailEdgeIn) => `${edge.from}->${edge.to}`;
const refPrefix = (prefix: string, edge: TrailEdgeOut) => edge.segments.map(ref => ({ ...ref, id: prefix + ref.id }));

function spline(segment: TrailSegment): Point[] {
  const values = segment.d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (values.length < 2) throw new Error(`No curve for trail ${segment.id}`);
  const out: Point[] = [{ x: values[0]!, y: values[1]! }];
  let a = out[0]!;
  for (let i = 2; i < values.length; i += 6) {
    const b = { x: values[i]!, y: values[i + 1]! };
    const c = { x: values[i + 2]!, y: values[i + 3]! };
    const d = { x: values[i + 4]!, y: values[i + 5]! };
    const steps = Math.max(8, Math.ceil((Math.hypot(b.x - a.x, b.y - a.y)
      + Math.hypot(c.x - b.x, c.y - b.y) + Math.hypot(d.x - c.x, d.y - c.y)) / 0.8));
    for (let j = 1; j <= steps; j++) {
      const t = j / steps, u = 1 - t;
      out.push({ x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
        y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y });
    }
    a = d;
  }
  out[0] = { ...segment.points[0]! };
  out[out.length - 1] = { ...segment.points.at(-1)! };
  return out;
}

function nearest(p: Point, rings: readonly (readonly ChartPoint[])[]): ChartPoint {
  let best: ChartPoint | undefined;
  let distance = Infinity;
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
    const q = { x: a.x + t * dx, y: a.y + t * dy,
      local: { x: a.local.x + t * (b.local.x - a.local.x), z: a.local.z + t * (b.local.z - a.local.z) } };
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d < distance) { best = q; distance = d; }
  }
  if (!best) throw new Error('A pathway cannot dock on an island without a coast');
  return best;
}

function onGround(g: Ground, p: CoastPoint): Vector3 {
  return g.surface(p).applyQuaternion(g.transform.quaternion).add(g.at);
}

const LANE_CLEARANCE = 3 + SEA_LANE_CAP / 2;

const CHART_STEP = 0.8;

const LANE_LIFT = 1.02;

const MAX_LANE_STEP = 1;

function alongTheGlobe(points: readonly Vector3[]): Vector3[] {
  const out = [points[0]!.clone()];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const steps = Math.ceil(a.distanceTo(b) / MAX_LANE_STEP);
    const [from, to] = [a.clone().normalize(), b.clone().normalize()];
    const angle = from.angleTo(to), sin = Math.sin(angle);
    for (let j = 1; j < steps; j++) {
      const t = j / steps;
      const direction = sin < 1e-9 ? from.clone().lerp(to, t).normalize()
        : from.clone().multiplyScalar(Math.sin((1 - t) * angle) / sin).addScaledVector(to, Math.sin(t * angle) / sin);
      out.push(direction.multiplyScalar(a.length() + (b.length() - a.length()) * t));
    }
    out.push(b.clone());
  }
  return out;
}

function requireNetwork(network: TrailNetwork, what = 'pathways'): void {
  if (network.dropped.length || network.caves.length || network.segments.some(s => s.hidden)) {
    throw new Error(`Cannot draw all ${what} between islands: ${JSON.stringify({ dropped: network.dropped, caves: network.caves })}`);
  }
}

const POLES = Array.from({ length: 4000 }, (_, i) => {
  const z = 1 - (2 * i + 1) / 4000, s = Math.sqrt(1 - z * z), turn = i * Math.PI * (3 - Math.sqrt(5));
  return new Vector3(s * Math.cos(turn), s * Math.sin(turn), z);
});

function chartPole(islands: readonly { at: Vector3; reach: number }[]): Vector3 {
  if (islands.length === 0) return new Vector3(0, 0, 1);
  let best = POLES[0]!, worst = Infinity;
  for (const pole of POLES) {
    let far = 0;
    for (const island of islands) far = Math.max(far, pole.angleTo(island.at) + island.reach);
    if (far < worst) { best = pole; worst = far; }
  }
  return best;
}

function chartPathways(scene: ForestScene, spots: ReadonlyMap<string, PlanetSpot>, radius: number) {
  const pole = chartPole(scene.islands.flatMap(island => {
    const spot = spots.get(island.story);
    return spot ? [{ at: new Vector3(spot.x, spot.y, spot.z), reach: islandCoastReach(island) / radius }] : [];
  }));
  const toChart = new Quaternion().setFromUnitVectors(pole, new Vector3(0, 0, 1)), fromChart = toChart.clone().invert();
  const chart = (v: Vector3): Point => {
    const n = v.clone().normalize().applyQuaternion(toChart), angle = Math.acos(Math.max(-1, Math.min(1, n.z))), s = Math.hypot(n.x, n.y);
    if (s < 1e-10) {
      if (n.z < 0) throw new Error('A pathway cannot chart the antipode of the islands\' middle');
      return { x: 0, y: 0 };
    }
    return { x: radius * angle * n.x / s, y: radius * angle * n.y / s };
  };
  const sphere = (p: Point): Vector3 => {
    const d = Math.hypot(p.x, p.y), angle = d / radius;
    return (d < 1e-10 ? new Vector3(0, 0, 1)
      : new Vector3(Math.sin(angle) * p.x / d, Math.sin(angle) * p.y / d, Math.cos(angle))).applyQuaternion(fromChart);
  };
  const grounds = new Map<string, Ground>();
  const owners = new Map<string, string>();
  const surface = onIslandSurface(radius);
  for (const island of scene.islands) {
    const spot = spots.get(island.story);
    if (!spot) throw new Error(`No planet spot for story ${island.story}`);
    const prepared = prepareGround(island);
    const transform = plateTransform(spot, radius), at = new Vector3(...transform.position);
    const g: Ground = { ...prepared, id: island.story, transform, surface, at, chartRings: [], centre: chart(at), r: 0 };
    g.chartRings = g.rings.map(ring => ring.map(local => ({ ...chart(onGround(g, local)), local })));
    g.r = Math.max(...g.chartRings.flat().map(p => Math.hypot(p.x - g.centre.x, p.y - g.centre.y)));
    grounds.set(g.id, g);
    for (const own of islandOwn(island)) owners.set(own, g.id);
  }
  const links: Link[] = [...new Map((scene.links ?? []).map(edge => [keyOf(edge), edge])).values()].map(edge => {
    const source = owners.get(edge.from), target = owners.get(edge.to);
    if (source === undefined || target === undefined) throw new Error(`Unknown capability endpoint for pathway ${displayKey(edge)}`);
    if (edge.from === edge.to) throw new Error(`A capability pathway cannot connect to itself: ${edge.from}`);
    return { ...edge, source, target };
  });
  const cross = links.filter(link => link.source !== link.target);
  const pairs = [...new Map(cross.map(link => ({ from: link.source, to: link.target })).map(pair => [keyOf(pair), pair])).values()];
  const nodes = [...grounds.values()].map(g => ({ id: g.id, ...g.centre, r: g.r, outline: g.chartRings.map(ring => ring.map(({ x, y }) => ({ x, y }))) }));
  const routing: CrossRouting = { islands: nodes,
    lanes: { edges: pairs, seed: 'globe-lanes-seed', tuning: { cellSize: 2, clearance: LANE_CLEARANCE, falloff: 2 * LANE_CLEARANCE, meanderAmp: 0.4 } } };
  return { grounds, cross, chart, sphere, routing, key: JSON.stringify([nodes, pairs]) };
}

function laidOnGlobe(network: TrailNetwork, prefix: string, grounds: ReadonlyMap<string, Ground>, chart: (v: Vector3) => Point,
  sphere: (p: Point) => Vector3, radius: number) {
  const crossSegments = new Map(network.segments.map(segment => [segment.id, segment]));
  const edges = new Map(network.edges.map(edge => [keyOf(edge), edge]));
  const docks = new Map<string, Dock>();
  const pairDocks = new Map<string, { source: Dock; target: Dock }>();
  for (const edge of network.edges) {
    const dockAt = (story: string, first: boolean): Dock => {
      const ref = first ? edge.segments[0] : edge.segments.at(-1);
      if (!ref) throw new Error(`Empty cross-island trail ${displayKey(edge)}`);
      const segment = crossSegments.get(ref.id)!;
      const end = first !== ref.reversed ? 0 : segment.points.length - 1;
      const key = `${segment.id}:${end}`;
      const old = docks.get(key);
      if (old) return old;
      const g = grounds.get(story)!;
      const snap = nearest(segment.points[end]!, g.chartRings);
      const dock = { story, local: snap.local, point: onGround(g, snap.local), links: new Set<string>() };
      docks.set(key, dock);
      return dock;
    };
    pairDocks.set(keyOf(edge), { source: dockAt(edge.from, true), target: dockAt(edge.to, false) });
  }
  const laid = network.segments.map(segment => {
    const routed = spline(segment);
    const ends = [docks.get(`${segment.id}:0`), docks.get(`${segment.id}:${segment.points.length - 1}`)];
    const line = [...ends[0] ? [chart(ends[0].point)] : [], ...routed, ...ends[1] ? [chart(ends[1].point)] : []]
      .flatMap((point, i, all) => {
        if (i === 0) return [point];
        const from = all[i - 1]!, steps = Math.ceil(Math.hypot(point.x - from.x, point.y - from.y) / CHART_STEP);
        return Array.from({ length: steps }, (_, j) => j + 1 === steps ? point
          : { x: from.x + (point.x - from.x) * (j + 1) / steps, y: from.y + (point.y - from.y) * (j + 1) / steps });
      });
    return { segment, routed, ends, line };
  });
  const headings = sharedHeadings(laid.map(({ segment, ends, line }) => ({ id: segment.id, line, docked: [ends[0] !== undefined, ends[1] !== undefined] })), network.edges);
  const segments = laid.map(({ segment, routed, ends, line }) => {
    const points = clearOfLand(line, grounds, headings.get(segment.id));
    const walk = [0];
    for (let i = 1; i < points.length; i++) walk.push(walk[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
    const length = walk.at(-1)!;
    const height = (end: Dock | undefined) => end ? end.point.length() - radius : LANE_LIFT;
    const ease = Math.min(8, length);
    const world = points.map((point, i) => {
      const from = ends[0] ? Math.max(0, 1 - walk[i]! / 8) : 0;
      const to = ends[1] ? Math.max(0, 1 - (length - walk[i]!) / 8) : 0;
      const junction = (ends[0] ? 1 : Math.min(1, walk[i]! / ease)) * (ends[1] ? 1 : Math.min(1, (length - walk[i]!) / ease));
      const blend = Math.max(from, to) * junction;
      const dock = from + to === 0 ? LANE_LIFT : (height(ends[0]) * from + height(ends[1]) * to) / (from + to);
      return sphere(point).multiplyScalar(radius + LANE_LIFT + (dock - LANE_LIFT) * blend);
    });
    if (ends[0]) world[0] = ends[0].point.clone();
    if (ends[1]) world[world.length - 1] = ends[1].point.clone();
    const approach = (end: Dock | undefined, at: Point) => end ? Math.hypot(chart(end.point).x - at.x, chart(end.point).y - at.y) : 0;
    const unrouted = Math.max(approach(ends[0], routed[0]!), approach(ends[1], routed.at(-1)!),
      ...world.slice(1).map((point, i) => point.distanceTo(world[i]!)));
    return { id: `${prefix}${segment.id}`, points: alongTheGlobe(world), links: [] as string[], unrouted };
  });
  return { segments, edges, docks, pairDocks };
}

const CURVE_SPANS = [24, 18, 12, 9, 6, 4] as const;

const CURVE_KEEP = 2;

const HEADING_LOOK = 6;

const HEADING_TURN = 34;

const HEADING_EASES = [1, 0.5, 0.25];

const SHORT_STRETCH = 16;

const SHORT_TURN = 0.03;

const OPPOSED = 5 * Math.PI / 6;

const THIRD_NUDGES = Array.from({ length: 121 }, (_, k) => (k + 1 >> 1) * (k % 2 ? 1 : -1) * Math.PI / 180);

const angleBetween = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export interface Headings { start?: Point; end?: Point }

function leaving(line: readonly Point[], atEnd: boolean): Point {
  const at = atEnd ? line.length - 1 : 0, sign = atEnd ? -1 : 1, from = line[at]!;
  let to = from;
  for (let i = at + sign; i >= 0 && i < line.length; i += sign) {
    to = line[i]!;
    if (Math.hypot(to.x - from.x, to.y - from.y) >= HEADING_LOOK) break;
  }
  const d = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: (to.x - from.x) / d, y: (to.y - from.y) / d };
}

function squaredHeadings(aimed: readonly { member: string; angle: number }[], short: ReadonlyMap<string, number>) {
  if (aimed.length !== 3) return [];
  const bend = (k: number, heading: number) => Math.abs(angleBetween(heading, aimed[k]!.angle)) / (SHORT_TURN * (short.get(aimed[k]!.member) ?? HEADING_TURN));
  return ([[0, 1, 2], [0, 2, 1], [1, 2, 0]] as const).flatMap(([i, j, third]) => [-1, 1].map(turn => {
    const tries = THIRD_NUDGES.map(nudge => squared(i, j, third, turn, aimed[third]!.angle + nudge));
    return tries.find(attempt => attempt.worst <= 1) ?? tries.reduce((best, attempt) => attempt.worst < best.worst ? attempt : best);
  }));
  function squared(i: number, j: number, third: number, turn: number, heading: number) {
    const through = heading + turn * Math.PI / 2, headings = [0, 0, 0];
    const forward = Math.abs(angleBetween(aimed[i]!.angle, through)) + Math.abs(angleBetween(aimed[j]!.angle, through + Math.PI))
      <= Math.abs(angleBetween(aimed[i]!.angle, through + Math.PI)) + Math.abs(angleBetween(aimed[j]!.angle, through));
    headings[i] = forward ? through : through + Math.PI;
    headings[j] = forward ? through + Math.PI : through;
    headings[third] = heading;
    return { headings, i, j, worst: Math.max(...headings.map((each, k) => bend(k, each))) };
  }
}

function sharedHeadings(stretches: readonly { id: string; line: readonly Point[]; docked: readonly [boolean, boolean] }[],
  edges: readonly { from: string; to: string; segments: readonly { id: string; reversed: boolean }[] }[]): Map<string, Headings> {
  const chains = edges.map(edge => edge.segments);
  const carried = new Map<string, Set<string>>();
  for (const edge of edges) for (const ref of edge.segments) carried.set(ref.id, (carried.get(ref.id) ?? new Set()).add([edge.from, edge.to].sort().join('|')));
  const out = new Map<string, Headings>();
  const meets = new Map<string, Map<string, Point>>();
  const short = new Map<string, number>();
  const memberKey = (id: string, atEnd: boolean) => `${id}:${atEnd ? 1 : 0}`;
  for (const { id, line, docked } of stretches) {
    out.set(id, {});
    if (line.length < 2) continue;
    const length = line.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - line[i]!.x, point.y - line[i]!.y), 0);
    const chord = { x: line.at(-1)!.x - line[0]!.x, y: line.at(-1)!.y - line[0]!.y }, chordLength = Math.hypot(chord.x, chord.y) || 1;
    for (const atEnd of [false, true]) {
      const here = atEnd ? line.at(-1)! : line[0]!, outward = length < SHORT_STRETCH ? { x: (atEnd ? -chord.x : chord.x) / chordLength, y: (atEnd ? -chord.y : chord.y) / chordLength } : leaving(line, atEnd);
      if (docked[atEnd ? 1 : 0]) { out.get(id)![atEnd ? 'end' : 'start'] = atEnd ? { x: -outward.x, y: -outward.y } : outward; continue; }
      if (length < SHORT_STRETCH) short.set(memberKey(id, atEnd), length);
      const key = `${here.x.toFixed(2)},${here.y.toFixed(2)}`;
      meets.set(key, (meets.get(key) ?? new Map()).set(memberKey(id, atEnd), outward));
    }
  }
  const across = new Map<string, Set<string>>();
  for (const chain of chains) chain.slice(1).forEach((ref, i) => {
    const before = chain[i]!, left = memberKey(before.id, !before.reversed), entered = memberKey(ref.id, ref.reversed);
    across.set(left, (across.get(left) ?? new Set()).add(entered));
    across.set(entered, (across.get(entered) ?? new Set()).add(left));
  });
  for (const group of meets.values()) {
    if (group.size < 2) continue;
    const side = new Map<string, number>(), sides: string[][] = [];
    let crossed = false;
    for (const start of group.keys()) {
      if (side.has(start)) continue;
      const component = [start];
      side.set(start, 1);
      for (let k = 0; k < component.length; k++) for (const other of across.get(component[k]!) ?? []) {
        if (!group.has(other)) continue;
        if (!side.has(other)) { side.set(other, -side.get(component[k]!)!); component.push(other); }
        else if (side.get(other) === side.get(component[k]!)) crossed = true;
      }
      sides.push(component);
    }
    const aimed = [...group.entries()].map(([member, o]) => ({ member, angle: Math.atan2(o.y, o.x) })).sort((a, b) => a.angle - b.angle);
    const apart = (i: number, j: number) => Math.abs(angleBetween(aimed[i]!.angle, aimed[j]!.angle));
    const together = (i: number, j: number) => side.get(aimed[i]!.member) === side.get(aimed[j]!.member) && sides.some(component => component.includes(aimed[i]!.member) && component.includes(aimed[j]!.member));
    const load = (k: number) => carried.get(aimed[k]!.member.split(':')[0]!)?.size ?? 0;
    const heaviest = (candidate: { i: number; j: number }) => load(3 - candidate.i - candidate.j) < Math.min(load(candidate.i), load(candidate.j));
    const squared = squaredHeadings(aimed, short).filter(candidate => candidate.worst <= 1 && (crossed || (together(candidate.i, candidate.j) && apart(candidate.i, candidate.j) >= OPPOSED)))
      .sort((a, b) => Number(heaviest(b)) - Number(heaviest(a)) || a.worst - b.worst)[0];
    if (crossed || squared) {
      const turns = aimed.map(({ angle }, k) => angle - 2 * Math.PI * k / aimed.length);
      const phase = Math.atan2(turns.reduce((acc, turn) => acc + Math.sin(turn), 0), turns.reduce((acc, turn) => acc + Math.cos(turn), 0));
      const spread = squared ? squared.headings : aimed.map((_, k) => phase + 2 * Math.PI * k / aimed.length);
      aimed.forEach(({ member }, k) => {
        const [id, atEnd] = member.split(':') as [string, string], theta = spread[k]!;
        out.get(id)![atEnd === '1' ? 'end' : 'start'] = atEnd === '1' ? { x: -Math.cos(theta), y: -Math.sin(theta) } : { x: Math.cos(theta), y: Math.sin(theta) };
      });
      continue;
    }
    const sum = (flips: readonly number[]) => sides.reduce((acc, component, c) => component.reduce((inner, member) =>
      ({ x: inner.x + flips[c]! * side.get(member)! * group.get(member)!.x, y: inner.y + flips[c]! * side.get(member)! * group.get(member)!.y }), acc), { x: 0, y: 0 });
    let best = { x: 0, y: 0 }, chosen: number[] = sides.map(() => 1);
    for (let mask = 0; mask < 1 << (sides.length - 1); mask++) {
      const flips = sides.map((_, c) => c === 0 || (mask >> (c - 1)) & 1 ? 1 : -1), total = sum(flips);
      if (Math.hypot(total.x, total.y) > Math.hypot(best.x, best.y) + 1e-12) { best = total; chosen = flips; }
    }
    for (const member of [...group.keys()].filter(key => short.has(key)).sort((a, b) => short.get(b)! - short.get(a)!)) {
      const c = sides.findIndex(component => component.includes(member)), sign = chosen[c]! * side.get(member)!, o = group.get(member)!;
      const mean = Math.atan2(best.y, best.x), off = angleBetween(Math.atan2(sign * o.y, sign * o.x), mean), cap = SHORT_TURN * short.get(member)!;
      if (Math.abs(off) > cap) { const aim = mean + off - Math.sign(off) * cap, size = Math.hypot(best.x, best.y); best = { x: size * Math.cos(aim), y: size * Math.sin(aim) }; }
    }
    const length = Math.hypot(best.x, best.y);
    if (length < 1e-9) continue;
    sides.forEach((component, c) => component.forEach(member => {
      const sign = chosen[c]! * side.get(member)!, along = { x: sign * best.x / length, y: sign * best.y / length };
      const [id, atEnd] = member.split(':') as [string, string];
      out.get(id)![atEnd === '1' ? 'end' : 'start'] = atEnd === '1' ? { x: -along.x, y: -along.y } : along;
    }));
  }
  return out;
}

export function clearOfLand(points: readonly Point[], grounds: ReadonlyMap<string, Pick<Ground, 'centre' | 'r' | 'chartRings'>>, headings: Headings = {}): Point[] {
  const [first, last] = [points[0]!, points.at(-1)!];
  const near = (p: Point, q: Point, d: number) => Math.hypot(p.x - q.x, p.y - q.y) < d;
  const clear = (curve: readonly Point[], keep: number) => curve.every(p => near(p, first, CURVE_KEEP + 2) || near(p, last, CURVE_KEEP + 2) || [...grounds.values()].every(g =>
    !near(p, g.centre, g.r + keep) || (!insideRings(p, g.chartRings) && !near(p, nearest(p, g.chartRings), keep))));
  for (const span of CURVE_SPANS) for (const ease of HEADING_EASES) {
    const curve = gentleCurve(points, span, CHART_STEP, headings, ease);
    if (clear(curve, CURVE_KEEP)) return curve;
    if (!headings.start && !headings.end) break;
  }
  for (const ease of HEADING_EASES) {
    const turned = turnedToHeadings(points, headings, ease);
    if (clear(turned, 0)) return turned;
  }
  return [...points];
}

function insideRings(p: Point, rings: readonly (readonly Point[])[]): boolean {
  let inside = false;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function turnedToHeadings(curve: readonly Point[], headings: Headings, ease = 1): Point[] {
  if (!headings.start && !headings.end) return [...curve];
  const aim = (from: Point, to: Point) => Math.atan2(to.y - from.y, to.x - from.x);
  const arc = [0];
  for (let k = 1; k < curve.length; k++) arc.push(arc[k - 1]! + Math.hypot(curve[k]!.x - curve[k - 1]!.x, curve[k]!.y - curve[k - 1]!.y));
  const total = arc.at(-1)!, window = ease * Math.min(HEADING_TURN, total), target = curve.at(-1)!;
  if (window <= 0) return [...curve];
  const first = headings.start ? angleBetween(Math.atan2(headings.start.y, headings.start.x), aim(curve[0]!, curve[1]!)) : 0;
  const last = headings.end ? angleBetween(Math.atan2(headings.end.y, headings.end.x), aim(curve.at(-2)!, curve.at(-1)!)) : 0;
  const peak = 0.5 + 0.25 * (Math.abs(first) - Math.abs(last)) / (Math.abs(first) + Math.abs(last) || 1);
  const legs = curve.slice(1).map((point, k) => {
    const mid = (arc[k]! + arc[k + 1]!) / 2;
    return { step: arc[k + 1]! - arc[k]!, angle: aim(curve[k]!, point) + first * Math.max(0, 1 - mid / window) + last * Math.max(0, 1 - (total - mid) / window), bump: mid / total < peak ? mid / total / peak : (1 - mid / total) / (1 - peak) };
  });
  const lay = (bend: number, scale: number) => {
    const laid = [curve[0]!];
    for (const { step, angle, bump } of legs) {
      const before = laid.at(-1)!, heading = angle + bend * bump;
      laid.push({ x: before.x + scale * step * Math.cos(heading), y: before.y + scale * step * Math.sin(heading) });
    }
    return laid;
  };
  let bend = 0, scale = 1;
  for (let round = 0; round < 8; round++) {
    const at = (b: number, s: number) => lay(b, s).at(-1)!, now = at(bend, scale), by = at(bend + 0.01, scale), by2 = at(bend, scale + 0.01);
    const [ax, ay, sx, sy] = [(by.x - now.x) / 0.01, (by.y - now.y) / 0.01, (by2.x - now.x) / 0.01, (by2.y - now.y) / 0.01];
    const [dx, dy, det] = [target.x - now.x, target.y - now.y, ax * sy - sx * ay];
    if (Math.abs(det) < 1e-9) break;
    bend += (dx * sy - dy * sx) / det;
    scale += (ax * dy - ay * dx) / det;
  }
  const laid = lay(bend, scale);
  laid[laid.length - 1] = { x: target.x, y: target.y };
  return laid;
}

export function gentleCurve(points: readonly Point[], span: number, step: number, headings: Headings = {}, ease = 1): Point[] {
  const walk = [0];
  for (let i = 1; i < points.length; i++) walk.push(walk[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
  const length = walk.at(-1)!, n = Math.max(headings.start || headings.end ? 2 : 0, Math.round(length / span));
  if (n < 2) return points.map(p => ({ x: p.x, y: p.y }));
  let i = 1;
  const control = Array.from({ length: n + 1 }, (_, k) => {
    const d = k * length / n;
    while (i < points.length - 1 && walk[i]! < d) i++;
    const a = points[i - 1]!, b = points[i]!, t = (d - walk[i - 1]!) / (walk[i]! - walk[i - 1]! || 1);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  });
  const c = [control[0]!, control[0]!, ...control, control[n]!, control[n]!], per = Math.max(1, Math.ceil(length / n / step));
  const out: Point[] = [];
  for (let s = 0; s + 3 < c.length; s++) for (let j = s === 0 ? 0 : 1; j <= per; j++) {
    const t = j / per, w = [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6];
    out.push({ x: w.reduce((sum, wk, k) => sum + wk * c[s + k]!.x, 0), y: w.reduce((sum, wk, k) => sum + wk * c[s + k]!.y, 0) });
  }
  const turned = turnedToHeadings(out, headings, ease);
  out.splice(0, out.length, ...turned);
  out[0] = { x: points[0]!.x, y: points[0]!.y };
  out[out.length - 1] = { x: points.at(-1)!.x, y: points.at(-1)!.y };
  return out;
}

function linkOnto(laid: ReturnType<typeof laidOnGlobe>, prefix: string, cross: readonly Link[]) {
  const edges = cross.map(link => {
    const pairKey = keyOf({ from: link.source, to: link.target });
    const pair = laid.pairDocks.get(pairKey), edge = laid.edges.get(pairKey);
    if (!pair || !edge) throw new Error(`Missing cross-island route for ${displayKey(link)}`);
    pair.source.links.add(displayKey(link));
    pair.target.links.add(displayKey(link));
    return { from: link.from, to: link.to, segments: refPrefix(prefix, edge), islands: [link.source, link.target] as const, ...link.typeOnly ? { typeOnly: true as const } : {} };
  });
  const segmentById = new Map(laid.segments.map(segment => [segment.id, segment]));
  for (const edge of edges) for (const ref of edge.segments) {
    const segment = segmentById.get(ref.id);
    if (!segment) throw new Error(`Missing pathway segment ${ref.id}`);
    if (!segment.links.includes(displayKey(edge))) segment.links.push(displayKey(edge));
  }
  const typeOnly = new Set(edges.filter(edge => edge.typeOnly).map(displayKey));
  const docks = [...laid.docks.values()].map(dock => ({ story: dock.story, point: dock.point, local: dock.local, links: [...dock.links].sort() }));
  return { edges, segmentById, typeOnly, docks };
}

export function buildPlanetPathways(scene: ForestScene, spots: ReadonlyMap<string, PlanetSpot>, radius: number, route: typeof routeTrails = routeTrails): PlanetPathways {
  const { grounds, cross, chart, sphere, routing, key: crossKey } = chartPathways(scene, spots, radius);
  const network = keptNetwork(crossKey, routing) ?? routePlanet(routing, route);
  if (routing.lanes.edges.length > 0) crossRoutes = { key: crossKey, routing, network };
  requireNetwork(network.lanes, 'lanes');
  const lanes = laidOnGlobe(network.lanes, 'lane:', grounds, chart, sphere, radius);
  const segments: PlanetLaneSegment[] = lanes.segments;
  const { edges, typeOnly, docks } = linkOnto(lanes, 'lane:', cross);
  const plan: PlanetPathways = { plates: new Map(), lanes: { segments, edges, docks } };
  for (const g of grounds.values()) plan.plates.set(g.id, g.plate);
  for (const segment of segments) {
    if (segment.links.length === 0) throw new Error(`Orphan lane segment ${segment.id}`);
    segment.links.sort();
    const typed = segment.links.filter(link => typeOnly.has(link)).length;
    if (typed > 0) segment.typeOnlyLinks = typed;
  }
  return plan;
}

export function planetPathwayDrawing(scene: ForestScene, spots: ReadonlyMap<string, PlanetSpot>, radius: number, route: typeof routeTrails = routeTrails): PathwayDrawing {
  const { kept, leftOut } = drawnLinks(scene);
  try {
    return { plan: buildPlanetPathways({ ...scene, links: kept }, spots, radius, route), issue: leftOut };
  } catch (error) {
    console.error('forest-world planet: the lanes could not be drawn', error);
    return {
      plan: buildPlanetPathways({ ...scene, links: [] }, spots, radius),
      issue: [error instanceof Error ? error.message : String(error), leftOut].filter(Boolean).join('; '),
    };
  }
}

export interface PathwayDrawing { plan: PlanetPathways; issue: string | undefined }

function drawnLinks(scene: ForestScene) {
  const drawn = new Set(scene.islands.flatMap(islandOwn));
  const links = scene.links ?? [];
  const kept = links.filter(link => drawn.has(link.from) && drawn.has(link.to));
  const left = links.filter(link => !kept.includes(link)).map(link => `${link.from}->${link.to}`);
  const leftOut = left.length === 0 ? undefined : `Left out ${left.length === 1 ? 'a link' : `${left.length} links`} naming a capability on no island: ${left.join(', ')}`;
  return { kept, leftOut };
}

export function pathwayRouting(scene: ForestScene, spots: ReadonlyMap<string, PlanetSpot>, radius: number): { key: string; routing: CrossRouting } | undefined {
  let charted: ReturnType<typeof chartPathways>;
  try {
    charted = chartPathways({ ...scene, links: drawnLinks(scene).kept }, spots, radius);
  } catch {
    return undefined;
  }
  return charted.routing.lanes.edges.length === 0 || keptNetwork(charted.key, charted.routing) !== undefined ? undefined : { key: charted.key, routing: charted.routing };
}

export function keepRoutes({ key, routing }: { key: string; routing: CrossRouting }, network: PlanetNetworks): void {
  crossRoutes = { key, routing, network };
}

export function routesKept(key: string): boolean {
  return crossRoutes?.key === key;
}

export function islandsOnly(scene: ForestScene): PathwayDrawing {
  return { plan: { plates: new Map(scene.islands.map(island => [island.story, prepareGround(island).plate])),
    lanes: { segments: [], edges: [], docks: [] } }, issue: undefined };
}
