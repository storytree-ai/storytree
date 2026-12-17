import type { Point } from "./territories.js";

export function toSegment(p: Point, a: Point, b: Point): number {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
}

export function inConvex(p: Point, loop: readonly Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < loop.length; i++) {
    const [a, b] = [loop[i]!, loop[(i + 1) % loop.length]!];
    const cross = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
    if (Math.abs(cross) < 1e-12) continue;
    if (sign !== 0 && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return true;
}

export function segmentInConvex(from: Point, to: Point, loop: readonly Point[]): { from: Point; to: Point }[] {
  const turn = Math.sign(loop.reduce((sum, p, at) => { const q = loop[(at + 1) % loop.length]!; return sum + p.x * q.z - q.x * p.z; }, 0));
  let [enter, leave] = [0, 1];
  for (let i = 0; i < loop.length; i++) {
    const [a, b] = [loop[i]!, loop[(i + 1) % loop.length]!];
    const side = (p: Point) => turn * ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x));
    const [sf, st] = [side(from), side(to)];
    if (sf < 0 && st < 0) return [];
    if (sf < 0) enter = Math.max(enter, sf / (sf - st));
    else if (st < 0) leave = Math.min(leave, sf / (sf - st));
  }
  if (leave - enter < 1e-9) return [];
  const at = (t: number): Point => ({ x: from.x + t * (to.x - from.x), z: from.z + t * (to.z - from.z) });
  return [{ from: at(enter), to: at(leave) }];
}
