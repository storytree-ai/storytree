import { Vector3 } from 'three';
import type { PlanetLanes } from './pathways.js';

export const SEA_LANE = '#80acbf';
export const SEA_LANE_FILL = '#d2ecf5';

export interface LitLink { from: string; to: string; dir: 'up' | 'down' }
export interface LaneRoute extends LitLink {
  points: Vector3[];
  length: number;
  widths: number[];
  width: number;
  colour: string;
  typeOnly?: true;
  islands: readonly [string, string];
  links: string[];
  stretches: (string | undefined)[];
}

export const SEA_LANE_ONE = 0.32;
export const SEA_LANE_CAP = 1.15;

const PIXEL = 1 / 17.6;

export const LANE_REST = { opacity: 0.78, dimmed: 0.38, minPx: 1.2 } as const;

export function restWidth(pairs: number): number {
  return 1.8 * Math.max(1, pairs) ** 0.42 * PIXEL;
}

export const LANE_STRAND = { width: 1.5 * PIXEL, gap: 2.4 * PIXEL, fit: 15, minPx: 1.2 } as const;

export const LANE_MIN_PX = 4.5;

export function laneScale(worldPerPixel: number): number {
  const want = LANE_MIN_PX * worldPerPixel / SEA_LANE_ONE;
  return want > 1 && Number.isFinite(want) ? Math.max(1, 2 ** Math.round(Math.log2(want))) : 1;
}

export interface RestStretch {
  id: string;
  pairs: number;
  width: number;
  points: Vector3[];
  along: number[];
  length: number;
  islands: (readonly [string, string])[];
}

const pairKey = (islands: readonly [string, string]) => [...islands].sort().join('|');

export function restLanes(plan: PlanetLanes): RestStretch[] {
  const islands = new Map(plan.edges.map(edge => [`${edge.from}->${edge.to}`, edge.islands]));
  return plan.segments.flatMap(segment => {
    const points = segment.points, along = [0];
    for (let i = 1; i < points.length; i++) along.push(along[i - 1]! + points[i]!.distanceTo(points[i - 1]!));
    const length = along.at(-1)!;
    if (!(length > 0)) return [];
    const pairs = new Map<string, readonly [string, string]>();
    for (const link of segment.links) {
      const lane = islands.get(link);
      if (lane !== undefined && !pairs.has(pairKey(lane))) pairs.set(pairKey(lane), lane);
    }
    return [{ id: segment.id, pairs: pairs.size, width: restWidth(pairs.size), points, along, length, islands: [...pairs.values()] }];
  });
}

export function restShown(stretch: Pick<RestStretch, 'islands'>, island: (story: string) => number): boolean {
  return stretch.islands.some(lane => laneShown({ islands: lane }, island));
}

export function laneRoutes(plan: PlanetLanes, lit: readonly LitLink[]): LaneRoute[] {
  const pairs = new Map<string, { first: LitLink; chain: PlanetLanes['edges'][number]['segments']; islands: readonly [string, string]; links: Set<string>; typed: boolean }>();
  for (const link of lit) {
    const edge = plan.edges.find(e => e.from === link.from && e.to === link.to);
    if (edge === undefined || edge.segments.length === 0) continue;
    const key = pairKey(edge.islands), group = pairs.get(key);
    if (group === undefined) pairs.set(key, { first: link, chain: edge.segments, islands: edge.islands, links: new Set([`${link.from}->${link.to}`]), typed: edge.typeOnly === true });
    else {
      group.links.add(`${link.from}->${link.to}`);
      group.typed &&= edge.typeOnly === true;
    }
  }
  return [...pairs.values()].map(({ first, chain, islands, links, typed }): LaneRoute => {
    const line = alongChain(plan, [...chain].reverse().map(ref => ({ ...ref, reversed: !ref.reversed })));
    return { ...first, ...line, colour: SEA_LANE_FILL, islands, links: [...links].sort(), ...typed ? { typeOnly: true as const } : {} };
  });
}

