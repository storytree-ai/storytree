// Capability 1 · Scene layout

import type { Pt } from './hex.js';
import type { NodeRec, TrailIsland } from './trail-types.js';

export function rimDistance(isl: TrailIsland, x: number, y: number): number {
  const disc = Math.hypot(x - isl.x, y - isl.y) - isl.r;
  if (!isl.outline) return disc;
  let d = Infinity;
  let inside = false;
  for (const ring of isl.outline) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[j]!;
      const b = ring[i]!;
      if ((b.y > y) !== (a.y > y) && x < ((a.x - b.x) * (y - b.y)) / (a.y - b.y) + b.x) inside = !inside;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
      const e = Math.hypot(x - (a.x + u * dx), y - (a.y + u * dy));
      if (e < d) d = e;
    }
  }
  return inside ? -d : d;
}

function nearestOnSegment(a: Pt, b: Pt, x: number, y: number): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
  return { x: a.x + u * dx, y: a.y + u * dy };
}

export function rimPoint(isl: TrailIsland, x: number, y: number, bx: number, by: number): Pt {
  if (!isl.outline) return { x: isl.x + bx * isl.r, y: isl.y + by * isl.r };
  let best: Pt = { x: isl.x, y: isl.y };
  let bd = Infinity;
  for (const ring of isl.outline) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const q = nearestOnSegment(ring[j]!, ring[i]!, x, y);
      const d = Math.hypot(q.x - x, q.y - y);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
  }
  return best;
}

export function rimReach(isl: TrailIsland, bx: number, by: number): number {
  if (!isl.outline) return isl.r;
  let far = 0;
  for (const ring of isl.outline) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[j]!;
      const b = ring[i]!;
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const den = bx * ey - by * ex;
      if (Math.abs(den) < 1e-12) continue;
      const ax = a.x - isl.x;
      const ay = a.y - isl.y;
      const along = (ax * ey - ay * ex) / den;
      const u = (ax * by - ay * bx) / den;
      if (along > far && u >= 0 && u <= 1) far = along;
    }
  }
  return far;
}

export function circleCrossing(a: NodeRec, b: NodeRec, isl: TrailIsland): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const fx = a.x - isl.x;
  const fy = a.y - isl.y;
  const qa = dx * dx + dy * dy;
  const qb = 2 * (fx * dx + fy * dy);
  const qc = fx * fx + fy * fy - isl.r * isl.r;
  const disc = qb * qb - 4 * qa * qc;
  let tt = 0.5;
  if (qa > 1e-12 && disc >= 0) {
    const sq = Math.sqrt(disc);
    const t1 = (-qb - sq) / (2 * qa);
    const t2 = (-qb + sq) / (2 * qa);
    tt = t1 >= 0 && t1 <= 1 ? t1 : Math.min(1, Math.max(0, t2));
  }
  return { x: a.x + dx * tt, y: a.y + dy * tt };
}

export function outlineCrossing(a: NodeRec, b: NodeRec, isl: TrailIsland): Pt {
  let lo = 0;
  let hi = 1;
  const inA = rimDistance(isl, a.x, a.y) < 0;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    const inMid = rimDistance(isl, a.x + (b.x - a.x) * mid, a.y + (b.y - a.y) * mid) < 0;
    if (inMid === inA) lo = mid;
    else hi = mid;
  }
  const tt = (lo + hi) / 2;
  return { x: a.x + (b.x - a.x) * tt, y: a.y + (b.y - a.y) * tt };
}
