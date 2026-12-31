import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { boundaryProblems } from "./package-boundaries.mjs";

async function check(root) {
  const { workImportProblems } = await import("./work-imports.mjs").catch((refused) => assert.fail(`work-imports.mjs cannot be loaded: ${refused.message}`));
  return workImportProblems(root);
}

function plant(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "work-imports-"));
  t.after(() => removeTemp(root));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), typeof text === "string" ? text : JSON.stringify(text));
  }
  return root;
}

const lines = (...each) => `${each.join("\n")}\n`;

const manifest = (name, story, more = {}) => ({ name, story, type: "module", exports: { ".": "./src/index.ts" }, ...more });
const dependencies = { "@storytree/library": "workspace:*", "@storytree/work-records": "workspace:*" };

const LIBRARY = {
  "packages/library/package.json": manifest("@storytree/library", "story_00000000000a", {
    exports: {
      ".": "./src/index.ts",
      "./commands": "./src/door/commands/index.ts",
      "./fyi": "./src/work/questions/fyi.ts",
      "./prep-mark": "./src/work/questions/prep-mark.ts",
      "./reads": "./src/project/shared/reads.ts",
    },
  }),
  "packages/library/src/index.ts": lines('export * from "./door/index.js";'),
  "packages/library/src/door/index.ts": lines(
    'export { connect } from "./api/index.js";',
    'export type { Library } from "./api/index.js";',
    'export { LifecycleError, WaitLoopError } from "../work/index.js";',
    'export { ANCHOR_ID } from "../records/index.js";',
    'export { sproutRule } from "../work/in-flight/sprout.js";',
    "export type {",
    "  ArcView,",
    "  Hold,",
    '} from "../work/index.js";',
    'export { listedNotice, type OpenListing } from "../work/index.js";',
  ),
  "packages/library/src/door/api/index.ts": lines("export type Library = { name: string };", "export const connect = () => 1;"),
  "packages/library/src/door/commands/index.ts": lines(
    'export { wholeRecord } from "./record-said.js";',
    'export { holdPlanChange, overtakenSaid } from "../../work/index.js";',
    "export async function bareSaid() {}",
  ),
  "packages/library/src/door/commands/record-said.ts": lines("export const wholeRecord = 1;"),
  "packages/library/src/records/index.ts": lines('export const ANCHOR_ID = "anchor";'),
  "packages/library/src/project/shared/reads.ts": lines("export const nameReader = 1;"),
  "packages/library/src/work/index.ts": lines(
    'export { holdPlanChange, overtakenSaid, LifecycleError, WaitLoopError, listedNotice } from "./in-flight/work.js";',
    'export type { ArcView, Hold, OpenListing } from "./in-flight/work.js";',
  ),
  "packages/library/src/work/in-flight/sprout.ts": lines("export function sproutRule() {}"),
  "packages/library/src/work/in-flight/work.ts": lines(
    "export type ArcView = { id: string };",
    "export type Hold = { on: string };",
    "export interface OpenListing { increment: string }",
    "export class LifecycleError extends Error {}",
    "export class WaitLoopError extends Error {}",
    "export const holdPlanChange = 1;",
    "export function overtakenSaid() {}",
    "export function listedNotice() {}",
  ),
  "packages/library/src/work/questions/fyi.ts": lines(
    "export interface FyiNote { id: string }",
    "export type Fold = string;",
    "export class SproutError extends Error {}",
    "export function fyiLine() {}",
    "export const FYI_FAMILY = {};",
    "export async function recordSprout() {}",
  ),
  "packages/library/src/work/questions/prep-mark.ts": lines("export function prepCurrent() {}"),
};

