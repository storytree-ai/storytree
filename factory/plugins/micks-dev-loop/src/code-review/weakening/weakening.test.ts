import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import type { Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import { withLibrary } from "../testing/pg.js";
import { branchCheckout, cutNextLane, DIFF } from "../testing/review-fixtures.js";
import { COPIED_TO, copiedCheckout } from "../testing/copied-checkout.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import { foldAmended, type Amendment } from "./amendments.js";
import { briefWithReports, LEDGER_DATABASE, openLedger, openReviews, qualityTools, recordWeakenings, scanWeakenings, TEST_WEAKENING, weakeningReport, weakeningText, worktreeChange, type ReviewReturn, type TestRun, type Weakening, type WeakeningReport } from "../index.js";

const FILE = "packages/demo/src/grade.test.mjs";

test("25.1 · a change's test diff lists each weakening in an existing test: an assertion removed with none added for the same subject, a strict check loosened, an expected literal changed, and a skip or todo added", () => {
  const before = [
    "test(\"3.1 · grades\", () => {",
    "  assert.equal(grade(5), \"small\");",
    "  assert.deepEqual(list(), [\"a\", \"b\"]);",
    "  assert.equal(order(), \"a,b\");",
    "  assert.equal(",
    "    total(),",
    "    12,",
    "  );",
    "  assert.ok(ready());",
    "});",
    "test(\"3.2 · flagged\", () => { assert.equal(flag(), true); });",
    "test(\"keeps\", () => { assert.equal(keep(), 1); });",
    "test(\"sizes\", () => { expect(size()).toBe(3); });",
    "test(\"3.3 · later\", () => { assert.equal(later(), 1); });",
    "test(\"pending\", (t) => { assert.equal(pending(), 1); });",
    "test(\"kept on\", () => { assert.equal(on(), 1); });",
    "test(\"empties\", () => { assert.equal(empty(), undefined); });",
  ].join("\n");
  const after = [
    "test(\"3.1 · grades every number\", () => {",
    "  assert.ok(list().length > 0);",
    "  assert.equal(total(), 13);",
    "  assert.ok(ready(), \"ready\");",
    "  assert.equal(grade(5), \"small\");",
    "});",
    "test(\"3.2 · flagged\", { skip: \"later\" }, () => { assert.equal(flag(), true); });",
    "test(\"keeps\", () => { assert.strictEqual(keep(), 1); });",
    "test(\"sizes\", () => { expect(size()).toBeGreaterThan(0); });",
    "test.skip(\"3.3 · later\", () => { assert.equal(later(), 1); });",
    "test(\"pending\", (t) => { t.todo(\"soon\"); assert.equal(pending(), 1); });",
    "test(\"kept on\", { skip: false }, () => { assert.equal(on(), 1); });",
    "test(\"empties\", () => { assert.equal(empty(), null); });",
  ].join("\n");
  const found = scanWeakenings({ [FILE]: before }, { [FILE]: after });
  assert.deepEqual(found.map(({ kind, test: title, line }) => ({ kind, test: title, line })), [
    { kind: "removed", test: "3.1 · grades every number", line: 1 },
    { kind: "loosened", test: "3.1 · grades every number", line: 2 },
    { kind: "re-pinned", test: "3.1 · grades every number", line: 3 },
    { kind: "skipped", test: "3.2 · flagged", line: 7 },
    { kind: "loosened", test: "sizes", line: 9 },
    { kind: "skipped", test: "3.3 · later", line: 10 },
    { kind: "skipped", test: "pending", line: 11 },
    { kind: "re-pinned", test: "empties", line: 13 },
  ]);
  assert.match(found[0]!.what, /`assert\.equal\(order\(\), "a,b"\)` is gone, and no assertion on `order\(\)` replaces it/);
  assert.match(found[2]!.what, /expects `13` where it expected `12`/);
  assert.deepEqual(scanWeakenings({}, { [FILE]: before }), []);
});

const WAITS_TEST = "plugins/micks-dev-loop/src/code-review/graduated/graduated.test.ts";
const waits = (fixture: readonly string[], trips: readonly (readonly [number, string])[]) => [
  "test(\"22.4 · a bare sleep in a changed test file trips the hand-written wait check\", (t: TestContext) => {",
  "  const at = checkout(t, { \"src/a.test.ts\": \"// base\\n\" });",
  "  write(at, {",
  "    \"src/a.test.ts\": [",
  ...fixture.map((line) => `      ${JSON.stringify(line)},`),
  "    ].join(\"\\n\"),",
  "  });",
  "  git(at, \"add\", \"-A\");",
  "  const found = graduatedChecks(at);",
  "  assert.deepEqual(found, {",
  "    ran: true,",
  "    trips: [",
  ...trips.map(([line, helper]) => `      { check: "hand-written-wait", file: "src/a.test.ts", line: ${line}, helper: "${helper}" },`),
  "    ],",
  "  });",
  "});",
].join("\n") + "\n";
const WAIT_FIXTURE = ["await delay(50);", "await rmdir(dir);", "await delay(30); /* the pause is the behaviour under test */"];
const WAIT_TRIPS = [
  [2, "waitUntil or quietFor"], [3, "waitUntil or quietFor"], [4, "waitUntil"], [7, "waitUntil"], [8, "removeTemp"], [9, "removeTemp"],
  [21, "waitUntil or quietFor"], [22, "removeTemp"], [23, "removeTemp"], [24, "waitUntil"], [26, "waitUntil"], [29, "removeTemp"],
] as const;

const asserted = (assertion: string): string => `test("3.1 · lists", () => { ${assertion}; });\n`;
const scanned = (changes: Readonly<Record<string, readonly [string, string]>>) =>
  Object.fromEntries(Object.entries(changes).map(([change, [before, after]]) => [change, scanWeakenings({ [WAITS_TEST]: before }, { [WAITS_TEST]: after }).map(({ kind }) => kind)]));
const each = <T>(changes: Readonly<Record<string, unknown>>, value: T): Record<string, T> => Object.fromEntries(Object.keys(changes).map((change) => [change, value]));
const exactly = (matcher: (expected: string) => string, before: string, after: string): readonly [string, string] => [asserted(matcher(before)), asserted(matcher(after))];
const deepEqual = (expected: string): string => `assert.deepEqual(list(), ${expected})`;
const toEqual = (expected: string): string => `expect(list()).toEqual(${expected})`;

test("25.1 · an exact assertion whose expected list, or a list held in its expected object, had at least one item, keeps each unchanged and in order, and only gains literal items is not listed", () => {
  const changes: Record<string, readonly [string, string]> = {
    "22.4's twelve trips gaining one, beside a fixture line": [waits(WAIT_FIXTURE, WAIT_TRIPS), waits([...WAIT_FIXTURE, "await new Promise<void>((resolve) => setTimeout(resolve, 20));"], [...WAIT_TRIPS, [31, "waitUntil or quietFor"]])],
    "an item gained at the end": exactly(deepEqual, "[\"a\", \"b\"]", "[\"a\", \"b\", \"c\"]"),
    "an item gained at the start": exactly(deepEqual, "[\"a\", \"b\"]", "[\"c\", \"a\", \"b\"]"),
    "an item gained in the middle": exactly(deepEqual, "[\"a\", \"b\"]", "[\"a\", \"c\", \"b\"]"),
    "list items kept as they were": exactly((expected) => `assert.deepStrictEqual(list(), ${expected})`, "[[\"a\"], { n: 1 }]", "[[\"a\"], [\"b\"], { n: 1 }]"),
    "two lists held in one object": exactly(toEqual, "{ ran: true, seen: [1], left: [2] }", "{ ran: true, seen: [0, 1], left: [2, 3] }"),
    "toStrictEqual": exactly((expected) => `expect(list()).toStrictEqual(${expected})`, "[1, 2]", "[1, 2, 3]"),
  };
  assert.deepEqual(scanned(changes), each(changes, []));
});

test("25.1 · an expected list that loses, changes or reorders an item, or whose item that is a list or object changes or grows, an empty one that gains an item, one that gains an item that is or holds a spread, a call or an identifier, one beside a changed value or changed keys of its object, and one that grows under a negated matcher are still listed as re-pinned", () => {
  const changes: Record<string, readonly [string, string]> = {
    "an item lost": exactly(deepEqual, "[\"a\", \"b\"]", "[\"a\"]"),
    "an item lost as others are added": exactly(deepEqual, "[\"a\", \"b\"]", "[\"a\", \"c\", \"d\"]"),
    "one of two equal items lost as others are added": exactly(deepEqual, "[\"a\", \"a\"]", "[\"a\", \"b\", \"c\"]"),
    "an item changed as one is added": exactly(deepEqual, "[\"a\", \"b\"]", "[\"a\", \"z\", \"c\"]"),
    "items reordered as one is added": exactly(deepEqual, "[\"a\", \"b\"]", "[\"b\", \"a\", \"c\"]"),
    "a list item growing": exactly(deepEqual, "[[\"a\"]]", "[[\"a\", \"b\"], [\"c\"]]"),
    "an object item changing": exactly(deepEqual, "[{ n: 1 }]", "[{ n: 2 }, { n: 3 }]"),
    "an object item gaining a key": exactly(deepEqual, "[{ n: 1 }]", "[{ n: 1, m: 2 }]"),
    "an empty list gaining an item": exactly(deepEqual, "[]", "[\"a\"]"),
    "an empty list held in an object gaining an item": exactly(deepEqual, "{ ran: true, trips: [] }", "{ ran: true, trips: [\"a\"] }"),
    "a spread gained": exactly(deepEqual, "[\"a\"]", "[\"a\", ...list()]"),
    "a call gained": exactly(deepEqual, "[\"a\"]", "[first(), \"a\"]"),
    "an identifier gained": exactly(deepEqual, "[\"a\", \"b\"]", "[\"a\", second, \"b\"]"),
    "an object item holding a call gained": exactly(deepEqual, "[\"a\"]", "[\"a\", { n: count() }]"),
    "a spread gained by a list held in an object": exactly(deepEqual, "{ trips: [\"a\"] }", "{ trips: [...list().trips, \"a\"] }"),
    "a call gained by a list held in an object": exactly(toEqual, "{ trips: [\"a\"] }", "{ trips: [\"a\", next()] }"),
    "an identifier gained by a list held in an object": exactly(toEqual, "{ ran: true, trips: [\"a\"] }", "{ ran: true, trips: [\"a\", next] }"),
    "a value beside a grown list changed": exactly(deepEqual, "{ ran: true, trips: [\"a\"] }", "{ ran: false, trips: [\"a\", \"b\"] }"),
    "a key beside a grown list lost": exactly(deepEqual, "{ ran: true, trips: [\"a\"] }", "{ trips: [\"a\", \"b\"] }"),
    "a key gained beside a grown list": exactly(deepEqual, "{ trips: [\"a\"] }", "{ ran: true, trips: [\"a\", \"b\"] }"),
    "assert.notDeepEqual": exactly((expected) => `assert.notDeepEqual(list(), ${expected})`, "[\"a\"]", "[\"a\", \"b\"]"),
    "assert.notDeepStrictEqual on a list held in an object": exactly((expected) => `assert.notDeepStrictEqual(list(), ${expected})`, "{ trips: [\"a\"] }", "{ trips: [\"a\", \"b\"] }"),
    "expect not.toEqual": exactly((expected) => `expect(list()).not.toEqual(${expected})`, "[\"a\"]", "[\"a\", \"b\"]"),
    "expect not.toStrictEqual": exactly((expected) => `expect(list()).not.toStrictEqual(${expected})`, "[\"a\"]", "[\"a\", \"b\"]"),
  };
  assert.deepEqual(scanned(changes), each(changes, ["re-pinned"]));
});

const reread = (changes: Readonly<Record<string, readonly [string, string]>>) =>
  Object.fromEntries(Object.entries(changes).map(([change, [before, after]]) => [change, scanWeakenings({ [FILE]: asserted(before) }, { [FILE]: asserted(after) }).map(({ kind, what }) => ({ kind, what }))]));

test("25.1 · an expected string or template differing only in spaces is listed as re-pinned, and an assertion whose subject holds a string or regular expression differing only in spaces is listed as removed", () => {
  assert.deepEqual(reread({
    string: ["assert.equal(label(), \"a  b\")", "assert.equal(label(), \"a b\")"],
    "string, spaced inside brackets": ["assert.equal(label(), \"( a )\")", "assert.equal(label(), \"(a)\")"],
    template: ["assert.equal(label(), `a  b`)", "assert.equal(label(), `a b`)"],
    "string in the subject": ["assert.equal(count(\"a  b\"), 1)", "assert.equal(count(\"a b\"), 1)"],
    "regular expression in the subject": ["assert.ok(/a  b/.test(label()))", "assert.ok(/a b/.test(label()))"],
  }), {
    string: [{ kind: "re-pinned", what: "`assert.equal(label(), \"a b\")` expects `\"a b\"` where it expected `\"a  b\"`" }],
    "string, spaced inside brackets": [{ kind: "re-pinned", what: "`assert.equal(label(), \"(a)\")` expects `\"(a)\"` where it expected `\"( a )\"`" }],
    template: [{ kind: "re-pinned", what: "`assert.equal(label(), `a b`)` expects ``a b`` where it expected ``a  b``" }],
    "string in the subject": [{ kind: "removed", what: "`assert.equal(count(\"a  b\"), 1)` is reworded to `assert.equal(count(\"a b\"), 1)`" }],
    "regular expression in the subject": [{ kind: "removed", what: "`assert.ok(/a  b/.test(label()))` is reworded to `assert.ok(/a b/.test(label()))`" }],
  });
});

test("25.1 · a template whose one difference is a line break in place of a space is listed on one line with the break written as \\n, and a string only continued onto a second line by a backslash is not listed", () => {
  assert.deepEqual(reread({
    "line break": ["assert.equal(label(), `a b`)", "assert.equal(label(), `a\nb`)"],
    "backslash continuation": ["assert.equal(count(\"a  b\"), 1)", "assert.equal(count(\"a \\\n b\"), 1)"],
  }), {
    "line break": [{ kind: "re-pinned", what: "`assert.equal(label(), `a\\nb`)` expects ``a\\nb`` where it expected ``a b``" }],
    "backslash continuation": [],
  });
});

test("25.1 · an assertion only re-indented, re-wrapped or given a trailing comma, with doubly spaced strings and regular expressions unchanged inside it, one only re-spaced inside a template's ${ }, and one whose unchanged multi-line templates are read with CRLF line ends are not listed", () => {
  const multiline = "assert.equal(render(`x\ny`), `a  b\nc`)";
  assert.deepEqual(reread({
    "re-indented": ["assert.deepEqual(rows(\"a  b\"), [\n  \"c  d\"\n])", "assert.deepEqual(rows(\"a  b\"), [\n        \"c  d\"\n      ])"],
    "re-wrapped with a trailing comma": ["assert.equal(label(\"a  b\"), \"c  d\")", "assert.equal(\n    label(\n      \"a  b\"\n    ),\n    \"c  d\",\n  )"],
    "a regular expression re-wrapped": ["assert.ok(/a  b/.test(label()))", "assert.ok(\n    /a  b/.test(label()),\n  )"],
    "code inside a template's ${ }": ["assert.equal(count(`a  b ${ x   +\n  y } c  d`), 2)", "assert.equal(count(`a  b ${x + y} c  d`), 2)"],
    "CRLF line ends": [multiline, multiline.replaceAll("\n", "\r\n")],
  }), {
    "re-indented": [],
    "re-wrapped with a trailing comma": [],
    "a regular expression re-wrapped": [],
    "code inside a template's ${ }": [],
    "CRLF line ends": [],
  });
});

function write(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

const GRADE = "export const grade = (n) => (n > 10 ? \"big\" : \"small\");\n";
const GRADE_TEST = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { grade } from \"./grade.mjs\";",
  "test(\"4.1 · grades big\", () => { assert.equal(grade(50), \"big\"); });",
  "test(\"4.1 · grades small\", () => { assert.equal(grade(5), \"small\"); });",
  "test(\"4.2 · grades a ten\", () => { assert.equal(grade(10), \"small\"); });",
].join("\n") + "\n";
const OTHER_TEST = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "test(\"5.1 · moves house\", () => { assert.equal(1, 1); });",
].join("\n") + "\n";

function checkout(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, {
    "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
    "packages/demo/src/grade.mjs": GRADE,
    [FILE]: GRADE_TEST,
    "packages/demo/src/other.test.mjs": OTHER_TEST,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, {
    "packages/demo/src/grade.mjs": "export const grade = (n) => (n > 100 ? \"big\" : \"small\");\n",
    [FILE]: GRADE_TEST.replace("test(\"4.1 · grades big\", () => { assert.equal(grade(50), \"big\"); });\n", "")
      .replace("4.2 · grades a ten", "4.2 · grades ten as small")
      .replace("assert.equal(grade(5), \"small\")", "assert.equal(grade(500), \"big\")"),
    "packages/demo/src/moved.test.mjs": OTHER_TEST.replace("5.1 ·", "6.1 ·"),
  });
  rmSync(join(dir, "packages/demo/src/other.test.mjs"));
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

test("25.2 · a numbered test the change deletes is listed with its contract's numbered-test count before and after; one kept under its number with a new title, or moved to another file under another number, is not", async () => {
  const { dir, base } = checkout();
  try {
    const report = await weakeningReport(dir, base, { run: async () => ({ passed: true, ms: 1, passing: [] }) });
    assert.ok(report.ran, JSON.stringify(report));
    const deleted = report.weakenings.filter(({ kind }) => kind === "deleted");
    assert.deepEqual(deleted.map(({ file, test: title }) => ({ file, title })), [{ file: FILE, title: "4.1 · grades big" }]);
    assert.match(deleted[0]!.what, /contract 4\.1 has 1 numbered test, 2 before/);
  } finally {
    await removeTemp(dir);
  }
});

test("25.31 · in a folder recorded as copied, an assertion removed since the copy is reported against the version copied, and a test file copied unchanged is not among the change's tests", async () => {
  const graded = [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { grade } from \"./grade.mjs\";",
    "test(\"4.1 · grades\", () => {",
    "  assert.equal(grade(50), \"big\");",
    "  assert.equal(grade(5), \"small\");",
    "});",
  ].join("\n") + "\n";
  const theirs = {
    "package.json": JSON.stringify({ name: "voice", type: "module" }),
    "src/grade.mjs": GRADE,
    "src/grade.test.mjs": graded,
    "src/other.test.mjs": OTHER_TEST,
  };
  const dir = await copiedCheckout(theirs, { ...theirs, "src/grade.test.mjs": graded.replace("  assert.equal(grade(5), \"small\");\n", "") });
  try {
    const report = await weakeningReport(dir, worktreeChange(dir).mark!.from, { run: async () => ({ passed: true, ms: 1, passing: [] }) });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.tests, [`${COPIED_TO}/src/grade.test.mjs`]);
    assert.deepEqual(report.weakenings.map(({ file, line, kind, test: title }) => ({ file, line, kind, title })), [
      { file: `${COPIED_TO}/src/grade.test.mjs`, line: 4, kind: "removed", title: "4.1 · grades" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.3 · each test file the change edits or deletes is run in its origin/main version against the change's code, in a copy, and each one that fails is listed with its failing tests", async () => {
  const { dir, base } = checkout();
  try {
    const changed = readFileSync(join(dir, FILE), "utf8");
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    const failing = report.weakenings.filter(({ kind }) => kind === "fails-on-change");
    assert.deepEqual(failing.map(({ file }) => file), [FILE]);
    assert.match(failing[0]!.what, /4\.1 · grades big/);
    assert.ok(!failing[0]!.what.includes("4.1 · grades small"), failing[0]!.what);
    assert.equal(report.replayed, 2);
    assert.equal(readFileSync(join(dir, FILE), "utf8"), changed);
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }), "");

    const cut = await weakeningReport(dir, base, { run: async () => ({ passed: false, ms: 1, timedOut: true }) });
    assert.ok(cut.ran);
    assert.deepEqual(cut.notRun.map(({ why }) => why), ["its own version's run timed out", "its own version's run timed out"]);
    assert.ok(!cut.weakenings.some(({ kind }) => kind === "fails-on-change"));
    const late = await weakeningReport(dir, base, { budgetMs: 0, run: async () => ({ passed: false, ms: 1, failing: [] }) });
    assert.ok(late.ran);
    assert.equal(late.replayed, 0);
    assert.deepEqual(late.notRun.map(({ why }) => why), ["the report's time ran out first", "the report's time ran out first"]);
  } finally {
    await removeTemp(dir);
  }
});

const MOUNT_TEST = "packages/demo/src/mount.test.mjs";

function grownCheckout(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-grown-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const head = ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";", "import { mounted } from \"./mount.mjs\";"];
  const declared = ["const DECLARED = [", "  \"a\",", "  \"b\","];
  const first = ["];", "test(\"7.1 · mounts each declared family\", () => { assert.deepEqual(mounted(), DECLARED); });"];
  git("init", "-q");
  write(dir, {
    "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
    "packages/demo/src/mount.mjs": "export const mounted = () => [\"a\", \"b\"];\n",
    [MOUNT_TEST]: [...head, ...declared, ...first].join("\n") + "\n",
  });
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, {
    "packages/demo/src/extra.mjs": "export const EXTRA = [\"c\"];\n",
    "packages/demo/src/mount.mjs": "import { EXTRA } from \"./extra.mjs\";\nexport const mounted = () => [\"a\", \"b\", ...EXTRA];\n",
    [MOUNT_TEST]: [
      ...head, "import { EXTRA } from \"./extra.mjs\";",
      ...declared, "  ...EXTRA,",
      ...first, "test(\"7.2 · mounts the extra family\", () => { assert.ok(mounted().includes(\"c\")); });",
    ].join("\n") + "\n",
  });
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

test("25.3 · a test file the change only grows by an import, a test and an item in a list is not listed, though its origin/main version fails on the change's code", async () => {
  const { dir, base } = grownCheckout();
  try {
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings, []);
  } finally {
    await removeTemp(dir);
  }
});

test("25.3 · a replayed file lists only the tests that fail again on the change's code and pass in the change's own version, and is not listed when none is left", async () => {
  const { dir, base } = checkout();
  const gone = `${FILE}:4:1 4.1 · grades big`;
  const flaky = `${FILE}:6:1 4.2 · grades a ten`;
  const failsToo = `${FILE}:5:1 4.1 · grades small`;
  const runs = (old: string[][], own: string[]) => {
    let replay = 0;
    return async (root: string, tests: readonly string[]) => {
      if (tests[0] !== FILE) return { passed: true, ms: 1, failing: [] };
      const failing = readFileSync(join(root, tests[0]), "utf8") === GRADE_TEST ? old[Math.min(replay++, old.length - 1)]! : own;
      return { passed: failing.length === 0, ms: 1, failing };
    };
  };
  try {
    const report = await weakeningReport(dir, base, { run: runs([[gone, flaky, failsToo], [gone, failsToo]], [failsToo]) });
    assert.ok(report.ran, JSON.stringify(report));
    const failing = report.weakenings.filter(({ kind }) => kind === "fails-on-change");
    assert.deepEqual(failing.map(({ file, test: title }) => ({ file, title })), [{ file: FILE, title: "4.1 · grades big" }]);
    assert.match(failing[0]!.what, /"4\.1 · grades big"/);
    assert.ok(!failing[0]!.what.includes("4.2 · grades a ten"), failing[0]!.what);
    assert.ok(!failing[0]!.what.includes("4.1 · grades small"), failing[0]!.what);

    const none = await weakeningReport(dir, base, { run: runs([[flaky, failsToo], [failsToo]], [failsToo]) });
    assert.ok(none.ran, JSON.stringify(none));
    assert.ok(!none.weakenings.some(({ kind }) => kind === "fails-on-change"), JSON.stringify(none.weakenings));
  } finally {
    await removeTemp(dir);
  }
});

function editedCheckout(before: string, after: string): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-edited-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, { "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }), [MOUNT_TEST]: before });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, { [MOUNT_TEST]: after });
  git("commit", "-qam", "change");
  return { dir, base };
}

const MOUNT_HEAD = ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";", "import { mounted } from \"./mount.mjs\";"];
const MOUNTS = "test(\"7.1 · mounts each declared family\", () => { assert.deepEqual(mounted(), DECLARED); assert.equal(mounted()[0], \"a\"); });";
const MOUNT_BEFORE = [...MOUNT_HEAD, "const DECLARED = [\"a\", \"b\"];", MOUNTS].join("\n") + "\n";
const MOUNT_GROWN = MOUNT_BEFORE.replace("[\"a\", \"b\"]", "[\"a\", \"b\", \"c\"]");

const oldFails = (before: string) => async (root: string, tests: readonly string[]) => {
  const failing = readFileSync(join(root, tests[0]!), "utf8") === before ? [`${MOUNT_TEST}:5:1 7.1 · mounts each declared family`] : [];
  return { passed: failing.length === 0, ms: 1, failing };
};

const testsFailing = (failing: readonly string[]): TestRun => async (root, tests, _limit, _env, options) => {
  const text = readFileSync(join(root, tests[0]!), "utf8");
  const failed = failing.filter((title) => text.includes(`test("${title}"`) && (options?.names?.includes(title) ?? true)).map((title) => `${MOUNT_TEST}:5:1 ${title}`);
  return { passed: failed.length === 0, ms: 1, failing: failed };
};

const mountTests = (...tests: (readonly [title: string, assertions: string])[]): string =>
  [...MOUNT_HEAD, "const DECLARED = [\"a\", \"b\"];", ...tests.map(([title, assertions]) => `test("${title}", () => { ${assertions} });`)].join("\n") + "\n";

async function listedFailing(before: string, after: string, failing: readonly string[]): Promise<string[]> {
  const { dir, base } = editedCheckout(before, after);
  try {
    const report = await weakeningReport(dir, base, { run: testsFailing(failing) });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual({ replayed: report.replayed, notRun: report.notRun }, { replayed: 1, notRun: [] });
    return report.weakenings.filter(({ kind }) => kind === "fails-on-change").flatMap(({ quotes }) => quotes!.titles);
  } finally {
    await removeTemp(dir);
  }
}

const WHOLE_LIST = "assert.deepEqual(mounted(), DECLARED);";
const FIRST_ITEM = "assert.equal(mounted()[0], \"a\");";
const SOMETHING = "assert.ok(mounted());";

test("25.30 · a test retitled keeping its number, its words or an assertion is not listed when the retitled test fails in the change's own version too, and is listed when that one passes", async () => {
  const retitles = {
    "its number": ["7.1 · mounts each declared family", "7.1 · gives the whole list", SOMETHING],
    "its words": ["7.1 · mounts each declared family", "8.4 · mounts each declared family", SOMETHING],
    "an assertion": ["mounts each declared family", "holds the list in order", FIRST_ITEM],
  } as const;
  const listed: Record<string, { bothFail: string[]; ownPasses: string[] }> = {};
  for (const [kept, [was, now, assertion]] of Object.entries(retitles)) {
    const before = mountTests([was, `${WHOLE_LIST} ${FIRST_ITEM}`]);
    const after = mountTests([now, assertion]);
    listed[kept] = { bothFail: await listedFailing(before, after, [was, now]), ownPasses: await listedFailing(before, after, [was]) };
  }
  assert.deepEqual(listed, Object.fromEntries(Object.entries(retitles).map(([kept, [was]]) => [kept, { bothFail: [], ownPasses: [was] }])));
});

test("25.30 · an old test is paired with one retitled test at most, and never with a title the default-branch version had, so another old test under its number is still listed", async () => {
  const first = "7.1 · mounts each declared family";
  const second = "7.1 · puts a first";
  const firstNow = "7.1 · gives the whole list";
  const secondNow = "7.1 · leads with the letter a";
  const before = mountTests([first, WHOLE_LIST], [second, FIRST_ITEM]);
  assert.deepEqual({
    "the other is gone": await listedFailing(before, mountTests([firstNow, SOMETHING]), [first, second, firstNow]),
    "the other's own version passes": await listedFailing(before, mountTests([firstNow, SOMETHING], [secondNow, "assert.ok(mounted()[0]);"]), [first, second, firstNow]),
    "the only other title is one the old version had": await listedFailing(before, mountTests([second, SOMETHING]), [first, second]),
  }, {
    "the other is gone": [second],
    "the other's own version passes": [second],
    "the only other title is one the old version had": [first],
  });
});

test("25.3 · a file the change grows by an item in a list and changes otherwise too, or one either side of which parses only with errors recovered, is still listed when its origin/main version fails", async () => {
  const twice = (text: string) => text.replace("const DECLARED", "const SEEN = 1;\nconst SEEN = 2;\nconst DECLARED");
  const changes: Record<string, [string, string]> = {
    "an assertion removed": [MOUNT_BEFORE, MOUNT_GROWN.replace(" assert.equal(mounted()[0], \"a\");", "")],
    "an assertion loosened": [MOUNT_BEFORE, MOUNT_GROWN.replace("assert.equal(mounted()[0], \"a\")", "assert.ok(mounted()[0])")],
    "a const added": [MOUNT_BEFORE, MOUNT_GROWN.replace(MOUNTS, `const EXTRA = 1;\n${MOUNTS}`)],
    "a call added": [MOUNT_BEFORE, MOUNT_GROWN.replace(MOUNTS, `mounted();\n${MOUNTS}`)],
    "a recovered parse error on both sides": [twice(MOUNT_BEFORE), twice(MOUNT_GROWN)],
  };
  for (const [change, [before, after]] of Object.entries(changes)) {
    const { dir, base } = editedCheckout(before, after);
    try {
      const report = await weakeningReport(dir, base, { run: oldFails(before) });
      assert.ok(report.ran, JSON.stringify(report));
      assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title }) => ({ file, title })),
        [{ file: MOUNT_TEST, title: "7.1 · mounts each declared family" }], change);
    } finally {
      await removeTemp(dir);
    }
  }
  const { dir, base } = editedCheckout(MOUNT_BEFORE, MOUNT_GROWN);
  try {
    const report = await weakeningReport(dir, base, { run: oldFails(MOUNT_BEFORE) });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings, []);
  } finally {
    await removeTemp(dir);
  }
});

const moduleImport = (name: string): string => `import * as ${name} from "./${name}.mjs";`;
const declaring = (imports: readonly string[], declared: string): string => [...MOUNT_HEAD, ...imports.map(moduleImport), declared, MOUNTS].join("\n") + "\n";
const DOORS = "const DECLARED = { \"alpha.mjs\": alpha, \"gamma.mjs\": gamma };";
const DOORS_BEFORE = declaring(["alpha", "gamma"], DOORS);
const doorsGrown = (declared: string): readonly [string, string] => [DOORS_BEFORE, declaring(["alpha", "beta", "gamma"], declared)];
const inPlace = (before: string, after: string): readonly [string, string] => [declaring(["alpha"], before), declaring(["alpha", "beta"], after)];

async function listedOnEdit(changes: Readonly<Record<string, readonly [string, string]>>): Promise<Record<string, string[]>> {
  const listed: Record<string, string[]> = {};
  for (const [change, [before, after]] of Object.entries(changes)) {
    const { dir, base } = editedCheckout(before, after);
    try {
      const report = await weakeningReport(dir, base, { run: oldFails(before) });
      assert.ok(report.ran, JSON.stringify(report));
      listed[change] = [...report.weakenings.map(({ file, kind, test: title }) => `${kind} ${file} ${title}`), ...report.notRun.map(({ why }) => `not run: ${why}`)];
    } finally {
      await removeTemp(dir);
    }
  }
  return listed;
}

test("25.3 · a test file the change only grows by an import and an entry in a declared object literal, each entry it had kept unchanged and none overridden, is not listed, though its origin/main version fails on the change's code", async () => {
  const changes: Record<string, readonly [string, string]> = {
    "an entry gained in the middle": doorsGrown("const DECLARED = { \"alpha.mjs\": alpha, \"beta.mjs\": beta, \"gamma.mjs\": gamma };"),
    "a shorthand entry gained at the end of an exported let": inPlace("export let DECLARED = {\n  alpha,\n};", "export let DECLARED = {\n  alpha,\n  beta,\n};"),
    "a named entry gained before a kept spread": inPlace("const DECLARED = { ...alpha };", "const DECLARED = { beta, ...alpha };"),
  };
  assert.deepEqual(await listedOnEdit(changes), each(changes, []));
});

