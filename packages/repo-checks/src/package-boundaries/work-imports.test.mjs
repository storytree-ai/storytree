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

const MAIN_WORK = ["LifecycleError", "WaitLoopError", "sproutRule", "ArcView", "Hold", "listedNotice", "OpenListing"];

test("5.9 · a work name read off a module bound whole from a Promise.all of imports is refused; the same read off the place that imports Work records is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/gathered.ts": [
      [
        "export async function held() {",
        '  const [records, commands] = await Promise.all([import("@storytree/work-records/commands"), import("@storytree/library/commands")]);',
        "  return [records.overtakenSaid, commands.holdPlanChange, commands.bareSaid];",
        "}",
      ],
      ["holdPlanChange"],
    ],
  });
});

test("5.9 · a work name read off the named parameter of a library import's then is refused; another name, and the same read in a then of Work records, is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/named.ts": [
      [
        'import * as lib from "@storytree/library";',
        'export const held = import("@storytree/library/commands").then((commands) => [commands.holdPlanChange, commands.bareSaid]);',
        'export const said = import("@storytree/library/commands").then(function (commands) { const { overtakenSaid } = commands; return overtakenSaid; });',
        'export const records = import("@storytree/work-records/commands").then((lib) => lib.listedNotice);',
        "export const bare = lib.connect;",
      ],
      ["holdPlanChange", "overtakenSaid"],
    ],
  });
});

test("5.9 · a work name read off a library namespace by a quoted key is refused; another quoted name, and a key held in a variable, is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/keyed.ts": [
      [
        'import * as lib from "@storytree/library";',
        'const listedNotice = "connect";',
        'export const said = [lib["sproutRule"], lib["connect"], lib[listedNotice]];',
      ],
      ["sproutRule"],
    ],
  });
});

test("5.9 · a binding that takes a library namespace's name in an inner scope, by any kind of declaration or parameter, is not the library there, and the namespace is still refused outside it", async (t) => {
  await assertTaking(t, {
    "packages/till/src/shadowed.ts": [
      [
        'import * as lib from "@storytree/library";',
        "const own = { listedNotice: 1 };",
        "export const first = (lib: typeof own) => lib.listedNotice;",
        "export function stated(lib: typeof own) { return lib.listedNotice; }",
        "export const later = (one: number, lib: typeof own) => [one, lib.listedNotice];",
        "export const keyed = ({ lib }: any) => lib.listedNotice;",
        "export const renamed = ({ other: lib }: any) => lib.listedNotice;",
        "export const listed = ([, lib]: any) => lib.listedNotice;",
        "export const spread = (...lib: any[]) => lib.listedNotice;",
        "export const gathered = (one: number, ...lib: any[]) => [one, lib.listedNotice];",
        "export const rested = ({ one, ...lib }: any) => [one, lib.listedNotice];",
        "export const defaulted = (one: number, lib = own) => [one, lib.listedNotice];",
        "export const nested = (one: number, { lib = own }: any) => [one, lib.listedNotice];",
        "export const named = function lib(): unknown { return lib.listedNotice; };",
        "export function blocked() { { const lib = own; return lib.listedNotice; } }",
        "export function destructured() { const { lib } = own as any; return lib.listedNotice; }",
        "export function unpacked() { const [lib] = [own]; return lib.listedNotice; }",
        "export function unpackedDeeper() { const [{ lib }] = [{ lib: own }]; return lib.listedNotice; }",
        "export function declared() { function lib() {} return lib.listedNotice; }",
        "export function classed() { class lib { static listedNotice = 1 } return lib.listedNotice; }",
        "export function caught() { try { return 0; } catch (lib: any) { return lib.listedNotice; } }",
        "export function cased(kind: number) { switch (kind) { case 1: const lib = own; return lib.listedNotice; default: return 0; } }",
        "export function counted() { for (let lib = own; ; ) return lib.listedNotice; }",
        "export function each() { for (const lib of [own]) return lib.listedNotice; }",
        "export function keys() { for (const lib in own) return lib.listedNotice; }",
        "export class Held { static { const lib = own; void lib.listedNotice; } }",
        "export namespace Kept { export const lib = own; export const said = lib.listedNotice; }",
        "export function untouched() { const { lib: other } = own as any; return [other, lib.sproutRule]; }",
        "export const outside = lib.WaitLoopError;",
      ],
      ["sproutRule", "WaitLoopError"],
    ],
  });
});

