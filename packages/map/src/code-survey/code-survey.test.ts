import assert from "node:assert/strict";
import { test } from "node:test";

import { specifiersOf, storyEdges, surveyStory } from "./code-survey.js";
import { manifestFrom } from "./survey-source.js";

const capabilities = [
  { id: "cap-claims", title: "3 · Claims" },
  { id: "cap-merges", title: "5 · Merge ceremony" },
];
const tree = [
  { path: "src/index.ts", text: 'export { merge } from "./merges/merge.js";\nexport { claim } from "./claims/claim.js";\n' },
  { path: "src/merges/merge.ts", text: 'import { claim } from "../claims/claim.js";\n\nexport const merge = () => claim();\n' },
  { path: "src/merges/merge.test.ts", text: 'import { merge } from "./merge.js";\ntest("5.2 a merge ends its claims", () => merge());\ntest("5.3 twice", () => merge());\n' },
  { path: "src/claims/claim.ts", text: "export const claim = () => 1;\n" },
  { path: "src/claims/claim.test.ts", text: 'import { claim, merge } from "../index.js";\ntest("3.1 a claim holds", () => claim());\ntest("3.2 again", () => claim());\ntest("5.1 via the index", () => merge());\n' },
  { path: "src/claims/refuse.ts", text: "export const refuse = 0;\n" },
  { path: "src/bins/run.ts", text: "export {};\n" },
  { path: "src/server.ts", text: 'import { tool } from "./tools/tool.js";\n\nexport const serve = () => tool();\nexport const later = () => import("./tools/lazy.js");\n' },
  { path: "src/tools/lazy.ts", text: "export const lazy = () => 4;\n" },
  { path: "src/testing/fixture.ts", text: 'import { claim } from "../claims/claim.js";\n\nexport const fixture = () => claim();\n' },
  { path: "src/claims/shapes.ts", text: "export type Shape = { readonly id: string };\n" },
  { path: "src/claims/typed.ts", text: 'import type { Shape } from "./shapes.js";\n\nexport const typed = (shape: Shape) => shape.id;\n' },
  { path: "src/claims/typed.test.ts", text: 'import type { typed } from "./typed.js";\nimport type { merge } from "../merges/merge.js";\nimport { refuse } from "./refuse.js";\ntest("3.4 typed", () => refuse);\n' },
  { path: "src/tools/tool.ts", text: 'import { helper } from "./helper.js";\n\nexport const tool = () => helper();\n' },
  { path: "src/tools/helper.ts", text: "export const helper = () => 3;\n" },
  { path: "src/server.test.ts", text: 'import { serve } from "./server.js";\ntest("3.3 a served tool claims", () => serve());\n' },
];
const survey = surveyStory(tree, capabilities);
const owner = (path: string) => survey.files.find((file) => file.path === path)?.capability;

test("8.1 a file a test titled N.M reaches through any number of imports and re-exports belongs to capability N; when several reach it, the one whose tests reach it nearest, then most, owns it", () => {
  assert.equal(owner("src/merges/merge.ts"), "cap-merges");
  assert.equal(owner("src/claims/claim.ts"), "cap-claims");
  assert.equal(owner("src/tools/tool.ts"), "cap-claims");
  assert.equal(owner("src/tools/helper.ts"), "cap-claims");
  assert.equal(owner("src/tools/lazy.ts"), "cap-claims", "a literal dynamic import is an import");
});

test("8.3 lines of code count source files only, never tests nor the test helpers under a testing/ folder", () => {
  assert.ok(!survey.files.some((file) => file.path === "src/testing/fixture.ts"));
  assert.deepEqual(survey.files.map(({ path }) => path).sort(), ["src/bins/run.ts", "src/claims/claim.ts", "src/claims/refuse.ts", "src/claims/shapes.ts", "src/claims/typed.ts", "src/index.ts", "src/merges/merge.ts", "src/server.ts", "src/tools/helper.ts", "src/tools/lazy.ts", "src/tools/tool.ts"]);
  assert.equal(survey.files.find((file) => file.path === "src/merges/merge.ts")?.lines, 2);
});

test("8.4 a relative import between two source files is reported, from the importer to the imported", () => {
  assert.deepEqual(survey.imports, [
    { from: "src/index.ts", to: "src/merges/merge.ts" },
    { from: "src/index.ts", to: "src/claims/claim.ts" },
    { from: "src/merges/merge.ts", to: "src/claims/claim.ts" },
    { from: "src/server.ts", to: "src/tools/tool.ts" },
    { from: "src/server.ts", to: "src/tools/lazy.ts" },
    { from: "src/claims/typed.ts", to: "src/claims/shapes.ts" },
    { from: "src/tools/tool.ts", to: "src/tools/helper.ts" },
  ]);
});

test("8.4 quoted fixtures and comments create no import edges or ownership, even when their paths resolve", () => {
  for (const inert of [
    `const fixture = 'import { answer } from "./main.js";';`,
    `const fixture = "import('./main.js')";`,
    'const fixture = `export { answer } from "./main.js";`;',
    '// import "./main.js";',
    '/* export * from "./main.js"; */',
    'export const label = 1 /* from "./main.js" */;',
    'const pattern = /"/; const apostrophe = /\'/;',
    '@sealed class Example { method(@inject value: unknown) {} }',
  ]) {
    const surveyed = surveyStory([
      { path: "src/main.ts", text: "export const answer = 42;" },
      { path: "src/real.ts", text: "export const real = 1;" },
      { path: "src/side.ts", text: "export {};" },
      { path: "src/lazy.ts", text: "export {};" },
      { path: "src/index.ts", text: 'export { /* from "./main.js" */ real } from "./real.js";' },
      { path: "src/fixture.test.ts", text: ['test("3.1 real imports", () => real);', inert,
        'import { /* from "./main.js" */ real } from "./index.js";',
        'import "./side.js";',
        'const later = () => `${import("./lazy.js")}`;',
        'type Lazy = typeof import("./lazy.js");',
      ].join("\n") },
    ], capabilities);
    assert.equal(surveyed.files.find(file => file.path === "src/main.ts")?.capability, undefined, inert);
    assert.deepEqual(surveyed.tests?.[0]?.imports.map(edge => edge.to), ["src/index.ts", "src/side.ts", "src/lazy.ts", "src/lazy.ts"], inert);
    assert.deepEqual(surveyed.imports, [{ from: "src/index.ts", to: "src/real.ts" }], inert);
    assert.ok(surveyed.files.filter(file => file.path !== "src/main.ts").every(file => file.capability === "cap-claims"), inert);
  }
});