function alongChain(plan: Pick<PlanetLanes, 'segments'>, chain: readonly { id: string; reversed: boolean }[]): { points: Vector3[]; widths: number[]; stretches: (string | undefined)[]; length: number; width: number } {
  const segments = new Map(plan.segments.map(segment => [segment.id, segment]));
  const legs = chain.map(ref => {
    const segment = segments.get(ref.id)!;
    return { id: ref.id, points: ref.reversed ? [...segment.points].reverse() : [...segment.points] };
  });
  const parts: Part[] = [];
  legs.forEach((leg, k) => {
    const last = parts.at(-1), meets = last !== undefined && last.points.at(-1)!.distanceTo(leg.points[0]!) <= 1e-6;
    const ids = leg.points.map(() => leg.id as string | undefined);
    if (meets && turnAt(legs[k - 1]!.points, leg.points) <= BRIDGE_TURN) {
      last.points.push(...leg.points.slice(1));
      last.ids.push(...ids.slice(1));
    } else parts.push({ points: [...leg.points], ids, before: [] });
  });
  const turns = parts.slice(1).map((part, i) => turnAt(parts[i]!.points, part.points)), whole = parts.map(part => lengthOf(part.points));
  const roomFor = (part: number, other: number) => (turns[other] ?? 0) > BRIDGE_TURN ? BRIDGE_SHARE * whole[part]! : BRIDGE_ROOM * lengthOf(parts[part]!.points);
  for (let i = 1; i < parts.length; i++) {
    const [into, out] = [parts[i - 1]!, parts[i]!], bridged = bridge(into.points, out.points, [roomFor(i - 1, i - 2), roomFor(i, i)]);
    if (bridged === undefined) continue;
    into.points = into.points.slice(0, bridged.keep);
    into.ids = into.ids.slice(0, bridged.keep);
    out.points = out.points.slice(bridged.from);
    out.ids = out.ids.slice(bridged.from);
    out.before = bridged.between;
  }
  const points: Vector3[] = [], widths: number[] = [], stretches: (string | undefined)[] = [];
  for (const part of parts) {
    for (const [point, id] of [...part.before.map(p => [p, undefined] as const), ...part.points.map((p, k) => [p, part.ids[k]] as const)]) {
      if (points.length === 0 || points.at(-1)!.distanceTo(point) > 1e-9) {
        points.push(point);
        widths.push(LANE_STRAND.width);
        stretches.push(id);
      }
    }
  }
  const length = points.slice(1).reduce((sum, point, i) => sum + point.distanceTo(points[i]!), 0);
  return { points, widths, stretches, length, width: LANE_STRAND.width };
}

interface Part { points: Vector3[]; ids: (string | undefined)[]; before: Vector3[] }

const BRIDGE_TURN = 50, BRIDGE_LOOK = 4, BRIDGE_TRIMS = [4, 6, 8, 12, 16, 24], BRIDGE_PULLS = [0.4, 0.6, 0.9], BRIDGE_STEP = 0.5, BRIDGE_HALF = 8, BRIDGE_FOUR = 25, BRIDGE_SPAN = 8, BRIDGE_ROOM = 0.9, BRIDGE_SHARE = 0.45;

const degrees = (a: Vector3, b: Vector3) => Math.acos(Math.min(1, Math.max(-1, a.dot(b)))) * 180 / Math.PI;

const direction = (from: Vector3, to: Vector3) => to.clone().sub(from).normalize();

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

const bends = (points: readonly Vector3[]) => {
  const steps = evenly(points, BRIDGE_STEP).map((p, i, all) => i === 0 ? undefined : direction(all[i - 1]!, p)).slice(1) as Vector3[];
  return {
    half: Math.max(0, ...steps.slice(1).map((step, i) => degrees(step, steps[i]!))),
    four: Math.max(0, ...steps.slice(BRIDGE_SPAN).map((step, i) => degrees(step, steps[i]!))),
  };
};

function reach(points: readonly Vector3[], from: number, step: 1 | -1, distance: number): number {
  let walked = 0, k = from;
  while (k + step >= 0 && k + step < points.length && walked < distance) {
    walked += points[k]!.distanceTo(points[k + step]!);
    k += step;
  }
  return k;
}

