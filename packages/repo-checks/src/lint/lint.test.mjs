import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { gateSteps } from "../door/index.mjs";
import { lint, RULES } from "./index.mjs";

test("14.1 pnpm lint runs its rules and fails naming each rule and file that breaks; it passes when none does", async (t) => {
  assert.deepEqual(RULES.map(({ name }) => name), ["type-imports", "package-boundaries", "allocation", "process-match", "kill-wait", "pg-pool-outside-library", "json-lines-readline", "part-await", "workflow-env", "bare-test-harness", "sql-comments", "oxlint", "length"]);

  const root = mkdtempSync(path.join(tmpdir(), "lint-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages", "mark", "src"), { recursive: true });
  writeFileSync(path.join(root, "packages", "mark", "src", "orphan.mjs"), "export const orphan = 1;\n");
  const lines = [];
  const code = await lint({ root, rules: RULES.filter(({ name }) => name === "allocation"), log: (line) => lines.push(line) });
  assert.equal(code, 1);
  assert.ok(lines.some((line) => /^allocation: packages\/mark\/src\/orphan\.mjs /.test(line)), lines.join("\n"));

  const broken = [{ name: "clean", problems: async () => [] }, { name: "rule-b", problems: () => ["packages/x/a.ts breaks it", "packages/x/b.ts too"] }];
  lines.length = 0;
  assert.equal(await lint({ root, rules: broken, log: (line) => lines.push(line) }), 1);
  assert.deepEqual(lines.slice(0, 2), ["rule-b: packages/x/a.ts breaks it", "rule-b: packages/x/b.ts too"]);
  assert.match(lines.at(-1), /2 problems/);

  lines.length = 0;
  assert.equal(await lint({ root, rules: broken.slice(0, 1), log: (line) => lines.push(line) }), 0);
  assert.match(lines.at(-1), /clean/);
});

test("14.9 · pnpm lint prints each length warning as a warning and counts none as a problem: a run whose only findings are warnings exits 0 and says clean", async () => {
  const root = tmpdir();
  const lines = [];
  const length = { name: "length", warnings: async () => ["src/a.mjs:1 big is 81 lines, past 80", "src/b.mjs is 601 lines, past 600"] };
  assert.equal(await lint({ root, rules: [length], log: (line) => lines.push(line) }), 0);
  assert.deepEqual(lines.slice(0, 2), ["length (warning): src/a.mjs:1 big is 81 lines, past 80", "length (warning): src/b.mjs is 601 lines, past 600"]);
  assert.match(lines.at(-1), /^lint: clean /);

  lines.length = 0;
  assert.equal(await lint({ root, rules: [{ name: "rule-b", problems: () => ["packages/x/a.ts breaks it"] }, length], log: (line) => lines.push(line) }), 1);
  assert.match(lines.at(-1), /^lint: 1 problem /);

  const { lengthWarnings } = await import("./length-rule.mjs");
  assert.deepEqual(RULES.filter(({ name }) => name === "length").map(({ warnings }) => warnings), [lengthWarnings]);
});

test("14.9 · a warnings rule that throws, by rejecting or synchronously, fails nothing: lint logs each as '<name> (warning): ' with the error's message, runs the rules after it, and exits 0", async () => {
  const lines = [];
  const rules = [
    { name: "length", warnings: async () => { throw new Error("git merge-base found no origin/main"); } },
    { name: "sync-warn", warnings: () => { throw new Error("the library read failed: connection refused"); } },
    { name: "after", problems: () => ["packages/x/a.ts breaks it"] },
  ];
  assert.equal(await lint({ root: tmpdir(), rules: rules.slice(0, 2), log: (line) => lines.push(line) }), 0);
  assert.ok(lines.some((line) => line.startsWith("length (warning): ") && line.includes("git merge-base found no origin/main")), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith("sync-warn (warning): ") && line.includes("the library read failed: connection refused")), lines.join("\n"));
  assert.match(lines.at(-1), /^lint: clean /);

  lines.length = 0;
  assert.equal(await lint({ root: tmpdir(), rules, log: (line) => lines.push(line) }), 1);
  assert.ok(lines.includes("after: packages/x/a.ts breaks it"), lines.join("\n"));
  assert.match(lines.at(-1), /^lint: 1 problem /);
});

test("14.1 the gate runs pnpm lint as one of its steps, in place of the type-import check on its own", () => {
  const names = gateSteps.map(({ name }) => name);
  assert.ok(names.includes("lint"), names.join(", "));
  assert.ok(!names.includes("check:type-imports"), names.join(", "));
  const { args } = gateSteps.find(({ name }) => name === "lint").command();
  assert.equal(args.at(-1), "packages/repo-checks/src/door/lint.mjs");
});

const lengthSteps = (count) => Array.from({ length: count - 2 }, (_, i) => `  step${i}();`);
const lengthFn = (name, count) => [`export function ${name}() {`, ...lengthSteps(count), "}"];
const lengthConsts = (count) => Array.from({ length: count }, (_, i) => `export const v${i} = ${i};`);

function lengthTree(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "lint-length-"));
  t.after(() => removeTemp(root));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), `${body.join("\n")}\n`);
  }
  return root;
}

async function lengthRun(root, paths, rules = []) {
  const lines = [];
  const code = await lint({ root, argv: ["--length", ...paths], rules, log: (line) => lines.push(...String(line).split("\n")) });
  return { code, lines };
}

