import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import type { parse } from "@babel/parser";

const parser = createRequire(import.meta.url)("@babel/parser") as { parse: typeof parse };
const real = parser.parse;
const parsed: string[] = [];
parser.parse = (input, options) => {
  parsed.push(input);
  return real(input, options);
};
const { specifiersOf, storyEdges, surveyStory } = await import("./code-survey.js");

test("8.78 one survey parses each file once, taking its imports, require calls, entry points, test titles and offered names, a testing/ barrel another story imports a name through among them, and parses no cut-back text of an unfinished file twice", () => {
  const unfinished = { path: "src/unfinished.test.ts", text: 'import { rule } from "./rules/rule.js";\ntest("3.3 a rule holds", () => rule);\nfunction pending() {' };
  const tree = [
    { path: "src/rules/rule.ts", text: "export const rule = () => 1;\n" },
    { path: "src/rules/old.js", text: 'const { rule } = require("./rule.js");\nmodule.exports = () => rule();\n' },
    { path: "src/page/page.ts", text: 'import { rule } from "../rules/rule.js";\nconst old = require("../rules/old.js");\nexport const page = () => [rule(), old];\n' },
    { path: "src/page/draw.ts", text: "export const draw = () => 2;\n" },
    { path: "src/page/suite.ts", text: 'import { test } from "node:test";\nimport { page } from "./page.js";\nexport const suite = () => test("3.2 the page holds", () => page());\n' },
    { path: "src/page/page.test.ts", text: 'import { suite } from "./suite.js";\nconst { page } = require("./page.js");\nbuild({ entryPoints: [new URL("./draw.ts", import.meta.url)] });\ntest("3.1 the page draws", () => page);\nsuite();\n' },
    { path: "src/shop.ts", text: 'import { page } from "./page/page.js";\nexport const shop = () => page();\n' },
    { path: "src/shop.test.ts", text: 'import { shop } from "./shop.js";\ntest("5.1 the shop opens", () => shop());\n' },
    { path: "src/testing/fixture.ts", text: "export const fixture = 1;\n" },
    { path: "src/order.ts", text: 'import { price } from "@x/till/testing";\nexport const order = () => price;\n' },
    unfinished,
  ];
  const till = [
    { path: "till/src/testing/index.ts", text: 'export { price } from "../prices.js";\n' },
    { path: "till/src/prices.ts", text: "export const price = 1;\n" },
  ];
  const tillPackages = [{ name: "@x/till", root: "till/", exports: { "./testing": "./src/testing/index.ts" } }];
  const survey = surveyStory(tree, [{ id: "cap-page", title: "3 · Page" }, { id: "cap-shop", title: "5 · Shop" }]);
  const owners = new Map(survey.files.flatMap((file) => file.capability === undefined ? [] : [[file.path, file.capability] as const]));
  surveyStory(till, [], {}, undefined, tillPackages);
  const edges = storyEdges([
    { id: "shop", files: tree, packages: [], owners },
    { id: "till", files: till, packages: tillPackages, owners: new Map([["till/src/prices.ts", "cap-price"]]) },
  ]).get("shop");

  assert.deepEqual(survey, {
    files: [
      { path: "src/rules/rule.ts", lines: 1, capability: "cap-page" },
      { path: "src/rules/old.js", lines: 2, capability: "cap-page" },
      { path: "src/page/page.ts", lines: 3, capability: "cap-page" },
      { path: "src/page/draw.ts", lines: 1, capability: "cap-page" },
      { path: "src/page/suite.ts", lines: 3, capability: "cap-page" },
      { path: "src/shop.ts", lines: 2, capability: "cap-shop" },
      { path: "src/order.ts", lines: 2 },
    ],
    imports: [
      { from: "src/rules/old.js", to: "src/rules/rule.ts" },
      { from: "src/page/page.ts", to: "src/rules/rule.ts" },
      { from: "src/page/page.ts", to: "src/rules/old.js" },
      { from: "src/page/suite.ts", to: "src/page/page.ts" },
      { from: "src/shop.ts", to: "src/page/page.ts" },
    ],
    tests: [
      {
        kind: "test", path: "src/page/page.test.ts",
        titles: [{ number: "3.1", title: "3.1 the page draws" }, { number: "3.2", title: "3.2 the page holds" }],
        imports: [{ from: "src/page/page.test.ts", to: "src/page/suite.ts" }, { from: "src/page/page.test.ts", to: "src/page/page.ts" }, { from: "src/page/page.test.ts", to: "src/page/draw.ts" }],
      },
      { kind: "test", path: "src/shop.test.ts", titles: [{ number: "5.1", title: "5.1 the shop opens" }], imports: [{ from: "src/shop.test.ts", to: "src/shop.ts" }] },
      { kind: "test", path: "src/testing/fixture.ts", titles: [], imports: [] },
      { kind: "test", path: "src/unfinished.test.ts", titles: [{ number: "3.3", title: "3.3 a rule holds" }], imports: [{ from: "src/unfinished.test.ts", to: "src/rules/rule.ts" }] },
    ],
  });
  assert.deepEqual(edges, [
    { story: "shop", from: "cap-shop", to: "cap-page", typeOnly: false, files: [{ from: "src/shop.ts", to: "src/page/page.ts", typeOnly: false }] },
    { story: "till", to: "cap-price", typeOnly: false, files: [{ from: "src/order.ts", to: "till/src/prices.ts", typeOnly: false }] },
  ]);

  const times = (text: string) => parsed.filter((one) => one === text).length;
  const read = [...tree, ...till];
  assert.deepEqual(Object.fromEntries(read.map((file) => [file.path, times(file.text)])), Object.fromEntries(read.map((file) => [file.path, 1])));
  const cut = parsed.filter((one) => !read.some((file) => file.text === one));
  assert.ok(cut.every((one) => unfinished.text.startsWith(one)), JSON.stringify(cut));
  assert.equal(new Set(cut).size, cut.length, `a cut-back text was parsed again: ${JSON.stringify(cut)}`);
});

