import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-helper-declared-test";
const DIAGNOSTIC = "declares a test inside a function that is not a describe() or suite() callback (ADR-1676): call test() directly with its whole title, and call shared set-up inside the test's body";
const linesOf = (code) => code.split("\n").flatMap((text, index) => (text.includes("@@") ? [index + 1] : []));
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, refused: false })), ...invalid.map((entry) => ({ ...entry, refused: true }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file: file ?? "packages/x/src/case.test.mjs", text: code.replaceAll("@@", "") })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, file, refused } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    const where = `case ${index}${file === undefined ? "" : ` (${file})`}: ${code}`;
    assert.deepEqual(hits.map(({ line }) => line).sort((a, b) => a - b), refused ? linesOf(code) : [], where);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, where));
  });
};
const make = (code, file) => ({ code: `${code}\n`, ...(file === undefined ? {} : { file }) });
const from = (names) => `import ${names} from "node:test";\n`;
const NAMED = from("{ describe, it, suite, test }");
const HELPER = `function contract(number, title, body) {\n  @@test(\`\${number} \${title}\`, body);\n}\ncontract("1.1", "a", () => {});`;

const VALID = [
  make(`${NAMED}test("a", () => {});\nit("b", () => {});\ntest.skip("c", () => {});`),
  make(`${NAMED}describe("a", () => {\n  test("b", () => {});\n  describe("c", { timeout: 1000 }, function () {\n    it("d", () => {});\n  });\n});\nsuite("e", async () => {\n  test("f", () => {});\n});`),
  make(`${NAMED}describe.only("a", () => {\n  test("b", () => {});\n});\ndescribe.skip("c", () => {\n  test("d", () => {});\n});\ndescribe.todo("e", () => {\n  test("f", () => {});\n});\nsuite.only("g", () => {\n  test("h", () => {});\n});\nsuite.skip("i", () => {\n  test("j", () => {});\n});\nsuite.todo("k", () => {\n  test("l", () => {});\n});`),
  make(`${NAMED}for (const name of ["a", "b"]) {\n  test(\`reads \${name}\`, () => {});\n}\ndescribe("c", () => {\n  for (let n = 0; n < 2; n++) {\n    if (n > 0) test(\`d \${n}\`, () => {});\n  }\n});`),
  make(`${NAMED}const STORES = [{ suite: (tests: () => void) => describe("memory", tests) }];\nfor (const { suite } of STORES) {\n  suite(() => {\n    test("a", () => {});\n  });\n}`, "packages/x/src/stores.test.ts"),
  make(`${NAMED}test("a", async (t) => {\n  await t.test("b", () => {});\n});`),
  make(`${NAMED}function each(t) {\n  return t.test("b", () => {});\n}\ntest("a", async (t) => {\n  await each(t);\n});`),
  make(`function test(value) {\n  return value > 0;\n}\nconst it = (value) => test(value);\nexport function raster(value) {\n  return test(value) && it(value);\n}`, "packages/x/src/raster.ts"),
  make(`${NAMED}export function matches(test, value) {\n  return test(value) && test.skip(value);\n}`, "packages/x/src/matches.mjs"),
  make(`import { test } from "@playwright/test";\nexport function contract(title) {\n  test(title, async () => {});\n}`, "packages/x/src/browser.mjs"),
  make(`${from("{ test as check }")}function declare(title) {\n  check(title, () => {});\n}\ndeclare("a");`),
  make(`${NAMED}function declare(run) {\n  run("a", () => {});\n}\ndeclare(test);`),
  make(`${NAMED}export function setUp() {\n  test.beforeEach(() => {});\n  test.after(() => {});\n}`, "packages/x/src/testing/set-up.mjs"),
  make(`${NAMED}const one = 'function declare() { test("a", () => {}); }';\nconst many = \`\nexport function declare(title) {\n  test(title, () => {});\n}\n\`;\ntest("a", () => {\n  assert.ok(one + many);\n});`),
  make(`${NAMED}${HELPER}`, "scripts/x/case.test.mjs"),
  make(`${NAMED}${HELPER}`, "docs/packages/x/src/case.test.mjs"),
];

const INVALID = [
  make(`${NAMED}${HELPER}`),
  make(`${NAMED}${HELPER}`, "apps/x/src/case.test.mjs"),
  make(`${NAMED}${HELPER}`, "factory/plugins/x/src/case.test.mjs"),
  make(`${NAMED}export function contractOn(backend: string) {\n  return (number: string, title: string, body: () => Promise<void>): void => {\n    @@test(\`\${number} [\${backend}] \${title}\`, async () => {\n      await body();\n    });\n  };\n}`, "packages/x/src/testing/health.ts"),
  make(`${NAMED}export function behaviourSuite(label: string, cases: [string, () => void][]): void {\n  for (const [title, body] of cases) {\n    @@test(\`\${label} \${title}\`, body);\n  }\n}`, "packages/x/src/behaviour-suite.ts"),
  make(`${NAMED}export function sharedSuite(label) {\n  describe(label, () => {\n    @@test("a", () => {});\n  });\n}`, "packages/x/src/shared-suite.mjs"),
  make(`${NAMED}function declare(title) {\n  @@test.only(title, () => {});\n  @@test.skip(title, () => {});\n  @@test.todo(title);\n  @@it.only(title, () => {});\n  @@it.skip(title, () => {});\n  @@it.todo(title);\n}\ndeclare("a");`),
  make(`${from("{ it }")}function declare(title) {\n  @@it(title, () => {});\n}\ndeclare("a");`),
  make(`${from("test")}function declare(title) {\n  @@test(title, () => {});\n}\ndeclare("a");`),
  make(`${NAMED}const declare = (title) => @@test(title, () => {});\ndeclare("a");`),
  make(`${NAMED}const cases = {\n  declare(title) {\n    @@test(title, () => {});\n  },\n};\ncases.declare("a");`),
  make(`${NAMED}describe("a", () => {\n  const each = (title) => {\n    @@test(title, () => {});\n  };\n  each("b");\n});`),
  make(`${NAMED}["a", "b"].forEach((title) => {\n  @@test(title, () => {});\n});`),
  make(`${NAMED}describe("a", withStore(() => {\n  @@test("b", () => {});\n}));`),
  make(`${NAMED}test("a", async () => {\n  @@test("b", () => {});\n});`),
];

test("8.73 · storytree/no-helper-declared-test refuses, at the call's line and saying to call test() directly with its whole title and to call shared set-up inside the test's body, a test or it call (.only, .skip and .todo too) imported from node:test under packages/, apps/ or factory/plugins/ with an enclosing function that is not a callback handed straight to describe or suite; calls at the top, in describe or suite callbacks and in loops, t.test(), other things named test, test code in a string and files outside those folders pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
