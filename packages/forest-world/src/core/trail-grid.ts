// Capability 1 · Scene layout

import { HEX_R } from './hex.js';
import { hash, rand01 } from './rng.js';
import { rimDistance } from './trail-rim.js';
import type { TrailIsland, TrailTuning } from './trail-types.js';

export function resolveTuning(o?: Partial<TrailTuning>): TrailTuning {
  const clearance = o?.clearance ?? 0.6 * HEX_R;
  return {
    cellSize: o?.cellSize ?? HEX_R / 2,
    clearance,
    falloff: o?.falloff ?? 2.5 * HEX_R,
    falloffCost: o?.falloffCost ?? 6,
    noiseAmp: o?.noiseAmp ?? 0.15,
    turnPenalty: o?.turnPenalty ?? 0.5,
    reuseDiscount: o?.reuseDiscount ?? 0.22,
    discountFloor: o?.discountFloor ?? 0.05,
    reuseHaloRadius: o?.reuseHaloRadius ?? 2,
    reuseHaloInner: o?.reuseHaloInner ?? 1.2,
    reuseHaloOuter: o?.reuseHaloOuter ?? 1.0,
    dockMergeGap: o?.dockMergeGap ?? Math.PI / 3,
    dockMergeSpan: o?.dockMergeSpan ?? (5 * Math.PI) / 9,
    reclusterOnApproach: o?.reclusterOnApproach ?? true,
    approachProbe: o?.approachProbe ?? clearance + 4 * (o?.cellSize ?? HEX_R / 2),
    interiorCost: o?.interiorCost ?? 40,
    meanderAmp: Math.min(o?.meanderAmp ?? 0.22 * clearance, 0.95 * clearance),
    meanderWavelength: o?.meanderWavelength ?? 4 * HEX_R,
    meanderTaper: o?.meanderTaper ?? 4 * HEX_R,
    meanderClearInner: o?.meanderClearInner ?? clearance,
    meanderClearOuter: o?.meanderClearOuter ?? clearance + 2 * (o?.cellSize ?? HEX_R / 2),
    junctionWeld: o?.junctionWeld ?? 1.4 * (o?.cellSize ?? HEX_R / 2),
  };
}

export interface Grid {
  ox: number;
  oy: number;
  cs: number;
  cols: number;
  rows: number;
  cost: Float64Array;
  blockA: Int32Array;
  blockB: Int32Array;
  blockC: Int32Array;
  interior: Int32Array;
}

export function buildGrid(islands: readonly TrailIsland[], seed: string, t: TrailTuning): Grid {
  const margin = t.clearance + t.falloff + 2 * t.cellSize;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const isl of islands) {
    minX = Math.min(minX, isl.x - isl.r);
    minY = Math.min(minY, isl.y - isl.r);
    maxX = Math.max(maxX, isl.x + isl.r);
    maxY = Math.max(maxY, isl.y + isl.r);
  }
  const ox = minX - margin;
  const oy = minY - margin;
  const cols = Math.max(1, Math.ceil((maxX + margin - ox) / t.cellSize));
  const rows = Math.max(1, Math.ceil((maxY + margin - oy) / t.cellSize));
  const n = cols * rows;
  const cost = new Float64Array(n);
  const blockA = new Int32Array(n).fill(-1);
  const blockB = new Int32Array(n).fill(-1);
  const blockC = new Int32Array(n).fill(-1);
  const interior = new Int32Array(n).fill(-1);
  for (let iy = 0; iy < rows; iy++) {
    const cy = oy + (iy + 0.5) * t.cellSize;
    for (let ix = 0; ix < cols; ix++) {
      const idx = iy * cols + ix;
      const cx = ox + (ix + 0.5) * t.cellSize;
      let surplusMin = Infinity;
      let bA = -1;
      let bAd = Infinity;
      let bB = -1;
      let bBd = Infinity;
      let bC = -1;
      let bCd = Infinity;
      let intIdx = -1;
      let intD = Infinity;
      for (let k = 0; k < islands.length; k++) {
        const isl = islands[k];
        if (!isl) continue;
        let rim = Math.hypot(cx - isl.x, cy - isl.y) - isl.r;
        if (isl.outline && rim < t.clearance + t.falloff) rim = rimDistance(isl, cx, cy);
        surplusMin = Math.min(surplusMin, rim - t.clearance);
        if (rim <= t.clearance) {
          if (rim < bAd) {
            bC = bB;
            bCd = bBd;
            bB = bA;
            bBd = bAd;
            bA = k;
            bAd = rim;
          } else if (rim < bBd) {
            bC = bB;
            bCd = bBd;
            bB = k;
            bBd = rim;
          } else if (rim < bCd) {
            bC = k;
            bCd = rim;
          }
        }
        if (rim < 0 && rim < intD) {
          intIdx = k;
          intD = rim;
        }
      }
      let c = 1 + t.noiseAmp * rand01(hash(`${seed}:c:${idx}`));
      if (surplusMin < t.falloff) {
        const f = 1 - Math.max(0, surplusMin) / t.falloff;
        c += t.falloffCost * f * f;
      }
      cost[idx] = c;
      blockA[idx] = bA;
      blockB[idx] = bB;
      blockC[idx] = bC;
      interior[idx] = intIdx;
    }
  }
  return { ox, oy, cs: t.cellSize, cols, rows, cost, blockA, blockB, blockC, interior };
}

