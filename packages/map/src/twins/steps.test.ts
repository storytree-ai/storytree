import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { readNodeSteps, stepTwins, type NodeSteps, type Step, type StepFunction, type StepPair } from "./steps.js";

async function inNode(files: Readonly<Record<string, string>>, body: (steps: NodeSteps) => void): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), "twins-steps-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
      await writeFile(path.join(folder, name), text);
    }
    body(await readNodeSteps(folder, "shop"));
  } finally {
    await removeTemp(folder);
  }
}

const label = (pair: StepPair): string => [`${pair.a.file}:${pair.a.name}`, `${pair.b.file}:${pair.b.name}`].sort().join(" ~ ");
const span = (step: { line: number; endLine: number }): string => `${step.line}-${step.endLine}`;
const spans = (steps: readonly { line: number; endLine: number }[]): string[] => [...new Set(steps.map(span))].sort();

const SAMPLE = [
  "export function sample(items, limit) {",
  "  const stamp = new Date().toISOString().replace(/:/g, \"-\");",
  "  for (const item of items) {",
  "    if (item.size > limit) {",
  "      console.log(item.label, \"too big\");",
  "    }",
  "  }",
  "  const total = items.length + limit + items.length;",
  "  return stamp + total;",
  "}",
  "",
].join("\n");

const ofKind = (steps: NodeSteps, kind: string): Step[] => steps.steps.filter((step) => step.kind === kind);

test("11.6 · every statement at any depth is a step, and a statement under 8 syntax tokens is not", async () => {
  await inNode({ "src/sample.ts": SAMPLE }, (steps) => {
    assert.equal(steps.node, "shop");
    assert.deepEqual(spans(ofKind(steps, "statement")), ["2-2", "3-7", "4-6", "5-5", "8-8"]);
  });
});

test("11.6 · a whole expression is one step, never its sub-calls, and an expression under 8 syntax tokens is not", async () => {
  await inNode({ "src/sample.ts": SAMPLE }, (steps) => {
    assert.deepEqual(ofKind(steps, "expression").map(({ code }) => code).sort(), [
      "console.log(item.label, \"too big\")",
      "items.length + limit + items.length",
      "new Date().toISOString().replace(/:/g, \"-\")",
    ]);
  });
});

test("11.6 · every run of two or three consecutive statements in one block is a window step, never four", async () => {
  await inNode({ "src/sample.ts": SAMPLE }, (steps) => {
    assert.deepEqual(spans(ofKind(steps, "window")), ["2-7", "2-8", "3-8", "3-9", "8-9"]);
  });
});

test("11.6 · a step over 400 syntax tokens is dropped, with the windows that hold it", async () => {
  const table = `export function table() {\n  const rows = [${Array.from({ length: 250 }, (_, index) => String(index)).join(", ")}];\n  return rows.length;\n}\n`;
  await inNode({ "src/table.ts": table }, (steps) => {
    assert.deepEqual(steps.functions.map(({ name }) => name), ["table"]);
    assert.deepEqual(steps.steps, []);
  });
});

test("11.6 · a step carries the distinct outside names, property names and literal values it uses, and none declared inside its function", async () => {
  await inNode({ "src/sample.ts": SAMPLE }, (steps) => {
    const at = (kind: string, line: number) => steps.steps.find((step) => step.kind === kind && step.line === line)!;
    const chain = at("expression", 2).tokens;
    for (const outside of ["Date", "toISOString", "replace"]) assert.ok(chain.includes(outside), `${outside} in ${chain.join(" ")}`);
    assert.ok(!chain.includes("stamp"), "stamp is declared inside the function");
    const logged = at("statement", 5).tokens;
    for (const outside of ["console", "log", "label"]) assert.ok(logged.includes(outside), `${outside} in ${logged.join(" ")}`);
    assert.ok(logged.some((token) => token.includes("too big")), `a literal in ${logged.join(" ")}`);
    assert.ok(!logged.includes("item") && !logged.includes("limit"), "a loop variable and a parameter are inside the function");
    assert.deepEqual(at("statement", 8).tokens, ["length"]);
  });
});

test("11.6 · a rest parameter's name and an array rest binding's name are declared inside the function, never tokens of a step", async () => {
  const rest = [
    "export function gather(...pieces) {",
    "  const [first, ...others] = pieces;",
    "  console.log(pieces.length, others.length, first.label, \"gathered\");",
    "  return others;",
    "}",
    "",
  ].join("\n");
  await inNode({ "src/rest.ts": rest }, (steps) => {
    const logged = steps.steps.find((step) => step.kind === "statement" && step.line === 3)!;
    for (const outside of ["console", "log", "length", "label"]) assert.ok(logged.tokens.includes(outside), `${outside} in ${logged.tokens.join(" ")}`);
    for (const inside of ["pieces", "others", "first"]) assert.ok(!logged.tokens.includes(inside), `${inside} is declared inside the function: ${logged.tokens.join(" ")}`);
  });
});