const lengthOf = (points: readonly Vector3[]) => points.slice(1).reduce((sum, p, i) => sum + p.distanceTo(points[i]!), 0);

function bezier(a: Vector3, b: Vector3, c: Vector3, d: Vector3, steps: number): Vector3[] {
  const radius = [a.length(), d.length()];
  return Array.from({ length: steps - 1 }, (_, i) => {
    const t = (i + 1) / steps, u = 1 - t;
    const p = a.clone().multiplyScalar(u * u * u).addScaledVector(b, 3 * u * u * t).addScaledVector(c, 3 * u * t * t).addScaledVector(d, t * t * t);
    return p.normalize().multiplyScalar(radius[0]! + (radius[1]! - radius[0]!) * t);
  });
}

function turnAt(into: readonly Vector3[], out: readonly Vector3[]): number {
  if (into.length < 3 || out.length < 3 || into.at(-1)!.distanceTo(out[0]!) > 1e-6) return 0;
  const junction = into.at(-1)!;
  return degrees(direction(into[reach(into, into.length - 1, -1, BRIDGE_LOOK)]!, junction), direction(junction, out[reach(out, 0, 1, BRIDGE_LOOK)]!));
}

function bridge(into: readonly Vector3[], out: readonly Vector3[], room: readonly [number, number]): { keep: number; from: number; between: Vector3[] } | undefined {
  if (turnAt(into, out) <= BRIDGE_TURN) return undefined;
  let best: { keep: number; from: number; between: Vector3[]; worst: number } | undefined;
  for (const trim of BRIDGE_TRIMS) {
    const i = reach(into, into.length - 1, -1, Math.min(trim, room[0])), j = reach(out, 0, 1, Math.min(trim, room[1]));
    if (i < 1 || j > out.length - 2) continue;
    const from = into[i]!, to = out[j]!, chord = from.distanceTo(to);
    const exit = direction(into[i - 1]!, from), entry = direction(to, out[j + 1]!);
    for (const pull of BRIDGE_PULLS) {
      const a = from.clone().addScaledVector(exit, pull * chord), b = to.clone().addScaledVector(entry, -pull * chord);
      const steps = Math.max(4, Math.ceil(lengthOf([from, a, b, to]) / BRIDGE_STEP));
      const between = bezier(from, a, b, to, steps);
      const seen = bends([...into.slice(reach(into, i, -1, BRIDGE_SPAN * BRIDGE_STEP), i + 1), ...between, ...out.slice(j, reach(out, j, 1, BRIDGE_SPAN * BRIDGE_STEP) + 1)]);
      const worst = Math.max(seen.half / BRIDGE_HALF, seen.four / BRIDGE_FOUR);
      if (best === undefined || worst < best.worst) best = { keep: i + 1, from: j, between, worst };
      if (worst < 1) return best;
    }
  }
  return best;
}

type Ref = readonly [string, boolean];
type Lane = Pick<LaneRoute, 'points' | 'stretches'>;
interface Run { id: string; reversed: boolean; first: number; last: number; start: number; end: number; joined: boolean }
interface Laid { arc: number[]; runs: Run[]; chain: Ref[] }

const smooth = (t: number) => t * t * (3 - 2 * t);
const FAN = 9 * SEA_LANE_ONE, FADE = 40, BLEND = 26 * PIXEL, SMOOTHING = 6 * PIXEL + 0.2, LOOK = 25, HEADING = 12;

interface Table { has(id: string): boolean; length(id: string): number; size(id: string): number; indexOn(id: string, point: Vector3): number; at(id: string, distance: number): Vector3 }
interface Bundle { place: Map<number, number>; step: number; half: number }