test("8.4 an unfinished edit after a real import does not hide that import or abort the survey", () => {
  const surveyed = surveyStory([
    { path: "src/main.ts", text: "export const answer = 42;" },
    { path: "src/main.test.ts", text: 'import { answer } from "./main.js"; test("3.1 answer", () => answer); function pending() {' },
  ], capabilities);
  assert.deepEqual(surveyed.tests?.[0]?.imports, [{ from: "src/main.test.ts", to: "src/main.ts" }]);
  assert.equal(surveyed.files[0]?.capability, "cap-claims");
});

test("8.6 a file a numbered test's runs executed belongs to the capability whose tests executed it most; a direct import outranks it, and it outranks a file reached only through further imports", () => {
  const covered = surveyStory(tree, capabilities, {
    "src/bins/run.ts": { "5": 2, "3": 1 },
    "src/merges/merge.ts": { "3": 9 },
    "src/tools/helper.ts": { "5": 1 },
  });
  const ownerOf = (path: string) => covered.files.find((file) => file.path === path)?.capability;
  assert.equal(ownerOf("src/bins/run.ts"), "cap-merges");
  assert.equal(ownerOf("src/merges/merge.ts"), "cap-merges");
  assert.equal(ownerOf("src/tools/helper.ts"), "cap-merges");
});

test("8.7 a file numbered tests reach only through type imports belongs to the capability whose tests reach it so; a value reach outranks a type reach", () => {
  assert.equal(owner("src/claims/typed.ts"), "cap-claims");
  assert.equal(owner("src/claims/shapes.ts"), "cap-claims");
  assert.equal(owner("src/merges/merge.ts"), "cap-merges");
});

test("8.1 self exports retain relative import, re-export, type and measured allocation ranking without reaching other packages", () => {
  const aliases = tree.map(file => ({ ...file, text: file.text
    .replaceAll('"./merges/merge.js"', '"@x/shop/merge"')
    .replaceAll('"./claims/claim.js"', '"@x/shop/claim"')
    .replaceAll('"../index.js"', '"@x/shop"')
    .replaceAll('"./tools/lazy.js"', '"@x/shop/lazy"')
    .replaceAll('"./shapes.js"', '"@x/shop/shapes"')
    .replaceAll('"./typed.js"', '"@x/shop/typed"'),
  }));
  aliases.push({ path: "src/external.test.ts", text: 'import "@x/foreign/claim"; import "@x/shop/src/claims/refuse.ts"; import "src/bins/run.ts"; test("5.9 external", () => {});' });
  const exports = { ".": "./src/index.ts", "./merge": "./src/merges/merge.ts", "./claim": "./src/claims/claim.ts", "./lazy": "./src/tools/lazy.ts", "./shapes": "./src/claims/shapes.ts", "./typed": "./src/claims/typed.ts" };
  const coverage = { "src/bins/run.ts": { "5": 2, "3": 1 }, "src/merges/merge.ts": { "3": 9 }, "src/tools/helper.ts": { "5": 1 } };
  const actual = surveyStory(aliases, capabilities, coverage, "shop", [{ root: "", name: "@x/shop", exports }]);
  const expected = surveyStory(tree, capabilities, coverage, "shop");
  assert.deepEqual(actual.files, expected.files);
  assert.deepEqual(actual.imports, expected.imports);
  assert.deepEqual(actual.tests?.slice(0, -1), expected.tests);
  assert.deepEqual(actual.tests?.at(-1)?.imports, []);
});


test("8.10 test files keep their numbered titles and imports, tagged as tests without entering source counts", () => {
  const surveyed = surveyStory([
    { path: "src/view.ts", text: "export const view = true;" },
    { path: "src/view.test.ts", text: `import { view } from "./view.js";
test("2.5 Projects view opens", () => view);
it('2.6 Projects view closes', () => view);
test("an unnumbered case", () => view);` },
    { path: "src/testing/helper.ts", text: 'import { view } from "../view.js";\nexport const helper = view;' },
    { path: "src/other.spec.ts", text: 'import "./testing/helper.js";\ntest("plain case", () => {});' },
  ], [{ id: "projects", title: "2 · Projects" }]);
  assert.deepEqual(surveyed.tests, [
    { kind: "test", path: "src/view.test.ts", titles: [{ number: "2.5", title: "2.5 Projects view opens" }, { number: "2.6", title: "2.6 Projects view closes" }], imports: [{ from: "src/view.test.ts", to: "src/view.ts" }] },
    { kind: "test", path: "src/testing/helper.ts", titles: [], imports: [{ from: "src/testing/helper.ts", to: "src/view.ts" }] },
    { kind: "test", path: "src/other.spec.ts", titles: [], imports: [{ from: "src/other.spec.ts", to: "src/testing/helper.ts" }] },
  ]);
  assert.deepEqual(surveyed.files, [{ path: "src/view.ts", lines: 1, capability: "projects" }]);
  assert.deepEqual(surveyed.imports, []);
});

