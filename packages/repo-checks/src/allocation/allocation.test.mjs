import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { allocationProblems } from "./allocation.mjs";
import { STORIES } from "../package-boundaries/package-boundaries.mjs";

const story = STORIES.find(id => id !== "app");

function plant(files) {
  const at = mkdtempSync(path.join(tmpdir(), "allocation-guard-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    writeFileSync(path.join(at, file), text);
  }
  return at;
}

const SOURCE = {
  [`packages/${story}/src/cart.ts`]: "export const add = (a: number, b: number) => a + b;\n",
  [`packages/${story}/src/cart.test.ts`]: 'import { test } from "node:test";\nimport { add } from "./cart.js";\ntest("1.1 · adds", () => add(1, 2));\n',
};

const root = fileURLToPath(new URL("../../../..", import.meta.url));

test("6.1 · this checkout leaves no source file of a story package unallocated, misdeclared or undeclared", async () => {
  assert.deepEqual(await allocationProblems(root), []);
});

test("6.1 · a source file of a story package that no capability.json at or above its folder declares fails the allocation guardrail, naming the file and the capability.json to declare it in; declared, it passes", async () => {
  const bare = plant(SOURCE);
  const declared = plant({ ...SOURCE, [`packages/${story}/src/capability.json`]: JSON.stringify({ capability: "1 · Cart" }) });
  try {
    const problems = await allocationProblems(bare);
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.ok(problems[0].includes(`packages/${story}/src/cart.ts declares no capability`), problems[0]);
    assert.ok(problems[0].includes(`packages/${story}/src/capability.json`), problems[0]);
    assert.deepEqual(await allocationProblems(declared), []);
  } finally {
    await removeTemp(bare);
    await removeTemp(declared);
  }
});

test("6.3 · allocationProblems returns the stale-proof problem for a story package whose survey-browser-coverage.json records a source file that no longer exists, and none when the file exists", async () => {
  const proof = `${story} 1.1 the click answers`;
  const declared = { ...SOURCE, [`packages/${story}/src/capability.json`]: JSON.stringify({ capability: "1 · Cart" }) };
  const stale = plant({ ...declared, [`packages/${story}/survey-browser-coverage.json`]: JSON.stringify({ [proof]: { "src/gone.ts": { 1: 1 } } }) });
  const fresh = plant({ ...declared, [`packages/${story}/survey-browser-coverage.json`]: JSON.stringify({ [proof]: { "src/cart.ts": { 1: 1 } } }) });
  try {
    const problems = await allocationProblems(stale);
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.ok(problems[0].includes(`packages/${story}/src/gone.ts`), problems[0]);
    assert.ok(problems[0].includes(proof), problems[0]);
    assert.deepEqual(await allocationProblems(fresh), []);
  } finally {
    await removeTemp(stale);
    await removeTemp(fresh);
  }
});