test("5.9 · a work name taken through a type assertion, a satisfies, a non-null mark or parentheses around the library module is refused", async (t) => {
  await assertTaking(t, {
    "packages/till/src/wrapped.ts": [
      [
        'import * as lib from "@storytree/library";',
        "export const asserted = (lib as any).listedNotice;",
        "export const marked = lib!.sproutRule;",
        "export const satisfied = (lib satisfies object).LifecycleError;",
        "export const angled = (<any>lib).WaitLoopError;",
        "export async function held() {",
        '  const straight = ((await import("@storytree/library/commands")) as any).holdPlanChange;',
        '  const { fyiLine } = (await import("@storytree/library/fyi")) satisfies object;',
        '  const bound = (await import("@storytree/library/prep-mark"))!;',
        '  const early = await (import("@storytree/library/commands") as Promise<any>);',
        '  const then = (import("@storytree/library/fyi") as Promise<any>).then((({ recordSprout }: any) => recordSprout) as any);',
        "  return [straight, fyiLine, bound.prepCurrent, early.overtakenSaid, then];",
        "}",
      ],
      ["listedNotice", "sproutRule", "LifecycleError", "WaitLoopError", "holdPlanChange", "fyiLine", "prepCurrent", "overtakenSaid", "recordSprout"],
    ],
    "apps/desk/src/exported.mjs": [
      ['export const fyi = await import("@storytree/library/fyi");', "export const said = fyi.FYI_FAMILY;"],
      ["FYI_FAMILY"],
    ],
  });
});

test("5.9 · the name refused is the one the library exports, quoted or renamed, never the name it is given; a local export, a re-export from Work records and a member of a named import are not refused", async (t) => {
  await assertTaking(t, {
    "packages/till/src/quoted.ts": [
      [
        'import { "listedNotice" as said } from "@storytree/library";',
        'export { "LifecycleError" as Refused } from "@storytree/library";',
        "export async function held() {",
        '  const { "holdPlanChange": hold } = await import("@storytree/library/commands");',
        "  return [said, hold];",
        "}",
      ],
      ["listedNotice", "LifecycleError", "holdPlanChange"],
    ],
    "packages/till/src/other.ts": [
      [
        'import { connect as listedNotice, ANCHOR_ID as sproutRule } from "@storytree/library";',
        'export { connect as ArcView } from "@storytree/library";',
        'export { listedNotice as Hold } from "@storytree/work-records";',
        "const WaitLoopError = 1;",
        "export { WaitLoopError };",
        "export { listedNotice, sproutRule };",
        "export const member = listedNotice.listedNotice;",
      ],
      [],
    ],
  });
});

test("5.9 · a type that reaches further into a work name of an imported library module is refused for that name; a type of the whole module is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/deep.ts": [
      [
        'export type Family = typeof import("@storytree/library/fyi").FYI_FAMILY.name;',
        'export type Whole = typeof import("@storytree/library");',
        'export type Named = import("@storytree/library").Library.ArcView;',
      ],
      ["FYI_FAMILY"],
    ],
  });
});

test("5.9 · every work name is refused where the library's main entry is re-exported whole, as values or as types only, and however the star is spaced; a whole re-export of a module that hands on none is not", async (t) => {
  await assertTaking(t, {
    "packages/till/src/main.ts": [['export * from "@storytree/library";'], MAIN_WORK],
    "packages/till/src/types.ts": [['export type * from "@storytree/library";'], MAIN_WORK],
    "apps/desk/src/spaced.mjs": [["export*from'@storytree/library/prep-mark';"], ["prepCurrent"]],
    "packages/till/src/none.ts": [['export * from "@storytree/library/nothing";', 'export * from "./own.js";', 'import "@storytree/library";'], []],
  });
});

test("5.9 · a file whose other code has no library name to give, such as an unread then, a bare destructure or an unnamed default export, is read through without failing", async (t) => {
  await assertTaking(t, {
    "packages/till/src/odd.ts": [
      [
        "declare const load: any, pending: any, list: any, handle: any;",
        "const [one] = await load();",
        "const [two] = await load(list);",
        "const [three] = await pending;",
        "const [four] = list;",
        "let five;",
        'import("@storytree/library").then(handle);',
        'import("@storytree/library").then();',
        'import("@storytree/library").then(() => 1);',
        'import("@storytree/library").catch(({ listedNotice }) => listedNotice);',
        "try { load(); } catch {}",
        "export default function () {}",
        'export const said = (await import("@storytree/library")).sproutRule;',
      ],
      ["sproutRule"],
    ],
    "packages/till/src/pending.ts": [['const pending: any = import("@storytree/library");', "export const unread = pending.listedNotice;"], []],
    "packages/till/src/unfound.ts": [['export * from "@storytree/library/nothing";', 'export * from "./own.js";', 'import "@storytree/library";'], []],
    "packages/till/src/classed.ts": [['import "@storytree/library";', "export default class {}", 'export const said = (await import("@storytree/library")).sproutRule;'], ["sproutRule"]],
  });
});

