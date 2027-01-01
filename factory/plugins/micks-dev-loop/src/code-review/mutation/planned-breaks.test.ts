import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { withLibrary } from "../testing/pg.js";
import { deletedLines } from "./mutation.js";
import * as mutationTs from "./mutation.js";
import type { LearnedKind } from "./mutation.js";
import { briefWithReport, changeBreaks, fileBreaks, MUTATION_SURVIVOR, mutationReport, mutationText, openReviews, recordSurvivors, reportForBrief, spread, worktreeChange, type TestRun } from "../index.js";
import { adding, write, PACKAGE, checkout, plan } from "./testing/mutation-fixtures.js";

function deleting(files: Record<string, string>): string {
  return Object.entries(files).map(([file, text]) => {
    const lines = text.replace(/\n$/, "").split("\n");
    return [`diff --git a/${file} b/${file}`, `--- a/${file}`, "+++ /dev/null", `@@ -1,${lines.length} +0,0 @@`, ...lines.map((line) => `-${line}`)].join("\n");
  }).join("\n") + "\n";
}

const SOURCE = [
  "const LIMIT_MS = 30 > 2 ? 1 : 0;",
  "export function f(a: number, b: boolean): boolean {",
  "  console.log(a > 1);",
  "  if (a === 2 && b) return !b;",
  "  const total = a + 1 > 3 ? true : false;",
  "  const s = \"x\" + a;",
  "  return b || a > 9;",
  "}",
].join("\n") + "\n";

test("20.1 · a change's breaks are at most one per changed source line, none on a logging call, an upper-case constant's setting, string joining or a line on the arid list", () => {
  const breaks = fileBreaks("packages/x/src/f.ts", SOURCE, [1, 2, 3, 4, 5, 6, 7], [{ file: "packages/x/src/f.ts", source: "return b || a > 9;" }]);
  assert.deepEqual(breaks.map(({ line, what }) => ({ line, what })), [
    { line: 2, what: "block emptied" },
    { line: 4, what: "`===` to `!==`" },
    { line: 5, what: "`+` to `-`" },
  ]);
  const planted = breaks[1]!;
  assert.equal(SOURCE.slice(0, planted.at) + planted.replacement + SOURCE.slice(planted.at + planted.length), SOURCE.replace("a === 2", "a !== 2"));
  assert.deepEqual(fileBreaks("packages/x/src/f.ts", SOURCE, [5]).map(({ line }) => line), [5]);
});

test("20.1 · a change with more room than about 15 breaks gets 15, spread evenly across it, and its tests get none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-spread-"));
  try {
    const many = Array.from({ length: 30 }, (_, index) => `export const v${index} = (n) => n === ${index};`).join("\n") + "\n";
    const files = { "packages/demo/src/many.mjs": many, "packages/demo/src/many.test.mjs": "export const t = (n) => n === 1;\n" };
    write(dir, files);
    const { breaks, candidates } = changeBreaks(dir, adding(files));
    assert.equal(candidates, 30);
    assert.equal(breaks.length, 15);
    assert.deepEqual(breaks.map(({ line }) => line), Array.from({ length: 15 }, (_, index) => 2 * index + 1));
    assert.ok(breaks.every(({ file }) => file === "packages/demo/src/many.mjs"));
    assert.deepEqual(spread([1, 2, 3]), [1, 2, 3]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.1 · a change touching only a hand-run script in an evidence folder plants no breaks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-evidence-"));
  try {
    const files = { "packages/x/evidence/y/capture.mjs": "export const shot = (n) => n === 1 ? \"a\" : \"b\";\n" };
    write(dir, files);
    const { breaks, candidates } = changeBreaks(dir, adding(files));
    assert.equal(candidates, 0);
    assert.deepEqual(breaks, []);
  } finally {
    await removeTemp(dir);
  }
});