export function blockedFor(grid: Grid, idx: number, fi: number, ti: number): boolean {
  const a = grid.blockA[idx] ?? -1;
  const b = grid.blockB[idx] ?? -1;
  const c = grid.blockC[idx] ?? -1;
  if (
    (a !== -1 && a !== fi && a !== ti) ||
    (b !== -1 && b !== fi && b !== ti) ||
    (c !== -1 && c !== fi && c !== ti)
  ) {
    return true;
  }
  const ii = grid.interior[idx] ?? -1;
  return ii !== -1 && (ii === fi || ii === ti);
}

const SQRT2 = Math.SQRT2;

const DIRS: readonly { dx: number; dy: number; len: number }[] = [
  { dx: 1, dy: 0, len: 1 },
  { dx: -1, dy: 0, len: 1 },
  { dx: 0, dy: 1, len: 1 },
  { dx: 0, dy: -1, len: 1 },
  { dx: 1, dy: 1, len: SQRT2 },
  { dx: 1, dy: -1, len: SQRT2 },
  { dx: -1, dy: 1, len: SQRT2 },
  { dx: -1, dy: -1, len: SQRT2 },
];

class OpenHeap {
  f = new Float64Array(1024);
  g = new Float64Array(1024);
  i = new Int32Array(1024);
  size = 0;

  private less(a: number, b: number): boolean {
    const { f, g, i } = this;
    if (f[a] !== f[b]) return f[a]! < f[b]!;
    if (g[a] !== g[b]) return g[a]! < g[b]!;
    return i[a]! < i[b]!;
  }

  private swap(a: number, b: number): void {
    const { f, g, i } = this;
    const tf = f[a]!, tg = g[a]!, ti = i[a]!;
    f[a] = f[b]!; g[a] = g[b]!; i[a] = i[b]!;
    f[b] = tf; g[b] = tg; i[b] = ti;
  }

  push(f: number, g: number, i: number): void {
    if (this.size === this.f.length) {
      const grow = <T extends Float64Array | Int32Array>(old: T, make: (n: number) => T): T => { const next = make(old.length * 2); next.set(old); return next; };
      this.f = grow(this.f, n => new Float64Array(n));
      this.g = grow(this.g, n => new Float64Array(n));
      this.i = grow(this.i, n => new Int32Array(n));
    }
    let at = this.size++;
    this.f[at] = f; this.g[at] = g; this.i[at] = i;
    while (at > 0) {
      const p = (at - 1) >> 1;
      if (!this.less(at, p)) break;
      this.swap(at, p);
      at = p;
    }
  }

