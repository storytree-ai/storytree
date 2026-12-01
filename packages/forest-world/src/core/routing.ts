// Capability 1 · Scene layout

import type { Pt } from './hex.js';
import { LAND_CAMERA_ELEVATION_DEG, projectGround } from './camera.js';
import { blockedFor, buildGrid, makeAstarState, resolveTuning, runAstar, type AstarState, type Grid } from './trail-grid.js';
import { rimDistance, rimPoint, rimReach } from './trail-rim.js';
import { buildSegments, collectCaves, meanderSegments, weldJunctions } from './trail-segments.js';
import { crPathD } from './trail-spline.js';
import {
  SEP,
  type NodeRec,
  type RoutedEdge,
  type TrailCave,
  type TrailEdgeIn,
  type TrailIsland,
  type TrailNetwork,
  type TrailSegment,
  type TrailTuning,
} from './trail-types.js';

export type {
  TrailIsland,
  TrailEdgeIn,
  TrailTuning,
  TrailSegment,
  TrailCave,
  TrailEdgeOut,
  TrailNetwork,
} from './trail-types.js';
export { trailFillWidth } from './trail-segments.js';
export { crPathD } from './trail-spline.js';

type Dropped = { from: string; to: string };
type Bearing = { bx: number; by: number };

interface Cand {
  key: string;
  from: string;
  to: string;
  title: string | undefined;
  fi: number;
  ti: number;
  chord: number;
}

function islandIndex(islands: readonly TrailIsland[]): Map<string, number> {
  const byId = new Map<string, number>();
  islands.forEach((isl, i) => {
    if (!byId.has(isl.id)) byId.set(isl.id, i);
  });
  return byId;
}