test("8.10 prefixed proof retains its package and contract list without assigning a foreign capability locally", () => {
  const surveyed = surveyStory([
    { path: "src/foreign.ts", text: "export const foreign = true;" },
    { path: "src/local.ts", text: "export const local = true;" },
    { path: "src/self.ts", text: "export const self = true;" },
    { path: "src/foreign.test.ts", text: 'import { foreign } from "./foreign.js";\ntest("map 3.5/3.6 and 4.1: the dependent front door proves map", () => foreign);' },
    { path: "src/local.test.ts", text: 'import { local } from "./local.js";\ntest("3.5, 3.6 local proof", () => local);' },
    { path: "src/self.test.ts", text: 'import { self } from "./self.js";\ntest("session-management 3.5–3.6: own prefix is also accepted", () => self);' },
  ], [{ id: "local-capability", title: "3 · Local capability" }], {}, "session-management");
  const foreign = surveyed.tests?.find(file => file.path === "src/foreign.test.ts");
  assert.deepEqual(foreign?.titles, ["3.5", "3.6", "4.1"].map(number => ({ package: "map", number, title: "map 3.5/3.6 and 4.1: the dependent front door proves map" })));
  assert.deepEqual(foreign?.imports, [{ from: "src/foreign.test.ts", to: "src/foreign.ts" }]);
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/local.test.ts")?.titles, ["3.5", "3.6"].map(number => ({ number, title: "3.5, 3.6 local proof" })));
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/self.test.ts")?.titles, ["3.5", "3.6"].map(number => ({ package: "session-management", number, title: "session-management 3.5–3.6: own prefix is also accepted" })));
  assert.equal(surveyed.files.find(file => file.path === "src/foreign.ts")?.capability, undefined);
  assert.equal(surveyed.files.find(file => file.path === "src/local.ts")?.capability, "local-capability");
  assert.equal(surveyed.files.find(file => file.path === "src/self.ts")?.capability, "local-capability");
});

test("8.10 proof ranges validate the whole title before expanding at most 256 entries", () => {
  const cases: [string, string[]][] = [
    ["3.2–3.4 / 3.3 and 4.1", ["3.2", "3.3", "3.4", "4.1"]],
    ["3.1–3.256", Array.from({ length: 256 }, (_, n) => `3.${n + 1}`)],
    ["3.1–3.257", []],
    ["3.1–3.128, 3.129–3.257", []],
    ["3.1–3.128, 3.1–3.128 and 3.1", []],
    ["3.1–3.2, 3.4–3.3", []],
    ["3.1–4.2", []],
    ["3.9007199254740992–3.9007199254740992", []],
    ["3.1–3.9007199254740991", []],
    ["3.1–3.2, 3.3–3.9007199254740991", []],
    ["3.9007199254740990–3.9007199254740991", ["3.9007199254740990", "3.9007199254740991"]],
  ];
  for (const [list, expected] of cases) {
    const title = `map ${list}: proof`;
    const surveyed = surveyStory([{ path: "src/proof.test.ts", text: `test(${JSON.stringify(title)}, () => {});` }], []);
    assert.deepEqual(surveyed.tests?.[0]?.titles, expected.map(number => ({ package: "map", number, title })), list);
  }
});

test("8.10 a range written with a hyphen or an en dash supplies the same proof, and none when over the title budget", () => {
  const cases: [string, string[], { package?: string }][] = [
    ["2.15-2.17", ["2.15", "2.16", "2.17"], {}],
    ["session-management 3.1, 3.5-3.6/4.2 and 5.1-5.3", ["3.1", "3.5", "3.6", "4.2", "5.1", "5.2", "5.3"], { package: "session-management" }],
    ["3.1-3.257", [], {}],
  ];
  for (const [hyphenated, expected, prefix] of cases) {
    for (const list of [hyphenated.replace(/(?<=\d)-(?=\d)/g, "–"), hyphenated]) {
      const title = `${list}: proof`;
      const surveyed = surveyStory([{ path: "src/proof.test.ts", text: `test(${JSON.stringify(title)}, () => {});` }], []);
      assert.deepEqual(surveyed.tests?.[0]?.titles, expected.map(number => ({ ...prefix, number, title })), list);
    }
  }
});

test("8.77 contract numbers joined by \" · \" at the start of a title are each a proof of the surveyed test, ranges and comma lists among them, while a number, range or list opening the words after the last \" · \" is none", () => {
  const cases: [string, string[], { package?: string }][] = [
    ["3.20 · 3.14 · in a real browser, each territory is filled", ["3.20", "3.14"], {}],
    ["13.1 · 13.31 · 13.32 · 3.64 · the lag catalogue times switching", ["13.1", "13.31", "13.32", "3.64"], {}],
    ["4.1 · 4.2–4.3, 4.5 · words", ["4.1", "4.2", "4.3", "4.5"], {}],
    ["session-management 3.1, 3.2 · 3.4-3.5 / 3.7 and 3.8 · words", ["3.1", "3.2", "3.4", "3.5", "3.7", "3.8"], { package: "session-management" }],
    ["5.1 · 2.5 seconds later", ["5.1"], {}],
    ["5.1 · 2.5–2.7, 3.5 seconds later", ["5.1"], {}],
    ["5.1 · 5.2 · 2.5 seconds later", ["5.1", "5.2"], {}],
  ];
  for (const [title, expected, prefix] of cases) {
    const surveyed = surveyStory([{ path: "src/proof.test.ts", text: `test(${JSON.stringify(title)}, () => {});` }], []);
    assert.deepEqual(surveyed.tests?.[0]?.titles, expected.map(number => ({ ...prefix, number, title })), title);
  }
});

