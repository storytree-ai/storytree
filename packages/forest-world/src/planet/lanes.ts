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

function alongChain(plan: Pick<PlanetLanes, 'segments'>, chain: readonly { id: string; reversed: boolean }[]): { points: Vector3[]; widths: number[]; stretches: string[]; length: number; width: number } {
  const segments = new Map(plan.segments.map(segment => [segment.id, segment]));
  const points: Vector3[] = [], widths: number[] = [], stretches: string[] = [];
  for (const ref of chain) {
    const segment = segments.get(ref.id)!;
    for (const point of ref.reversed ? [...segment.points].reverse() : segment.points) {
      if (points.length === 0 || points.at(-1)!.distanceTo(point) > 1e-9) {
        points.push(point);
        widths.push(LANE_STRAND.width);
        stretches.push(ref.id);
      }
    }
  }
  const length = points.slice(1).reduce((sum, point, i) => sum + point.distanceTo(points[i]!), 0);
  return { points, widths, stretches, length, width: LANE_STRAND.width };
}

type Ref = readonly [string, boolean];
type Lane = Pick<LaneRoute, 'points' | 'stretches'>;
interface Run { id: string; reversed: boolean; first: number; last: number; start: number; end: number; joined: boolean }
interface Laid { arc: number[]; runs: Run[]; chain: Ref[] }

const smooth = (t: number) => t * t * (3 - 2 * t);
const FAN = 9 * SEA_LANE_ONE, FADE = 40, BLEND = 26 * PIXEL, SMOOTHING = 6 * PIXEL + 0.2, LOOK = 25, HEADING = 12;

