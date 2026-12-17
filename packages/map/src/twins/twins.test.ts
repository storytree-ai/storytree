import assert from "node:assert/strict";
import { test } from "node:test";

import type { NodeFunction } from "./functions.js";
import { twinList, type TwinPair } from "./twins.js";

const unit = (degrees: number): Float32Array => Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180));

function fn(node: string, file: string, name: string, extra: Partial<NodeFunction> = {}): NodeFunction {
  const shape = extra.shape ?? Array.from({ length: 50 }, (_, index) => `${node}/${file}:${name}:${index}`);
  return { node, file, line: 1, endLine: 20, name, tokens: shape.length, hash: `${node}/${file}/${name}`, code: `function ${name}() {}`, shape, calls: [], ...extra };
}

function vectors(entries: Readonly<Record<string, Float32Array>>): (candidate: NodeFunction) => Float32Array | undefined {
  return (candidate) => entries[`${candidate.file}:${candidate.name}`];
}

const label = (pair: TwinPair): string => [`${pair.a.file}:${pair.a.name}`, `${pair.b.file}:${pair.b.name}`].sort().join(" ~ ");
const labels = (pairs: readonly TwinPair[]): string[] => pairs.map(label).sort();

test("11.4 · a function is paired with its nearest neighbour when their descriptions' cosine is 0.88 or more, naming the description finder and the similarity, and a pair under it is not listed", () => {
  const a = fn("shop", "a.ts", "a");
  const b = fn("shop", "b.ts", "b");
  const c = fn("shop", "c.ts", "c");
  const far = fn("shop", "far.ts", "far");

  const pairs = twinList([a, b, c, far], vectors({ "a.ts:a": unit(0), "b.ts:b": unit(15), "c.ts:c": unit(28), "far.ts:far": unit(80) }));

  assert.deepEqual(labels(pairs), ["a.ts:a ~ b.ts:b", "b.ts:b ~ c.ts:c"], "a and c are 0.883 apart but each has a nearer neighbour");
  assert.deepEqual(pairs.map(({ found }) => found), [["description"], ["description"]]);
  const similarity = Object.fromEntries(pairs.map((pair) => [label(pair), pair.similarity!]));
  assert.ok(Math.abs(similarity["a.ts:a ~ b.ts:b"]! - Math.cos((15 * Math.PI) / 180)) < 1e-6);
  assert.ok(Math.abs(similarity["b.ts:b ~ c.ts:c"]! - Math.cos((13 * Math.PI) / 180)) < 1e-6);
  assert.deepEqual(pairs.map(label), ["b.ts:b ~ c.ts:c", "a.ts:a ~ b.ts:b"], "highest similarity first");
});

test("11.4 · the threshold is the caller's, and a function without a description pairs by description with none", () => {
  const a = fn("shop", "a.ts", "a");
  const b = fn("shop", "b.ts", "b");
  const c = fn("shop", "c.ts", "c");
  const known = vectors({ "a.ts:a": unit(0), "b.ts:b": unit(25) });

  assert.deepEqual(labels(twinList([a, b, c], known)), ["a.ts:a ~ b.ts:b"], "cosine 0.906 clears the default 0.88");
  assert.deepEqual(twinList([a, b, c], known, { threshold: 0.95 }), []);
  assert.deepEqual(labels(twinList([a, b, c], known, { threshold: 0.9 })), ["a.ts:a ~ b.ts:b"]);
});

test("11.4 · a function is never paired with one it contains, and the contained one's nearest candidate is another", () => {
  const outer = fn("shop", "a.ts", "outer", { line: 1, endLine: 30 });
  const inner = fn("shop", "a.ts", "inner", { line: 5, endLine: 10 });
  const other = fn("shop", "b.ts", "other");

  const pairs = twinList([outer, inner, other], vectors({ "a.ts:outer": unit(0), "a.ts:inner": unit(0), "b.ts:other": unit(10) }));

  assert.deepEqual(labels(pairs), ["a.ts:inner ~ b.ts:other", "a.ts:outer ~ b.ts:other"]);
});

test("11.4 · a pair where either function calls the other by name is dropped", () => {
  const caller = fn("shop", "a.ts", "caller", { calls: ["callee", "push"] });
  const callee = fn("shop", "b.ts", "callee");
  const apart = fn("shop", "c.ts", "apart", { calls: ["caller"] });
  const sibling = fn("shop", "d.ts", "sibling");
  const known = vectors({ "a.ts:caller": unit(0), "b.ts:callee": unit(1), "c.ts:apart": unit(90), "d.ts:sibling": unit(91) });

  assert.deepEqual(labels(twinList([caller, callee], known)), []);
  assert.deepEqual(labels(twinList([apart, caller], vectors({ "a.ts:caller": unit(0), "c.ts:apart": unit(2) }))), [], "the other direction too");
  assert.deepEqual(labels(twinList([apart, sibling], known)), ["c.ts:apart ~ d.ts:sibling"], "a pair that calls neither stays");
});