test("20.1 · a design mock's tools script under docs/ gets no breaks; a package's source in the same change still does", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-docs-"));
  try {
    const files = {
      "docs/design/mock/tools/measure.mjs": "export const wide = (n) => n > 10 ? \"wide\" : \"narrow\";\n",
      "packages/demo/src/size.mjs": "export const big = (n) => n > 10;\n",
    };
    write(dir, files);
    const { breaks, candidates } = changeBreaks(dir, adding(files));
    assert.equal(candidates, 1);
    assert.deepEqual(breaks.map(({ file }) => file), ["packages/demo/src/size.mjs"]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.79 · a shared suite file, a fixture and a file in a tests/ folder get no breaks; the production file in the same change still does", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-test-code-"));
  try {
    const source = "export const big = (n) => n > 10;\n";
    const files = {
      "packages/demo/src/store/behaviour-suite-writes.ts": source,
      "packages/demo/fixtures/rows.ts": source,
      "packages/demo/tests/helper.mjs": source,
      "packages/demo/src/size.mjs": source,
    };
    write(dir, files);
    const { breaks, candidates } = changeBreaks(dir, adding(files));
    assert.deepEqual(breaks.map(({ file }) => file), ["packages/demo/src/size.mjs"]);
    assert.equal(candidates, 1);
  } finally {
    await removeTemp(dir);
  }
});

test("20.11 · a line the change adds exactly as a line it deletes, in its own diff or another half's, gets no break, one for one and whatever its indentation; the lines it edited still do", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-"));
  try {
    const old = { "packages/old/src/grade.mjs": PACKAGE["packages/demo/src/grade.mjs"]! };
    const moved = { "packages/demo/src/grade.mjs": [
      "export function grade(n, strict) {",
      "  if (n >= 100 && strict) return \"huge\";",
      "    if (n > 10) return \"big\";",
      "  if (n > 10) return \"big\";",
      "  return \"small\";",
      "}",
    ].join("\n") + "\n" };
    write(dir, moved);
    assert.deepEqual(changeBreaks(dir, adding(moved)).breaks.map(({ line }) => line), [1, 2, 3, 4]);
    assert.deepEqual(changeBreaks(dir, deleting(old) + adding(moved)).breaks.map(({ line, what }) => ({ line, what })), [
      { line: 2, what: "`>=` to `<`" },
      { line: 4, what: "`>` to `<=`" },
    ]);
    assert.deepEqual([...deletedLines([deleting({ "a.mjs": "one;\n", "b.mjs": "  one;\ntwo;\n" })])], [["one;", 2], ["two;", 1]]);
    assert.deepEqual(changeBreaks(dir, adding(moved), [], undefined, deletedLines([adding(moved), deleting(old)])).breaks.map(({ line }) => line), [2, 4]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.11 · the brief's mutation reports plant no break on a line one checkout adds exactly as another deletes", async () => {
  const own = mkdtempSync(join(tmpdir(), "qa-moved-own-"));
  const other = checkout();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: own });
    git("init", "-q");
    write(own, { "packages/old/src/grade.mjs": PACKAGE["packages/demo/src/grade.mjs"]! });
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("rm", "-q", "packages/old/src/grade.mjs");
    git("commit", "-qm", "moved out");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      const { outside } = await briefWithReport(storytree, brief, own, { run: async () => ({ passed: true, ms: 1 }) });
      const report = outside![0]!.report;
      assert.ok(report.ran);
      assert.deepEqual(report.survivors.map(({ file, line }) => `${file}:${line}`).sort(), ["packages/demo/src/broken.mjs:1", "packages/demo/src/loud.mjs:2"]);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.11 · a file an outside checkout adds as new, matching a same-named file the brief's own checkout held at its merge base, plants no break on its copied lines, even with no deletion in the own diff; an edited line still gets one", async () => {
  const own = mkdtempSync(join(tmpdir(), "qa-moved-base-"));
  const other = checkout();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: own });
    git("init", "-q");
    write(own, { "packages/old/src/grade.mjs": PACKAGE["packages/demo/src/grade.mjs"]!.replace("n > 100", "n >= 100") });
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    write(own, { "README.md": "moved\n" });
    git("add", ".");
    git("commit", "-qm", "unrelated");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      assert.equal(deletedLines([brief.diff]).size, 0);
      const { outside } = await briefWithReport(storytree, brief, own, { run: async () => ({ passed: true, ms: 1 }) });
      const report = outside![0]!.report;
      assert.ok(report.ran);
      assert.deepEqual(report.survivors.map(({ file, line }) => `${file}:${line}`).sort(), ["packages/demo/src/broken.mjs:1", "packages/demo/src/grade.mjs:2", "packages/demo/src/loud.mjs:2"]);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