function tableOf(plan: Pick<PlanetLanes, 'segments'>): Table {
  const segments = new Map(plan.segments.map(segment => {
    const along = [0];
    for (let i = 1; i < segment.points.length; i++) along.push(along[i - 1]! + segment.points[i]!.distanceTo(segment.points[i - 1]!));
    return [segment.id, { points: segment.points, along, length: along.at(-1)! }] as const;
  }));
  return {
    has: id => segments.has(id),
    length: id => segments.get(id)!.length,
    size: id => segments.get(id)!.points.length,
    indexOn: (id, point) => segments.get(id)!.points.findIndex(p => p.distanceTo(point) < 1e-6),
    at(id, distance) {
      const { points, along, length } = segments.get(id)!, d = Math.max(0, Math.min(length, distance));
      let lo = 0, hi = points.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (along[mid]! <= d) lo = mid; else hi = mid; }
      return points[lo]!.clone().lerp(points[hi]!, (d - along[lo]!) / (along[hi]! - along[lo]! || 1));
    },
  };
}

function layOut(table: Table, route: Lane): Laid {
  const arc = [0];
  for (let i = 1; i < route.points.length; i++) arc.push(arc[i - 1]! + route.points[i]!.distanceTo(route.points[i - 1]!));
  const runs: Run[] = [];
  route.stretches.forEach((id, k) => {
    if (id === undefined || !table.has(id)) return;
    const last = runs.at(-1);
    if (last !== undefined && last.id === id && last.last === k - 1) { last.last = k; last.end = arc[k]!; return; }
    const joined = last !== undefined && last.last === k - 1;
    runs.push({ id, reversed: false, first: k, last: k, start: joined ? arc[k - 1]! : arc[k]!, end: arc[k]!, joined });
  });
  for (const run of runs) {
    const from = table.indexOn(run.id, route.points[run.first]!), to = table.indexOn(run.id, route.points[run.last]!);
    run.reversed = run.first === run.last ? from === 0 && table.size(run.id) > 1 : to < from;
  }
  return { arc, runs, chain: runs.map(run => [run.id, run.reversed] as const) };
}

function walk(chain: readonly Ref[], id: string, end: 0 | 1): Ref[] {
  const k = chain.findIndex(ref => ref[0] === id), forward = (end === 1) !== chain[k]![1];
  return forward ? chain.slice(k + 1) : chain.slice(0, k).reverse().map(([i, r]) => [i, !r] as const);
}

function along(table: Table, list: readonly Ref[], distance: number): Vector3 {
  let point = table.at(list[0]![0], 0);
  for (const [id, reversed] of list) {
    const length = table.length(id);
    if (distance <= length) return table.at(id, reversed ? length - distance : distance);
    distance -= length;
    point = table.at(id, reversed ? 0 : length);
  }
  return point;
}

function side(table: Table, prev: Ref, wa: readonly Ref[], wb: readonly Ref[]): number {
  const length = table.length(prev[0]), reach = Math.min(HEADING, length);
  const from = table.at(prev[0], prev[1] ? 0 : length), back = table.at(prev[0], prev[1] ? reach : length - reach);
  const normal = from.clone().normalize(), flat = (v: Vector3) => v.addScaledVector(normal, -v.dot(normal));
  const heading = flat(from.clone().sub(back)).normalize(), right = heading.clone().cross(normal);
  const angle = (w: readonly Ref[]) => { const d = flat(along(table, w, LOOK).sub(from)); return Math.atan2(d.dot(right), d.dot(heading)); };
  return angle(wa) - angle(wb);
}

function compare(table: Table, id: string, a: Laid, b: Laid): number {
  let sum = 0;
  for (const end of [1, 0] as const) {
    const wa = walk(a.chain, id, end), wb = walk(b.chain, id, end);
    let prev: Ref = [id, end === 0], k = 0;
    while (wa[k] !== undefined && wb[k] !== undefined && wa[k]![0] === wb[k]![0]) prev = wa[k++]!;
    if (wa[k] === undefined || wb[k] === undefined) continue;
    sum += Math.sign(side(table, prev, wa.slice(k), wb.slice(k))) * (end === 1 ? 1 : -1);
  }
  return sum;
}

