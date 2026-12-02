import type { Link, LinkDock } from "./link-layout.js";
import type { Point, TerritoryMap } from "./territories.js";
import { TERRITORY_WORKER_META } from "./kept-layout.js";
import { MOUTH, far, route, widthOf } from "./island-route.js";

export { widthOf };

export type RoadSegment = { readonly pts: readonly Point[]; readonly links: readonly string[]; readonly width: number };
export type RoadGate = { readonly at: Point; readonly along: Point; readonly links: readonly string[]; readonly entrances: readonly string[]; readonly opening: number; readonly between: readonly [string, string] };
export type RoadPass = { readonly at: Point; readonly along: Point; readonly links: readonly string[]; readonly opening: number };
export type RoadPortal = { readonly at: Point; readonly border: Point; readonly along: Point; readonly into: Point; readonly links: readonly string[]; readonly width: number };
export type RoadTunnel = { readonly pts: readonly Point[]; readonly links: readonly string[] };
export type Settlement = { readonly at: Point; readonly roads: number; readonly size: number };
export type IslandRoads = { readonly segments: readonly RoadSegment[]; readonly junctions: readonly { at: Point; width: number }[]; readonly gates: readonly RoadGate[]; readonly passes: readonly RoadPass[]; readonly portals: readonly RoadPortal[]; readonly tunnels: readonly RoadTunnel[]; readonly towns: ReadonlyMap<string, Point>; readonly settlements: ReadonlyMap<string, Settlement> };
export type NameAnchor = { readonly capability: string; readonly title: string; readonly x: number; readonly z: number };

export const MOUTH_ROOM = MOUTH.room;
export const GATE_POSTS_APART = 2;

export const inTunnelMouth = (roads: Pick<IslandRoads, "portals">, gate: { readonly at: Point }): boolean => roads.portals.some((p) => far(p.border, gate.at) < 1e-6);

let routed = new WeakMap<TerritoryMap, { key: string; roads: IslandRoads }>();

export function islandRoads(map: TerritoryMap, links: readonly Link[], docks: readonly LinkDock[], names: readonly NameAnchor[]): IslandRoads {
  const key = JSON.stringify([links, docks, names]), known = routed.get(map);
  if (known?.key === key) return known.roads;
  const roads = route(map, links, docks, names);
  routed.set(map, { key, roads });
  return roads;
}

export type RoadsAsk = { readonly map: TerritoryMap; readonly links: readonly Link[]; readonly docks: readonly LinkDock[]; readonly names: readonly NameAnchor[]; readonly story?: string };
export type RoadsAnswer = { roads: IslandRoads } | { error: string };
export type IslandRouter = (ask: RoadsAsk, signal: AbortSignal) => Promise<IslandRoads>;

export function knownIslandRoads(ask: RoadsAsk): IslandRoads | undefined {
  const key = JSON.stringify([ask.links, ask.docks, ask.names]), known = routed.get(ask.map);
  if (known?.key === key) return known.roads;
  if (ask.story === undefined || unshelved.get(ask.map) === key) return undefined;
  if (roadShelf === null) roadShelf = roadsShelf();
  const stored = roadShelf?.read(ask.story);
  if (stored?.key === storedKey(ask)) {
    routed.set(ask.map, { key, roads: stored.roads });
    return stored.roads;
  }
  unshelved.set(ask.map, key);
  return undefined;
}

const ROUTING = 1;
const ROADS_KEY = "storytree.roads.";
export interface RoadsShelf { read(story: string): { key: string; roads: IslandRoads } | undefined; write(story: string, key: string, roads: IslandRoads): void }
let roadShelf: RoadsShelf | undefined | null = null;
let unshelved = new WeakMap<TerritoryMap, string>();

export function shelveRoadsOn(next: RoadsShelf | undefined): void {
  roadShelf = next; routed = new WeakMap(); unshelved = new WeakMap();
}