test("11.6 · a step belongs to its innermost function only", async () => {
  const nested = [
    "export function outer(rows) {",
    "  const scale = (value) => {",
    "    const doubled = value * 2 + rows.length;",
    "    return doubled + Math.abs(value);",
    "  };",
    "  return rows.map(scale).join(\",\");",
    "}",
    "",
  ].join("\n");
  await inNode({ "src/nested.ts": nested }, (steps) => {
    assert.deepEqual(steps.functions.map(({ name, line, endLine }) => [name, line, endLine]).sort(), [["outer", 1, 7], ["scale", 2, 5]]);
    const owner = (line: number): string[] => [...new Set(steps.steps.filter((step) => step.line === line && step.endLine === line).map((step) => steps.functions[step.fn]!.name))];
    assert.deepEqual(owner(3), ["scale"]);
    assert.deepEqual(owner(6), ["outer"]);
  });
});

test("11.6 · files that import node:test or node:assert, test files, testing and dist folders and config files are left out of the cut", async () => {
  const one = (name: string, extra = ""): string => `${extra}export function ${name}(root) {\n  const joined = path.join(root, "${name}", "x");\n  return joined;\n}\n`;
  await inNode({
    "src/keep.ts": one("keepMe"),
    "src/conformance.ts": one("suiteOne", "import { test } from \"node:test\";\n"),
    "src/asserting.ts": one("suiteTwo", "import assert from \"node:assert/strict\";\n"),
    "src/keep.test.ts": one("inTestFile"),
    "src/testing/helper.ts": one("inTesting"),
    "dist/built.js": one("inDist"),
    "vitest.config.ts": one("inConfig"),
  }, (steps) => {
    assert.deepEqual(steps.functions.map(({ name, file }: StepFunction) => [name, file]), [["keepMe", "src/keep.ts"]]);
  });
});

const STAMP = "new Date(Date.now()).toISOString().replace(/:/g, \"-\").replace(/\\./g, \"_\").padStart(40, \"0\").slice(0, 30)";

function bigNode(): Record<string, string> {
  const files: Record<string, string> = {
    "src/fillers.ts": Array.from({ length: 40 }, (_, index) => `export function fill${index}(root, name) {\n  const target = path.join(root, "fill${index}");\n  const parts = [];\n  parts.push(path.join(target, name));\n  return parts.length + target.length;\n}\n`).join("\n"),
    "src/report.ts": `export function writeReport(dir, body) {\n  const stamp = ${STAMP};\n  const target = path.join(dir, stamp);\n  return body.length + target.length;\n}\n`,
    "src/log.ts": `export function rotateLog(dir, lines) {\n  const when = ${STAMP};\n  const kept = path.join(dir, when);\n  return lines.length + kept.length;\n}\n`,
    "src/parse-a.ts": "export function loadA(text, base) {\n  const parsed = JSON.parse(text.trim()).items.filter(Boolean);\n  const target = path.join(base, text);\n  return parsed.length + target.length;\n}\n",
    "src/parse-b.ts": "export function loadB(raw, base) {\n  const parsed = JSON.parse(raw.trim()).items.filter(Boolean);\n  const target = path.join(base, raw);\n  return parsed.length + target.length;\n}\n",
  };
  for (const side of ["A", "B"]) {
    const unique = Array.from({ length: 12 }, (_, index) => `u${side}${index}`).join(", ");
    files[`src/emit-${side.toLowerCase()}.ts`] = `export function emit${side}(p) {\n  emit(s1.s2.s3.s4.s5.s6(${unique}));\n}\n`;
  }
  return files;
}