const header = 'import { rule } from "./rules/rule.js";\nimport "./side.js";\nconst old = require("./old.js");\nbuild({ entryPoints: [new URL("./draw.ts", import.meta.url)] });\ntest("3.1 a rule holds", () => rule);\n';
const above = {
  specifiers: ["./rules/rule.js", "./side.js", "./old.js"],
  imports: ["src/rules/rule.ts", "src/side.ts", "src/old.js", "src/draw.ts"],
};

const readingOf = (path: string, text: string) => {
  const file = { path, text };
  const before = parsed.length;
  const specifiers = specifiersOf(file);
  const parses = parsed.length - before;
  const beside = ["src/rules/rule.ts", "src/side.ts", "src/old.js", "src/draw.ts", "src/lazy.ts"].map((one) => ({ path: one, text: "" }));
  const read = surveyStory([...beside, file], []).tests?.find((one) => one.path === path);
  return { parses, read: { specifiers, titles: read?.titles.map(({ title }) => title), imports: read?.imports.map(({ to }) => to) } };
};

const readAlikeAtBothLengths = (path: string, titles: readonly string[], shapes: Record<string, (lines: number) => string>) => {
  const readings = Object.entries(shapes).map(([shape, broken]) => ({ shape, short: readingOf(path, header + broken(20)), long: readingOf(path, header + broken(200)) }));
  for (const { shape, short, long } of readings) {
    const expected = { specifiers: above.specifiers, titles, imports: above.imports };
    assert.deepEqual(short.read, expected, `${shape}, 20 lines`);
    assert.deepEqual(long.read, expected, `${shape}, 200 lines`);
  }
  assert.deepEqual(
    Object.fromEntries(readings.map(({ shape, long }) => [shape, long.parses])),
    Object.fromEntries(readings.map(({ shape, short }) => [shape, short.parses])),
    "parses at 200 lines (actual) against parses at 20 lines (expected)",
  );
};

test("8.83 · nested brackets left open are read in as many parses for 200 lines inside them as for 20, keeping the titles and what is imported above the break", () => {
  const inArray = (lines: number) => 'test("3.2 pending", async () => {\n  await rule({\n    list: [\n' + '      { at: [1], load: () => import("./lazy.js") },\n'.repeat(lines);
  readAlikeAtBothLengths("src/pending.test.ts", ["3.1 a rule holds", "3.2 pending"], {
    "after a whole line": inArray,
    "at a missing value": (lines) => `${inArray(lines)}      { at: `,
    "in a try with no catch": (lines) => 'test("3.2 pending", () => {\n  try {\n' + '    rule([import("./lazy.js")]);\n'.repeat(lines),
    "in a decorator's options": (lines) => 'test("3.2 pending", () => 0);\n@d({\n' + "  a: 1,\n".repeat(lines),
  });
});

