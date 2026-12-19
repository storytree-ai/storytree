import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeTwins } from "./merge.js";
import type { NodeFunction } from "./functions.js";
import type { Step, StepFunction, StepPair } from "./steps.js";
import type { TwinPair } from "./twins.js";

const place = (file: string, name: string, line = 1, endLine = 10): StepFunction => ({ file, line, endLine, name });

const nodeFunction = (at: StepFunction): NodeFunction => ({ node: "shop", ...at, tokens: 50, hash: `${at.file}:${at.name}`, code: `function ${at.name}() {}`, shape: [], calls: [] });

const step = (fn: number, code: string): Step => ({ fn, kind: "statement", line: 2, endLine: 2, code, tokens: [code] });

const described = (a: StepFunction, b: StepFunction, similarity: number | undefined, found: TwinPair["found"] = ["description"]): TwinPair => ({
  a: nodeFunction(a),
  b: nodeFunction(b),
  ...(similarity === undefined ? {} : { similarity }),
  found,
});

const stepped = (a: StepFunction, b: StepFunction, weight: number, shared: readonly string[] = ["alpha", "beta"]): StepPair => ({
  a,
  b,
  stepA: step(0, `${a.name}(alpha, beta)`),
  stepB: step(1, `${b.name}(alpha, beta)`),
  weight,
  overlap: 0.8,
  shared,
});

const left = place("src/left.ts", "left");
const right = place("src/right.ts", "right");

test("11.9 · a pair both passes find is listed once, labelled both, with the description similarity and finders and the steps pass's shared step", () => {
  const pairs = mergeTwins([described(left, right, 0.93, ["description", "structure"])], [stepped(left, right, 31.5, ["alpha", "beta", "gamma"])]);

  assert.equal(pairs.length, 1);
  const [pair] = pairs;
  assert.equal(pair!.pass, "both");
  assert.deepEqual(pair!.a, left);
  assert.deepEqual(pair!.b, right);
  assert.equal(pair!.similarity, 0.93);
  assert.deepEqual(pair!.found, ["description", "structure"]);
  assert.equal(pair!.step!.weight, 31.5);
  assert.equal(pair!.step!.overlap, 0.8);
  assert.deepEqual(pair!.step!.shared, ["alpha", "beta", "gamma"]);
  assert.equal(pair!.step!.stepA.code, "left(alpha, beta)");
  assert.equal(pair!.step!.stepB.code, "right(alpha, beta)");
});

test("11.9 · a pair only the steps pass finds is labelled steps, carries its shared step, has no similarity and no description finders", () => {
  const pairs = mergeTwins([], [stepped(left, right, 24)]);

  assert.equal(pairs.length, 1);
  const [pair] = pairs;
  assert.equal(pair!.pass, "steps");
  assert.deepEqual(pair!.a, left);
  assert.deepEqual(pair!.b, right);
  assert.equal(pair!.similarity, undefined);
  assert.deepEqual(pair!.found, []);
  assert.equal(pair!.step!.weight, 24);
  assert.deepEqual(pair!.step!.shared, ["alpha", "beta"]);
  assert.equal(pair!.step!.stepA.code, "left(alpha, beta)");
});

test("11.9 · a pair only the description pass finds is labelled description, keeps its similarity and finders and has no step", () => {
  const withSimilarity = mergeTwins([described(left, right, 0.9)], []);
  assert.equal(withSimilarity.length, 1);
  assert.equal(withSimilarity[0]!.pass, "description");
  assert.equal(withSimilarity[0]!.similarity, 0.9);
  assert.deepEqual(withSimilarity[0]!.found, ["description"]);
  assert.equal(withSimilarity[0]!.step, undefined);

  const byStructure = mergeTwins([described(left, right, undefined, ["structure", "name"])], []);
  assert.equal(byStructure.length, 1);
  assert.equal(byStructure[0]!.pass, "description");
  assert.equal(byStructure[0]!.similarity, undefined);
  assert.deepEqual(byStructure[0]!.found, ["structure", "name"]);
  assert.equal(byStructure[0]!.step, undefined);
});

test("11.9 · the steps pass's functions in the reverse order still match, and the merged pair keeps the description pass's order with stepA the first function's step", () => {
  const [pair, ...rest] = mergeTwins([described(left, right, 0.95)], [stepped(right, left, 40)]);

  assert.equal(rest.length, 0);
  assert.equal(pair!.pass, "both");
  assert.deepEqual(pair!.a, left);
  assert.deepEqual(pair!.b, right);
  assert.equal(pair!.step!.stepA.code, "left(alpha, beta)");
  assert.equal(pair!.step!.stepB.code, "right(alpha, beta)");
  assert.equal(pair!.step!.weight, 40);
});

test("11.9 · two functions are the same only when file, line, end line and name all match, so a near match is a different pair", () => {
  const variants: Record<string, StepFunction> = {
    file: place("src/other.ts", "right"),
    line: place("src/right.ts", "right", 2),
    endLine: place("src/right.ts", "right", 1, 11),
    name: place("src/right.ts", "rightish"),
  };
  for (const [field, different] of Object.entries(variants)) {
    const pairs = mergeTwins([described(left, right, 0.9)], [stepped(left, different, 30)]);
    assert.deepEqual(pairs.map(({ pass }) => pass).sort(), ["description", "steps"], `a different ${field} is not the same function`);
  }
});

test("11.9 · pairs with a similarity come first, highest first, then the rest by step weight, highest first", () => {
  const f = (name: string): StepFunction => place(`src/${name}.ts`, name);
  const merged = mergeTwins(
    [
      described(f("c1"), f("c2"), undefined, ["structure"]),
      described(f("b1"), f("b2"), 0.9),
      described(f("e1"), f("e2"), undefined, ["structure"]),
      described(f("a1"), f("a2"), 0.95),
    ],
    [stepped(f("s1"), f("s2"), 22), stepped(f("e1"), f("e2"), 50), stepped(f("b1"), f("b2"), 99), stepped(f("s3"), f("s4"), 35)],
  );

  assert.deepEqual(
    merged.map(({ a, b, pass }) => `${a.name}~${b.name}:${pass}`),
    ["a1~a2:description", "b1~b2:both", "e1~e2:both", "s3~s4:steps", "s1~s2:steps", "c1~c2:description"],
    "a higher step weight never lifts a pair with a similarity out of the first group, and a pair with no step comes last",
  );
});
