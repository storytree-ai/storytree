import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";
import { weakeningReport, weakeningText, type WeakeningReport } from "../index.js";

const SOURCE = "packages/demo/src/isle.mjs";
const FIELD = "packages/demo/src/field.test.mjs";
const REAL = "packages/demo/src/real.test.mjs";
const MIXED = "packages/demo/src/mixed.test.mjs";
const WRITTEN = "packages/demo/src/written.test.mjs";
const LOOPED = "packages/demo/src/looped.test.mjs";
const METHODS = "packages/demo/src/methods.test.mjs";
const DELETED = "packages/demo/src/deleted.test.mjs";
const LOOSENED = "packages/demo/src/loosened.test.mjs";
const EFFECTS = "packages/demo/src/effects.test.mjs";
const KEPT = "packages/demo/src/kept.test.mjs";
const KEPT_IN = "packages/demo/src/kept-in.test.mjs";
const MOVED_FROM = "packages/demo/src/moved-from.test.mjs";
const MOVED_TO = "packages/demo/src/moved-to.test.mjs";
const PARENS = "packages/demo/src/parens.test.mjs";

const ISLE_BEFORE = "export const isle = (name) => ({ name, size: 3, zero: 0, ghost: null, mist: null, area: 12, tags: [\"green\"], shore: { length: 4 } });\n";
const ISLE_AFTER = "export const isle = (name) => ({ name, size: 3, zero: 0, ghost: null });\n";

const lines = (...some: string[]): string => some.join("\n") + "\n";
const suite = (...tests: string[]): string => lines(
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { isle } from \"./isle.mjs\";",
  ...tests,
);
const loosely = (...tests: string[]): string => suite(...tests).replace("\"node:assert/strict\"", "\"node:assert\"");
const named = (title: string, ...body: string[]): string => `test("${title}", () => { ${[...body, "assert.ok(isle(\"z\").name);"].join(" ")} });`;
const context = (title: string, ...body: string[]): string => `test("${title}", (t) => { ${[...body, "assert.ok(isle(\"z\").name);"].join(" ")} });`;
const awaiting = (title: string, ...body: string[]): string => `test("${title}", async () => { ${[...body, "assert.ok(isle(\"z\").name);"].join(" ")} });`;

const PAIR = "const a = isle(\"a\"), b = isle(\"b\");";
const ASKED = "const asked = []; const ask = (who) => { asked.push(who); return isle(who).area; };";
const STEPPED = "const steps = []; const step = () => steps.push(\"x\");";
const ELSEWHERE = "assert.equal(isle(\"o\").area, isle(\"p\").area);";

