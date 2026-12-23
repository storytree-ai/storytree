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

const VOICE = {
  "factory/plugins/voice/package.json": JSON.stringify({ name: "@storytree/voice", story: "story_0123456789ab" }),
  "factory/plugins/voice/src/cart.ts": "export const add = (a: number, b: number) => a + b;\n",
  "factory/plugins/voice/src/cart.test.ts": 'import { test } from "node:test";\nimport { add } from "./cart.js";\ntest("1.1 · adds", () => add(1, 2));\n',
};
const coverage = (file) => ({ "factory/plugins/voice/survey-browser-coverage.json": JSON.stringify({ "voice 1.1 the click answers": { [file]: { 1: 1 } } }) });

test("6.4 · a source file of a package under factory/plugins/ that no capability.json places, or that no numbered test reaches, is refused by its path there, and so is a browser-coverage entry there for a file that is gone", async () => {
  const bare = plant({ ...VOICE, "factory/plugins/voice/src/lonely.ts": "export const lonely = 1;\n", ...coverage("src/gone.ts") });
  const kept = plant({ ...VOICE, "factory/plugins/voice/src/capability.json": JSON.stringify({ capability: "1 · Cart" }), ...coverage("src/cart.ts") });
  try {
    const problems = await allocationProblems(bare);
    const all = problems.join("\n");
    assert.equal(problems.length, 3, all);
    assert.ok(problems.some((problem) => problem.startsWith("factory/plugins/voice/src/lonely.ts (") && problem.includes("belongs to no capability")), all);
    assert.ok(problems.some((problem) => problem.startsWith("factory/plugins/voice/src/cart.ts declares no capability") && problem.includes("factory/plugins/voice/src/capability.json")), all);
    assert.ok(problems.some((problem) => problem.startsWith("factory/plugins/voice/src/gone.ts is recorded in survey-browser-coverage.json") && problem.includes("voice 1.1 the click answers")), all);
    assert.doesNotMatch(all, /packages\/voice/);
    assert.deepEqual(await allocationProblems(kept), []);
  } finally {
    await removeTemp(bare);
    await removeTemp(kept);
  }
});