test("8.83 · JSX elements left open are read in as many parses for 200 lines inside them as for 20, keeping the titles and what is imported above the break", () => {
  const inElements = (lines: number) => 'test("3.2 pending", () => (\n  <main>\n    <ul>\n      {rule.map((row) => (\n        <li key={row}>\n' + '          <Row load={() => import("./lazy.js")} />\n'.repeat(lines);
  readAlikeAtBothLengths("src/pending.test.tsx", ["3.1 a rule holds", "3.2 pending"], {
    "after a whole line": inElements,
    "inside a tag": (lines) => `${inElements(lines)}          <Row label=`,
  });
});

test("8.83 · an unfinished expression whose lines end in an operator or a comma is read in as many parses for 200 lines as for 20, keeping the titles and what is imported above the break", () => {
  readAlikeAtBothLengths("src/pending.test.ts", ["3.1 a rule holds"], {
    operators: (lines) => "const total =\n" + '  import("./lazy.js") +\n'.repeat(lines),
    commas: (lines) => "const first = 1,\n" + '  next = import("./lazy.js"),\n'.repeat(lines),
    multiplications: (lines) => "const total =\n" + '  import("./lazy.js") *\n'.repeat(lines),
    equalities: (lines) => "const total =\n" + '  import("./lazy.js") ===\n'.repeat(lines),
    assignments: (lines) => "const total =\n" + '  import("./lazy.js").next =\n'.repeat(lines),
    "compound assignments": (lines) => "const total =\n" + '  import("./lazy.js").next +=\n'.repeat(lines),
    conjunctions: (lines) => "const total =\n" + '  import("./lazy.js") &&\n'.repeat(lines),
    disjunctions: (lines) => "const total =\n" + '  import("./lazy.js") ||\n'.repeat(lines),
    coalescings: (lines) => "const total =\n" + '  import("./lazy.js") ??\n'.repeat(lines),
  });
});

test("8.83 · a half-typed else or chained call keeps what is required in the part of its statement that already parses", () => {
  const inside = "  step()\n".repeat(20);
  for (const broken of [`if (ready) {\n  require("./lazy.js")\n}\nelse {\n${inside}`, `load(require("./lazy.js"))\n  .then(() => {\n${inside}`]) {
    assert.deepEqual(readingOf("src/pending.test.ts", header + broken).read, {
      specifiers: [...above.specifiers, "./lazy.js"],
      titles: ["3.1 a rule holds"],
      imports: ["src/rules/rule.ts", "src/side.ts", "src/old.js", "src/lazy.ts", "src/draw.ts"],
    }, broken);
  }
});

test("8.83 · a type parameter list left open is read in as many parses for 200 lines inside it as for 20, keeping the titles and what is imported above the break", () => {
  const member = '  at: typeof import("./lazy.js");\n';
  readAlikeAtBothLengths("src/pending.test.ts", ["3.1 a rule holds"], {
    "in a type alias": (lines) => "type A<B = {\n" + member.repeat(lines) + "};\n",
    "in a generic arrow": (lines) => "const f = <T extends {\n" + member.repeat(lines),
  });
});

test("8.83 · an unfinished end that cannot be completed in one go costs, for 200 lines, at most 60 parses more than one per line, keeping the titles and what is imported above the break", () => {
  const shapes = { "one negation a line": "const x =\n" + "!\n".repeat(200), "a bracket closed every other line": "const x = !\n" + "!(\n0)+!\n".repeat(100) };
  for (const [shape, broken] of Object.entries(shapes)) {
    const { parses, read } = readingOf("src/pending.test.ts", header + broken);
    assert.deepEqual(read, { specifiers: above.specifiers, titles: ["3.1 a rule holds"], imports: above.imports }, shape);
    assert.ok(parses <= 200 + 60, `${shape}: ${parses} parses for 200 unfinished lines`);
  }
});

test("8.83 · a half-typed file on which a guessed closing makes the parser throw undefined is read with nothing thrown, keeping the titles and what is imported above the break", () => {
  const broken = "foo(() => {\n  a = f<new<\n  T>() => U>() +\n  )\n";
  assert.doesNotThrow(() => {
    assert.deepEqual(readingOf("src/pending.test.ts", header + broken).read, { specifiers: above.specifiers, titles: ["3.1 a rule holds"], imports: above.imports });
  });
});