const CHANGED: Readonly<Record<string, readonly [string, string]>> = {
  [FIELD]: [
    suite(named("same size and area", PAIR, "assert.equal(a.size, b.size);", "assert.equal(a.area, b.area);")),
    suite(named("same size and area", PAIR, "assert.equal(a.size, b.size);")),
  ],
  [REAL]: [
    loosely(
      named("two sizes", "assert.equal(isle(\"c\").size, isle(\"d\").size);"),
      named("two zeroes", "assert.strictEqual(isle(\"c\").zero, isle(\"d\").zero);"),
      named("two nulls", "assert.strictEqual(isle(\"c\").ghost, isle(\"d\").ghost);"),
      named("undefined first", "const missing = isle(\"e\").mist; const nothing = isle(\"e\").ghost;", "assert.equal(missing, nothing);"),
      named("undefined second", "const nil = isle(\"f\").ghost; const gone = isle(\"f\").mist;", "assert.equal(nil, gone);"),
    ),
    loosely(
      named("two sizes"),
      named("two zeroes"),
      named("two nulls"),
      named("undefined first", "const missing = isle(\"e\").mist; const nothing = isle(\"e\").ghost;"),
      named("undefined second", "const nil = isle(\"f\").ghost; const gone = isle(\"f\").mist;"),
    ),
  ],
  [MIXED]: [
    suite(
      named("areas", "assert.equal(isle(\"g\").area, isle(\"h\").area);"),
      named("sizes", "assert.equal(isle(\"g\").size, isle(\"h\").size);"),
      named("local areas", "const one = isle(\"g\").area, two = isle(\"h\").area;", "assert.equal(one, two);"),
      named("local sizes", "const one = isle(\"g\").size, two = isle(\"h\").size;", "assert.equal(one, two);"),
    ),
    suite(
      named("areas"),
      named("sizes"),
      named("local areas", "const one = isle(\"g\").area, two = isle(\"h\").area;"),
      named("local sizes", "const one = isle(\"g\").size, two = isle(\"h\").size;"),
    ),
  ],
  [WRITTEN]: [
    suite(
      named("no depth", "assert.equal(isle(\"i\").depth, undefined);"),
      named("no depth, written first", "assert.strictEqual(undefined, isle(\"j\").depth);"),
    ),
    suite(named("no depth"), named("no depth, written first")),
  ],
  [LOOPED]: [
    suite(named("each field", "for (const key of [\"size\", \"area\", \"zero\"]) assert.equal(isle(\"k\")[key], isle(\"l\")[key]);")),
    suite(named("each field")),
  ],
  [METHODS]: [
    suite(
      named("strictEqual", "assert.strictEqual(isle(\"m\").area, isle(\"n\").area);"),
      named("deepEqual", "assert.deepEqual(isle(\"m\").tags, isle(\"n\").tags);"),
      named("deepStrictEqual", "assert.deepStrictEqual(isle(\"m\").shore, isle(\"n\").shore);"),
      named("partialDeepStrictEqual", "assert.partialDeepStrictEqual(isle(\"q\").shore, isle(\"r\").shore);"),
      context("context equal", "t.assert.equal(isle(\"s\").area, isle(\"t\").area);"),
      context("context deepStrictEqual", "t.assert.deepStrictEqual(isle(\"u\").shore, isle(\"v\").shore);"),
    ),
    suite(
      named("strictEqual"),
      named("deepEqual"),
      named("deepStrictEqual"),
      named("partialDeepStrictEqual"),
      context("context equal"),
      context("context deepStrictEqual"),
    ),
  ],
  [DELETED]: [
    suite(
      named("held a size and an area", "assert.equal(isle(\"w\").size, isle(\"x\").size);", "assert.equal(isle(\"w\").area, isle(\"x\").area);"),
      named("held only a size", "assert.equal(isle(\"y\").size, isle(\"x\").size);"),
      named("stays"),
    ),
    suite(named("stays")),
  ],
  [LOOSENED]: [
    suite(
      named("loosened area", "assert.equal(isle(\"aa\").area, isle(\"ab\").area);"),
      named("loosened size", "assert.equal(isle(\"aa\").size, isle(\"ab\").size);"),
    ),
    suite(
      named("loosened area", "assert.ok(isle(\"aa\").area === isle(\"ab\").area);"),
      named("loosened size", "assert.ok(isle(\"aa\").size);"),
    ),
  ],
  [EFFECTS]: [
    suite(
      awaiting("asks each once", ASKED, "assert.equal(await ask(\"ac\"), ask(\"ad\"));", "assert.deepEqual(asked, [\"ac\", \"ad\"]);"),
      awaiting("steps once", STEPPED, "assert.equal(await step(), steps.length);", "assert.equal(steps.length, 1);"),
    ),
    suite(
      awaiting("asks each once", ASKED, "ask(\"ac\"); ask(\"ad\");", "assert.deepEqual(asked, [\"ac\", \"ad\"]);"),
      awaiting("steps once", STEPPED, "step();", "assert.equal(steps.length, 1);"),
    ),
  ],
  [KEPT]: [
    suite(named("areas held elsewhere", ELSEWHERE)),
    suite(named("areas held elsewhere")),
  ],
  [MOVED_FROM]: [
    suite(
      named("moved areas", "assert.equal(isle(\"ba\").area, isle(\"bb\").area);"),
      named("moved sizes", "assert.equal(isle(\"ba\").size, isle(\"bb\").size);"),
      named("stays in the first file"),
    ),
    suite(named("stays in the first file")),
  ],
  [MOVED_TO]: [
    suite(named("stays in the second file")),
    suite(
      named("stays in the second file", "assert.ok(isle(\"bc\").size);"),
      named("moved areas"),
      named("moved sizes"),
    ),
  ],
  [PARENS]: [
    suite(
      named("parenthesized assert", "(assert).equal(isle(\"bd\").area, isle(\"be\").area);"),
      context("parenthesized context assert", "(t.assert).equal(isle(\"bf\").area, isle(\"bg\").area);"),
    ),
    suite(named("parenthesized assert"), context("parenthesized context assert")),
  ],
};
const ADDED: Readonly<Record<string, string>> = { [KEPT_IN]: suite(`test("holds the areas now", () => { ${ELSEWHERE} });`) };