const PACKAGES = {
  "packages/work-records/package.json": manifest("@storytree/work-records", "story_00000000000b", {
    exports: { ".": "./src/index.ts", "./commands": "./src/commands.ts" },
    dependencies: { "@storytree/library": "workspace:*" },
  }),
  "packages/work-records/src/index.ts": lines('export { holdPlanChange } from "@storytree/library/commands";', 'export type { ArcView } from "@storytree/library";'),
  "packages/work-records/src/commands.ts": lines('export { LifecycleError } from "@storytree/library";', 'export { fyiLine } from "@storytree/library/fyi";'),
  "packages/shop/package.json": manifest("@storytree/shop", "story_00000000000c"),
  "packages/shop/src/index.ts": lines("export const prepCurrent = 1;"),
  "packages/till/package.json": manifest("@storytree/till", "story_00000000000d", { dependencies: { ...dependencies, "@storytree/shop": "workspace:*" } }),
  "apps/desk/package.json": manifest("@storytree/desk", "story_00000000000e", { dependencies }),
  "factory/plugins/voice/package.json": manifest("@storytree/voice", "story_00000000000f", { dependencies }),
};

const TAKING = {
  "packages/till/src/plain.ts": [['import { holdPlanChange, bareSaid } from "@storytree/library/commands";'], ["holdPlanChange"]],
  "packages/till/src/types.ts": [['import type { ArcView } from "@storytree/library";', "export type Views = ArcView[];"], ["ArcView"]],
  "packages/till/src/inline.ts": [['import { connect, type Hold } from "@storytree/library";'], ["Hold"]],
  "packages/till/src/renamed.ts": [['import { LifecycleError as Refused, connect as open } from "@storytree/library";'], ["LifecycleError"]],
  "packages/till/src/spread.ts": [["import {", "  connect,", "  WaitLoopError,", "  type OpenListing,", "} from '@storytree/library';"], ["WaitLoopError", "OpenListing"]],
  "packages/till/src/again.ts": [['export { sproutRule, connect } from "@storytree/library";', 'export type { FyiNote, Fold as Folded } from "@storytree/library/fyi";'], ["sproutRule", "FyiNote", "Fold"]],
  "packages/till/src/late.ts": [
    [
      "export async function late() {",
      '  const { fyiLine, FYI_FAMILY: family } = await import("@storytree/library/fyi");',
      "  const {",
      "    prepCurrent,",
      '  } = await import("@storytree/library/prep-mark");',
      "  return [fyiLine, family, prepCurrent];",
      "}",
    ],
    ["fyiLine", "FYI_FAMILY", "prepCurrent"],
  ],
  "packages/till/src/view.tsx": [['import { listedNotice } from "@storytree/library";', "export const View = () => <p>{String(listedNotice)}</p>;"], ["listedNotice"]],
  "packages/till/src/till.test.ts": [['import { test } from "node:test";', 'import { holdPlanChange } from "@storytree/library/commands";', 'test("1.1 holds", () => { void holdPlanChange; });'], ["holdPlanChange"]],
  "packages/till/src/testing/seed.ts": [['import type { Library, Hold } from "@storytree/library";'], ["Hold"]],
  "apps/desk/src/main.mjs": [['import { overtakenSaid } from "@storytree/library/commands";'], ["overtakenSaid"]],
  "apps/desk/src/later.mjs": [['const { recordSprout } = await import("@storytree/library/fyi");'], ["recordSprout"]],
  "factory/plugins/voice/src/say.ts": [['import { SproutError } from "@storytree/library/fyi";'], ["SproutError"]],
};

const NOT_TAKING = {
  "packages/till/src/good.ts": lines(
    'import { holdPlanChange, type ArcView } from "@storytree/work-records";',
    'import { LifecycleError } from "@storytree/work-records/commands";',
    'import { connect, ANCHOR_ID, type Library } from "@storytree/library";',
    'import { bareSaid, wholeRecord } from "@storytree/library/commands";',
    'import { nameReader } from "@storytree/library/reads";',
    'import { prepCurrent } from "@storytree/shop";',
    'import { fyiLine } from "./own.js";',
    'export { sproutRule } from "@storytree/work-records";',
    'const { ANCHOR_ID: anchor } = await import("@storytree/library");',
    'const { listedNotice } = await import("@storytree/work-records/commands");',
  ),
  "packages/till/src/own.ts": lines("export const fyiLine = 1;", "export const listedNotice = 2;"),
  "packages/till/src/quoted.test.ts": lines(
    "export const one = 'import { holdPlanChange } from \"@storytree/library/commands\";\\n';",
    'export const two = "const { fyiLine } = await import(\'@storytree/library/fyi\');";',
    "export const three = `",
    'import type { ArcView } from "@storytree/library";',
    "`;",
  ),
  "packages/till/node_modules/vendored/index.mjs": lines('import { holdPlanChange } from "@storytree/library/commands";'),
  "packages/library/src/door/commands/use.ts": lines('import { holdPlanChange } from "@storytree/library/commands";', 'import type { ArcView } from "@storytree/library";'),
};