test("8.10 each file has a cumulative 4096-entry expansion budget, including inherited suites", () => {
  const title = "3.1–3.256 proof";
  const full = Array.from({ length: 16 }, () => `test(${JSON.stringify(title)}, () => {});`).join("\n");
  const surveyed = surveyStory([
    { path: "src/testing/suite.ts", text: `import { test } from "node:test";\n${full}\ntest("3.257 overflow", () => {});` },
    { path: "src/proof.test.ts", text: 'import "./testing/suite.js";' },
    { path: "src/other.test.ts", text: 'test("3.258 unrelated", () => {});' },
  ], []);
  const expected = Array.from({ length: 16 }, () => Array.from({ length: 256 }, (_, n) => ({ number: `3.${n + 1}`, title }))).flat();
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/testing/suite.ts")?.titles, expected);
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/proof.test.ts")?.titles, expected);
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/other.test.ts")?.titles, [{ number: "3.258", title: "3.258 unrelated" }]);
});

test("8.10 regex literals neither hide later numbered proofs nor supply fake titles", () => {
  for (const pattern of ['/"/', '/["\']/g', '/test("5.2 fake",)/']) {
    for (const unfinished of ["", "function pending() {"]) {
      const surveyed = surveyStory([
        { path: "src/main.ts", text: "export const answer = 42;" },
        { path: "src/main.test.ts", text: [
          `const pattern = ${pattern};`,
          'import { answer } from "./main.js";',
          'test("3.1 answer", () => answer);',
          unfinished,
        ].join("\n") },
      ], capabilities);
      assert.deepEqual(surveyed.tests?.[0]?.titles, [{ number: "3.1", title: "3.1 answer" }], pattern);
      assert.deepEqual(surveyed.tests?.[0]?.imports, [{ from: "src/main.test.ts", to: "src/main.ts" }]);
      assert.deepEqual(surveyed.files, [{ path: "src/main.ts", lines: 1, capability: "cap-claims" }]);
    }
  }
});

test("8.10 helper calls, constant titles and template prefixes retain proof while comments and unused strings do not", () => {
  const surveyed = surveyStory([
    { path: "src/foreign.ts", text: "export const foreign = true;" },
    { path: "src/local.ts", text: "export const local = true;" },
    { path: "src/foreign.test.ts", text: [
      'import { foreign } from "./foreign.js";',
      'const TITLE = "map 3.5: counted front door";',
      'contract("map 3.6", () => foreign);',
      'test(TITLE, () => foreign);',
      'test(`${TITLE} (local)`, () => foreign);',
      '// test("3.7 commented proof", () => foreign);',
      '/* contract("3.8 commented proof", () => foreign); */',
      'const UNUSED = "3.9 unused title";',
      'const FIXTURE = "test(\'3.10 quoted call\', () => foreign)";',
    ].join("\n") },
    { path: "src/local.test.ts", text: [
      'import { local } from "./local.js";',
      'const TITLE = "3.5 local proof";',
      'contract("3.6", () => local);',
      'test(TITLE, () => local);',
      'test(`${TITLE} (local)`, () => local);',
    ].join("\n") },
  ], [{ id: "local-capability", title: "3 · Local capability" }], {}, "session-management");
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/foreign.test.ts")?.titles, [
    { package: "map", number: "3.6", title: "map 3.6" },
    { package: "map", number: "3.5", title: "map 3.5: counted front door" },
    { package: "map", number: "3.5", title: "map 3.5: counted front door (local)" },
  ]);
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/local.test.ts")?.titles, [
    { number: "3.6", title: "3.6" },
    { number: "3.5", title: "3.5 local proof" },
    { number: "3.5", title: "3.5 local proof (local)" },
  ]);
  assert.equal(surveyed.files.find(file => file.path === "src/foreign.ts")?.capability, undefined);
  assert.equal(surveyed.files.find(file => file.path === "src/local.ts")?.capability, "local-capability");
});

test("8.12 a CommonJS require of a relative file or the package's own exported subpath is an ordinary import, so a CommonJS package's files fall in the capabilities whose tests reach them", () => {
  const commonjs = [
    { path: "src/core/index.js", text: "const send = () => 1;\nmodule.exports = { send };\n" },
    { path: "src/auth/index.js", text: "const { send } = require('../core');\nconst { wire } = require(\"./sign-in.js\");\nmodule.exports = { send, wire };\n" },
    { path: "src/auth/sign-in.js", text: "exports.wire = () => 2;\n" },
    { path: "src/auth/auth.test.js", text: "const { test } = require('node:test');\nconst auth = require('./index.js');\ntest('2.1 sign-in page shows the form', () => auth);\n" },
    { path: "src/core/core.test.js", text: "const { test } = require('node:test');\nconst core = require('@x/shop/core');\n// require('../auth/sign-in.js') in a comment is no import\nconst text = \"require('../auth/index.js')\";\ntest('1.1 unknown addresses answer 404', () => core);\n" },
  ];
  const survey = surveyStory(commonjs, [{ id: "cap-core", title: "1 · Web basics" }, { id: "cap-auth", title: "2 · Signing in" }], {}, "shop",
    [{ root: "", name: "@x/shop", exports: { "./core": "./src/core/index.js" } }]);
  assert.deepEqual(survey.files.map(({ path, capability }) => [path, capability]), [
    ["src/core/index.js", "cap-core"], ["src/auth/index.js", "cap-auth"], ["src/auth/sign-in.js", "cap-auth"],
  ]);
  assert.deepEqual(survey.imports, [{ from: "src/auth/index.js", to: "src/core/index.js" }, { from: "src/auth/index.js", to: "src/auth/sign-in.js" }]);
});

