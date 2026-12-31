import assert from "node:assert/strict";
import { test } from "node:test";

import { boundaryProblems } from "./package-boundaries.mjs";
import { plant, lines, manifest } from "./testing/work-imports-plant.mjs";

async function check(root) {
  const { healthImportProblems } = await import("./health-imports.mjs").catch((refused) => assert.fail(`health-imports.mjs cannot be loaded: ${refused.message}`));
  return healthImportProblems(root);
}

const refusal = (file, name) => `${file} takes ${name} from The library's contract health: take it through Contract health (@storytree/contract-health) instead`;

const dependencies = { "@storytree/library": "workspace:*", "@storytree/contract-health": "workspace:*" };

const REPOSITORY = {
  "packages/library/package.json": manifest("@storytree/library", "story_00000000000a"),
  "packages/library/src/index.ts": lines('export * from "./door/index.js";'),
  "packages/library/src/door/index.ts": lines(
    'export { ANCHOR_ID, heldBack, reportContract } from "../map/index.js";',
    'export type { ContractResult, HealthState } from "../map/index.js";',
    'export { LifecycleError } from "../work/index.js";',
  ),
  "packages/library/src/map/index.ts": lines('export * from "./plan/index.js";', 'export * from "./health/index.js";'),
  "packages/library/src/map/plan/index.ts": lines('export const ANCHOR_ID = "anchor";'),
  "packages/library/src/map/health/index.ts": lines(
    "export function heldBack() {}",
    "export function reportContract() {}",
    "export type ContractResult = { contract: string };",
    'export type HealthState = "passing" | "failing";',
  ),
  "packages/library/src/work/index.ts": lines("export class LifecycleError extends Error {}"),
  "packages/contract-health/package.json": manifest("@storytree/contract-health", "story_00000000000b", { dependencies: { "@storytree/library": "workspace:*" } }),
  "packages/work-records/package.json": manifest("@storytree/work-records", "story_00000000000c", { dependencies: { "@storytree/library": "workspace:*" } }),
  "packages/till/package.json": manifest("@storytree/till", "story_00000000000d", { dependencies }),
  "apps/desk/package.json": manifest("@storytree/desk", "story_00000000000e", { dependencies }),
  "factory/plugins/voice/package.json": manifest("@storytree/voice", "story_00000000000f", { dependencies }),
};

test("5.10 · a name the planted library exports from its src/map/health, taken from it under packages/, apps/ or factory/plugins/ by import, re-export or destructured dynamic import, in test files and Work records too, is refused once per file and name, naming both and Contract health, in sorted order; a plan name, a work name, a name taken from Contract health and any file of The library or Contract health are not", async (t) => {
  const problems = await check(plant(t, {
    ...REPOSITORY,
    "packages/till/src/take.ts": lines(
      'import { heldBack, ANCHOR_ID, LifecycleError, type HealthState } from "@storytree/library";',
      'export { heldBack } from "@storytree/library";',
    ),
    "packages/till/src/again.ts": lines('export { reportContract, ANCHOR_ID } from "@storytree/library";', 'export type { ContractResult } from "@storytree/library";'),
    "packages/till/src/late.ts": lines('export async function late() {', '  const { heldBack, ANCHOR_ID } = await import("@storytree/library");', "  return [heldBack, ANCHOR_ID];", "}"),
    "packages/till/src/till.test.ts": lines('import { reportContract } from "@storytree/library";', "void reportContract;"),
    "packages/work-records/src/index.ts": lines('export type { HealthState } from "@storytree/library";'),
    "apps/desk/src/main.mjs": lines('import { heldBack } from "@storytree/library";'),
    "factory/plugins/voice/src/say.ts": lines('import { reportContract } from "@storytree/library";'),
    "packages/till/src/good.ts": lines(
      'import { heldBack, reportContract, type HealthState } from "@storytree/contract-health";',
      'import { ANCHOR_ID, LifecycleError } from "@storytree/library";',
    ),
    "packages/library/src/door/use.ts": lines('import { heldBack } from "@storytree/library";'),
    "packages/contract-health/src/index.ts": lines('export { heldBack, reportContract } from "@storytree/library";', 'export type { HealthState } from "@storytree/library";'),
  }));

  assert.deepEqual(problems, [
    refusal("apps/desk/src/main.mjs", "heldBack"),
    refusal("factory/plugins/voice/src/say.ts", "reportContract"),
    refusal("packages/till/src/again.ts", "ContractResult"),
    refusal("packages/till/src/again.ts", "reportContract"),
    refusal("packages/till/src/late.ts", "heldBack"),
    refusal("packages/till/src/take.ts", "HealthState"),
    refusal("packages/till/src/take.ts", "heldBack"),
    refusal("packages/till/src/till.test.ts", "reportContract"),
    refusal("packages/work-records/src/index.ts", "HealthState"),
  ]);
});

test("5.10 · a library with nothing left in src/map/health refuses nothing, though the same names are still taken from it", async (t) => {
  const { "packages/library/src/map/health/index.ts": moved, ...without } = REPOSITORY;

  const problems = await check(plant(t, {
    ...without,
    "packages/library/src/map/index.ts": lines('export * from "./plan/index.js";'),
    "packages/library/src/map/plan/index.ts": lines('export const ANCHOR_ID = "anchor";', moved),
    "packages/till/src/take.ts": lines('import { heldBack, reportContract, type ContractResult, type HealthState } from "@storytree/library";'),
  }));

  assert.deepEqual(problems, []);
});

test("5.10 · the lint step's package-boundaries rule reports each health name taken from the library", async (t) => {
  const root = plant(t, {
    ...REPOSITORY,
    "packages/till/src/take.ts": lines('import { heldBack } from "@storytree/library";'),
    "factory/plugins/voice/src/say.ts": lines('import { reportContract } from "@storytree/library";'),
  });

  const reported = boundaryProblems(root);

  assert.deepEqual(reported.filter((problem) => problem.includes("contract health")), [
    refusal("factory/plugins/voice/src/say.ts", "reportContract"),
    refusal("packages/till/src/take.ts", "heldBack"),
  ], `reported:\n${reported.join("\n")}`);
});
