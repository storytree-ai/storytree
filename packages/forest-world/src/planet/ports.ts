import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import type { CoastPoint } from '../coast-clip.js';
import { islandOwn, type ForestScene } from '../scene.js';
import { onIslandSurface } from './island-surface.js';
import { laneRoutes, type LaneRoute, type LitLink } from './lanes.js';
import type { PlanetPathways } from './pathways.js';
import { plateTransform, type PlanetSpot } from './planet.js';

type P = { x: number; z: number };

export const PORT = {
  berth: 3,
  house: { along: 2.4, half: 2.0, height: 1.6 },
  tower: { side: 1.4, height: 3.3, cap: 1.75, capDepth: 0.35, apart: 0.6 },
  small: 0.8,
} as const;
const LIBRARY_LAND = 24105;
const MERGE = 8, SNAP = 10, OUT = 10;
const IN_STEPS = 10;

export interface SeaPort {
  dock: CoastPoint;
  out: P; across: P;
  size: number;
  berth: P;
  links: string[];
}
export interface SelectedIsland { story: string; spot: PlanetSpot; radius: number }

export function litIsland(scene: ForestScene, lit: readonly LitLink[]): string | undefined {
  const lane = lit[0];
  if (lane === undefined) return undefined;
  const own = lane.dir === 'up' ? lane.from : lane.to;
  return scene.islands.find(island => islandOwn(island).includes(own))?.story;
}

export function seaLanes(plan: Pick<PlanetPathways, 'plates' | 'lanes'>, lit: readonly LitLink[], selected: SelectedIsland | undefined): { lanes: LaneRoute[]; ports: SeaPort[] } {
  const lanes = laneRoutes(plan.lanes, lit), plate = selected && plan.plates.get(selected.story);
  if (selected === undefined || plate === undefined) return { lanes, ports: [] };
  const scale = Math.sqrt(landArea(plate.coast) / LIBRARY_LAND);
  const transform = plateTransform(selected.spot, selected.radius), at = new Vector3(...transform.position), back = transform.quaternion.clone().invert();
  const toLocal = (w: Vector3) => w.clone().sub(at).applyQuaternion(back);
  const toWorld = (l: Vector3) => l.clone().applyQuaternion(transform.quaternion).add(at);
  const docks = plan.lanes.docks.filter(dock => dock.story === selected.story);
  const ashore = lanes.flatMap((lane, i) => {
    const dock = docks.find(d => lane.links.some(link => d.links.includes(link)));
    if (dock === undefined) return [];
    const keys = lane.links.filter(link => dock.links.includes(link));
    const inward = lane.points.at(-1)!.distanceTo(dock.point) <= lane.points[0]!.distanceTo(dock.point);
    const walk = lane.points.map((_, k) => inward ? k : lane.points.length - 1 - k);
    return [{ i, keys, dock, walk, local: lane.points.map(toLocal) }];
  });
  const landing = docks.map(dock => ({ dock, here: ashore.filter(a => a.dock === dock) })).filter(d => d.here.length > 0)
    .sort((a, b) => b.here.length - a.here.length);
  const kept: { dock: (typeof docks)[number]; here: typeof ashore; links: string[] }[] = [];
  for (const d of landing) {
    const near = kept.find(k => Math.hypot(k.dock.local.x - d.dock.local.x, k.dock.local.z - d.dock.local.z) < MERGE * scale);
    if (near) near.links.push(...d.here.flatMap(a => a.keys));
    else kept.push({ ...d, links: d.here.flatMap(a => a.keys) });
  }
  const ports = kept.map(({ dock, here, links }): SeaPort => {
    let ox = 0, oz = 0;
    for (const a of here) {
      let walked = 0, k = a.walk.length - 1;
      while (k > 0 && walked < OUT * scale) { walked += a.local[a.walk[k]!]!.distanceTo(a.local[a.walk[k - 1]!]!); k--; }
      const p = a.local[a.walk[k]!]!, l = Math.hypot(p.x - dock.local.x, p.z - dock.local.z) || 1;
      ox += (p.x - dock.local.x) / l; oz += (p.z - dock.local.z) / l;
    }
    const ol = Math.hypot(ox, oz), out = ol > 1e-9 ? { x: ox / ol, z: oz / ol } : unit(dock.local);
    return { dock: dock.local, out, across: { x: -out.z, z: out.x }, size: (links.length > 1 ? 1 : PORT.small) * scale,
      berth: { x: dock.local.x + out.x * PORT.berth * scale, z: dock.local.z + out.z * PORT.berth * scale }, links };
  });
  const ended = [...lanes];
  for (const a of ashore) {
    const port = ports.find(p => p.links.includes(a.keys[0]!))!, lane = lanes[a.i]!;
    const off = (k: number) => { const p = a.local[a.walk[k]!]!; return Math.hypot(p.x - port.berth.x, p.z - port.berth.z); };
    let ci = a.walk.findIndex((_, k) => off(k) < SNAP * scale);
    if (ci < 0) ci = a.walk.reduce((best, _, k) => off(k) < off(best) ? k : best, 0);
    const r0 = a.local[a.walk[ci]!]!, rb = new Vector3(port.berth.x, r0.y, port.berth.z), width = lane.widths[a.walk[ci]!]!;
    const points = a.walk.slice(0, ci + 1).map(k => lane.points[k]!), widths = a.walk.slice(0, ci + 1).map(k => lane.widths[k]!);
    const stretches = a.walk.slice(0, ci + 1).map(k => lane.stretches[k]);
    const prev = ci > 0 ? a.local[a.walk[ci - 1]!]! : undefined, tl = prev ? Math.hypot(r0.x - prev.x, r0.z - prev.z) : 0;
    const d = Math.hypot(rb.x - r0.x, rb.z - r0.z) * 0.4;
    const t = prev && tl > 1e-9 ? { x: (r0.x - prev.x) / tl, z: (r0.z - prev.z) / tl } : { x: -port.out.x, z: -port.out.z };
    const c1 = { x: r0.x + t.x * d, z: r0.z + t.z * d }, c2 = { x: rb.x + port.out.x * d, z: rb.z + port.out.z * d };
    for (let k = 1; k <= IN_STEPS; k++) {
      const u = k / IN_STEPS, w = [(1 - u) ** 3, 3 * u * (1 - u) ** 2, 3 * u * u * (1 - u), u ** 3] as const;
      points.push(toWorld(new Vector3(w[0] * r0.x + w[1] * c1.x + w[2] * c2.x + w[3] * rb.x, r0.y, w[0] * r0.z + w[1] * c1.z + w[2] * c2.z + w[3] * rb.z)));
      widths.push(width);
      stretches.push(undefined);
    }
    if (a.walk[0] !== 0) { points.reverse(); widths.reverse(); stretches.reverse(); }
    const length = points.slice(1).reduce((sum, p, k) => sum + p.distanceTo(points[k]!), 0);
    ended[a.i] = { ...lane, points, widths, stretches, length, width: Math.min(...widths) };
  }
  return { lanes: ended, ports };
}

