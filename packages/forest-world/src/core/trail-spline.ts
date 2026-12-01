// Capability 1 · Scene layout

import type { Pt } from './hex.js';
import { hash, rand01 } from './rng.js';
import { rimDistance } from './trail-rim.js';
import type { TrailIsland, TrailTuning } from './trail-types.js';

function r2(v: number): string {
  const n = Math.round(v * 100) / 100;
  return (n === 0 ? 0 : n).toString();
}

export function crPathD(pts: readonly Pt[]): string {
  const first = pts[0];
  if (!first) return '';
  let d = `M ${r2(first.x)} ${r2(first.y)}`;
  for (let i = 0; i + 1 < pts.length; i++) {
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p0 = pts[i - 1] ?? p1;
    const p3 = pts[i + 2] ?? p2;
    const d1 = Math.sqrt(Math.hypot(p1.x - p0.x, p1.y - p0.y));
    const d2 = Math.sqrt(Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const d3 = Math.sqrt(Math.hypot(p3.x - p2.x, p3.y - p2.y));
    if (d2 < 1e-9) continue;
    let m1x: number;
    let m1y: number;
    let m2x: number;
    let m2y: number;
    if (d1 < 1e-6) {
      m1x = p2.x - p1.x;
      m1y = p2.y - p1.y;
    } else {
      m1x = d2 * ((p1.x - p0.x) / d1 - (p2.x - p0.x) / (d1 + d2) + (p2.x - p1.x) / d2);
      m1y = d2 * ((p1.y - p0.y) / d1 - (p2.y - p0.y) / (d1 + d2) + (p2.y - p1.y) / d2);
    }
    if (d3 < 1e-6) {
      m2x = p2.x - p1.x;
      m2y = p2.y - p1.y;
    } else {
      m2x = d2 * ((p2.x - p1.x) / d2 - (p3.x - p1.x) / (d2 + d3) + (p3.x - p2.x) / d3);
      m2y = d2 * ((p2.y - p1.y) / d2 - (p3.y - p1.y) / (d2 + d3) + (p3.y - p2.y) / d3);
    }
    const c1x = p1.x + m1x / 3;
    const c1y = p1.y + m1y / 3;
    const c2x = p2.x - m2x / 3;
    const c2y = p2.y - m2y / 3;
    d += ` C ${r2(c1x)} ${r2(c1y)} ${r2(c2x)} ${r2(c2y)} ${r2(p2.x)} ${r2(p2.y)}`;
  }
  return d;
}

export interface ResampledSeg {
  pts: Pt[];
  cum: number[];
  total: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function resampleSegment(rawPts: readonly Pt[], t: TrailTuning): ResampledSeg {
  const dedup: Pt[] = [];
  for (const p of rawPts) {
    const prev = dedup[dedup.length - 1];
    if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) < 1e-9) continue;
    dedup.push({ x: p.x, y: p.y });
  }
  const dec: Pt[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const p = dedup[i]!;
    if (i > 0 && i < dedup.length - 1) {
      const q = dec[dec.length - 1]!;
      const nxt = dedup[i + 1]!;
      const cross = (p.x - q.x) * (nxt.y - p.y) - (p.y - q.y) * (nxt.x - p.x);
      if (Math.abs(cross) < 1e-6) continue;
    }
    dec.push(p);
  }
  const step = Math.max(t.meanderWavelength / 3, t.cellSize);
  const pts: Pt[] = [{ x: dec[0]!.x, y: dec[0]!.y }];
  for (let i = 0; i + 1 < dec.length; i++) {
    const a = dec[i]!;
    const b = dec[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const nSub = Math.max(1, Math.round(len / step));
    for (let k = 1; k < nSub; k++) {
      const f = k / nSub;
      pts.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    }
    pts.push({ x: b.x, y: b.y });
  }
  const cum: number[] = [0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (i > 0) cum.push((cum[i - 1] ?? 0) + Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y));
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { pts, cum, total: cum[cum.length - 1] ?? 0, minX, minY, maxX, maxY };
}

function distSqPtSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let tt = l2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  tt = tt < 0 ? 0 : tt > 1 ? 1 : tt;
  const cx = ax + tt * dx;
  const cy = ay + tt * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

function distToOtherTrails(px: number, py: number, others: readonly ResampledSeg[], within: number): number {
  const w2 = within * within;
  let best = Infinity;
  for (const o of others) {
    if (px < o.minX - within || px > o.maxX + within || py < o.minY - within || py > o.maxY + within) continue;
    for (let i = 0; i + 1 < o.pts.length; i++) {
      const a = o.pts[i]!;
      const b = o.pts[i + 1]!;
      const d2 = distSqPtSeg(px, py, a.x, a.y, b.x, b.y);
      if (d2 < best) best = d2;
      if (best <= w2) return Math.sqrt(best);
    }
  }
  return best === Infinity ? Infinity : Math.sqrt(best);
}

interface MeanderedSegment {
  points: Pt[];
  d: string;
}

export function meanderSpline(
  base: ResampledSeg,
  hidden: boolean,
  segId: string,
  islands: readonly TrailIsland[],
  others: readonly ResampledSeg[],
  seed: string,
  t: TrailTuning,
): MeanderedSegment {
  const pts: Pt[] = base.pts.map((p) => ({ x: p.x, y: p.y }));
  if (!hidden && pts.length > 2) {
    const s = base.cum;
    const total = base.total;
    const clearSpan = t.meanderClearOuter - t.meanderClearInner;
    for (let i = 1; i + 1 < pts.length; i++) {
      const bp = base.pts[i]!;
      let nearIsland = false;
      for (const isl of islands) {
        if (rimDistance(isl, bp.x, bp.y) < t.clearance) {
          nearIsland = true;
          break;
        }
      }
      if (nearIsland) continue;
      const distEnd = Math.min(s[i] ?? 0, total - (s[i] ?? 0));
      const fEnd = t.meanderTaper > 0 ? Math.min(1, distEnd / t.meanderTaper) : 1;
      let fOther = 1;
      if (clearSpan > 0) {
        const dOther = distToOtherTrails(bp.x, bp.y, others, t.meanderClearOuter);
        fOther = dOther >= t.meanderClearOuter ? 1 : Math.max(0, (dOther - t.meanderClearInner) / clearSpan);
      }
      const scale = Math.min(fEnd, fOther);
      if (scale < 1e-3) continue;
      const ph = (s[i] ?? 0) / t.meanderWavelength;
      const k0 = Math.floor(ph);
      const f = ph - k0;
      const u = f * f * (3 - 2 * f);
      const n0 = rand01(hash(`${seed}:w:${segId}:${k0}`)) * 2 - 1;
      const n1 = rand01(hash(`${seed}:w:${segId}:${k0 + 1}`)) * 2 - 1;
      const off = t.meanderAmp * scale * (n0 + (n1 - n0) * u);
      const pa = pts[i - 1]!;
      const pb = pts[i + 1]!;
      const tx = pb.x - pa.x;
      const ty = pb.y - pa.y;
      const tl = Math.hypot(tx, ty);
      if (tl < 1e-9) continue;
      const p = pts[i]!;
      p.x += (-ty / tl) * off;
      p.y += (tx / tl) * off;
    }
  }
  return { points: pts, d: crPathD(pts) };
}