function storedKey(ask: RoadsAsk): string {
  return `routing ${ROUTING} ${hashOf(JSON.stringify([ask.map, ask.links, ask.docks, ask.names]))}`;
}

function hashOf(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

export function roadsShelf(storage: Pick<Storage, "getItem" | "setItem"> | undefined = pageStorage()): RoadsShelf | undefined {
  if (storage === undefined) return undefined;
  return {
    read(story) {
      try {
        const kept = JSON.parse(storage.getItem(ROADS_KEY + story) ?? "null") as { key?: unknown; roads?: Record<string, unknown> } | null;
        const roads = kept?.roads;
        if (typeof kept?.key !== "string" || roads === undefined || roads === null) return undefined;
        const lists = ["segments", "junctions", "gates", "passes", "portals", "tunnels", "towns", "settlements"] as const;
        if (!lists.every((part) => Array.isArray(roads[part]))) return undefined;
        return { key: kept.key, roads: { ...roads, towns: new Map(roads.towns as [string, Point][]), settlements: new Map(roads.settlements as [string, Settlement][]) } as unknown as IslandRoads };
      } catch { return undefined; }
    },
    write(story, key, roads) {
      try {
        storage.setItem(ROADS_KEY + story, JSON.stringify({ key, roads: { ...roads, towns: [...roads.towns], settlements: [...roads.settlements] } }));
      } catch {}
    },
  };
}

function pageStorage(): Storage | undefined {
  try { return (globalThis as { localStorage?: Storage }).localStorage; } catch { return undefined; }
}

export function answerRoads(ask: RoadsAsk): RoadsAnswer {
  try {
    return { roads: route(ask.map, ask.links, ask.docks, ask.names) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const listeners = new Set<() => void>();
let version = 0;
export function subscribeRoads(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const roadsVersion = (): number => version;

export const ROUTING_AT_ONCE = 2;
let routing = 0;
const waitingToRoute: (() => void)[] = [];
const routingFor = new Map<string, number>();
const routingListeners = new Set<() => void>();
let routingAt = 0;
export function islandsRouting(): ReadonlySet<string> {
  return new Set(routingFor.keys());
}
export function subscribeRouting(listener: () => void): () => void {
  routingListeners.add(listener);
  return () => { routingListeners.delete(listener); };
}
export const routingVersion = (): number => routingAt;
function counted(story: string, by: 1 | -1): void {
  const was = routingFor.get(story) ?? 0, now = was + by;
  if (now > 0) routingFor.set(story, now); else routingFor.delete(story);
  if ((was > 0) === (now > 0)) return;
  routingAt++;
  for (const listener of routingListeners) listener();
}
function inTurn(route: () => Promise<unknown>, signal: AbortSignal, story: string | undefined): void {
  let pending = story !== undefined && !signal.aborted;
  const settled = () => { if (!pending) return; pending = false; signal.removeEventListener("abort", settled); counted(story!, -1); };
  if (pending) { counted(story!, 1); signal.addEventListener("abort", settled); }
  const start = () => {
    if (signal.aborted) { settled(); next(); return; }
    routing++;
    let ended = false;
    const end = () => { if (ended) return; ended = true; routing--; signal.removeEventListener("abort", end); settled(); next(); };
    signal.addEventListener("abort", end);
    route().then(end, end);
  };
  if (routing < ROUTING_AT_ONCE) start(); else waitingToRoute.push(start);
}
function next(): void {
  if (routing < ROUTING_AT_ONCE) waitingToRoute.shift()?.();
}

export function islandRoadsWhenRouted(ask: RoadsAsk, router: IslandRouter, signal: AbortSignal): IslandRoads | undefined {
  const known = knownIslandRoads(ask);
  if (known !== undefined) return known;
  inTurn(() => router(ask, signal).then((roads) => {
    if (signal.aborted) return;
    routed.set(ask.map, { key: JSON.stringify([ask.links, ask.docks, ask.names]), roads });
    if (ask.story !== undefined) {
      if (roadShelf === null) roadShelf = roadsShelf();
      roadShelf?.write(ask.story, storedKey(ask), roads);
    }
    version++;
    for (const listener of listeners) listener();
  }, (error: unknown) => {
    if (!signal.aborted) console.error("forest territories: routing the island's roads failed", error);
  }), signal, ask.story);
  return undefined;
}

export const routeIslandOnThePage: IslandRouter = async (ask, signal) => {
  await new Promise<void>((resolve) => (globalThis.requestAnimationFrame ?? setTimeout)(() => setTimeout(resolve, 0)));
  if (signal.aborted) throw signal.reason;
  return islandRoads(ask.map, ask.links, ask.docks, ask.names);
};

export interface RoadsWorker {
  postMessage(message: { roads: RoadsAsk }): void;
  terminate(): void;
  onmessage: ((event: { data: RoadsAnswer }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export function routeIslandInWorker(start: () => RoadsWorker, fallback: IslandRouter = routeIslandOnThePage): IslandRouter {
  return (ask, signal) => {
    let worker: RoadsWorker;
    try { worker = start(); } catch (error) {
      console.error("forest territories: the territory worker could not start; routing the island's roads on the page", error);
      return fallback(ask, signal);
    }
    return new Promise<IslandRoads>((resolve, reject) => {
      const end = () => { worker.terminate(); signal.removeEventListener("abort", overtaken); };
      const overtaken = () => { end(); reject(signal.reason); };
      signal.addEventListener("abort", overtaken);
      worker.onmessage = ({ data }) => {
        end();
        if ("roads" in data) resolve(data.roads);
        else reject(new Error(data.error));
      };
      worker.onerror = (event) => {
        console.error("forest territories: the territory worker failed to load; routing the island's roads on the page", event);
        end();
        fallback(ask, signal).then(resolve, reject);
      };
      worker.postMessage({ roads: ask });
    });
  };
}

export function pageIslandRouter(page: Pick<Document, "querySelector"> | undefined = (globalThis as { document?: Document }).document): IslandRouter {
  const script = page?.querySelector(`meta[name="${TERRITORY_WORKER_META}"]`)?.getAttribute("content");
  return script ? routeIslandInWorker(() => new Worker(script) as unknown as RoadsWorker) : routeIslandOnThePage;
}

export type RoadMeasures = { readonly overThird: number; readonly overThirdBorders: number; readonly roadDrawn: number; readonly neighbours: number; readonly unrouted: number; readonly tunnels: number };

export function roadMeasures(map: TerritoryMap, links: readonly Link[], docks: readonly LinkDock[], names: readonly NameAnchor[]): RoadMeasures {
  let measures: Omit<RoadMeasures, "tunnels"> = { overThird: 0, overThirdBorders: 0, roadDrawn: 0, neighbours: 0, unrouted: 0 };
  const drawn = route(map, links, docks, names, (net, netLinks, tAt, borders) => {
    const pairs = new Set(borders.map((b) => [...b.pair].sort().join("|")));
    const length = (pts: readonly Point[]) => pts.reduce((s, p, i) => (i ? s + far(pts[i - 1]!, p) : 0), 0);
    let overThird = 0, overThirdBorders = 0, neighbours = 0;
    for (const l of netLinks) {
      if (l.kind !== "inside") continue;
      const way = net.ways.get(l.key) ?? [], seq: string[] = [];
      for (let i = 0; i + 1 < way.length; i++) { const t = tAt(way[i]!); if (t !== undefined && seq.at(-1) !== t) seq.push(t); }
      if (seq.some((t) => t !== l.fromT && t !== l.toT && t !== "open")) { overThird++; overThirdBorders += seq.length - 1; }
      if (pairs.has([l.fromT, l.toT].sort().join("|"))) neighbours++;
    }
    measures = { overThird, overThirdBorders, roadDrawn: net.segments.reduce((s, x) => s + length(x.pts), 0), neighbours, unrouted: net.unrouted.length };
  });
  return { ...measures, tunnels: drawn.tunnels.length };
}
