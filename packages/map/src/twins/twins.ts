import type { NodeFunction } from "./functions.js";

export type TwinFinder = "description" | "structure" | "name";

export interface TwinPair {
  readonly a: NodeFunction;
  readonly b: NodeFunction;
  readonly similarity?: number;
  readonly found: readonly TwinFinder[];
}

export interface TwinOptions {
  readonly threshold?: number;
}

const NEAR = 0.7;
const SHINGLE = 6;

const contains = (outer: NodeFunction, inner: NodeFunction): boolean => outer.file === inner.file && outer.line <= inner.line && outer.endLine >= inner.endLine;

const related = (a: NodeFunction, b: NodeFunction): boolean => contains(a, b) || contains(b, a);

const callsEachOther = (a: NodeFunction, b: NodeFunction): boolean => a.calls.includes(b.name) || b.calls.includes(a.name);

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let squaresA = 0;
  let squaresB = 0;
  for (let index = 0; index < a.length; index++) {
    dot += a[index]! * b[index]!;
    squaresA += a[index]! * a[index]!;
    squaresB += b[index]! * b[index]!;
  }
  return dot / (Math.sqrt(squaresA) * Math.sqrt(squaresB));
}

function shinglesOf(shape: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (let start = 0; start + SHINGLE <= shape.length; start++) found.add(shape.slice(start, start + SHINGLE).join(" "));
  return found;
}

function sameStructure(a: NodeFunction, b: NodeFunction, shingles: (fn: NodeFunction) => Set<string>): boolean {
  if (Math.min(a.tokens, b.tokens) / Math.max(a.tokens, b.tokens) < NEAR) return false;
  if (a.shape.join(" ") === b.shape.join(" ")) return true;
  const [small, large] = [shingles(a), shingles(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  let shared = 0;
  for (const each of small) if (large.has(each)) shared++;
  return shared / (small.size + large.size - shared) >= NEAR;
}

export function twinList(functions: readonly NodeFunction[], vectorOf: (fn: NodeFunction) => Float32Array | undefined, options: TwinOptions = {}): TwinPair[] {
  const threshold = options.threshold ?? 0.88;
  const found = new Map<string, { a: NodeFunction; b: NodeFunction; similarity?: number; finders: Set<TwinFinder> }>();
  const note = (x: number, y: number, finder: TwinFinder, similarity?: number): void => {
    const [low, high] = x < y ? [x, y] : [y, x];
    const key = `${low},${high}`;
    const pair = found.get(key) ?? { a: functions[low]!, b: functions[high]!, finders: new Set<TwinFinder>() };
    pair.finders.add(finder);
    if (similarity !== undefined) pair.similarity = similarity;
    found.set(key, pair);
  };

  const shingled = new Map<NodeFunction, Set<string>>();
  const shingles = (fn: NodeFunction): Set<string> => shingled.get(fn) ?? shingled.set(fn, shinglesOf(fn.shape)).get(fn)!;
  const byNode = new Map<string, number[]>();
  functions.forEach((fn, index) => byNode.set(fn.node, [...(byNode.get(fn.node) ?? []), index]));

  for (const indices of byNode.values()) {
    const vectors = new Map(indices.flatMap((index) => {
      const vector = vectorOf(functions[index]!);
      return vector === undefined ? [] : [[index, vector] as const];
    }));
    for (const [index, vector] of vectors) {
      let nearest: { other: number; score: number } | undefined;
      for (const [other, otherVector] of vectors) {
        if (other === index || related(functions[index]!, functions[other]!)) continue;
        const score = cosine(vector, otherVector);
        if (nearest === undefined || score > nearest.score) nearest = { other, score };
      }
      if (nearest !== undefined && nearest.score >= threshold && !callsEachOther(functions[index]!, functions[nearest.other]!)) note(index, nearest.other, "description", nearest.score);
    }
    for (const [at, x] of indices.entries()) {
      for (const y of indices.slice(at + 1)) {
        const a = functions[x]!;
        const b = functions[y]!;
        if (related(a, b)) continue;
        if (sameStructure(a, b, shingles)) note(x, y, "structure");
        if (a.name === b.name && a.name !== "<anon>" && a.file !== b.file) note(x, y, "name");
      }
    }
  }

  const order: readonly TwinFinder[] = ["description", "structure", "name"];
  return [...found.values()]
    .map(({ a, b, similarity, finders }): TwinPair => ({ a, b, ...(similarity === undefined ? {} : { similarity }), found: order.filter((finder) => finders.has(finder)) }))
    .sort((x, y) => (y.similarity ?? -2) - (x.similarity ?? -2));
}