test("11.4 · functions with the same normalised shape or a near shape are structural twins, and a different size or shape is not", () => {
  const base = Array.from({ length: 60 }, (_, index) => `t${index}`);
  const oneChange = base.map((token, index) => (index === 30 ? "changed" : token));
  const threeChanges = base.map((token, index) => (index % 20 === 10 ? `changed${index}` : token));
  const small = base.slice(0, 40);

  const a = fn("shop", "a.ts", "a", { shape: base });
  const same = fn("shop", "b.ts", "same", { shape: base });
  const near = fn("shop", "c.ts", "near", { shape: oneChange });
  const distant = fn("shop", "d.ts", "distant", { shape: threeChanges });
  const smaller = fn("shop", "e.ts", "smaller", { shape: small });
  const none = vectors({});

  assert.deepEqual(twinList([a, same], none).map(({ found }) => found), [["structure"]]);
  assert.deepEqual(labels(twinList([a, near], none)), ["a.ts:a ~ c.ts:near"], "one token changed in 60 leaves Jaccard 0.80");
  assert.deepEqual(twinList([a, distant], none), [], "three changes leave Jaccard 0.51");
  assert.deepEqual(twinList([a, smaller], none), [], "a token count ratio of 0.67 is too far apart");
});

test("11.4 · two functions with the same name in different files are name twins, but not in one file and not when anonymous", () => {
  const a = fn("shop", "a.ts", "parse");
  const b = fn("shop", "b.ts", "parse");
  const sameFile = fn("shop", "a.ts", "parse", { line: 40, endLine: 60, shape: Array.from({ length: 50 }, (_, index) => `elsewhere:${index}`) });
  const anonA = fn("shop", "c.ts", "<anon>");
  const anonB = fn("shop", "d.ts", "<anon>");
  const none = vectors({});

  const pairs = twinList([a, b], none);
  assert.deepEqual(pairs.map(({ found }) => found), [["name"]]);
  assert.equal(pairs[0]!.similarity, undefined);
  assert.deepEqual(twinList([a, sameFile], none), []);
  assert.deepEqual(twinList([anonA, anonB], none), []);
});

test("11.4 · a pair found more than one way is listed once naming every finder, and pairs without a similarity come after those with one", () => {
  const shape = Array.from({ length: 60 }, (_, index) => `t${index}`);
  const a = fn("shop", "a.ts", "parse", { shape });
  const b = fn("shop", "b.ts", "parse", { shape });
  const c = fn("shop", "c.ts", "load");
  const d = fn("shop", "d.ts", "save");
  const e = fn("shop", "e.ts", "render");
  const f = fn("shop", "f.ts", "render");
  const known = vectors({ "a.ts:parse": unit(0), "b.ts:parse": unit(5), "c.ts:load": unit(60), "d.ts:save": unit(61) });

  const pairs = twinList([e, f, a, b, c, d], known);

  assert.deepEqual(pairs.map(label), ["c.ts:load ~ d.ts:save", "a.ts:parse ~ b.ts:parse", "e.ts:render ~ f.ts:render"]);
  assert.deepEqual(pairs.map(({ found }) => [...found].sort()), [["description"], ["description", "name", "structure"], ["name"]]);
  assert.deepEqual(pairs.map(({ similarity }) => similarity === undefined), [false, false, true]);
});

test("11.4 · pairs come highest similarity first whatever the order the functions are given in, and a pair with no similarity is last", () => {
  const render = [fn("shop", "x.ts", "render"), fn("shop", "y.ts", "render")];
  const low = [fn("shop", "l1.ts", "l1"), fn("shop", "l2.ts", "l2")];
  const mid = [fn("shop", "m1.ts", "m1"), fn("shop", "m2.ts", "m2")];
  const high = [fn("shop", "h1.ts", "h1"), fn("shop", "h2.ts", "h2")];
  const known = vectors({ "l1.ts:l1": unit(0), "l2.ts:l2": unit(25), "m1.ts:m1": unit(100), "m2.ts:m2": unit(110), "h1.ts:h1": unit(200), "h2.ts:h2": unit(203) });

  const ascending = twinList([...render, ...low, ...mid, ...high], known).map(label);
  const descending = twinList([...high, ...mid, ...low, ...render], known).map(label);

  const expected = ["h1.ts:h1 ~ h2.ts:h2", "m1.ts:m1 ~ m2.ts:m2", "l1.ts:l1 ~ l2.ts:l2", "x.ts:render ~ y.ts:render"];
  assert.deepEqual(ascending, expected);
  assert.deepEqual(descending, expected);
});

test("11.4 · functions in different nodes are never paired, whatever their descriptions, shapes and names", () => {
  const shape = Array.from({ length: 60 }, (_, index) => `t${index}`);
  const a = fn("shop", "a.ts", "parse", { shape });
  const b = fn("cart", "a.ts", "parse", { shape });

  assert.deepEqual(twinList([a, b], (candidate) => unit(candidate.node === "shop" ? 0 : 1)), []);
});