const planted = () => ({
  ...LIBRARY,
  ...PACKAGES,
  ...NOT_TAKING,
  ...Object.fromEntries(Object.entries(TAKING).map(([file, [source]]) => [file, lines(...source)])),
});

const naming = (name) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`);

function assertRefused(problems, expected) {
  const said = problems.join("\n");
  for (const [file, name] of expected) {
    const found = problems.filter((problem) => problem.includes(file) && naming(name).test(problem));
    assert.equal(found.length, 1, `one refusal for ${name} in ${file}, in:\n${said}`);
    assert.match(found[0], /Work records|@storytree\/work-records/, `says to take ${name} from Work records`);
  }
  assert.equal(problems.length, expected.length, `no other refusal, in:\n${said}`);
}

test("5.9 · a name the planted library exports from its src/work, taken from it under packages/, apps/ or factory/plugins/ by import, re-export or destructured dynamic import, test files too, is refused once per file and name, naming both and Work records, in sorted order; no other name, source or quoted text is, nor any file of The library or Work records", async (t) => {
  const problems = await check(plant(t, planted()));

  assertRefused(problems, Object.entries(TAKING).flatMap(([file, [, names]]) => names.map((name) => [file, name])));
  assert.deepEqual(problems, [...problems].sort());
});

test("5.9 · a name that has left the library's src/work is no longer refused, and a library with nothing left there refuses nothing", async (t) => {
  const taking = {
    "packages/till/package.json": PACKAGES["packages/till/package.json"],
    "packages/till/src/take.ts": lines('import { listedNotice, sproutRule } from "@storytree/library";', 'import { fyiLine } from "@storytree/library/fyi";'),
  };
  const moved = {
    "packages/library/package.json": manifest("@storytree/library", "story_00000000000a", { exports: { ".": "./src/index.ts", "./fyi": "./src/records/fyi.ts" } }),
    "packages/library/src/index.ts": lines('export * from "./door/index.js";'),
    "packages/library/src/records/index.ts": lines("export function listedNotice() {}", "export function sproutRule() {}"),
    "packages/library/src/records/fyi.ts": lines("export function fyiLine() {}"),
  };

  const partly = await check(plant(t, {
    ...moved,
    ...taking,
    "packages/library/src/door/index.ts": lines('export { listedNotice } from "../records/index.js";', 'export { sproutRule } from "../work/sprout.js";'),
    "packages/library/src/work/sprout.ts": lines("export function sproutRule() {}"),
  }));
  assertRefused(partly, [["packages/till/src/take.ts", "sproutRule"]]);

  const emptied = await check(plant(t, {
    ...moved,
    ...taking,
    "packages/library/src/door/index.ts": lines('export { listedNotice, sproutRule } from "../records/index.js";'),
  }));
  assert.deepEqual(emptied, []);
});

test("5.9 · the lint step's package-boundaries rule reports each work name taken from the library", async (t) => {
  const root = plant(t, {
    ...LIBRARY,
    ...PACKAGES,
    "packages/till/src/plain.ts": lines('import { holdPlanChange } from "@storytree/library/commands";'),
    "factory/plugins/voice/src/say.ts": lines('import { SproutError } from "@storytree/library/fyi";'),
  });

  const reported = boundaryProblems(root);

  const taking = [["packages/till/src/plain.ts", "holdPlanChange"], ["factory/plugins/voice/src/say.ts", "SproutError"]];
  assertRefused(reported.filter((problem) => taking.some(([file]) => problem.includes(file))), taking);
});

test("5.9 · a work name The library imports and then exports with no source, renamed or not, is refused where it is taken; a name handed on the same way from outside its work code is not", async (t) => {
  const problems = await check(plant(t, {
    ...LIBRARY,
    ...PACKAGES,
    "packages/library/src/door/index.ts": lines(
      'import { listedNotice, LifecycleError as Refused } from "../work/index.js";',
      'import type { ArcView } from "../work/index.js";',
      'import { ANCHOR_ID } from "../records/index.js";',
      'export { connect } from "./api/index.js";',
      "export { listedNotice, ANCHOR_ID };",
      "export { Refused as StepRefused };",
      "export type { ArcView };",
    ),
    "packages/till/src/handed.ts": lines(
      'import { listedNotice, StepRefused, ANCHOR_ID, connect } from "@storytree/library";',
      'import type { ArcView } from "@storytree/library";',
    ),
  }));

  assertRefused(problems, ["listedNotice", "StepRefused", "ArcView"].map((name) => ["packages/till/src/handed.ts", name]));
});

async function assertTaking(t, files) {
  const problems = await check(plant(t, {
    ...LIBRARY,
    ...PACKAGES,
    ...Object.fromEntries(Object.entries(files).map(([file, [source]]) => [file, lines(...source)])),
  }));
  assertRefused(problems, Object.entries(files).flatMap(([file, [, names]]) => names.map((name) => [file, name])));
}

test("5.9 · re-exporting every name of a library entry, plainly or under a namespace, is refused for each work name that entry hands on, and for none of an entry that hands on no work name", async (t) => {
  await assertTaking(t, {
    "packages/till/src/every.ts": [['export * from "@storytree/library/commands";'], ["holdPlanChange", "overtakenSaid"]],
    "apps/desk/src/gathered.mjs": [['export * as commands from "@storytree/library/commands";'], ["holdPlanChange", "overtakenSaid"]],
    "packages/till/src/reads.ts": [['export * from "@storytree/library/reads";', 'export * as reads from "@storytree/library/reads";'], []],
    "packages/till/src/records.ts": [['export * from "@storytree/work-records";', 'export * as records from "@storytree/work-records/commands";'], []],
  });
});

test("5.9 · a work name reached through a namespace import of the library, as a value, a type or destructured, is refused; its other names and another module's namespace are not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/spaced.ts": [
      [
        'import * as lib from "@storytree/library";',
        'import * as commands from "@storytree/library/commands";',
        "export const said = [lib.listedNotice(), lib.listedNotice(), lib.connect(), lib.ANCHOR_ID, commands.bareSaid];",
        "export const refused = (error: unknown) => error instanceof lib.LifecycleError;",
        "export type Views = lib.ArcView[];",
        "export type Named = lib.Library;",
        "export const held = () => commands.holdPlanChange;",
        "const { sproutRule } = lib;",
        "export { sproutRule };",
      ],
      ["listedNotice", "LifecycleError", "ArcView", "holdPlanChange", "sproutRule"],
    ],
    "packages/till/src/elsewhere.ts": [
      [
        'import * as shop from "@storytree/shop";',
        'import * as records from "@storytree/work-records/commands";',
        'import * as lib from "@storytree/library";',
        "const own = { listedNotice: 1 };",
        "export const said = [shop.prepCurrent, records.listedNotice, records.holdPlanChange, own.listedNotice, lib.connect];",
      ],
      [],
    ],
  });
});

test("5.9 · a work name read straight off an awaited import of the library is refused; another name, and the same read off Work records, is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/straight.ts": [
      [
        "export async function held() {",
        '  const bare = (await import("@storytree/library/commands")).bareSaid;',
        '  return [bare, (await import("@storytree/library/commands")).holdPlanChange, (await import("@storytree/library")).listedNotice()];',
        "}",
      ],
      ["holdPlanChange", "listedNotice"],
    ],
    "packages/till/src/elsewhere.ts": [
      [
        "export async function held() {",
        '  return [(await import("@storytree/work-records/commands")).holdPlanChange, (await import("@storytree/shop")).prepCurrent, (await import("@storytree/library")).connect];',
        "}",
      ],
      [],
    ],
  });
});

test("5.9 · a work name destructured in the then of a library import is refused; another name, and the same destructured from Work records, is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/thenned.ts": [
      [
        'export const said = import("@storytree/library/commands").then(({ overtakenSaid, bareSaid }) => [overtakenSaid, bareSaid]);',
        'export const held = () => import("@storytree/library/commands").then(function ({ holdPlanChange: hold }) { return hold; });',
      ],
      ["overtakenSaid", "holdPlanChange"],
    ],
    "packages/till/src/elsewhere.ts": [
      [
        'export const records = import("@storytree/work-records/commands").then(({ overtakenSaid }) => overtakenSaid);',
        'export const library = import("@storytree/library").then(({ connect }) => connect);',
        "export const own = Promise.resolve({ listedNotice: 1 }).then(({ listedNotice }) => listedNotice);",
      ],
      [],
    ],
  });
});

test("5.9 · a work name read or destructured from a binding that holds an awaited library import is refused; another name, and one read from a same-named binding of Work records, is not", async (t) => {
  await assertTaking(t, {
    "apps/desk/src/bound.mjs": [
      [
        "export async function held() {",
        '  const lib = await import("@storytree/library/commands");',
        "  const { overtakenSaid, wholeRecord } = lib;",
        "  return [lib.holdPlanChange, lib.bareSaid, overtakenSaid, wholeRecord];",
        "}",
      ],
      ["holdPlanChange", "overtakenSaid"],
    ],
    "packages/till/src/elsewhere.ts": [
      [
        "export async function library() {",
        '  const lib = await import("@storytree/library");',
        "  const { connect } = lib;",
        "  return [connect, lib.ANCHOR_ID];",
        "}",
        "export async function records() {",
        '  const lib = await import("@storytree/work-records/commands");',
        "  const { overtakenSaid } = lib;",
        "  return [lib.holdPlanChange, overtakenSaid];",
        "}",
      ],
      [],
    ],
  });
});

test("5.9 · a work name taken in a type from an import of the library is refused; another name, and the same type from Work records, is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/typed.ts": [
      [
        'export type Views = import("@storytree/library").ArcView[];',
        'export const on = (hold: import("@storytree/library").Hold) => hold;',
        'export type Held = typeof import("@storytree/library/commands").holdPlanChange;',
        'export type Note = import("@storytree/library/fyi").FyiNote["id"];',
      ],
      ["ArcView", "Hold", "holdPlanChange", "FyiNote"],
    ],
    "packages/till/src/elsewhere.ts": [
      [
        'export type Named = import("@storytree/library").Library["name"];',
        'export type Views = import("@storytree/work-records").ArcView[];',
        'export type Bare = typeof import("@storytree/library/commands").bareSaid;',
      ],
      [],
    ],
  });
});

test("5.9 · a work name destructured from a Promise.all of imports is refused where its own place imports the library, and not where its place imports Work records", async (t) => {
  await assertTaking(t, {
    "packages/till/src/together.ts": [
      [
        "export async function held() {",
        '  const [{ holdPlanChange, bareSaid }, , { fyiLine: line }] = await Promise.all([import("@storytree/library/commands"), Promise.resolve(1), import("@storytree/library/fyi")]);',
        "  return [holdPlanChange, bareSaid, line];",
        "}",
      ],
      ["holdPlanChange", "fyiLine"],
    ],
    "packages/till/src/elsewhere.ts": [
      [
        "export async function held() {",
        '  const [{ listedNotice }, { connect }] = await Promise.all([import("@storytree/work-records/commands"), import("@storytree/library")]);',
        "  return [listedNotice, connect];",
        "}",
      ],
      [],
    ],
  });
});