const HOLLOW: Record<string, string> = {
  "packages/hollow/package.json": JSON.stringify({ name: "@t/hollow", type: "module" }),
  "packages/hollow/src/keep.mjs": [
    "export function keep(list, x) {",
    "  list.push(x);",
    "}",
  ].join("\n") + "\n",
  "packages/hollow/src/keep.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { keep } from \"./keep.mjs\";",
    "test(\"keeps\", () => { assert.doesNotThrow(() => keep([], 1)); });",
  ].join("\n") + "\n",
};

test("20.14 · a break may remove behaviour, a block emptied or a call statement dropped, only on a line no flip fits and inside the same cap, so a function a test runs and never checks survives", async () => {
  const text = [
    "export function save(rows, n) {",
    "  if (n > 1) { rows.push(n); }",
    "  rows.sort();",
    "  console.log(rows);",
    "}",
  ].join("\n") + "\n";
  const breaks = fileBreaks("packages/x/src/save.mjs", text, [1, 2, 3, 4]);
  assert.deepEqual(breaks.map(({ line, what, replacement }) => ({ line, what, replacement })), [
    { line: 1, what: "block emptied", replacement: "{}" },
    { line: 2, what: "`>` to `<=`", replacement: "<=" },
    { line: 3, what: "call to `rows.sort` dropped", replacement: ";" },
  ]);
  const dir = mkdtempSync(join(tmpdir(), "qa-hollow-"));
  try {
    const many = { "packages/hollow/src/many.mjs": Array.from({ length: 30 }, (_, index) => `save(${index});`).join("\n") + "\n" };
    write(dir, { ...HOLLOW, ...many });
    const capped = changeBreaks(dir, adding(many));
    assert.deepEqual([capped.candidates, capped.breaks.length], [30, 15]);
    const report = await mutationReport(dir, adding({ "packages/hollow/src/keep.mjs": HOLLOW["packages/hollow/src/keep.mjs"]! }));
    assert.ok(report.ran);
    assert.deepEqual(report.survivors.map(({ line, what }) => ({ line, what })), [
      { line: 1, what: "block emptied" },
      { line: 2, what: "call to `list.push` dropped" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

const SLICE: LearnedKind = { pattern: "escape_0a1b2c3d4e5f", what: "a slice's start moved one on", find: "slice\\((\\d+), ", replace: "slice($1 + 1, " };

function planted(text: string, one: { at: number; length: number; replacement: string }): string {
  return text.slice(0, one.at) + one.replacement + text.slice(one.at + one.length);
}

test("20.16 · a learned kind is planted at its first match on a changed line, naming its pattern, never on an unchanged, logging or arid-listed line; one naming no escape pattern, leaving the line as it was or leaving the file unparseable plants nothing, and its line keeps its generic break", () => {
  const file = "packages/x/src/page.ts";
  const text = [
    "export function page(rows: number[], n: number, limit: number, count: number, total: number): number[] {",
    "  const head = rows.slice(0, n).concat(rows.slice(2, n));",
    "  console.log(rows.slice(4, n));",
    "  const kept = rows.slice(3, n);",
    "  const left = rows.slice(5, n);",
    "  if (n > limit) return head;",
    "  if (count === n) return kept.concat(left);",
    "  return total > n ? head : rows;",
    "}",
  ].join("\n") + "\n";
  const learned: LearnedKind[] = [
    SLICE,
    { pattern: "note_0a1b2c3d4e5f", what: "a limit let in", find: "n > limit", replace: "n >= limit" },
    { pattern: "escape_111111111111", what: "nothing changed", find: "count === n", replace: "count === n" },
    { pattern: "escape_222222222222", what: "a bracket left open", find: "total > n \\?", replace: "total > (n ?" },
  ];
  const breaks = fileBreaks(file, text, [2, 3, 4, 6, 7, 8], [{ file, source: "const kept = rows.slice(3, n);" }], learned);
  assert.deepEqual(breaks.map(({ line, what, pattern }) => ({ line, what, pattern })), [
    { line: 2, what: "a slice's start moved one on", pattern: "escape_0a1b2c3d4e5f" },
    { line: 6, what: "`>` to `<=`", pattern: undefined },
    { line: 7, what: "`===` to `!==`", pattern: undefined },
    { line: 8, what: "`>` to `<=`", pattern: undefined },
  ]);
  assert.equal(planted(text, breaks[0]!), text.replace("  const head = rows.slice(0, n).concat(rows.slice(2, n));", "  const head = rows.slice(0 + 1, n).concat(rows.slice(2, n));"));
});

test("20.16 · the learned kinds read from learned-breaks.json leave out an entry whose pattern is not an escape record's id, and a missing file or one holding no list reads as none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-learned-"));
  try {
    const kept = { pattern: "escape_abcdef012345", what: "an order flipped", find: "a - b", replace: "b - a" };
    writeFileSync(join(dir, "learned-breaks.json"), JSON.stringify([
      kept,
      { pattern: "escape_abc", what: "too short an id", find: "x", replace: "y" },
      { pattern: "principle_abcdef012345", what: "not an escape", find: "x", replace: "y" },
      { what: "no pattern at all", find: "x", replace: "y" },
    ]));
    assert.deepEqual(mutationTs.learnedKinds(join(dir, "learned-breaks.json")), [kept]);
    assert.deepEqual(mutationTs.learnedKinds(join(dir, "missing.json")), []);
    writeFileSync(join(dir, "object.json"), JSON.stringify({ pattern: kept.pattern, what: kept.what, find: kept.find, replace: kept.replace }));
    assert.deepEqual(mutationTs.learnedKinds(join(dir, "object.json")), []);
  } finally {
    await removeTemp(dir);
  }
});

test("20.16 · a learned kind whose find is not a valid regular expression plants nothing, and the lines keep their breaks", () => {
  const text = "export const some = (rows, n) => rows.slice(0, n).length > 0;\nexport const none = (rows, n) => rows.length > n;\n";
  const broken: LearnedKind = { pattern: "escape_333333333333", what: "an unclosed group", find: "(", replace: "x" };
  assert.deepEqual(fileBreaks("packages/x/src/some.mjs", text, [1, 2], [], [broken, SLICE]).map(({ line, what, pattern }) => ({ line, what, pattern })), [
    { line: 1, what: "a slice's start moved one on", pattern: "escape_0a1b2c3d4e5f" },
    { line: 2, what: "`>` to `<=`", pattern: undefined },
  ]);
  assert.deepEqual(fileBreaks("packages/x/src/some.mjs", text, [1, 2], [], [broken]).map(({ line, what, pattern }) => ({ line, what, pattern })), [
    { line: 1, what: "`>` to `<=`", pattern: undefined },
    { line: 2, what: "`>` to `<=`", pattern: undefined },
  ]);
});

test("20.16 · the brief's report reads its learned kinds from the learned-breaks file when it is given none, planting them and naming the pattern its survivor answers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-learned-from-"));
  const files = { "packages/demo/src/cut.mjs": "export const cut = (rows) => rows.slice(0, 2);\n" };
  const reach = { tests: () => ["packages/demo/src/cut.test.mjs"], downstream: () => [], damage: () => 0 };
  const run: TestRun = async () => ({ passed: true, ms: 1 });
  try {
    write(dir, files);
    const learnedFrom = join(dir, "learned-breaks.json");
    writeFileSync(learnedFrom, JSON.stringify([SLICE]));
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const report = await reportForBrief(storytree, library.name, increment, 1, dir, adding(files), { run, reach, learnedFrom });
      assert.ok(report.ran);
      assert.equal(report.planted, 1);
      assert.deepEqual(report.survivors.map(({ line, what, pattern }) => ({ line, what, pattern })), [
        { line: 1, what: "a slice's start moved one on", pattern: "escape_0a1b2c3d4e5f" },
      ]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.17 · a learned kind is a line's only break where it fits, and past the cap the learned breaks fill all but 5 places, spread, the generic ones up to 5, spread, either side's unused room going to the other; candidates counts all", async () => {
  const text = "export const some = (rows, n) => rows.slice(0, n).length > 0;\nexport const none = (rows, n) => rows.length > n;\n";
  assert.deepEqual(fileBreaks("packages/x/src/some.mjs", text, [1, 2], [], [SLICE]).map(({ line, what, pattern }) => ({ line, what, pattern })), [
    { line: 1, what: "a slice's start moved one on", pattern: "escape_0a1b2c3d4e5f" },
    { line: 2, what: "`>` to `<=`", pattern: undefined },
  ]);
  const dir = mkdtempSync(join(tmpdir(), "qa-learned-cap-"));
  try {
    const split = (learned: number, generic: number) => {
      const files = {
        "packages/demo/src/learned.mjs": Array.from({ length: learned }, (_, index) => `export const l${index} = (rows) => rows.slice(${index}, 99);`).join("\n") + "\n",
        "packages/demo/src/generic.mjs": Array.from({ length: generic }, (_, index) => `export const g${index} = (n) => n === ${index};`).join("\n") + "\n",
      };
      write(dir, files);
      const { breaks, candidates } = changeBreaks(dir, adding(files), [], 15, new Map(), [SLICE]);
      const lines = (file: string) => breaks.filter((one) => one.file === file).map(({ line }) => line).sort((a, b) => a - b);
      assert.ok(breaks.every((one) => (one.file === "packages/demo/src/learned.mjs") === (one.pattern === SLICE.pattern)), "the learned file's breaks are the learned kind's, the generic file's are not");
      return { learned: lines("packages/demo/src/learned.mjs"), generic: lines("packages/demo/src/generic.mjs"), candidates };
    };
    assert.deepEqual(split(20, 30), {
      learned: [1, 3, 5, 7, 9, 11, 13, 15, 17, 19],
      generic: [1, 7, 13, 19, 25],
      candidates: 50,
    });
    const few = split(3, 30);
    assert.deepEqual([few.learned, few.generic.length, few.candidates], [[1, 2, 3], 12, 33]);
    const scarce = split(30, 2);
    assert.deepEqual([scarce.learned.length, scarce.generic, scarce.candidates], [13, [1, 2], 32]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.18 · a learned break's survivor names its escape pattern on its line of the brief's report and in the hit recorded for it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-learned-survivor-"));
  const files = { "packages/demo/src/cut.mjs": "export const cut = (rows) => rows.slice(0, 2);\n" };
  const reach = { tests: () => ["packages/demo/src/cut.test.mjs"], downstream: () => [], damage: () => 0 };
  const run: TestRun = async () => ({ passed: true, ms: 1 });
  try {
    write(dir, files);
    const report = await mutationReport(dir, adding(files), [], { run, reach, learned: [SLICE] });
    assert.ok(report.ran);
    assert.deepEqual(report.survivors.map(({ line, what, pattern }) => ({ line, what, pattern })), [
      { line: 1, what: "a slice's start moved one on", pattern: "escape_0a1b2c3d4e5f" },
    ]);
    const shown = mutationText(report).split("\n").find((line) => line.includes("packages/demo/src/cut.mjs:1"));
    assert.ok(shown?.includes("escape_0a1b2c3d4e5f"), mutationText(report));

    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      await reportForBrief(storytree, library.name, increment, 1, dir, adding(files), { run, reach, learned: [SLICE] });
      const hits = await recordSurvivors(storytree, library.name, increment, 1);
      assert.deepEqual(hits.map(({ check, file, line }) => ({ check, file, line })), [{ check: MUTATION_SURVIVOR, file: "packages/demo/src/cut.mjs", line: 1 }]);
      assert.match(hits[0]!.found ?? "", /escape_0a1b2c3d4e5f/);
    });
  } finally {
    await removeTemp(dir);
  }
});