const unit = (p: P): P => { const l = Math.hypot(p.x, p.z) || 1; return { x: p.x / l, z: p.z / l }; };

function landArea(coast: readonly (readonly CoastPoint[])[]): number {
  const area = (ring: readonly CoastPoint[]) => Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + p.x * q.z - q.x * p.z; }, 0)) / 2;
  return coast.reduce((sum, ring) => sum + (coast.filter(other => other !== ring && inside(ring[0]!, other)).length % 2 === 0 ? area(ring) : -area(ring)), 0);
}
function inside(p: P, ring: readonly P[]): boolean {
  let into = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a.z > p.z) !== (b.z > p.z) && p.x < (b.x - a.x) * (p.z - a.z) / (b.z - a.z) + a.x) into = !into;
  }
  return into;
}

const LOOK = { body: '#9aa2a8', ink: '#1b2024', paper: '#f3efe4', roof: '#2a3036', face: 0.62, lit: 0.84, away: 0.56, shadow: 0.35, reach: 0.8 } as const;
const LIGHT = unit({ x: -1, z: -1 });

export function portMarks(ports: readonly SeaPort[], radius: number): Group {
  const group = new Group();
  group.name = 'sea-ports';
  const surface = onIslandSurface(radius), ground = (p: P) => surface(p).y;
  const black = new Color('#000'), body = new Color(LOOK.body), ink = new Color(LOOK.ink), paper = new Color(LOOK.paper), roof = new Color(LOOK.roof);
  const shade = (base: Color, facing: P) => { const f = unit(facing), k = (f.x * LIGHT.x + f.z * LIGHT.z + 1) / 2; return base.clone().multiplyScalar(LOOK.away + (LOOK.lit - LOOK.away) * k); };
  const rect = (c: P, u: P, n: P, along: number, half: number): P[] =>
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({ x: c.x + u.x * along * i! + n.x * half * j!, z: c.z + u.z * along * i! + n.z * half * j! }));
  ports.forEach((port, i) => {
    const { out: u, across: n, size: k } = port, top = ground(port.dock);
    const part = (name: string) => {
      const pos: number[] = [], col: number[] = [];
      const tri = (pts: [number, number, number][], c: Color) => { for (const p of pts) { pos.push(...p); col.push(c.r, c.g, c.b); } };
      return {
        flat(pts: P[], y: number, c: Color) { for (let j = 1; j + 1 < pts.length; j++) tri([pts[0]!, pts[j]!, pts[j + 1]!].map(p => [p.x, y, p.z]), c); },
        walls(foot: P[], y0: number | undefined, y1: number, c: Color) {
          const cx = foot.reduce((s, p) => s + p.x, 0) / foot.length, cz = foot.reduce((s, p) => s + p.z, 0) / foot.length;
          const lo = (p: P) => y0 ?? ground(p) - 0.1;
          foot.forEach((a, j) => {
            const b = foot[(j + 1) % foot.length]!, face = shade(c, { x: (a.x + b.x) / 2 - cx, z: (a.z + b.z) / 2 - cz });
            tri([[a.x, lo(a), a.z], [b.x, lo(b), b.z], [b.x, y1, b.z], [a.x, lo(a), a.z], [b.x, y1, b.z], [a.x, y1, a.z]], face);
          });
        },
        done() {
          const geometry = new BufferGeometry();
          geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
          geometry.setAttribute('color', new Float32BufferAttribute(col, 3));
          const mesh = new Mesh(geometry, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }));
          mesh.name = name;
          mesh.renderOrder = 6;
          mesh.raycast = () => {};
          group.add(mesh);
        },
      };
    };
    const shadow = (name: string, foot: P[], tall: number) => {
      const away = { x: -LIGHT.x * tall * LOOK.reach, z: -LIGHT.z * tall * LOOK.reach };
      const pts = [...foot, ...foot.map(p => ({ x: p.x + away.x, z: p.z + away.z }))];
      const c = pts.reduce((s, p) => ({ x: s.x + p.x / pts.length, z: s.z + p.z / pts.length }), { x: 0, z: 0 });
      pts.sort((p, q) => Math.atan2(p.z - c.z, p.x - c.x) - Math.atan2(q.z - c.z, q.x - c.x));
      const pos: number[] = [];
      pts.forEach((p, j) => { const q = pts[(j + 1) % pts.length]!; for (const v of [c, p, q]) pos.push(v.x, ground(v) + 0.05, v.z); });
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
      const mesh = new Mesh(geometry, new MeshBasicMaterial({ color: black, transparent: true, opacity: LOOK.shadow, depthWrite: false, side: DoubleSide }));
      mesh.name = name;
      mesh.renderOrder = 5;
      mesh.raycast = () => {};
      group.add(mesh);
    };
    const ha = PORT.house.along * k / 2, hh = PORT.house.half * k, tall = PORT.house.height * k;
    const hc = { x: port.dock.x - u.x * (ha + 0.15), z: port.dock.z - u.z * (ha + 0.15) }, foot = rect(hc, u, n, ha, hh);
    shadow(`port-shadow:${i}:house`, foot, tall);
    const house = part(`port-house:${i}`);
    house.walls(foot, undefined, top + tall, body);
    house.flat(foot, top + tall, roof);
    house.flat(rect(hc, u, n, ha * LOOK.face, hh - ha * (1 - LOOK.face)), top + tall + 0.02, paper);
    house.walls(rect({ x: hc.x - u.x * (ha + 0.02), z: hc.z - u.z * (ha + 0.02) }, u, n, 0.02, 0.32 * k), undefined, top + tall * 0.55, ink.clone().lerp(black, 0.2));
    house.done();
    const ts = PORT.tower.side * k / 2, tt = PORT.tower.height * k, cap = PORT.tower.cap * k / 2, capFrom = top + tt - PORT.tower.capDepth * k;
    for (const side of [-1, 1]) {
      const reach = (hh + PORT.tower.apart * k + ts) * side, tc = { x: hc.x + n.x * reach, z: hc.z + n.z * reach };
      const base = rect(tc, u, n, ts, ts), capped = rect(tc, u, n, cap, cap);
      shadow(`port-shadow:${i}:tower:${side}`, base, tt);
      const tower = part(`port-tower:${i}:${side}`);
      tower.walls(base, undefined, capFrom, body);
      tower.walls(capped, capFrom, top + tt, ink.clone().lerp(body, 0.25));
      tower.flat(capped, top + tt, ink);
      tower.flat(rect(tc, u, n, cap * LOOK.face, cap * LOOK.face), top + tt + 0.02, paper);
      tower.done();
    }
  });
  return group;
}