function bundlesOf(table: Table, laid: readonly Laid[], scale: number): Map<string, Bundle> {
  const gap = LANE_STRAND.gap * scale, bundles = new Map<string, Bundle>();
  for (const id of new Set(laid.flatMap(l => l.runs.map(run => run.id)))) {
    const riders = laid.flatMap((l, i) => l.runs.some(run => run.id === id) ? [i] : []);
    const rank = new Map(riders.map(a => [a, riders.reduce((n, b) => n + (a === b ? 0 : compare(table, id, laid[a]!, laid[b]!)), 0)]));
    riders.sort((a, b) => rank.get(a)! - rank.get(b)! || a - b);
    const m = riders.length;
    const step = m < 2 ? 0 : (m - 1) * gap <= LANE_STRAND.fit ? gap : Math.max(0, restWidth(m) - LANE_STRAND.width) * scale / (m - 1);
    bundles.set(id, { place: new Map(riders.map((r, i) => [r, i])), step, half: (m - 1) / 2 * step });
  }
  return bundles;
}

function offsetsAlong(laid: Laid, route: number, bundles: ReadonlyMap<string, Bundle>, scale: number): number[] {
  const { arc, runs } = laid, first = runs[0]!.first, last = runs.at(-1)!.last, total = arc[last]! - arc[first]!;
  const level = runs.map(run => { const b = bundles.get(run.id)!; return (b.place.get(route)! - (b.place.size - 1) / 2) * b.step * (run.reversed ? -1 : 1); });
  const fan = (id: string) => Math.min(Math.max(FAN * scale, 4 * bundles.get(id)!.half), total / 2);
  const offset = new Array<number>(arc.length).fill(0);
  runs.forEach((run, i) => {
    const length = run.end - run.start, blend = Math.min(FADE, Math.max(BLEND * scale, bundles.get(run.id)!.half)), next = runs[i + 1];
    for (let k = run.first; k <= run.last; k++) {
      const u = arc[k]! - run.start, w = arc[k]! - arc[first]!;
      let o = level[i]!;
      if (i > 0 && run.joined && u < blend) o = level[i - 1]! + (level[i]! - level[i - 1]!) * smooth(0.5 + 0.5 * u / blend);
      if (next !== undefined && next.joined && length - u < blend) o += (level[i + 1]! - level[i]!) * smooth(0.5 - 0.5 * (length - u) / blend);
      const ease = Math.min(1, w / fan(runs[0]!.id), (total - w) / fan(runs.at(-1)!.id));
      offset[k] = o * smooth(Math.max(0, Number.isNaN(ease) ? 0 : ease));
    }
  });
  runs.slice(1).forEach((run, i) => {
    const before = runs[i]!, span = arc[run.first]! - arc[before.last]!;
    for (let k = before.last + 1; k < run.first; k++) offset[k] = offset[before.last]! + (offset[run.first]! - offset[before.last]!) * smooth((arc[k]! - arc[before.last]!) / span);
  });
  return offset;
}

function averaged(arc: readonly number[], offset: readonly number[], first: number, last: number, radius: number): (k: number) => number {
  const n = arc.length, cumulative = [0];
  for (let k = 1; k < n; k++) cumulative.push(cumulative[k - 1]! + (offset[k - 1]! + offset[k]!) / 2 * (arc[k]! - arc[k - 1]!));
  const integral = (a: number) => {
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arc[mid]! <= a) lo = mid; else hi = mid; }
    const span = arc[hi]! - arc[lo]! || 1, t = a - arc[lo]!;
    return cumulative[lo]! + offset[lo]! * t + (offset[hi]! - offset[lo]!) / (2 * span) * t * t;
  };
  return k => {
    const reach = Math.min(radius, arc[k]! - arc[first]!, arc[last]! - arc[k]!);
    return reach > 1e-9 ? (integral(arc[k]! + reach) - integral(arc[k]! - reach)) / (2 * reach) : offset[k]!;
  };
}