test("8.28 a '#' specifier the importing package's package.json imports field names literally is an ordinary import of the file it maps to, so a file reached only that way falls in the capability whose numbered test imports it", () => {
  const manifest = manifestFrom(JSON.stringify({ name: "@x/server", exports: { ".": "./src/index.ts" }, imports: { "#parts/tools": "./src/parts/tools.ts", "#parts/*": "./src/parts/*.ts", "#cond": { node: "./src/cond.ts" } } }));
  assert.deepEqual(manifest?.imports, { "#parts/tools": "./src/parts/tools.ts" }, "only literal string targets are followed, as with exports");
  const tree = [
    { path: "src/parts/tools.ts", text: "export default [];\n" },
    { path: "src/parts/other.ts", text: "export default [];\n" },
    { path: "src/tools/tool-parts.test.ts", text: 'import toolParts from "#parts/tools";\nimport other from "#parts/other";\ntest("6.75 the server mounts its tool parts", () => [toolParts, other]);\n' },
  ];
  const survey = surveyStory(tree, [{ id: "cap-tools", title: "6 · Tools" }], {}, "server", [{ root: "", name: "@x/server", exports: manifest!.exports, imports: manifest!.imports }]);
  assert.deepEqual(survey.files.map(({ path, capability }) => [path, capability]), [["src/parts/tools.ts", "cap-tools"], ["src/parts/other.ts", undefined]]);
});

test("8.39 a bare specifier naming another package of the same story is an ordinary import of the file its exports map it to, so a test in one of a story's packages reaches the files of its other package it imports; another story's package stays unreached", () => {
  const tree = [
    { path: "packages/app/src/view/index.ts", text: 'import { draw } from "./draw.js";\nexport const view = () => draw();\n' },
    { path: "packages/app/src/view/draw.ts", text: "export const draw = () => 1;\n" },
    { path: "packages/app/src/page/index.ts", text: "export const page = 2;\n" },
    { path: "apps/desktop/src/renderer/renderer.ts", text: 'import { view } from "@x/app/view";\nimport { page } from "@x/app";\nimport { other } from "@x/other";\nexport const mount = () => [view(), page, other];\n' },
    { path: "apps/desktop/src/renderer/renderer.test.ts", text: 'import { mount } from "./renderer.js";\ntest("3.15 the renderer mounts the page", () => mount());\n' },
  ];
  const survey = surveyStory(tree, [{ id: "cap-view", title: "2 · View" }, { id: "cap-desktop", title: "3 · Desktop" }], {}, ["app", "desktop"], [
    { root: "packages/app/", name: "@x/app", exports: { ".": "./src/page/index.ts", "./view": "./src/view/index.ts" } },
    { root: "apps/desktop/", name: "@x/desktop", exports: {} },
  ]);
  assert.deepEqual(survey.files.map(({ path, capability }) => [path, capability]), [
    ["packages/app/src/view/index.ts", "cap-desktop"], ["packages/app/src/view/draw.ts", "cap-desktop"], ["packages/app/src/page/index.ts", "cap-desktop"],
    ["apps/desktop/src/renderer/renderer.ts", "cap-desktop"],
  ]);
  assert.deepEqual(survey.imports.filter(({ from }) => from.startsWith("apps/")), [
    { from: "apps/desktop/src/renderer/renderer.ts", to: "packages/app/src/view/index.ts" },
    { from: "apps/desktop/src/renderer/renderer.ts", to: "packages/app/src/page/index.ts" },
  ]);
});

test("8.34 a test file's literal new URL entry point inside an entryPoints array is an ordinary import of the file it names; a URL elsewhere reaches nothing", () => {
  const tree = [
    { path: "src/view/view.ts", text: 'import { palette } from "./styles.js";\nexport const view = palette;\n' },
    { path: "src/view/styles.ts", text: "export const palette = 1;\n" },
    { path: "src/view/script.ts", text: "export const script = 1;\n" },
    { path: "src/view/view.test.ts", text: [
      'import { fileURLToPath } from "node:url";',
      'const page = bundled({ entryPoints: [fileURLToPath(new URL("./view.ts", import.meta.url))] });',
      'const other = spawn(fileURLToPath(new URL("./script.ts", import.meta.url)));',
      'test("4.2 the view draws in the browser", () => [page, other]);',
    ].join("\n") },
  ];
  const survey = surveyStory(tree, [{ id: "cap-view", title: "4 · View" }], {}, "site");
  assert.deepEqual(survey.files.map(({ path, capability }) => [path, capability]), [
    ["src/view/view.ts", "cap-view"], ["src/view/styles.ts", "cap-view"], ["src/view/script.ts", undefined],
  ]);
});

test("8.14 a test file that runs an imported behaviour suite carries the suite's numbered titles, for its proofs and its reach; comments and a file that registers no tests credit nothing", () => {
  const suite = [
    'import { test } from "node:test";',
    'import { store } from "./store.js";',
    "export function storeSuite(label: string): void {",
    "  function contract(number: string, title: string, body: () => void): void {",
    "    test(`${number} [${label}] ${title}`, body);",
    "  }",
    '  contract("2.1", "save replaces", () => store);',
    '  // contract("2.9", "commented", () => store);',
    '  contract("map 2.2", "foreign proof", () => store);',
    "}",
  ].join("\n");
  const surveyed = surveyStory([
    { path: "src/store.ts", text: "export const store = true;" },
    { path: "src/suite.ts", text: suite },
    { path: "src/inert.ts", text: 'export const register = (number: string) => number;\nregister("2.8");' },
    { path: "src/memory.test.ts", text: 'import { storeSuite } from "./suite.js";\nimport { register } from "./inert.js";\nstoreSuite("memory");\n' },
  ], [{ id: "transactions", title: "2 · Library transactions" }], {}, "library");
  assert.deepEqual(surveyed.tests?.find(file => file.path === "src/memory.test.ts")?.titles, [
    { number: "2.1", title: "2.1" },
    { package: "map", number: "2.2", title: "map 2.2" },
  ]);
  assert.equal(surveyed.files.find(file => file.path === "src/store.ts")?.capability, "transactions");
});

