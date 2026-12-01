// Capability 1 · Scene layout

import type { Pt } from './hex.js';
import { hash } from './rng.js';
import { circleCrossing, outlineCrossing } from './trail-rim.js';
import { meanderSpline, resampleSegment, type ResampledSeg } from './trail-spline.js';
import {
  HIDDEN_MARK,
  SEP,
  SIG_JOIN,
  type NodeRec,
  type RoutedEdge,
  type TrailCave,
  type TrailEdgeOut,
  type TrailIsland,
  type TrailSegment,
  type TrailTuning,
} from './trail-types.js';

export function trailFillWidth(usage: number): number {
  return 1.2 + 1.8 * Math.sqrt(Math.max(0, usage));
}

function linkKeyOf(a: NodeRec, b: NodeRec): string {
  return a.key < b.key ? `${a.key}${SEP}${b.key}` : `${b.key}${SEP}${a.key}`;
}

function junctionNeighbours(routed: readonly RoutedEdge[]): { nbrs: Map<string, Set<string>>; posOf: Map<string, Pt> } {
  const nbrs = new Map<string, Set<string>>();
  const posOf = new Map<string, Pt>();
  for (const re of routed) {
    for (let i = 0; i < re.nodes.length; i++) {
      const nd = re.nodes[i]!;
      if (!posOf.has(nd.key)) posOf.set(nd.key, { x: nd.x, y: nd.y });
      if (nd.underOf !== -1) continue;
      const set = nbrs.get(nd.key) ?? nbrs.set(nd.key, new Set()).get(nd.key)!;
      const prev = re.nodes[i - 1];
      const next = re.nodes[i + 1];
      if (prev) set.add(prev.key);
      if (next) set.add(next.key);
    }
  }
  return { nbrs, posOf };
}

function findRoot(parent: Map<string, string>, k: string): string {
  let root = k;
  while (parent.get(root) !== root) root = parent.get(root)!;
  while (parent.get(k) !== root) {
    const up = parent.get(k)!;
    parent.set(k, root);
    k = up;
  }
  return root;
}

function unionRoots(parent: Map<string, string>, a: string, b: string): void {
  const ra = findRoot(parent, a);
  const rb = findRoot(parent, b);
  if (ra === rb) return;
  if (ra < rb) parent.set(rb, ra);
  else parent.set(ra, rb);
}

function weldParents(junctionKeys: readonly string[], posOf: Map<string, Pt>, weld: number): Map<string, string> {
  const parent = new Map<string, string>(junctionKeys.map((k) => [k, k]));
  const weld2 = weld * weld;
  for (let i = 0; i < junctionKeys.length; i++) {
    const a = posOf.get(junctionKeys[i]!)!;
    for (let j = i + 1; j < junctionKeys.length; j++) {
      const b = posOf.get(junctionKeys[j]!)!;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      if (dx * dx + dy * dy <= weld2) unionRoots(parent, junctionKeys[i]!, junctionKeys[j]!);
    }
  }
  return parent;
}

function canonPositions(
  junctionKeys: readonly string[],
  parent: Map<string, string>,
  posOf: Map<string, Pt>,
): Map<string, Pt> {
  const members = new Map<string, string[]>();
  for (const k of junctionKeys) {
    (members.get(findRoot(parent, k)) ?? members.set(findRoot(parent, k), []).get(findRoot(parent, k))!).push(k);
  }
  const canonPos = new Map<string, Pt>();
  for (const [root, ms] of members) {
    let sx = 0;
    let sy = 0;
    for (const m of ms) {
      const p = posOf.get(m)!;
      sx += p.x;
      sy += p.y;
    }
    canonPos.set(root, { x: sx / ms.length, y: sy / ms.length });
  }
  return canonPos;
}

function remapNodes(nodes: readonly NodeRec[], parent: Map<string, string>, canonPos: Map<string, Pt>): NodeRec[] {
  const mapped: NodeRec[] = nodes.map((nd) => {
    if (nd.underOf !== -1 || !parent.has(nd.key)) return nd;
    const root = findRoot(parent, nd.key);
    const cp = canonPos.get(root)!;
    return { key: root, x: cp.x, y: cp.y, underOf: -1 };
  });
  const out: NodeRec[] = [];
  for (const nd of mapped) {
    const prev = out[out.length - 1];
    if (prev && prev.key === nd.key) continue;
    if (out.length >= 2 && out[out.length - 2]!.key === nd.key) {
      out.pop();
      continue;
    }
    out.push(nd);
  }
  return out;
}

export function weldJunctions(routed: readonly RoutedEdge[], weld: number): void {
  const { nbrs, posOf } = junctionNeighbours(routed);
  const junctionKeys = [...nbrs.entries()].filter(([, s]) => s.size >= 3).map(([k]) => k).sort();
  if (junctionKeys.length <= 1) return;
  const parent = weldParents(junctionKeys, posOf, weld);
  const canonPos = canonPositions(junctionKeys, parent, posOf);
  for (const re of routed) re.nodes = remapNodes(re.nodes, parent, canonPos);
}

function linkSignatures(routed: readonly RoutedEdge[]): Map<string, string> {
  const linkEntries = new Map<string, Set<string>>();
  for (const re of routed) {
    for (let i = 0; i + 1 < re.nodes.length; i++) {
      const a = re.nodes[i]!;
      const b = re.nodes[i + 1]!;
      const entry = re.key + (a.underOf !== -1 || b.underOf !== -1 ? HIDDEN_MARK : '');
      const lk = linkKeyOf(a, b);
      let set = linkEntries.get(lk);
      if (!set) {
        set = new Set();
        linkEntries.set(lk, set);
      }
      set.add(entry);
    }
  }
  const sigOf = new Map<string, string>();
  for (const [lk, set] of linkEntries) sigOf.set(lk, [...set].sort().join(SIG_JOIN));
  return sigOf;
}