test("11.7 · an inline copy in two files is paired with its shared step, heaviest pair first, and functions sharing only common names are not", async () => {
  await inNode(bigNode(), (steps) => {
    const pairs = stepTwins(steps);
    assert.deepEqual(pairs.map(label), ["src/log.ts:rotateLog ~ src/report.ts:writeReport", "src/parse-a.ts:loadA ~ src/parse-b.ts:loadB"]);
    const [stamped, parsed] = pairs as [StepPair, StepPair];
    assert.ok(stamped.weight > parsed.weight && parsed.weight >= 20, `${stamped.weight} ${parsed.weight}`);
    assert.ok(stamped.overlap >= 0.7 && stamped.overlap <= 1, String(stamped.overlap));
    for (const name of ["Date", "toISOString", "replace", "padStart", "slice"]) assert.ok(stamped.shared.includes(name), `${name} in ${stamped.shared.join(" ")}`);
    assert.ok(stamped.stepA.code.includes("toISOString") && stamped.stepB.code.includes("toISOString"));
    assert.deepEqual([stamped.a.name, stamped.b.name].sort(), ["rotateLog", "writeReport"]);
  });
});

test("11.7 · the weight and overlap settings decide the list: lowered, common names pair and a pair of mostly different steps lists", async () => {
  await inNode(bigNode(), (steps) => {
    assert.deepEqual(stepTwins(steps, { minWeight: 1000 }), []);
    assert.ok(stepTwins(steps, { minWeight: 0 }).some(({ a, b }) => a.name.startsWith("fill") && b.name.startsWith("fill")), "path.join and push pair once the weight setting is lowered");
    const loose = stepTwins(steps, { minOverlap: 0 });
    const emitted = loose.find(({ a, b }) => [a.name, b.name].sort().join() === "emitA,emitB");
    assert.ok(emitted !== undefined, "a pair sharing six rare names beside twelve different ones lists with the overlap setting lowered");
    assert.ok(emitted.weight >= 20 && emitted.overlap < 0.7, `${emitted.weight} ${emitted.overlap}`);
    assert.equal(stepTwins(steps).some(({ a }) => a.name.startsWith("emit")), false);
  });
});

const twinNode = (extra: Record<string, string> = {}): Record<string, string> => ({
  "src/a.ts": "export function twinA(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), iota);\n}\n",
  "src/b.ts": "export function twinB(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), kappa);\n}\n",
  "src/fills.ts": Array.from({ length: 6 }, (_, index) => `export function fill${index}(p) {\n  sink${index}(p.one${index}, p.two${index}, "x${index}");\n}\n`).join("\n"),
  ...extra,
});

test("11.7 · a token weighs log2 of the node's functions over those using it, shared weight is their sum and overlap is the shared weight over both steps' weights less it", async () => {
  await inNode(twinNode(), (steps) => {
    const [pair, ...rest] = stepTwins(steps, { minWeight: 10 });
    assert.equal(rest.length, 0);
    assert.ok(Math.abs(pair!.weight - 16) < 1e-9, String(pair!.weight));
    assert.ok(Math.abs(pair!.overlap - 16 / 22) < 1e-9, String(pair!.overlap));
    assert.deepEqual([...pair!.shared].sort(), ["alpha", "beta", "delta", "eta", "gamma", "run", "theta", "zeta"]);
  });
});

test("11.7 · a pair is listed when its weight reaches the weight setting and its overlap reaches the overlap setting, and 20 and 0.7 are the defaults", async () => {
  await inNode(twinNode(), (steps) => {
    assert.deepEqual(stepTwins(steps), [], "16 is under the default weight of 20");
    assert.equal(stepTwins(steps, { minWeight: 15.9 }).length, 1);
    assert.deepEqual(stepTwins(steps, { minWeight: 16.1 }), []);
    assert.equal(stepTwins(steps, { minWeight: 15.9, minOverlap: 0.72 }).length, 1);
    assert.deepEqual(stepTwins(steps, { minWeight: 15.9, minOverlap: 0.73 }), []);
  });
});

test("11.7 · a function is never paired with one it contains, while each is paired with a function outside it", async () => {
  const outer = [
    "export function outer(rows) {",
    "  const inner = (row) => {",
    "    run(alpha.beta.gamma.delta(zeta, eta.theta), iota);",
    "  };",
    "  run(alpha.beta.gamma.delta(zeta, eta.theta), iota);",
    "  return rows.map(inner);",
    "}",
    "",
  ].join("\n");
  const fills = Array.from({ length: 6 }, (_, index) => `export function fill${index}(p) {\n  sink${index}(p.one${index}, p.two${index}, "x${index}");\n}\n`).join("\n");
  await inNode({ "src/a.ts": outer, "src/b.ts": "export function other(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), iota);\n}\n", "src/fills.ts": fills }, (steps) => {
    assert.deepEqual(stepTwins(steps, { minWeight: 10 }).map(label).sort(), ["src/a.ts:inner ~ src/b.ts:other", "src/a.ts:outer ~ src/b.ts:other"]);
  });
});