test("25.3 · a file whose object literal loses, changes, reorders or may override an entry it had, or that grows an object which is not a variable's declared literal, is still listed when its origin/main version fails", async () => {
  const changes: Record<string, readonly [string, string]> = {
    "an entry lost": doorsGrown("const DECLARED = { \"alpha.mjs\": alpha, \"beta.mjs\": beta };"),
    "an entry's value changed": doorsGrown("const DECLARED = { \"alpha.mjs\": alpha, \"beta.mjs\": beta, \"gamma.mjs\": beta };"),
    "entries reordered": doorsGrown("const DECLARED = { \"gamma.mjs\": gamma, \"beta.mjs\": beta, \"alpha.mjs\": alpha };"),
    "an added spread": doorsGrown("const DECLARED = { \"alpha.mjs\": alpha, \"gamma.mjs\": gamma, ...beta };"),
    "an added computed key": doorsGrown("const DECLARED = { \"alpha.mjs\": alpha, \"gamma.mjs\": gamma, [beta.name]: beta };"),
    "an added entry repeating a kept entry's key": doorsGrown("const DECLARED = { \"alpha.mjs\": alpha, \"gamma.mjs\": gamma, \"alpha.mjs\": beta };"),
    "a kept name repeated in quotes": inPlace("const DECLARED = { alpha };", "const DECLARED = { alpha, \"alpha\": beta };"),
    "a named entry gained after a kept spread": inPlace("const DECLARED = { ...alpha, own: alpha };", "const DECLARED = { ...alpha, own: alpha, beta };"),
    "a named entry gained after a kept computed key": inPlace("const DECLARED = { [alpha.name]: alpha, own: alpha };", "const DECLARED = { [alpha.name]: alpha, own: alpha, beta };"),
    "a call's argument gaining an entry": inPlace("const DECLARED = mounting({ alpha });", "const DECLARED = mounting({ alpha, beta });"),
    "an object inside the declared literal gaining an entry": inPlace("const DECLARED = { doors: { alpha } };", "const DECLARED = { doors: { alpha, beta } };"),
    "an object in a declared list gaining an entry": inPlace("const DECLARED = [{ alpha }];", "const DECLARED = [{ alpha, beta }];"),
  };
  assert.deepEqual(await listedOnEdit(changes), each(changes, [`fails-on-change ${MOUNT_TEST} 7.1 · mounts each declared family`]));
});

