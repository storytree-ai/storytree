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
const { storyEdges, surveyStory } = await import("./code-survey.js");

test("8.78 one survey parses each file once, taking its imports, require calls, entry points, test titles and offered names, and parses no cut-back text of an unfinished file twice", () => {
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
    unfinished,
  ];
  const survey = surveyStory(tree, [{ id: "cap-page", title: "3 · Page" }, { id: "cap-shop", title: "5 · Shop" }]);
  const owners = new Map(survey.files.flatMap((file) => file.capability === undefined ? [] : [[file.path, file.capability] as const]));
  const edges = storyEdges([{ id: "shop", files: tree, packages: [], owners }]).get("shop");

  assert.deepEqual(survey, {
    files: [
      { path: "src/rules/rule.ts", lines: 1, capability: "cap-page" },
      { path: "src/rules/old.js", lines: 2, capability: "cap-page" },
      { path: "src/page/page.ts", lines: 3, capability: "cap-page" },
      { path: "src/page/draw.ts", lines: 1, capability: "cap-page" },
      { path: "src/page/suite.ts", lines: 3, capability: "cap-page" },
      { path: "src/shop.ts", lines: 2, capability: "cap-shop" },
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
  assert.deepEqual(edges, [{ story: "shop", from: "cap-shop", to: "cap-page", typeOnly: false, files: [{ from: "src/shop.ts", to: "src/page/page.ts", typeOnly: false }] }]);

  const times = (text: string) => parsed.filter((one) => one === text).length;
  assert.deepEqual(Object.fromEntries(tree.map((file) => [file.path, times(file.text)])), Object.fromEntries(tree.map((file) => [file.path, 1])));
  const cut = parsed.filter((one) => !tree.some((file) => file.text === one));
  assert.ok(cut.every((one) => unfinished.text.startsWith(one)), JSON.stringify(cut));
  assert.equal(new Set(cut).size, cut.length, `a cut-back text was parsed again: ${JSON.stringify(cut)}`);
});