test("5.9 · every kind of source file under packages/, apps/ and factory/plugins/ is read, in folders and packages that only resemble the excluded ones; build output, hidden folders, other files and look-alike module names are not refused", async (t) => {
  const taking = 'import { listedNotice } from "@storytree/library";';
  const dynamic = 'exports.held = async () => (await import("@storytree/library")).listedNotice;';
  await assertTaking(t, {
    "packages/till/src/a.js": [[taking], ["listedNotice"]],
    "packages/till/src/b.cjs": [[dynamic], ["listedNotice"]],
    "packages/till/src/c.cts": [[taking], ["listedNotice"]],
    "packages/till/src/d.mts": [[taking], ["listedNotice"]],
    "packages/till/src/e.jsx": [[taking], ["listedNotice"]],
    "packages/till/src/distribution/f.ts": [[taking], ["listedNotice"]],
    "packages/till/src/old-dist/g.ts": [[taking], ["listedNotice"]],
    "packages/library-tools/src/h.ts": [[taking], ["listedNotice"]],
    "packages/work-records-view/src/i.ts": [[taking], ["listedNotice"]],
    "packages/till/dist/built.js": [[taking], []],
    "packages/till/.cache/kept.ts": [[taking], []],
    "packages/till/src/j.ts.bak": [[taking], []],
    "packages/till/src/facts": [[taking], []],
    "packages/till/src/alike.ts": [['import { listedNotice } from "@storytree/library-tools";', 'import { sproutRule } from "../vendor/@storytree/library";'], []],
  });
});

async function assertHanded(t, library, names) {
  const problems = await check(plant(t, {
    ...library,
    "packages/till/package.json": PACKAGES["packages/till/package.json"],
    "packages/till/src/take.ts": lines(`import { ${names.taken.join(", ")} } from "@storytree/library";`, ...(names.also ?? [])),
  }));
  assertRefused(problems, names.refused.map((name) => ["packages/till/src/take.ts", name]));
}

const handing = (door, more = {}, exports = { ".": "./src/index.ts" }) => ({
  "packages/library/package.json": manifest("@storytree/library", "story_00000000000a", { exports }),
  "packages/library/src/index.ts": lines('export * from "./door/index.js";'),
  "packages/library/src/door/index.ts": lines(...door),
  ...more,
});

test("5.9 · a work name is found however the library's own files reach its work code, by a .ts path, a path with no extension or a folder, and under the name it is exported as, with every declarator of one statement", async (t) => {
  await assertHanded(
    t,
    handing(
      [
        'export { exact } from "../work/exact.ts";',
        'export { bare } from "../work/bare";',
        'export { foldered } from "../work/folder";',
        'export { original as renamed, first, second } from "../work/several.js";',
        'export { plain } from "../work/plain.js";',
      ],
      {
        "packages/library/src/work/exact.ts": lines("export const exact = 1;"),
        "packages/library/src/work/bare.ts": lines("export const bare = 1;"),
        "packages/library/src/work/folder/index.ts": lines("export const foldered = 1;"),
        "packages/library/src/work/several.ts": lines("export const original = 1;", "export const first = 1, second = 2;"),
        "packages/library/src/work/plain.js": lines("export const plain = 1;"),
      },
    ),
    { taken: ["exact", "bare", "foldered", "renamed", "first", "second", "plain", "original"], refused: ["exact", "bare", "foldered", "renamed", "first", "second", "plain"] },
  );
});

test("5.9 · a library that re-exports in a circle, exports what it declares itself, stars a package or a missing file, or names a missing export is still read, and only its work names are refused", async (t) => {
  await assertHanded(
    t,
    handing(
      [
        "const own = 1;",
        "export { own };",
        'export * from "some-package";',
        'export * from "./gone.js";',
        'export * from "../work/one.js";',
      ],
      {
        "packages/library/src/work/one.ts": lines('export * from "./two.js";', "export const one = 1;"),
        "packages/library/src/work/two.ts": lines('export * from "./one.js";', "export const two = 2;"),
      },
      { ".": "./src/index.ts", "./gone": "./src/work/gone.ts" },
    ),
    { taken: ["own", "one", "two"], refused: ["one", "two"] },
  );
});