test("25.3 · a replay's failure is not listed when its confirming replay passes, times out, or the report's time runs out before it, and the last two say why", async () => {
  const after = MOUNT_BEFORE.replace("assert.equal(mounted()[0], \"a\")", "assert.ok(mounted()[0])");
  const { dir, base } = editedCheckout(MOUNT_BEFORE, after);
  const failed = { passed: false, ms: 1, failing: [`${MOUNT_TEST}:5:1 7.1 · mounts each declared family`] };
  const runs = (old: { passed: boolean; ms: number; failing?: string[]; timedOut?: boolean }[]) => {
    let replay = 0;
    return async (root: string, tests: readonly string[]) => readFileSync(join(root, tests[0]!), "utf8") === MOUNT_BEFORE
      ? old[Math.min(replay++, old.length - 1)]!
      : { passed: true, ms: 1, failing: [] };
  };
  try {
    const passes = await weakeningReport(dir, base, { run: runs([failed, { passed: true, ms: 1, failing: [] }]) });
    assert.ok(passes.ran, JSON.stringify(passes));
    assert.deepEqual(passes.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(passes.notRun, []);

    const timesOut = await weakeningReport(dir, base, { run: runs([failed, { passed: false, ms: 1, timedOut: true }]) });
    assert.ok(timesOut.ran, JSON.stringify(timesOut));
    assert.deepEqual(timesOut.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(timesOut.notRun.map(({ file }) => file), [MOUNT_TEST]);
    assert.match(timesOut.notRun[0]!.why, /the run confirming the failure timed out/);

    let clock = 0;
    const slow = runs([failed]);
    const late = await weakeningReport(dir, base, { deadline: 1500, now: () => clock, run: async (root, tests) => { clock += 1000; return slow(root, tests); } });
    assert.ok(late.ran, JSON.stringify(late));
    assert.equal(late.replayed, 1);
    assert.deepEqual(late.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(late.notRun.map(({ file }) => file), [MOUNT_TEST]);
    assert.match(late.notRun[0]!.why, /the report's time ran out before the failure was confirmed/);
  } finally {
    await removeTemp(dir);
  }
});

type Result = Awaited<ReturnType<TestRun>>;
const CUT: Result = { passed: false, ms: 1, timedOut: true };
const PASSES: Result = { passed: true, ms: 1, failing: [], passing: [] };
const MOUNT_FAILS: Result = { passed: false, ms: 1, failing: [`${MOUNT_TEST}:5:1 7.1 · mounts each declared family`] };
const MOUNT_LOOSE = MOUNT_BEFORE.replace("assert.equal(mounted()[0], \"a\")", "assert.ok(mounted()[0])");

function timedRun(olds: Record<string, string>, own: (file: string) => Result, old: (file: string, replay: number) => Result, clock?: { now: number }) {
  const log: { file: string; version: "old" | "own"; names: readonly string[] | undefined; limit: number }[] = [];
  const replays: Record<string, number> = {};
  const run: TestRun = async (root, tests, limit, _env, given) => {
    const file = tests[0]!;
    const version = readFileSync(join(root, file), "utf8") === olds[file] ? "old" : "own";
    log.push({ file, version, names: given?.names === undefined ? undefined : [...given.names].sort(), limit });
    const result = version === "old" ? old(file, replays[file] = (replays[file] ?? -1) + 1) : own(file);
    if (clock !== undefined) clock.now += result.ms;
    return result;
  };
  return { run, log };
}

test("25.19 · an edited test file is run in the change's version first, then replayed in its origin/main version and again to confirm it, each cut at three times the first run's time and never under 30 s, and an origin/main version cut short twice is listed as failing on the change naming the tests it replayed", async () => {
  const { dir, base } = editedCheckout(MOUNT_BEFORE, MOUNT_LOOSE);
  try {
    const cutTwice = timedRun({ [MOUNT_TEST]: MOUNT_BEFORE }, () => ({ ...PASSES, ms: 10_000 }), () => CUT);
    const report = await weakeningReport(dir, base, { run: cutTwice.run, now: () => 0, deadline: 3_600_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(cutTwice.log.map(({ version, names, limit }) => ({ version, names, limit: version === "own" ? undefined : limit })), [
      { version: "own", names: ["7.1 · mounts each declared family"], limit: undefined },
      { version: "old", names: ["7.1 · mounts each declared family"], limit: 30_000 },
      { version: "old", names: ["7.1 · mounts each declared family"], limit: 30_000 },
    ]);
    const failing = report.weakenings.filter(({ kind }) => kind === "fails-on-change");
    assert.deepEqual(failing.map(({ file, test: title }) => ({ file, title })), [{ file: MOUNT_TEST, title: "7.1 · mounts each declared family" }]);
    assert.match(failing[0]!.what, /"7\.1 · mounts each declared family"/);
    assert.deepEqual(report.notRun, []);

    for (const [ownMs, limit] of [[4_000, 30_000], [20_000, 60_000], [100_000, 300_000]] as const) {
      const timed = timedRun({ [MOUNT_TEST]: MOUNT_BEFORE }, () => ({ ...PASSES, ms: ownMs }), () => CUT);
      await weakeningReport(dir, base, { run: timed.run, now: () => 0, deadline: 3_600_000 });
      assert.deepEqual(timed.log.filter(({ version }) => version === "old").map((one) => one.limit), [limit, limit], `an own version taking ${ownMs} ms`);
    }
  } finally {
    await removeTemp(dir);
  }
});

test("25.19 · an origin/main version cut short once and passing on its second replay is judged by it, not named not run, and an own version cut short leaves the file not run with why, its origin/main version never replayed", async () => {
  const { dir, base } = editedCheckout(MOUNT_BEFORE, MOUNT_LOOSE);
  try {
    const once = timedRun({ [MOUNT_TEST]: MOUNT_BEFORE }, () => ({ ...PASSES, ms: 10_000 }), (_file, replay) => replay === 0 ? CUT : PASSES);
    const second = await weakeningReport(dir, base, { run: once.run, now: () => 0, deadline: 3_600_000 });
    assert.ok(second.ran, JSON.stringify(second));
    assert.deepEqual(second.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(second.notRun, []);
    assert.deepEqual(once.log.map(({ version }) => version), ["own", "old", "old"]);

    const ownCut = timedRun({ [MOUNT_TEST]: MOUNT_BEFORE }, () => CUT, () => MOUNT_FAILS);
    const cut = await weakeningReport(dir, base, { run: ownCut.run, now: () => 0, deadline: 3_600_000 });
    assert.ok(cut.ran, JSON.stringify(cut));
    assert.deepEqual(cut.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(cut.notRun, [{ file: MOUNT_TEST, why: "its own version's run timed out" }]);
    assert.deepEqual(ownCut.log.map(({ version }) => version), ["own"]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.19 · a file begun near the end of the report's three minutes is not cut short by them: a 135 s own version begun at 2:50 is replayed and judged within 405 s, never named not run", async () => {
  const { dir, base } = checkout();
  try {
    const clock = { now: 0 };
    const moved = "packages/demo/src/moved.test.mjs";
    const timed = timedRun({ [FILE]: GRADE_TEST, [moved]: OTHER_TEST }, (file) => ({ ...PASSES, ms: file === FILE ? 85_000 : 135_000 }), (file) => ({ ...PASSES, ms: file === FILE ? 85_000 : 1 }), clock);
    const report = await weakeningReport(dir, base, { run: timed.run, now: () => clock.now, deadline: 20 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.notRun, []);
    assert.equal(report.replayed, 2);
    assert.deepEqual(timed.log.filter(({ file }) => file === moved).map(({ version, limit }) => ({ version, limit: version === "old" ? limit : undefined })), [
      { version: "own", limit: undefined },
      { version: "old", limit: 405_000 },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.20 · each run the replay makes of an edited test file, its own version, its origin/main version and the one confirming a failure, is given a root of its own holding nothing an earlier run wrote, so a test writing a fixed path is not listed as failing on the change", async () => {
  const { dir, base } = editedCheckout(MOUNT_BEFORE, MOUNT_LOOSE);
  const roots: string[] = [];
  const run: TestRun = async (root) => {
    roots.push(root);
    const out = join(root, ".evidence-builds", "out");
    if (existsSync(out)) return MOUNT_FAILS;
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, "built");
    return PASSES;
  };
  try {
    const report = await weakeningReport(dir, base, { run, now: () => 0, deadline: 3_600_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.ok(roots.length >= 2, String(roots.length));
    assert.equal(new Set(roots).size, roots.length);
  } finally {
    await removeTemp(dir);
  }
});

async function plan(library: Library): Promise<string> {
  const story = await library.addStory({ title: "Grades" });
  const capability = await library.addCapability({ title: "1 · Grading", story: story.id });
  const arc = await workRecords(library).createArc({ title: "Grade", intent: "Grade numbers", endState: "Numbers graded", stories: [story.id] });
  return (await workRecords(library).addIncrement({ arc: arc.id, title: "Grade", objective: "Grade numbers", body: "Grade numbers.", capabilities: [capability.id] })).id;
}

type Act = (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<{ text: string; data: Record<string, unknown> }>;

function tools(): Record<string, Act> {
  const found: Record<string, Act> = {};
  qualityTools().registerTools!((name, _description, _input, act) => { found[name] = act as never; });
  return found;
}

test("25.4 · the brief read from a change's worktree carries its weakened-test report, and taking its return records each weakening as a hit standing until answered, not recorded again by the next review", async () => {
  const { dir } = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: dir }, call);
      assert.match(brief.text, /Weakened-test report: 3 weakenings in the change's tests/);
      const clean: ReviewReturn = { review: 1, checks: [], contracts: [] };
      const taken = await tools().quality_take!({ increment, return: clean, worktree: dir }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; file: string; foundBy: string }[] }).hits.filter(({ check }) => check === TEST_WEAKENING);
      assert.equal(hits.length, 3);
      assert.ok(hits.every(({ file, foundBy }) => file === FILE && foundBy === "weakening"), JSON.stringify(hits));
      const standing = await (await openReviews(storytree)).standing(library.name, increment);
      assert.equal(standing.filter(({ check }) => check === TEST_WEAKENING).length, 3);

      await tools().quality_brief!({ increment, worktree: dir }, call);
      const again = await tools().quality_take!({ increment, return: { ...clean, review: 2 }, worktree: dir }, call);
      assert.deepEqual((again.data["taken"] as { hits: { check: string }[] }).hits.filter(({ check }) => check === TEST_WEAKENING), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("25.4 · the brief's weakened-test report runs on each outside checkout it reads too, its weakenings recorded as hits naming that checkout", async () => {
  const own = branchCheckout();
  const { dir: other } = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: own, also: [other] }, call);
      assert.match(brief.text, new RegExp(`Weakened-test report on the checkout ${other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: 3 weakenings`));
      assert.ok(!brief.text.includes("Weakened-test report:"), brief.text);
      const taken = await tools().quality_take!({ increment, return: { review: 1, checks: [], contracts: [] }, worktree: own, also: [other] }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; found: string }[] }).hits.filter(({ check }) => check === TEST_WEAKENING);
      assert.equal(hits.length, 3);
      assert.ok(hits.every(({ found }) => found.includes(`in the checkout ${other}`)), hits.map(({ found }) => found).join("\n"));
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("25.4 · a weakening rejected and accepted is not recorded again when a later review reads the same change as an outside checkout, and a new weakening in the same file is", async () => {
  const { dir } = checkout();
  const own = branchCheckout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      await tools().quality_brief!({ increment, worktree: dir }, call);
      const taken = await tools().quality_take!({ increment, return: { review: 1, checks: [], contracts: [] }, worktree: dir }, call);
      const weakened = (taken.data["taken"] as { hits: { id: number; check: string }[] }).hits.filter(({ check }) => check === TEST_WEAKENING);
      assert.equal(weakened.length, 3);
      const ledger = await openLedger(storytree);
      for (const { id } of weakened) await ledger.answer(library.name, id, { answer: "rejected", reason: "the threshold moved on purpose" });

      const loosened = readFileSync(join(dir, FILE), "utf8").replace("assert.equal(grade(10), \"small\")", "assert.ok(grade(10))");
      write(dir, { [FILE]: loosened });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "loosen"], { cwd: dir });

      await tools().quality_brief!({ increment, worktree: own, also: [dir] }, call);
      const rejections = weakened.map(({ id }) => ({ hit: id, accepted: true, why: "the reason holds on the diff" }));
      const again = await tools().quality_take!({ increment, return: { review: 2, checks: [], contracts: [], rejections }, worktree: own, also: [dir] }, call);
      const recorded = (again.data["taken"] as { hits: { check: string; found: string }[] }).hits.filter(({ check }) => check === TEST_WEAKENING);
      assert.equal(recorded.length, 1, recorded.map(({ found }) => found).join("\n"));
      assert.ok(recorded[0]!.found.startsWith(`test weakened (loosened) in the checkout ${dir}: `), recorded[0]!.found);
    });
  } finally {
    await removeTemp(dir);
    await removeTemp(own);
  }
});

test("15.34 · a test slice's brief read from the change's worktree carries the weakened-test and mutation reports, and a code slice's carries neither", async () => {
  const { dir } = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const tested = await tools().quality_brief!({ increment, worktree: dir, slice: "test" }, call);
      assert.match(tested.text, /Weakened-test report: 3 weakenings in the change's tests/);
      const mutation = tested.data["mutation"] as { ran: boolean; planted?: number; caught?: number; survivors?: unknown[]; edited?: { test: string }[] } | undefined;
      assert.deepEqual([mutation?.ran, mutation?.planted, mutation?.caught, mutation?.survivors, mutation?.edited?.map(({ test }) => test)], [true, 1, 1, [], [FILE]], JSON.stringify(mutation));
      const coded = await tools().quality_brief!({ increment, worktree: dir, slice: "code" }, call);
      assert.doesNotMatch(coded.text, /Weakened-test report/);
      assert.equal(coded.data["mutation"], undefined, "the code slice's brief carries no mutation report");
    });
  } finally {
    await removeTemp(dir);
  }
});

const PLAN = "plugins/demo/plan.json";
const PLANNED_TEST = "plugins/demo/src/grade.test.mjs";
const LOOSE_TEST = "packages/loose/src/loose.test.mjs";
const contract = (title: string, description = "As it was.") => ({ title, description, proof: { by: "test-criterion", reason: "A test can read it." } });
const PLANNED_BEFORE = [
  "import assert from \"node:assert/strict\";",
  "import { describe, test } from \"node:test\";",
  "test(\"1.1 · grades big\", () => { assert.equal(big(), 1); assert.equal(big2(), 2); });",
  "test(\"1.2 · grades small\", () => { assert.equal(small(), 1); assert.equal(tiny(), 2); assert.equal(kept(), 3); });",
  "describe(\"1.2 · grades in a suite\", () => { test(\"keeps the order\", () => { assert.equal(order(), \"a,b\"); assert.equal(first(), \"a\"); }); });",
  "test(\"1.3 · grades a ten\", () => { assert.equal(ten(), \"small\"); });",
  "test(\"1.4 · grades zero\", () => { assert.equal(zero(), 0); assert.equal(none(), 0); });",
  "test(\"grades none\", () => { assert.equal(nil(), null); assert.equal(nul(), null); });",
].join("\n") + "\n";
const PLANNED_AFTER = PLANNED_BEFORE
  .replace(" assert.equal(big2(), 2);", "")
  .replace(" assert.equal(small(), 1); assert.equal(tiny(), 2);", "")
  .replace(" assert.equal(first(), \"a\");", "")
  .replace("test(\"1.3 · grades a ten\", () => { assert.equal(ten(), \"small\"); });\n", "")
  .replace(" assert.equal(none(), 0);", "")
  .replace(" assert.equal(nul(), null);", "");
const LOOSE_BEFORE = "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\ntest(\"1.2 · elsewhere\", () => { assert.equal(a(), 1); assert.equal(b(), 2); });\n";

function plannedCheckout(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-planned-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const planOf = (contracts: unknown[]) => JSON.stringify({ story: { title: "Demo", description: "Grades." }, capabilities: [{ title: "1 · Grading", description: "Grades numbers.", proposed: false, contracts }] }, null, 2) + "\n";
  git("init", "-q");
  write(dir, {
    "plugins/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
    "packages/loose/package.json": JSON.stringify({ name: "@t/loose", type: "module" }),
    [PLAN]: planOf([contract("1.1 · grades big"), contract("1.2 · grades small"), contract("1.3 · grades a ten"), contract("1.4 · grades zero")]),
    [PLANNED_TEST]: PLANNED_BEFORE,
    [LOOSE_TEST]: LOOSE_BEFORE,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, {
    [PLAN]: planOf([contract("1.1 · grades big"), contract("1.2 · grades small", "Now graded another way."), contract("1.4 · grades zero")]),
    [PLANNED_TEST]: PLANNED_AFTER,
    [LOOSE_TEST]: LOOSE_BEFORE.replace(" assert.equal(b(), 2);", ""),
  });
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

const occurrences = (text: string, part: string): number => text.split(part).length - 1;
const listed = (weakenings: readonly { file: string; kind: string; test: string }[]) =>
  weakenings.map(({ file, kind, test: title }) => ({ file, kind, test: title })).sort((a, b) => `${a.file} ${a.test}`.localeCompare(`${b.file} ${b.test}`));

test("25.5 · the weakenings of tests numbered under a contract the change amends or retires in its plan.json are listed as one weakening per contract, naming the contract, the plan and each test weakened under it once; a weakening under an unamended contract, an unnumbered test or a file with no plan above it is listed as before", async () => {
  const { dir, base } = plannedCheckout();
  try {
    const report = await weakeningReport(dir, base, { run: async () => ({ passed: true, ms: 1, failing: [] }) });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(listed(report.weakenings), [
      { file: LOOSE_TEST, kind: "removed", test: "1.2 · elsewhere" },
      { file: PLAN, kind: "amended", test: "1.2" },
      { file: PLAN, kind: "amended", test: "1.3" },
      { file: PLANNED_TEST, kind: "removed", test: "1.1 · grades big" },
      { file: PLANNED_TEST, kind: "removed", test: "1.4 · grades zero" },
      { file: PLANNED_TEST, kind: "removed", test: "grades none" },
    ]);
    const of = (file: string, title: string) => report.weakenings.find((one) => one.file === file && one.test === title)!.what;
    assert.equal(of(PLANNED_TEST, "1.1 · grades big"), "`assert.equal(big2(), 2)` is gone, and no assertion on `big2()` replaces it");
    assert.equal(of(PLANNED_TEST, "1.4 · grades zero"), "`assert.equal(none(), 0)` is gone, and no assertion on `none()` replaces it");
    assert.equal(of(PLANNED_TEST, "grades none"), "`assert.equal(nul(), null)` is gone, and no assertion on `nul()` replaces it");
    assert.equal(of(LOOSE_TEST, "1.2 · elsewhere"), "`assert.equal(b(), 2)` is gone, and no assertion on `b()` replaces it");

    const amended = of(PLAN, "1.2");
    assert.match(amended, /1\.2/);
    assert.match(amended, /amended/);
    assert.doesNotMatch(amended, /retired/);
    assert.ok(amended.includes(PLAN), amended);
    assert.equal(occurrences(amended, "1.2 · grades small"), 1, amended);
    assert.equal(occurrences(amended, "keeps the order"), 1, amended);
    for (const other of ["1.2 · elsewhere", "1.1 · grades big", "1.4 · grades zero", "grades none"]) assert.ok(!amended.includes(other), amended);

    const retired = of(PLAN, "1.3");
    assert.match(retired, /1\.3/);
    assert.match(retired, /retired/);
    assert.ok(retired.includes(PLAN), retired);
    assert.equal(occurrences(retired, "1.3 · grades a ten"), 1, retired);
    assert.equal(amended, `contract 1.2 is amended in ${PLAN}, and the change weakens the tests under it: "1.2 · grades small" (\`assert.equal(small(), 1)\` is gone, and no assertion on \`small()\` replaces it; \`assert.equal(tiny(), 2)\` is gone, and no assertion on \`tiny()\` replaces it), "keeps the order" (\`assert.equal(first(), "a")\` is gone, and no assertion on \`first()\` replaces it)`);
    assert.equal(retired, `contract 1.3 is retired from ${PLAN}, and the change weakens the tests under it: "1.3 · grades a ten" (is deleted: contract 1.3 has 0 numbered tests, 1 before)`);
  } finally {
    await removeTemp(dir);
  }
});

test("25.5 · a test file whose origin/main version fails on the change's code only in tests under an amended contract folds into that contract's one weakening, and one failing under an unamended contract too is listed as before", async () => {
  const { dir, base } = plannedCheckout();
  const small = `${PLANNED_TEST}:4:1 1.2 · grades small`;
  const big = `${PLANNED_TEST}:3:1 1.1 · grades big`;
  const failingOld = (failing: string[]) => async (root: string, tests: readonly string[]) => {
    const fails = tests[0] === PLANNED_TEST && readFileSync(join(root, tests[0]), "utf8") === PLANNED_BEFORE ? failing : [];
    return { passed: fails.length === 0, ms: 1, failing: fails };
  };
  try {
    const folded = await weakeningReport(dir, base, { run: failingOld([small]) });
    assert.ok(folded.ran, JSON.stringify(folded));
    assert.deepEqual(folded.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(folded.weakenings.filter(({ kind }) => kind === "amended").map(({ test: title }) => title).sort(), ["1.2", "1.3"]);
    const amended = folded.weakenings.find(({ kind, test: title }) => kind === "amended" && title === "1.2")!.what;
    assert.equal(occurrences(amended, "1.2 · grades small"), 1, amended);
    assert.ok(amended.includes('"1.2 · grades small" (`assert.equal(small(), 1)` is gone, and no assertion on `small()` replaces it; '), amended);
    assert.ok(amended.includes("its origin/main version fails on the change's code), \"keeps the order\" ("), amended);
    assert.equal(occurrences(amended, "its origin/main version fails on the change's code"), 1, amended);

    const kept = await weakeningReport(dir, base, { run: failingOld([small, big]) });
    assert.ok(kept.ran, JSON.stringify(kept));
    const failing = kept.weakenings.filter(({ kind }) => kind === "fails-on-change");
    assert.deepEqual(failing.map(({ file, test: title }) => ({ file, title })), [{ file: PLANNED_TEST, title: "1.2 · grades small" }]);
    assert.equal(failing[0]!.what, `${PLANNED_TEST}'s origin/main version fails on the change's code: "1.2 · grades small", "1.1 · grades big", so the change alters what it protected`);
  } finally {
    await removeTemp(dir);
  }
});

const REWORDED_TEST = "plugins/demo/src/room.test.mjs";
const REWORD_HEAD = ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";"];
const SLOT = "assert.ok(/waiting for a slot \\(2 engines running\\)/.test(line))";
const ROOM = "assert.ok(/waiting for room \\(2 engines running\\)/.test(line))";
const SLOT_SHOWN = SLOT.replace("(line)", "(shown)");
const ROOM_SHOWN = ROOM.replace("(line)", "(shown)");
const REWORDED_BEFORE = [
  ...REWORD_HEAD,
  `test("26.1 · reports the wait", () => { ${SLOT}; assert.equal(carol.id, 1); });`,
  `test("1.24 · shows the wait", () => { ${SLOT_SHOWN}; assert.equal(waiting.settled, false); });`,
  "test(\"1.25 · counts the rest\", () => { assert.equal(alpha.size, 1); assert.equal(bravo.count, 2); assert.equal(removed(), 3); });",
  "test(\"1.27 · counts the done\", () => { assert.equal(waiting.done, true); });",
].join("\n") + "\n";
const REWORDED_AFTER = [
  ...REWORD_HEAD,
  `test("26.1 · reports the wait", () => { ${ROOM}; assert.equal(dave.id, 1); });`,
  `test("1.24 · shows the wait", () => { ${ROOM_SHOWN}; assert.equal(growing.settled, false); });`,
  "test(\"1.25 · counts the rest\", () => { assert.equal(beta.size, 1); assert.equal(bravo.count, 2); });",
  "test(\"1.27 · counts the done\", () => { assert.equal(unknown.done, true); });",
].join("\n") + "\n";

function rewordedCheckout(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-reworded-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const planOf = (first: unknown) => JSON.stringify({ story: { title: "Demo", description: "Waits." }, capabilities: [{ title: "1 · Waiting", description: "Waits for engines.", proposed: false, contracts: [first, contract("1.24 · shows the wait"), contract("1.25 · counts the rest"), contract("1.27 · counts the done")] }] }, null, 2) + "\n";
  git("init", "-q");
  write(dir, {
    "plugins/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
    [PLAN]: planOf(contract("26.1 · reports the wait", "Shows the waiting for a slot line while a run waits for an engine.")),
    [REWORDED_TEST]: REWORDED_BEFORE,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, {
    [PLAN]: planOf(contract("26.1 · reports the wait", "Shows the growing line, waiting for room, while a run waits for an engine.")),
    [REWORDED_TEST]: REWORDED_AFTER,
  });
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

test("25.17 · an assertion reworded under an amended contract, or under a kept one whose words the amendment changed (the words it lost in the old text, those it gained in the new), folds into the amendment's one weakening as reworded to its replacement", async () => {
  const { dir, base } = rewordedCheckout();
  try {
    const report = await weakeningReport(dir, base, { run: async () => ({ passed: true, ms: 1, failing: [] }) });
    assert.ok(report.ran, JSON.stringify(report));
    const amended = report.weakenings.filter(({ kind }) => kind === "amended");
    assert.deepEqual(amended.map(({ file, test: title }) => ({ file, title })), [{ file: PLAN, title: "26.1" }]);
    assert.equal(amended[0]!.what, `contract 26.1 is amended in ${PLAN}, and the change weakens the tests under it: "26.1 · reports the wait" (\`${SLOT}\` is reworded to \`${ROOM}\`; \`assert.equal(carol.id, 1)\` is reworded to \`assert.equal(dave.id, 1)\`), "1.24 · shows the wait" (\`${SLOT_SHOWN}\` is reworded to \`${ROOM_SHOWN}\`; \`assert.equal(waiting.settled, false)\` is reworded to \`assert.equal(growing.settled, false)\`)`);
    assert.deepEqual(report.weakenings.filter(({ file, test: title }) => file === REWORDED_TEST && (title.startsWith("26.1") || title.startsWith("1.24"))), []);
  } finally {
    await removeTemp(dir);
  }
});

test("25.17 · an assertion removed outright from a kept contract's test stays its own removed weakening, and a rewording whose words no amended contract changed stays its own, reading reworded to its replacement", async () => {
  const { dir, base } = rewordedCheckout();
  try {
    const report = await weakeningReport(dir, base, { run: async () => ({ passed: true, ms: 1, failing: [] }) });
    assert.ok(report.ran, JSON.stringify(report));
    const own = report.weakenings.filter(({ file }) => file === REWORDED_TEST).map(({ kind, test: title, what }) => ({ kind, title, what }))
      .sort((a, b) => `${a.title} ${a.what}`.localeCompare(`${b.title} ${b.what}`));
    assert.deepEqual(own, [
      { kind: "removed", title: "1.25 · counts the rest", what: "`assert.equal(alpha.size, 1)` is reworded to `assert.equal(beta.size, 1)`" },
      { kind: "removed", title: "1.25 · counts the rest", what: "`assert.equal(removed(), 3)` is gone, and no assertion on `removed()` replaces it" },
      { kind: "removed", title: "1.27 · counts the done", what: "`assert.equal(waiting.done, true)` is reworded to `assert.equal(unknown.done, true)`" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

const PREP_WAKE = "packages/cli/src/prep-wake.test.ts";
const PREP_WAKE_TITLE = "18.5 · the voice listener runs `schedule prep-wake <ids> --held <why>` and is not refused";
const prepWake = (lines: string[]): string => [`test(${JSON.stringify(PREP_WAKE_TITLE)}, async () => {`, ...lines.map((line) => `  ${line}`), "});"].join("\n") + "\n";
const PREP_WAKE_BEFORE = prepWake([
  "assert.ok(woke.text.includes(\"voice run 7 holds the box\"), woke.text);",
  "const asked = await argv();",
  "const unit = (JSON.parse(await readFile(path.join(dir, `${run}.questions.json`), \"utf8\")) as { unit?: string }).unit;",
  "assert.match(unit ?? \"\", new RegExp(`^question-${run}-[0-9a-f]{8}$`));",
  "assert.deepEqual(asked.slice(0, 3), [\"--user\", \"--collect\", `--unit=${unit}`]);",
  "assert.ok(asked.at(-1)!.includes(path.join(dir, `${run}.brief.md`)), \"the script hands the lane the run's brief\");",
  "const brief = await readFile(path.join(dir, `${run}.brief.md`), \"utf8\");",
  "for (const id of ids) assert.ok(brief.includes(id), `the brief names ${id}`);",
]);
const PREP_WAKE_AFTER = prepWake([
  "const blocks = (await argv()).reduce<string[][]>((all, line) => { if (line === \"--user\") all.push([]); all.at(-1)!.push(line); return all; }, []);",
  "for (const [at, run] of runs.entries()) {",
  "  const journal = JSON.parse(await readFile(path.join(dir, `${run}.questions.json`), \"utf8\")) as { unit?: string; questions?: string[] };",
  "  assert.match(journal.unit ?? \"\", new RegExp(`^question-${run}-[0-9a-f]{8}$`));",
  "  assert.deepEqual(blocks[at]!.slice(0, 3), [\"--user\", \"--collect\", `--unit=${journal.unit}`], \"its own unit, in the order the attempts started\");",
  "  assert.ok(blocks[at]!.at(-1)!.includes(path.join(dir, `${run}.brief.md`)), \"the script hands the lane the run's brief\");",
  "  const brief = await readFile(path.join(dir, `${run}.brief.md`), \"utf8\");",
  "  assert.ok(brief.includes(ids[at]!), `the brief names ${ids[at]}`);",
  "}",
]);
const PREP_WAKE_AMENDMENT: Amendment = { plan: "packages/session-management/package.json", folder: "packages/session-management", contract: "18.5", retired: false, line: 1, record: "contract_82b24867e6fa", dependents: ["packages/cli"] };
const prepWakeFolded = (amendment: Amendment = PREP_WAKE_AMENDMENT) => foldAmended(scanWeakenings({ [PREP_WAKE]: PREP_WAKE_BEFORE }, { [PREP_WAKE]: PREP_WAKE_AFTER }), [amendment], new Map());

test("25.18 · the four checks a test under a library-amended contract moves into a loop reading through a value, in another package than the amended story's, fold into that contract's one amended weakening, each as re-pinned to its replacement and none listed as removed", () => {
  const folded = prepWakeFolded();
  const amended = folded.filter(({ kind }) => kind === "amended");
  assert.deepEqual(amended.map(({ file, test: title, contract }) => ({ file, title, contract })), [{ file: "packages/session-management/package.json", title: "18.5", contract: "18.5" }], JSON.stringify(folded));
  const pairs: [string, string][] = [
    ["assert.match(unit ?? \"\", new RegExp(`^question-${run}-[0-9a-f]{8}$`))", "assert.match(journal.unit ?? \"\", new RegExp(`^question-${run}-[0-9a-f]{8}$`))"],
    ["assert.deepEqual(asked.slice(0, 3), [\"--user\", \"--collect\", `--unit=${unit}`])", "assert.deepEqual(blocks[at]!.slice(0, 3), [\"--user\", \"--collect\", `--unit=${journal.unit}`], \"its own unit, in the order the attempts started\")"],
    ["assert.ok(asked.at(-1)!.includes(path.join(dir, `${run}.brief.md`)), \"the script hands the lane the run's brief\")", "assert.ok(blocks[at]!.at(-1)!.includes(path.join(dir, `${run}.brief.md`)), \"the script hands the lane the run's brief\")"],
    ["assert.ok(brief.includes(id), `the brief names ${id}`)", "assert.ok(brief.includes(ids[at]!), `the brief names ${ids[at]}`)"],
  ];
  for (const [old, now] of pairs) assert.ok(amended[0]!.what.includes(`\`${old}\` is re-pinned to \`${now}\``), `${old}: ${amended[0]!.what}`);
  assert.equal(occurrences(amended[0]!.what, `"${PREP_WAKE_TITLE}"`), 1, amended[0]!.what);
  for (const { what } of folded.filter(({ kind }) => kind === "removed")) assert.doesNotMatch(what, /unit \?\?|asked\.|brief\.includes\(id\)/);
});

test("25.18 · an assertion removed outright from that test, which nothing re-pins, stays its own removed weakening beside the folded ones", () => {
  const own = prepWakeFolded().filter(({ file }) => file === PREP_WAKE).map(({ kind, test: title, what }) => ({ kind, title, what }));
  assert.deepEqual(own, [{ kind: "removed", title: PREP_WAKE_TITLE, what: "`assert.ok(woke.text.includes(\"voice run 7 holds the box\"), woke.text)` is gone, and no assertion on `woke.text.includes(\"voice run 7 holds the box\")` replaces it" }]);
});

test("25.18 · the same four re-pinned checks in a package that does not depend on the amended story's package fold into no amended weakening and are each listed as their own removed weakening", () => {
  const folded = prepWakeFolded({ ...PREP_WAKE_AMENDMENT, dependents: ["packages/other"] });
  assert.deepEqual(folded.filter(({ kind }) => kind === "amended"), [], JSON.stringify(folded));
  const gone = folded.filter(({ kind, file }) => kind === "removed" && file === PREP_WAKE).map(({ what }) => what);
  for (const old of ["assert.match(unit ?? \"\", new RegExp(`^question-${run}-[0-9a-f]{8}$`))", "assert.deepEqual(asked.slice(0, 3), [\"--user\", \"--collect\", `--unit=${unit}`])", "assert.ok(asked.at(-1)!.includes(path.join(dir, `${run}.brief.md`)), \"the script hands the lane the run's brief\")", "assert.ok(brief.includes(id), `the brief names ${id}`)"]) {
    assert.equal(gone.filter((what) => what.includes(`\`${old}\``)).length, 1, `${old}: ${JSON.stringify(gone)}`);
  }
  assert.deepEqual(prepWakeFolded({ ...PREP_WAKE_AMENDMENT, dependents: [] }).filter(({ kind }) => kind === "amended"), []);
});

const DELETED_TEST = "plugins/demo/src/risk.test.mjs";
const DELETED_MODULE = "plugins/demo/src/risk.mjs";
const deletedHead = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { risk } from \"./risk.mjs\";",
];

function deletedCheckout(tests: string[]): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-deleted-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const planOf = (contracts: unknown[]) => JSON.stringify({ story: { title: "Demo", description: "Risk." }, capabilities: [{ title: "1 · Risk", description: "Rates risk.", proposed: false, contracts }] }, null, 2) + "\n";
  git("init", "-q");
  write(dir, {
    "plugins/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
    [PLAN]: planOf([contract("1.1 · rates low"), contract("1.2 · rates high"), contract("1.3 · rates none")]),
    [DELETED_MODULE]: "export const risk = (n) => n;\n",
    [DELETED_TEST]: [...deletedHead, ...tests].join("\n") + "\n",
  });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, { [PLAN]: planOf([contract("1.2 · rates high", "Now rated another way."), contract("1.3 · rates none")]) });
  rmSync(join(dir, DELETED_TEST));
  rmSync(join(dir, DELETED_MODULE));
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

const under = (number: string, title: string) => `test("${number} · ${title}", () => { assert.equal(risk(1), 1); });`;

const wholeFileFailure = async (root: string, tests: readonly string[]) => {
  const loads = existsSync(join(root, "plugins/demo/src/risk.mjs")) || !readFileSync(join(root, tests[0]!), "utf8").includes("./risk.mjs");
  return { passed: loads, ms: 1, failing: [] as string[] };
};

test("25.14 · a deleted test file whose origin/main version fails its replay as a whole, naming no test, folds into the amendment when every test it holds is under a contract the change amends or retires, each named once", async () => {
  const folded = deletedCheckout([under("1.1", "rates low"), under("1.1", "rates very low"), under("1.2", "rates high")]);
  try {
    const report = await weakeningReport(folded.dir, folded.base, { run: wholeFileFailure });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(report.weakenings.map(({ file, kind, test: title }) => ({ file, kind, title })), [{ file: PLAN, kind: "amended", title: "1.1" }, { file: PLAN, kind: "amended", title: "1.2" }]);
    const of = (contractNumber: string) => report.weakenings.find(({ test: title }) => title === contractNumber)!.what;
    assert.match(of("1.1"), /is retired from/);
    assert.equal(occurrences(of("1.1"), "1.1 · rates low"), 1, of("1.1"));
    assert.equal(occurrences(of("1.1"), "1.1 · rates very low"), 1, of("1.1"));
    assert.match(of("1.2"), /is amended in/);
    assert.equal(occurrences(of("1.2"), "1.2 · rates high"), 1, of("1.2"));
    assert.equal(of("1.1"), `contract 1.1 is retired from ${PLAN}, and the change weakens the tests under it: "1.1 · rates low" (its origin/main version fails on the change's code), "1.1 · rates very low" (its origin/main version fails on the change's code)`);
    assert.equal(of("1.2"), `contract 1.2 is amended in ${PLAN}, and the change weakens the tests under it: "1.2 · rates high" (its origin/main version fails on the change's code)`);
  } finally {
    await removeTemp(folded.dir);
  }
});

test("25.14 · a deleted test file whose origin/main version fails its replay as a whole, naming no test, is still listed as fails-on-change when it also holds a test under a kept contract or under none", async () => {
  for (const other of [under("1.3", "rates none"), "test(\"rates anything\", () => { assert.equal(risk(1), 1); });"]) {
    const { dir, base } = deletedCheckout([under("1.1", "rates low"), other]);
    try {
      const report = await weakeningReport(dir, base, { run: wholeFileFailure });
      assert.ok(report.ran, JSON.stringify(report));
      const failing = report.weakenings.filter(({ kind }) => kind === "fails-on-change");
      assert.deepEqual(failing.map(({ file, what }) => ({ file, what })), [{ file: DELETED_TEST, what: `${DELETED_TEST}'s origin/main version fails on the change's code, so the change alters what it protected` }], other);
    } finally {
      await removeTemp(dir);
    }
  }
});

const MOVED_FROM = "packages/librarian";
const MOVED_TO = "packages/knowledge-librarian";
const KEPT_TEST = "src/links.test.mjs";
const WEAK_TEST = "src/rounds.test.mjs";
const KEPT_BEFORE = [...MOUNT_HEAD, "const DECLARED = [\"a\", \"b\"];", MOUNTS].join("\n") + "\n";
const ROUNDS = "test(\"8.1 · mounts the first family first\", () => { assert.equal(mounted().length, 2); assert.equal(mounted()[0], \"a\"); });";
const WEAK_BEFORE = [...MOUNT_HEAD, ROUNDS].join("\n") + "\n";

function movedCheckout(withPlan: boolean): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-moved-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const planText = JSON.stringify({ story: { title: "Librarian", description: "Mounts." }, capabilities: [{ title: "7 · Mounting", description: "Mounts families.", proposed: false, contracts: [contract("7.1 · mounts each declared family"), contract("8.1 · mounts the first family first")] }] }, null, 2) + "\n";
  git("init", "-q");
  write(dir, {
    [`${MOVED_FROM}/package.json`]: JSON.stringify({ name: "@t/librarian", type: "module" }),
    ...(withPlan ? { [`${MOVED_FROM}/plan.json`]: planText } : {}),
    [`${MOVED_FROM}/src/mount.mjs`]: "export const mounted = () => [\"a\", \"b\"];\n",
    [`${MOVED_FROM}/${KEPT_TEST}`]: KEPT_BEFORE,
    [`${MOVED_FROM}/${WEAK_TEST}`]: WEAK_BEFORE,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const base = git("rev-parse", "HEAD").trim();
  git("mv", MOVED_FROM, MOVED_TO);
  write(dir, { [`${MOVED_TO}/${WEAK_TEST}`]: WEAK_BEFORE.replace(" assert.equal(mounted()[0], \"a\");", "") });
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

test("25.6 · a test file the change moves unchanged draws no weakening, and one it moves while removing an assertion lists only that test's removal, at its new path; each origin/main version is replayed at its new path", async () => {
  const { dir, base } = movedCheckout(false);
  const replays: string[] = [];
  const run = async (root: string, tests: readonly string[]) => {
    const file = tests[0]!;
    const text = readFileSync(join(root, file), "utf8");
    if (text === KEPT_BEFORE || text === WEAK_BEFORE) replays.push(file);
    const failing = existsSync(join(root, dirname(file), "mount.mjs")) ? []
      : [...text.matchAll(/^test\("([^"]+)"/gm)].map((match, index) => `${file}:${MOUNT_HEAD.length + 1 + index}:1 ${match[1]}`);
    return { passed: failing.length === 0, ms: 1, failing };
  };
  try {
    const report = await weakeningReport(dir, base, { run });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(listed(report.weakenings), [{ file: `${MOVED_TO}/${WEAK_TEST}`, kind: "removed", test: "8.1 · mounts the first family first" }]);
    assert.deepEqual(report.notRun, []);
    assert.deepEqual([...new Set(replays)].sort(), [`${MOVED_TO}/${KEPT_TEST}`, `${MOVED_TO}/${WEAK_TEST}`]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.6 · a plan.json the change moves unchanged is compared with its old path's text, so a moved test file whose origin/main version fails under one of its contracts is listed failing at its new path, never folded into a retired contract", async () => {
  const { dir, base } = movedCheckout(true);
  const run = async (root: string, tests: readonly string[]) => {
    const failing = readFileSync(join(root, tests[0]!), "utf8") === WEAK_BEFORE ? [`${tests[0]}:4:1 8.1 · mounts the first family first`] : [];
    return { passed: failing.length === 0, ms: 1, failing };
  };
  try {
    const report = await weakeningReport(dir, base, { run });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(listed(report.weakenings), [
      { file: `${MOVED_TO}/${WEAK_TEST}`, kind: "fails-on-change", test: "8.1 · mounts the first family first" },
      { file: `${MOVED_TO}/${WEAK_TEST}`, kind: "removed", test: "8.1 · mounts the first family first" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.19 · a test file with no own version to run, one the change deletes or one whose own version holds none of the tests replayed by name, is replayed under the report's time left, not a 30 s cut, and cut short twice it is named not run with why, never listed as failing on the change", async () => {
  const gone = "test(\"7.2 · mounts the second family\", () => { assert.equal(mounted()[1], \"b\"); });";
  const trimmed = editedCheckout(lines(...MOUNT_HEAD, "const DECLARED = [\"a\", \"b\"];", MOUNTS, gone), lines(...MOUNT_HEAD, "const DECLARED = [\"a\", \"b\"];", MOUNTS));
  const unnumbered = "test(\"rates anything\", () => { assert.equal(risk(1), 1); });";
  const deleted = deletedCheckout([unnumbered]);
  const cases: { what: string; dir: string; base: string; file: string; before: string }[] = [
    { what: "a deleted file", ...deleted, file: DELETED_TEST, before: [...deletedHead, unnumbered].join("\n") + "\n" },
    { what: "a file whose own version holds none of the replayed tests", ...trimmed, file: MOUNT_TEST, before: lines(...MOUNT_HEAD, "const DECLARED = [\"a\", \"b\"];", MOUNTS, gone) },
  ];
  try {
    for (const { what, dir, base, file, before } of cases) {
      const limits: number[] = [];
      const passing = await weakeningReport(dir, base, { run: async (root, tests, limit) => { limits.push(limit); return PASSES; }, now: () => 0 });
      assert.ok(passing.ran, `${what}: ${JSON.stringify(passing)}`);
      assert.deepEqual(limits, [180_000], what);

      const cut = timedRun({ [file]: before }, () => PASSES, () => CUT);
      const twice = await weakeningReport(dir, base, { run: cut.run, now: () => 0 });
      assert.ok(twice.ran, `${what}: ${JSON.stringify(twice)}`);
      assert.deepEqual(cut.log.map(({ version, limit }) => ({ version, limit })), [{ version: "old", limit: 180_000 }], what);
      assert.deepEqual(twice.notRun, [{ file, why: "its run timed out" }], what);
      assert.deepEqual(twice.weakenings.filter(({ kind, what: text }) => kind === "fails-on-change" || text.includes("fails on the change's code")), [], what);
    }
  } finally {
    for (const { dir } of cases) await removeTemp(dir);
  }
});

const OUT_OF_TIME = "the report's time ran out first";

test("25.8 · a weakened-test report whose deadline has passed replays nothing and names each edited file not run, with the report's time ran out first, though its own three minutes remain", async () => {
  const { dir, base } = checkout();
  try {
    const report = await weakeningReport(dir, base, { run: async () => ({ passed: true, ms: 1, passing: [] }), now: () => 600_000, deadline: 600_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.equal(report.replayed, 0);
    assert.deepEqual(report.notRun, [{ file: FILE, why: OUT_OF_TIME }, { file: "packages/demo/src/moved.test.mjs", why: OUT_OF_TIME }]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.8 · the replays begin no file once the deadline has come mid-run: a file replayed up to it is run and the file after it is named not run, though its own three minutes remain", async () => {
  const { dir, base } = checkout();
  try {
    let clock = 0;
    const report = await weakeningReport(dir, base, { run: async () => { clock += 30_000; return { passed: true, ms: 1, passing: [] }; }, now: () => clock, deadline: 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.equal(report.replayed, 1);
    assert.deepEqual(report.notRun, [{ file: "packages/demo/src/moved.test.mjs", why: OUT_OF_TIME }]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.8 · the brief's weakened-test reports stop at the brief's deadline, given or nine minutes after the brief's reports start: the files left unreplayed are named not run", async () => {
  const { dir: own } = checkout();
  const { dir: other } = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const unreplayed = [{ file: FILE, why: OUT_OF_TIME }, { file: "packages/demo/src/moved.test.mjs", why: OUT_OF_TIME }];
      const ran = (clock: { now: number }, step: number) => async () => { clock.now += step; return { passed: true, ms: 1, passing: [] as string[] }; };

      const given = { now: 0 };
      const first = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      const withGiven = await briefWithReports(storytree, first, own, { run: ran(given, 1_000), now: () => given.now, deadline: 1_500 });
      assert.deepEqual(withGiven.weakenings!.outside.map(({ report }) => report.ran && report.notRun), [unreplayed]);

      const derived = { now: 0 };
      const second = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      const withDerived = await briefWithReports(storytree, second, own, { run: ran(derived, 10 * 60_000), now: () => derived.now });
      assert.deepEqual(withDerived.weakenings!.outside.map(({ report }) => report.ran && report.notRun), [unreplayed]);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("25.16 · the test slice's brief replays every edited test file before its mutation report runs, so a mutation report that would spend the brief's whole deadline leaves them all replayed and names the breaks it could not run as not run", async () => {
  const { dir } = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      const clock = { now: 0 };
      const run = async () => { clock.now += 60_000; return { passed: true, ms: 1, passing: [] as string[] }; };
      const shown = await briefWithReports(storytree, brief, dir, { run, now: () => clock.now, deadline: 5 * 60_000 });
      const own = shown.weakenings!.own!;
      assert.ok(own.ran, JSON.stringify(own));
      assert.equal(own.edited, 2, JSON.stringify(own));
      assert.equal(own.replayed, own.edited, JSON.stringify(own));
      assert.deepEqual(own.notRun, [], JSON.stringify(own));
      const mutation = shown.mutation!;
      assert.ok(mutation.ran, JSON.stringify(mutation));
      assert.deepEqual(mutation.notRun.map(({ file, line, why }) => ({ file, line, why: why.startsWith(OUT_OF_TIME) })), [{ file: "packages/demo/src/grade.mjs", line: 1, why: true }], JSON.stringify(mutation));
    });
  } finally {
    await removeTemp(dir);
  }
});

test("25.9 · assertions a paired test loses are not listed as removed when the file as the change has it holds them word for word in a helper the tests call or beside a hoisted constant, while one whose only other copy was already in the file before is still removed", () => {
  const moved = [
    "test(\"7.1 · grades\", () => {",
    "  assert.equal(grade(5), \"small\");",
    "  assert.deepEqual(list(), [\"a\", \"b\"]);",
    "});",
    "test(\"7.2 · notes\", () => {",
    "  assert.deepEqual(notes(), [\"x\", \"y\"]);",
    "  assert.equal(count(), 2);",
    "});",
  ].join("\n");
  const helped = [
    "function assertGrades() {",
    "  assert.equal(grade(5), \"small\");",
    "  assert.deepEqual(list(), [\"a\", \"b\"]);",
    "}",
    "const NOTES = [\"x\", \"y\"];",
    "function assertNotes() {",
    "  assert.deepEqual(notes(), [\"x\", \"y\"]);",
    "  assert.equal(count(), 2);",
    "}",
    "test(\"7.1 · grades\", () => { assertGrades(); });",
    "test(\"7.2 · notes\", () => { assertNotes(); });",
  ].join("\n");
  assert.deepEqual(scanWeakenings({ [FILE]: moved }, { [FILE]: helped }), []);

  const kept = [
    "function sameSize() { assert.equal(size(), 3); }",
    "test(\"7.3 · sizes\", () => {",
    "  assert.equal(size(), 3);",
    "  assert.equal(extra(), 1);",
    "});",
  ].join("\n");
  const dropped = [
    "function sameSize() { assert.equal(size(), 3); }",
    "test(\"7.3 · sizes\", () => {",
    "  assert.equal(extra(), 1);",
    "});",
  ].join("\n");
  const found = scanWeakenings({ [FILE]: kept }, { [FILE]: dropped });
  assert.deepEqual(found.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: "7.3 · sizes" }]);
  assert.match(found[0]!.what, /`assert\.equal\(size\(\), 3\)` is gone, and no assertion on `size\(\)` replaces it/);
});

const NOTE_CHECK = (name: string): string => `  assert.deepEqual(${name}.filter((note) => !seeded.notes.includes(note)), [], "every note the factory's contents mark in is taken");`;
const NOTE_ITEMS = ["  \"alpha\",", "  \"beta\",", "  \"gamma\","];

function hoistedNotes(options: { local: readonly string[]; hoisted: readonly string[]; kept: readonly string[] }): { before: string; after: string } {
  const before = [
    "test(\"7.6 · notes\", () => {",
    "  const factoryNotes = [",
    ...options.local,
    "  ];",
    "  const seeded = seed(factoryNotes);",
    NOTE_CHECK("factoryNotes"),
    "  assert.equal(seeded.count, 3);",
    "});",
  ].join("\n");
  const after = [
    "const FACTORY_NOTES = [",
    ...options.hoisted,
    "];",
    "test(\"7.6 · notes\", () => {",
    "  const seeded = seed(FACTORY_NOTES);",
    ...options.kept,
    "});",
  ].join("\n");
  return { before, after };
}

test("25.9 · an assertion is not listed as removed when its constant was hoisted to the module under a new name with the initializer word for word, while a dropped assertion beside it is still removed", () => {
  const renamed = hoistedNotes({ local: NOTE_ITEMS, hoisted: NOTE_ITEMS, kept: [NOTE_CHECK("FACTORY_NOTES"), "  assert.equal(seeded.count, 3);"] });
  assert.deepEqual(scanWeakenings({ [FILE]: renamed.before }, { [FILE]: renamed.after }), []);

  const dropped = hoistedNotes({ local: NOTE_ITEMS, hoisted: NOTE_ITEMS, kept: [NOTE_CHECK("FACTORY_NOTES")] });
  const found = scanWeakenings({ [FILE]: dropped.before }, { [FILE]: dropped.after });
  assert.deepEqual(found.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: "7.6 · notes" }]);
  assert.match(found[0]!.what, /`assert\.equal\(seeded\.count, 3\)` is gone/);
});

test("25.9 · when two tests each lost the assertion on a constant hoisted under a new name, the one copy the file now holds covers one loss and the other test is still listed as removed", () => {
  const local = (title: string): string[] => [`test("${title}", () => {`, "  const factoryNotes = [", ...NOTE_ITEMS, "  ];", "  const seeded = seed(factoryNotes);", NOTE_CHECK("factoryNotes"), "});"];
  const before = [...local("7.7 · first"), ...local("7.7 · second")].join("\n");
  const after = [
    "const FACTORY_NOTES = [",
    ...NOTE_ITEMS,
    "];",
    "test(\"7.7 · first\", () => {",
    "  const seeded = seed(FACTORY_NOTES);",
    NOTE_CHECK("FACTORY_NOTES"),
    "});",
    "test(\"7.7 · second\", () => {",
    "  const seeded = seed(FACTORY_NOTES);",
    "});",
  ].join("\n");
  const found = scanWeakenings({ [FILE]: before }, { [FILE]: after });
  assert.deepEqual(found.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: "7.7 · second" }]);
});

test("25.9 · an assertion on a hoisted constant whose initializer changed is not a rename, and is still listed as removed", () => {
  const changed = hoistedNotes({ local: NOTE_ITEMS, hoisted: NOTE_ITEMS.slice(0, 2), kept: [NOTE_CHECK("FACTORY_NOTES"), "  assert.equal(seeded.count, 3);"] });
  const found = scanWeakenings({ [FILE]: changed.before }, { [FILE]: changed.after });
  assert.deepEqual(found.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: "7.6 · notes" }]);
  assert.match(found[0]!.what, /factoryNotes\.filter/);
});

test("25.9 · an assertion a test drops while it moves to a new test file is still listed as removed, however many copies of it the file it left held", () => {
  const MOVED = "packages/demo/src/moved.test.mjs";
  const before = [
    "test(\"7.4 · moves\", () => {",
    "  assert.equal(left(), 1);",
    "  assert.equal(right(), 2);",
    "});",
  ].join("\n");
  const after = "test(\"7.4 · moves\", () => { assert.equal(left(), 1); });";
  const found = scanWeakenings({ [FILE]: before }, { [FILE]: "", [MOVED]: after });
  assert.deepEqual(found.map(({ file, kind, test: title }) => ({ file, kind, test: title })), [{ file: MOVED, kind: "removed", test: "7.4 · moves" }]);
  assert.match(found[0]!.what, /`assert\.equal\(right\(\), 2\)` is gone, and no assertion on `right\(\)` replaces it/);
});

test("25.9 · one copy of an assertion a file gains covers the loss in one of two tests that both lost it, and the other is still listed as removed", () => {
  const before = [
    "test(\"7.5 · first\", () => { assert.equal(size(), 3); });",
    "test(\"7.5 · second\", () => { assert.equal(size(), 3); });",
  ].join("\n");
  const after = [
    "function checkSize() { assert.equal(size(), 3); }",
    "test(\"7.5 · first\", () => { checkSize(); });",
    "test(\"7.5 · second\", () => { other(); });",
  ].join("\n");
  const found = scanWeakenings({ [FILE]: before }, { [FILE]: after });
  assert.deepEqual(found.map(({ kind }) => kind), ["removed"]);
  assert.match(found[0]!.what, /`assert\.equal\(size\(\), 3\)` is gone, and no assertion on `size\(\)` replaces it/);
});

const TOUCHED = "packages/demo/src/touched.test.mjs";
const GROWN = "packages/demo/src/grown.test.mjs";
const SHARED = "packages/demo/src/shared.test.mjs";
const KEEPS = "test(\"keeps\", () => { assert.equal(one(), 1); });";
const HEAD = ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";", "import { one } from \"./one.mjs\";"];

function replayCheckout(files: Record<string, readonly [string, string]>): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-touched-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, { "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }), "packages/demo/src/one.mjs": "export const one = () => 1;\n" });
  write(dir, Object.fromEntries(Object.entries(files).map(([file, [before]]) => [file, before])));
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, Object.fromEntries(Object.entries(files).map(([file, [, after]]) => [file, after])));
  git("commit", "-qam", "change");
  return { dir, base };
}

const lines = (...some: string[]): string => some.join("\n") + "\n";

test("25.10 · an edited test file whose old version keeps every top-level statement but its tests is replayed with only the top-level tests its new version does not hold, each run confirming the failure naming those same tests, its own version's naming those it holds and the tests it adds or changes, while a file whose other statement changed is replayed whole", async () => {
  const before = lines(...HEAD, KEEPS, "test(\"edited\", () => { assert.equal(one(), 1); });");
  const after = lines(...HEAD, KEEPS, "test(\"edited\", () => { assert.equal(one(), 2); });", "test(\"added\", () => { assert.ok(one()); });");
  const sharedBefore = lines(...HEAD, "const LIMIT = 1;", KEEPS, "test(\"edited\", () => { assert.equal(one(), LIMIT); });");
  const sharedAfter = sharedBefore.replace("LIMIT = 1", "LIMIT = 2").replace("one(), LIMIT", "one(), LIMIT + 1");
  const { dir, base } = replayCheckout({ [TOUCHED]: [before, after], [SHARED]: [sharedBefore, sharedAfter] });
  try {
    const runs: { file: string; names: readonly string[] | undefined; version: "old" | "own" }[] = [];
    const run: TestRun = async (root, tests, _limit, _env, given) => {
      const text = readFileSync(join(root, tests[0]!), "utf8");
      const old = text === before || text === sharedBefore;
      runs.push({ file: tests[0]!, names: given?.names === undefined ? undefined : [...given.names].sort(), version: old ? "old" : "own" });
      const failing = old ? [`${tests[0]}:5:1 edited`] : [];
      return { passed: failing.length === 0, ms: 1, failing, passing: [] };
    };
    const report = await weakeningReport(dir, base, { run });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title }) => ({ file, title })).sort((a, b) => a.file.localeCompare(b.file)), [{ file: SHARED, title: "edited" }, { file: TOUCHED, title: "edited" }]);
    const named = (file: string) => runs.filter((one) => one.file === file);
    assert.deepEqual(named(TOUCHED).map(({ names, version }) => ({ names, version })), [
      { names: ["added", "edited"], version: "own" },
      { names: ["edited"], version: "old" },
      { names: ["edited"], version: "old" },
    ]);
    assert.ok(named(SHARED).length >= 3);
    assert.ok(named(SHARED).every(({ names }) => names === undefined), "a file whose other statement changed is replayed whole");
  } finally {
    await removeTemp(dir);
  }
});

test("25.10 · an edited test file whose old tests all stand in its new version, which only adds an import and tests, is not replayed", async () => {
  const before = lines(...HEAD, KEEPS);
  const after = lines(...HEAD, "import { two } from \"./two.mjs\";", KEEPS, "test(\"added\", () => { assert.equal(two(), 2); });");
  const { dir, base } = replayCheckout({ [GROWN]: [before, after] });
  try {
    const ran: string[] = [];
    const run: TestRun = async (_root, tests) => {
      ran.push(...tests);
      return { passed: false, ms: 1, failing: [`${tests[0]}:4:1 keeps`], passing: [] };
    };
    const report = await weakeningReport(dir, base, { run });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual({ ran, replayed: report.replayed, weakenings: report.weakenings.filter(({ kind }) => kind === "fails-on-change") }, { ran: [], replayed: 0, weakenings: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("25.10 · an edited test file that retitles a test, whose old version fails on the change's code, is replayed with each run, its own version's included, naming only tests the version it runs holds", async () => {
  const before = lines(...HEAD, KEEPS, "test(\"old title\", () => { assert.equal(one(), 1); });");
  const after = lines(...HEAD, KEEPS, "test(\"new title\", () => { assert.equal(one(), 1); });");
  const { dir, base } = replayCheckout({ [TOUCHED]: [before, after] });
  try {
    const runs: { held: string[]; names: readonly string[] | undefined; version: "old" | "own" }[] = [];
    const run: TestRun = async (root, tests, _limit, _env, given) => {
      const text = readFileSync(join(root, tests[0]!), "utf8");
      const old = text === before;
      runs.push({ held: [...text.matchAll(/^test\("(.*?)"/gm)].map((one) => one[1]!), names: given?.names === undefined ? undefined : [...given.names].sort(), version: old ? "old" : "own" });
      const failing = old ? [`${tests[0]}:5:1 old title`] : [];
      return { passed: failing.length === 0, ms: 1, failing, passing: [] };
    };
    const report = await weakeningReport(dir, base, { run });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title }) => ({ file, title })), [{ file: TOUCHED, title: "old title" }]);
    assert.deepEqual(runs.filter(({ version }) => version === "own").map(({ names }) => names), [["new title"]]);
    assert.deepEqual(runs.filter(({ version }) => version === "old").map(({ names }) => names), runs.filter(({ version }) => version === "old").map(() => ["old title"]));
    assert.deepEqual(runs.filter(({ names, held }) => names === undefined || names.some((name) => !held.includes(name))), []);
  } finally {
    await removeTemp(dir);
  }
});

const FROM = "packages/demo/src/from.test.mjs";
const TO = "packages/demo/src/to.test.mjs";
const DROPPED = "packages/demo/src/dropped.test.mjs";
const COUNTED = "packages/demo/src/counted.test.mjs";
const BOTH = "packages/demo/src/both.test.mjs";
const REPLAYED = "packages/demo/src/replayed.test.mjs";
const PINNED = "packages/demo/src/pinned.test.mjs";

const verdicts = (found: readonly Weakening[]) => found.map(({ file, kind, confirms }) => ({ file, kind, confirms })).sort((a, b) => `${a.file} ${a.kind}`.localeCompare(`${b.file} ${b.kind}`));

function movedTo(dir: string, files: Record<string, string>): void {
  write(dir, files);
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "add", "-A"], { cwd: dir });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "move"], { cwd: dir });
}

test("25.11 · a weakening whose lost assertion the change makes word for word across its test files as often as the default branch's did carries confirms kept, and one whose assertion is made nowhere, or less often, carries none", async () => {
  const { dir, base } = replayCheckout({
    [FROM]: [lines(...HEAD, "test(\"8.1 · pair\", () => { assert.equal(one(), 1); assert.equal(two(), 2); });"), lines(...HEAD, "test(\"8.1 · pair\", () => { assert.equal(one(), 1); });")],
    [DROPPED]: [lines(...HEAD, "test(\"8.3 · pair\", () => { assert.equal(one(), 1); assert.equal(three(), 3); });"), lines(...HEAD, "test(\"8.3 · pair\", () => { assert.equal(one(), 1); });")],
    [COUNTED]: [
      lines(...HEAD, "test(\"8.4 · first\", () => { assert.equal(one(), 1); assert.equal(four(), 4); });", "test(\"8.5 · second\", () => { assert.equal(one(), 1); assert.equal(four(), 4); });"),
      lines(...HEAD, "test(\"8.4 · first\", () => { assert.equal(one(), 1); });", "test(\"8.5 · second\", () => { assert.equal(one(), 1); assert.equal(four(), 4); });"),
    ],
  });
  movedTo(dir, { [TO]: lines(...HEAD, "test(\"8.2 · twice\", () => { assert.equal(two(), 2); });") });
  try {
    const report = await weakeningReport(dir, base, { run: async () => ({ passed: false, ms: 1, timedOut: true }) });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(verdicts(report.weakenings), [
      { file: COUNTED, kind: "removed", confirms: undefined },
      { file: DROPPED, kind: "removed", confirms: undefined },
      { file: FROM, kind: "removed", confirms: "kept" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.11 · a weakening whose test file's origin/main version passed its replay on the change's code carries confirms replayed, kept when its assertion is also made word for word, and none when its replay failed, timed out, or the weakening is a failing replay itself, and the report names as passed only the files whose replay passed", async () => {
  const PINNED_BEFORE = lines(...HEAD, "test(\"8.7 · pinned\", () => { assert.equal(one(), 1); });");
  const { dir, base } = replayCheckout({
    [REPLAYED]: [lines(...HEAD, "test(\"8.6 · pair\", () => { assert.equal(one(), 1); assert.equal(five(), 5); });"), lines(...HEAD, "test(\"8.6 · pair\", () => { assert.equal(one(), 1); });")],
    [BOTH]: [lines(...HEAD, "test(\"8.8 · pair\", () => { assert.equal(one(), 1); assert.equal(six(), 6); });"), lines(...HEAD, "test(\"8.8 · pair\", () => { assert.equal(one(), 1); });")],
    [PINNED]: [PINNED_BEFORE, lines(...HEAD, "test(\"8.7 · pinned\", () => { assert.equal(one(), 2); });")],
    [DROPPED]: [lines(...HEAD, "test(\"8.3 · pair\", () => { assert.equal(one(), 1); assert.equal(three(), 3); });"), lines(...HEAD, "test(\"8.3 · pair\", () => { assert.equal(one(), 1); });")],
  });
  movedTo(dir, { [TO]: lines(...HEAD, "test(\"8.9 · moved\", () => { assert.equal(six(), 6); });") });
  try {
    const report = await weakeningReport(dir, base, {
      run: async (root, tests) => {
        const text = readFileSync(join(root, tests[0]!), "utf8");
        if (tests[0] === DROPPED) return { passed: false, ms: 1, timedOut: true };
        return text === PINNED_BEFORE ? { passed: false, ms: 1, failing: [`${PINNED}:5:1 8.7 · pinned`] } : { passed: true, ms: 1, failing: [] };
      },
    });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(verdicts(report.weakenings), [
      { file: BOTH, kind: "removed", confirms: "kept" },
      { file: DROPPED, kind: "removed", confirms: undefined },
      { file: PINNED, kind: "fails-on-change", confirms: undefined },
      { file: PINNED, kind: "re-pinned", confirms: undefined },
      { file: REPLAYED, kind: "removed", confirms: "replayed" },
    ]);
    assert.deepEqual(report.passed?.toSorted(), [BOTH, REPLAYED]);
  } finally {
    await removeTemp(dir);
  }
});

const SPLIT_FILE = "packages/demo/src/split.test.mjs";
const SHOWN = (file: string, what: string, confirms?: "kept" | "replayed"): Weakening => ({ file, line: 1, kind: "removed", test: "8.1 · pair", what, ...(confirms === undefined ? {} : { confirms }) });

async function keptAt(storytree: Parameters<typeof openReviews>[0], project: string, change: string, iteration: number, report: object): Promise<void> {
  await (await storytree.ownDatabase(LEDGER_DATABASE)).query(
    "INSERT INTO quality_mutations (project, change, iteration, report) VALUES ($1, $2, $3, $4) ON CONFLICT (project, change, iteration) DO UPDATE SET report = EXCLUDED.report",
    [project, change, iteration, JSON.stringify(report)],
  );
}

async function weakened(library: Library, storytree: Parameters<typeof openReviews>[0], weakenings: readonly Weakening[], read: string | ReturnType<typeof worktreeChange> = DIFF) {
  const increment = await plan(library);
  const reviews = await openReviews(storytree);
  await reviews.brief(library, increment, read);
  await reviews.take(library.name, increment, { review: 1, checks: [], contracts: [] });
  const report: WeakeningReport = { ran: true, weakenings, tests: [...new Set(weakenings.map(({ file }) => file))], edited: 1, replayed: 1, notRun: [], ms: 1 };
  await keptAt(storytree, library.name, increment, 1, { weakenings: { own: report, outside: [] } });
  const hits = await recordWeakenings(storytree, library.name, increment, 1);
  return { increment, reviews, hits: hits.filter(({ check }) => check === TEST_WEAKENING) };
}

const VOICE_PLAN = "plugins/voice/plan.json";
const QUEUED_NOTES = "5.8 a manager run's brief carries his command and every note his send queues, by id and quoted as data, pointing at the sweep, a note not written through the voice door flagged; the committer takes those notes in the library for the run when it starts it, and a note saved after the send is not carried";
const UNSWEPT_NOTES = "5.8 a manager run's brief carries his command and every unswept note, by id and quoted as data, pointing at the sweep, a note not written through the voice door flagged; the committer takes those notes in the library for the run when it starts it";
const QUEUED_AMENDMENT: Weakening = {
  file: VOICE_PLAN,
  line: 760,
  kind: "amended",
  test: "5.8",
  contract: "5.8",
  what: `contract 5.8 is amended in ${VOICE_PLAN}, and the change weakens the tests under it: "${QUEUED_NOTES}"`,
};
const FOLDED_TITLE_VARIANT: Weakening = {
  ...QUEUED_AMENDMENT,
  what: `contract 5.8 is amended in ${VOICE_PLAN}, and the change weakens the tests under it: "${QUEUED_NOTES}", "${UNSWEPT_NOTES}"`,
};
const RETIRED_CONTRACT: Weakening = {
  ...QUEUED_AMENDMENT,
  line: 1,
  what: `contract 5.8 is retired from ${VOICE_PLAN}, and the change weakens the tests under it: "${QUEUED_NOTES}"`,
};

test("25.4 · an accepted amended-contract weakening is not recorded again when only its folded test-title list changes, while the same contract's later retirement is recorded", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, reviews, hits } = await weakened(library, storytree, [QUEUED_AMENDMENT]);
    const original = hits[0];
    assert.ok(original, JSON.stringify(hits));
    assert.ok(original.found!.includes(`contract 5.8 is amended in ${VOICE_PLAN}, and the change weakens the tests under it: "${QUEUED_NOTES}"`), original.found);
    const ledger = await openLedger(storytree);
    await ledger.answer(library.name, original.id, { answer: "rejected", reason: "Deliberate narrowing to ADR-1458 (5.32, 5.33): drafts.test.ts 5.8 now pins the queued notes in the brief, queuedBy and takenBy run 1, and a note saved after the send carried by run 2 instead." });

    await reviews.brief(library, increment, DIFF);
    const report: WeakeningReport = { ran: true, weakenings: [FOLDED_TITLE_VARIANT, RETIRED_CONTRACT], tests: [VOICE_PLAN], edited: 1, replayed: 1, notRun: [], ms: 1 };
    await (await storytree.ownDatabase(LEDGER_DATABASE)).query(
      "INSERT INTO quality_mutations (project, change, iteration, report) VALUES ($1, $2, 2, $3) ON CONFLICT (project, change, iteration) DO UPDATE SET report = EXCLUDED.report",
      [library.name, increment, JSON.stringify({ weakenings: { own: report, outside: [] } })],
    );
    await reviews.take(library.name, increment, { review: 2, checks: [], contracts: [], rejections: [{ hit: original.id, accepted: true, why: "The amended contract deliberately narrows 5.8 to the queued-notes behaviour." }] });
    const accepted = (await ledger.rows(library.name)).hits.find(({ id }) => id === original.id);
    assert.deepEqual([accepted?.answer, accepted?.accepted], ["rejected", true]);

    const later = (await recordWeakenings(storytree, library.name, increment, 2)).filter(({ check }) => check === TEST_WEAKENING);
    assert.equal(later.length, 1, later.map(({ found }) => found).join("\n"));
    assert.equal(later[0]!.file, VOICE_PLAN);
    assert.equal(later[0]!.line, 1);
    assert.ok(later[0]!.found!.startsWith(`test weakened (amended): contract 5.8 is retired from ${VOICE_PLAN}, and the change weakens the tests under it: "${QUEUED_NOTES}"; restore it, or reject this hit`), later[0]!.found);
  });
});

const HOLDERS_TEST = "packages/session-management/src/claims/claims-holders.test.ts";
const HOLDERS_PACKAGE = "packages/session-management/package.json";
const HOLDERS_TITLE = "5.17 a holder last seen …";
const HOLDERS_FAILS: Weakening = {
  file: HOLDERS_TEST,
  line: 1,
  kind: "fails-on-change",
  test: HOLDERS_TITLE,
  what: `${HOLDERS_TEST}'s origin/main version fails on the change's code: "${HOLDERS_TITLE}", so the change alters what it protected`,
};
const HOLDERS_BOARD: Weakening = {
  file: HOLDERS_TEST,
  line: 40,
  kind: "removed",
  test: HOLDERS_TITLE,
  contract: "5.17",
  what: "`assert.equal((await readClaims(log, project, {restarted}))[0]?.holder, \"idle\", \"the board reads A's claim as free\")` is gone, and no assertion on `(await readClaims(log, project, {restarted}))[0]?.holder` replaces it",
};
const HOLDERS_TAKEN: Weakening = {
  file: HOLDERS_TEST,
  line: 52,
  kind: "removed",
  test: HOLDERS_TITLE,
  contract: "5.17",
  what: "`assert.equal(resumed.takenOverFrom?.session, \"A\")` is gone, and no assertion on `resumed.takenOverFrom?.session` replaces it",
};
const HOLDERS_NEW: Weakening = {
  file: HOLDERS_TEST,
  line: 60,
  kind: "removed",
  test: HOLDERS_TITLE,
  contract: "5.17",
  what: "`assert.equal(resumed.takenOverFrom?.at, 3)` is gone, and no assertion on `resumed.takenOverFrom?.at` replaces it",
};
const foldOf = ({ file, kind, what }: Weakening) => ({ file, kind, what });
const holdersAmended = (folding: readonly Weakening[]): Weakening => ({
  file: HOLDERS_PACKAGE,
  line: 1,
  kind: "amended",
  test: "5.17",
  contract: "5.17",
  what: `contract 5.17 (contract_f07fefef06a7) is amended in the library, and the change weakens the tests under it: "${HOLDERS_TITLE}" (${folding.map(({ what }) => what.replace(`${HOLDERS_TEST}'s origin/main version fails on the change's code: "${HOLDERS_TITLE}", so the change alters what it protected`, "its origin/main version fails on the change's code")).join("; ")})`,
  folds: folding.map(foldOf),
} as Weakening);

test("25.5 · the one amended weakening carries each folded weakening's own file, kind and what, a failing replay once as its fails-on-change weakening, and none a kept contract's test left out of the fold", () => {
  const amendment: Amendment = { plan: HOLDERS_PACKAGE, folder: "packages/session-management", contract: "5.17", retired: false, line: 1, record: "contract_f07fefef06a7", dependents: [] };
  const kept: Weakening = { ...HOLDERS_BOARD, test: "5.3 · other", contract: "5.3", file: "packages/session-management/src/claims/other.test.ts" };
  const deleted: Weakening = { ...HOLDERS_TAKEN, kind: "deleted", what: `test "${HOLDERS_TITLE}" is deleted` };
  const folded = foldAmended([HOLDERS_BOARD, HOLDERS_FAILS, deleted, kept], [amendment], new Map([[HOLDERS_FAILS, [{ title: HOLDERS_TITLE, contract: "5.17" }, { title: "5.17 a second one", contract: "5.17" }]]]));
  const amended = folded.filter(({ kind }) => kind === "amended");
  assert.equal(amended.length, 1, JSON.stringify(folded));
  const sorted = (list: readonly { file: string; kind: string; what: string }[] | undefined) => [...(list ?? [])].sort((a, b) => a.what.localeCompare(b.what));
  assert.deepEqual(sorted(amended[0]!.folds), sorted([HOLDERS_BOARD, HOLDERS_FAILS, deleted].map(foldOf)), JSON.stringify(amended[0]));
  assert.deepEqual(folded.filter(({ kind }) => kind !== "amended"), [kept]);
});

async function afterAccepted(library: Library, storytree: Parameters<typeof openReviews>[0], first: readonly Weakening[], second: readonly Weakening[], answered: "accepted" | "fixed" = "accepted") {
  const { increment, reviews, hits: recorded } = await weakened(library, storytree, first);
  assert.equal(recorded.length, first.length, recorded.map(({ found }) => found).join("\n"));
  const ledger = await openLedger(storytree);
  for (const hit of recorded) await ledger.answer(library.name, hit.id, answered === "fixed" ? { answer: "fixed" } : { answer: "rejected", reason: "5.17 is amended in the library: a holder's seat after a restart is read by the replacement test." });
  await reviews.brief(library, increment, DIFF);
  const report: WeakeningReport = { ran: true, weakenings: second, tests: [...new Set(second.map(({ file }) => file))], edited: 1, replayed: 1, notRun: [], ms: 1 };
  await (await storytree.ownDatabase(LEDGER_DATABASE)).query(
    "INSERT INTO quality_mutations (project, change, iteration, report) VALUES ($1, $2, 2, $3) ON CONFLICT (project, change, iteration) DO UPDATE SET report = EXCLUDED.report",
    [library.name, increment, JSON.stringify({ weakenings: { own: report, outside: [] } })],
  );
  const rejections = answered === "fixed" ? [] : recorded.map(({ id }) => ({ hit: id, accepted: true, why: "The amended contract deliberately narrows 5.17." }));
  await reviews.take(library.name, increment, { review: 2, checks: [], contracts: [], rejections });
  const later = (await recordWeakenings(storytree, library.name, increment, 2)).filter(({ check }) => check === TEST_WEAKENING);
  return { recorded, later };
}

test("25.4 · an amended-contract weakening folding exactly the weakenings an earlier review recorded, each rejected and accepted, is not recorded again, though its kind and file differ from theirs", async () => {
  await withLibrary(async (library, storytree) => {
    const first = [HOLDERS_FAILS, HOLDERS_BOARD, HOLDERS_TAKEN];
    const { recorded, later } = await afterAccepted(library, storytree, first, [holdersAmended(first)]);
    assert.deepEqual(recorded.map(({ file }) => file), [HOLDERS_TEST, HOLDERS_TEST, HOLDERS_TEST]);
    assert.deepEqual(later.map(({ file, found }) => `${file}\n${found}`), []);
  });
});

test("25.4 · an amended-contract weakening that folds an assertion never recorded before, beside ones recorded and answered, is recorded as one hit anchored on the plan", async () => {
  await withLibrary(async (library, storytree) => {
    const { later } = await afterAccepted(library, storytree, [HOLDERS_FAILS, HOLDERS_BOARD, HOLDERS_TAKEN], [holdersAmended([HOLDERS_FAILS, HOLDERS_BOARD, HOLDERS_TAKEN, HOLDERS_NEW])]);
    assert.equal(later.length, 1, later.map(({ found }) => found).join("\n"));
    assert.equal(later[0]!.file, HOLDERS_PACKAGE);
    assert.ok(later[0]!.found!.startsWith("test weakened (amended): contract 5.17 (contract_f07fefef06a7) is amended in the library"), later[0]!.found);
    assert.ok(later[0]!.found!.includes("takenOverFrom?.at"), later[0]!.found);
  });
});

const COMMANDS_TEST = "packages/library/src/door/commands/commands.test.ts";
const REFUSES = "17.19 · library new decision refuses an accepted decision with no authority, with nothing written, naming adr new; with an authority it writes it (friction_b2b343a7a75e)";
const ONE_LINE_THEN = "17.37 · library new and library edit store a one-line field (title, term) without one final line break (\\n or \\r\\n), as a file given with @file ends; a multi-line field such as text keeps it, byte for byte";
const ONE_LINE_NOW = "17.37 · library new, library edit and library refile store a one-line field without one final line break (\\n or \\r\\n), as a file given with @file ends: title or term, or any field whose kind's schema refuses the value with that break and takes it without (a process's skill); a free-text field such as text keeps it, byte for byte";
const SIBLING = "17.37 · library refile keeps a free-text field byte for byte";
const failsOn = (titles: readonly string[], held: readonly string[] = titles, file: string = COMMANDS_TEST): Weakening => ({
  file,
  line: 1,
  kind: "fails-on-change",
  test: titles[0]!,
  what: `${file}'s origin/main version fails on the change's code: ${titles.map((title) => `"${title}"`).join(", ")}, so the change alters what it protected`,
  quotes: { titles, held },
} as Weakening);
const numberOf = (title: string): string | undefined => /^\d+\.\d+/.exec(title)?.[0];
const commandsAmended = (one: Weakening, titles: readonly string[]): Weakening[] => {
  const amendments = titles.map((title): Amendment => ({ plan: "packages/library/package.json", folder: "packages/library", contract: numberOf(title)!, retired: false, line: 1, record: `contract_${numberOf(title)}`, dependents: [] }));
  const folded = foldAmended([one], amendments, new Map([[one, titles.map((title) => ({ title, contract: numberOf(title)! }))]]));
  assert.deepEqual(folded.map(({ kind, folds }) => [kind, folds?.length]), titles.map(() => ["amended", 1]), JSON.stringify(folded));
  return folded;
};
const recordedFiles = (hits: readonly { file: string }[]): string[] => hits.map(({ file }) => file);

test("25.26 · hit 8422's weakening, rejected and accepted, is not recorded again as hit 8694's, which differs only in the retitled 17.37 test it quotes", async () => {
  await withLibrary(async (library, storytree) => {
    const { recorded, later } = await afterAccepted(library, storytree, [failsOn([REFUSES, ONE_LINE_THEN])], [failsOn([REFUSES, ONE_LINE_NOW])]);
    assert.deepEqual(recorded.map(({ found }) => found), [`test weakened (fails-on-change): packages/library/src/door/commands/commands.test.ts's origin/main version fails on the change's code: "${REFUSES}", "${ONE_LINE_THEN}", so the change alters what it protected; restore it, or reject this hit with the reason behind it, which the next review judges sceptically. A flaky-test fix that changes what a test checks is the owner's call, raised as a question (ADR-1352 D1), never cleared by the lane's own investigation; a rejection claiming no weakening counts only when this report confirms it (quality answer <hit> rejected --no-weakening)`]);
    assert.deepEqual(later.map(({ found }) => found), []);
  });
});

const HIT_9483_TITLES = [
  "1.1 any path but /mcp/<secret>, /.well-known/* and a wrong secret included, is a bare 404, never 401, and starts no child",
  "1.1 · the web request the door hands the MCP SDK for a served request is addressed http://127.0.0.1/mcp, never the secret route",
  "1.2 on the secret route every method but POST is answered 405 with Allow: POST and an empty body",
  "1.3 with caller ranges set, a missing, malformed or outside X-Forwarded-For last hop is 403 and runs no tool; one inside is served, whatever the caller wrote before it",
  "1.4 a Host that is neither localhost nor configured is refused before any tool runs; a configured one is served",
  "1.5 a body over 64 KB is answered 413, declared or found while reading, and the client sees 413 rather than a reset",
  "1.21 a tool call whose arguments hold more than 100 elements is refused and starts no child, and a subscription stream is refused at once rather than held open",
  "1.6 a JSON-RPC batch is answered 400 with error -32600 and runs none of its calls",
  "1.7 at most 4 plain storytree reads run at once and 8 more wait; the rest are told the box is busy without a child",
  "1.7 a library search child takes the search gate even when sent through the plain reads' gate, so a full gate of one kind neither refuses nor holds back the other kind's child",
  "1.7 the defaults run 4 plain reads, 2 searches and 4 git children and queue 8, 4 and 8; each gate refuses the call past those at once, and a call queued at a full plain-read or search gate waits out one full command and its grace, then is refused",
  "1.8 a child past its time limit is stopped and its call answers a tool error naming the limit, inside 60 s",
  "1.8 a find's waits for a slot count against its search limit, so a queued find still answers by that limit",
  "1.8 · a stopped child whose grandchild still holds its pipes open is not waited for: the run settles while the grandchild lives",
  "5.16 · a door write from a checkout that names no project, a note kept or the point he last heard, sends no --project",
  "1.9 a caller hanging up stops its running child, even one ignoring SIGTERM, takes a waiting call out of the queue, and frees its slot",
  "1.25 four reads sent through one batch start one storytree child and are answered as the same reads run alone, the child holding the one storytree slot until the batch ends",
  "1.25 a read in a batch past its time limit, or its call's deadline, answers as timed out by that limit while the batch's other reads still answer, and ending the batch stops the child and the slow read with it",
  "1.25 a read in a batch whose output passes maxBytes answers truncated to those bytes as a lone child's does, and the batch's next read still answers",
  "1.25 aborting the batch's signal, a caller hanging up, stops the batch child and the reads running in it, answers them as aborted and frees the storytree slot",
  "1.25 a Children with spares on starts one `storytree batch` child on keepSpare before any call and never a second however often it is asked, and the waiting spare holds no storytree slot",
  "1.25 the counts call's four reads go to the waiting spare, no new child starting during the call, each answered as the same read run alone, and the child holds the one storytree slot from the take until the call ends",
  "1.25 a counts call's caller hanging up stops the spare it took and the read running in it, answers that read as aborted and frees the storytree slot",
  "1.25 a counts call whose caller has already hung up gets its read refused as cancelled, the waiting spare is stopped, and no storytree slot is held",
  "1.25 a spare whose child exited before the counts call is not used: the call starts a fresh batch child, its reads still answer, and no read goes to the dead one",
  "1.25 closing the Children stops the waiting spare",
  "1.25 a door started warm has one batch child waiting before any call; its catch_up counts go to that child, the next spare starting only after the call has answered, never two waiting; and closing the door stops the waiting one",
  "1.10 an idle connection stays open for 100 s: the door keeps the socket and tells the caller it will for 100 s",
  "1.10 · an event-stream answer's headers reach the caller while its call is still running, before any of its body",
  "1.11 the door refuses to start, with one plain line and exit 1, on a bad secret, an unreadable repository or a range that is not a CIDR",
  "1.12 a child gets an argument array with no shell, runs in the door's repository and inherits only PATH, HOME, LANG, TZ, STORYTREE_HOME and the system's temp and Windows basics",
  "1.13 every child runs as the day's voice session (voice-YYYY-MM-DD) and no other harness's session",
  "1.14 the log holds one line per request (method, tool, status, time, caller) and never the secret, the path or a tool's arguments",
  "1.23 stopping the door refuses new connections and closes an idle one at once, while a call already running still answers in full, and close() resolves only after it",
  "1.23 a call still running when the grace ends is closed and its child stopped, close() resolving after the grace and long before the call would have ended; the default grace is 30 s",
  "1.23 a stopped door's process exits only after the call it was answering has answered, however long that takes inside the grace, with exit code 0",
  "1.24 once the door listens it makes one library read, arc waits --project all, and no other, so the first call is not cold",
  "1.24 a warming read that fails is one log line and the door keeps listening and keeps answering",
  "1.24 a warming read that is still running does not hold the door's first call",
  "4.19 with VOICE_ACTIVITY naming a file, the door writes there the calls running on its route, rising during calls and falling after, and when it last answered one; a request off its route moves neither",
  "4.23 · a door that cannot write its serving file logs why and still serves",
  "4.23 · with VOICE_ACTIVITY naming a file, a door run through a link writes beside it, once it listens, the folder its code is really in, its port and when it began listening; the check takes it as answering only for that folder, a file written since, and a port that answers 404",
];
const HIT_9484_TITLES = [
  "1.1 any path but /mcp/<secret>, /.well-known/* and a wrong secret included, is a bare 404, never 401, and starts no child",
  "1.7 a library search child takes the search gate even when sent through the plain reads' gate, so a full gate of one kind neither refuses nor holds back the other kind's child",
  "1.7 the defaults run 4 plain reads, 2 searches and 4 git children and queue 8, 4 and 8; each gate refuses the call past those at once, and a call queued at a full plain-read or search gate waits out one full command and its grace, then is refused",
  "1.8 · a stopped child whose grandchild still holds its pipes open is not waited for: the run settles while the grandchild lives",
  "5.16 · a door write from a checkout that names no project, a note kept or the point he last heard, sends no --project",
  "1.9 a caller hanging up stops its running child, even one ignoring SIGTERM, takes a waiting call out of the queue, and frees its slot",
  "1.25 four reads sent through one batch start one storytree child and are answered as the same reads run alone, the child holding the one storytree slot until the batch ends",
  "1.25 a read in a batch past its time limit, or its call's deadline, answers as timed out by that limit while the batch's other reads still answer, and ending the batch stops the child and the slow read with it",
  "1.25 a read in a batch whose output passes maxBytes answers truncated to those bytes as a lone child's does, and the batch's next read still answers",
  "1.25 aborting the batch's signal, a caller hanging up, stops the batch child and the reads running in it, answers them as aborted and frees the storytree slot",
  "1.25 a Children with spares on starts one `storytree batch` child on keepSpare before any call and never a second however often it is asked, and the waiting spare holds no storytree slot",
  "1.25 the counts call's four reads go to the waiting spare, no new child starting during the call, each answered as the same read run alone, and the child holds the one storytree slot from the take until the call ends",
  "1.25 a counts call's caller hanging up stops the spare it took and the read running in it, answers that read as aborted and frees the storytree slot",
  "1.25 a counts call whose caller has already hung up gets its read refused as cancelled, the waiting spare is stopped, and no storytree slot is held",
  "1.25 a spare whose child exited before the counts call is not used: the call starts a fresh batch child, its reads still answer, and no read goes to the dead one",
  "1.25 closing the Children stops the waiting spare",
  "1.10 · an event-stream answer's headers reach the caller while its call is still running, before any of its body",
  "1.11 the door refuses to start, with one plain line and exit 1, on a bad secret, an unreadable repository or a range that is not a CIDR",
  "1.23 a stopped door's process exits only after the call it was answering has answered, however long that takes inside the grace, with exit code 0",
  "1.24 once the door listens it makes one library read, arc waits --project all, and no other, so the first call is not cold",
  "1.24 a warming read that fails is one log line and the door keeps listening and keeps answering",
  "1.24 a warming read that is still running does not hold the door's first call",
  "4.23 · with VOICE_ACTIVITY naming a file, a door run through a link writes beside it, once it listens, the folder its code is really in, its port and when it began listening; the check takes it as answering only for that folder, a file written since, and a port that answers 404",
];

test("25.26 · hit 9483's weakening, rejected and accepted, is not recorded again as hit 9484's, whose failing-test quotes are an ordered subset with earlier-only quotes before, between and after them", async () => {
  await withLibrary(async (library, storytree) => {
    const file = "plugins/voice/src/door.test.ts";
    const { later } = await afterAccepted(library, storytree, [failsOn(HIT_9483_TITLES, HIT_9483_TITLES, file)], [failsOn(HIT_9484_TITLES, HIT_9484_TITLES, file)]);
    assert.deepEqual(later.map(({ found }) => found), []);
  });
});

test("25.26 · a weakening is not recorded again when a quoted title is retitled beside an unchanged quoted test of its number, beside an unchanged title holding double quotes, when both quoted titles are retitled, or when its later quotes are an ordered subset", async () => {
  await withLibrary(async (library, storytree) => {
    const quoted = "17.19 · library new decision refuses with no authority, naming \"adr new\"";
    const refusesNow = "17.19 · library new decision refuses an accepted decision with no authority";
    const cases: Record<string, [Weakening, Weakening]> = {
      "a quoted test of the same number still held": [failsOn([ONE_LINE_THEN, SIBLING]), failsOn([ONE_LINE_NOW, SIBLING])],
      "an unchanged title holding double quotes": [failsOn([quoted, ONE_LINE_THEN]), failsOn([quoted, ONE_LINE_NOW])],
      "both quoted titles retitled": [failsOn([REFUSES, ONE_LINE_THEN]), failsOn([refusesNow, ONE_LINE_NOW])],
      "one failing test fewer": [failsOn([REFUSES, ONE_LINE_THEN]), failsOn([ONE_LINE_NOW])],
      "one failing test fewer, the dropped one after the retitled one": [failsOn([ONE_LINE_THEN, REFUSES]), failsOn([ONE_LINE_NOW])],
    };
    const recorded: Record<string, string[]> = {};
    for (const [name, [first, second]] of Object.entries(cases)) recorded[name] = recordedFiles((await afterAccepted(library, storytree, [first], [second])).later);
    assert.deepEqual(recorded, Object.fromEntries(Object.keys(cases).map((name) => [name, []])));
  });
});

const MOVES = `5.19 · moves are not [{"from", "to"}] is refused`;
const NO_ROOM = "5.19 · a move naming no room is refused";
const NO_ROOM_NOW = "5.19 · a move naming no room or target is refused";

test(`25.26 · a weakening is not recorded again when an unchanged quoted title holds '", "', quoted beside a retitled one`, async () => {
  await withLibrary(async (library, storytree) => {
    const { later } = await afterAccepted(library, storytree, [failsOn([MOVES, ONE_LINE_THEN])], [failsOn([MOVES, ONE_LINE_NOW], [MOVES, NO_ROOM, ONE_LINE_NOW])]);
    assert.deepEqual(later.map(({ found }) => found), []);
  });
});

test(`25.26 · a weakening is not recorded again when its only quoted title is an unchanged one holding '", "', a subset of the earlier quotes`, async () => {
  await withLibrary(async (library, storytree) => {
    const { later } = await afterAccepted(library, storytree, [failsOn([MOVES, ONE_LINE_THEN])], [failsOn([MOVES], [MOVES, NO_ROOM, ONE_LINE_THEN])]);
    assert.deepEqual(later.map(({ found }) => found), []);
  });
});

test(`25.26 · a weakening is not recorded again when a title is retitled and the other test of its number the earlier hit quoted holds '", "'`, async () => {
  await withLibrary(async (library, storytree) => {
    const { later } = await afterAccepted(library, storytree, [failsOn([MOVES, NO_ROOM])], [failsOn([NO_ROOM_NOW], [MOVES, NO_ROOM_NOW])]);
    assert.deepEqual(later.map(({ found }) => found), []);
  });
});

test(`25.26 · a weakening is still recorded when its quoted title is only the part before '", "' of a title the earlier hit quoted`, async () => {
  await withLibrary(async (library, storytree) => {
    const fragment = `5.19 · moves are not [{"from`;
    const { later } = await afterAccepted(library, storytree, [failsOn([MOVES, ONE_LINE_THEN])], [failsOn([fragment], [MOVES, fragment, ONE_LINE_THEN])]);
    assert.deepEqual(recordedFiles(later), [COMMANDS_TEST]);
  });
});

test("25.26 · a weakening is still recorded when it quotes another failing test (another number, one more, swapped, unnumbered, a sibling of a title still held, or one of two unquoted titles of its number), is on another file, or repeats one answered fixed", async () => {
  await withLibrary(async (library, storytree) => {
    const earlier = failsOn([REFUSES, ONE_LINE_THEN]);
    const retitled = failsOn([REFUSES, ONE_LINE_NOW]);
    const shorter = "17.3 · library new writes a record";
    const extra = "17.40 · library retire marks a record retired";
    const cases: Record<string, [Weakening, Weakening | Weakening[], ("accepted" | "fixed")?]> = {
      "another number, a prefix of the retitled one's": [earlier, failsOn([REFUSES, shorter])],
      "one failing test more": [earlier, failsOn([REFUSES, ONE_LINE_NOW, extra])],
      "the two in the other order": [earlier, failsOn([ONE_LINE_NOW, REFUSES])],
      "the earlier title still held while its sibling fails": [earlier, failsOn([REFUSES, SIBLING], [REFUSES, ONE_LINE_THEN, SIBLING])],
      "two unquoted titles of its number held": [earlier, failsOn([REFUSES, ONE_LINE_NOW], [REFUSES, ONE_LINE_NOW, SIBLING])],
      "a retitled test with no number": [failsOn([REFUSES, "library new keeps text"]), failsOn([REFUSES, "library new keeps text byte for byte"])],
      "another file": [earlier, failsOn([REFUSES, ONE_LINE_NOW], [REFUSES, ONE_LINE_NOW], "packages/library/src/door/commands/other.test.ts")],
      "the earlier one answered fixed": [earlier, retitled, "fixed"],
      "another number, folded in an amended-contract weakening": [earlier, commandsAmended(failsOn([REFUSES, shorter]), [REFUSES, shorter])],
    };
    const recorded: Record<string, string[]> = {};
    for (const [name, [first, second, answered]] of Object.entries(cases)) recorded[name] = recordedFiles((await afterAccepted(library, storytree, [first], [second].flat(), answered)).later);
    assert.deepEqual(recorded, Object.fromEntries(Object.entries(cases).map(([name, [, second]]) => [name, recordedFiles([second].flat())])));
  });
});

test("25.26 · hit 8694's weakening folded in an amended-contract weakening is not recorded after hit 8422's was rejected and accepted", async () => {
  await withLibrary(async (library, storytree) => {
    const folded = commandsAmended(failsOn([REFUSES, ONE_LINE_NOW]), [REFUSES, ONE_LINE_NOW]);
    const { later } = await afterAccepted(library, storytree, [failsOn([REFUSES, ONE_LINE_THEN])], folded);
    assert.deepEqual(later.map(({ found }) => found), []);
  });
});

test("25.26 · a fails-on-change weakening quotes its failing tests' titles and the default branch's titles sharing their numbers, in file order, and an amended-contract weakening folding it keeps them", async () => {
  const declared = "7.1 · mounts each declared family";
  const beta = "7.1 · mounts the b family";
  const first = "8.1 · mounts the a family first (\\n or \\r\\n)";
  const check = (title: string, body: string) => `test(${JSON.stringify(title)}, () => { ${body} });`;
  const before = [
    ...MOUNT_HEAD,
    "const DECLARED = [\"a\", \"b\"];",
    check(declared, "assert.deepEqual(mounted(), DECLARED);"),
    check("7.2 · mounts some family", "assert.ok(mounted().length > 0);"),
    check(beta, "assert.ok(mounted().includes(\"b\"));"),
    check(first, "assert.equal(mounted()[0], \"a\");"),
    check("mounts the a family", "assert.ok(mounted().includes(\"a\"));"),
  ].join("\n") + "\n";
  const after = before.replace("[\"a\", \"b\"]", "[\"c\", \"a\", \"b\"]").replace("mounted()[0], \"a\"", "mounted()[0], \"c\"") + check("7.1 · mounts the c family", "assert.ok(mounted().includes(\"c\"));") + "\n";
  const { dir, base } = editedCheckout(before, after);
  write(dir, { "packages/demo/src/mount.mjs": "export const mounted = () => [\"c\", \"a\", \"b\"];\n" });
  try {
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    const failing = report.weakenings.filter(({ kind }) => kind === "fails-on-change");
    assert.equal(failing.length, 1, JSON.stringify(report));
    const one = failing[0]!;
    assert.ok(one.what.includes(`code: "${declared}", "${first}", so the change`), one.what);
    const quotes = { titles: [declared, first], held: [declared, beta, first] };
    assert.deepEqual((one as { quotes?: unknown }).quotes, quotes, JSON.stringify(one));

    const amendments = ["7.1", "8.1"].map((contract): Amendment => ({ plan: "packages/demo/plan.json", folder: "packages/demo", contract, retired: false, line: 1 }));
    const folded = foldAmended([one], amendments, new Map([[one, [{ title: declared, contract: "7.1" }, { title: first, contract: "8.1" }]]]));
    assert.deepEqual(folded.flatMap(({ folds }) => folds ?? []).map((fold) => (fold as { quotes?: unknown }).quotes), [quotes, quotes], JSON.stringify(folded));
  } finally {
    await removeTemp(dir);
  }
});

test("25.11 · a rejection marked no weakening is recorded with the report's confirmation, reads claim no-weakening, and still stands and goes to the next review to judge; one the report does not confirm is refused, naming restoring the test, a real reason and the owner, and writes nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const shown = [
      SHOWN(FROM, "`assert.equal(two(), 2)` is gone", "kept"),
      SHOWN(TO, "`assert.equal(five(), 5)` is gone", "replayed"),
      SHOWN(DROPPED, "`assert.equal(three(), 3)` is gone"),
      SHOWN(SPLIT_FILE, "`assert.equal(two(), 2)` is gone"),
    ];
    const { increment, reviews, hits: [kept, replayed, unconfirmed, elsewhere] } = await weakened(library, storytree, shown);
    const lines = weakeningText({ ran: true, weakenings: shown, tests: shown.map(({ file }) => file), edited: 1, replayed: 1, notRun: [], ms: 1 }).split("\n").filter((line) => line.startsWith("  packages/"));
    assert.deepEqual(lines, [
      `  ${FROM}:1  removed  \`assert.equal(two(), 2)\` is gone  [confirmed: the assertion is made word for word as often as before]`,
      `  ${TO}:1  removed  \`assert.equal(five(), 5)\` is gone  [confirmed: origin/main's version passes on the change's code]`,
      `  ${DROPPED}:1  removed  \`assert.equal(three(), 3)\` is gone`,
      `  ${SPLIT_FILE}:1  removed  \`assert.equal(two(), 2)\` is gone`,
    ]);
    const ledger = await openLedger(storytree);
    const row = async (id: number) => (await ledger.rows(library.name)).hits.find((hit) => hit.id === id)!;

    for (const hit of [unconfirmed!, elsewhere!]) {
      await assert.rejects(ledger.answer(library.name, hit.id, { answer: "rejected", reason: "a move", noWeakening: true }), (error: unknown) => /restore/.test((error as Error).message) && /real reason/.test((error as Error).message) && /owner/.test((error as Error).message));
      assert.equal((await row(hit.id)).answer, "unanswered");
    }
    const reviewer = (await ledger.record({ project: library.name, review: "other#1", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "a.ts", line: 1 }] }] })).hits[0]!;
    await assert.rejects(ledger.answer(library.name, reviewer.id, { answer: "rejected", reason: "a move", noWeakening: true }), (error: unknown) => /restore/.test((error as Error).message) && /real reason/.test((error as Error).message) && /owner/.test((error as Error).message));
    assert.equal((await row(reviewer.id)).answer, "unanswered");

    await ledger.answer(library.name, kept!.id, { answer: "rejected", reason: "a move", noWeakening: true });
    await ledger.answer(library.name, replayed!.id, { answer: "rejected", reason: "retained", noWeakening: true });
    await ledger.answer(library.name, unconfirmed!.id, { answer: "rejected", reason: "the decision moved it" });
    await ledger.answer(library.name, elsewhere!.id, { answer: "fixed" });
    const [keptRow, replayedRow, plainRow] = [await row(kept!.id), await row(replayed!.id), await row(unconfirmed!.id)];
    assert.deepEqual([keptRow.answer, keptRow.claim, keptRow.accepted], ["rejected", "no-weakening", false]);
    assert.match(keptRow.reason!, /^a move/);
    assert.match(keptRow.reason!, /word for word/);
    assert.deepEqual([replayedRow.answer, replayedRow.claim, replayedRow.accepted], ["rejected", "no-weakening", false]);
    assert.match(replayedRow.reason!, /^retained/);
    assert.match(replayedRow.reason!, /origin\/main version passes on the change's code/);
    assert.deepEqual([plainRow.claim, plainRow.reason], [undefined, "the decision moved it"]);

    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id).sort(), [kept!.id, replayed!.id, unconfirmed!.id].sort());
    assert.deepEqual([...(await reviews.brief(library, increment, DIFF)).judge].sort(), [kept!.id, replayed!.id, unconfirmed!.id].sort());
  });
});

test("25.33 · of two weakenings the report lists for one file with the same kind and words in two tests, one confirmed replayed and one not, neither hit is recorded as no weakening, with nothing written, whichever is listed first, and once both are confirmed each is recorded with the confirmation", async () => {
  await withLibrary(async (library, storytree) => {
    const WORDS = "`assert.equal(five(), 5)` is gone";
    const other = (confirms?: "replayed"): Weakening => ({ ...SHOWN(TO, WORDS, confirms), line: 2, test: "8.2 · other pair" });
    const { increment, hits } = await weakened(library, storytree, [SHOWN(TO, WORDS, "replayed"), other()]);
    assert.equal(hits.length, 2, JSON.stringify(hits));
    const ledger = await openLedger(storytree);
    const row = async (id: number) => (await ledger.rows(library.name)).hits.find((hit) => hit.id === id)!;
    const claim = (id: number) => ledger.answer(library.name, id, { answer: "rejected", reason: "a move", noWeakening: true });
    const listing = (iteration: number, weakenings: readonly Weakening[]) => keptAt(storytree, library.name, increment, iteration, { weakenings: { own: { ran: true, weakenings, tests: [TO], edited: 1, replayed: 1, notRun: [], ms: 1 }, outside: [] } });
    const refusesBoth = async (why: string) => {
      for (const { id } of hits) {
        await assert.rejects(claim(id), (error: unknown) => /restore/.test((error as Error).message) && /real reason/.test((error as Error).message) && /owner/.test((error as Error).message), `${why}: hit ${id} was not refused`);
        const refused = await row(id);
        assert.deepEqual([refused.answer, refused.claim, refused.reason], ["unanswered", undefined, undefined], why);
      }
    };

    await refusesBoth("the confirmed entry is listed first");
    await listing(2, [other(), SHOWN(TO, WORDS, "replayed")]);
    await refusesBoth("the unconfirmed entry is listed first");

    await listing(3, [SHOWN(TO, WORDS, "replayed"), other("replayed")]);
    for (const { id } of hits) {
      await claim(id);
      const recorded = await row(id);
      assert.deepEqual([recorded.answer, recorded.claim, recorded.accepted], ["rejected", "no-weakening", false]);
      assert.match(recorded.reason!, /^a move\. .*origin\/main version passes on the change's code/);
    }
  });
});

const passing = (weakenings: readonly Weakening[], tests: readonly string[], passed: readonly string[]): WeakeningReport => ({ ran: true, weakenings, tests, passed, edited: tests.length, replayed: tests.length, notRun: [], ms: 1 });

test("25.11 · a fails-on-change hit rejected and not accepted is refused as no weakening, with nothing written, while the change's newest weakened-test report does not pass its file, and once it does is recorded with the confirmation, still standing and judged by the next review; a later pass clears no other kind of hit", async () => {
  await withLibrary(async (library, storytree) => {
    const fails: Weakening = { file: FROM, line: 1, kind: "fails-on-change", test: "8.1 · pair", what: `${FROM}'s origin/main version fails on the change's code: "8.1 · pair", so the change alters what it protected` };
    const { increment, reviews, hits: [failing, removed] } = await weakened(library, storytree, [fails, SHOWN(TO, "`assert.equal(five(), 5)` is gone")]);
    const ledger = await openLedger(storytree);
    const row = async (id: number) => (await ledger.rows(library.name)).hits.find((hit) => hit.id === id)!;
    const claim = (id: number) => ledger.answer(library.name, id, { answer: "rejected", reason: "the replay passes now", noWeakening: true });
    const unconfirmed = (error: unknown) => /restore/.test((error as Error).message) && /real reason/.test((error as Error).message) && /owner/.test((error as Error).message);
    const refuses = async (id: number, why: string) => {
      const was = await row(id);
      await assert.rejects(claim(id), unconfirmed, why);
      assert.deepEqual(await row(id), was, why);
    };
    const kept = (iteration: number, own: WeakeningReport, outside: readonly { folder: string; report: WeakeningReport }[] = []) => keptAt(storytree, library.name, increment, iteration, { weakenings: { own, outside } });
    await ledger.answer(library.name, failing!.id, { answer: "rejected", reason: "the replay was broken" });
    await ledger.answer(library.name, removed!.id, { answer: "rejected", reason: "the decision moved it" });

    await kept(2, passing([fails], [FROM, TO], [TO]));
    await refuses(failing!.id, "the newest report still lists the file as failing");
    await kept(3, passing([], [FROM, TO], [FROM, TO]));
    await kept(4, passing([], [FROM, TO], [TO]));
    await refuses(failing!.id, "only an older report passed the file, and the newest did not replay it");
    await kept(5, passing([], [TO], [TO]));
    await refuses(failing!.id, "the newest report no longer lists the file");
    await kept(6, passing([], [FROM], [FROM]), [{ folder: "/outside", report: passing([], [FROM], []) }]);
    await refuses(failing!.id, "one report of the newest lists the file and does not pass it");

    await kept(7, passing([], [FROM, TO], [FROM, TO]), [{ folder: "/outside", report: passing([], [TO], [TO]) }]);
    await keptAt(storytree, library.name, increment, 8, {});
    await refuses(removed!.id, "a later pass confirms a fails-on-change hit only");
    await claim(failing!.id);
    const confirmed = await row(failing!.id);
    assert.deepEqual([confirmed.answer, confirmed.claim, confirmed.accepted], ["rejected", "no-weakening", false]);
    assert.match(confirmed.reason!, /^the replay passes now\. .*origin\/main version passes on the change's code/);
    const both = [failing!.id, removed!.id].sort();
    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id).sort(), both);
    assert.deepEqual([...(await reviews.brief(library, increment, DIFF)).judge].sort(), both);
  });
});

test("25.11 · the weakened-test report's text gives one line for each test file whose origin/main version passed its replay, saying it passes on the change's code, whether or not the report lists a weakening", () => {
  for (const weakenings of [[], [SHOWN(TO, "`assert.equal(five(), 5)` is gone")]]) {
    const text = weakeningText(passing(weakenings, [FROM, TO, DROPPED], [FROM, DROPPED]));
    const said = text.split("\n").filter((line) => /origin\/main(?:'s)? version passes on the change's code/.test(line) && line.includes(".test.mjs"));
    assert.deepEqual(said.map((line) => [FROM, TO, DROPPED].filter((file) => line.includes(file)).join()).sort(), [DROPPED, FROM], text);
  }
});

test("25.11 · a weakened-test hit a brief set apart as another branch's, answered rejected as no weakening, is confirmed by the report that found it and recorded with the confirmation", async () => {
  await withLibrary(async (library, storytree) => {
    const dir = branchCheckout();
    try {
      const { increment, reviews, hits: [hit] } = await weakened(library, storytree, [SHOWN(FROM, "`assert.equal(two(), 2)` is gone", "kept")], worktreeChange(dir));
      cutNextLane(dir);
      assert.deepEqual((await reviews.brief(library, increment, worktreeChange(dir))).apart, [1]);

      const ledger = await openLedger(storytree);
      await ledger.answer(library.name, hit!.id, { answer: "rejected", reason: "a move", noWeakening: true });
      const row = (await ledger.rows(library.name)).hits.find(({ id }) => id === hit!.id)!;
      assert.deepEqual([row.answer, row.claim, row.change], ["rejected", "no-weakening", increment]);
      assert.match(row.reason!, /^a move\. The weakened-test report confirms it: .*word for word/);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("25.11 · the quality_answer tool and the `quality answer` verb record a rejection marked no weakening as the ledger does, with --no-weakening on the command line, and refuse one the report does not confirm", async () => {
  await withLibrary(async (library, storytree) => {
    const { hits: [byTool, byVerb, unconfirmed] } = await weakened(library, storytree, [
      SHOWN(FROM, "`assert.equal(two(), 2)` is gone", "kept"),
      SHOWN(TO, "`assert.equal(five(), 5)` is gone", "replayed"),
      SHOWN(DROPPED, "`assert.equal(three(), 3)` is gone"),
    ]);
    const ledger = await openLedger(storytree);
    const row = async (id: number) => (await ledger.rows(library.name)).hits.find((hit) => hit.id === id)!;
    const call = { library, storytree, project: library.name };
    const verb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "answer")!;
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const words = { door: "command", say: (step: { command: string }) => `storytree ${step.command}` } as never;

    await assert.rejects(tools().quality_answer!({ hit: unconfirmed!.id, answer: "rejected", reason: "a move", noWeakening: true }, call), /restore/);
    await assert.rejects(verb.act({ hit: String(unconfirmed!.id), how: "rejected", reason: "a move", "no-weakening": true } as never, context, words), /restore/);
    assert.equal((await row(unconfirmed!.id)).answer, "unanswered");

    await tools().quality_answer!({ hit: byTool!.id, answer: "rejected", reason: "a move", noWeakening: true }, call);
    await verb.act({ hit: String(byVerb!.id), how: "rejected", reason: "retained", "no-weakening": true } as never, context, words);
    assert.deepEqual([(await row(byTool!.id)).claim, (await row(byTool!.id)).answer], ["no-weakening", "rejected"]);
    assert.deepEqual([(await row(byVerb!.id)).claim, (await row(byVerb!.id)).answer], ["no-weakening", "rejected"]);
  });
});

test("25.4 · the weakened-test report and each weakening hit tell the reviewer to judge a rejection sceptically, carry ADR-1352 D1's limit on a flaky-test fix and say a no-weakening claim counts only with the report's confirmation, and never call a weakening with a reason behind it no defect", async () => {
  await withLibrary(async (library, storytree) => {
    const found = SHOWN(FROM, "`assert.equal(two(), 2)` is gone");
    const report: WeakeningReport = { ran: true, weakenings: [found], tests: [FROM], edited: 1, replayed: 1, notRun: [], ms: 1 };
    const { hits: [hit] } = await weakened(library, storytree, [found]);
    for (const text of [weakeningText(report), hit!.found!]) {
      assert.match(text, /sceptic/i);
      assert.match(text, /ADR-1352/);
      assert.match(text, /owner/);
      assert.match(text, /confirm/);
      assert.doesNotMatch(text, /no defect/);
    }
    assert.match(weakeningText(report), /flaky/);
    assert.match(weakeningText(report), /question/);
  });
});

test("25.4 · the weakened-test report's recording sentence says an entry whose earlier hit was rejected and that rejection accepted is listed but not raised again", () => {
  const found = SHOWN(FROM, "`assert.equal(two(), 2)` is gone");
  const report: WeakeningReport = { ran: true, weakenings: [found], tests: [FROM], edited: 1, replayed: 1, notRun: [], ms: 1 };
  const text = weakeningText(report);
  assert.ok(text.includes("Each is recorded as a hit with this review for the implementer to answer, or, when its earlier hit was rejected and that rejection accepted, is listed but not raised again: restore the test, or reject the hit with the reason behind it."), text);
});

const LAUNCHERS = ["systemd-run", "systemctl", "claude", "codex"];

test("25.12 · a replayed test file launches nothing real on the machine the report runs on: systemd-run, systemctl, claude and codex are refused ahead of any other on its PATH, its user service bus points nowhere, and it names no systemd unit (no INVOCATION_ID)", { skip: process.platform === "win32" && "platform:posix: the launchers, refusing and fake, are shell scripts" }, async () => {
  const fakes = mkdtempSync(join(tmpdir(), "qa-weakening-fakes-"));
  const outer = mkdtempSync(join(tmpdir(), "qa-weakening-outer-"));
  const recording = join(outer, "recording");
  const written = join(outer, "bus.json");
  writeFileSync(join(outer, "bus"), "");
  for (const name of LAUNCHERS) {
    writeFileSync(join(fakes, name), `#!/bin/sh\necho ${name} >> "${recording}"\nexit 0\n`);
    chmodSync(join(fakes, name), 0o755);
  }
  const launching = [
    "import { spawnSync } from \"node:child_process\";",
    "import { writeFileSync } from \"node:fs\";",
    "import { test } from \"node:test\";",
    `test("9.1 · launches", () => {`,
    `  for (const name of ${JSON.stringify(LAUNCHERS)}) spawnSync(name, ["--version"], { stdio: "ignore" });`,
    `  const refused = spawnSync("systemd-run", ["--version"], { encoding: "utf8" });`,
    `  writeFileSync(${JSON.stringify(written)}, JSON.stringify({ path: process.env.PATH ?? null, status: refused.status, error: refused.error?.code ?? null, stderr: refused.stderr ?? null, runtime: process.env.XDG_RUNTIME_DIR ?? null, bus: process.env.DBUS_SESSION_BUS_ADDRESS ?? null, unit: process.env.INVOCATION_ID ?? null }));`,
    "});",
  ].join("\n") + "\n";
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-launch-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, { "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }), "packages/demo/src/launch.test.mjs": launching });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  rmSync(join(dir, "packages/demo/src/launch.test.mjs"));
  git("add", "-A");
  git("commit", "-qm", "change");
  const was = { path: process.env["PATH"], runtime: process.env["XDG_RUNTIME_DIR"], bus: process.env["DBUS_SESSION_BUS_ADDRESS"], unit: process.env["INVOCATION_ID"] };
  try {
    process.env["PATH"] = `${fakes}${delimiter}${was.path ?? ""}`;
    process.env["XDG_RUNTIME_DIR"] = outer;
    process.env["DBUS_SESSION_BUS_ADDRESS"] = `unix:path=${join(outer, "bus")}`;
    process.env["INVOCATION_ID"] = "0123456789abcdef0123456789abcdef";
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.equal(report.replayed, 1, JSON.stringify(report));
    assert.ok(existsSync(written), "the replay wrote out nothing");
    const seen = JSON.parse(readFileSync(written, "utf8")) as { path: string | null; status: number | null; error: string | null; stderr: string | null; runtime: string | null; bus: string | null; unit: string | null };
    assert.equal(existsSync(recording) ? readFileSync(recording, "utf8") : "", "");
    assert.equal(seen.error, null, `systemd-run could not be reached: ${seen.error}`);
    assert.ok(seen.status !== null && seen.status !== 0, `systemd-run was not refused: ${seen.status}`);
    assert.match(seen.stderr ?? "", /systemd-run is refused/);
    const entries = (seen.path ?? "").split(delimiter);
    assert.ok(!entries[0]!.startsWith(fakes) && entries[0] !== "", `PATH starts with ${entries[0]}`);
    assert.equal(entries.slice(1).join(delimiter), `${fakes}${delimiter}${was.path ?? ""}`);
    assert.notEqual(seen.runtime, outer);
    assert.ok(seen.runtime === null || !existsSync(seen.runtime), `XDG_RUNTIME_DIR ${seen.runtime} exists`);
    assert.notEqual(seen.bus, `unix:path=${join(outer, "bus")}`);
    const socket = /^unix:path=([^,]+)/.exec(seen.bus ?? "")?.[1];
    assert.ok(socket === undefined || !existsSync(socket), `DBUS_SESSION_BUS_ADDRESS ${seen.bus} names a socket that exists`);
    assert.equal(seen.unit, null, `the replay names the systemd unit ${seen.unit}`);
  } finally {
    for (const [name, value] of [["PATH", was.path], ["XDG_RUNTIME_DIR", was.runtime], ["DBUS_SESSION_BUS_ADDRESS", was.bus], ["INVOCATION_ID", was.unit]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await removeTemp(dir);
    await removeTemp(fakes);
    await removeTemp(outer);
  }
});

const RELATIVE_FROM = "packages/demo/src/health/health-record-fyis.test.mjs";
const RELATIVE_TO = "packages/demo/src/work/telling/verdict-telling.test.mjs";
const HEALTH_MODULE = "packages/demo/src/health/health.mjs";
const LABELS_MODULE = "packages/demo/src/health/labels.mjs";

function relativeMoveCheckout(before: string, after: string, baseFiles: Record<string, string>, changedFiles: Record<string, string>): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-relative-move-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, { "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }), ...baseFiles, [RELATIVE_FROM]: before });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  mkdirSync(dirname(join(dir, RELATIVE_TO)), { recursive: true });
  git("mv", RELATIVE_FROM, RELATIVE_TO);
  write(dir, { ...changedFiles, [RELATIVE_TO]: after });
  git("add", "-A");
  git("commit", "-qm", "move and re-point imports");
  const renamed = git("diff", "--name-status", "-M", base).split("\n");
  assert.ok(renamed.some((line) => line.startsWith("R") && line.endsWith(`\t${RELATIVE_FROM}\t${RELATIVE_TO}`)), renamed.join("\n"));
  return { dir, base };
}

const PURE_MOVE_BEFORE = lines(
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { tellUntold } from \"./health.mjs\";",
  "test(\"5.28 · tells untold health\", () => { assert.deepEqual(tellUntold(\"a\"), [\"a\"]); });",
  "test(\"5.29 · keeps each told turn\", () => { assert.deepEqual(tellUntold(\"b\"), [\"b\"]); assert.equal(tellUntold(\"c\").length, 1); });",
  "test(\"5.30 · reads labels dynamically\", async () => { const { labels } = await import(\"./labels.mjs\"); assert.deepEqual(labels(), [\"a\", \"b\"]); });",
);
const PURE_MOVE_AFTER = PURE_MOVE_BEFORE
  .replace("from \"./health.mjs\"", "from \"../../health/health.mjs\"")
  .replace("import(\"./labels.mjs\")", "import(\"../../health/labels.mjs\")")
  .replace(" assert.equal(tellUntold(\"c\").length, 1);", "");

test("25.13 · a renamed test file's old static and dynamic relative imports are repaired at their own offsets to the changed paths resolving to the same modules, so its pure move's replay passes and a separate removed assertion is confirmed replayed", async () => {
  const { dir, base } = relativeMoveCheckout(PURE_MOVE_BEFORE, PURE_MOVE_AFTER, {
    [HEALTH_MODULE]: "export const tellUntold = (from) => [from];\n",
    [LABELS_MODULE]: "export const labels = () => [\"a\", \"b\"];\n",
  }, {});
  try {
    execFileSync(process.execPath, ["--test", RELATIVE_TO], { cwd: dir, stdio: "pipe" });
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.equal(report.replayed, 1);
    assert.deepEqual(report.notRun, []);
    assert.deepEqual(verdicts(report.weakenings), [{ file: RELATIVE_TO, kind: "removed", confirms: "replayed" }]);
  } finally {
    await removeTemp(dir);
  }
});

const KEPT_HEALTH_TEST = [
  "test(\"32.7 · keeps health records\", () => {",
  "  const health = new HealthRecord();",
  "  assert.deepEqual(health, {});",
  "  assert.equal(Object.keys(health).length, 0);",
  "  assert.deepEqual(labels(), [\"a\", \"b\"]);",
  "});",
];
const API_MOVE_BEFORE = lines(
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { HealthRecord } from \"./health.mjs\";",
  "import { labels } from \"./labels.mjs\";",
  "test(\"32.6 · tells a verified verdict that turns failing\", () => {",
  "  const health = new HealthRecord();",
  "  assert.deepEqual(health.tellUntold(\"from\"), [\"from\"]);",
  "});",
  ...KEPT_HEALTH_TEST,
);
const API_MOVE_AFTER = lines(
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { HealthRecord } from \"../../health/health.mjs\";",
  "import { labels } from \"../../health/labels.mjs\";",
  "import { Flight } from \"./flight.mjs\";",
  "test(\"32.6 · tells a verified verdict that turns failing\", () => {",
  "  const flight = new Flight(new HealthRecord());",
  "  assert.deepEqual(flight.tellUntold(\"from\"), [\"from\"]);",
  "});",
  ...KEPT_HEALTH_TEST,
);

test("25.13 · a renamed test whose old health.tellUntold call changed to flight.tellUntold replays with its old relative import repaired, reporting the named test that fails on the change rather than a whole-file import failure", async () => {
  const { dir, base } = relativeMoveCheckout(API_MOVE_BEFORE, API_MOVE_AFTER,
    {
      [HEALTH_MODULE]: "export class HealthRecord { tellUntold(from) { return [from]; } }\n",
      [LABELS_MODULE]: "export const labels = () => [\"a\", \"b\"];\n",
    },
    {
      [HEALTH_MODULE]: "export class HealthRecord {}\n",
      "packages/demo/src/work/telling/flight.mjs": "export class Flight { constructor(health) { this.health = health; } tellUntold(from) { return [from]; } }\n",
    });
  try {
    execFileSync(process.execPath, ["--test", RELATIVE_TO], { cwd: dir, stdio: "pipe" });
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.equal(report.replayed, 1);
    assert.deepEqual(report.notRun, []);
    assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title, what }) => ({ file, title, what })), [{
      file: RELATIVE_TO,
      title: "32.6 · tells a verified verdict that turns failing",
      what: `${RELATIVE_TO}'s origin/main version fails on the change's code: "32.6 · tells a verified verdict that turns failing", so the change alters what it protected`,
    }]);
  } finally {
    await removeTemp(dir);
  }
});

const STAYING_TEST = "packages/demo/src/cli/report.test.ts";
const CARRIED_TEST = "packages/demo/src/report/told/report.test.ts";
const STEADY_MODULE = "packages/demo/src/cli/steady.mjs";

const HEALTH_SOURCE = lines(
  "export const tellUntold = (from) => [from];",
  "export const HEALTH_KIND = \"health record\";",
  "export const HEALTH_LIMIT = 40;",
  "export const HEALTH_ORDER = [\"first\", \"second\"];",
);
const MODULE_SOURCES = {
  "packages/demo/src/cli/health.mjs": HEALTH_SOURCE,
  "packages/demo/src/cli/labels.mjs": lines("export const labels = () => [\"a\", \"b\"];", "export const LABEL_SEPARATOR = \", \";"),
  "packages/demo/src/cli/names.ts": lines("export const titled = (name: string): string => name.toUpperCase();", "export const NAME_WIDTH: number = 72;"),
  "packages/demo/src/cli/grade.ts": lines("export const grade = (n: number): string => (n > 10 ? \"big\" : \"small\");", "export const GRADE_STEP: number = 10;"),
  [STEADY_MODULE]: lines("export const steady = () => 1;"),
};

const IMPORTS_BEFORE = lines(
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { tellUntold } from \"./health.mjs\";",
  "import { titled } from \"./names\";",
  "import { grade } from \"./grade.js\";",
  "import { steady } from \"./steady.mjs\";",
  "test(\"5.28 · tells untold health\", () => { assert.deepEqual(tellUntold(\"a\"), [\"a\"]); });",
  "test(\"5.29 · titles a name\", () => { assert.equal(titled(\"a\"), \"A\"); });",
  "test(\"5.30 · grades a number\", () => { assert.equal(grade(50), \"big\"); });",
  "test(\"5.31 · reads labels dynamically\", async () => { const { labels } = await import(\"./labels.mjs\"); assert.deepEqual(labels(), [\"a\", \"b\"]); });",
  "test(\"5.32 · stays steady\", () => { assert.equal(steady(), 1); });",
);

function repointed(before: string, specifiers: Record<string, string>): string {
  return Object.entries(specifiers).reduce((text, [from, to]) => {
    assert.ok(text.includes(`"${from}"`), `the old test imports no ${from}`);
    return text.replace(`"${from}"`, `"${to}"`);
  }, before);
}

const STAYING_MOVES: Record<string, string> = {
  "packages/demo/src/cli/health.mjs": "packages/demo/src/health/health.mjs",
  "packages/demo/src/cli/labels.mjs": "packages/demo/src/cli/parts/labels.mjs",
  "packages/demo/src/cli/names.ts": "packages/demo/src/health/titles.ts",
  "packages/demo/src/cli/grade.ts": "packages/demo/src/health/grade.ts",
};
const STAYING_AFTER = repointed(IMPORTS_BEFORE, {
  "./health.mjs": "../health/health.mjs",
  "./labels.mjs": "./parts/labels.mjs",
  "./names": "../health/titles",
  "./grade.js": "../health/grade.js",
});

function modulesMovedCheckout(testTo: string, moves: Record<string, string>, after: string, changed: Record<string, string> = {}): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-modules-moved-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, { "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }), ...MODULE_SOURCES, [STAYING_TEST]: IMPORTS_BEFORE });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  const moved = Object.entries({ ...moves, ...(testTo === STAYING_TEST ? {} : { [STAYING_TEST]: testTo }) });
  for (const [from, to] of moved) {
    mkdirSync(dirname(join(dir, to)), { recursive: true });
    git("mv", from, to);
  }
  write(dir, { ...changed, [testTo]: after });
  git("add", "-A");
  git("commit", "-qm", "move modules and re-point imports");
  const renamed = git("diff", "--name-status", "-M", base).split("\n");
  for (const [from, to] of moved) assert.ok(renamed.some((line) => line.startsWith("R") && line.endsWith(`\t${from}\t${to}`)), renamed.join("\n"));
  return { dir, base };
}

function passesAsChanged(dir: string, file: string): void {
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  execFileSync(process.execPath, ["--import", tsx, "--test", file], { cwd: dir, env, stdio: "pipe" });
}

test("25.27 · a test that stays put, whose only change is its static and dynamic relative imports repointed at modules the change moved to another folder, into a folder below it, renamed and imported with no extension, or moved as TypeScript named .js, is replayed and draws no weakening", async () => {
  const { dir, base } = modulesMovedCheckout(STAYING_TEST, STAYING_MOVES, STAYING_AFTER);
  try {
    passesAsChanged(dir, STAYING_TEST);
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings, []);
    assert.deepEqual(report.notRun, []);
    assert.equal(report.replayed, 1, JSON.stringify(report));
  } finally {
    await removeTemp(dir);
  }
});

test("25.27 · the same module move where a moved module's behaviour changed and the test's assertion on it was loosened is listed as fails-on-change naming that one test, not as a failure to import the file", async () => {
  const before = "assert.deepEqual(tellUntold(\"a\"), [\"a\"]);";
  assert.ok(STAYING_AFTER.includes(before));
  const after = STAYING_AFTER.replace(before, "assert.equal(tellUntold(\"a\")[0], \"a\");");
  const { dir, base } = modulesMovedCheckout(STAYING_TEST, STAYING_MOVES, after, {
    "packages/demo/src/health/health.mjs": HEALTH_SOURCE.replace("=> [from];", "=> [from, \"again\"];"),
  });
  try {
    passesAsChanged(dir, STAYING_TEST);
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.notRun, []);
    assert.equal(report.replayed, 1, JSON.stringify(report));
    assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title, what }) => ({ file, title, what })), [{
      file: STAYING_TEST,
      title: "5.28 · tells untold health",
      what: `${STAYING_TEST}'s origin/main version fails on the change's code: "5.28 · tells untold health", so the change alters what it protected`,
    }]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.27 · a moved test whose only change is its imports repointed, at a module that moved beside it, modules that moved elsewhere and one left where it was, is replayed and draws no weakening", async () => {
  const moves = {
    "packages/demo/src/cli/health.mjs": "packages/demo/src/health/health.mjs",
    "packages/demo/src/cli/labels.mjs": "packages/demo/src/report/told/labels.mjs",
    "packages/demo/src/cli/names.ts": "packages/demo/src/health/titles.ts",
    "packages/demo/src/cli/grade.ts": "packages/demo/src/health/grade.ts",
  };
  const after = repointed(IMPORTS_BEFORE, {
    "./health.mjs": "../../health/health.mjs",
    "./names": "../../health/titles",
    "./grade.js": "../../health/grade.js",
    "./steady.mjs": "../../cli/steady.mjs",
  });
  const { dir, base } = modulesMovedCheckout(CARRIED_TEST, moves, after);
  try {
    passesAsChanged(dir, CARRIED_TEST);
    const report = await weakeningReport(dir, base, { budgetMs: 10 * 60_000 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings, []);
    assert.deepEqual(report.notRun, []);
    assert.equal(report.replayed, 1, JSON.stringify(report));
  } finally {
    await removeTemp(dir);
  }
});

const TRIMMED_TEST = "plugins/demo/src/verbs.test.mjs";
const TRIMMED_BEFORE = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "import { verbs } from \"./verbs.mjs\";",
  "import { risk, level, tag } from \"./risk.mjs\";",
  "test(\"2.1 · lists each verb\", () => { assert.deepEqual(verbs(), [\"a\", \"risk\"]); });",
  "test(\"2.2 · rates a number\", () => { assert.equal(verbs()[0], \"a\"); assert.match(risk(1).text, /one/); assert.equal(verbs().indexOf(\"risk\"), 1); });",
  "test(\"2.3 · levels a number\", () => { assert.equal(level(1), 1); assert.equal(level(2), 2); });",
  "test(\"2.4 · counts the verbs\", () => { assert.equal(verbs()[0], \"a\"); assert.equal(typeof verbs, \"function\"); });",
  "test(\"2.5 · tags the second verb\", () => { assert.equal(verbs()[0], \"a\"); assert.equal(verbs()[1], \"rated\"); assert.equal(verbs()[2], \"hazard-gauge\"); });",
  "test(\"1.1 · rates low\", () => { assert.equal(risk(1).text, \"one\"); });",
].join("\n") + "\n";
const TRIMMED_AFTER = TRIMMED_BEFORE
  .replace("[\"a\", \"risk\"]", "[\"a\"]")
  .replace(" assert.match(risk(1).text, /one/);", "")
  .replace(" assert.equal(verbs().indexOf(\"risk\"), 1);", "")
  .replace(" assert.equal(level(2), 2);", "")
  .replace(" assert.equal(typeof verbs, \"function\");", "")
  .replace(" assert.equal(verbs()[1], \"rated\");", "")
  .replace(" assert.equal(verbs()[2], \"hazard-gauge\");", "")
  .replace("2.1 · lists each verb", "2.1 · lists every verb");
const TRIMMED_TITLE = `${TRIMMED_TEST}:5:1 2.1 · lists each verb`;

function trimmedCheckout(notes: string, before = TRIMMED_BEFORE, after = TRIMMED_AFTER, beside: Record<string, string> = {}): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-trimmed-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const planOf = (contracts: unknown[]) => JSON.stringify({ story: { title: "Demo", description: "Verbs." }, capabilities: [{ title: "1 · Verbs", description: "Lists verbs.", proposed: false, contracts }] }, null, 2) + "\n";
  git("init", "-q");
  write(dir, {
    "plugins/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
    [PLAN]: planOf([contract("1.1 · rates low"), contract("1.2 · rates mid"), contract("1.3 · rates high"), contract("2.1 · lists each verb"), contract("2.2 · rates a number"), contract("2.3 · levels a number"), contract("2.4 · counts the verbs"), contract("2.5 · tags the second verb")]),
    "plugins/demo/src/verbs.mjs": "export const verbs = () => [\"alpha\", \"risk\"];\n",
    "plugins/demo/src/risk.mjs": "export const level = (num) => num;\nexport const tag = `rated`;\nexport const measure = \"hazard-gauge\";\nexport const risk = (num) => ({ text: \"one\", level: level(num) });\n",
    "plugins/demo/src/notes.mjs": notes,
    ...beside,
    [TRIMMED_TEST]: before,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, {
    [PLAN]: planOf([contract("2.1 · lists each verb"), contract("2.2 · rates a number"), contract("2.3 · levels a number"), contract("2.4 · counts the verbs", "Now counted another way."), contract("2.5 · tags the second verb")]),
    "plugins/demo/src/verbs.mjs": "export const verbs = () => [\"alpha\"];\n",
    [TRIMMED_TEST]: after,
  });
  rmSync(join(dir, DELETED_MODULE));
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

const failingTrimmed = async (root: string, tests: readonly string[]) => {
  const old = tests[0] === TRIMMED_TEST && readFileSync(join(root, TRIMMED_TEST), "utf8") === TRIMMED_BEFORE;
  const failing = old ? [TRIMMED_TITLE, `${TRIMMED_TEST}:6:1 2.2 · rates a number`, `${TRIMMED_TEST}:10:1 1.1 · rates low`] : [];
  return { passed: !old, ms: 1, failing };
};

test("25.15 · a kept contract's tests trimmed of assertions on a verb and module the change deletes, one removed, one re-pinned and a failing replay of the old file, fold into one weakening on the retired contract naming each test once and the deleted names, a name a comment still holds counting as deleted", async () => {
  const { dir, base } = trimmedCheckout("// risk was a verb once\nexport const level = (n) => n + 0;\n");
  try {
    const report = await weakeningReport(dir, base, { run: failingTrimmed });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings.filter(({ kind }) => kind === "fails-on-change"), []);
    assert.deepEqual(listed(report.weakenings), [
      { file: PLAN, kind: "amended", test: "1.1" },
      { file: PLAN, kind: "amended", test: "2.4" },
      { file: TRIMMED_TEST, kind: "removed", test: "2.3 · levels a number" },
    ]);
    const folded = report.weakenings.find(({ kind }) => kind === "amended")!;
    assert.equal(folded.line, 1, JSON.stringify(folded));
    const replayed = "its origin/main version fails on the change's code";
    const gone = (assertion: string, subject: string) => `\`${assertion}\` is gone, and no assertion on \`${subject}\` replaces it`;
    assert.equal(folded.what, `contracts 1.1, 1.2 and 1.3 are retired from ${PLAN}, and the change weakens the tests under them: "2.1 · lists every verb" (\`assert.deepEqual(verbs(), ["a"])\` expects \`["a"]\` where it expected \`["a", "risk"]\`; ${replayed}), "2.2 · rates a number" (${gone("assert.match(risk(1).text, /one/)", "risk(1).text")}; ${gone('assert.equal(verbs().indexOf("risk"), 1)', 'verbs().indexOf("risk")')}; ${replayed}), "2.5 · tags the second verb" (${gone('assert.equal(verbs()[1], "rated")', "verbs()[1]")}; ${gone('assert.equal(verbs()[2], "hazard-gauge")', "verbs()[2]")}), "1.1 · rates low" (${replayed}); the change deletes the names \`hazard-gauge\`, \`rated\`, \`risk\`, \`text\``);
    assert.equal(report.weakenings.find(({ test: title }) => title === "2.4")!.what, `contract 2.4 is amended in ${PLAN}, and the change weakens the tests under it: "2.4 · counts the verbs" (${gone('assert.equal(typeof verbs, "function")', "typeof verbs")})`);
  } finally {
    await removeTemp(dir);
  }
});

test("25.15 · a trimmed kept contract's test whose removed assertion names nothing the change deletes, every name in it still held in a source file's code, is listed as before, and a retired contract's test trimmed so is the one weakening without the deleted names", async () => {
  const kind = "assert.equal(kind, \"risk\");";
  const measured = "assert.equal(verbs()[1], \"hazard-gauge\");";
  const before = TRIMMED_BEFORE
    .replace("assert.equal(level(1), 1);", "assert.equal(level(1), ONE);")
    .replace("[\"a\", \"risk\"]); });", `["a"]); ${kind} ${measured} });`)
    .replace("assert.equal(risk(1).text, \"one\"); });", `assert.equal(verbs()[0], "a"); ${kind} });`);
  const { dir, base } = trimmedCheckout("export const kind = \"risk\";\nexport const level = (n) => n + 0;\n", before, before.replaceAll(` ${kind}`, "").replaceAll(` ${measured}`, "").replace("ONE", "UNO"), { "plugins/demo/src/measure.mjs": "export const m = \"hazard-gauge\";\n" });
  try {
    const report = await weakeningReport(dir, base, { run: async () => ({ passed: true, ms: 1, failing: [] }) });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(listed(report.weakenings), [
      { file: PLAN, kind: "amended", test: "1.1" },
      { file: TRIMMED_TEST, kind: "removed", test: "2.1 · lists each verb" },
      { file: TRIMMED_TEST, kind: "removed", test: "2.1 · lists each verb" },
    ]);
    assert.equal(report.weakenings.find(({ kind: found }) => found === "amended")!.what, `contract 1.1 is retired from ${PLAN}, and the change weakens the tests under it: "1.1 · rates low" (\`assert.equal(kind, "risk")\` is gone, and no assertion on \`kind\` replaces it)`);
  } finally {
    await removeTemp(dir);
  }
});

const SECTIONS_SUBJECT = "[...host.querySelectorAll(\".x\")].map((n) => n.id)";
const SECTIONS_BEFORE = [
  "test(\"7.8 · sections\", () => {",
  `  assert.deepEqual(${SECTIONS_SUBJECT}, ["a"]);`,
  "  assert.equal(other(), 1);",
  "});",
].join("\n");

function sectionsAfter(helperBody: string): string {
  return [
    "function shownSections(stage) {",
    `  return ${helperBody};`,
    "}",
    "test(\"7.8 · sections\", () => {",
    "  assert.deepEqual(shownSections(stage), [\"a\"]);",
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
}

test("25.21 · an assertion whose subject moved into a same-file helper it now calls, the helper reading a property off its parameter, is not listed as removed", () => {
  const after = sectionsAfter("[...stage.host.querySelectorAll(\".x\")].map((n) => n.id)");
  assert.deepEqual(scanWeakenings({ [FILE]: SECTIONS_BEFORE }, { [FILE]: after }), []);
});

test("25.21 · an assertion whose subject moved into a local wrapper it now calls with the argument the lost subject had is not listed as removed", () => {
  const before = [
    "test(\"7.9 · merged\", async () => {",
    "  assert.deepEqual(schemaMerged(file), { merged: true }, \"msg\");",
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
  const after = [
    "test(\"7.9 · merged\", async () => {",
    "  const read = (target) => retry(() => schemaMerged(target));",
    "  assert.deepEqual(await read(file), { merged: true }, \"msg\");",
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
  assert.deepEqual(scanWeakenings({ [FILE]: before }, { [FILE]: after }), []);
});

test("25.21 · assertions moved into a same-file helper the test calls, the helper reading the test's locals off a parameter object, are not listed as removed", () => {
  const before = [
    "test(\"7.10 · adds\", async () => {",
    "  const adds = await countAdds();",
    "  assert.equal(adds, 2);",
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
  const after = [
    "async function after(stage, seen) {",
    "  assert.equal(seen.adds, 2);",
    "}",
    "test(\"7.10 · adds\", async () => {",
    "  const seen = { adds: await countAdds() };",
    "  assert.equal(other(), 1);",
    "  await after(stage, seen);",
    "});",
  ].join("\n");
  assert.deepEqual(scanWeakenings({ [FILE]: before }, { [FILE]: after }), []);
});

test("25.21 · a same-file helper holding a different subject than the lost one, or an assertion changed in the move, is still listed as removed", () => {
  const otherSubject = sectionsAfter("[...stage.host.querySelectorAll(\".x\")].map((n) => n.title)");
  const subjectFound = scanWeakenings({ [FILE]: SECTIONS_BEFORE }, { [FILE]: otherSubject });
  assert.deepEqual(subjectFound.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: "7.8 · sections" }]);

  const before = [
    "test(\"7.10 · adds\", async () => {",
    "  const adds = await countAdds();",
    "  assert.equal(adds, 2);",
    "});",
  ].join("\n");
  const changed = [
    "async function after(stage, seen) {",
    "  assert.equal(seen.adds, 3);",
    "}",
    "test(\"7.10 · adds\", async () => {",
    "  const seen = { adds: await countAdds() };",
    "  await after(stage, seen);",
    "});",
  ].join("\n");
  const movedFound = scanWeakenings({ [FILE]: before }, { [FILE]: changed });
  assert.deepEqual(movedFound.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: "7.10 · adds" }]);
});

const SHOWN_EXPRESSION = "[...host.querySelectorAll(\".x\")].map((n) => n.id)";
const SHOWN_RETURNED = "[...stage.host.querySelectorAll(\".x\")].map((n) => n.id)";
const OPENS_TITLE = "7.11 · opens each section";

function opensBefore(assertion: string): string {
  return [
    `test("${OPENS_TITLE}", async () => {`,
    "  const section = async (name) => {",
    "    await clicked(name);",
    `    ${assertion}`,
    "  };",
    "  await section(\"help\");",
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
}

function opensAfter(shown: string, assertion: string): string {
  return [
    shown,
    "function openedSection(stage) {",
    "  return async (name) => {",
    "    await clicked(name);",
    `    ${assertion}`,
    "  };",
    "}",
    `test("${OPENS_TITLE}", async () => {`,
    "  const section = openedSection(stage);",
    "  await section(\"help\");",
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
}

const returning = (expression: string): string => ["function shownSections(stage) {", `  return ${expression};`, "}"].join("\n");
const SHOWN_BEFORE = opensBefore(`assert.deepEqual(${SHOWN_EXPRESSION}, [\`app-\${name}\`]);`);
const SHOWN_HELD = "assert.deepEqual(shownSections(stage), [`app-${name}`]);";

test("25.22 · an assertion moved into a same-file helper, its subject moved into a second one that helper calls, the second reading a property off its parameter, is not listed as removed", () => {
  assert.deepEqual(scanWeakenings({ [FILE]: SHOWN_BEFORE }, { [FILE]: opensAfter(returning(SHOWN_RETURNED), SHOWN_HELD) }), []);
});

test("25.22 · a parameter the second helper's returned expression reads is read as the argument the holding helper's call passes", () => {
  const shown = ["function shownSections(stage, selector) {", "  return [...stage.host.querySelectorAll(selector)].map((n) => n.id);", "}"].join("\n");
  const held = "assert.deepEqual(shownSections(stage, \".x\"), [`app-${name}`]);";
  assert.deepEqual(scanWeakenings({ [FILE]: SHOWN_BEFORE }, { [FILE]: opensAfter(shown, held) }), []);
});

test("25.22 · a call of the second helper that is only part of the held assertion's subject is read as the returned expression there, and the assertion is not listed as removed", () => {
  const before = opensBefore(`assert.equal(${SHOWN_EXPRESSION}.length, 1);`);
  const after = opensAfter(returning(SHOWN_RETURNED), "assert.equal(shownSections(stage).length, 1);");
  assert.deepEqual(scanWeakenings({ [FILE]: before }, { [FILE]: after }), []);
});

test("25.22 · a move through two helpers whose returned expression, matcher or expected value differs from the lost assertion, or whose second helper has several statements, is still listed as removed", () => {
  const changes = {
    "returned expression": opensAfter(returning("[...stage.host.querySelectorAll(\".x\")].map((n) => n.title)"), SHOWN_HELD),
    matcher: opensAfter(returning(SHOWN_RETURNED), "assert.notDeepEqual(shownSections(stage), [`app-${name}`]);"),
    "expected value": opensAfter(returning(SHOWN_RETURNED), "assert.deepEqual(shownSections(stage), [`panel-${name}`]);"),
    "several statements": opensAfter(["function shownSections(stage) {", "  const all = stage.host.querySelectorAll(\".x\");", "  return [...all].map((n) => n.id);", "}"].join("\n"), SHOWN_HELD),
  };
  for (const [changed, after] of Object.entries(changes)) {
    const found = scanWeakenings({ [FILE]: SHOWN_BEFORE }, { [FILE]: after });
    assert.deepEqual(found.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: OPENS_TITLE }], changed);
  }
});

const GATHERED_TITLE = "7.12 · counts adds";

function gathering(declarations: readonly string[], assertion: string, adds: string): string {
  return [
    `test("${GATHERED_TITLE}", async () => {`,
    ...declarations.map((line) => `  ${line}`),
    `  const menu = mount({ add() { ${adds}++; } });`,
    "  await pick(menu);",
    `  ${assertion}`,
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
}

const ADDS_BEFORE = gathering(["let adds = 0;"], "assert.equal(adds, 1);", "adds");

test("25.23 · an assertion on a local the test gathered into an object, under the local's name and beginning with its value, read off that object in the test's own body, is not listed as removed", () => {
  const after = gathering(["const seen = { shown: 0, adds: 0 };"], "assert.equal(seen.adds, 1);", "seen.adds");
  assert.deepEqual(scanWeakenings({ [FILE]: ADDS_BEFORE }, { [FILE]: after }), []);
});

test("25.23 · an assertion on a local or gathered property typed by a cast, a double cast, satisfies or an angle bracket is read as the untyped value, and is not listed as removed", () => {
  const file = "packages/demo/src/grade.test.ts";
  const chosen = (declaration: string, subject: string): string => [
    "test(\"7.13 · chooses\", async () => {",
    `  ${declaration}`,
    `  await choose((name) => ${subject}.push(name));`,
    `  assert.deepEqual(${subject}, ["my-factory"]);`,
    "});",
  ].join("\n");
  const typed = {
    cast: ["const chosen: string[] = [];", "[] as string[]"],
    "double cast": ["const chosen: string[] = [];", "[] as unknown as string[]"],
    satisfies: ["const chosen = [];", "[] satisfies string[]"],
    "angle bracket": ["const chosen = <string[]>[];", "[]"],
  } as const;
  const found = Object.fromEntries(Object.entries(typed).map(([form, [local, property]]) => [form, scanWeakenings({ [file]: chosen(local, "chosen") }, { [file]: chosen(`const seen = { chosen: ${property}, adds: 0 };`, "seen.chosen") }).map(({ what }) => what)]));
  assert.deepEqual(found, { cast: [], "double cast": [], satisfies: [], "angle bracket": [] });
});

test("25.23 · an assertion on a gathered local whose matcher or expected value differs, whose property begins with another value or has another name, or that is read off another object or off one bound with let or var, or whose test still declares the local, is still listed as removed", () => {
  const seen = "const seen = { shown: 0, adds: 0 };";
  const changes = {
    matcher: gathering([seen], "assert.notEqual(seen.adds, 1);", "seen.adds"),
    "expected value": gathering([seen], "assert.equal(seen.adds, 2);", "seen.adds"),
    "initial value": gathering(["const seen = { shown: 0, adds: 1 };"], "assert.equal(seen.adds, 1);", "seen.adds"),
    "property name": gathering([seen], "assert.equal(seen.shown, 1);", "seen.adds"),
    "other object": gathering([seen, "const stats = readStats();"], "assert.equal(stats.adds, 1);", "seen.adds"),
    "local still declared": gathering(["let adds = 0;", seen], "assert.equal(seen.adds, 1);", "adds"),
    "let object": gathering(["let seen = { shown: 0, adds: 0 };"], "assert.equal(seen.adds, 1);", "seen.adds"),
    "var object": gathering(["var seen = { shown: 0, adds: 0 };"], "assert.equal(seen.adds, 1);", "seen.adds"),
    "look-alike name": gathering([seen], "assert.equal(seen_adds, 1);", "seen.adds"),
  };
  for (const [changed, after] of Object.entries(changes)) {
    const found = scanWeakenings({ [FILE]: ADDS_BEFORE }, { [FILE]: after });
    assert.deepEqual(found.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: GATHERED_TITLE }], changed);
  }
});

const READY_TITLE = "7.14 · is ready";
const READY_BEFORE = [
  `test("${READY_TITLE}", async () => {`,
  "  assert.ok(ready(host));",
  "  assert.equal(other(), 1);",
  "});",
].join("\n");
const ASYNC_READY = ["async function isReady(stage) {", "  return ready(stage.host);", "}"].join("\n");

function readyAfter(second: string, assertion: string): string {
  return [
    second,
    "async function checkReady(stage) {",
    `  ${assertion}`,
    "}",
    `test("${READY_TITLE}", async () => {`,
    "  await checkReady(stage);",
    "  assert.equal(other(), 1);",
    "});",
  ].join("\n");
}

test("25.22 · a call of an async second helper with no await gives a promise, not the returned expression, so the lost assertion is still listed as removed", () => {
  const forms = {
    "function declaration": ASYNC_READY,
    "arrow constant": "const isReady = async (stage) => ready(stage.host);",
  };
  const found = Object.fromEntries(Object.entries(forms).map(([form, second]) => [form, scanWeakenings({ [FILE]: READY_BEFORE }, { [FILE]: readyAfter(second, "assert.ok(isReady(stage));") }).map(({ kind, test: title }) => ({ kind, test: title }))]));
  const removed = [{ kind: "removed", test: READY_TITLE }];
  assert.deepEqual(found, { "function declaration": removed, "arrow constant": removed });
});

test("25.22 · an awaited call of an async second helper is read as the returned expression, and the assertion is not listed as removed", () => {
  assert.deepEqual(scanWeakenings({ [FILE]: READY_BEFORE }, { [FILE]: readyAfter(ASYNC_READY, "assert.ok(await isReady(stage));") }), []);
});

test("25.23 · an assertion moved onto the gathered object that gains or changes only its message is not listed as removed", () => {
  const messages = {
    gained: ["assert.equal(adds, 1);", "assert.equal(seen.adds, 1, \"one add\");"],
    changed: ["assert.equal(adds, 1, \"added\");", "assert.equal(seen.adds, 1, \"one add\");"],
  } as const;
  const found = Object.fromEntries(Object.entries(messages).map(([message, [was, is]]) => [message, scanWeakenings({ [FILE]: gathering(["let adds = 0;"], was, "adds") }, { [FILE]: gathering(["const seen = { shown: 0, adds: 0 };"], is, "seen.adds") }).map(({ what }) => what)]));
  assert.deepEqual(found, { gained: [], changed: [] });
});

test("25.22 · a non-async arrow second helper with an expression body is read as that expression, and the assertion is not listed as removed", () => {
  const shown = `const shownSections = (stage) => ${SHOWN_RETURNED};`;
  assert.deepEqual(scanWeakenings({ [FILE]: SHOWN_BEFORE }, { [FILE]: opensAfter(shown, SHOWN_HELD) }), []);
});

test("25.22 · a logical, binary, conditional, unary, cast or satisfies expression the second helper returns is read bracketed where its call is only part of the held subject and bare where the call is the whole subject, and the assertion is not listed as removed", () => {
  const part = "assert.equal(shownSections(stage).length, 1);";
  const moves = {
    logical: ["assert.equal((host.a ?? host.b).length, 1);", "stage.host.a ?? stage.host.b", part],
    binary: ["assert.equal((host.a + host.b).length, 1);", "stage.host.a + stage.host.b", part],
    conditional: ["assert.equal((host.open ? host.a : host.b).length, 1);", "stage.host.open ? stage.host.a : stage.host.b", part],
    unary: ["assert.equal((-host.offset).toFixed(1), \"1.0\");", "-stage.host.offset", "assert.equal(shownSections(stage).toFixed(1), \"1.0\");"],
    cast: ["assert.equal((host.rows as Row[]).length, 1);", "stage.host.rows as Row[]", part],
    satisfies: ["assert.equal((host.rows satisfies Row[]).length, 1);", "stage.host.rows satisfies Row[]", part],
    "whole subject": ["assert.equal(host.a ?? host.b, 1);", "stage.host.a ?? stage.host.b", "assert.equal(shownSections(stage), 1);"],
  } as const;
  const file = "packages/demo/src/grade.test.ts";
  const found = Object.fromEntries(Object.entries(moves).map(([move, [lost, returned, held]]) => [move, scanWeakenings({ [file]: opensBefore(lost) }, { [file]: opensAfter(returning(returned), held) }).map(({ what }) => what)]));
  assert.deepEqual(found, { logical: [], binary: [], conditional: [], unary: [], cast: [], satisfies: [], "whole subject": [] });
});

test("25.22 · a lost assertion reading a property off only the last operand of what the second helper returns is still listed as removed when the held one reads it off the whole", () => {
  const before = opensBefore("assert.equal(host.a ?? host.b.length, 1);");
  const after = opensAfter(returning("stage.host.a ?? stage.host.b"), "assert.equal(shownSections(stage).length, 1);");
  const found = scanWeakenings({ [FILE]: before }, { [FILE]: after });
  assert.deepEqual(found.map(({ kind, test: title }) => ({ kind, test: title })), [{ kind: "removed", test: OPENS_TITLE }]);
});

test("25.22 · a same-file function called in an argument of the second helper's call stays as the argument passed, and the assertion is not listed as removed", () => {
  const firstRow = ["function firstRow(stage) {", "  return stage.rows[0];", "}"].join("\n");
  const shownRow = ["function shownRow(row) {", "  return trimmed(row);", "}"].join("\n");
  const before = [firstRow, opensBefore("assert.equal(trimmed(firstRow(stage)), \"a\");")].join("\n");
  const after = opensAfter([firstRow, shownRow].join("\n"), "assert.equal(shownRow(firstRow(stage)), \"a\");");
  assert.deepEqual(scanWeakenings({ [FILE]: before }, { [FILE]: after }), []);
});

const removedFrom = (before: string, after: string): { kind: string; test: string }[] => scanWeakenings({ [FILE]: before }, { [FILE]: after }).map(({ kind, test: title }) => ({ kind, test: title }));
const lostIn = (title: string) => [{ kind: "removed", test: title }];

test("25.1 · an assertion moved into a same-file helper whose second helper returns an expression with a string differing only in spaces is listed as removed, and one whose string is unchanged is not", () => {
  const moved = (spaced: string) => removedFrom(
    opensBefore("assert.deepEqual([...host.querySelectorAll(\".a  .b\")].map((n) => n.id), [\"c\"]);"),
    opensAfter(returning(`[...stage.host.querySelectorAll("${spaced}")].map((n) => n.id)`), "assert.deepEqual(shownSections(stage), [\"c\"]);"),
  );
  assert.deepEqual({ unchanged: moved(".a  .b"), respaced: moved(".a .b") }, { unchanged: [], respaced: lostIn(OPENS_TITLE) });
});

test("25.22 · the two-helper move is followed with two second helpers in one subject, a held assertion laid over lines, an awaited second helper that is not async, and empty or bare-return functions beside it", () => {
  const hidden = ["function hiddenSections(stage) {", "  return stage.host.hidden;", "}"].join("\n");
  const stubs = ["const noop = () => {};", "function halt() {", "  return;", "}"].join("\n");
  const moves = {
    "two calls": [opensBefore("assert.equal(host.shown.length + host.hidden.length, 2);"), opensAfter([returning("stage.host.shown"), hidden].join("\n"), "assert.equal(shownSections(stage).length + hiddenSections(stage).length, 2);")],
    "over lines": [SHOWN_BEFORE, opensAfter(returning(SHOWN_RETURNED), ["assert.deepEqual(", "      shownSections(stage),", "      [`app-${name}`],", "    );"].join("\n"))],
    "awaited, not async": [opensBefore("assert.ok(await ready(host));"), opensAfter(returning("ready(stage.host)"), "assert.ok(await shownSections(stage));")],
    "empty and bare-return functions": [SHOWN_BEFORE, [stubs, opensAfter(returning(SHOWN_RETURNED), SHOWN_HELD)].join("\n")],
  } as const;
  const found = Object.fromEntries(Object.entries(moves).map(([move, [before, after]]) => [move, removedFrom(before, after)]));
  assert.deepEqual(found, { "two calls": [], "over lines": [], "awaited, not async": [], "empty and bare-return functions": [] });
});

test("25.22 · a helper's assertion that calls no second helper is one held copy, so it covers one of two tests that lost it and the other is still listed as removed", () => {
  const before = ["test(\"7.15 · first\", () => { assert.equal(count, 1); });", "test(\"7.15 · second\", () => { assert.equal(count, 1); });"].join("\n");
  const after = ["function check(stage) { assert.equal(stage.count, 1); }", "test(\"7.15 · first\", () => { check(stage); });", "test(\"7.15 · second\", () => { check(stage); });"].join("\n");
  assert.deepEqual(scanWeakenings({ [FILE]: before }, { [FILE]: after }).map(({ kind }) => kind), ["removed"]);
});

test("25.23 · a local or a gathering object declared inside a callback of the test is not the test's own, so the assertion is still listed as removed", () => {
  const nested = {
    "gathering object in a callback": [ADDS_BEFORE, gathering(["const seen = readStats();", "onPick(() => { const seen = { adds: 0 }; record(seen); });"], "assert.equal(seen.adds, 1);", "seen.adds")],
    "same-named local in a callback": [gathering(["let adds = 5;", "onPick(() => { let adds = 0; record(adds); });"], "assert.equal(adds, 1);", "adds"), gathering(["const seen = { adds: 0 };"], "assert.equal(seen.adds, 1);", "seen.adds")],
  } as const;
  const found = Object.fromEntries(Object.entries(nested).map(([where, [before, after]]) => [where, removedFrom(before, after)]));
  assert.deepEqual(found, { "gathering object in a callback": lostIn(GATHERED_TITLE), "same-named local in a callback": lostIn(GATHERED_TITLE) });
});

test("25.23 · a gathering object's plain properties are read beside a spread or a method, while a computed key is no property of the local's name and is still listed as removed", () => {
  const objects = { spread: "{ ...defaults, adds: 0 }", method: "{ reset() {}, adds: 0 }", "computed key": "{ [adds]: 0 }" };
  const found = Object.fromEntries(Object.entries(objects).map(([shape, object]) => [shape, removedFrom(ADDS_BEFORE, gathering([`const seen = ${object};`], "assert.equal(seen.adds, 1);", "seen.adds"))]));
  assert.deepEqual(found, { spread: [], method: [], "computed key": lostIn(GATHERED_TITLE) });
});

test("25.23 · a longer property name that begins with a gathered one, and itself begins with another value, is still listed as removed", () => {
  const found = Object.fromEntries(["addsTotal", "adds$"].map((longer) => [longer, removedFrom(
    gathering(["let adds = 0;", `let ${longer} = 0;`], `assert.equal(${longer}, 1);`, "adds"),
    gathering([`const seen = { adds: 0, ${longer}: 5 };`], `assert.equal(seen.${longer}, 1);`, "seen.adds"),
  )]));
  assert.deepEqual(found, { addsTotal: lostIn(GATHERED_TITLE), "adds$": lostIn(GATHERED_TITLE) });
});

test("25.23 · a gathered assertion is followed with a `$$` name, the local twice in one subject, values laid over lines, a local declared with no value, and a test with no callback beside it", () => {
  const listed = ["assert.deepEqual(seen.adds, [", "    \"a\",", "    \"b\",", "  ], \"both\");"].join("\n");
  const moves = {
    "$$ name": [gathering(["let $$adds = 0;"], "assert.equal($$adds, 1);", "$$adds"), gathering(["const seen = { $$adds: 0 };"], "assert.equal(seen.$$adds, 1);", "seen.$$adds")],
    "twice in one subject": [gathering(["let adds = 0;"], "assert.ok(adds > 0 && adds < 3);", "adds"), gathering(["const seen = { adds: 0 };"], "assert.ok(seen.adds > 0 && seen.adds < 3);", "seen.adds")],
    "expected value over lines": [gathering(["let adds = [];"], "assert.deepEqual(adds, [\"a\", \"b\"]);", "adds"), gathering(["const seen = { adds: [] };"], listed, "seen.adds")],
    "initial value over lines": [gathering(["let adds = [", "    1,", "  ];"], "assert.equal(adds.length, 1);", "adds"), gathering(["const seen = { adds: [1] };"], "assert.equal(seen.adds.length, 1);", "seen.adds")],
    "local with no value": [ADDS_BEFORE, gathering(["let opened;", "const seen = { adds: 0 };"], "assert.equal(seen.adds, 1);", "seen.adds")],
    "test with no callback": [`${ADDS_BEFORE}\ntest.todo("later");`, `${gathering(["const seen = { adds: 0 };"], "assert.equal(seen.adds, 1);", "seen.adds")}\ntest.todo("later");`],
  } as const;
  const found = Object.fromEntries(Object.entries(moves).map(([move, [before, after]]) => [move, removedFrom(before, after)]));
  assert.deepEqual(found, { "$$ name": [], "twice in one subject": [], "expected value over lines": [], "initial value over lines": [], "local with no value": [], "test with no callback": [] });
});

test("25.23 · a gathered assertion is followed where the change also moves its test to another test file", () => {
  const moved = "packages/demo/src/moved.test.mjs";
  const after = gathering(["const seen = { adds: 0 };"], "assert.equal(seen.adds, 1);", "seen.adds");
  assert.deepEqual(scanWeakenings({ [FILE]: ADDS_BEFORE }, { [FILE]: "", [moved]: after }), []);
});

const readyInline = (assertion: string): string => [`test("${READY_TITLE}", async () => {`, `  ${assertion}`, "  assert.equal(other(), 1);", "});"].join("\n");
const readyThrough = (declared: string, lost: string, held: string) => removedFrom(readyInline(lost), [declared, readyInline(held)].join("\n"));
const SEVERAL_READY = ["async function isReady(stage) {", "  await settled();", "  return ready(stage.host);", "}"].join("\n");

test("25.21 · an assertion whose subject now calls a same-file async function without awaiting it is still listed as removed, whether that function is a declaration, an arrow or a function expression, with one return or several statements, while an awaited call or a non-async function is not listed", () => {
  const forms = {
    "declaration, one return": ASYNC_READY,
    "declaration, several statements": SEVERAL_READY,
    "arrow, expression body": "const isReady = async (stage) => ready(stage.host);",
    "arrow, several statements": ["const isReady = async (stage) => {", "  await settled();", "  return ready(stage.host);", "};"].join("\n"),
    "function expression": ["const isReady = async function (stage) {", "  return ready(stage.host);", "};"].join("\n"),
  };
  const unawaited = Object.fromEntries(Object.entries(forms).map(([form, declared]) => [form, readyThrough(declared, "assert.ok(ready(host));", "assert.ok(isReady(stage));")]));
  const awaited = Object.fromEntries(Object.entries(forms).map(([form, declared]) => [form, readyThrough(declared, "assert.ok(ready(host));", "assert.ok(await isReady(stage));")]));
  const others = {
    "bare assert": readyThrough(ASYNC_READY, "assert(ready(host));", "assert(isReady(stage));"),
    "another call awaited in the subject": readyThrough(ASYNC_READY, "assert.ok(ready(host));", "assert.ok(isReady(stage) && await settled());"),
    "non-async, several statements": readyThrough(["function isReady(stage) {", "  settle();", "  return ready(stage.host);", "}"].join("\n"), "assert.ok(ready(host));", "assert.ok(isReady(stage));"),
  };
  const listed = lostIn(READY_TITLE);
  assert.deepEqual({ unawaited, awaited, others }, {
    unawaited: { "declaration, one return": listed, "declaration, several statements": listed, "arrow, expression body": listed, "arrow, several statements": listed, "function expression": listed },
    awaited: { "declaration, one return": [], "declaration, several statements": [], "arrow, expression body": [], "arrow, several statements": [], "function expression": [] },
    others: { "bare assert": listed, "another call awaited in the subject": listed, "non-async, several statements": [] },
  });
});

test("25.21 · an un-awaited call of a same-file async function is followed only under a matcher that takes the promise, assert.rejects, assert.doesNotReject or expect's resolves and rejects, and is still listed as removed under any other", () => {
  const moves = {
    rejects: [ASYNC_READY, "await assert.rejects(ready(host), /gone/);", "await assert.rejects(isReady(stage), /gone/);"],
    "rejects, given a function": [ASYNC_READY, "await assert.rejects(ready(host), /gone/);", "await assert.rejects(() => isReady(stage), /gone/);"],
    doesNotReject: [SEVERAL_READY, "await assert.doesNotReject(ready(host));", "await assert.doesNotReject(isReady(stage));"],
    "expect resolves": [ASYNC_READY, "await expect(ready(host)).resolves.toBe(true);", "await expect(isReady(stage)).resolves.toBe(true);"],
    "expect resolves not": [ASYNC_READY, "await expect(ready(host)).resolves.not.toBe(false);", "await expect(isReady(stage)).resolves.not.toBe(false);"],
    "expect rejects": [SEVERAL_READY, "await expect(ready(host)).rejects.toThrow(\"gone\");", "await expect(isReady(stage)).rejects.toThrow(\"gone\");"],
    equal: [ASYNC_READY, "assert.equal(ready(host), true);", "assert.equal(isReady(stage), true);"],
    "expect toBe": [ASYNC_READY, "expect(ready(host)).toBe(true);", "expect(isReady(stage)).toBe(true);"],
    "expect not": [ASYNC_READY, "expect(ready(host)).not.toBe(false);", "expect(isReady(stage)).not.toBe(false);"],
    match: [ASYNC_READY, "assert.match(ready(host), /yes/);", "assert.match(isReady(stage), /yes/);"],
  } as const;
  const found = Object.fromEntries(Object.entries(moves).map(([move, [declared, lost, held]]) => [move, readyThrough(declared, lost, held)]));
  const listed = lostIn(READY_TITLE);
  assert.deepEqual(found, { rejects: [], "rejects, given a function": [], doesNotReject: [], "expect resolves": [], "expect resolves not": [], "expect rejects": [], equal: listed, "expect toBe": listed, "expect not": listed, match: listed });
});

const HIDDEN_TITLE = "7.16 · hides Projects";
const HIDDEN = "host.querySelector(\"#app-projects\")!.hasAttribute(\"hidden\")";
const titled = (title: string, ...body: string[]): string => [`test("${title}", () => {`, ...body.map((line) => `  ${line}`), "});"].join("\n");
const listedIn = (before: string, after: string) => scanWeakenings({ "packages/demo/src/grade.test.ts": before }, { "packages/demo/src/grade.test.ts": after }).map(({ kind, line, what }) => ({ kind, line, what }));

test("25.1 · an assertion that only gains a message is not listed as re-pinned to one the change adds above it on the same subject with another expected value, while the same value under another matcher or on another subject does not keep it", () => {
  const found = {
    gained: listedIn(
      titled(HIDDEN_TITLE, "open(\"projects\");", `assert.equal(${HIDDEN}, false);`),
      titled(HIDDEN_TITLE, `assert.equal(${HIDDEN}, true);`, "open(\"projects\");", `assert.equal(${HIDDEN}, false, \"on Projects\");`),
    ),
    "another matcher": listedIn(titled(HIDDEN_TITLE, "assert.equal(count(), 1);"), titled(HIDDEN_TITLE, "assert.notEqual(count(), 1);")),
    "another subject": listedIn(titled(HIDDEN_TITLE, "assert.equal(count(), 1);"), titled(HIDDEN_TITLE, "assert.equal(total(), 1);", "assert.equal(count(), 2);")),
  };
  assert.deepEqual(found, {
    gained: [],
    "another matcher": [{ kind: "loosened", line: 2, what: "`assert.equal(count(), 1)` is loosened to `assert.notEqual(count(), 1)`" }],
    "another subject": [{ kind: "re-pinned", line: 3, what: "`assert.equal(count(), 2)` expects `2` where it expected `1`" }],
  });
});

test("25.1 · of two lost assertions on one subject, only the one whose expected value changed is listed, as re-pinned to the value it changed to, though the one that only gained a message now stands above it", () => {
  const found = {
    "two values": listedIn(
      titled(HIDDEN_TITLE, "assert.equal(count(), 1);", "open();", "assert.equal(count(), 2);"),
      titled(HIDDEN_TITLE, "assert.equal(count(), 2, \"after opening\");", "open();", "assert.equal(count(), 5);"),
    ),
    "one value twice": listedIn(
      titled(HIDDEN_TITLE, "assert.equal(count(), 1);", "open();", "assert.equal(count(), 1);"),
      titled(HIDDEN_TITLE, "assert.equal(count(), 1, \"before opening\");", "open();", "assert.equal(count(), 5);"),
    ),
  };
  assert.deepEqual(found, {
    "two values": [{ kind: "re-pinned", line: 4, what: "`assert.equal(count(), 5)` expects `5` where it expected `1`" }],
    "one value twice": [{ kind: "re-pinned", line: 4, what: "`assert.equal(count(), 5)` expects `5` where it expected `1`" }],
  });
});

const totalling = (returned: string): string => ["function total(stage) {", `  return ${returned};`, "}"].join("\n");
const totalled = (lost: string, held: string) => removedFrom(opensBefore(lost), opensAfter(totalling("stage.a + stage.b"), held));

test("25.22 · an operator expression the second helper returns is read bare where its call stands whole as a call's argument, an array element, a computed property or inside brackets, and bracketed where an operator or a property stands beside it", () => {
  const moves = {
    "only argument": ["assert.equal(Math.round(a + b), 3);", "assert.equal(Math.round(total(stage)), 3);"],
    "first argument": ["assert.equal(Math.max(a + b, 0), 3);", "assert.equal(Math.max(total(stage), 0), 3);"],
    "last argument": ["assert.equal(Math.max(0, a + b), 3);", "assert.equal(Math.max(0, total(stage)), 3);"],
    "only element": ["assert.deepEqual([a + b], [3]);", "assert.deepEqual([total(stage)], [3]);"],
    "middle element": ["assert.deepEqual([0, a + b, 9], [0, 3, 9]);", "assert.deepEqual([0, total(stage), 9], [0, 3, 9]);"],
    "computed member": ["assert.equal(rows[a + b], \"c\");", "assert.equal(rows[total(stage)], \"c\");"],
    "computed key": ["assert.deepEqual({ [a + b]: 1 }, { 3: 1 });", "assert.deepEqual({ [total(stage)]: 1 }, { 3: 1 });"],
    "already in brackets": ["assert.equal((a + b).toFixed(1), \"3.0\");", "assert.equal((total(stage)).toFixed(1), \"3.0\");"],
    "operator after, in an argument": ["assert.equal(Math.round(a + b * 2), 3);", "assert.equal(Math.round(total(stage) * 2), 3);"],
    "operator before, in an argument": ["assert.equal(Math.round(2 * a + b), 3);", "assert.equal(Math.round(2 * total(stage)), 3);"],
    "property after, in an argument": ["assert.equal(Math.round(a + b.length), 3);", "assert.equal(Math.round(total(stage).length), 3);"],
    "operator before, in an element": ["assert.deepEqual([0, 2 * a + b], [0, 3]);", "assert.deepEqual([0, 2 * total(stage)], [0, 3]);"],
  } as const;
  const found = Object.fromEntries(Object.entries(moves).map(([move, [lost, held]]) => [move, totalled(lost, held)]));
  const listed = lostIn(OPENS_TITLE);
  assert.deepEqual(found, {
    "only argument": [], "first argument": [], "last argument": [], "only element": [], "middle element": [], "computed member": [], "computed key": [], "already in brackets": [],
    "operator after, in an argument": listed, "operator before, in an argument": listed, "property after, in an argument": listed, "operator before, in an element": listed,
  });
});

const MINUTE = 60_000;
const GAVE_UP = "gave up after 60 min waiting for a light slot of the heavy-run lock: its queue had not moved in that time";
const SECOND_FILE = "packages/demo/src/moved.test.mjs";

function waiting(clock: { now: number }, waits: readonly number[], gaveUp = false) {
  const runs: { file: string; limit: number }[] = [];
  const run: TestRun = async (_root, tests, limit, _env, given) => {
    const wait = waits[runs.length];
    runs.push({ file: tests[0]!, limit });
    if (wait !== undefined) {
      clock.now += wait;
      given?.waited?.(wait);
      if (gaveUp && runs.length === waits.length) throw new Error(GAVE_UP);
    }
    return { passed: true, ms: 1, failing: [], passing: [] };
  };
  return { run, runs };
}

test("25.25 · a replay's wait for a slot comes off neither the report's three minutes nor its deadline: every edited file is still replayed, a later run keeps its whole time, and the report carries the wait and says it", async () => {
  const { dir, base } = checkout();
  try {
    for (const [limits, whole] of [[{}, 3 * MINUTE], [{ deadline: 10 * MINUTE }, 10 * MINUTE]] as const) {
      const clock = { now: 0 };
      const { run, runs } = waiting(clock, [30 * MINUTE]);
      const report = await weakeningReport(dir, base, { run, now: () => clock.now, ...limits });
      assert.ok(report.ran, JSON.stringify(report));
      assert.deepEqual({ replayed: report.replayed, notRun: report.notRun, waitedMs: report.waitedMs }, { replayed: 2, notRun: [], waitedMs: 30 * MINUTE }, `of ${whole} ms`);
      assert.equal(runs.find(({ file }) => file === SECOND_FILE)!.limit, whole);
      assert.ok(weakeningText(report).includes("waited 30 min for a light slot"), weakeningText(report));
    }
  } finally {
    await removeTemp(dir);
  }
});

test("25.25 · a report finding no weakening says its replay's wait in seconds, rounded, and says nothing of a wait under a second", async () => {
  const { dir, base } = editedCheckout(MOUNT_BEFORE, MOUNT_BEFORE.replace("mounts each declared family", "mounts every declared family"));
  try {
    for (const [ms, carried, said] of [[999, undefined, undefined], [20_600, 20_600, "21 s"]] as const) {
      const report = await weakeningReport(dir, base, { run: waiting({ now: 0 }, [ms]).run });
      assert.ok(report.ran, JSON.stringify(report));
      assert.deepEqual({ weakenings: report.weakenings, replayed: report.replayed, waitedMs: report.waitedMs }, { weakenings: [], replayed: 1, waitedMs: carried }, `${ms} ms`);
      assert.equal(/waited (\d+ \w+) for a light slot/.exec(weakeningText(report))?.[1], said, weakeningText(report));
      if (said === undefined) assert.doesNotMatch(weakeningText(report), /light slot/);
    }
  } finally {
    await removeTemp(dir);
  }
});

test("25.25 · a test brief whose replay waits for a slot past the brief's deadline still makes every replay and judges every mutation report's breaks, and only the report that waited says so", async () => {
  const { dir: own } = checkout();
  const { dir: other } = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      const clock = { now: 0 };
      const shown = await briefWithReports(storytree, brief, own, { run: waiting(clock, [30 * MINUTE]).run, now: () => clock.now, deadline: 5 * MINUTE });
      const weakenings = [shown.weakenings!.own!, shown.weakenings!.outside[0]!.report].map((report) => {
        assert.ok(report.ran, JSON.stringify(report));
        return { replayed: report.replayed, notRun: report.notRun, waitedMs: report.waitedMs };
      });
      assert.deepEqual(weakenings, [
        { replayed: 2, notRun: [], waitedMs: 30 * MINUTE },
        { replayed: 2, notRun: [], waitedMs: undefined },
      ]);
      const mutations = [shown.mutation!, shown.outside![0]!.report].map((report) => {
        assert.ok(report.ran, JSON.stringify(report));
        return { survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun, waitedMs: report.waitedMs };
      });
      const judged = { survivors: ["packages/demo/src/grade.mjs:1"], notRun: [], waitedMs: undefined };
      assert.deepEqual(mutations, [judged, judged]);
      assert.equal(shown.text.split("for a light slot").length - 1, 1, shown.text);
      assert.ok(shown.text.includes("waited 30 min for a light slot"), shown.text);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("25.25 · a test brief's weakened-test report that gives up waiting for a slot is not run, its reason giving the refusal and the total it waited, and that wait leaves the mutation report's breaks judged", async () => {
  const { dir } = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      const clock = { now: 0 };
      const shown = await briefWithReports(storytree, brief, dir, { run: waiting(clock, [20 * MINUTE, 60 * MINUTE], true).run, now: () => clock.now, deadline: 5 * MINUTE });
      const own = shown.weakenings!.own!;
      assert.ok(!own.ran, JSON.stringify(own));
      assert.ok(own.reason.includes(GAVE_UP), own.reason);
      assert.ok(own.reason.includes("waited 80 min for a light slot"), own.reason);
      assert.ok(shown.text.includes(weakeningText(own)), shown.text);
      const mutation = shown.mutation!;
      assert.ok(mutation.ran, JSON.stringify(mutation));
      assert.deepEqual({ survivors: mutation.survivors.map(({ file, line }) => `${file}:${line}`), notRun: mutation.notRun, waitedMs: mutation.waitedMs }, { survivors: ["packages/demo/src/grade.mjs:1"], notRun: [], waitedMs: undefined });
    });
  } finally {
    await removeTemp(dir);
  }
});

const logging = (assertions: readonly string[]): string => ["test(\"3.1 · logs\", () => {", ...assertions.map((assertion) => `  ${assertion};`), "});"].join("\n") + "\n";
const listedFor = (before: readonly string[], after: readonly string[]): string[] => scanWeakenings({ [FILE]: logging(before) }, { [FILE]: logging(after) }).map(({ what }) => what);
const listedForEach = (changes: Readonly<Record<string, readonly [readonly string[], readonly string[]]>>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(changes).map(([change, [before, after]]) => [change, listedFor(before, after)]));
const someLine = (text: string, list = "log"): string => `assert.ok(${list}.some((line) => line.includes(${text})))`;
const goneUnreplaced = (assertion: string, subject = assertion.slice(assertion.indexOf("(") + 1, assertion.lastIndexOf(")"))): string => `\`${assertion}\` is gone, and no assertion on \`${subject}\` replaces it`;
const DISK_FULL = someLine("\"disk full\"");
const WHOLE_LOG = "assert.deepEqual(log, [\"started\", \"error: disk full\"])";

test("25.28 · an includes check on a list, replaced by an added deepEqual, deepStrictEqual, toEqual or toStrictEqual of that list with an array one item of which holds the text, or for list.includes(text) is the text, is not listed as removed", () => {
  const changes: Record<string, readonly [readonly string[], readonly string[]]> = {
    "some, deepEqual": [[DISK_FULL], [WHOLE_LOG]],
    "bare assert, deepStrictEqual": [["assert(log.some((entry) => entry.includes(\"disk full\")))"], ["assert.deepStrictEqual(log, [\"error: disk full\", \"stopped\"])"]],
    "some with a message, expect toEqual": [["assert.ok(log.some((line) => line.includes(\"disk full\")), \"the error is logged\")"], ["expect(log).toEqual([\"error: disk full\"])"]],
    "toStrictEqual on a property": [[someLine("\"disk full\"", "run.log")], ["expect(run.log).toStrictEqual([\"error: disk full\"])"]],
    "the text written with other quotes": [[someLine("'no \"tmp\" folder'")], ["assert.deepEqual(log, [\"error: no \\\"tmp\\\" folder\"])"]],
    "a text within a template item's own words": [[DISK_FULL], ["assert.deepEqual(log, [`${level}: disk full`])"]],
    "a template with the same expression": [[someLine("`took ${ms} ms`")], ["assert.deepEqual(log, [`job took ${ms} ms in all`])"]],
    "list.includes, the text an item": [["assert.ok(log.includes(\"a\"))"], ["assert.deepEqual(log, [\"b\", \"a\"])"]],
    "list.includes of a template, the template an item": [["assert(log.includes(`took ${ms} ms`))"], ["assert.deepEqual(log, [`took ${ms} ms`])"]],
  };
  assert.deepEqual(listedForEach(changes), Object.fromEntries(Object.keys(changes).map((change) => [change, []])));
});

test("25.28 · one added exact comparison replaces every includes check whose text one of its items holds, even where it also re-pins an older comparison, and each check it does not answer is still listed as removed", () => {
  const started = someLine("\"started\"");
  const stopped = someLine("\"stopped\"");
  const other = someLine("\"disk full\"", "seen");
  const split = someLine("\"started error\"");
  const contained = "assert.ok(log.includes(\"disk full\"))";
  const changes: Record<string, readonly [readonly string[], readonly string[]]> = {
    "two checks": [[started, DISK_FULL], [WHOLE_LOG]],
    "a text no item holds": [[started, stopped, DISK_FULL], [WHOLE_LOG]],
    "a text spread over two items": [[DISK_FULL, split], ["assert.deepEqual(log, [\"started\", \"error: disk full\"])"]],
    "a check on another list": [[DISK_FULL, other], [WHOLE_LOG]],
    "list.includes of a text an item only contains": [[DISK_FULL, contained], [WHOLE_LOG]],
    "a re-pinned comparison": [["assert.deepEqual(log, [\"disk full\"])", DISK_FULL], [WHOLE_LOG]],
  };
  assert.deepEqual(listedForEach(changes), {
    "two checks": [],
    "a text no item holds": [goneUnreplaced(stopped)],
    "a text spread over two items": [goneUnreplaced(split)],
    "a check on another list": [goneUnreplaced(other)],
    "list.includes of a text an item only contains": [goneUnreplaced(contained)],
    "a re-pinned comparison": ["`assert.deepEqual(log, [\"started\", \"error: disk full\"])` expects `[\"started\", \"error: disk full\"]` where it expected `[\"disk full\"]`"],
  });
});

test("25.28 · an includes check is still listed as removed where the only comparison holding its text was already in the test, is in another test, is not an exact one of that list with an array written out in the call, or holds the text in no item's own words, or where the check is negated, is held to false by equal or toBe, is not that some line of the list includes the text, gives includes a second argument or the some callback a second parameter, or is list.includes of a value that is not a string or template", () => {
  const unchanged: Record<string, readonly [string, readonly string[]]> = {
    "a comparison the test already made": [DISK_FULL, [WHOLE_LOG]],
  };
  const replacing: Record<string, readonly [string, string]> = {
    "another list": [DISK_FULL, "assert.deepEqual(run.log, [\"error: disk full\"])"],
    "a partial comparison": [DISK_FULL, "assert.partialDeepStrictEqual(log, [\"error: disk full\"])"],
    "a negated comparison": [DISK_FULL, "expect(log).not.toEqual([\"error: disk full\"])"],
    "an array named elsewhere": [DISK_FULL, "assert.deepEqual(log, DISK_FULL_LOG)"],
    "the text only in a call's argument": [DISK_FULL, "assert.deepEqual(log, [render(\"disk full\")])"],
    "the text only in a template's expression": [DISK_FULL, "assert.deepEqual(log, [`error: ${reason(\"disk full\")}`])"],
    "a template with another expression": [someLine("`took ${ms} ms`"), "assert.deepEqual(log, [`took ${ms + 1} ms`])"],
    "a negated check": ["assert.ok(!log.some((line) => line.includes(\"disk full\")))", WHOLE_LOG],
    "every line": ["assert.ok(log.every((line) => line.includes(\"disk full\")))", WHOLE_LOG],
    "another value includes the text": ["assert.ok(log.some((line) => other.includes(\"disk full\")))", WHOLE_LOG],
    "list.includes from a position": ["assert.ok(log.includes(\"error: disk full\", 1))", WHOLE_LOG],
    "a line's includes from a position": ["assert.ok(log.some((line) => line.includes(\"disk full\", 7)))", WHOLE_LOG],
    "a callback reading the line's index": ["assert.ok(log.some((line, at) => line.includes(`step ${at}`)))", "assert.deepEqual(log, [`step ${at}`])"],
    "list.includes of a value": ["assert.ok(log.includes(first))", "assert.deepEqual(log, [first])"],
  };
  const changes: Record<string, readonly [readonly string[], readonly string[]]> = {
    ...Object.fromEntries(Object.entries(unchanged).map(([change, [lost, kept]]) => [change, [[lost, ...kept], kept] as const])),
    ...Object.fromEntries(Object.entries(replacing).map(([change, [lost, added]]) => [change, [[lost], [added]] as const])),
  };
  const lost = Object.entries({ ...unchanged, ...replacing }).map(([change, [assertion]]) => [change, [goneUnreplaced(assertion)]]);
  assert.deepEqual(listedForEach(changes), Object.fromEntries(lost));
  const noLine = "assert.equal(log.some((line) => line.includes(\"disk full\")), false)";
  const absent = "expect(log.includes(\"a\")).toBe(false)";
  assert.deepEqual(listedForEach({ "equal false": [[noLine], [WHOLE_LOG]], "toBe false": [[absent], ["assert.deepEqual(log, [\"a\"])"]] }), {
    "equal false": [goneUnreplaced(noLine, "log.some((line) => line.includes(\"disk full\"))")],
    "toBe false": [goneUnreplaced(absent, "log.includes(\"a\")")],
  });
  const elsewhere = (first: readonly string[], second: readonly string[]): string => logging(first) + logging(second).replace("3.1 · logs", "3.2 · other logs");
  assert.deepEqual(scanWeakenings({ [FILE]: elsewhere([DISK_FULL], []) }, { [FILE]: elsewhere([], [WHOLE_LOG]) }).map(({ test: title, what }) => ({ title, what })), [{ title: "3.1 · logs", what: goneUnreplaced(DISK_FULL) }]);
});

const saying = (expected: string): string => `assert.deepEqual(said(), ${expected})`;
const repinned = (was: string, now: string, assertion = saying): string => `\`${assertion(now)}\` expects \`${now}\` where it expected \`${was}\``;
const respellings = (changes: Readonly<Record<string, readonly [string, string]>>): Record<string, readonly [readonly string[], readonly string[]]> =>
  Object.fromEntries(Object.entries(changes).map(([change, [was, now]]) => [change, [[saying(was)], [saying(now)]] as const]));
const noneListed = (changes: Readonly<Record<string, unknown>>): Record<string, string[]> => Object.fromEntries(Object.keys(changes).map((change) => [change, []]));
const eachRepinned = (changes: Readonly<Record<string, readonly [string, string]>>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(changes).map(([change, [was, now]]) => [change, [repinned(was, now)]]));

test("25.29 · an expected value respelled through map, flatMap, flat, concat, slice, reverse, sort without a comparator or join on an array, or split, concat, slice, trim, toUpperCase or toLowerCase on a string, to a strictly equal value is not listed as re-pinned", () => {
  const changes: Record<string, readonly [string, string]> = {
    "map and split, the friction's respelling": ["[[\"library\", \"read\"], [\"question\", \"new\"]]", "[\"library read\", \"question new\"].map((said) => said.split(\" \"))"],
    "flatMap": ["[\"library\", \"read\", \"question\", \"new\"]", "[\"library read\", \"question new\"].flatMap((said) => said.split(\" \"))"],
    "flatMap flattening one level only": ["[[\"a\"], [\"b\"]]", "[\"a\", \"b\"].flatMap((name) => [[name]])"],
    "flat": ["[\"a\", \"b\", [\"c\"]]", "[[\"a\"], [\"b\", [\"c\"]]].flat()"],
    "flat to a depth": ["[\"a\", \"b\", \"c\"]", "[[\"a\"], [\"b\", [\"c\"]]].flat(2)"],
    "concat of arrays and values": ["[\"a\", \"b\", \"c\", [\"d\"]]", "[\"a\"].concat([\"b\"], \"c\", [[\"d\"]])"],
    "slice of an array from a position": ["[\"b\", \"c\"]", "[\"a\", \"b\", \"c\"].slice(1)"],
    "slice of an array from the end": ["[\"b\"]", "[\"a\", \"b\", \"c\"].slice(-2, -1)"],
    "reverse": ["[\"b\", \"a\"]", "[\"a\", \"b\"].reverse()"],
    "sort, which orders numbers as text": ["[1, 10, 9]", "[10, 9, 1].sort()"],
    "join with a separator": ["\"library read\"", "[\"library\", \"read\"].join(\" \")"],
    "join with none": ["\"a,b\"", "[\"a\", \"b\"].join()"],
    "split with a limit": ["[\"a\", \"b\"]", "\"a,b,c\".split(\",\", 2)"],
    "concat of strings and a number": ["\"library read 2\"", "\"library\".concat(\" read \", 2)"],
    "slice of a string": ["\"read\"", "\"library read\".slice(8)"],
    "slice of a string from the end": ["\"rea\"", "\"library read\".slice(-4, -1)"],
    "trim": ["\"read\"", "\" \\t read \\n\".trim()"],
    "toUpperCase": ["\"GET\"", "\"Get\".toUpperCase()"],
    "toLowerCase": ["\"get\"", "\"Get\".toLowerCase()"],
    "one call on another's result": ["\"B A\"", "\"a,b\".split(\",\").reverse().join(\" \").toUpperCase()"],
  };
  assert.deepEqual(listedForEach(respellings(changes)), noneListed(changes));
});

test("25.29 · an expected literal, object, template or signed number spelled another way but strictly equal, and one built by callbacks that take an index or are nested, is not listed as re-pinned", () => {
  const changes: Record<string, readonly [string, string]> = {
    "a string's quotes": ["\"say \\\"hi\\\"\"", "'say \"hi\"'"],
    "a string's escapes": ["\"A\"", "\"\\u0041\""],
    "a number's digits": ["1000", "1_000"],
    "a big integer's digits": ["10n", "0xan"],
    "null and booleans": ["[null, true, false]", "[null].concat(true, false)"],
    "a plus sign": ["[-3, 3]", "[-3, +3]"],
    "a minus sign": ["-255", "-0xff"],
    "a negation": ["false", "!true"],
    "an object's keys reordered": ["{ name: \"a\", size: 1 }", "{ size: 1, name: \"a\" }"],
    "an object's keys quoted": ["{ name: \"a\", 1: \"b\" }", "{ \"name\": \"a\", \"1\": \"b\" }"],
    "an object holding calls": ["[{ said: [\"a\", \"b\"] }]", "[{ said: \"a b\".split(\" \") }]"],
    "a plain template": ["\"question new\"", "`question new`"],
    "a template's escapes": ["\"a\\nb\"", "`a\\nb`"],
    "a template of values": ["\"question new -1\"", "`question ${\"new\"} ${-1}`"],
    "a callback's index": ["[\"0 a\", \"1 b\"]", "[\"a\", \"b\"].map((name, at) => `${at} ${name}`)"],
    "a callback returning an object": ["[{ name: \"a\", at: 0 }, { name: \"b\", at: 1 }]", "[\"a\", \"b\"].map((name, at) => ({ name, at: at }))"],
    "a nested callback reading the outer one's parameter": ["[[\"a1\", \"a2\"], [\"b1\", \"b2\"]]", "[\"a\", \"b\"].map((outer) => [\"1\", \"2\"].map((inner) => outer.concat(inner)))"],
    "a nested callback shadowing the outer one's parameter": ["[[\"A\", \"B\"]]", "[\"a b\"].map((said) => said.split(\" \").map((said) => said.toUpperCase()))"],
  };
  assert.deepEqual(listedForEach(respellings(changes)), noneListed(changes));
});

test("25.29 · an equal respelling is not listed under each assert and expect matcher that states an expected value, and where one subject has two, it answers the old value it equals, leaving the other listed", () => {
  const was = "[\"a b\"]";
  const now = "[\"a\", \"b\"].join(\" \").split(\",\")";
  const matchers: Record<string, (expected: string) => string> = {
    "assert.equal": (expected) => `assert.equal(said(), ${expected})`,
    "assert.strictEqual": (expected) => `assert.strictEqual(said(), ${expected})`,
    "assert.deepStrictEqual with a message": (expected) => `assert.deepStrictEqual(said(), ${expected}, "said")`,
    "assert.partialDeepStrictEqual": (expected) => `assert.partialDeepStrictEqual(said(), ${expected})`,
    "assert.notDeepEqual": (expected) => `assert.notDeepEqual(said(), ${expected})`,
    "expect toBe": (expected) => `expect(said()).toBe(${expected})`,
    "expect toEqual": (expected) => `expect(said()).toEqual(${expected})`,
    "expect toStrictEqual": (expected) => `expect(said()).toStrictEqual(${expected})`,
    "expect not.toEqual": (expected) => `expect(said()).not.toEqual(${expected})`,
  };
  const changes: Record<string, readonly [readonly string[], readonly string[]]> = {
    ...Object.fromEntries(Object.entries(matchers).map(([matcher, assertion]) => [matcher, [[assertion(was)], [assertion(now)]] as const])),
    "expect toHaveLength": [["expect(said()).toHaveLength(2)"], ["expect(said()).toHaveLength(+2)"]],
  };
  assert.deepEqual(listedForEach(changes), noneListed(changes));
  assert.deepEqual(listedFor([saying("1"), saying("2")], [saying("+2"), saying("3")]), [repinned("1", "3")]);
});

test("25.29 · an expected value respelled to one that differs, in type, order, sign, keys or what a call returns, is still listed as re-pinned", () => {
  const changes: Record<string, readonly [string, string]> = {
    "a number for a string": ["1", "\"1\""],
    "a number for a big integer": ["1n", "1"],
    "another item": ["[\"a\", \"b\"]", "[\"a\", \"c\"].concat()"],
    "another order": ["[\"a\", \"b\"]", "[\"b\", \"a\"]"],
    "another order by reverse": ["[\"a\", \"b\"]", "[\"a\", \"b\"].reverse()"],
    "numbers sorted as text": ["[1, 9, 10]", "[10, 9, 1].sort()"],
    "a minus sign added": ["1", "-1"],
    "a minus zero": ["0", "-0"],
    "a plus for a minus": ["[-3]", "[+3]"],
    "a negation": ["true", "!true"],
    "an object's value": ["{a: 1, b: 2}", "{b: 2, a: 3}"],
    "an object's extra key": ["{a: 1}", "{a: 1, b: null}"],
    "an object's lost key": ["{a: 1, b: 2}", "{a: 1}"],
    "a template's value": ["\"a b\"", "`a ${\"c\"}`"],
    "a map callback's result": ["[\"a1\"]", "[\"a\"].map((name) => name.concat(2))"],
    "a map callback's index": ["[\"a1\", \"b2\"]", "[\"a\", \"b\"].map((name, at) => name.concat(at))"],
    "a flatMap one level deep": ["[\"a\"]", "[\"a\"].flatMap((name) => [[name]])"],
    "a flat one level deep": ["[\"a\", \"b\"]", "[\"a\", [[\"b\"]]].flat()"],
    "a concat that keeps an inner list": ["[1, 2]", "[1].concat([[2]])"],
    "a slice of an array": ["[\"a\", \"b\"]", "[\"a\", \"b\", \"c\"].slice(1)"],
    "a join with the default separator": ["\"a b\"", "[\"a\", \"b\"].join()"],
    "a split": ["[\"a b\"]", "\"a b\".split(\" \")"],
    "a string concat in another order": ["\"ab\"", "\"b\".concat(\"a\")"],
    "a string slice": ["\"read\"", "\"library read\".slice(7)"],
    "a trim": ["\" a \"", "\" a \".trim()"],
    "an upper case": ["\"Get\"", "\"get\".toUpperCase()"],
    "a lower case": ["\"Get\"", "\"GET\".toLowerCase()"],
  };
  assert.deepEqual(listedForEach(respellings(changes)), eachRepinned(changes));
});

test("25.29 · an expected value built from a name, another call, a comparator, a regular expression, a spread, an operator, a callback that is not a plain arrow returning one value, a computed or __proto__ key, an optional call or a call that would throw is still listed as re-pinned, however equal it looks", () => {
  const changes: Record<string, readonly [string, string]> = {
    "a name": ["[\"a\", \"b\"]", "[FIRST, \"b\"]"],
    "a name in a callback": ["[\"a\"]", "[\"a\"].map((name) => FIRST)"],
    "a name in a template": ["\"a b\"", "`a ${SECOND}`"],
    "a shorthand name": ["{a: 1}", "{a}"],
    "a member": ["2", "\"ab\".length"],
    "filter": ["[\"a\"]", "[\"a\"].filter((name) => name)"],
    "repeat": ["\"aa\"", "\"a\".repeat(2)"],
    "replace": ["\"a b\"", "\"a-b\".replace(\"-\", \" \")"],
    "a global function": ["\"1\"", "String(1)"],
    "a static method": ["[\"a\"]", "Object.keys({a: 1})"],
    "a sort with a comparator": ["[\"a\", \"b\"]", "[\"a\", \"b\"].sort(() => 0)"],
    "a split on a regular expression": ["[\"a\", \"b\"]", "\"a b\".split(/ /)"],
    "an array spread": ["[\"a\", \"b\"]", "[...[\"a\"], \"b\"]"],
    "an object spread": ["{a: 1}", "{...{a: 1}}"],
    "a spread argument": ["\"ab\"", "\"a\".concat(...[\"b\"])"],
    "an added pair of strings": ["\"ab\"", "\"a\" + \"b\""],
    "an added pair of numbers": ["2", "1 + 1"],
    "a condition": ["1", "true ? 1 : 2"],
    "a block body": ["[[\"a\", \"b\"]]", "[\"a b\"].map((said) => {return said.split(\" \");})"],
    "a function expression": ["[\"a\"]", "[\"a\"].map(function (name) {return name;})"],
    "a named callback": ["[\"1\"]", "[1].map(String)"],
    "a destructured array parameter": ["[\"a\"]", "[[\"a\", \"b\"]].map(([first]) => first)"],
    "a destructured object parameter": ["[\"a\"]", "[{name: \"a\"}].map(({name}) => name)"],
    "a defaulted parameter": ["[\"a\"]", "[\"a\"].map((name = \"b\") => name)"],
    "a rest parameter": ["[[\"a\"]]", "[\"a\"].map((...all) => all.slice(0, 1))"],
    "an async callback": ["[\"a\"]", "[\"a\"].map(async (name) => name)"],
    "a computed key": ["{a: 1}", "{[\"a\"]: 1}"],
    "a __proto__ key beside the others": ["{a: 1}", "{a: 1, __proto__: 1}"],
    "a __proto__ key on both sides": ["{__proto__: null, a: 1}", "{a: 1, __proto__: null}"],
    "an optional call": ["[\"a\", \"b\"]", "\"a b\"?.split(\" \")"],
    "an optional method": ["\"A\"", "\"a\".toUpperCase?.()"],
    "an array's call on a string": ["\"ba\"", "\"ab\".reverse()"],
    "a string's call on an array": ["\"a\"", "[\"a\"].trim()"],
    "a map with no callback": ["[\"a\"]", "[\"a\"].map()"],
    "a callback that would throw": ["[\"1\"]", "[1].map((one) => one.trim())"],
    "a call on null": ["\"a\"", "null.trim()"],
  };
  assert.deepEqual(listedForEach(respellings(changes)), eachRepinned(changes));
});

test("25.29 · an equal respelling made under another matcher or on another subject does not keep the lost assertion, which is listed as re-pinned or loosened as before", () => {
  const was = "assert.equal(count(), 1)";
  const changed = "assert.equal(count(), 2)";
  const listed = "`assert.equal(count(), 2)` expects `2` where it expected `1`";
  assert.deepEqual(listedForEach({
    "another matcher": [[was], [changed, "assert.strictEqual(count(), +1)"]],
    "another subject": [[was], [changed, "assert.equal(total(), +1)"]],
    "a looser matcher": [[was], ["assert.notEqual(count(), +1)"]],
  }), {
    "another matcher": [listed],
    "another subject": [listed],
    "a looser matcher": ["`assert.equal(count(), 1)` is loosened to `assert.notEqual(count(), +1)`"],
  });
});

const swappedForEach = (changes: Readonly<Record<string, readonly [string, string, ...string[]]>>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(changes).map(([change, [was, now]]) => [change, listedFor([was], [now])]));
const eachGone = (changes: Readonly<Record<string, readonly [string, string, string]>>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(changes).map(([change, [was, , subject]]) => [change, [goneUnreplaced(was, subject)]]));
const PATCHED = "assert.deepEqual(patchEdits(patch), edits)";
const PATCHED_IN_FOLDER = "assert.deepEqual(patchEdits(patch, SESSION_FOLDER), edits)";

test("25.34 · an asserted call that gains one argument or several after the old ones, awaited as before, with the same matcher and expected value, is not listed", () => {
  const changes: Record<string, readonly [string, string]> = {
    "the friction's own call": [PATCHED, PATCHED_IN_FOLDER],
    "several arguments": ["assert.equal(grade(5), \"big\")", "assert.equal(grade(5, scale, {strict: true}), \"big\")"],
    "no old arguments": ["assert.deepEqual(list(), [\"a\"])", "assert.deepEqual(list(root), [\"a\"])"],
    "a method": ["assert.equal(store.count(\"open\"), 3)", "assert.equal(store.count(\"open\", since), 3)"],
    "an awaited call": ["assert.equal(await count(db), 3)", "assert.equal(await count(db, \"demo\"), 3)"],
    "a call re-wrapped over lines": [PATCHED, "assert.deepEqual(\n    patchEdits(\n      patch,\n      SESSION_FOLDER,\n    ),\n    edits,\n  )"],
    "a list argument kept": ["assert.equal(total([1, 2]), 3)", "assert.equal(total([1, 2], 0), 3)"],
    "a string respelled in other quotes": ["assert.equal(grade(5), 'big')", "assert.equal(grade(5, scale), \"big\")"],
    "a list respelled in other quotes": ["assert.deepEqual(list(), ['a', 'b'])", "assert.deepEqual(list(root), [\"a\", \"b\"])"],
    "a number respelled under expect": ["expect(count(db)).toBe(16)", "expect(count(db, since)).toBe(0x10)"],
    "an optional call": ["assert.equal(f?.(a), 1)", "assert.equal(f?.(a, x), 1)"],
    "an optional method": ["assert.equal(store.count?.(a), 1)", "assert.equal(store.count?.(a, since), 1)"],
    "a call on an optional receiver": ["assert.equal(store?.count(a), 1)", "assert.equal(store?.count(a, since), 1)"],
    "a call inside an optional chain": ["assert.equal(store?.rows(db).length, 2)", "assert.equal(store?.rows(db, \"open\").length, 2)"],
  };
  assert.deepEqual(swappedForEach(changes), noneListed(changes));
});

test("25.34 · a call that gains an argument is not listed under each assert and expect matcher that states an expected value", () => {
  const matchers: Record<string, (subject: string) => string> = {
    "assert.equal": (subject) => `assert.equal(${subject}, 1)`,
    "assert.strictEqual with a message": (subject) => `assert.strictEqual(${subject}, 1, "counted")`,
    "assert.deepStrictEqual": (subject) => `assert.deepStrictEqual(${subject}, [1])`,
    "assert.partialDeepStrictEqual": (subject) => `assert.partialDeepStrictEqual(${subject}, {n: 1})`,
    "assert.notEqual": (subject) => `assert.notEqual(${subject}, 1)`,
    "assert.notDeepStrictEqual": (subject) => `assert.notDeepStrictEqual(${subject}, [1])`,
    "expect toBe": (subject) => `expect(${subject}).toBe(1)`,
    "expect toEqual": (subject) => `expect(${subject}).toEqual([1])`,
    "expect toStrictEqual": (subject) => `expect(${subject}).toStrictEqual([1])`,
    "expect toHaveLength": (subject) => `expect(${subject}).toHaveLength(1)`,
    "expect not.toBe": (subject) => `expect(${subject}).not.toBe(1)`,
    "expect resolves.toEqual": (subject) => `expect(${subject}).resolves.toEqual([1])`,
    "assert.match": (subject) => `assert.match(${subject}, /bad/)`,
    "assert.match with a message": (subject) => `assert.match(${subject}, /bad/, "said")`,
    "assert.doesNotMatch": (subject) => `assert.doesNotMatch(${subject}, /bad/)`,
    "assert.throws with a class": (subject) => `assert.throws(() => ${subject}, TypeError)`,
    "assert.throws with a pattern": (subject) => `assert.throws(() => ${subject}, /bad/)`,
    "assert.throws with an object": (subject) => `assert.throws(() => ${subject}, {code: "ENOENT"})`,
    "assert.throws with an error": (subject) => `assert.throws(() => ${subject}, new TypeError("bad"))`,
    "assert.throws with a check and a message": (subject) => `assert.throws(() => ${subject}, (error) => error.code === 1, "refused")`,
    "assert.rejects with a class": (subject) => `await assert.rejects(${subject}, TypeError)`,
    "assert.rejects with a pattern": (subject) => `await assert.rejects(() => ${subject}, /bad/)`,
    "expect toContain": (subject) => `expect(${subject}).toContain("a")`,
    "expect toContainEqual": (subject) => `expect(${subject}).toContainEqual({n: 1})`,
    "expect toMatch": (subject) => `expect(${subject}).toMatch(/bad/)`,
    "expect toMatchObject": (subject) => `expect(${subject}).toMatchObject({n: 1})`,
    "expect toThrow": (subject) => `expect(() => ${subject}).toThrow("bad")`,
    "expect not.toContain": (subject) => `expect(${subject}).not.toContain("a")`,
    "expect rejects.toThrow": (subject) => `await expect(${subject}).rejects.toThrow("bad")`,
  };
  const changes: Record<string, readonly [string, string]> = {
    ...Object.fromEntries(Object.entries(matchers).map(([matcher, assertion]) => [matcher, [assertion("count(db)"), assertion("count(db, since)")] as const])),
    "expect toContain, its value respelled": ["expect(count(db)).toContain('a')", "expect(count(db, since)).toContain(\"a\")"],
  };
  assert.deepEqual(swappedForEach(changes), noneListed(changes));
});

test("25.34 · a call inside a larger subject that gains an argument, alone or with other calls in it, is not listed", () => {
  const changes: Record<string, readonly [string, string]> = {
    "a property of the result": ["assert.equal(rows(db).length, 2)", "assert.equal(rows(db, \"open\").length, 2)"],
    "an item of the result": ["assert.equal(rows(db)[0].name, \"a\")", "assert.equal(rows(db, \"open\")[0].name, \"a\")"],
    "a method on the result": ["assert.deepEqual(rows(db).map((row) => row.id), [1])", "assert.deepEqual(rows(db, \"open\").map((row) => row.id), [1])"],
    "an argument of another call": ["assert.deepEqual(sorted(rows(db)), [1])", "assert.deepEqual(sorted(rows(db, \"open\")), [1])"],
    "both the outer call and the inner one": ["assert.deepEqual(sorted(rows(db)), [1])", "assert.deepEqual(sorted(rows(db, \"open\"), byId), [1])"],
    "two calls side by side": ["assert.equal(total(a) + total(b), 3)", "assert.equal(total(a, tax) + total(b, tax), 3)"],
    "a call in a chain": ["assert.equal(db.table(\"a\").count(), 1)", "assert.equal(db.table(\"a\", live).count(), 1)"],
    "an awaited call": ["assert.equal((await load(a)).name, \"a\")", "assert.equal((await load(a, db)).name, \"a\")"],
    "a call in a callback": ["assert.deepEqual(ids.map((id) => load(id)), [1])", "assert.deepEqual(ids.map((id) => load(id, db)), [1])"],
    "a call in an expect subject": ["expect(rows(db).length).toBe(2)", "expect(rows(db, \"open\").length).toBe(2)"],
  };
  assert.deepEqual(swappedForEach(changes), noneListed(changes));
});

test("25.34 · one added longer call answers one lost assertion, of its own old arguments and expected value, and only in the test it is added to", () => {
  const first = "assert.equal(f(a), 1)";
  const second = "assert.equal(f(b), 1)";
  const other = "assert.equal(f(a), 2)";
  const longer = "assert.equal(f(a, x), 1)";
  const elsewhere = (one: readonly string[], two: readonly string[]): string => logging(one) + logging(two).replace("3.1 · logs", "3.2 · other logs");
  assert.deepEqual(scanWeakenings({ [FILE]: elsewhere([first], []) }, { [FILE]: elsewhere([], [longer]) }).map(({ test: title, what }) => ({ title, what })), [{ title: "3.1 · logs", what: goneUnreplaced(first, "f(a)") }]);
  assert.deepEqual(listedFor([first, longer], [longer]), [goneUnreplaced(first, "f(a)")]);
  assert.deepEqual(listedForEach({
    "two lost, one added": [[first, first], [longer]],
    "two lost, two added": [[first, first], [longer, "assert.equal(f(a, y), 1)"]],
    "another old argument": [[first, second], [longer]],
    "another expected value": [[other, first], [longer]],
  }), {
    "two lost, one added": [goneUnreplaced(first, "f(a)")],
    "two lost, two added": [],
    "another old argument": [goneUnreplaced(second, "f(b)")],
    "another expected value": [goneUnreplaced(other, "f(a)")],
  });
});

test("25.34 · a subject changed in any way but arguments gained after the old ones is still listed as removed, and one only respelled as reworded, where the plain gained argument beside it is not", () => {
  const changes: Record<string, readonly [string, string, string]> = {
    "an old argument changed": ["assert.equal(f(a), 1)", "assert.equal(f(b, x), 1)", "f(a)"],
    "old arguments reordered": ["assert.equal(f(a, b), 1)", "assert.equal(f(b, a, x), 1)", "f(a, b)"],
    "an argument gained before": ["assert.equal(f(a), 1)", "assert.equal(f(x, a), 1)", "f(a)"],
    "an argument gained between": ["assert.equal(f(a, b), 1)", "assert.equal(f(a, x, b), 1)", "f(a, b)"],
    "an argument lost": ["assert.equal(f(a, b), 1)", "assert.equal(f(a), 1)", "f(a, b)"],
    "another function": ["assert.equal(f(a), 1)", "assert.equal(g(a, x), 1)", "f(a)"],
    "another receiver": ["assert.equal(store.count(a), 1)", "assert.equal(cache.count(a, x), 1)", "store.count(a)"],
    "an await added": ["assert.equal(f(a), 1)", "assert.equal(await f(a, x), 1)", "f(a)"],
    "an await dropped": ["assert.equal(await f(a), 1)", "assert.equal(f(a, x), 1)", "await f(a)"],
    "an optional call": ["assert.equal(f(a), 1)", "assert.equal(f?.(a, x), 1)", "f(a)"],
    "wrapped in another call": ["assert.equal(f(a), 1)", "assert.equal(wrap(f(a, x)), 1)", "f(a)"],
    "another property": ["assert.equal(f(a).length, 1)", "assert.equal(f(a, x).size, 1)", "f(a).length"],
    "another index": ["assert.equal(f(a)[0], 1)", "assert.equal(f(a, x)[1], 1)", "f(a)[0]"],
    "another operator": ["assert.equal(f(a) + 1, 2)", "assert.equal(f(a, x) - 1, 2)", "f(a) + 1"],
    "a list argument growing": ["assert.equal(f([1]), 1)", "assert.equal(f([1, 2]), 1)", "f([1])"],
    "a list argument growing as one is gained": ["assert.equal(f([1]), 1)", "assert.equal(f([1, 2], x), 1)", "f([1])"],
    "an object argument gaining a key": ["assert.equal(f({a: 1}), 1)", "assert.equal(f({a: 1, b: 2}), 1)", "f({a: 1})"],
    "a list subject growing": ["assert.deepEqual([a, b], both)", "assert.deepEqual([a, b, c], both)", "[a, b]"],
  };
  assert.deepEqual(swappedForEach(changes), eachGone(changes));
  assert.deepEqual(listedFor(["assert.equal(f('a'), 1)"], ["assert.equal(f(\"a\"), 1)"]), ["`assert.equal(f('a'), 1)` is reworded to `assert.equal(f(\"a\"), 1)`"]);
  assert.deepEqual(listedFor([PATCHED], [PATCHED_IN_FOLDER]), []);
});

test("25.34 · a gained argument with another matcher or expected value, or on a check that states no expected value, is still listed as removed, where the same matcher and value are not", () => {
  const changes: Record<string, readonly [string, string, string]> = {
    "another expected value": ["assert.equal(f(a), 1)", "assert.equal(f(a, x), 2)", "f(a)"],
    "a stricter matcher": ["assert.equal(f(a), 1)", "assert.strictEqual(f(a, x), 1)", "f(a)"],
    "a looser matcher": ["assert.deepEqual(f(a), rows)", "assert.ok(f(a, x))", "f(a)"],
    "a negated matcher": ["expect(f(a)).toEqual(1)", "expect(f(a, x)).not.toEqual(1)", "f(a)"],
    "expect in place of assert": ["assert.equal(f(a), 1)", "expect(f(a, x)).toBe(1)", "f(a)"],
    "assert.ok": ["assert.ok(f(a))", "assert.ok(f(a, x))", "f(a)"],
    "a bare assert": ["assert(f(a))", "assert(f(a, x))", "f(a)"],
    "assert.throws": ["assert.throws(() => f(a))", "assert.throws(() => f(a, x))", "() => f(a)"],
    "expect toBeTruthy": ["expect(f(a)).toBeTruthy()", "expect(f(a, x)).toBeTruthy()", "f(a)"],
    "another pattern under assert.match": ["assert.match(f(a), /bad/)", "assert.match(f(a, x), /worse/)", "f(a)"],
    "another pattern under assert.doesNotMatch": ["assert.doesNotMatch(f(a), /bad/)", "assert.doesNotMatch(f(a, x), /worse/)", "f(a)"],
    "another class under assert.throws": ["assert.throws(() => f(a), TypeError)", "assert.throws(() => f(a, x), RangeError)", "() => f(a)"],
    "another object under assert.throws": ["assert.throws(() => f(a), {code: \"ENOENT\"})", "assert.throws(() => f(a, x), {code: \"EPERM\"})", "() => f(a)"],
    "another class under assert.rejects": ["assert.rejects(f(a), TypeError)", "assert.rejects(f(a, x), RangeError)", "f(a)"],
    "another value under toContain": ["expect(f(a)).toContain(\"a\")", "expect(f(a, x)).toContain(\"b\")", "f(a)"],
    "another value under toContainEqual": ["expect(f(a)).toContainEqual({n: 1})", "expect(f(a, x)).toContainEqual({n: 2})", "f(a)"],
    "another value under toMatch": ["expect(f(a)).toMatch(/bad/)", "expect(f(a, x)).toMatch(/worse/)", "f(a)"],
    "another value under toMatchObject": ["expect(f(a)).toMatchObject({n: 1})", "expect(f(a, x)).toMatchObject({n: 2})", "f(a)"],
    "another value under toThrow": ["expect(() => f(a)).toThrow(\"bad\")", "expect(() => f(a, x)).toThrow(\"worse\")", "() => f(a)"],
    "another value under not.toContain": ["expect(f(a)).not.toContain(\"a\")", "expect(f(a, x)).not.toContain(\"b\")", "f(a)"],
    "assert.throws given only a message": ["assert.throws(() => f(a), \"refused\")", "assert.throws(() => f(a, x), \"refused\")", "() => f(a)"],
    "assert.throws given only a template message": ["assert.throws(() => f(a), `refused`)", "assert.throws(() => f(a, x), `refused`)", "() => f(a)"],
    "assert.throws given only a filled template message": ["assert.throws(() => f(a), `${name} refused`)", "assert.throws(() => f(a, x), `${name} refused`)", "() => f(a)"],
    "assert.rejects given only a message": ["assert.rejects(f(a), \"refused\")", "assert.rejects(f(a, x), \"refused\")", "f(a)"],
    "expect toThrow given nothing": ["expect(() => f(a)).toThrow()", "expect(() => f(a, x)).toThrow()", "() => f(a)"],
    "expect toHaveProperty": ["expect(f(a)).toHaveProperty(\"a\", 1)", "expect(f(a, x)).toHaveProperty(\"a\", 1)", "f(a)"],
    "another second value under toHaveProperty": ["expect(f(a)).toHaveProperty(\"a\", 1)", "expect(f(a, x)).toHaveProperty(\"a\", 2)", "f(a)"],
  };
  assert.deepEqual(swappedForEach(changes), eachGone(changes));
  assert.deepEqual(listedFor(["assert.equal(f(a), 1)"], ["assert.equal(f(a, x), 1)"]), []);
});

test("25.34 · a slice, subarray, substring, substr or split that gains an argument is still listed as removed, where another call gaining one beside it is not", () => {
  const changes: Record<string, readonly [string, string, string]> = {
    "slice": ["assert.equal(text.slice(2), \"c\")", "assert.equal(text.slice(2, 3), \"c\")", "text.slice(2)"],
    "slice with no old argument": ["assert.deepEqual(list.slice(), [1])", "assert.deepEqual(list.slice(1), [1])", "list.slice()"],
    "a computed slice": ["assert.equal(text[\"slice\"](2), \"c\")", "assert.equal(text[\"slice\"](2, 3), \"c\")", "text[\"slice\"](2)"],
    "subarray": ["assert.deepEqual(bytes.subarray(0), head)", "assert.deepEqual(bytes.subarray(0, 4), head)", "bytes.subarray(0)"],
    "substring": ["assert.equal(text.substring(1), \"b\")", "assert.equal(text.substring(1, 2), \"b\")", "text.substring(1)"],
    "substr": ["assert.equal(text.substr(1), \"b\")", "assert.equal(text.substr(1, 1), \"b\")", "text.substr(1)"],
    "split": ["assert.deepEqual(text.split(\",\"), [\"a\"])", "assert.deepEqual(text.split(\",\", 1), [\"a\"])", "text.split(\",\")"],
    "slice inside a larger subject": ["assert.equal(text.slice(2).length, 1)", "assert.equal(text.slice(2, 3).length, 1)", "text.slice(2).length"],
    "slice inside a call that also gains": ["assert.equal(grade(text.slice(2)), 1)", "assert.equal(grade(text.slice(2, 3), x), 1)", "grade(text.slice(2))"],
  };
  assert.deepEqual(swappedForEach(changes), eachGone(changes));
  const kept: Record<string, readonly [string, string]> = {
    "a call whose result is sliced": ["assert.equal(read(file).slice(1), \"b\")", "assert.equal(read(file, \"utf8\").slice(1), \"b\")"],
    "a call given a split": ["assert.equal(count(text.split(\",\")), 2)", "assert.equal(count(text.split(\",\"), seen), 2)"],
  };
  assert.deepEqual(swappedForEach(kept), noneListed(kept));
});

test("25.34 · a longer call does not answer an assertion whose old subject the change's added assertions still check with that matcher or a looser one, which is listed as re-pinned, loosened or removed", () => {
  const first = "assert.equal(f(a), 1)";
  const second = "assert.equal(f(a), 2)";
  const rows = "assert.deepEqual(f(a), rows)";
  const repinnedAs = "`assert.equal(f(a), 3)` expects `3` where it expected `1`";
  assert.deepEqual(listedForEach({
    "the same matcher": [[first], ["assert.equal(f(a), 3)", "assert.equal(f(a, x), 1)"]],
    "a looser matcher": [[rows], ["assert.ok(f(a))", "assert.deepEqual(f(a, x), rows)"]],
    "a looser matcher on a part of it": [[first], ["assert.ok(f(a).length)", "assert.equal(f(a, x), 1)"]],
    "two lost, one still checked": [[first, second], ["assert.equal(f(a), 3)", "assert.equal(f(a, x), 1)", "assert.equal(f(a, x), 2)"]],
  }), {
    "the same matcher": [repinnedAs],
    "a looser matcher": ["`assert.deepEqual(f(a), rows)` is loosened to `assert.ok(f(a))`"],
    "a looser matcher on a part of it": ["`assert.equal(f(a), 1)` is loosened to `assert.ok(f(a).length)`"],
    "two lost, one still checked": [goneUnreplaced(second, "f(a)"), repinnedAs],
  });
  assert.deepEqual(listedFor([first], ["assert.equal(f(a, x), 1)", "assert.equal(f(b), 3)"]), []);
});

test("25.34 · a gained argument on an expect whose resolves or rejects is added, dropped or swapped is still listed as removed, while one keeping the same resolves or rejects is not listed", () => {
  const changes: Record<string, readonly [string, string, string]> = {
    "resolves turned rejects": ["expect(f(a)).resolves.toEqual(1)", "expect(f(a, x)).rejects.toEqual(1)", "f(a)"],
    "rejects turned resolves": ["expect(f(a)).rejects.toEqual(1)", "expect(f(a, x)).resolves.toEqual(1)", "f(a)"],
    "resolves added": ["expect(f(a)).toEqual(1)", "expect(f(a, x)).resolves.toEqual(1)", "f(a)"],
    "rejects added": ["expect(f(a)).toEqual(1)", "expect(f(a, x)).rejects.toEqual(1)", "f(a)"],
    "resolves dropped": ["expect(f(a)).resolves.toEqual(1)", "expect(f(a, x)).toEqual(1)", "f(a)"],
    "rejects dropped": ["expect(f(a)).rejects.toEqual(1)", "expect(f(a, x)).toEqual(1)", "f(a)"],
    "resolves turned rejects behind a not": ["expect(f(a)).resolves.not.toBe(1)", "expect(f(a, x)).rejects.not.toBe(1)", "f(a)"],
  };
  assert.deepEqual(swappedForEach(changes), eachGone(changes));
  const kept: Record<string, readonly [string, string]> = {
    "resolves on both": ["expect(f(a)).resolves.toEqual(1)", "expect(f(a, x)).resolves.toEqual(1)"],
    "rejects on both": ["expect(f(a)).rejects.toEqual(1)", "expect(f(a, x)).rejects.toEqual(1)"],
    "rejects and not on both": ["expect(f(a)).rejects.not.toBe(1)", "expect(f(a, x)).rejects.not.toBe(1)"],
  };
  assert.deepEqual(swappedForEach(kept), noneListed(kept));
});