  pop(top: { g: number; i: number }): boolean {
    if (this.size === 0) return false;
    top.g = this.g[0]!;
    top.i = this.i[0]!;
    const n = --this.size;
    if (n === 0) return true;
    this.f[0] = this.f[n]!; this.g[0] = this.g[n]!; this.i[0] = this.i[n]!;
    let at = 0;
    for (;;) {
      const l = 2 * at + 1;
      const r = l + 1;
      let m = at;
      if (l < n && this.less(l, m)) m = l;
      if (r < n && this.less(r, m)) m = r;
      if (m === at) break;
      this.swap(m, at);
      at = m;
    }
    return true;
  }
}

export interface AstarState {
  g: Float64Array;
  parent: Int32Array;
  dirAt: Int8Array;
  seen: Int32Array;
  closed: Int32Array;
  gen: number;
}

export function runAstar(
  grid: Grid,
  st: AstarState,
  t: TrailTuning,
  start: number,
  goal: number,
  fi: number,
  ti: number,
  cave: boolean,
): number[] | null {
  st.gen++;
  const gen = st.gen;
  const { cols, rows, cost } = grid;
  const cellCost = (idx: number): number => {
    if (!blockedFor(grid, idx, fi, ti)) return cost[idx] ?? 1;
    return cave ? t.interiorCost : Infinity;
  };
  if (cellCost(start) === Infinity || cellCost(goal) === Infinity) return null;
  if (start === goal) return [start];
  const gx = goal % cols;
  const gy = (goal / cols) | 0;
  const hScale = Math.min(1, t.discountFloor);
  const hOf = (ix: number, iy: number): number => {
    const dx = Math.abs(ix - gx);
    const dy = Math.abs(iy - gy);
    const mn = Math.min(dx, dy);
    return (Math.max(dx, dy) + (SQRT2 - 1) * mn) * hScale;
  };
  const open = new OpenHeap();
  const e = { g: 0, i: 0 };
  st.seen[start] = gen;
  st.closed[start] = 0;
  st.g[start] = 0;
  st.parent[start] = -1;
  st.dirAt[start] = -1;
  open.push(hOf(start % cols, (start / cols) | 0), 0, start);
  let found = false;
  while (open.pop(e)) {
    const cur = e.i;
    if (st.closed[cur] === gen) continue;
    if (e.g !== st.g[cur]) continue;
    st.closed[cur] = gen;
    if (cur === goal) {
      found = true;
      break;
    }
    const cx = cur % cols;
    const cyi = (cur / cols) | 0;
    const cCur = cellCost(cur);
    const inDir = st.dirAt[cur] ?? -1;
    for (let di = 0; di < DIRS.length; di++) {
      const dd = DIRS[di]!;
      const nx = cx + dd.dx;
      const ny = cyi + dd.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (st.closed[ni] === gen) continue;
      const cNb = cellCost(ni);
      if (cNb === Infinity) continue;
      if (dd.dx !== 0 && dd.dy !== 0) {
        if (cellCost(cyi * cols + nx) === Infinity || cellCost(ny * cols + cx) === Infinity) continue;
      }
      const turn = inDir !== -1 && inDir !== di ? t.turnPenalty : 0;
      const ng = (st.g[cur] ?? 0) + dd.len * 0.5 * (cCur + cNb) + turn;
      if (st.seen[ni] === gen && ng >= (st.g[ni] ?? Infinity)) continue;
      st.seen[ni] = gen;
      st.g[ni] = ng;
      st.parent[ni] = cur;
      st.dirAt[ni] = di;
      open.push(ng + hOf(nx, ny), ng, ni);
    }
  }
  if (!found) return null;
  const path: number[] = [];
  for (let cur = goal; cur !== -1; cur = st.parent[cur] ?? -1) path.push(cur);
  path.reverse();
  return path;
}

export function makeAstarState(nCells: number): AstarState {
  return {
    g: new Float64Array(nCells),
    parent: new Int32Array(nCells),
    dirAt: new Int8Array(nCells),
    seen: new Int32Array(nCells),
    closed: new Int32Array(nCells),
    gen: 0,
  };
}
