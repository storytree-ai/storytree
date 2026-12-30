import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";
import { projectRecords } from "../ledger/project-records.js";

import * as mutationTs from "./mutation.js";
import { runTests, type TestRun } from "../index.js";
import { write } from "./testing/mutation-fixtures.js";

const STORY: Record<string, string> = {
  "packages/alpha/package.json": JSON.stringify({ name: "@t/alpha", type: "module" }),
  "packages/alpha/src/sign.mjs": "export const one = (n) => n === 1;\nexport const big = (n) => n > 10;\nexport const neg = (n) => n < 0;\n",
  "packages/alpha/src/sign.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { big, one } from \"./sign.mjs\";",
    "test(\"one\", () => { assert.equal(one(1), true); assert.equal(one(2), false); });",
    "test(\"big\", () => { assert.equal(big(10 + 1), true); assert.equal(big(5), false); });",
  ].join("\n") + "\n",
  "packages/beta/package.json": JSON.stringify({ name: "@t/beta", type: "module" }),
  "packages/beta/src/lone.mjs": "export const lone = (n) => n === 2;\n",
  "packages/beta/src/broken.mjs": "export const on = (x) => x === 1;\n",
  "packages/beta/src/broken.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { on } from \"./broken.mjs\";\ntest(\"always red\", () => { assert.equal(on(1), false); });\n",
  "packages/gamma/package.json": JSON.stringify({ name: "@t/gamma", type: "module", dependencies: { "@t/alpha": "workspace:*" } }),
  "packages/gamma/src/many.mjs": "export const many = (n) => n > 2;\n",
  "packages/gamma/src/neg.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { neg } from \"../../alpha/src/sign.mjs\";\ntest(\"neg\", () => { assert.equal(neg(-1), true); assert.equal(neg(0), false); });\n",
};

function storyCheckout(): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-story-"));
  write(dir, STORY);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "story");
  return dir;
}

const counts = ({ planted, caught, judged }: { planted: number; caught: number; judged: number }) => ({ planted, caught, judged });

test("20.19 · a story's sample breaks every source line of its packages at HEAD and no test or other package's file, and reads 5 planted, 2 caught and 4 judged: a survivor its tests miss and one on a file no test reaches count, a break whose tests fail unbroken does not, and another package's test that would catch one is never run", async () => {
  const dir = storyCheckout();
  const scratch = mkdtempSync(join(tmpdir(), "qa-story-scratch-"));
  const seen: string[] = [];
  const run: TestRun = (root, tests, limitMs, env) => {
    seen.push(...tests);
    return runTests(root, tests, limitMs, env);
  };
  try {
    const reading = await mutationTs.storyMutation(dir, ["packages/alpha", "packages/beta"], { cap: 15, budgetMs: 120_000, run, scratch });
    assert.deepEqual(counts(reading), { planted: 5, caught: 2, judged: 4 });
    assert.ok(seen.includes("packages/alpha/src/sign.test.mjs"), seen.join(", "));
    assert.deepEqual(seen.filter((one) => one.startsWith("packages/gamma/")), []);
  } finally {
    await removeTemp(dir);
    await removeTemp(scratch);
  }
});

test("20.19 · a story's sample past its cap plants the cap's number of breaks spread across its lines, reading 2 planted, 1 caught and 2 judged at a cap of 2, and a second reading of the same checkout gives the same counts", async () => {
  const dir = storyCheckout();
  const scratch = mkdtempSync(join(tmpdir(), "qa-story-scratch-"));
  try {
    const options = { cap: 2, budgetMs: 120_000, run: runTests, scratch };
    const first = await mutationTs.storyMutation(dir, ["packages/alpha", "packages/beta"], options);
    assert.deepEqual(counts(first), { planted: 2, caught: 1, judged: 2 });
    const again = await mutationTs.storyMutation(dir, ["packages/alpha", "packages/beta"], { ...options, cap: 3 });
    const repeat = await mutationTs.storyMutation(dir, ["packages/alpha", "packages/beta"], { ...options, cap: 3 });
    assert.deepEqual(counts(repeat), counts(again));
    assert.equal(again.planted, 3);
  } finally {
    await removeTemp(dir);
    await removeTemp(scratch);
  }
});

test("20.19 · the QA ledger part offers storyMutation, reading 5 planted, 2 caught and 4 judged over the story's checkout", async () => {
  const dir = storyCheckout();
  try {
    const part = projectRecords.find(({ name }) => name === "QA ledger");
    assert.equal(typeof part?.storyMutation, "function");
    const reading = await part!.storyMutation!(dir, ["packages/alpha", "packages/beta"], { cap: 15, budgetMs: 120_000 });
    assert.deepEqual(counts(reading), { planted: 5, caught: 2, judged: 4 });
  } finally {
    await removeTemp(dir);
  }
});