export function strandPoints(plan: Pick<PlanetLanes, 'segments'>, routes: readonly Lane[], scale: number): Vector3[][] {
  const segments = new Map(plan.segments.map(segment => {
    const along = [0];
    for (let i = 1; i < segment.points.length; i++) along.push(along[i - 1]! + segment.points[i]!.distanceTo(segment.points[i - 1]!));
    return [segment.id, { points: segment.points, along, length: along.at(-1)! }] as const;
  }));
  const at = (id: string, distance: number): Vector3 => {
    const { points, along, length } = segments.get(id)!, d = Math.max(0, Math.min(length, distance));
    let lo = 0, hi = points.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (along[mid]! <= d) lo = mid; else hi = mid; }
    return points[lo]!.clone().lerp(points[hi]!, (d - along[lo]!) / (along[hi]! - along[lo]! || 1));
  };
  const indexOn = (id: string, point: Vector3) => segments.get(id)!.points.findIndex(p => p.distanceTo(point) < 1e-6);
  const laid: Laid[] = routes.map(route => {
    const arc = [0];
    for (let i = 1; i < route.points.length; i++) arc.push(arc[i - 1]! + route.points[i]!.distanceTo(route.points[i - 1]!));
    const runs: Run[] = [];
    route.stretches.forEach((id, k) => {
      if (id === undefined || !segments.has(id)) return;
      const last = runs.at(-1);
      if (last !== undefined && last.id === id && last.last === k - 1) { last.last = k; last.end = arc[k]!; return; }
      const joined = last !== undefined && last.last === k - 1;
      runs.push({ id, reversed: false, first: k, last: k, start: joined ? arc[k - 1]! : arc[k]!, end: arc[k]!, joined });
    });
    for (const run of runs) {
      const from = indexOn(run.id, route.points[run.first]!), to = indexOn(run.id, route.points[run.last]!), size = segments.get(run.id)!.points.length;
      run.reversed = run.first === run.last ? from === 0 && size > 1 : to < from;
    }
    return { arc, runs, chain: runs.map(run => [run.id, run.reversed] as const) };
  });

  const walk = (chain: readonly Ref[], id: string, end: 0 | 1): Ref[] => {
    const k = chain.findIndex(ref => ref[0] === id), forward = (end === 1) !== chain[k]![1];
    return forward ? chain.slice(k + 1) : chain.slice(0, k).reverse().map(([i, r]) => [i, !r] as const);
  };
  const along = (list: readonly Ref[], distance: number): Vector3 => {
    let point = at(list[0]![0], 0);
    for (const [id, reversed] of list) {
      const { length } = segments.get(id)!;
      if (distance <= length) return at(id, reversed ? length - distance : distance);
      distance -= length;
      point = at(id, reversed ? 0 : length);
    }
    return point;
  };
  const side = (prev: Ref, wa: readonly Ref[], wb: readonly Ref[]) => {
    const { length } = segments.get(prev[0])!, reach = Math.min(HEADING, length);
    const from = at(prev[0], prev[1] ? 0 : length), back = at(prev[0], prev[1] ? reach : length - reach);
    const normal = from.clone().normalize(), flat = (v: Vector3) => v.addScaledVector(normal, -v.dot(normal));
    const heading = flat(from.clone().sub(back)).normalize(), right = heading.clone().cross(normal);
    const angle = (w: readonly Ref[]) => { const d = flat(along(w, LOOK).sub(from)); return Math.atan2(d.dot(right), d.dot(heading)); };
    return angle(wa) - angle(wb);
  };
  const compare = (id: string, a: Laid, b: Laid) => {
    let sum = 0;
    for (const end of [1, 0] as const) {
      const wa = walk(a.chain, id, end), wb = walk(b.chain, id, end);
      let prev: Ref = [id, end === 0], k = 0;
      while (wa[k] !== undefined && wb[k] !== undefined && wa[k]![0] === wb[k]![0]) prev = wa[k++]!;
      if (wa[k] === undefined || wb[k] === undefined) continue;
      sum += Math.sign(side(prev, wa.slice(k), wb.slice(k))) * (end === 1 ? 1 : -1);
    }
    return sum;
  };

  const gap = LANE_STRAND.gap * scale;
  const bundles = new Map<string, { place: Map<number, number>; step: number; half: number }>();
  for (const id of segments.keys()) {
    const riders = laid.flatMap((l, i) => l.runs.some(run => run.id === id) ? [i] : []);
    if (riders.length === 0) continue;
    const rank = new Map(riders.map(a => [a, riders.reduce((n, b) => n + (a === b ? 0 : compare(id, laid[a]!, laid[b]!)), 0)]));
    riders.sort((a, b) => rank.get(a)! - rank.get(b)! || a - b);
    const m = riders.length;
    const step = m < 2 ? 0 : (m - 1) * gap <= LANE_STRAND.fit ? gap : Math.max(0, restWidth(m) - LANE_STRAND.width) * scale / (m - 1);
    bundles.set(id, { place: new Map(riders.map((r, i) => [r, i])), step, half: (m - 1) / 2 * step });
  }

  return routes.map((route, r) => {
    const { arc, runs } = laid[r]!, n = route.points.length;
    if (runs.length === 0) return route.points.map(p => p.clone());
    const offsets = runs.map(run => { const b = bundles.get(run.id)!; return (b.place.get(r)! - (b.place.size - 1) / 2) * b.step * (run.reversed ? -1 : 1); });
    const first = runs[0]!.first, last = runs.at(-1)!.last, total = arc[last]! - arc[first]!;
    const fan = (id: string) => Math.max(FAN * scale, 4 * bundles.get(id)!.half);
    const offset = new Array<number>(n).fill(0);
    runs.forEach((run, i) => {
      const length = run.end - run.start, blend = Math.min(FADE, Math.max(BLEND * scale, bundles.get(run.id)!.half));
      for (let k = run.first; k <= run.last; k++) {
        const u = arc[k]! - run.start;
        let o = offsets[i]!;
        if (i > 0 && run.joined && u < blend) o = offsets[i - 1]! + (offsets[i]! - offsets[i - 1]!) * smooth(0.5 + 0.5 * u / blend);
        const next = runs[i + 1];
        if (next !== undefined && next.joined && length - u < blend) o += (offsets[i + 1]! - offsets[i]!) * smooth(0.5 - 0.5 * (length - u) / blend);
        const w = arc[k]! - arc[first]!, ease = Math.min(1, w / Math.min(fan(runs[0]!.id), total / 2), (total - w) / Math.min(fan(runs.at(-1)!.id), total / 2));
        offset[k] = o * smooth(Math.max(0, Number.isNaN(ease) ? 0 : ease));
      }
    });
    const radius = SMOOTHING * scale;
    const cumulative = [0];
    for (let k = 1; k < n; k++) cumulative.push(cumulative[k - 1]! + (offset[k - 1]! + offset[k]!) / 2 * (arc[k]! - arc[k - 1]!));
    const integral = (a: number) => {
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arc[mid]! <= a) lo = mid; else hi = mid; }
      const span = arc[hi]! - arc[lo]! || 1, t = a - arc[lo]!;
      return cumulative[lo]! + offset[lo]! * t + (offset[hi]! - offset[lo]!) / (2 * span) * t * t;
    };
    return route.points.map((p, k) => {
      if (k < first || k > last) return p.clone();
      const reach = Math.min(radius, arc[k]! - arc[first]!, arc[last]! - arc[k]!);
      const o = reach > 1e-9 ? (integral(arc[k]! + reach) - integral(arc[k]! - reach)) / (2 * reach) : offset[k]!;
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
