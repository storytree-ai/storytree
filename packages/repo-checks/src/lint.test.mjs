// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { gateSteps } from "./gate-steps.mjs";
import { lint, RULES } from "./lint.mjs";

test("8.5 pnpm lint runs its rules and fails naming each rule and file that breaks; it passes when none does", async (t) => {
  assert.deepEqual(RULES.map(({ name }) => name), ["type-imports", "package-boundaries", "allocation", "process-match", "workflow-env", "oxlint", "length"]);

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

test("8.39 · pnpm lint prints each length warning as a warning and counts none as a problem: a run whose only findings are warnings exits 0 and says clean", async () => {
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

test("8.39 · a warnings rule that throws, by rejecting or synchronously, fails nothing: lint logs each as '<name> (warning): ' with the error's message, runs the rules after it, and exits 0", async () => {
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

test("8.5 the gate runs pnpm lint as one of its steps, in place of the type-import check on its own", () => {
  const names = gateSteps.map(({ name }) => name);
  assert.ok(names.includes("lint"), names.join(", "));
  assert.ok(!names.includes("check:type-imports"), names.join(", "));
  const { args } = gateSteps.find(({ name }) => name === "lint").command();
  assert.equal(args.at(-1), "packages/repo-checks/src/lint.mjs");
});