export interface SegRec {
  id: string;
  pts: Pt[];
  hidden: boolean;
  usage: number;
}

interface SegBook {
  segByCanon: Map<string, SegRec>;
  segOrder: SegRec[];
  segIdCount: Map<string, number>;
}

type ChainLink = { id: string; reversed: boolean };

function emitRun(book: SegBook, re: RoutedEdge, sigs: readonly string[], chain: ChainLink[], from: number, to: number): void {
  const run = re.nodes.slice(from, to + 1);
  const keys = run.map((nd) => nd.key);
  const fwd = keys.join(SEP);
  const rev = [...keys].reverse().join(SEP);
  const reversed = rev < fwd;
  const canonKey = reversed ? rev : fwd;
  let rec = book.segByCanon.get(canonKey);
  if (!rec) {
    const entries = (sigs[from] ?? '').split(SIG_JOIN).filter((x) => x.length > 0);
    const base = `t${hash(canonKey).toString(36)}`;
    const nth = book.segIdCount.get(base) ?? 0;
    book.segIdCount.set(base, nth + 1);
    rec = {
      id: nth === 0 ? base : `${base}-${nth + 1}`,
      pts: (reversed ? [...run].reverse() : run).map((nd) => ({ x: nd.x, y: nd.y })),
      hidden: entries.length > 0 && entries.every((x) => x.endsWith(HIDDEN_MARK)),
      usage: entries.length,
    };
    book.segByCanon.set(canonKey, rec);
    book.segOrder.push(rec);
  }
  chain.push({ id: rec.id, reversed });
}

function edgeChain(book: SegBook, re: RoutedEdge, sigOf: Map<string, string>): ChainLink[] {
  const linkCount = re.nodes.length - 1;
  const sigs: string[] = [];
  for (let l = 0; l < linkCount; l++) {
    sigs.push(sigOf.get(linkKeyOf(re.nodes[l]!, re.nodes[l + 1]!)) ?? '');
  }
  const chain: ChainLink[] = [];
  let runStart = 0;
  for (let l = 1; l < linkCount; l++) {
    if (sigs[l] !== sigs[l - 1]) {
      emitRun(book, re, sigs, chain, runStart, l);
      runStart = l;
    }
  }
  emitRun(book, re, sigs, chain, runStart, linkCount);
  return chain;
}

export function buildSegments(routed: readonly RoutedEdge[]): { segOrder: SegRec[]; edges: TrailEdgeOut[] } {
  const sigOf = linkSignatures(routed);
  const book: SegBook = { segByCanon: new Map(), segOrder: [], segIdCount: new Map() };
  const outEdges: TrailEdgeOut[] = [];
  for (const re of routed) {
    const chain = edgeChain(book, re, sigOf);
    const outEdge: TrailEdgeOut = { from: re.from, to: re.to, segments: chain };
    if (re.title !== undefined) outEdge.title = re.title;
    outEdges.push(outEdge);
  }
  return { segOrder: book.segOrder, edges: outEdges };
}

interface CaveAcc {
  islandId: string;
  x: number;
  y: number;
  bearing: number;
  edgeIds: Set<string>;
}

function addPortal(caveMap: Map<string, CaveAcc>, isl: TrailIsland, a: NodeRec, b: NodeRec, edgeKey: string): void {
  const key = `${isl.id}${SEP}${linkKeyOf(a, b)}`;
  let acc = caveMap.get(key);
  if (!acc) {
    const p = isl.outline ? outlineCrossing(a, b, isl) : circleCrossing(a, b, isl);
    acc = {
      islandId: isl.id,
      x: p.x,
      y: p.y,
      bearing: Math.atan2(p.y - isl.y, p.x - isl.x),
      edgeIds: new Set(),
    };
    caveMap.set(key, acc);
  }
  acc.edgeIds.add(edgeKey);
}

export function collectCaves(routed: readonly RoutedEdge[], islands: readonly TrailIsland[]): TrailCave[] {
  const caveMap = new Map<string, CaveAcc>();
  for (const re of routed) {
    const displayKey = `${re.from}->${re.to}`;
    for (let i = 0; i + 1 < re.nodes.length; i++) {
      const a = re.nodes[i]!;
      const b = re.nodes[i + 1]!;
      if (a.underOf === b.underOf) continue;
      if (a.underOf !== -1) addPortal(caveMap, islands[a.underOf]!, a, b, displayKey);
      if (b.underOf !== -1) addPortal(caveMap, islands[b.underOf]!, a, b, displayKey);
    }
  }
  return [...caveMap.values()].map((acc) => ({
    islandId: acc.islandId,
    x: acc.x,
    y: acc.y,
    bearing: acc.bearing,
    width: trailFillWidth(acc.edgeIds.size),
    edgeIds: [...acc.edgeIds].sort(),
  }));
}

export function meanderSegments(
  segOrder: readonly SegRec[],
  islands: readonly TrailIsland[],
  seed: string,
  t: TrailTuning,
): TrailSegment[] {
  const bases = segOrder.map((rec) => resampleSegment(rec.pts, t));
  const visibleBases = segOrder.map((rec, i) => (rec.hidden ? null : bases[i]!));
  return segOrder.map((rec, i) => {
    const others: ResampledSeg[] = [];
    for (let j = 0; j < visibleBases.length; j++) {
      const vb = visibleBases[j];
      if (j !== i && vb) others.push(vb);
    }
    const sm = meanderSpline(bases[i]!, rec.hidden, rec.id, islands, others, seed, t);
    return { id: rec.id, d: sm.d, points: sm.points, usage: rec.usage, hidden: rec.hidden };
  });
}