export function strandPoints(plan: Pick<PlanetLanes, 'segments'>, routes: readonly Lane[], scale: number): Vector3[][] {
  const table = tableOf(plan), laid = routes.map(route => layOut(table, route)), bundles = bundlesOf(table, laid, scale);
  return routes.map((route, r) => {
    const { arc, runs } = laid[r]!, n = route.points.length;
    if (runs.length === 0) return route.points.map(p => p.clone());
    const first = runs[0]!.first, last = runs.at(-1)!.last;
    const smoothed = averaged(arc, offsetsAlong(laid[r]!, r, bundles, scale), first, last, SMOOTHING * scale);
    return route.points.map((p, k) => {
      const o = k < first || k > last ? 0 : smoothed(k);
      if (o === 0) return p.clone();
      const radial = p.clone().normalize(), tangent = route.points[Math.min(n - 1, k + 1)]!.clone().sub(route.points[Math.max(0, k - 1)]!);
      return p.clone().addScaledVector(tangent.cross(radial).normalize(), o);
    });
  });
}

export function laneDrawn(lane: Pick<LaneRoute, 'islands'>, island: (story: string) => number, elapsed: number, seconds: number, reducedMotion: boolean): number {
  return laneShown(lane, island) ? laneProgress(elapsed, seconds, reducedMotion) : 0;
}

export function laneShown(lane: Pick<LaneRoute, 'islands'>, island: (story: string) => number): boolean {
  return lane.islands.every(story => island(story) >= 1);
}

export const LANE_SPEED = 250;

export function laneDrawSeconds(length: number): number {
  return length / LANE_SPEED;
}

export function advanceLaneClock(elapsed: number, delta: number): number {
  return elapsed + Math.max(0, Math.min(0.08, delta));
}

export function laneProgress(elapsed: number, seconds: number, reducedMotion: boolean): number {
  if (reducedMotion || seconds <= 0) return 1;
  return Math.min(1, Math.max(0, elapsed / seconds));
}

export type HeadRange = readonly [number, number];

const stretchKey = (colour: string, a: Vector3, b: Vector3) => {
  const at = (p: Vector3) => `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`;
  return [colour, ...[at(a), at(b)].sort()].join('|');
};

export function laneHeads(lanes: readonly Pick<LaneRoute, 'from' | 'to' | 'colour' | 'points'>[]): HeadRange[][] {
  const walks = lanes.map(lane => {
    const distances = [0];
    for (let i = 1; i < lane.points.length; i++) distances.push(distances[i - 1]! + lane.points[i]!.distanceTo(lane.points[i - 1]!));
    return distances;
  });
  const name = (i: number) => `${lanes[i]!.from}->${lanes[i]!.to}`;
  const leaders = new Map<string, { lane: number; reaches: number }>();
  lanes.forEach((lane, l) => lane.points.slice(1).forEach((point, i) => {
    const key = stretchKey(lane.colour, lane.points[i]!, point), reaches = walks[l]![i]!, leader = leaders.get(key);
    if (!leader || reaches < leader.reaches - 1e-9 || (Math.abs(reaches - leader.reaches) <= 1e-9 && name(l) < name(leader.lane))) {
      leaders.set(key, { lane: l, reaches });
    }
  }));
  return lanes.map((lane, l) => {
    const ranges: [number, number][] = [];
    lane.points.slice(1).forEach((point, i) => {
      if (leaders.get(stretchKey(lane.colour, lane.points[i]!, point))!.lane !== l) return;
      const [from, to] = [walks[l]![i]!, walks[l]![i + 1]!], last = ranges.at(-1);
      if (last && Math.abs(last[1] - from) < 1e-9) last[1] = to;
      else ranges.push([from, to]);
    });
    return ranges;
  });
}

const HEAD_FADE = 3;

export function laneHead(elapsed: number, length: number, heads: readonly HeadRange[], reducedMotion: boolean): number {
  if (reducedMotion || elapsed <= 0) return 0;
  const front = Math.min(length, elapsed * LANE_SPEED);
  const led = Math.max(0, ...heads.map(([from, to]) => from > 0 && front < from ? 0
    : Math.min(from > 0 ? (front - from) / HEAD_FADE : 1, 1 - (front - to) / HEAD_FADE, 1)));
  return led * Math.min(1, Math.max(0, 1 - (elapsed - laneDrawSeconds(length)) / 0.4));
}

export function roadDrawSeconds(length: number): number {
  return Math.min(1.2, Math.max(0.28, 0.15 + length / 600));
}