test("5.9 · a checkout with no library, or a library that names no exports, refuses nothing", async (t) => {
  const taking = { "packages/till/src/take.ts": lines('import { listedNotice } from "@storytree/library";') };
  assert.deepEqual(await check(plant(t, taking)), []);
  assert.deepEqual(await check(plant(t, { ...taking, "packages/library/package.json": { name: "@storytree/library" }, "packages/library/src/work/index.ts": lines("export const listedNotice = 1;") })), []);
});

test("5.9 · a work name the library's work code exports by destructuring is refused", async (t) => {
  await assertHanded(
    t,
    handing(['export { split, halved } from "../work/split.js";'], { "packages/library/src/work/split.ts": lines("export const { split, other: halved } = make();") }),
    { taken: ["split", "halved"], refused: ["split", "halved"] },
  );
});

test("5.9 · a work name the library hands on through a conditional export is refused", async (t) => {
  await assertHanded(
    t,
    {
      ...handing(["export const connect = 1;"], { "packages/library/src/work/fyi.ts": lines("export function fyiLine() {}") }, { ".": "./src/index.ts", "./fyi": { import: "./src/work/fyi.ts", default: "./src/work/fyi.ts" } }),
    },
    { taken: ["connect"], also: ['import { fyiLine } from "@storytree/library/fyi";'], refused: ["fyiLine"] },
  );
});

test("5.9 · a namespace of work code that the library hands on under one name is refused under that name", async (t) => {
  await assertHanded(
    t,
    handing(['export * as flight from "../work/flight.js";', "export const connect = 1;"], { "packages/library/src/work/flight.ts": lines("export const land = 1;") }),
    { taken: ["flight", "connect"], refused: ["flight"] },
  );
});

test("5.9 · a name the library hands on by name from its work code stays refused beside a whole re-export of other code that holds it too; a name re-exported from a package is not, even where a folder of that name holds work code", async (t) => {
  await assertHanded(
    t,
    handing(
      ['export { twin } from "../work/twin.js";', 'export * from "../records/index.js";'],
      {
        "packages/library/src/index.ts": lines('export * from "./door/index.js";', 'export { near } from "work";', 'export * from "work/more";'),
        "packages/library/src/records/index.ts": lines("export const twin = 2;", "export const apart = 1;"),
        "packages/library/src/work/twin.ts": lines("export const twin = 1;"),
        "packages/library/src/work/index.ts": lines("export const near = 1;"),
        "packages/library/src/work/more.ts": lines("export const more = 1;"),
      },
    ),
    { taken: ["twin", "apart", "near", "more"], refused: ["twin"] },
  );
});

test("5.9 · a work name handed on by an export entry that names only a default or only an import file, or names both, is refused from the file an import would load, and an entry that names no file is passed over", async (t) => {
  await assertHanded(
    t,
    handing(
      ["export const connect = 1;"],
      {
        "packages/library/src/work/later.ts": lines("export const later = 1;"),
        "packages/library/src/work/sooner.ts": lines("export const sooner = 1;"),
        "packages/library/src/work/loaded.ts": lines("export const loaded = 1;"),
        "packages/library/src/records/fallback.ts": lines("export const fallback = 1;"),
      },
      {
        ".": "./src/index.ts",
        "./later": { default: "./src/work/later.ts" },
        "./sooner": { import: "./src/work/sooner.ts" },
        "./loaded": { import: "./src/work/loaded.ts", default: "./src/records/fallback.ts" },
        "./hidden": null,
      },
    ),
    { taken: ["connect", "later", "sooner", "loaded", "fallback"], refused: ["later", "sooner", "loaded"] },
  );
});

test("5.9 · a namespace the library hands on is refused only when it holds work code", async (t) => {
  await assertHanded(
    t,
    handing(
      ['export * as flight from "../work/flight.js";', 'export * as aside from "../records/aside.js";', 'export * as mixed from "../records/mixed.js";'],
      {
        "packages/library/src/work/flight.ts": lines("export const land = 1;"),
        "packages/library/src/records/aside.ts": lines("export const wait = 1;"),
        "packages/library/src/records/mixed.ts": lines('export { land } from "../work/flight.js";', "export const apart = 1;"),
      },
    ),
    { taken: ["flight", "aside", "mixed"], refused: ["flight", "mixed"] },
  );
});