function write(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

async function replayOnce(): Promise<WeakeningReport> {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-undefined-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const commit = (message: string) => {
      git("add", "-A");
      git("commit", "-qm", message);
    };
    git("init", "-q");
    write(dir, { "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }), [SOURCE]: ISLE_BEFORE });
    write(dir, Object.fromEntries(Object.entries(CHANGED).map(([file, [before]]) => [file, before])));
    commit("base");
    const base = git("rev-parse", "HEAD").trim();
    write(dir, { [SOURCE]: ISLE_AFTER, ...ADDED });
    write(dir, Object.fromEntries(Object.entries(CHANGED).map(([file, [, after]]) => [file, after])));
    commit("change");
    return await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
  } finally {
    await removeTemp(dir);
  }
}

let replayed: Promise<WeakeningReport> | undefined;

async function verdictsIn(file: string) {
  const report = await (replayed ??= replayOnce());
  assert.ok(report.ran, JSON.stringify(report));
  assert.deepEqual(report.notRun, [], weakeningText(report));
  assert.ok(report.passed?.includes(file), `${file} did not pass its replay:\n${weakeningText(report)}`);
  return {
    report,
    verdicts: report.weakenings.filter((one) => one.file === file).map(({ kind, test: title, confirms }) => ({ kind, test: title, confirms })),
  };
}

const removed = (title: string, confirms?: "kept" | "replayed") => ({ kind: "removed", test: title, confirms });

test("25.33 · an assertion comparing a removed field on two values, dropped with the field, is listed as removed and not confirmed, and the report's text does not mark it confirmed", async () => {
  const { report, verdicts } = await verdictsIn(FIELD);
  assert.deepEqual(verdicts, [removed("same size and area")]);
  assert.deepEqual(weakeningText(report).split("\n").filter((line) => line.startsWith(`  ${FIELD}:`)), [
    `  ${FIELD}:4  removed  \`assert.equal(a.area, b.area)\` is gone, and no assertion on \`a.area\` replaces it`,
  ]);
});

test("25.33 · a lost comparison that met real values on the change's code, zeroes and nulls included, or met undefined on one side alone, whichever side, is confirmed replayed", async () => {
  const { verdicts } = await verdictsIn(REAL);
  assert.deepEqual(verdicts, ["two sizes", "two zeroes", "two nulls", "undefined first", "undefined second"].map((title) => removed(title, "replayed")));
});

test("25.33 · in one test file, only the lost comparisons that met undefined on both sides are left unconfirmed, two written with the same words in two tests told apart", async () => {
  const { verdicts } = await verdictsIn(MIXED);
  assert.deepEqual(verdicts, [removed("areas"), removed("sizes", "replayed"), removed("local areas"), removed("local sizes", "replayed")]);
});

test("25.33 · a lost comparison with undefined written out on either side is confirmed replayed", async () => {
  const { verdicts } = await verdictsIn(WRITTEN);
  assert.deepEqual(verdicts, [removed("no depth", "replayed"), removed("no depth, written first", "replayed")]);
});

test("25.33 · a lost comparison in a loop whose middle round alone met undefined on both sides is not confirmed", async () => {
  const { verdicts } = await verdictsIn(LOOPED);
  assert.deepEqual(verdicts, [removed("each field")]);
});

test("25.33 · a lost strictEqual, deepEqual, deepStrictEqual or partialDeepStrictEqual, and a lost comparison on a test context's assert, that met undefined on both sides are not confirmed", async () => {
  const { verdicts } = await verdictsIn(METHODS);
  assert.deepEqual(verdicts, ["strictEqual", "deepEqual", "deepStrictEqual", "partialDeepStrictEqual", "context equal", "context deepStrictEqual"].map((title) => removed(title)));
});

test("25.33 · a deleted test holding a comparison that met undefined on both sides is not confirmed, and one whose comparisons met real values is", async () => {
  const { verdicts } = await verdictsIn(DELETED);
  assert.deepEqual(verdicts, [
    { kind: "deleted", test: "held a size and an area", confirms: undefined },
    { kind: "deleted", test: "held only a size", confirms: "replayed" },
  ]);
});

test("25.33 · a loosened comparison that met undefined on both sides is not confirmed, and one that met real values is", async () => {
  const { verdicts } = await verdictsIn(LOOSENED);
  assert.deepEqual(verdicts, [
    { kind: "loosened", test: "loosened area", confirms: undefined },
    { kind: "loosened", test: "loosened size", confirms: "replayed" },
  ]);
});

test("25.33 · lost comparisons with awaited and side-effecting arguments evaluate each once, so the replay passes, and only the one that met undefined on both sides is not confirmed", async () => {
  const { verdicts } = await verdictsIn(EFFECTS);
  assert.deepEqual(verdicts, [removed("asks each once"), removed("steps once", "replayed")]);
});

test("25.33 · a lost comparison that met undefined on both sides and is also made word for word elsewhere is still confirmed kept", async () => {
  const { verdicts } = await verdictsIn(KEPT);
  assert.deepEqual(verdicts, [removed("areas held elsewhere", "kept")]);
});

test("25.33 · a test moved between two edited test files that lost a comparison which met undefined on both sides is not confirmed at the file it moved to, and one whose lost comparison met real values is confirmed replayed", async () => {
  const { verdicts } = await verdictsIn(MOVED_TO);
  assert.deepEqual(verdicts, [removed("moved areas"), removed("moved sizes", "replayed")]);
});

test("25.33 · a lost comparison whose assert or test context's assert is written in parentheses and met undefined on both sides is not confirmed", async () => {
  const { verdicts } = await verdictsIn(PARENS);
  assert.deepEqual(verdicts, [removed("parenthesized assert"), removed("parenthesized context assert")]);
});