test("14.12 · pnpm lint --length prints each named file's counted lines against 600 and each function's lines against 80, saying 'past' only for the one over", async (t) => {
  const root = lengthTree(t, {
    "packages/x/src/over.mjs": [...lengthFn("bigOne", 81), "", "", "", ...lengthFn("tinyTwo", 10), ...Array(30).fill(""), ...lengthConsts(510)],
    "packages/x/src/full.mjs": [...lengthFn("exactEighty", 80), ...Array(20).fill(""), ...lengthConsts(520)],
  });
  const absolute = path.join(root, "packages/x/src/full.mjs");
  const { code, lines } = await lengthRun(root, ["packages/x/src/over.mjs", absolute]);
  assert.equal(code, 0);
  const text = lines.join("\n");

  const overFile = lines.filter((line) => line.includes("packages/x/src/over.mjs"));
  assert.equal(overFile.length, 1, text);
  assert.match(overFile[0], /\b601\b/, text);
  assert.match(overFile[0], /\b600\b/, text);
  assert.match(overFile[0], /\bpast\b/, text);

  const fullFile = lines.filter((line) => line.includes("packages/x/src/full.mjs"));
  assert.equal(fullFile.length, 1, text);
  assert.ok(!fullFile[0].includes(root), text);
  assert.match(fullFile[0], /\b600\b/, text);
  assert.ok(!/\b620\b|\b6[1-9]\d\b/.test(fullFile[0]), text);
  assert.ok(!/\bpast\b/.test(fullFile[0]), text);

  const big = lines.filter((line) => /\bbigOne\b/.test(line));
  assert.equal(big.length, 1, text);
  assert.match(big[0], /\b1\b/, text);
  assert.match(big[0], /\b81\b/, text);
  assert.match(big[0], /\b80\b/, text);
  assert.match(big[0], /\bpast\b/, text);

  const tiny = lines.filter((line) => /\btinyTwo\b/.test(line));
  assert.equal(tiny.length, 1, text);
  assert.match(tiny[0], /\b85\b/, text);
  assert.match(tiny[0], /\b10\b/, text);
  assert.match(tiny[0], /\b80\b/, text);
  assert.ok(!/\bpast\b/.test(tiny[0]), text);

  const exact = lines.filter((line) => /\bexactEighty\b/.test(line));
  assert.equal(exact.length, 1, text);
  assert.match(exact[0], /\b80\b/, text);
  assert.ok(!/\bpast\b/.test(exact[0]), text);

  assert.ok(lines.indexOf(overFile[0]) < lines.indexOf(big[0]) && lines.indexOf(big[0]) < lines.indexOf(tiny[0]) && lines.indexOf(tiny[0]) < lines.indexOf(fullFile[0]), text);
});

test("14.12 · pnpm lint --length names a missing path, and a file code measures does not read, each on one line saying 'not measured', and still measures the paths beside them", async (t) => {
  const root = lengthTree(t, {
    "packages/x/src/over.mjs": [...lengthFn("bigOne", 81), ...lengthConsts(520)],
    "docs/notes.md": Array.from({ length: 700 }, (_, i) => `line ${i}`),
  });
  const { code, lines } = await lengthRun(root, ["packages/x/src/gone.mjs", "docs/notes.md", "packages/x/src/over.mjs"]);
  assert.equal(code, 0);
  const text = lines.join("\n");
  for (const [file, reason] of [["packages/x/src/gone.mjs", /no such file/], ["docs/notes.md", /not a file the code measures/]]) {
    const named = lines.filter((line) => line.includes(file));
    assert.equal(named.length, 1, text);
    assert.match(named[0], /not measured/, text);
    assert.match(named[0], reason, text);
  }
  assert.ok(lines.some((line) => line.includes("packages/x/src/over.mjs") && /\b601\b/.test(line)), text);
  assert.equal(lines.filter((line) => /not measured/.test(line)).length, 2, text);
});

test("14.12 · pnpm lint --length runs none of lint's rules and exits 0 however long the files, in a directory with no git", async (t) => {
  const root = lengthTree(t, { "packages/x/src/over.mjs": [...lengthFn("bigOne", 200), ...lengthConsts(700)] });
  const called = [];
  const rules = [
    { name: "problems", problems: () => { called.push("problems"); return ["packages/x/a.ts breaks it"]; } },
    { name: "length", warnings: () => { called.push("warnings"); return ["packages/x/b.ts is long"]; } },
  ];
  const { code, lines } = await lengthRun(root, ["packages/x/src/over.mjs"], rules);
  assert.equal(code, 0);
  assert.deepEqual(called, []);
  const text = lines.join("\n");
  assert.ok(!/breaks it|is long|lint: /.test(text), text);
  assert.ok(lines.some((line) => /\b900\b/.test(line) && /\bpast\b/.test(line)), text);
});

const lengthBlock = (open, count) => [open, ...lengthSteps(count), "});"];

test("14.12 · pnpm lint --length prints no line for a describe(), describe.skip() or describe.only() callback, while it prints each test callback's inside one, and counts the whole file", async (t) => {
  const file = "packages/x/src/suite.test.mjs";
  const root = lengthTree(t, {
    [file]: [
      "describe(backend.label, () => {",
      ...lengthBlock('  test("one", () => {', 81),
      ...lengthBlock('  test.skip("two", () => {', 10),
      ...lengthBlock('  test.only("three", () => {', 12),
      "});",
      ...lengthBlock('describe.skip("skipped", () => {', 90),
      ...lengthBlock('describe.only("focused", () => {', 91),
      ...lengthBlock('describe("named", function suite() {', 92),
      ...lengthConsts(300),
    ],
  });
  const { code, lines } = await lengthRun(root, [file]);
  assert.equal(code, 0);
  assert.deepEqual(lines, [
    `${file}: 678 counted lines against 600, past it`,
    "  <callback of test> (line 2): 81 lines against 80, past it",
    "  <callback of skip> (line 83): 10 lines against 80",
    "  <callback of only> (line 93): 12 lines against 80",
  ]);
});