const hookCaps = [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-hooks", title: "4 · Hooks" }, { id: "cap-merges", title: "5 · Merges" }];
const hookFiles = (opening: string, extra: { path: string; text: string }[] = []) => [
  { path: "src/hooks/hooks.ts", text: `${opening}\nexport const shared = 1;\n` },
  { path: "src/claims.test.ts", text: 'import { shared } from "./hooks/hooks.js";\ntest("3.1 claims", () => shared);\ntest("3.2 again", () => shared);\n' },
  { path: "src/hooks.test.ts", text: 'import { shared } from "./hooks/hooks.js";\ntest("4.1 hooks", () => shared);\n' },
  ...extra,
];
const surveyedHooks = (opening: string, extra?: { path: string; text: string }[]) => surveyStory(hookFiles(opening, extra), hookCaps).files.find((file) => file.path === "src/hooks/hooks.ts");
const capabilityJson = (path: string, declaration: object) => ({ path, text: JSON.stringify(declaration) });

test("8.15 a source file's declaration, its nearest capability.json's exception naming it else that capability.json's capability, puts it in capability N when N's tests reach it; a declaration they do not reach, or none, leaves inference; each declared file records declared, declaredIn and reachedBy, and no capability.json is a surveyed file", () => {
  assert.deepEqual(surveyedHooks("/** A shared hook. */"), { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims" }, "undeclared, the most tests win");
  assert.deepEqual(surveyedHooks("/** A shared hook. */", [capabilityJson("src/hooks/capability.json", { capability: "4 · Hooks" })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-hooks", declared: 4, declaredIn: "src/hooks/capability.json", reachedBy: [3, 4] }, "declared by its folder's capability.json and reached, the declaration wins");
  assert.deepEqual(surveyedHooks("/** A shared hook. */", [capabilityJson("src/hooks/capability.json", { capability: "5 · Merges" })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims", declared: 5, declaredIn: "src/hooks/capability.json", reachedBy: [3, 4] }, "a declaration no test of it reaches is inferred instead");
  assert.equal(surveyedHooks("/** A shared hook. */", [capabilityJson("src/hooks/capability.json", { capability: "5 · Merges" }), { path: "src/merges.test.ts", text: 'import "./hooks/hooks.js";\ntest("5.1 merges", () => {});\n' }])?.capability, "cap-merges", "reached, it holds");
  assert.deepEqual(surveyedHooks("/** A shared hook. */", [capabilityJson("src/hooks/capability.json", { capability: "5 · Merges", exceptions: { "hooks.ts": "4 · Hooks" } })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-hooks", declared: 4, declaredIn: "src/hooks/capability.json", reachedBy: [3, 4] }, "an exception naming the file outranks its capability.json's capability");
  assert.deepEqual(surveyedHooks("/** A shared hook. */", [capabilityJson("src/capability.json", { capability: "5 · Merges", exceptions: { "hooks/hooks.ts": "4 · Hooks" } })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-hooks", declared: 4, declaredIn: "src/capability.json", reachedBy: [3, 4] }, "an exception in a capability.json further up names a file below it by its path from there");
  assert.deepEqual(surveyedHooks("/** A shared hook. */", [capabilityJson("src/capability.json", { capability: "3 · Claims" }), capabilityJson("src/hooks/capability.json", { capability: "4 · Hooks" })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-hooks", declared: 4, declaredIn: "src/hooks/capability.json", reachedBy: [3, 4] }, "the nearest capability.json's capability wins over one further up");
  assert.deepEqual(surveyedHooks("/** A shared hook. */", [capabilityJson("src/capability.json", { capability: "4 · Hooks" }), capabilityJson("src/hooks/capability.json", { exceptions: { "other.ts": "5 · Merges" } })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-hooks", declared: 4, declaredIn: "src/capability.json", reachedBy: [3, 4] }, "a nearer capability.json with no capability of its own leaves the one further up");
  assert.deepEqual(surveyStory(hookFiles("/** A shared hook. */", [capabilityJson("src/hooks/capability.json", { capability: "4 · Hooks" })]), hookCaps).files.map(({ path }) => path), ["src/hooks/hooks.ts"]);
});

test("8.74 a declared source file the coverage map has no entry for stands on its declared capability though no test reaches it, when the story has that capability; a file the map lists keeps 8.15's rule", () => {
  const unreached = [capabilityJson("src/hooks/capability.json", { capability: "5 · Merges" })];
  const other = { path: "src/other.ts", text: "export const other = 1;\n" };
  const surveyedWith = (coverage: Record<string, Record<string, number>>, extra = unreached) =>
    surveyStory([...hookFiles("/** A shared hook. */", [...extra, other])], hookCaps, coverage).files.find((file) => file.path === "src/hooks/hooks.ts");
  assert.deepEqual(surveyedWith({ "src/other.ts": { "3": 2 } }),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-merges", declared: 5, declaredIn: "src/hooks/capability.json", reachedBy: [3, 4] }, "absent from a non-empty map, the declared capability holds");
  assert.deepEqual(surveyedWith({ "src/other.ts": { "3": 2 }, "src/hooks/hooks.ts": { "3": 4 } }),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims", declared: 5, declaredIn: "src/hooks/capability.json", reachedBy: [3, 4] }, "listed by the map, an unreached declaration is inferred");
  assert.deepEqual(surveyedWith({}),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims", declared: 5, declaredIn: "src/hooks/capability.json", reachedBy: [3, 4] }, "with no map at all, an unreached declaration is inferred");
  assert.equal(surveyedWith({ "src/other.ts": { "3": 2 } }, [capabilityJson("src/hooks/capability.json", { capability: "9 · Absent" })])?.capability, "cap-claims", "a declared capability the story lacks leaves inference");
});

test("8.1, 8.15 a test naming contracts on two capabilities credits both for every file it reaches, so separate declarations to those capabilities both hold and record both in reachedBy", () => {
  const surveyed = surveyStory([
    { path: "src/claims/claim.ts", text: "export const claim = 1;\n" },
    { path: "src/tools/tool.ts", text: "export const tool = 2;\n" },
    capabilityJson("src/claims/capability.json", { capability: "7 · Claims" }),
    capabilityJson("src/tools/capability.json", { capability: "38 · Tools" }),
    { path: "src/shared.test.ts", text: 'import { claim } from "./claims/claim.js";\nimport { tool } from "./tools/tool.js";\ntest("7.3, 38.1 shared proof", () => [claim, tool]);\n' },
  ], [{ id: "cap-claims", title: "7 · Claims" }, { id: "cap-tools", title: "38 · Tools" }]);
  assert.deepEqual(surveyed.files, [
    { path: "src/claims/claim.ts", lines: 1, capability: "cap-claims", declared: 7, declaredIn: "src/claims/capability.json", reachedBy: [7, 38] },
    { path: "src/tools/tool.ts", lines: 1, capability: "cap-tools", declared: 38, declaredIn: "src/tools/capability.json", reachedBy: [7, 38] },
  ]);
});

test("8.15 a source file opening with a \"Capability N · title\" header and covered by no capability.json is undeclared: it records no declared, and inference places it, whatever the header's form, number or reach", () => {
  assert.deepEqual(surveyedHooks("/**\n * Capability 4 · Hooks: the edit hook.\n */"),
    { path: "src/hooks/hooks.ts", lines: 4, capability: "cap-claims" }, "a block header declares nothing, and the most tests win");
  assert.deepEqual(surveyedHooks("#!/usr/bin/env node\n// Capability 4 · Hooks"),
    { path: "src/hooks/hooks.ts", lines: 3, capability: "cap-claims" }, "a line header after a shebang declares nothing");
  assert.deepEqual(surveyedHooks("/** Capability 5 · Merges */"),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims" }, "a header naming a capability no test reaches declares nothing");
  assert.deepEqual(surveyedHooks("/** Capability 5 · Merges */", [{ path: "src/merges.test.ts", text: 'import "./hooks/hooks.js";\ntest("5.1 merges", () => {});\n' }]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims" }, "a header naming a capability whose test reaches it declares nothing either");
  assert.deepEqual(surveyedHooks("// Capability 4 · Hooks", [capabilityJson("src/other/capability.json", { capability: "3 · Claims" })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims" }, "a capability.json in a sibling folder covers nothing, and the header still declares nothing");
  assert.deepEqual(surveyedHooks("// Capability 4 · Hooks", [capabilityJson("src/capability.json", { capability: "3 · Claims" })]),
    { path: "src/hooks/hooks.ts", lines: 2, capability: "cap-claims", declared: 3, declaredIn: "src/capability.json", reachedBy: [3, 4] }, "the capability.json above the file is its only declaration");
});

test("8.41 deciding which strings are a call's first argument reads text in proportion to the file, not to its strings times its length", () => {
  const file = (count: number) => ({ path: "src/claims/many.test.ts", text: 'const lead = "3.1";\n' + Array.from({ length: count }, (_, i) => `test("3.${i + 2} case ${i}", () => claim("arg ${i}"));\n`).join("") });
  const readBy = (text: string): number => {
    const exec = RegExp.prototype.exec;
    const seen = new Set<string>();
    RegExp.prototype.exec = function (this: RegExp, input: string) {
      seen.add(String(input));
      return exec.call(this, input);
    };
    try {
      surveyStory([{ path: "src/claims/claim.ts", text: "export const claim = () => 1;\n" }, { path: "src/claims/many.test.ts", text }], capabilities);
    } finally {
      RegExp.prototype.exec = exec;
    }
    return [...seen].reduce((sum, input) => sum + input.length, 0);
  };
  const { text } = file(400);
  const read = readBy(text);
  assert.ok(read < 10 * text.length, `${read} characters read for a ${text.length}-character file`);
  assert.deepEqual(surveyStory([{ path: "src/claims/claim.ts", text: "export const claim = () => 1;\n" }, file(3)], capabilities).tests?.[0]?.titles?.map(({ number }) => number), ["3.2", "3.3", "3.4"]);
});

test("8.79 five tests reaching the same files resolve those files' imports no more often than one test does, with every reach and import still reported", () => {
  const source = [
    { path: "src/shared.ts", text: 'import { leaf } from "@x/shop/leaf";\nimport type { Shape } from "@x/shop/shape";\nconst old = require("@x/shop/old");\nexport const shared = (shape: Shape) => [leaf, old, shape];\n' },
    { path: "src/leaf.ts", text: "export const leaf = 1;\n" },
    { path: "src/shape.ts", text: 'import type { Side } from "@x/shop/side";\nexport type Shape = Side;\n' },
    { path: "src/side.ts", text: "export type Side = string;\n" },
    { path: "src/old.js", text: "module.exports = 1;\n" },
  ];
  const surveyedBy = (count: number) => {
    let reads = 0;
    const shop = {
      name: "@x/shop",
      get root() { reads += 1; return ""; },
      exports: { "./leaf": "./src/leaf.ts", "./shape": "./src/shape.ts", "./side": "./src/side.ts", "./old": "./src/old.js" },
    };
    const tests = Array.from({ length: count }, (_, at) => ({ path: `src/shared-${at}.test.ts`, text: `import { shared } from "./shared.js";\ntest("3.${at + 1} shared", () => shared);\n` }));
    const surveyed = surveyStory([...source, ...tests], capabilities, {}, undefined, [shop]);
    return { surveyed, reads };
  };
  const one = surveyedBy(1);
  const five = surveyedBy(5);

  assert.deepEqual(five.surveyed.files.map(({ path, capability }) => [path, capability]), source.map(({ path }) => [path, "cap-claims"]));
  assert.deepEqual(five.surveyed.imports, [
    { from: "src/shared.ts", to: "src/leaf.ts" },
    { from: "src/shared.ts", to: "src/shape.ts" },
    { from: "src/shared.ts", to: "src/old.js" },
    { from: "src/shape.ts", to: "src/side.ts" },
  ]);
  assert.deepEqual(five.surveyed.tests?.map((file) => file.imports), Array.from({ length: 5 }, (_, at) => [{ from: `src/shared-${at}.test.ts`, to: "src/shared.ts" }]));
  assert.ok(one.reads > 0, "the imports were resolved against the package");
  assert.equal(five.reads, one.reads);
});

test("8.79 a later survey of the same file objects resolves their imports against the files that survey was handed", () => {
  const main = { path: "src/main.ts", text: 'import { added } from "./added.js";\nexport const main = added;\n' };
  const proof = { path: "src/main.test.ts", text: 'import { main } from "./main.js";\ntest("3.1 main", () => main);\n' };
  assert.deepEqual(surveyStory([main, proof], capabilities).imports, []);
  const after = surveyStory([main, proof, { path: "src/added.ts", text: "export const added = 1;\n" }], capabilities);
  assert.deepEqual(after.imports, [{ from: "src/main.ts", to: "src/added.ts" }]);
  assert.equal(after.files.find((file) => file.path === "src/added.ts")?.capability, "cap-claims");
});

test("8.4 a nameless export the parser recovers from neither aborts the survey nor hides the file's import, and the edge it makes between capabilities is still derived", () => {
  for (const nameless of ["export interface {}", "export namespace {}"]) {
    const tree = [
      { path: "src/main.ts", text: "export const answer = 42;\n" },
      { path: "src/user.ts", text: `import { answer } from "./main.js";\nexport const user = answer;\n${nameless}\n` },
    ];
    assert.deepEqual(surveyStory(tree, capabilities).imports, [{ from: "src/user.ts", to: "src/main.ts" }], nameless);
    const owners = new Map([["src/main.ts", "cap-claims"], ["src/user.ts", "cap-merges"]]);
    assert.deepEqual(storyEdges([{ id: "shop", files: tree, packages: [], owners }]).get("shop"),
      [{ story: "shop", from: "cap-merges", to: "cap-claims", typeOnly: false, files: [{ from: "src/user.ts", to: "src/main.ts", typeOnly: false }] }], nameless);
  }
});

test("8.18 after a story is surveyed, an import of a name its testing/ barrel passes on is still an edge to the capability of the file defining it", () => {
  const till = [
    { path: "till/src/testing/index.ts", text: 'export { price } from "../prices.js";\n' },
    { path: "till/src/prices.ts", text: "export const price = 1;\n" },
  ];
  const shop = [{ path: "shop/src/cart.ts", text: 'import { price } from "@x/till/testing";\nexport const cart = price;\n' }];
  const packages = [{ name: "@x/till", root: "till/", exports: { "./testing": "./src/testing/index.ts" } }];
  surveyStory(till, capabilities, {}, undefined, packages);
  const edges = storyEdges([
    { id: "shop", files: shop, packages: [], owners: new Map([["shop/src/cart.ts", "cap-cart"]]) },
    { id: "till", files: till, packages, owners: new Map([["till/src/prices.ts", "cap-prices"]]) },
  ]);
  assert.deepEqual(edges.get("shop"), [{ story: "till", from: "cap-cart", to: "cap-prices", typeOnly: false, files: [{ from: "shop/src/cart.ts", to: "till/src/prices.ts", typeOnly: false }] }]);
});

test("8.14 a suite file that requires node:test by an escaped name still lends its titles to the test file that runs it", () => {
  const surveyed = surveyStory([
    { path: "src/suite.js", text: 'const { test } = require("node\\u003atest");\nmodule.exports = () => test("3.2 the suite holds", () => {});\n' },
    { path: "src/memory.test.js", text: 'const suite = require("./suite.js");\nsuite();\n' },
  ], capabilities);
  assert.deepEqual(surveyed.tests?.map((file) => [file.path, file.titles]), [["src/memory.test.js", [{ number: "3.2", title: "3.2 the suite holds" }]]]);
});

test("8.12 a half-typed require the parser recovers with no argument neither aborts the survey nor hides the file's import from it, its specifiers or its edges", () => {
  const half = { path: "src/half.ts", text: 'import "./main";\nrequire(,);\n' };
  const tree = [{ path: "src/main.ts", text: "export const answer = 42;\n" }, half];
  assert.deepEqual(surveyStory(tree, capabilities).imports, [{ from: "src/half.ts", to: "src/main.ts" }]);
  assert.deepEqual(specifiersOf(half), ["./main"]);
  const owners = new Map([["src/main.ts", "cap-claims"], ["src/half.ts", "cap-merges"]]);
  assert.deepEqual(storyEdges([{ id: "shop", files: tree, packages: [], owners }]).get("shop"),
    [{ story: "shop", from: "cap-merges", to: "cap-claims", typeOnly: false, files: [{ from: "src/half.ts", to: "src/main.ts", typeOnly: false }] }]);
});