function finishDropped(dropped: readonly Dropped[]): Dropped[] {
  const seen = new Set<string>();
  const out: Dropped[] = [];
  for (const d of dropped) {
    const k = `${d.from}${SEP}${d.to}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(d);
  }
  out.sort((p, q) =>
    p.from !== q.from ? (p.from < q.from ? -1 : 1) : p.to < q.to ? -1 : p.to > q.to ? 1 : 0,
  );
  return out;
}

function canonicalCandidates(
  islands: readonly TrailIsland[],
  edges: readonly TrailEdgeIn[],
  byId: Map<string, number>,
  dropped: Dropped[],
): Cand[] {
  const cands: Cand[] = [];
  for (const e of edges) {
    const fi = byId.get(e.from);
    const ti = byId.get(e.to);
    if (fi === undefined || ti === undefined) {
      dropped.push({ from: e.from, to: e.to });
      continue;
    }
    if (fi === ti) continue;
    const a = islands[fi]!;
    const b = islands[ti]!;
    cands.push({
      key: `${e.from}${SEP}${e.to}`,
      from: e.from,
      to: e.to,
      title: e.title,
      fi,
      ti,
      chord: Math.hypot(b.x - a.x, b.y - a.y),
    });
  }
  cands.sort((p, q) => {
    if (p.chord !== q.chord) return q.chord - p.chord;
    if (p.key !== q.key) return p.key < q.key ? -1 : 1;
    const pt = p.title ?? '';
    const qt = q.title ?? '';
    return pt < qt ? -1 : pt > qt ? 1 : 0;
  });
  const canon: Cand[] = [];
  for (const c of cands) {
    const prev = canon[canon.length - 1];
    if (prev && prev.key === c.key) continue;
    canon.push(c);
  }
  return canon;
}

function cellIndexAt(grid: Grid, x: number, y: number): number {
  const ix = Math.min(grid.cols - 1, Math.max(0, Math.floor((x - grid.ox) / grid.cs)));
  const iy = Math.min(grid.rows - 1, Math.max(0, Math.floor((y - grid.oy) / grid.cs)));
  return iy * grid.cols + ix;
}

function centerOf(grid: Grid, idx: number): Pt {
  return {
    x: grid.ox + ((idx % grid.cols) + 0.5) * grid.cs,
    y: grid.oy + (((idx / grid.cols) | 0) + 0.5) * grid.cs,
  };
}

function dockCellAt(grid: Grid, isl: TrailIsland, bx: number, by: number, fi: number, ti: number): number {
  const rad = rimReach(isl, bx, by) + 0.75 * grid.cs;
  const idx0 = cellIndexAt(grid, isl.x + bx * rad, isl.y + by * rad);
  if (!blockedFor(grid, idx0, fi, ti)) return idx0;
  const base = Math.atan2(by, bx);
  const steps = Math.max(16, Math.ceil((2 * Math.PI * rad) / grid.cs));
  for (let k = 1; k <= steps >> 1; k++) {
    for (const s of [1, -1] as const) {
      const ang = base + (s * k * 2 * Math.PI) / steps;
      const out = isl.outline ? rimReach(isl, Math.cos(ang), Math.sin(ang)) + 0.75 * grid.cs : rad;
      const idx = cellIndexAt(grid, isl.x + Math.cos(ang) * out, isl.y + Math.sin(ang) * out);
      if (!blockedFor(grid, idx, fi, ti)) return idx;
    }
  }
  return idx0;
}

interface Approach {
  edgeKey: string;
  bx: number;
  by: number;
  ang: number;
}

function pushApproach(incident: Map<number, Approach[]>, islIdx: number, edgeKey: string, tx: number, ty: number): void {
  const L = Math.hypot(tx, ty);
  const bx = L < 1e-9 ? 1 : tx / L;
  const by = L < 1e-9 ? 0 : ty / L;
  const arr = incident.get(islIdx);
  const rec: Approach = { edgeKey, bx, by, ang: Math.atan2(by, bx) };
  if (arr) arr.push(rec);
  else incident.set(islIdx, [rec]);
}

function clusterDocks(incident: Map<number, Approach[]>, t: TrailTuning): Map<string, Bearing> {
  const dockBearing = new Map<string, Bearing>();
  for (const [islIdx, appsRaw] of incident) {
    const apps = [...appsRaw].sort((p, q) =>
      p.ang !== q.ang ? p.ang - q.ang : p.edgeKey < q.edgeKey ? -1 : p.edgeKey > q.edgeKey ? 1 : 0,
    );
    const n = apps.length;
    const assign = (members: Approach[]): void => {
      let sx = 0;
      let sy = 0;
      for (const m of members) {
        sx += m.bx;
        sy += m.by;
      }
      const L = Math.hypot(sx, sy);
      const bx = L < 1e-9 ? members[0]!.bx : sx / L;
      const by = L < 1e-9 ? members[0]!.by : sy / L;
      for (const m of members) dockBearing.set(`${islIdx}${SEP}${m.edgeKey}`, { bx, by });
    };
    if (n === 1) {
      assign(apps);
      continue;
    }
    let cut = 0;
    let widest = -1;
    for (let i = 0; i < n; i++) {
      const a0 = apps[i]!.ang;
      const a1 = apps[(i + 1) % n]!.ang + (i + 1 === n ? 2 * Math.PI : 0);
      const gap = a1 - a0;
      if (gap > widest) {
        widest = gap;
        cut = (i + 1) % n;
      }
    }
    const order: Approach[] = [];
    for (let i = 0; i < n; i++) order.push(apps[(cut + i) % n]!);
    const base = order[0]!.ang;
    const un = order.map((a) => {
      let d = a.ang - base;
      while (d < 0) d += 2 * Math.PI;
      return d;
    });
    let start = 0;
    for (let i = 1; i < order.length; i++) {
      const gap = un[i]! - un[i - 1]!;
      const span = un[i]! - un[start]!;
      if (gap > t.dockMergeGap || span > t.dockMergeSpan) {
        assign(order.slice(start, i));
        start = i;
      }
    }
    assign(order.slice(start));
  }
  return dockBearing;
}

function chordIncident(canon: readonly Cand[], islands: readonly TrailIsland[]): Map<number, Approach[]> {
  const incident = new Map<number, Approach[]>();
  for (const c of canon) {
    const A = islands[c.fi]!;
    const B = islands[c.ti]!;
    pushApproach(incident, c.fi, c.key, B.x - A.x, B.y - A.y);
    pushApproach(incident, c.ti, c.key, A.x - B.x, A.y - B.y);
  }
  return incident;
}

interface RouteCtx {
  islands: readonly TrailIsland[];
  canon: readonly Cand[];
  st: AstarState;
  t: TrailTuning;
  dropped: Dropped[];
}

function chordUnit(A: TrailIsland, B: TrailIsland): { ux: number; uy: number } {
  let ux = B.x - A.x;
  let uy = B.y - A.y;
  const chordLen = Math.hypot(ux, uy);
  if (chordLen < 1e-9) {
    ux = 1;
    uy = 0;
  } else {
    ux /= chordLen;
    uy /= chordLen;
  }
  return { ux, uy };
}

function ringDiscount(t: TrailTuning, R: number, c: number): number {
  const frac = R <= 1 ? t.reuseHaloInner : t.reuseHaloInner + (t.reuseHaloOuter - t.reuseHaloInner) * ((c - 1) / (R - 1));
  return t.reuseDiscount + (1 - t.reuseDiscount) * frac;
}

function discountAroundPath(grid: Grid, t: TrailTuning, path: readonly number[]): void {
  const R = Math.max(1, Math.round(t.reuseHaloRadius));
  const onPath = new Set<number>(path);
  const ringOf = new Map<number, number>();
  for (const ci of path) {
    const ix = ci % grid.cols;
    const iy = (ci / grid.cols) | 0;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const cheb = Math.max(Math.abs(dx), Math.abs(dy));
        if (cheb === 0) continue;
        const nx = ix + dx;
        const ny = iy + dy;
        if (nx < 0 || ny < 0 || nx >= grid.cols || ny >= grid.rows) continue;
        const ni = ny * grid.cols + nx;
        if (onPath.has(ni)) continue;
        const disc = ringDiscount(t, R, cheb);
        const prev = ringOf.get(ni);
        if (prev === undefined || disc < prev) ringOf.set(ni, disc);
      }
    }
  }
  for (const ci of onPath) grid.cost[ci] = Math.max(t.discountFloor, (grid.cost[ci] ?? 1) * t.reuseDiscount);
  for (const [ni, disc] of ringOf) grid.cost[ni] = Math.max(t.discountFloor, (grid.cost[ni] ?? 1) * disc);
}

function rimNode(grid: Grid, isl: TrailIsland, cell: number, fx: number, fy: number): NodeRec {
  const p = centerOf(grid, cell);
  let bx = p.x - isl.x;
  let by = p.y - isl.y;
  const l = Math.hypot(bx, by);
  if (l < 1e-9) {
    bx = fx;
    by = fy;
  } else {
    bx /= l;
    by /= l;
  }
  return { key: `r:${isl.id}:${cell}`, ...rimPoint(isl, p.x, p.y, bx, by), underOf: -1 };
}

function edgeNodes(grid: Grid, A: TrailIsland, B: TrailIsland, path: readonly number[], ux: number, uy: number): NodeRec[] {
  const nodes: NodeRec[] = [];
  nodes.push(rimNode(grid, A, path[0]!, ux, uy));
  for (const ci of path) {
    const p = centerOf(grid, ci);
    nodes.push({
      key: `c:${ci}`,
      x: p.x,
      y: p.y,
      underOf: grid.interior[ci] ?? -1,
    });
  }
  nodes.push(rimNode(grid, B, path[path.length - 1]!, -ux, -uy));
  return nodes;
}

function routeOne(ctx: RouteCtx, grid: Grid, c: Cand, dockBearing: Map<string, Bearing>): RoutedEdge | null {
  const { islands, st, t } = ctx;
  const A = islands[c.fi]!;
  const B = islands[c.ti]!;
  const { ux, uy } = chordUnit(A, B);
  const dbA = dockBearing.get(`${c.fi}${SEP}${c.key}`) ?? { bx: ux, by: uy };
  const dbB = dockBearing.get(`${c.ti}${SEP}${c.key}`) ?? { bx: -ux, by: -uy };
  const start = dockCellAt(grid, A, dbA.bx, dbA.by, c.fi, c.ti);
  const goal = dockCellAt(grid, B, dbB.bx, dbB.by, c.fi, c.ti);
  let path = runAstar(grid, st, t, start, goal, c.fi, c.ti, false);
  if (!path) path = runAstar(grid, st, t, start, goal, c.fi, c.ti, true);
  if (!path) {
    ctx.dropped.push({ from: c.from, to: c.to });
    return null;
  }
  discountAroundPath(grid, t, path);
  const nodes = edgeNodes(grid, A, B, path, ux, uy);
  return { key: c.key, from: c.from, to: c.to, title: c.title, nodes };
}

function routePass(ctx: RouteCtx, grid: Grid, dockBearing: Map<string, Bearing>): RoutedEdge[] {
  const routed: RoutedEdge[] = [];
  for (const c of ctx.canon) {
    const re = routeOne(ctx, grid, c, dockBearing);
    if (re) routed.push(re);
  }
  return routed;
}

function approachFrom(re: RoutedEdge, isl: TrailIsland, fromStart: boolean, probe: number): { x: number; y: number } {
  const N = re.nodes.length;
  for (let k = 0; k < N; k++) {
    const nd = re.nodes[fromStart ? k : N - 1 - k]!;
    if (rimDistance(isl, nd.x, nd.y) > probe) return nd;
  }
  return re.nodes[fromStart ? N - 1 : 0]!;
}

function approachIncident(
  routed: readonly RoutedEdge[],
  islands: readonly TrailIsland[],
  byId: Map<string, number>,
  probe: number,
): Map<number, Approach[]> {
  const apprIncident = new Map<number, Approach[]>();
  for (const re of routed) {
    const fi = byId.get(re.from);
    const ti = byId.get(re.to);
    if (fi === undefined || ti === undefined) continue;
    const A = islands[fi]!;
    const B = islands[ti]!;
    const pa = approachFrom(re, A, true, probe);
    const pb = approachFrom(re, B, false, probe);
    pushApproach(apprIncident, fi, re.key, pa.x - A.x, pa.y - A.y);
    pushApproach(apprIncident, ti, re.key, pb.x - B.x, pb.y - B.y);
  }
  return apprIncident;
}

export function routeTrails(
  islands: readonly TrailIsland[],
  edges: readonly TrailEdgeIn[],
  seed: string,
  tuning?: Partial<TrailTuning>,
): TrailNetwork {
  const t = resolveTuning(tuning);
  const byId = islandIndex(islands);
  const dropped: Dropped[] = [];
  const canon = canonicalCandidates(islands, edges, byId, dropped);
  if (islands.length === 0 || canon.length === 0) {
    return { segments: [], edges: [], caves: [], dropped: finishDropped(dropped) };
  }
  let grid = buildGrid(islands, seed, t);
  const freshCost = grid.cost.slice();
  const ctx: RouteCtx = { islands, canon, st: makeAstarState(grid.cols * grid.rows), t, dropped };
  let routed = routePass(ctx, grid, clusterDocks(chordIncident(canon, islands), t));
  if (t.reclusterOnApproach) {
    const apprIncident = approachIncident(routed, islands, byId, t.approachProbe);
    grid = { ...grid, cost: freshCost };
    routed = routePass(ctx, grid, clusterDocks(apprIncident, t));
  }
  if (t.junctionWeld > 0) weldJunctions(routed, t.junctionWeld);
  const { segOrder, edges: outEdges } = buildSegments(routed);
  const caves = collectCaves(routed, islands);
  const segments = meanderSegments(segOrder, islands, seed, t);
  return { segments, edges: outEdges, caves, dropped: finishDropped(dropped) };
}

export function projectTrailNetwork(
  network: TrailNetwork,
  islands: readonly TrailIsland[],
  elevationDeg: number = LAND_CAMERA_ELEVATION_DEG,
): TrailNetwork {
  const centreOf = new Map<string, Pt>();
  for (const isl of islands) {
    if (!centreOf.has(isl.id)) centreOf.set(isl.id, projectGround({ x: isl.x, y: isl.y }, elevationDeg));
  }
  const segments: TrailSegment[] = network.segments.map((seg) => {
    const points = seg.points.map((p) => projectGround(p, elevationDeg));
    return { ...seg, points, d: crPathD(points) };
  });
  const caves: TrailCave[] = network.caves.map((cave) => {
    const p = projectGround({ x: cave.x, y: cave.y }, elevationDeg);
    const centre = centreOf.get(cave.islandId) ?? p;
    return { ...cave, x: p.x, y: p.y, bearing: Math.atan2(p.y - centre.y, p.x - centre.x) };
  });
  return { ...network, segments, caves };
}
