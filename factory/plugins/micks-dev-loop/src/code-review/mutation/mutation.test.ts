import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname, tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import type { Library } from "@storytree/library";
import { commandInput } from "@storytree/library/command-input";
import type { DoorWords } from "@storytree/library/verbs";

import "../testing/no-host-factory.js";
import { projectRecords } from "../ledger/project-records.js";
import { forgetProjectActivity, openActivityLog, readClaims } from "@storytree/session-management";

import { testServerUrl, withLibrary } from "../testing/pg.js";
import { deletedLines } from "./mutation.js";
import { movedInto } from "./edited.js";
import { killListing } from "./kill.js";
import * as mutationTs from "./mutation.js";
import type { LearnedKind } from "./mutation.js";
import { aridList, briefWithReport, changeBreaks, fileBreaks, MUTATION_SURVIVOR, MUTATION_WEAKENING, mutationReport, mutationText, openLedger, openReviews, qualityTools, readReach, recordSurvivors, reportForBrief, runTests, sliceChange, spread, takenWithSurvivors, TEST_CAP, worktreeChange, type HitRow, type ReviewReturn, type TestRun } from "../index.js";
import * as codeReview from "../index.js";
import type { KillRun } from "../index.js";
import type { Reach } from "./reach.js";
import { RED_RUN } from "../review/review.js";
import { sliceReturn } from "../testing/review-fixtures.js";
import { QUALITY_FAMILIES } from "../verbs.js";

function adding(files: Record<string, string>): string {
  return Object.entries(files).map(([file, text]) => {
    const lines = text.replace(/\n$/, "").split("\n");
    return [`diff --git a/${file} b/${file}`, "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n");
  }).join("\n") + "\n";
}

function deleting(files: Record<string, string>): string {
  return Object.entries(files).map(([file, text]) => {
    const lines = text.replace(/\n$/, "").split("\n");
    return [`diff --git a/${file} b/${file}`, `--- a/${file}`, "+++ /dev/null", `@@ -1,${lines.length} +0,0 @@`, ...lines.map((line) => `-${line}`)].join("\n");
  }).join("\n") + "\n";
}

function write(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

const PACKAGE: Record<string, string> = {
  "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module", exports: { "./grade": "./src/grade.mjs" } }),
  "packages/report/package.json": JSON.stringify({ name: "@t/report", type: "module", dependencies: { "@t/demo": "workspace:*" } }),
  "packages/report/src/report.mjs": "import { grade } from \"@t/demo/grade\";\nexport const line = (n) => [n, grade(n)].join(\": \");\n",
  "packages/demo/src/grade.mjs": [
    "export function grade(n, strict) {",
    "  if (n > 100 && strict) return \"huge\";",
    "  if (n > 10) return \"big\";",
    "  return \"small\";",
    "}",
  ].join("\n") + "\n",
  "packages/demo/src/grade.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { grade } from \"./grade.mjs\";",
    "test(\"grades\", () => { assert.equal(grade(11), \"big\"); assert.equal(grade(5), \"small\"); });",
  ].join("\n") + "\n",
  "packages/demo/src/loud.mjs": "import { grade } from \"./grade.mjs\";\nexport const loud = (n) => grade(n) === \"big\";\n",
  "packages/demo/src/broken.mjs": "export const on = (x) => x === 1;\n",
  "packages/demo/src/broken.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { on } from \"./broken.mjs\";\ntest(\"always red\", () => { assert.equal(on(1), false); });\n",
};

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

test("20.2 · each break runs against the tests that reach its file: an untested branch survives, ranked by the files depending on it, a file no test reaches survives untried, and a file whose tests fail unbroken is not run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-mutate-"));
  try {
    write(dir, PACKAGE);
    const report = await mutationReport(dir, adding(PACKAGE));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.deepEqual(report.survivors.map(({ file, line, what, damage, untried }) => ({ file, line, what, damage, untried })), [
      { file: "packages/demo/src/grade.mjs", line: 2, what: "`>` to `<=`", damage: 2, untried: undefined },
      { file: "packages/demo/src/loud.mjs", line: 2, what: "`===` to `!==`", damage: 0, untried: true },
    ]);
    assert.equal(report.caught, 2);
    assert.equal(report.planted, 5);
    assert.deepEqual(report.notRun.map(({ file, line }) => ({ file, line })), [{ file: "packages/demo/src/broken.mjs", line: 1 }]);
    assert.match(report.notRun[0]!.why, /fail with nothing broken/);
    for (const file of ["packages/demo/src/grade.mjs", "packages/demo/src/broken.mjs"]) assert.equal(readFileSync(join(dir, file), "utf8"), PACKAGE[file]);
  } finally {
    await removeTemp(dir);
  }
});

const INFRA: Record<string, string> = {
  "infra/host/host.mjs": "export const healthy = (rows) => rows > 0;\n",
  "infra/host/host.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { healthy } from \"./host.mjs\";\ntest(\"healthy\", () => { assert.equal(healthy(1), true); assert.equal(healthy(0), false); });\n",
  "infra/other/other.mjs": "export const same = (a, b) => a === b;\n",
  "packages/lone/package.json": JSON.stringify({ name: "@t/lone", type: "module" }),
  "packages/lone/src/lone.mjs": "export const lone = (n) => n === 1;\n",
};

test("20.2 · a break in a file of an infra/ folder runs against the tests that folder's unit runs, and one in a file no test reaches survives untried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-infra-"));
  try {
    write(dir, INFRA);
    const report = await mutationReport(dir, adding(INFRA));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 3);
    assert.equal(report.caught, 1);
    assert.deepEqual(report.survivors.map(({ file, untried }) => ({ file, untried })), [
      { file: "infra/other/other.mjs", untried: true },
      { file: "packages/lone/src/lone.mjs", untried: true },
    ]);
    write(dir, { "infra/other/other.test.mjs": "import { test } from \"node:test\";\nimport { healthy } from \"../host/host.mjs\";\ntest(\"uses\", () => { healthy(1); });\n" });
    const reach = readReach(dir, ["infra/host", "infra/other"]);
    assert.deepEqual(reach.tests("infra/host/host.mjs"), ["infra/host/host.test.mjs"]);
    assert.deepEqual(reach.downstream("infra/host/host.mjs"), ["infra/other/other.test.mjs"]);
  } finally {
    await removeTemp(dir);
  }
});

const FACTORY: Record<string, string> = {
  "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
  "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
  "plugins/voice/package.json": JSON.stringify({ name: "voice", private: true, type: "module" }),
  "plugins/voice/src/host.ts": "export const ready = (state: string): boolean => state === \"up\";\n",
  "plugins/voice/src/host.test.ts": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { ready } from \"./host.js\";\ntest(\"4.10 · ready\", () => { assert.equal(ready(\"up\"), true); assert.equal(ready(\"down\"), false); });\n",
};

test("20.2 · a break in a factory plugin's file runs against the plugin's own tests and is caught, not reached by no test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-factory-"));
  try {
    write(dir, FACTORY);
    assert.deepEqual(readReach(dir, ["plugins/voice"]).tests("plugins/voice/src/host.ts"), ["plugins/voice/src/host.test.ts"]);
    const report = await mutationReport(dir, adding(FACTORY));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 1);
    assert.equal(report.caught, 1);
    assert.deepEqual(report.survivors, []);
  } finally {
    await removeTemp(dir);
  }
});

const PLUGINS: Record<string, string> = {
  "factory/plugins/demo/package.json": JSON.stringify({ name: "demo", private: true, type: "module", exports: { "./grade": "./src/grade.mjs" } }),
  "factory/plugins/demo/src/grade.mjs": "export const big = (n) => n > 10;\nexport const none = (n) => n === 0;\n",
  "factory/plugins/demo/src/grade.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { big } from \"./grade.mjs\";\ntest(\"big\", () => { assert.equal(big(11), true); assert.equal(big(10), false); });\n",
  "factory/plugins/report/package.json": JSON.stringify({ name: "report", private: true, type: "module", dependencies: { demo: "workspace:*" } }),
  "factory/plugins/report/src/report.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { none } from \"demo/grade\";\ntest(\"none\", () => { assert.equal(none(0), true); assert.equal(none(1), false); });\n",
};

test("20.65 · a break in a plugin of the checkout, at factory/plugins/<name>, runs against the plugin's own tests and those of a package that depends on it, each catching the break only it tests, none reached by no test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-plugins-"));
  try {
    write(dir, PLUGINS);
    mkdirSync(join(dir, "factory/plugins/report/node_modules"), { recursive: true });
    symlinkSync(join(dir, "factory/plugins/demo"), join(dir, "factory/plugins/report/node_modules/demo"), "junction");
    const report = await mutationReport(dir, adding({ "factory/plugins/demo/src/grade.mjs": PLUGINS["factory/plugins/demo/src/grade.mjs"]! }));
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 2, caught: 2, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const LOADED: Record<string, string> = {
  "plugins/lab/package.json": JSON.stringify({ name: "lab", private: true, type: "module" }),
  "plugins/lab/src/lock.mjs": "export const held = (n) => n > 2;\n",
  "plugins/lab/src/lock.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { held } from \"./lock.mjs\";\ntest(\"holds\", () => { assert.equal(held(9), true); });\n",
  "plugins/lab/src/reach.mjs": [
    "import { fileURLToPath, pathToFileURL } from \"node:url\";",
    "export function lockOf() {",
    "  const file = fileURLToPath(new URL(\"./lock.mjs\", import.meta.url));",
    "  return import(pathToFileURL(file).href);",
    "}",
  ].join("\n") + "\n",
  "plugins/lab/src/box.mjs": "import { lockOf } from \"./reach.mjs\";\nexport const busy = async (n) => (await lockOf()).held(n);\n",
  "plugins/lab/src/names.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\ntest(\"names\", () => { assert.notEqual(new URL(\"./lock\", import.meta.url).href, new URL(\"/lock.mjs\", import.meta.url).href); });\n",
  "plugins/lab/src/box.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { busy } from \"./box.mjs\";\ntest(\"busy\", async () => { assert.equal(await busy(2), false); assert.equal(await busy(3), true); });\n",
};

test("20.2 · a break in a file loaded only by a dynamic import of a path built with new URL(…, import.meta.url) runs against the tests reaching its loader, so the loader's caller's test catches it, not a survivor; a URL naming no code file's path reaches nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-loaded-"));
  try {
    write(dir, LOADED);
    assert.deepEqual(new Set(readReach(dir, ["plugins/lab"]).tests("plugins/lab/src/lock.mjs")), new Set(["plugins/lab/src/lock.test.mjs", "plugins/lab/src/box.test.mjs"]));
    const report = await mutationReport(dir, adding({ "plugins/lab/src/lock.mjs": LOADED["plugins/lab/src/lock.mjs"]! }));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 1);
    assert.equal(report.caught, 1);
    assert.deepEqual(report.survivors, []);
  } finally {
    await removeTemp(dir);
  }
});

const ROOTED: Record<string, string> = {
  "package.json": JSON.stringify({ name: "@t/site", private: true, type: "module" }),
  "src/publish.ts": "export const ready = (state: string): boolean => state === \"up\";\n",
  "src/publish.test.ts": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { ready } from \"./publish.js\";\ntest(\"1.4 · ready\", () => { assert.equal(ready(\"up\"), true); assert.equal(ready(\"down\"), false); });\n",
};

test("20.2 · a break in a checkout built as one package at its root runs against that checkout's own tests and is caught, not reached by no test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-rooted-"));
  try {
    write(dir, ROOTED);
    const report = await mutationReport(dir, adding(ROOTED));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 1);
    assert.equal(report.caught, 1);
    assert.deepEqual(report.survivors, []);
  } finally {
    await removeTemp(dir);
  }
});

const BUNDLED: Record<string, string> = {
  "apps/web/package.json": JSON.stringify({ name: "@t/web", type: "module" }),
  "apps/web/src/page/page.mjs": "export const label = (n) => (n > 1 ? \"many\" : \"one\");\n",
  "apps/web/src/capture/build.mjs": [
    "import path from \"node:path\";",
    "import { pathToFileURL } from \"node:url\";",
    "const root = path.resolve(import.meta.dirname, \"../../../..\");",
    "export async function page() {",
    "  const options = { entryPoints: [path.join(root, \"apps/web/src/page/page.mjs\")], bundle: true };",
    "  return import(pathToFileURL(options.entryPoints[0]).href);",
    "}",
  ].join("\n") + "\n",
  "apps/web/src/page/page.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { page } from \"../capture/build.mjs\";\ntest(\"labels\", async () => { const { label } = await page(); assert.equal(label(2), \"many\"); assert.equal(label(1), \"one\"); });\n",
  "apps/web/src/page/side.mjs": "export const on = (n) => n === 3;\n",
  "apps/web/src/page/side.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import path from \"node:path\";",
    "import { pathToFileURL } from \"node:url\";",
    "import { test } from \"node:test\";",
    "test(\"bundles\", async () => {",
    "  const options = { entryPoints: [path.join(import.meta.dirname, \"side.mjs\")] };",
    "  const { on } = await import(pathToFileURL(options.entryPoints[0]).href);",
    "  assert.equal(on(3), true);",
    "});",
  ].join("\n") + "\n",
  "apps/web/src/page/lone.mjs": "export const off = (n) => n === 4;\n",
  "apps/web/src/page/lone.test.mjs": "import assert from \"node:assert/strict\";\nimport { existsSync } from \"node:fs\";\nimport path from \"node:path\";\nimport { test } from \"node:test\";\ntest(\"is there\", () => { assert.ok(existsSync(path.join(import.meta.dirname, \"lone.mjs\"))); });\n",
};

test("20.2 · a break in a page no test imports, which a capture kit or a test bundles by its path, runs against the tests that bundle it, not as reached by no test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-bundled-"));
  try {
    write(dir, BUNDLED);
    const pages = Object.fromEntries(["apps/web/src/page/page.mjs", "apps/web/src/page/side.mjs", "apps/web/src/page/lone.mjs"].map((file) => [file, BUNDLED[file]!]));
    const report = await mutationReport(dir, adding(pages));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 3);
    assert.equal(report.caught, 2);
    assert.deepEqual(report.survivors.map(({ file, untried }) => ({ file, untried })), [{ file: "apps/web/src/page/lone.mjs", untried: true }]);
  } finally {
    await removeTemp(dir);
  }
});

const STDIN_BUNDLED: Record<string, string> = {
  "packages/view/package.json": JSON.stringify({ name: "@t/view", type: "module" }),
  "packages/view/src/glow.mjs": "export const lit = (n) => n > 2;\n",
  "packages/view/src/glow.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { lit } from \"./glow.mjs\";\ntest(\"is there\", () => { assert.equal(typeof lit, \"function\"); });\n",
  "packages/view/src/turn.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import path from \"node:path\";",
    "import { pathToFileURL } from \"node:url\";",
    "import { test } from \"node:test\";",
    "test(\"turns\", async () => {",
    "  const entry = `import { lit } from ${JSON.stringify(path.join(import.meta.dirname, \"glow.mjs\"))};`;",
    "  const options = { stdin: { contents: entry, resolveDir: import.meta.dirname }, bundle: true };",
    "  const { lit } = await import(pathToFileURL(JSON.parse(/from (\".*\")/.exec(options.stdin.contents)[1])).href);",
    "  assert.equal(lit(3), true);",
    "  assert.equal(lit(1), false);",
    "});",
  ].join("\n") + "\n",
  "packages/view/src/dim.mjs": "export const off = (n) => n === 4;\n",
  "packages/view/src/dim.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { existsSync } from \"node:fs\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "test(\"is there\", () => {",
    "  const options = { entryPoints: [] };",
    "  assert.ok(existsSync(`${path.join(import.meta.dirname, \"dim.mjs\")}`) && options.entryPoints.length === 0);",
    "});",
  ].join("\n") + "\n",
};

test("20.2 · a break in a file one sibling test imports without noticing it runs against a sibling test that bundles it for a browser through esbuild's stdin, so that test catches it, not a survivor; a path in a template literal of a file handing esbuild no stdin bundles nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-stdin-"));
  try {
    write(dir, STDIN_BUNDLED);
    const report = await mutationReport(dir, adding(Object.fromEntries(["packages/view/src/glow.mjs", "packages/view/src/dim.mjs"].map((file) => [file, STDIN_BUNDLED[file]!]))));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 2);
    assert.deepEqual(report.survivors.map(({ file, untried }) => ({ file, untried })), [{ file: "packages/view/src/dim.mjs", untried: true }]);
    assert.equal(report.caught, 1);
  } finally {
    await removeTemp(dir);
  }
});

const SPAWNED: Record<string, string> = {
  "packages/tool/package.json": JSON.stringify({ name: "@t/tool", type: "module" }),
  "packages/tool/survey-coverage.json": JSON.stringify({ "src/size.mjs": { 3: 1 }, "src/both.mjs": { 3: 1, 4: 2 } }),
  "packages/tool/src/size.mjs": "const size = (n) => (n > 10 ? \"big\" : \"small\");\nprocess.stdout.write(size(Number(process.argv[2])));\n",
  "packages/tool/src/size.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "const size = (n) => execFileSync(process.execPath, [path.join(import.meta.dirname, \"size.mjs\"), String(n)], { encoding: \"utf8\" });",
    "test(\"3.1 · sizes\", () => { assert.equal(size(11), \"big\"); assert.equal(size(5), \"small\"); });",
  ].join("\n") + "\n",
  "packages/tool/src/other.test.mjs": "import { test } from \"node:test\";\ntest(\"4.1 · other\", () => {});\n",
};

test("20.2 · a break in code a test runs only in a child process, which the package's coverage map credits to the test's capability, runs against that test and is caught, not reached by no test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-spawned-"));
  try {
    write(dir, SPAWNED);
    const reach = readReach(dir, ["packages/tool"]);
    assert.deepEqual(reach.tests("packages/tool/src/size.mjs"), ["packages/tool/src/size.test.mjs"]);
    assert.deepEqual(reach.tests("packages/tool/src/both.mjs"), ["packages/tool/src/other.test.mjs", "packages/tool/src/size.test.mjs"]);
    const report = await mutationReport(dir, adding({ "packages/tool/src/size.mjs": SPAWNED["packages/tool/src/size.mjs"]! }));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 1);
    assert.equal(report.caught, 1);
    assert.deepEqual(report.survivors, []);
  } finally {
    await removeTemp(dir);
  }
});

const REPORTED: Record<string, string> = {
  "packages/tool/package.json": JSON.stringify({ name: "@t/tool", type: "module", exports: { "./reporter": "./src/reporter.mjs" } }),
  "packages/tool/src/reporter.mjs": [
    "export default async function* passes(source) {",
    "  let passed = 0;",
    "  for await (const event of source) if (event.type === \"test:pass\") passed += 1;",
    "  yield passed === 1 ? \"one\" : \"other\";",
    "}",
  ].join("\n") + "\n",
  "packages/tool/src/fixture/one.mjs": "import { test } from \"node:test\";\ntest(\"one\", () => {});\n",
  "packages/tool/src/reporter.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;",
    "test(\"reports\", () => {",
    "  const out = execFileSync(process.execPath, [\"--test\", \"--test-reporter=@t/tool/reporter\", \"--test-reporter-destination=stdout\", \"src/fixture/one.mjs\"],",
    "    { cwd: path.join(import.meta.dirname, \"..\"), env, encoding: \"utf8\" });",
    "  assert.equal(out, \"one\");",
    "});",
  ].join("\n") + "\n",
};

test("20.2 · a break in a node:test reporter a test runs only as its `node --test` child's --test-reporter, named by its package's name, runs against that test and is caught, not reached by no test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-reported-"));
  try {
    write(dir, REPORTED);
    assert.deepEqual(readReach(dir, ["packages/tool"]).tests("packages/tool/src/reporter.mjs"), ["packages/tool/src/reporter.test.mjs"]);
    const report = await mutationReport(dir, adding({ "packages/tool/src/reporter.mjs": REPORTED["packages/tool/src/reporter.mjs"]! }));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 3);
    assert.equal(report.caught, 3);
    assert.deepEqual(report.survivors, []);
  } finally {
    await removeTemp(dir);
  }
});

const CHILD_RUN: Record<string, string> = {
  "plugins/shell/package.json": JSON.stringify({ name: "shell", private: true, type: "module" }),
  "plugins/shell/src/cli.mjs": "const word = (n) => (n > 10 ? \"big\" : \"small\");\nprocess.stdout.write(word(Number(process.argv[2])));\n",
  "plugins/shell/src/cli.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "const run = (n) => execFileSync(process.execPath, [path.join(import.meta.dirname, \"cli.mjs\"), String(n)], { encoding: \"utf8\" });",
    "test(\"1.1 · words\", () => { assert.equal(run(11), \"big\"); assert.equal(run(5), \"small\"); });",
  ].join("\n") + "\n",
  "plugins/shell/src/idle.mjs": "export const idle = (n) => n === 4;\n",
};

test("20.21 · a changed file no test imports, which a test of its own plugin runs as a node child process and checks, has its break caught by that test, found by the run's V8 coverage, not reported untried; a file no test's run loads still survives untried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-child-run-"));
  try {
    write(dir, CHILD_RUN);
    const reach = readReach(dir, ["plugins/shell"]);
    assert.deepEqual(reach.tests("plugins/shell/src/cli.mjs"), []);
    assert.deepEqual(reach.tests("plugins/shell/src/idle.mjs"), []);
    const report = await mutationReport(dir, adding(Object.fromEntries(["plugins/shell/src/cli.mjs", "plugins/shell/src/idle.mjs"].map((file) => [file, CHILD_RUN[file]!]))));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 2);
    assert.equal(report.caught, 1);
    assert.deepEqual(report.survivors.map(({ file, line, untried }) => ({ file, line, untried })), [{ file: "plugins/shell/src/idle.mjs", line: 1, untried: true }]);
  } finally {
    await removeTemp(dir);
  }
});

const IMPORTED_AND_RUN: Record<string, string> = {
  "plugins/dual/package.json": JSON.stringify({ name: "dual", private: true, type: "module" }),
  "plugins/dual/src/door.mjs": [
    "export const twice = (n) => n * 2;",
    "const word = (n) => (n > 10 ? \"big\" : \"small\");",
    "if (process.argv[2] !== undefined) process.stdout.write(word(Number(process.argv[2])));",
  ].join("\n") + "\n",
  "plugins/dual/src/door.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { twice } from \"./door.mjs\";",
    "test(\"1.1 · twice\", () => { assert.equal(twice(4), 8); });",
  ].join("\n") + "\n",
  "plugins/dual/src/main.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "const run = (n) => execFileSync(process.execPath, [path.join(import.meta.dirname, \"door.mjs\"), String(n)], { encoding: \"utf8\" });",
    "test(\"1.2 · words\", () => { assert.equal(run(11), \"big\"); assert.equal(run(5), \"small\"); });",
  ].join("\n") + "\n",
};

test("20.54 · a changed file one test imports without running the broken line, which another test of its package runs as a node child process and checks, has its break caught by that test, not reported a survivor", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-imported-and-run-"));
  try {
    write(dir, IMPORTED_AND_RUN);
    const report = await mutationReport(dir, adding({ "plugins/dual/src/door.mjs": IMPORTED_AND_RUN["plugins/dual/src/door.mjs"]! }));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.ok(report.planted > 0);
    assert.deepEqual(report.survivors, []);
    assert.equal(report.caught, report.planted);
  } finally {
    await removeTemp(dir);
  }
});

const ROOT_SCRIPT: Record<string, string> = {
  "packages/app/package.json": JSON.stringify({ name: "@t/app", private: true, type: "module" }),
  "packages/app/src/app.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "const root = path.join(import.meta.dirname, \"..\", \"..\", \"..\");",
    "const run = (n) => execFileSync(process.execPath, [path.join(root, \"scripts\", \"tool.mjs\"), String(n)], { encoding: \"utf8\" });",
    "test(\"1.1 · words\", () => { assert.equal(run(11), \"big\"); assert.equal(run(5), \"small\"); });",
  ].join("\n") + "\n",
  "scripts/tool.mjs": "const word = (n) => (n > 10 ? \"big\" : \"small\");\nprocess.stdout.write(word(Number(process.argv[2])));\n",
};

test("20.55 · a changed file in no package, which a test of a package runs as a node child process by its path's segments and checks, has its break caught by that test, not reported untried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-root-script-"));
  try {
    write(dir, ROOT_SCRIPT);
    const report = await mutationReport(dir, adding({ "scripts/tool.mjs": ROOT_SCRIPT["scripts/tool.mjs"]! }));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.ok(report.planted > 0);
    assert.deepEqual(report.survivors, []);
    assert.equal(report.caught, report.planted);
  } finally {
    await removeTemp(dir);
  }
});

const SEAMED: Record<string, string> = {
  "plugins/seamed/package.json": JSON.stringify({ name: "seamed", private: true, type: "module" }),
  "plugins/seamed/src/shape.mjs": "export const shape = (n) => (n > 2 ? \"wide\" : \"narrow\");\n",
  "plugins/seamed/src/shape.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "const seam = (module) => import(module);",
    "test(\"1.1 · shapes\", async () => { const { shape } = await seam(\"./shape.mjs\"); assert.equal(shape(3), \"wide\"); assert.equal(shape(2), \"narrow\"); });",
  ].join("\n") + "\n",
};

test("20.21 · a changed file loaded only by a test's import() of a computed specifier has its break caught by that test, found by the run's V8 coverage, not reported untried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-seamed-"));
  try {
    write(dir, SEAMED);
    assert.deepEqual(readReach(dir, ["plugins/seamed"]).tests("plugins/seamed/src/shape.mjs"), []);
    const report = await mutationReport(dir, adding({ "plugins/seamed/src/shape.mjs": SEAMED["plugins/seamed/src/shape.mjs"]! }));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 1);
    assert.equal(report.caught, 1);
    assert.deepEqual(report.survivors, []);
  } finally {
    await removeTemp(dir);
  }
});

const NEIGHBOURS: Record<string, string> = {
  "plugins/near/package.json": JSON.stringify({ name: "near", private: true, type: "module" }),
  "plugins/near/src/cli.mjs": CHILD_RUN["plugins/shell/src/cli.mjs"]!,
  "plugins/near/src/cli.test.mjs": CHILD_RUN["plugins/shell/src/cli.test.mjs"]!,
  "plugins/near/src/run.mjs": "import { execFileSync } from \"node:child_process\";\nexport const run = (file) => execFileSync(process.execPath, [file], { encoding: \"utf8\" });\n",
  "plugins/near/src/plain.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\ntest(\"1.2 · plain\", () => { assert.equal(1, 1); });\n",
  "plugins/far/package.json": JSON.stringify({ name: "far", private: true, type: "module" }),
  "plugins/far/src/far.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "test(\"1.1 · far\", () => { assert.equal(execFileSync(process.execPath, [path.join(import.meta.dirname, \"../../near/src/cli.mjs\"), \"11\"], { encoding: \"utf8\" }), \"big\"); });",
  ].join("\n") + "\n",
};

test("20.21 · the tests a file no test imports is measured against are only the test files of its own plugin that start a node child process or import a computed specifier, never another plugin's test, a source file or a test starting none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-neighbours-"));
  try {
    write(dir, NEIGHBOURS);
    const reach = readReach(dir, ["plugins/near", "plugins/far"]);
    assert.deepEqual(reach.tests("plugins/near/src/cli.mjs"), []);
    assert.deepEqual(reach.candidates!("plugins/near/src/cli.mjs"), ["plugins/near/src/cli.test.mjs"]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.21 · a measuring run that ends failing as the report's time runs out is the test's unbroken run, so its file's breaks are not run because its tests fail with nothing broken; one the report's time cut short is not known to fail, so they are not run for lack of time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-measured-"));
  try {
    write(dir, CHILD_RUN);
    const diff = adding({ "plugins/shell/src/cli.mjs": CHILD_RUN["plugins/shell/src/cli.mjs"]! });
    const ending = (cut: boolean): { run: TestRun; now: () => number } => {
      let clock = 0;
      const run: TestRun = async (root, _tests, _limitMs, env) => {
        const coverage = env?.NODE_V8_COVERAGE;
        if (coverage !== undefined) writeFileSync(join(coverage, "run.json"), JSON.stringify({ result: [{ url: pathToFileURL(join(realpathSync(root), "plugins/shell/src/cli.mjs")).href }] }));
        clock += 1_000;
        return { passed: false, ms: 1_000, ...(cut ? { timedOut: true } : {}) };
      };
      return { run, now: () => clock };
    };
    const finished = await mutationReport(dir, diff, [], { ...ending(false), budgetMs: 500 });
    assert.ok(finished.ran);
    assert.deepEqual({ caught: finished.caught, survivors: finished.survivors }, { caught: 0, survivors: [] });
    assert.deepEqual(finished.notRun, [{ file: "plugins/shell/src/cli.mjs", line: 1, why: "the 1 test file reaching plugins/shell/src/cli.mjs fail with nothing broken (plugins/shell/src/cli.test.mjs)" }]);
    const cut = await mutationReport(dir, diff, [], { ...ending(true), budgetMs: 500 });
    assert.ok(cut.ran);
    assert.deepEqual({ caught: cut.caught, survivors: cut.survivors }, { caught: 0, survivors: [] });
    assert.deepEqual(cut.notRun, [{ file: "plugins/shell/src/cli.mjs", line: 1, why: "the report's time ran out first" }]);
  } finally {
    await removeTemp(dir);
  }
});

const CROWDED: Record<string, string> = {
  "packages/crowd/package.json": JSON.stringify({ name: "@t/crowd", type: "module" }),
  "packages/crowd/src/core/rule.mjs": "export const rule = (n) => (n > 5 ? \"many\" : \"few\");\n",
  ...Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`packages/crowd/src/core/near${index}.test.mjs`,
    "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { rule } from \"./rule.mjs\";\ntest(\"is a function\", () => { assert.equal(typeof rule, \"function\"); });\n"])),
  "packages/crowd/src/side/count.mjs": "import { rule } from \"../core/rule.mjs\";\nexport const count = (n) => rule(n);\n",
  "packages/crowd/src/side/count.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { count } from \"./count.mjs\";\ntest(\"counts\", () => { assert.equal(count(9), \"many\"); assert.equal(count(1), \"few\"); });\n",
};

test("20.2 · a break runs against every test of its own package that reaches its file, however many, so one whose only killing test sits in a sibling folder beyond the nearest is caught, not a survivor", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-crowded-"));
  try {
    write(dir, CROWDED);
    const report = await mutationReport(dir, adding({ "packages/crowd/src/core/rule.mjs": CROWDED["packages/crowd/src/core/rule.mjs"]! }));
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.equal(report.planted, 1);
    assert.deepEqual(report.survivors, []);
    assert.equal(report.caught, 1);
  } finally {
    await removeTemp(dir);
  }
});

const DOWNSTREAM: Record<string, string> = {
  "packages/pick/package.json": JSON.stringify({ name: "@t/pick", type: "module", exports: { ".": "./src/pick.mjs" } }),
  "packages/pick/src/pick.mjs": "export const pick = (n) => (n > 0 ? \"up\" : \"down\");\nexport const flag = (n) => n === 3;\n",
  "packages/pick/src/pick.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { flag } from \"./pick.mjs\";\ntest(\"flags\", () => { assert.equal(flag(3), true); });\n",
  "packages/use/package.json": JSON.stringify({ name: "@t/use", type: "module", dependencies: { "@t/pick": "workspace:*" } }),
  "packages/use/src/use.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { pick } from \"@t/pick\";\nimport { twice } from \"outside\";\ntest(\"picks\", () => { assert.equal(pick(1), \"up\"); assert.equal(pick(-1), \"down\"); assert.equal(twice(2), 4); });\n",
};

test("20.5 · a break its own package's tests miss, or cannot judge because they all fail unbroken, is run against the tests downstream that reach its file before it is called a survivor; one those tests cannot judge either, or the report's time runs out on, is not run, never a survivor", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-downstream-"));
  const outside = mkdtempSync(join(tmpdir(), "qa-outside-"));
  const scratch = mkdtempSync(join(tmpdir(), "qa-downstream-scratch-"));
  try {
    write(dir, DOWNSTREAM);
    write(outside, { "package.json": JSON.stringify({ name: "outside", type: "module", exports: "./index.mjs" }), "index.mjs": "export const twice = (n) => n * 2;\n" });
    mkdirSync(join(dir, "packages/use/node_modules/@t"), { recursive: true });
    symlinkSync(join(dir, "packages/pick"), join(dir, "packages/use/node_modules/@t/pick"), "junction");
    symlinkSync(outside, join(dir, "packages/use/node_modules/outside"), "junction");
    const diff = adding({ "packages/pick/src/pick.mjs": DOWNSTREAM["packages/pick/src/pick.mjs"]! });
    const report = await mutationReport(dir, diff, [], { scratch });
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 2, caught: 2, survivors: [], notRun: [] });
    assert.equal(readFileSync(join(dir, "packages/pick/src/pick.mjs"), "utf8"), DOWNSTREAM["packages/pick/src/pick.mjs"]);

    let clock = 0;
    const run: TestRun = async (_root, tests, limitMs) => {
      if (!tests.includes("packages/use/src/use.test.mjs")) return { passed: true, ms: 1 };
      clock += limitMs;
      return { passed: false, ms: limitMs, timedOut: true };
    };
    const timed = await mutationReport(dir, diff, [], { run, budgetMs: 300, now: () => clock });
    assert.ok(timed.ran);
    assert.deepEqual({ caught: timed.caught, survivors: timed.survivors }, { caught: 0, survivors: [] });
    assert.deepEqual(timed.notRun.map(({ line, why }) => ({ line, why })), [{ line: 1, why: "the report's time ran out first; it survived the tests in its own package that ran its line" }, { line: 2, why: "the report's time ran out first; it survived the tests in its own package that ran its line" }]);

    write(dir, { "packages/pick/src/pick.test.mjs": "import { test } from \"node:test\";\nimport { flag } from \"./pick.mjs\";\ntest(\"needs what this run lacks\", () => { flag(3); throw new Error(\"red\"); });\n" });
    const ownRed = await mutationReport(dir, diff);
    assert.ok(ownRed.ran);
    assert.deepEqual({ caught: ownRed.caught, survivors: ownRed.survivors.map(({ line }) => line), notRun: ownRed.notRun.map(({ line }) => line) }, { caught: 1, survivors: [2], notRun: [] });

    write(dir, {
      "packages/pick/src/pick.test.mjs": DOWNSTREAM["packages/pick/src/pick.test.mjs"]!,
      "packages/use/src/use.test.mjs": "import { test } from \"node:test\";\nimport { pick } from \"@t/pick\";\ntest(\"needs what this run lacks\", () => { pick(1); throw new Error(\"red\"); });\n",
    });
    const downstreamRed = await mutationReport(dir, diff);
    assert.ok(downstreamRed.ran);
    assert.deepEqual({ caught: downstreamRed.caught, survivors: downstreamRed.survivors }, { caught: 1, survivors: [] });
    assert.deepEqual(downstreamRed.notRun.map(({ line }) => line), [1]);
    assert.match(downstreamRed.notRun[0]!.why, /packages\/use\/src\/use\.test\.mjs/);
    assert.match(downstreamRed.notRun[0]!.why, /fail with nothing broken/);
  } finally {
    await removeTemp(dir);
    await removeTemp(outside);
    await removeTemp(scratch);
  }
});

const COMMAND_SELECTION: Record<string, string> = {
  "packages/library/package.json": JSON.stringify({ name: "@t/library", type: "module" }),
  "packages/library/src/verbs.mjs": [
    "export const adrNew = {",
    "  command: { family: \"adr\", name: \"new\" },",
    "  inputs: { clauses: { kind: \"text\", optional: true } },",
    "  act: async () => \"made\",",
    "};",
  ].join("\n") + "\n",
  "packages/library/src/verbs.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { adrNew } from \"./verbs.mjs\";",
    "test(\"acts directly\", async () => { assert.equal(await adrNew.act({}), \"made\"); });",
  ].join("\n") + "\n",
  "packages/noise/package.json": JSON.stringify({ name: "@t/noise", type: "module", dependencies: { "@t/library": "workspace:*" } }),
  ...Object.fromEntries(Array.from({ length: TEST_CAP + 1 }, (_, index) => [`packages/noise/src/unrelated${index}.test.mjs`, [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { adrNew } from \"../../library/src/verbs.mjs\";",
    "test(\"unrelated\", async () => { assert.equal(await adrNew.act({}), \"made\"); });",
  ].join("\n") + "\n"])),
  "packages/cli/package.json": JSON.stringify({ name: "@t/cli", type: "module", dependencies: { "@t/library": "workspace:*" } }),
  "packages/cli/src/command-input.mjs": [
    "import { adrNew } from \"../../library/src/verbs.mjs\";",
    "const adrGet = { command: { family: \"adr\", name: \"get\" }, inputs: {}, act: async () => \"got\" };",
    "const commands = [adrNew, adrGet];",
    "export function commandInput(argv) {",
    "  const mounted = commands.find(({ command }) => command.family === argv[0] && command.name === argv[1]);",
    "  if (mounted === undefined) throw new Error(\"unknown command\");",
    "  const missing = Object.entries(mounted.inputs).some(([, input]) => input.optional === false && argv[2] === undefined);",
    "  if (missing) throw new Error(\"missing clauses\");",
    "  return mounted.act({});",
    "}",
  ].join("\n") + "\n",
  "packages/cli/src/integration.mjs": "import { commandInput } from \"./command-input.mjs\";\nexport const invoke = (argv) => commandInput(argv);\n",
  "packages/cli/src/command.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { invoke } from \"./integration.mjs\";",
    "test(\"adr new\", async () => { assert.equal(await invoke([\"adr\", \"new\"]), \"made\"); });",
  ].join("\n") + "\n",
  "packages/cli/src/fixture.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "test(\"adr new fixture\", () => {",
    "  const source = String.raw`invoke([\"adr\", \"new\"])`;",
    "  assert.equal(source, 'invoke([\"adr\", \"new\"])');",
    "});",
  ].join("\n") + "\n",
  "packages/cli/src/other.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { invoke } from \"./integration.mjs\";",
    "test(\"adr get\", async () => { assert.equal(await invoke([\"adr\", \"get\"]), \"got\"); });",
  ].join("\n") + "\n",
};

test("20.5 · a verb input's optional flip selects only the downstream test invoking its exact command beyond the import cap, which catches it; same-family, fixture-text and unrelated tests stay unrun", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-command-selection-"));
  const file = "packages/library/src/verbs.mjs";
  const killer = "packages/cli/src/command.test.mjs";
  const fixture = "packages/cli/src/fixture.test.mjs";
  const other = "packages/cli/src/other.test.mjs";
  const runs: string[][] = [];
  const run: TestRun = (root, tests, limitMs, env) => {
    runs.push([...tests]);
    return runTests(root, tests, limitMs, env);
  };
  try {
    write(dir, COMMAND_SELECTION);
    const report = await mutationReport(dir, adding({ [file]: COMMAND_SELECTION[file]! }), [], { run });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    assert.deepEqual(readReach(dir, ["packages/library", "packages/noise", "packages/cli"]).downstream(file), [killer]);
    const ran = runs.flat();
    assert.ok(ran.includes(killer), runs.map((tests) => tests.join(", ")).join("\n"));
    assert.equal(ran.includes(fixture), false, runs.map((tests) => tests.join(", ")).join("\n"));
    assert.equal(ran.includes(other), false, runs.map((tests) => tests.join(", ")).join("\n"));
    assert.equal(ran.some((test) => test.startsWith("packages/noise/")), false, runs.map((tests) => tests.join(", ")).join("\n"));
  } finally {
    await removeTemp(dir);
  }
});

test("20.5 · an exact command test that survives does not exclude an ordinary import-reached downstream test, which catches the break", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-command-survivor-"));
  const file = "packages/library/src/verbs.mjs";
  const exact = "packages/cli/src/command.test.mjs";
  const ordinary = "packages/cli/src/ordinary.test.mjs";
  const runs: string[][] = [];
  const run: TestRun = (root, tests, limitMs, env) => {
    runs.push([...tests]);
    return runTests(root, tests, limitMs, env);
  };
  try {
    write(dir, {
      ...COMMAND_SELECTION,
      [exact]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { invoke } from \"./integration.mjs\";",
        "test(\"adr new with clauses\", async () => { assert.equal(await invoke([\"adr\", \"new\", \"clauses\"]), \"made\"); });",
      ].join("\n") + "\n",
      [ordinary]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { adrNew } from \"../../library/src/verbs.mjs\";",
        "test(\"clauses stay optional\", () => { assert.equal(adrNew.inputs.clauses.optional, true); });",
      ].join("\n") + "\n",
    });
    const report = await mutationReport(dir, adding({ [file]: COMMAND_SELECTION[file]! }), [], { run });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    const ran = runs.flat();
    const ranList = runs.map((tests) => tests.join(", ")).join("\n");
    assert.ok(ran.includes(exact), ranList);
    assert.ok(ran.includes(ordinary), ranList);
  } finally {
    await removeTemp(dir);
  }
});

const HELPER_COMMAND_SELECTION: Record<string, string> = {
  "packages/plans/package.json": JSON.stringify({ name: "@t/plans", type: "module" }),
  "packages/plans/src/plan.mjs": [
    "export function estimateHoursOf(text) {",
    "  const hours = Number(text);",
    "  return hours > 0 ? hours : \"refused\";",
    "}",
  ].join("\n") + "\n",
  "packages/plans/src/increments.mjs": [
    "import { estimateHoursOf } from \"./plan.mjs\";",
    "export const incrementEdit = {",
    "  command: { family: \"arc increment\", name: \"edit\" },",
    "  inputs: {},",
    "  act: async (flags) => estimateHoursOf(flags.estimateHours),",
    "};",
  ].join("\n") + "\n",
  "packages/plans/src/increments.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { incrementEdit } from \"./increments.mjs\";",
    "test(\"edit is declared\", () => { assert.equal(incrementEdit.command.name, \"edit\"); });",
  ].join("\n") + "\n",
  "packages/noise/package.json": JSON.stringify({ name: "@t/noise", type: "module", dependencies: { "@t/plans": "workspace:*" } }),
  ...Object.fromEntries(Array.from({ length: TEST_CAP + 1 }, (_, index) => [`packages/noise/src/unrelated${index}.test.mjs`, [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { estimateHoursOf } from \"../../plans/src/plan.mjs\";",
    "test(\"unrelated\", () => { assert.equal(typeof estimateHoursOf, \"function\"); });",
  ].join("\n") + "\n"])),
  "packages/cli/package.json": JSON.stringify({ name: "@t/cli", type: "module", dependencies: { "@t/plans": "workspace:*" } }),
  "packages/cli/src/run.mjs": [
    "import { incrementEdit } from \"../../plans/src/increments.mjs\";",
    "const commands = [incrementEdit];",
    "export async function run(argv) {",
    "  const mounted = commands.find(({ command }) => argv.slice(0, 3).join(\" \") === `${command.family} ${command.name}`);",
    "  if (mounted === undefined) throw new Error(\"unknown command\");",
    "  const at = argv.indexOf(\"--estimate-hours\");",
    "  return mounted.act({ estimateHours: at < 0 ? undefined : argv[at + 1] });",
    "}",
  ].join("\n") + "\n",
  "packages/cli/src/arcs-increment-edit.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { run } from \"./run.mjs\";",
    "test(\"a zero estimate is refused\", async () => { assert.equal(await run([\"arc\", \"increment\", \"edit\", \"id\", \"--estimate-hours\", \"0\"]), \"refused\"); });",
  ].join("\n") + "\n",
};

test("20.5 · a break in a helper file declaring no command, imported by a verb file declaring a two-word family's command, is caught by the downstream test running that command's argv beyond the import cap, with the cap's unrelated importers unrun", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-helper-command-"));
  const file = "packages/plans/src/plan.mjs";
  const killer = "packages/cli/src/arcs-increment-edit.test.mjs";
  const runs: string[][] = [];
  const run: TestRun = (root, tests, limitMs, env) => {
    runs.push([...tests]);
    return runTests(root, tests, limitMs, env);
  };
  try {
    write(dir, HELPER_COMMAND_SELECTION);
    const report = await mutationReport(dir, adding({ [file]: HELPER_COMMAND_SELECTION[file]! }), [], { run });
    assert.ok(report.ran);
    const ranList = runs.map((tests) => tests.join(", ")).join("\n");
    assert.ok(readReach(dir, ["packages/plans", "packages/noise", "packages/cli"]).downstream(file).includes(killer), ranList);
    assert.deepEqual({ survivors: report.survivors, notRun: report.notRun, uncaught: report.planted - report.caught }, { survivors: [], notRun: [], uncaught: 0 }, ranList);
    assert.ok(report.caught > 0, ranList);
    const ran = runs.flat();
    assert.ok(ran.includes(killer), ranList);
    assert.equal(ran.some((test) => test.startsWith("packages/noise/")), false, ranList);
  } finally {
    await removeTemp(dir);
  }
});

const MIXED: Record<string, string> = {
  "packages/mixed/package.json": JSON.stringify({ name: "@t/mixed", type: "module" }),
  "packages/mixed/src/same.mjs": "export const same = (a, b) => a === b;\n",
  "packages/mixed/src/same.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { same } from \"./same.mjs\";",
    "test(\"always red\", () => { assert.fail(\"needs what this run lacks\"); });",
    "test(\"same\", () => { assert.equal(same(1, 1), true); });",
  ].join("\n") + "\n",
};

test("20.6 · a break is caught when a test that passed with nothing broken no longer passes with it planted, so a test failing unbroken leaves out only itself, not the other tests in its file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-mixed-"));
  try {
    write(dir, MIXED);
    const report = await mutationReport(dir, adding({ "packages/mixed/src/same.mjs": MIXED["packages/mixed/src/same.mjs"]! }));
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    assert.equal(readFileSync(join(dir, "packages/mixed/src/same.mjs"), "utf8"), MIXED["packages/mixed/src/same.mjs"]);
  } finally {
    await removeTemp(dir);
  }
});

const HALF_RED: Record<string, string> = {
  "packages/halfred/package.json": JSON.stringify({ name: "@t/halfred", type: "module" }),
  "packages/halfred/src/same.mjs": "export const same = (a, b) => a === b;\n",
  "packages/halfred/src/weak.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { same } from \"./same.mjs\";",
    "test(\"same answers\", () => { assert.equal(typeof same(1, 1), \"boolean\"); });",
  ].join("\n") + "\n",
  "packages/halfred/src/red.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { same } from \"./same.mjs\";",
    "test(\"same, where this run cannot\", () => { assert.fail(\"needs what this run lacks\"); assert.equal(same(1, 1), true); });",
  ].join("\n") + "\n",
};

test("20.12 · a report names each test file it left out for failing with nothing broken beside the survivors of the file it reaches", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-halfred-"));
  try {
    write(dir, HALF_RED);
    const report = await mutationReport(dir, adding({ "packages/halfred/src/same.mjs": HALF_RED["packages/halfred/src/same.mjs"]! }));
    assert.ok(report.ran);
    assert.deepEqual({ survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), leftOut: report.leftOut }, {
      survivors: ["packages/halfred/src/same.mjs:1"],
      leftOut: [{ file: "packages/halfred/src/same.mjs", tests: ["packages/halfred/src/red.test.mjs"] }],
    });
    assert.match(mutationText(report), /left out {2}packages\/halfred\/src\/same\.mjs: packages\/halfred\/src\/red\.test\.mjs fails with nothing broken, so it judged none of the file's breaks/);

    const file = "packages/halfred/src/same.mjs";
    const red = new Set(["own/red1.test.mjs", "own/red2.test.mjs", "use/red.test.mjs"]);
    const run: TestRun = async (_root, tests) => ({ passed: tests.every((one) => !red.has(one)), ms: 1 });
    const reach = (own: string[], downstream: string[]) => ({ tests: () => own, downstream: () => downstream, damage: () => 0 });
    const both = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], { run, reach: reach(["own/weak.test.mjs", "own/red1.test.mjs", "own/red2.test.mjs"], ["use/weak.test.mjs", "use/red.test.mjs"]) });
    assert.ok(both.ran);
    assert.deepEqual({ survivors: both.survivors.length, leftOut: both.leftOut }, { survivors: 1, leftOut: [{ file, tests: ["own/red1.test.mjs", "own/red2.test.mjs", "use/red.test.mjs"] }] });
    assert.match(mutationText(both), /left out {2}packages\/halfred\/src\/same\.mjs: own\/red1\.test\.mjs, own\/red2\.test\.mjs, use\/red\.test\.mjs fail with nothing broken, so they judged none of the file's breaks/);

    const none = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], { run, reach: reach(["own/red1.test.mjs"], []) });
    assert.ok(none.ran);
    assert.deepEqual({ notRun: none.notRun.length, leftOut: none.leftOut }, { notRun: 1, leftOut: undefined });
  } finally {
    await removeTemp(dir);
  }
});

test("20.51 · a left-out test file's real unbroken failure output is kept as evidence and quoted by mutationText", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-halfred-evidence-"));
  try {
    write(dir, HALF_RED);
    const report = await mutationReport(dir, adding({ "packages/halfred/src/same.mjs": HALF_RED["packages/halfred/src/same.mjs"]! }));
    assert.ok(report.ran);
    const text = mutationText(report);
    const evidence = report.leftOutEvidence?.["packages/halfred/src/same.mjs"]?.["packages/halfred/src/red.test.mjs"];
    assert.ok(evidence, `the left-out run's failure output is missing from ${text}`);
    assert.match(evidence, /AssertionError/);
    assert.match(evidence, /needs what this run lacks/);
    assert.ok(text.includes(evidence), `mutationText must quote the left-out run's failure output: ${text}`);
  } finally {
    await removeTemp(dir);
  }
});

test("20.51 · a report leaves a test file whose unbroken run timed out beside a judging file and quotes that run's timeout reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-half-timeout-"));
  const hanging = "packages/halfred/src/red.test.mjs";
  const file = "packages/halfred/src/same.mjs";
  try {
    write(dir, {
      ...HALF_RED,
      [hanging]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { same } from \"./same.mjs\";",
        "test(\"same, after the run's cap\", async () => { assert.equal(same(1, 1), true); await new Promise(() => {}); });",
      ].join("\n") + "\n",
    });
    const run: TestRun = async (_root, tests) => {
      if (tests.length !== 1) return { passed: false, ms: 1 };
      if (tests[0] === hanging) return { passed: false, ms: 2000, timedOut: true };
      return { passed: true, ms: 1 };
    };
    const report = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], { run });
    assert.ok(report.ran);
    assert.deepEqual({ survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun, leftOut: report.leftOut?.map(({ file, tests }) => ({ file, tests })) }, {
      survivors: ["packages/halfred/src/same.mjs:1"],
      notRun: [],
      leftOut: [{ file, tests: [hanging] }],
    });
    const text = mutationText(report);
    assert.match(text, /left out {2}packages\/halfred\/src\/same\.mjs: packages\/halfred\/src\/red\.test\.mjs fails with nothing broken, so it judged none of the file's breaks/);
    const evidence = report.leftOutEvidence?.[file]?.[hanging];
    assert.ok(evidence, `the left-out run's timeout reason is missing from ${text}`);
    assert.match(evidence, /timed out after 2000 ms/i);
    assert.ok(text.includes(evidence), `mutationText must quote the left-out run's timeout reason: ${text}`);
  } finally {
    await removeTemp(dir);
  }
});

test("20.51 · a non-timeout failure completed at budget expiry keeps its left-out output while the break goes not run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-expired-completed-"));
  const file = "packages/halfred/src/same.mjs";
  const weak = "packages/halfred/src/weak.test.mjs";
  const red = "packages/halfred/src/red.test.mjs";
  const output = "AssertionError: needs what this run lacks";
  const calls: string[][] = [];
  let time = 0;
  try {
    write(dir, HALF_RED);
    const run: TestRun = async (_root, tests) => {
      calls.push([...tests]);
      if (tests.length !== 1) return { passed: false, ms: 1 };
      if (tests[0] === weak) return { passed: true, ms: 1 };
      assert.deepEqual(tests, [red]);
      time = 11;
      return { passed: false, ms: 11, output };
    };
    const report = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], {
      run,
      reach: { tests: () => [weak, red], downstream: () => [], damage: () => 0 },
      budgetMs: 10,
      now: () => time,
    });
    assert.ok(report.ran);
    assert.deepEqual(calls, [[weak, red], [weak], [red]]);
    assert.deepEqual({ survivors: report.survivors, notRun: report.notRun.map(({ file, line }) => `${file}:${line}`), leftOut: report.leftOut?.map(({ file, tests }) => ({ file, tests })) }, {
      survivors: [],
      notRun: ["packages/halfred/src/same.mjs:1"],
      leftOut: [{ file, tests: [red] }],
    });
    assert.equal(report.leftOutEvidence?.[file]?.[red], output);
    assert.ok(mutationText(report).includes(output), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.37 · when the combined unbroken run of the test files reaching a file fails on one test, only the file holding that failure and the file the run named no test of are run again alone, the others' passing tests are kept, and a break they catch is counted caught", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-combined-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const original = HALF_RED[file]!;
    const [a, b, c, d] = ["own/a.test.mjs", "own/b.test.mjs", "own/c.test.mjs", "own/d.test.mjs"] as const;
    const unbrokenRuns: string[][] = [];
    const run: TestRun = async (root, tests) => {
      if (readFileSync(join(root, file), "utf8") !== original) return { passed: false, ms: 1, passing: tests.filter((one) => one !== a).map((one) => `${one}:1:1 ok`), failing: [] };
      unbrokenRuns.push([...tests]);
      if (tests.length > 1) return { passed: false, ms: 1, passing: [a, b, c].map((one) => `${one}:1:1 ok`), failing: [`${b}:2:1 bad`] };
      return tests[0] === b ? { passed: false, ms: 1, passing: [`${b}:1:1 ok`], failing: [`${b}:2:1 bad`] } : { passed: true, ms: 1, passing: [`${tests[0]}:1:1 ok`], failing: [] };
    };
    const report = await mutationReport(dir, adding({ [file]: original }), [], { run, reach: { tests: () => [a, b, c, d], downstream: () => [], damage: () => 0 } });
    assert.ok(report.ran);
    assert.deepEqual(unbrokenRuns, [[a, b, c, d], [b], [d], [a, b, c, d]]);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const ENVIRONED: Record<string, string> = {
  "packages/environed/package.json": JSON.stringify({ name: "@t/environed", type: "module" }),
  "packages/environed/src/same.mjs": "export const same = (a, b) => a === b;\n",
  "packages/environed/src/same.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { same } from \"./same.mjs\";",
    "test(\"same, as no session\", () => {",
    "  assert.deepEqual([process.env.STORYTREE_SESSION_ID, process.env.CODEX_THREAD_ID, process.env.CLAUDE_CODE_SESSION_ID, process.env.STORYTREE_EMBEDDER], [undefined, undefined, undefined, \"off\"]);",
    "  assert.equal(same(1, 1), true);",
    "});",
  ].join("\n") + "\n",
};

test("20.7 · a report run from inside an agent's session gives its tests the environment `pnpm test` gives them, so a test reading it passes unbroken and catches its break", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-environed-"));
  try {
    write(dir, ENVIRONED);
    const lane: TestRun = (root, tests, limitMs, env = process.env) => runTests(root, tests, limitMs, { ...env, STORYTREE_SESSION_ID: "a-lane", CODEX_THREAD_ID: "a-thread", CLAUDE_CODE_SESSION_ID: "a-claude" });
    const report = await mutationReport(dir, adding({ "packages/environed/src/same.mjs": ENVIRONED["packages/environed/src/same.mjs"]! }), [], { run: lane });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, notRun: report.notRun }, { planted: 1, caught: 1, notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.13 · a test run the report times out leaves no process of its tests running, even a busy loop below a parent in a process group of its own", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-leaky-"));
  const pids = join(dir, "pids");
  write(dir, { "leaky.test.mjs": [
    "import { spawn } from \"node:child_process\";",
    "import { writeFileSync } from \"node:fs\";",
    "import { test } from \"node:test\";",
    "test(\"waits on a spinning grandchild\", () => {",
    `  const parent = spawn(process.execPath, ["-e", ${JSON.stringify(`const spin = require("node:child_process").spawn(process.execPath, ["-e", "for (;;) {}"], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(pids)}, process.pid + " " + spin.pid); setInterval(() => {}, 1000);`)}], { stdio: "ignore", detached: true });`,
    "  return new Promise(() => {}).finally(() => process.kill(-parent.pid, \"SIGKILL\"));",
    "});",
  ].join("\n") + "\n" });
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let left: number[] = [];
  try {
    const run = runTests(dir, ["leaky.test.mjs"], 10_000);
    await waitUntil(() => existsSync(pids) && readFileSync(pids, "utf8").includes(" "), 20_000, "the test to start its spinning grandchild");
    left = readFileSync(pids, "utf8").split(" ").map(Number);
    assert.ok(left.every(alive), "both run while the test waits");
    const result = await run;
    assert.equal(result.timedOut, true);
    await waitUntil(() => !left.some(alive), 5_000, "the timed-out run's detached parent and its spinning child to be gone");
  } finally {
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
      }
    }
    await removeTemp(dir);
  }
});

const KILLED = { file: "packages/killed/src/on.mjs", text: "export const on = (x) => x === 1;\n" };
const KILLED_REACH = { tests: () => ["packages/killed/src/on.test.mjs"], downstream: () => [], damage: () => 0 };

test("20.44 · a custom run observing the selected tests gets the throwaway Postgres URL and data folder on every run, stopped and removed with the report, with an explicit environment value taking precedence", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-custom-run-pg-"));
  const scratch = mkdtempSync(join(tmpdir(), "qa-custom-run-pg-scratch-"));
  const names = ["STORYTREE_TEST_PG_URL", "STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_TEST_PG_DATA"] as const;
  const inherited = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  const testFile = "packages/killed/src/on.test.mjs";
  const admin = "postgres://explicit-admin.invalid/postgres";
  const pg = pathToFileURL(createRequire(createRequire(import.meta.url).resolve("@storytree/local-postgres")).resolve("pg")).href;
  const seen: { tests: string[]; url: string | undefined; admin: string | undefined; data: string | undefined; dataPresent: boolean }[] = [];
  try {
    write(dir, {
      [KILLED.file]: KILLED.text,
      [testFile]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { on } from \"./on.mjs\";",
        "test(\"uses the report's Postgres\", async () => {",
        "  assert.equal(typeof process.env.STORYTREE_TEST_PG_URL, \"string\");",
        "  assert.equal(typeof process.env.STORYTREE_TEST_PG_DATA, \"string\");",
        `  assert.equal(process.env.STORYTREE_TEST_PG_ADMIN_URL, ${JSON.stringify(admin)});`,
        `  const { default: pg } = await import(${JSON.stringify(pg)});`,
        "  const client = new pg.Client(process.env.STORYTREE_TEST_PG_URL);",
        "  await client.connect();",
        "  try { assert.equal((await client.query(\"SELECT 1 AS one\")).rows[0].one, 1); } finally { await client.end(); }",
        "  assert.equal(on(1), true);",
        "});",
      ].join("\n") + "\n",
    });
    const run: TestRun = async (root, tests, limitMs, env, options) => {
      const data = env?.["STORYTREE_TEST_PG_DATA"];
      seen.push({ tests: [...tests], url: env?.["STORYTREE_TEST_PG_URL"], admin: env?.["STORYTREE_TEST_PG_ADMIN_URL"], data, dataPresent: data !== undefined && existsSync(data) });
      return runTests(root, tests, limitMs, env, options);
    };
    const report = await mutationReport(dir, adding({ [KILLED.file]: KILLED.text }), [], { run, scratch, reach: KILLED_REACH, env: { STORYTREE_TEST_PG_ADMIN_URL: admin } });
    assert.ok(report.ran);
    const first = seen[0]!;
    assert.equal(typeof first.url, "string", "the custom run receives the throwaway Postgres URL");
    assert.equal(typeof first.data, "string");
    assert.equal(dirname(dirname(first.data!)), scratch);
    for (const one of seen) {
      assert.deepEqual(one.tests, [testFile]);
      assert.equal(one.url, first.url);
      assert.equal(one.admin, admin);
      assert.equal(one.data, first.data);
      assert.equal(one.dataPresent, true);
    }
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    assert.equal(existsSync(first.data!), false);
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith("st-mutation-pg-")), []);
  } finally {
    for (const [name, value] of inherited) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await removeTemp(dir);
    await removeTemp(scratch);
  }
});

async function killedMidBreak(dir: string, diff: string, scratch: string, beside: () => Promise<void> = async () => {}): Promise<void> {
  const script = join(dir, "hang.mjs");
  const planted = join(dir, "planted");
  writeFileSync(script, [
    `import { mutationReport } from ${JSON.stringify(new URL("./mutation.ts", import.meta.url).href)};`,
    "import { readFileSync, writeFileSync } from \"node:fs\";",
    "import { join } from \"node:path\";",
    "setInterval(() => {}, 1000);",
    `const reach = { tests: () => ["packages/killed/src/on.test.mjs"], downstream: () => [], damage: () => 0 };`,
    `const first = ${JSON.stringify(KILLED.text)};`,
    `await mutationReport(${JSON.stringify(dir)}, ${JSON.stringify(diff)}, [], { scratch: ${JSON.stringify(scratch)}, reach, run: async (root) => readFileSync(join(root, ${JSON.stringify(KILLED.file)}), "utf8") === first ? { passed: true, ms: 1 } : (writeFileSync(${JSON.stringify(planted)}, ""), new Promise(() => {})) });`,
  ].join("\n") + "\n");
  const hanging = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), script], { cwd: dir, stdio: "ignore" });
  const gone = new Promise((resolve) => hanging.once("exit", resolve));
  try {
    await waitUntil(() => existsSync(planted), 30_000, "the hanging report to plant its break");
    await beside();
  } finally {
    hanging.kill("SIGKILL");
    await gone;
  }
}

test("20.8 · a report never changes the checkout it is given: its breaks are planted in a copy, so a reader of the checkout, or a report beside it, sees its files unchanged, and a killed report's copy is removed by the next report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-killed-"));
  const scratch = mkdtempSync(join(tmpdir(), "qa-killed-scratch-"));
  const target = join(dir, KILLED.file);
  const diff = adding({ [KILLED.file]: KILLED.text });
  try {
    write(dir, { [KILLED.file]: KILLED.text });
    const seen: { checkout: string; ran: string }[] = [];
    const report = await mutationReport(dir, diff, [], { scratch, reach: KILLED_REACH, run: async (root) => { seen.push({ checkout: readFileSync(target, "utf8"), ran: readFileSync(join(root, KILLED.file), "utf8") }); return { passed: seen[seen.length - 1]!.ran === KILLED.text, ms: 1 }; } });
    assert.deepEqual({ ran: report.ran, caught: report.ran && report.caught }, { ran: true, caught: 1 });
    assert.deepEqual(seen.map(({ checkout }) => checkout), [KILLED.text, KILLED.text, KILLED.text], "the checkout unchanged while every run runs");
    assert.deepEqual(seen.map(({ ran }) => ran), [KILLED.text, KILLED.text, "export const on = (x) => x !== 1;\n"], "the break planted where the tests run");

    await killedMidBreak(dir, diff, scratch, async () => {
      assert.equal(readFileSync(target, "utf8"), KILLED.text, "the checkout unchanged while a break is planted");
      const beside = await mutationReport(dir, diff, [], { scratch, reach: KILLED_REACH, run: async (root) => ({ passed: readFileSync(join(root, KILLED.file), "utf8") === KILLED.text, ms: 1 }) });
      assert.deepEqual({ ran: beside.ran, caught: beside.ran && beside.caught }, { ran: true, caught: 1 }, "a report beside it runs on the original");
    });
    const left = readdirSync(scratch).filter((name) => name.startsWith("st-mutation-copy-"));
    assert.equal(left.length, 1, "the killed report's copy is left");
    assert.equal(readFileSync(target, "utf8"), KILLED.text);
    await mutationReport(dir, diff, [], { scratch, reach: KILLED_REACH, run: async () => ({ passed: true, ms: 1 }) });
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith("st-mutation-copy-")), [], "the next report removes it, and its own");
  } finally {
    await removeTemp(dir);
    await removeTemp(scratch);
  }
});

const ASKS_GIT: Record<string, string> = {
  "plugins/lab/package.json": JSON.stringify({ name: "lab", private: true, type: "module" }),
  "plugins/lab/src/on.mjs": "export const on = (x) => x === 1;\n",
  "plugins/lab/src/on.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import { realpathSync } from \"node:fs\";",
    "import { resolve } from \"node:path\";",
    "import { test } from \"node:test\";",
    "import { on } from \"./on.mjs\";",
    "const git = (...args) => execFileSync(\"git\", args, { cwd: import.meta.dirname, encoding: \"utf8\" }).trim();",
    "const top = realpathSync.native(git(\"rev-parse\", \"--show-toplevel\"));",
    "const head = git(\"rev-parse\", \"HEAD\");",
    "test(\"on\", () => { assert.equal(top, realpathSync.native(resolve(import.meta.dirname, \"../../..\"))); assert.match(head, /^[0-9a-f]{40}$/); assert.equal(on(1), true); });",
  ].join("\n") + "\n",
};

test("20.8 · a report's copy is a Git checkout of its own at the checkout's commit, so a test asking Git where it runs finds the copy and judges the break, and the checkout's repository is left as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-git-"));
  try {
    write(dir, ASKS_GIT);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "lab");
    const before = git("status", "--porcelain");
    const report = await mutationReport(dir, adding({ "plugins/lab/src/on.mjs": ASKS_GIT["plugins/lab/src/on.mjs"]! }));
    assert.deepEqual({ ran: report.ran, caught: report.ran && report.caught, notRun: report.ran && report.notRun }, { ran: true, caught: 1, notRun: [] });
    assert.equal(git("status", "--porcelain"), before);
  } finally {
    await removeTemp(dir);
  }
});

test("20.9 · the throwaway Postgres of a report killed outright is stopped and its folder removed when the next report starts, and a live report's, or a process its stale pid file names that is not its server, is left alone", async () => {
  const gone = spawn(process.execPath, ["-e", ""]);
  await new Promise((resolve) => gone.once("exit", resolve));
  const scratch = mkdtempSync(join(tmpdir(), "qa-scratch-"));
  const orphan = mkdtempSync(join(scratch, `st-mutation-pg-${gone.pid}-`));
  const stale = mkdtempSync(join(scratch, `st-mutation-pg-${gone.pid}-`));
  const live = mkdtempSync(join(scratch, `st-mutation-pg-${process.pid}-`));
  const dir = mkdtempSync(join(tmpdir(), "qa-orphan-"));
  const sleep = (...args: string[]) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ...args], { stdio: "ignore" });
  const server = sleep("-D", join(orphan, "data"));
  const stranger = sleep();
  try {
    assert.notEqual(server.pid, gone.pid, "the dead report's pid was handed to its server; run again");
    write(orphan, { "data/postmaster.pid": `${server.pid}\n${join(orphan, "data")}\n` });
    write(stale, { "data/postmaster.pid": `${stranger.pid}\n${join(stale, "data")}\n` });
    write(live, { "data/postmaster.pid": `${server.pid}\n${join(live, "data")}\n` });
    const report = await mutationReport(dir, "", [], { scratch });
    assert.ok(report.ran);
    await waitUntil(() => server.exitCode !== null || server.signalCode !== null, 10_000, "the orphaned server to stop");
    assert.equal(existsSync(orphan), false, "its folder goes");
    assert.equal(existsSync(live), true, "a live report's folder stays");
    await quietFor(() => stranger.exitCode !== null || stranger.signalCode !== null, 1_000, "a process that is not the folder's server ending");
  } finally {
    server.kill("SIGKILL");
    stranger.kill("SIGKILL");
    await removeTemp(scratch);
    await removeTemp(dir);
  }
});

function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-mutation-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(dir, "README.md"), "demo\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(dir, PACKAGE);
  git("add", ".");
  git("commit", "-qm", "change");
  write(dir, { ".pgtest/red-runs.jsonl": [["packages/demo/src/grade.test.mjs", "grades"], ["packages/demo/src/broken.test.mjs", "always red"]].map(([file, test]) => JSON.stringify({ file, test })).join("\n") + "\n" });
  return dir;
}

async function plan(library: Library): Promise<string> {
  const story = await library.addStory({ title: "Grades" });
  const capability = await library.addCapability({ title: "1 · Grading", story: story.id });
  const arc = await library.createArc({ title: "Grade", intent: "Grade numbers", endState: "Numbers graded", stories: [story.id] });
  return (await library.addIncrement({ arc: arc.id, title: "Grade", objective: "Grade numbers", body: "Grade numbers.", capabilities: [capability.id] })).id;
}

type Act = (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<{ text: string; data: Record<string, unknown> }>;

function tools(): Record<string, Act> {
  const found: Record<string, Act> = {};
  qualityTools().registerTools!((name, _description, _input, act) => { found[name] = act as never; });
  return found;
}

const CLEAN: ReviewReturn = { review: 1, checks: [], contracts: [] };

test("20.3 · the brief read from a change's worktree carries its mutation report, and taking its return records each survivor as a hit found by the mutation report, standing until answered", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: dir }, call);
      assert.match(brief.text, /Mutation report: 5 breaks planted on the change's lines, 2 caught by a test, 2 survived, 1 not run/);
      assert.match(brief.text, /packages\/demo\/src\/grade\.mjs:2 {2}`>` to `<=` {2}\(2 files depend on it\)/);

      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: dir }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; file: string; line: number; foundBy: string; source?: string }[] }).hits;
      assert.deepEqual(hits.map(({ check, file, line, foundBy, source }) => ({ check, file, line, foundBy, source })), [
        { check: MUTATION_SURVIVOR, file: "packages/demo/src/grade.mjs", line: 2, foundBy: "mutation", source: "if (n > 100 && strict) return \"huge\";" },
        { check: MUTATION_SURVIVOR, file: "packages/demo/src/loud.mjs", line: 2, foundBy: "mutation", source: "export const loud = (n) => grade(n) === \"big\";" },
      ]);
      assert.equal((await (await openReviews(storytree)).standing(library.name, increment)).length, 2);
      assert.match(taken.text, /2 findings stand/);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.10 · the brief's mutation report runs on each outside checkout it reads too, its survivors named by their checkout and recorded as hits with the review; one that cannot run there says why under its name", async () => {
  const own = mkdtempSync(join(tmpdir(), "qa-mutation-own-"));
  const other = checkout();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: own });
    git("init", "-q");
    writeFileSync(join(own, "README.md"), "demo\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(own, "README.md"), "demo, changed\n");
    git("commit", "-qam", "change");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: own, also: [other] }, call);
      assert.ok(brief.text.includes(`Mutation report on the checkout ${other}: 5 breaks planted on the change's lines, 2 caught by a test, 2 survived, 1 not run`), brief.text);

      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: own, also: [other] }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; package: string; file: string; line: number; found: string }[] }).hits.filter(({ check }) => check === MUTATION_SURVIVOR);
      assert.deepEqual(hits.map(({ package: pkg, file, line }) => ({ package: pkg, file, line })), [
        { package: "demo", file: "packages/demo/src/grade.mjs", line: 2 },
        { package: "demo", file: "packages/demo/src/loud.mjs", line: 2 },
      ]);
      assert.ok(hits.every(({ found }) => found.includes(other)), hits.map(({ found }) => found).join("\n"));

      const reviews = await openReviews(storytree);
      const again = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      const { text } = await briefWithReport(storytree, again, own, { run: async () => { throw new Error("no node to run tests with"); } });
      assert.ok(text.includes(`Mutation report on the checkout ${other}: not run (no node to run tests with)`), text);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.20 · the brief's report on its factory worktree runs that worktree's tests with STORYTREE_CHECKOUT naming the own checkout when that checkout's package.json is named storytree, and neither the own checkout's runs nor an also half's get it; an own checkout named otherwise gives the factory's runs no such variable", async () => {
  const repo = (prefix: string, files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
    git("init", "-q");
    writeFileSync(join(dir, "README.md"), "demo\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    write(dir, files);
    git("add", ".");
    git("commit", "-qm", "change");
    return dir;
  };
  const own = repo("qa-checkout-own-", { ...PACKAGE, "package.json": JSON.stringify({ name: "storytree", private: true, type: "module" }) });
  const factory = repo("qa-checkout-factory-", FACTORY);
  const half = repo("qa-checkout-half-", INFRA);
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const read = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(half)]);
      const brief = { ...read, factory: { plugins: ["voice"], folder: factory, diff: worktreeChange(factory).diff } };
      const runs: { tests: readonly string[]; checkout: string | undefined }[] = [];
      const run: TestRun = async (_root, tests, _limitMs, env) => {
        runs.push({ tests, checkout: env?.["STORYTREE_CHECKOUT"] });
        return { passed: true, ms: 1 };
      };
      const under = (folder: string) => runs.filter(({ tests }) => tests.every((file) => file.startsWith(folder)));

      await briefWithReport(storytree, brief, own, { run });
      assert.ok(under("plugins/").length > 0 && under("packages/").length > 0 && under("infra/").length > 0, JSON.stringify(runs));
      assert.deepEqual(under("plugins/").map(({ checkout }) => checkout), under("plugins/").map(() => own));
      assert.ok(under("packages/").every(({ checkout }) => checkout !== own), JSON.stringify(under("packages/")));
      assert.ok(under("infra/").every(({ checkout }) => checkout !== own), JSON.stringify(under("infra/")));

      write(own, { "package.json": JSON.stringify({ name: "storytree-docs", private: true, type: "module" }) });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "renamed"], { cwd: own });
      runs.length = 0;
      await briefWithReport(storytree, brief, own, { run });
      assert.ok(under("plugins/").length > 0, JSON.stringify(runs));
      assert.ok(under("plugins/").every(({ checkout }) => checkout !== own), JSON.stringify(under("plugins/")));
    });
  } finally {
    await removeTemp(own);
    await removeTemp(factory);
    await removeTemp(half);
  }
});

test("20.4 · a rejected survivor's line joins the arid list and is not offered again, and stands no longer without a review accepting it; a report that cannot run says why and the brief goes on", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      await tools().quality_brief!({ increment, worktree: dir }, call);
      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: dir }, call);
      const [grade, loud] = (taken.data["taken"] as { hits: { id: number }[] }).hits;
      const ledger = await openLedger(storytree);
      await ledger.answer(library.name, grade!.id, { answer: "rejected", reason: "a strict grade above 100 is never asked for" });
      await ledger.answer(library.name, loud!.id, { answer: "fixed" });

      const reviews = await openReviews(storytree);
      assert.deepEqual(await reviews.standing(library.name, increment), []);
      assert.deepEqual(await aridList(storytree, library.name), [{ file: "packages/demo/src/grade.mjs", source: "if (n > 100 && strict) return \"huge\";" }]);
      const again = await mutationReport(dir, adding(PACKAGE), await aridList(storytree, library.name));
      assert.equal(again.ran && again.planted, 4);
      assert.ok(again.ran && !again.survivors.some(({ file }) => file === "packages/demo/src/grade.mjs"));

      const brief = await reviews.brief(library, increment, adding(PACKAGE));
      const { text, mutation } = await briefWithReport(storytree, brief, dir, { run: async () => { throw new Error("no node to run tests with"); } });
      assert.deepEqual(mutation, { ran: false, reason: "no node to run tests with" });
      assert.match(text, /Mutation report: not run \(no node to run tests with\)/);
    });
  } finally {
    await removeTemp(dir);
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

const WEAKENED: Record<string, string> = {
  "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
  "packages/demo/src/grade.mjs": [
    "export function grade(n) {",
    "  if (n > 10) return \"big\";",
    "  return n < 0 ? \"negative\" : \"small\";",
    "}",
  ].join("\n") + "\n",
  "packages/demo/src/grade.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { grade } from \"./grade.mjs\";",
    "test(\"grades\", () => {",
    "  assert.equal(grade(11), \"big\");",
    "  assert.equal(grade(5), \"small\");",
    "});",
  ].join("\n") + "\n",
};

function weakenedCheckout(): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakened-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q");
  write(dir, WEAKENED);
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(dir, { "packages/demo/src/grade.test.mjs": WEAKENED["packages/demo/src/grade.test.mjs"]!.replace("  assert.equal(grade(5), \"small\");\n", "") });
  git("commit", "-qam", "weaken");
  return dir;
}

test("20.15 · a test the change edits is judged old against new on the source it reaches: a break its old version caught and its new one misses is a hit on the test naming the break and the old test, in an outside checkout too", async () => {
  const dir = weakenedCheckout();
  const other = weakenedCheckout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: dir, also: [other] }, call);
      assert.match(brief.text, /edited test {2}packages\/demo\/src\/grade\.test\.mjs: 3 breaks planted on the source it reaches, each run against its version before the change and its new one: the old caught 3, the new missed 1 of those/);
      assert.match(brief.text, /weakened {2}packages\/demo\/src\/grade\.mjs:3 {2}`<` to `>=`, caught by its old "grades", missed by the new/);
      assert.ok(brief.text.includes(`Mutation report on the checkout ${other}: the change adds no line a break fits outside arid code; the test file it edits is judged old against new below.`), brief.text);

      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: dir, also: [other] }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; file: string; line: number; found: string; source?: string }[] }).hits.filter(({ check }) => check === MUTATION_WEAKENING);
      assert.deepEqual(hits.map(({ file, line, source, found }) => ({ file, line, source, outside: found.includes(other) })), [
        { file: "packages/demo/src/grade.test.mjs", line: 6, source: undefined, outside: false },
        { file: "packages/demo/src/grade.test.mjs", line: 6, source: undefined, outside: true },
      ]);
      assert.match(hits[0]!.found, /misses `<` to `>=` at packages\/demo\/src\/grade\.mjs:3/);
    });
  } finally {
    await removeTemp(dir);
    await removeTemp(other);
  }
});

test("20.15 · an edited test whose version before the change fails with nothing broken (re-pinned beside a bug), or with no commit to read that version from, is not judged and says why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-repinned-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    write(dir, WEAKENED);
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.mjs": WEAKENED["packages/demo/src/grade.mjs"]!.replace("return \"big\"", "return \"huge\""),
      "packages/demo/src/grade.test.mjs": WEAKENED["packages/demo/src/grade.test.mjs"]!.replace("\"big\"", "\"huge\""),
    });
    git("commit", "-qam", "re-pin beside a bug");
    const diff = git("diff", from, "HEAD");
    const judged = await mutationReport(dir, diff, [], { from });
    assert.ok(judged.ran);
    assert.deepEqual(judged.edited?.map(({ test, caught, weakened, why }) => ({ test, caught, weakened: weakened.length, why })), [
      { test: "packages/demo/src/grade.test.mjs", caught: 0, weakened: 0, why: "its version before the change fails with nothing broken, so no break can be judged against it" },
    ]);
    assert.match(mutationText(judged), /edited test {2}packages\/demo\/src\/grade\.test\.mjs: not judged: its version before the change fails with nothing broken/);
    const unread = await mutationReport(dir, diff);
    assert.ok(unread.ran);
    assert.equal(unread.edited?.[0]?.why, "no commit to read its version before the change from");
  } finally {
    await removeTemp(dir);
  }
});

test("20.15 · an edited test is not judged, saying why, when its new version fails unbroken, its old version cannot be read, the source it reaches has no breakable line, its run names no passing tests, or time runs out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-unjudged-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const NAME = {
      "packages/demo/src/name.mjs": "export const name = \"demo\";\n",
      "packages/demo/src/name.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { name } from \"./name.mjs\";\ntest(\"names\", () => { assert.equal(name, \"demo\"); });\n",
    };
    git("init", "-q");
    write(dir, { ...WEAKENED, ...NAME });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.test.mjs": WEAKENED["packages/demo/src/grade.test.mjs"]!.replace("\"big\"", "\"huge\""),
      "packages/demo/src/name.test.mjs": NAME["packages/demo/src/name.test.mjs"].replace("test(\"names\"", "test(\"names the demo\""),
    });
    git("commit", "-qam", "edit two tests");
    const diff = git("diff", from, "HEAD");
    const why = (report: Awaited<ReturnType<typeof mutationReport>>) => (report.ran ? report.edited ?? [] : []).map(({ test, why: reason }) => ({ test: test.split("/").pop(), why: reason }));
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from })), [
      { test: "grade.test.mjs", why: "its new version fails with nothing broken" },
      { test: "name.test.mjs", why: "the source it reaches has no line a break fits" },
    ]);
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from: "0123456789abcdef0123456789abcdef01234567" }))[0], { test: "grade.test.mjs", why: "its version at 0123456789ab could not be read" });
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, run: async () => ({ passed: true, ms: 1 }) }))[0], { test: "grade.test.mjs", why: "its test run could not name the tests that passed" });
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, budgetMs: 0 }))[0], { test: "grade.test.mjs", why: "the report's time ran out first" });
  } finally {
    await removeTemp(dir);
  }
});

test("20.69 · an edited test file that does not exist at the commit its old version is read from is not judged, saying it is new on the branch, with no earlier version to compare", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-new-on-branch-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const { "packages/demo/src/grade.test.mjs": graded, ...source } = WEAKENED;
    git("init", "-q");
    write(dir, source);
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, { "packages/demo/src/grade.test.mjs": graded! });
    git("add", ".");
    git("commit", "-qm", "add the test");
    const added = git("rev-parse", "HEAD").trim();
    write(dir, { "packages/demo/src/grade.test.mjs": graded!.replace("  assert.equal(grade(5), \"small\");\n", "") });
    git("commit", "-qam", "edit the test");
    const report = await mutationReport(dir, git("diff", added, "HEAD"), [], { from });
    assert.ok(report.ran);
    const why = `new on the branch: not in ${from.slice(0, 12)}, so there is no earlier version to compare`;
    assert.deepEqual(report.edited?.map(({ test, planted, caught, weakened, notRun, why }) => ({ test, planted, caught, weakened: weakened.length, notRun, why })), [
      { test: "packages/demo/src/grade.test.mjs", planted: 0, caught: 0, weakened: 0, notRun: 0, why },
    ]);
    assert.ok(mutationText(report).includes(`edited test  packages/demo/src/grade.test.mjs: not judged: ${why}`), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.69 · an edited test file that is listed at the commit its old version is read from, but that git cannot show there, is not judged, saying its version there could not be read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-lost-blob-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const file = "packages/demo/src/grade.test.mjs";
    git("init", "-q");
    write(dir, WEAKENED);
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, { [file]: WEAKENED[file]!.replace("  assert.equal(grade(5), \"small\");\n", "") });
    git("commit", "-qam", "edit the test");
    const diff = git("diff", from, "HEAD");
    const blob = git("rev-parse", `${from}:${file}`).trim();
    rmSync(join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    assert.equal(git("ls-tree", "--name-only", from, "--", file).trim(), file);
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    const why = `its version at ${from.slice(0, 12)} could not be read`;
    assert.deepEqual(report.edited?.map(({ test, planted, caught, weakened, notRun, why }) => ({ test, planted, caught, weakened: weakened.length, notRun, why })), [
      { test: file, planted: 0, caught: 0, weakened: 0, notRun: 0, why },
    ]);
    assert.ok(mutationText(report).includes(`edited test  ${file}: not judged: ${why}`), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.15 · with an edited test's breaks under way, a break that makes its tests hang is caught, one whose run names no passing tests is not run, and once time runs out the rest are not run, saying so", async () => {
  const dir = weakenedCheckout();
  try {
    const from = execFileSync("git", ["rev-parse", "origin/main"], { cwd: dir, encoding: "utf8" }).trim();
    const diff = execFileSync("git", ["diff", from, "HEAD"], { cwd: dir, encoding: "utf8" });
    let clock = 0;
    let calls = 0;
    const run: TestRun = async (_root, tests) => {
      calls++;
      if (calls === 1) return { passed: true, ms: 1, passing: tests.map((test) => `${test}:4:1 grades`) };
      if (calls === 2) return { passed: false, ms: 1, timedOut: true };
      if (calls === 3) return { passed: true, ms: 1 };
      clock = 10_000;
      return { passed: false, ms: 1, timedOut: true };
    };
    const report = await mutationReport(dir, diff, [], { from, run, budgetMs: 5_000, now: () => clock });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ planted, caught, notRun, weakened, why }) => ({ planted, caught, notRun, weakened: weakened.length, why })), [
      { planted: 3, caught: 1, notRun: 2, weakened: 0, why: "the report's time ran out first" },
    ]);
    assert.equal(calls, 4);
  } finally {
    await removeTemp(dir);
  }
});

test("20.43 · a moved test with an empty title is paired by its exact title even though it has neither a number nor words", () => {
  const moved = "test(\"\", () => {});";
  assert.deepEqual(movedInto("old.test.ts", moved, "", new Map([["added.test.ts", moved]])), ["added.test.ts"]);
});

test("20.43 · a test the change moves, unchanged, out of an edited test file into a test file it adds is judged against its moved self: the edited file reports its breaks caught, none weakened and none not run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const head = [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { grade } from \"./grade.mjs\";",
    ];
    const big = (n: number) => ["test(\"20.1 · grades big\", () => {", `  assert.equal(grade(${n}), \"big\");`, "});"];
    const small = ["test(\"20.2 · grades small and negative\", () => {", "  assert.equal(grade(5), \"small\");", "  assert.equal(grade(-1), \"negative\");", "});"];
    git("init", "-q");
    write(dir, {
      ...WEAKENED,
      "packages/demo/src/grade.test.mjs": [...head, ...big(11), ...small].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.test.mjs": [...head, ...big(50)].join("\n") + "\n",
      "packages/demo/src/grade-small.test.mjs": [...head, ...small].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "move the small test into its own file");
    const diff = git("diff", from, "HEAD");
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.length, why })), [
      { test: "packages/demo/src/grade.test.mjs", planted: 3, caught: 3, notRun: 0, weakened: 0, why: undefined },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.66 · a test the change moves, unchanged, into an added test file while another test under its contract number stays is judged against its moved self: the edited file reports its breaks caught, none weakened and none not run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-shared-number-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const head = [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { grade } from \"./grade.mjs\";",
    ];
    const stays = ["test(\"20.1 · grades big\", () => {", "  assert.equal(grade(11), \"big\");", "});"];
    const moves = ["test(\"20.1 · grades small and negative\", () => {", "  assert.equal(grade(5), \"small\");", "  assert.equal(grade(-1), \"negative\");", "});"];
    git("init", "-q");
    write(dir, { ...WEAKENED, "packages/demo/src/grade.test.mjs": [...head, ...stays, ...moves].join("\n") + "\n" });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.test.mjs": [...head, ...stays].join("\n") + "\n",
      "packages/demo/src/grade-small.test.mjs": [...head, ...moves].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "move one of the two tests into its own file");
    const diff = git("diff", from, "HEAD");
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.length, why })), [
      { test: "packages/demo/src/grade.test.mjs", planted: 3, caught: 3, notRun: 0, weakened: 0, why: undefined },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.66 · a test retitled in place under its number is not paired by that number with an added file's differently worded test", () => {
  const titled = (title: string) => `test("${title}", () => {});`;
  assert.deepEqual(movedInto("old.test.mjs", titled("20.1 · grades small"), titled("20.1 · grades little numbers"), new Map([["added.test.mjs", titled("20.1 · reads a negative")]])), []);
});

async function helperMoved(retainedSameWords: boolean): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "qa-helper-moved-"));
  const edited = "packages/demo/src/grade.test.mjs";
  const added = "packages/demo/src/open-work.test.mjs";
  const before = "packages/demo/src/grade.mutation-old.test.mjs";
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const head = [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { grade } from \"./grade.mjs\";",
      "function contract(number, words, fn) { test(`${number} · ${words}`, fn); }",
    ];
    const big = (n: number) => [`test("5.27 · grades big", () => { assert.equal(grade(${n}), "big"); });`];
    const moved = (number: string, catches: boolean) => [
      "for (const backend of [\"memory\", \"postgres\"]) {",
      `  contract("${number}", "grades small and negative", () => {`,
      ...(catches ? [
        "    assert.equal(grade(5), \"small\");",
        "    assert.equal(grade(-1), \"negative\");",
      ] : ["    assert.ok([\"memory\", \"postgres\"].includes(backend));"]),
      "  });",
      "}",
    ];
    const retained = retainedSameWords ? moved("5.29", false) : [];
    git("init", "-q");
    write(dir, { ...WEAKENED, [edited]: [...head, ...big(11), ...moved("5.28", true), ...retained].join("\n") + "\n" });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      [edited]: [...head, ...big(50), ...retained].join("\n") + "\n",
      [added]: [...head, ...moved("32.8", true)].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "move the helper-declared test");
    const diff = git("diff", from, "HEAD");
    const runs: string[][] = [];
    const run: TestRun = (root, tests, limitMs, env, options) => {
      runs.push([...tests]);
      return runTests(root, tests, limitMs, env, options);
    };
    const report = await mutationReport(dir, diff, [], { from, run });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.length, why })), [
      { test: edited, planted: 3, caught: 3, notRun: 0, weakened: 0, why: undefined },
    ]);
    assert.deepEqual(runs.find((files) => files.includes(before)), [before, edited, added]);
  } finally {
    await removeTemp(dir);
  }
}

test("20.47 · a helper-declared test moved under a new number into an added file is paired by its words and runs beside the edited file, whose breaks are all caught with none weakened", () => helperMoved(false));

test("20.47 · a helper-declared test moved under a new number into an added file is paired by its words despite an edited retained test with the same words, so every break is caught with none weakened", () => helperMoved(true));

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

test("20.22 · runTests from mutation.ts loaded by a require under tsx, as storytree's plugin loader loads it, runs a passing test file and resolves passed with that test named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-required-"));
  try {
    write(dir, { "ok.test.mjs": "import { test } from \"node:test\";\ntest(\"passes\", () => {});\n" });
    const required = createRequire(import.meta.url)(fileURLToPath(new URL("./mutation.ts", import.meta.url))) as { runTests: TestRun };
    const result = await required.runTests(dir, ["ok.test.mjs"], 30_000);
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["ok.test.mjs:2:1 passes"], failing: [] });
  } finally {
    await removeTemp(dir);
  }
});

function configureHeavyHome(home: string): NodeJS.ProcessEnv {
  const url = new URL(testServerUrl());
  const PGPASSWORD = decodeURIComponent(url.password);
  url.password = "";
  writeFileSync(join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: url.href } }));
  return { PGPASSWORD };
}

async function openHeavyLeaseQueue(homes: string[]): Promise<{
  tickets(home: string): Promise<Array<{ pid: number; heldAt?: Date }>>;
  close(): Promise<void>;
}> {
  const { connect } = await import("@storytree/library");
  const fromStorytree = createRequire(new URL("../../../../../../package.json", import.meta.url));
  const leasesPath = createRequire(fromStorytree.resolve("@storytree/session-management")).resolve("@storytree/leases");
  const { leasesPool, queueOf } = await import(pathToFileURL(leasesPath).href);
  const server = await connect({ url: testServerUrl() });
  const db = await leasesPool(server);
  const key = (home: string) => `heavy-runs:${hostname()}:${home}`;
  return {
    tickets: (home: string) => queueOf(db, key(home)),
    close: async () => {
      await db.query("DELETE FROM lease_tickets WHERE key = ANY($1)", [homes.map(key)]);
      await server.close();
    },
  };
}

test("20.50 · each real runTests invocation holds a file-scoped light slot inherited by its test processes, so a nested full heavy run proceeds while a separate live process holds the full heavy lease", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "qa-run-tests-lock-home-"));
  const root = mkdtempSync(join(tmpdir(), "qa-run-tests-lock-root-"));
  const heavyLock = new URL("../../heavy-lock.mjs", import.meta.url).href;
  const env: NodeJS.ProcessEnv = { ...process.env, STORYTREE_HOME: home, ...configureHeavyHome(home) };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const queue = await openHeavyLeaseQueue([home]);
  const holder = spawn(process.execPath, ["--input-type=module", "-e", [
    `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
    "await acquireHeavyLock({ root: process.cwd(), what: 'desktop-lag-holder', log: () => {} });",
    "console.log('holding');",
    "setInterval(() => {}, 1000);",
  ].join("\n")], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
  let holderOutput = "";
  holder.stdout.on("data", (chunk) => { holderOutput += chunk; });
  holder.stderr.on("data", (chunk) => { holderOutput += chunk; });
  const holderDone = new Promise<void>((resolve) => holder.once("close", () => resolve()));
  const nestedError = join(root, "nested-error.txt");
  try {
    await waitUntil(() => holderOutput.includes("holding"), 20_000, `the separate holder to take the full heavy lock: ${holderOutput}`);
    write(root, { "heavy.test.mjs": [
      "import { writeFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
      "test(\"nested full heavy run inherits the light slot\", async () => {",
      "  try {",
      "    const release = await acquireHeavyLock({ root: process.cwd(), what: 'desktop-lag', waitMs: 0, log: () => {} });",
      "    await release();",
      "  } catch (error) {",
      `    writeFileSync(${JSON.stringify(nestedError)}, error.message);`,
      "    throw error;",
      "  }",
      "});",
    ].join("\n") + "\n" });
    const held = await queue!.tickets(home);
    assert.deepEqual(held.map((entry) => ({ pid: entry.pid, held: entry.heldAt !== undefined })), [{ pid: holder.pid, held: true }]);
    const result = await runTests(root, ["heavy.test.mjs"], 30_000, env);
    const error = existsSync(nestedError) ? readFileSync(nestedError, "utf8") : undefined;
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing, error }, {
      passed: true,
      passing: ["heavy.test.mjs:4:1 nested full heavy run inherits the light slot"],
      failing: [],
      error: undefined,
    }, error);
    assert.deepEqual(await queue!.tickets(home), held, "the separate holder keeps the full heavy lease");
  } finally {
    holder.kill("SIGKILL");
    await holderDone;
    await queue.close();
    await removeTemp(root);
    await removeTemp(home);
  }
});

test("20.50 · two overlapping runTests invocations with different STORYTREE_HOMEs each give their nested full heavy run its own light-slot hold and leave both separate full holders intact", { timeout: 60_000 }, async () => {
  const heavyLock = new URL("../../heavy-lock.mjs", import.meta.url).href;
  const names = ["STORYTREE_HOME", "STORYTREE_HEAVY_LOCK_HOLDER"] as const;
  const previous = names.map((name) => [name, process.env[name]] as const);
  const machines = ["one", "two"].map((label) => {
    const home = mkdtempSync(join(tmpdir(), `qa-run-tests-overlap-${label}-home-`));
    const root = mkdtempSync(join(tmpdir(), `qa-run-tests-overlap-${label}-root-`));
    const env: NodeJS.ProcessEnv = { ...process.env, STORYTREE_HOME: home, ...configureHeavyHome(home) };
    delete env.STORYTREE_HEAVY_LOCK_HOLDER;
    const holder = spawn(process.execPath, ["--input-type=module", "-e", [
      `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
      `await acquireHeavyLock({ root: process.cwd(), what: ${JSON.stringify(`desktop-lag-holder-${label}`)}, log: () => {} });`,
      "console.log('holding');",
      "setInterval(() => {}, 1000);",
    ].join("\n")], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
    let holderOutput = "";
    holder.stdout.on("data", (chunk) => { holderOutput += chunk; });
    holder.stderr.on("data", (chunk) => { holderOutput += chunk; });
    const holderDone = new Promise<void>((resolve) => holder.once("close", () => resolve()));
    return { label, home, root, env, holder, holderDone, holderOutput: () => holderOutput, nestedError: join(root, "nested-error.txt") };
  });
  let queue: Awaited<ReturnType<typeof openHeavyLeaseQueue>> | undefined;
  try {
    queue = await openHeavyLeaseQueue(machines.map((machine) => machine.home));
    for (const machine of machines) {
      write(machine.root, { "heavy.test.mjs": [
        "import assert from \"node:assert/strict\";",
        "import { readdirSync, readFileSync, writeFileSync } from \"node:fs\";",
        "import { test } from \"node:test\";",
        `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
        "test(\"nested full heavy run inherits its own light slot\", async () => {",
        "  try {",
        "    const slots = readdirSync(process.env.STORYTREE_HOME).filter((name) => name.startsWith('heavy-run.light-'));",
        "    assert.deepEqual(slots.map((name) => JSON.parse(readFileSync(process.env.STORYTREE_HOME + '/' + name, 'utf8')).id), [process.env.STORYTREE_HEAVY_LOCK_HOLDER]);",
        "    const release = await acquireHeavyLock({ root: process.cwd(), what: 'desktop-lag', waitMs: 0, log: () => {} });",
        "    await release();",
        "  } catch (error) {",
        `    writeFileSync(${JSON.stringify(machine.nestedError)}, error.message);`,
        "    throw error;",
        "  }",
        "});",
      ].join("\n") + "\n" });
    }
    await Promise.all(machines.map((machine) => waitUntil(() => machine.holderOutput().includes("holding"), 20_000, `${machine.label}'s separate holder to take its full heavy lock: ${machine.holderOutput()}`)));
    const held = await Promise.all(machines.map((machine) => queue!.tickets(machine.home)));
    assert.deepEqual(held.map((entries) => entries.map((entry) => ({ pid: entry.pid, held: entry.heldAt !== undefined }))), machines.map((machine) => [{ pid: machine.holder.pid, held: true }]));
    const results = await Promise.all(machines.map((machine) => runTests(machine.root, ["heavy.test.mjs"], 30_000, machine.env)));
    const actual = results.map((result, index) => ({
      label: machines[index]!.label,
      passed: result.passed,
      passing: result.passing,
      failing: result.failing,
      error: existsSync(machines[index]!.nestedError) ? readFileSync(machines[index]!.nestedError, "utf8") : undefined,
    }));
    assert.deepEqual(actual, machines.map(({ label }) => ({
      label,
      passed: true,
      passing: ["heavy.test.mjs:5:1 nested full heavy run inherits its own light slot"],
      failing: [],
      error: undefined,
    })), actual.map(({ label, error }) => `${label}: ${error}`).join("\n"));
    assert.deepEqual(await Promise.all(machines.map((machine) => queue!.tickets(machine.home))), held, "each separate holder keeps its own full heavy lease");
  } finally {
    for (const machine of machines) machine.holder.kill("SIGKILL");
    await Promise.all(machines.map((machine) => machine.holderDone));
    await queue?.close();
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await Promise.all(machines.flatMap((machine) => [removeTemp(machine.root), removeTemp(machine.home)]));
  }
});

test("20.23 · runTests given an environment whose STORYTREE_FACTORY names a factory worktree runs a test file whose test sees no STORYTREE_FACTORY, and resolves passed with that test named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-unfactoried-"));
  try {
    write(dir, { "unfactoried.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\ntest(\"sees no factory\", () => {\n  assert.equal(process.env.STORYTREE_FACTORY, undefined);\n});\n" });
    const result = await runTests(dir, ["unfactoried.test.mjs"], 30_000, { ...process.env, STORYTREE_FACTORY: join(dir, "a-factory-worktree") });
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["unfactoried.test.mjs:3:1 sees no factory"], failing: [] });
  } finally {
    await removeTemp(dir);
  }
});

const LANE_VARIABLES = [
  "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL",
  "STORYTREE_GITHUB_AS", "STORYTREE_LANE_RUN", "STORYTREE_LANE_INCREMENT", "STORYTREE_SESSION_FILE", "STORYTREE_SESSION_ID",
  "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE", "CODEX_HOME", "CODEX_THREAD_ID", "KIMI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL",
];

test("20.64 · runTests, the run of the mutation report and of quality kill, starts its test files with none of the variables a lane runner puts in its engine's shell and without the box's gh wrapper folder on PATH, keeping the rest of PATH and the other variables", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-laned-"));
  try {
    const wrappers = [join(dir, "factory", "plugins", "micks-agent-runner", "box", "gh"), join(dir, "clone", "plugins", "micks-agent-runner", "box", "gh")];
    const kept = [join(dir, "tools"), join(dir, "other", "box", "gh")];
    write(dir, { "laned.test.mjs": [
      "import assert from \"node:assert/strict\";",
      "import path from \"node:path\";",
      "import { test } from \"node:test\";",
      "test(\"sees no lane\", () => {",
      `  assert.deepEqual(${JSON.stringify(LANE_VARIABLES)}.filter((name) => process.env[name] !== undefined), []);`,
      "  const folders = (process.env.PATH ?? \"\").split(path.delimiter);",
      `  assert.deepEqual(folders.filter((folder) => ${JSON.stringify(wrappers)}.includes(folder)), []);`,
      `  assert.deepEqual(folders.slice(0, ${kept.length}), ${JSON.stringify(kept)});`,
      "  assert.equal(process.env.LANED_KEPT, \"kept\");",
      "  assert.notEqual(process.env.STORYTREE_TEST_PG_URL, undefined);",
      "});",
    ].join("\n") + "\n" });
    const env: NodeJS.ProcessEnv = { ...process.env, ...Object.fromEntries(LANE_VARIABLES.map((name) => [name, "lane"])), LANED_KEPT: "kept", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "lane" };
    const pathKey = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = [kept[0], wrappers[0], kept[1], wrappers[1], env[pathKey]].join(delimiter);
    const result = await runTests(dir, ["laned.test.mjs"], 30_000, env);
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["laned.test.mjs:4:1 sees no lane"], failing: [] }, result.output);
  } finally {
    await removeTemp(dir);
  }
});

const GRADE = "packages/demo/src/grade.mjs";
const STRICT_TEST = "packages/demo/src/strict.test.mjs";
const STRICT_FAILS = `${STRICT_TEST}:4:1 grades a strict 101 huge`;
const STRICT: Record<string, string> = {
  [STRICT_TEST]: [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { grade } from \"./grade.mjs\";",
    "test(\"grades a strict 101 huge\", () => { assert.equal(grade(101, true), \"huge\"); });",
    "test(\"grades 5 small\", () => { assert.equal(grade(5), \"small\"); });",
  ].join("\n") + "\n",
};

const everyTestPasses: TestRun = async () => ({ passed: true, ms: 1 });

async function survivorHits(library: Library, storytree: Parameters<typeof openReviews>[0], dir: string, also: readonly string[] = []): Promise<{ increment: string; iteration: number; hits: HitRow[] }> {
  const increment = await plan(library);
  const brief = await (await openReviews(storytree)).brief(library, increment, worktreeChange(dir), undefined, undefined, also.map((folder) => worktreeChange(folder)));
  await briefWithReport(storytree, brief, dir, { run: everyTestPasses });
  return { increment, iteration: brief.iteration, hits: await recordSurvivors(storytree, library.name, increment, brief.iteration) };
}

function hitOn(hits: readonly HitRow[], file: string, line: number): HitRow {
  const hit = hits.find((one) => one.check === MUTATION_SURVIVOR && one.file === file && one.line === line);
  assert.ok(hit !== undefined, JSON.stringify(hits.map(({ file: at, line: on }) => `${at}:${on}`)));
  return hit;
}

const withoutAt = ({ at: _at, messages: _messages, ...rest }: KillRun) => rest;

test("20.24 · a kill run plants a survivor hit's break in a copy of its checkout: red naming the one test that passed unbroken and fails planted for a test file that notices it, not red with none failing for one that misses it, red again once the hit's text moves down a line, and the checkout's file is never changed", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);

      const noticed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual(withoutAt(noticed), { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, what: "`>` to `<=`", red: true, failing: [STRICT_FAILS] });
      const missed = await codeReview.killRun(storytree, library.name, hit.id, "packages/demo/src/grade.test.mjs", dir);
      assert.deepEqual(withoutAt(missed), { hit: hit.id, change: increment, test: "packages/demo/src/grade.test.mjs", file: GRADE, line: 2, what: "`>` to `<=`", red: false, failing: [] });
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);

      const moved = `export const LEVELS = 3;\n${PACKAGE[GRADE]}`;
      write(dir, { [GRADE]: moved });
      const again = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual({ line: again.line, red: again.red, failing: again.failing }, { line: 3, red: true, failing: [STRICT_FAILS] });
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), moved);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · a test that passed unbroken and hangs with the break planted makes the kill run red, the test file run as given, unbroken then planted, both in a copy of the checkout and never in the checkout itself", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const runs: { root: string; tests: readonly string[]; planted: boolean }[] = [];
      const run: TestRun = async (root, tests) => {
        const planted = readFileSync(join(root, GRADE), "utf8").includes("if (n <= 100 && strict)");
        runs.push({ root: realpathSync(root), tests, planted });
        return planted ? { passed: false, ms: 1, timedOut: true, passing: [], failing: [] } : { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const killed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { run });
      assert.equal(killed.red, true);
      assert.deepEqual(runs.map(({ tests, planted }) => ({ tests, planted })), [{ tests: [STRICT_TEST], planted: false }, { tests: [STRICT_TEST], planted: true }]);
      assert.ok(runs.every(({ root }) => root !== realpathSync(dir)), JSON.stringify(runs.map(({ root }) => root)));
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · a kill run is refused with nothing run for a hit the mutation report did not find, though its check, file, line and text match a survivor, and for a survivor hit whose break fits no line with the text it kept", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const { hits: [byReviewer] } = await (await openLedger(storytree)).record({
        project: library.name, review: `${increment}#${iteration}`, change: increment, packages: ["demo"],
        ran: [{ check: MUTATION_SURVIVOR, hits: [{ package: "demo", file: GRADE, line: 2, found: "a reviewer's own", source: survivor.source! }] }],
      });
      await assert.rejects(codeReview.killRun(storytree, library.name, byReviewer!.id, STRICT_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${byReviewer!.id}\\b`).test(error.message) && /mutation/i.test(error.message));

      write(dir, { [GRADE]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n > 1000 && strict") });
      await assert.rejects(codeReview.killRun(storytree, library.name, survivor.id, STRICT_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${survivor.id}\\b`).test(error.message));
      assert.deepEqual(runs, []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · a survivor hit found in an outside checkout is killed in a copy of that checkout, not the change's own worktree, and red for its noticing test", async () => {
  const own = mkdtempSync(join(tmpdir(), "qa-kill-own-"));
  const other = checkout();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: own });
    git("init", "-q");
    writeFileSync(join(own, "README.md"), "demo\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(own, "README.md"), "demo, changed\n");
    git("commit", "-qam", "change");
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, own, [other]);
      const hit = hitOn(hits, GRADE, 2);
      write(other, STRICT);
      const killed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, own);
      assert.deepEqual(withoutAt(killed), { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, what: "`>` to `<=`", red: true, failing: [STRICT_FAILS] });
      assert.equal(readFileSync(join(other, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.24 · a survivor's hit names `quality kill`, and the verb `quality kill <hit> <test file> --checkout` answers red naming the test that failed, leaving the checkout's file as it was", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      assert.match(hit.found ?? "", /quality kill/);
      write(dir, STRICT);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const { text } = await kill.act({ hit: String(hit.id), test: STRICT_TEST, checkout: dir } as never, context, words);
      assert.ok(text.includes("grades a strict 101 huge"), text);
      assert.match(text, /\bred\b/);
      assert.doesNotMatch(text, /not red/);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · quality kill resolves a caller-relative test path prefixed by a relative factory --checkout and saves red for the plugin's own test", async () => {
  const caller = mkdtempSync(join(tmpdir(), "qa-kill-caller-"));
  const dir = join(caller, ".claude/worktrees/factory");
  const HOST = "plugins/voice/src/host.ts";
  const HOST_TEST = "plugins/voice/src/host.test.ts";
  const HOST_FAILS = `${HOST_TEST}:1:97 4.10 · ready`;
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "README.md"), "factory\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(dir, FACTORY);
  git("add", ".");
  git("commit", "-qm", "change");
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, HOST, 1);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: caller, library, project: library.name, session: "person:test", server: storytree } as never;
      const control = await kill.act({ hit: String(hit.id), test: HOST_TEST, checkout: dir } as never, context, words);
      assert.ok(control.text.includes(`red, failing ${HOST_FAILS}`), control.text);

      const checkout = relative(caller, dir);
      const { text } = await kill.act({ hit: String(hit.id), test: join(checkout, HOST_TEST), checkout } as never, context, words);
      assert.ok(text.includes(`with ${HOST_TEST}: red, failing ${HOST_FAILS}`), text);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id}  ${HOST_TEST}  red: ${HOST_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, HOST), "utf8"), FACTORY[HOST]);
    });
  } finally {
    await removeTemp(caller);
  }
});

test("20.24 · an absolute test file inside the explicit checkout runs against the planted copy and saves red naming the test that passed unbroken and fails planted", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const { text } = await kill.act({ hit: String(hit.id), test: join(dir, STRICT_TEST), checkout: dir } as never, context, words);
      assert.ok(text.includes(`red, failing ${STRICT_FAILS}`), text);
      assert.doesNotMatch(text, /not red/);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id} `), saved);
      assert.ok(saved?.includes(`red: ${STRICT_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · an absolute test file outside the explicit checkout is refused before either test run and saves no kill result", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-outside-test-"));
  const marker = join(outside, "ran");
  const testFile = join(outside, "outside.test.mjs");
  try {
    write(outside, { "outside.test.mjs": [
      "import { writeFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      `test("outside the selected checkout", () => writeFileSync(${JSON.stringify(marker)}, "ran"));`,
    ].join("\n") + "\n" });
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      await assert.rejects(kill.act({ hit: String(hit.id), test: testFile, checkout: dir } as never, context, words), (error: Error) => /outside/i.test(error.message) && error.message.includes(testFile));
      assert.equal(existsSync(marker), false, "the outside test file was run");
      assert.equal(await killListing(storytree, library.name, increment), undefined);
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.30 · `quality kill <hit> <test file>` run with no --checkout, from a root lacking the survivor's file, plants the break in the factory's worktree on a branch carrying the increment's id and answers red naming the test that failed, leaving that worktree's file as it was", async () => {
  const factory = checkout();
  const project = mkdtempSync(join(tmpdir(), "qa-kill-project-"));
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    writeFileSync(join(project, "README.md"), "a project checkout with none of the change\n");
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, factory);
      const hit = hitOn(hits, GRADE, 2);
      const worktree = join(factory, "..", `${increment}-wt`);
      execFileSync("git", ["worktree", "add", "-q", "-b", `claude/increment-${increment.replace(/^increment_/, "")}-kill`, worktree], { cwd: factory });
      try {
        write(worktree, STRICT);
        process.env.STORYTREE_FACTORY = factory;
        const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
        assert.ok(kill !== undefined, "the quality family has no kill verb");
        const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
        const context = { folder: project, library, project: library.name, session: "person:test", server: storytree, claims: async () => [] } as never;
        const { text } = await kill.act({ hit: String(hit.id), test: STRICT_TEST } as never, context, words);
        assert.ok(text.includes("grades a strict 101 huge"), text);
        assert.match(text, /\bred\b/);
        assert.doesNotMatch(text, /not red/);
        assert.equal(readFileSync(join(worktree, GRADE), "utf8"), PACKAGE[GRADE]);
      } finally {
        execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: factory });
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(project);
    await removeTemp(factory);
  }
});

test("20.30 · `quality kill <hit> <test file>` run with no --checkout plants the break in the worktree on the branch the door's claims hand it for the hit's increment, though the activity log it was given holds no claim, and leaves that worktree's file as it was", async () => {
  const factory = checkout();
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, factory);
      const hit = hitOn(hits, GRADE, 2);
      const worktree = join(factory, "..", `${increment}-door-wt`);
      const branch = "kill-the-door-claimed";
      execFileSync("git", ["worktree", "add", "-q", "-b", branch, worktree], { cwd: factory });
      const log = await openActivityLog(testServerUrl());
      try {
        assert.deepEqual(await readClaims(log, library.name), [], "the log the verb is given holds no claim");
        write(worktree, STRICT);
        process.env.STORYTREE_FACTORY = factory;
        const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
        assert.ok(kill !== undefined, "the quality family has no kill verb");
        const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
        const context = { folder: factory, library, project: library.name, session: "person:test", server: storytree, log, claims: async () => [{ increment, branch }] } as never;
        const { text } = await kill.act({ hit: String(hit.id), test: STRICT_TEST } as never, context, words);
        assert.ok(text.includes("grades a strict 101 huge"), text);
        assert.match(text, /\bred\b/);
        assert.doesNotMatch(text, /not red/);
        assert.equal(readFileSync(join(worktree, GRADE), "utf8"), PACKAGE[GRADE]);
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
        execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: factory });
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(factory);
  }
});

test("20.31 · a kill run whose survivor hit's file no longer holds its line, the code moved to a new file of the change, plants the break in that file and saves the run naming it and its line, red for the noticing test, tracked but uncommitted or committed, and never changes the moved file", async () => {
  const dir = checkout();
  const MOVED = "packages/demo/src/rank.mjs";
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      write(dir, { [MOVED]: PACKAGE[GRADE]!, [GRADE]: "export { grade } from \"./rank.mjs\";\n" });
      execFileSync("git", ["add", "--", MOVED], { cwd: dir });

      const uncommitted = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual(withoutAt(uncommitted), { hit: hit.id, change: increment, test: STRICT_TEST, file: MOVED, line: 2, what: "`>` to `<=`", red: true, failing: [STRICT_FAILS] });
      assert.equal(readFileSync(join(dir, MOVED), "utf8"), PACKAGE[GRADE]);

      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "add", "."], { cwd: dir });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "move"], { cwd: dir });
      const committed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual(withoutAt(committed), withoutAt(uncommitted));
      assert.equal(readFileSync(join(dir, MOVED), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.31 · a kill run whose survivor hit's file is gone, its code moved to another file of the change, plants the break in that file and answers red for a test of the moved file, and with the change unreadable is refused as fitting no line, nothing run", async () => {
  const dir = checkout();
  const MOVED = "packages/demo/src/rank.mjs";
  const RANKED_TEST = "packages/demo/src/ranked.test.mjs";
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, { [MOVED]: PACKAGE[GRADE]!, [RANKED_TEST]: STRICT[STRICT_TEST]!.replace("./grade.mjs", "./rank.mjs") });
      rmSync(join(dir, GRADE));
      execFileSync("git", ["add", "--", MOVED, RANKED_TEST], { cwd: dir });

      const killed = await codeReview.killRun(storytree, library.name, hit.id, RANKED_TEST, dir);
      assert.deepEqual(withoutAt(killed), { hit: hit.id, change: increment, test: RANKED_TEST, file: MOVED, line: 2, what: "`>` to `<=`", red: true, failing: [`${RANKED_TEST}:4:1 grades a strict 101 huge`] });
      assert.equal(readFileSync(join(dir, MOVED), "utf8"), PACKAGE[GRADE]);

      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      write(dir, { [MOVED]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n > 1000 && strict") });
      rmSync(join(dir, ".git"), { recursive: true });
      await assert.rejects(codeReview.killRun(storytree, library.name, hit.id, RANKED_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${hit.id}\\b`).test(error.message) && /fits no line/.test(error.message));
      assert.deepEqual(runs, []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.25 · the next test-slice brief lists beneath its mutation report the latest kill run of each survivor hit, red with the test that failed or not red, and the code slice's brief lists none", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const testChange = sliceChange(increment, "test");
      const first = await reviews.brief(library, testChange, worktreeChange(dir));
      await briefWithReport(storytree, first, dir, { run: everyTestPasses });
      const taken = await takenWithSurvivors(storytree, reviews, library.name, testChange, await reviews.take(library.name, testChange, sliceReturn(first)));
      const grade = hitOn(taken.hits, GRADE, 2);
      const loud = hitOn(taken.hits, "packages/demo/src/loud.mjs", 2);
      write(dir, STRICT);
      execFileSync("git", ["add", "--", STRICT_TEST], { cwd: dir });
      await codeReview.killRun(storytree, library.name, grade.id, "packages/demo/src/grade.test.mjs", dir);
      await codeReview.killRun(storytree, library.name, grade.id, STRICT_TEST, dir);
      await codeReview.killRun(storytree, library.name, loud.id, "packages/demo/src/grade.test.mjs", dir);
      const ledger = await openLedger(storytree);
      for (const { id } of taken.hits) await ledger.answer(library.name, id, { answer: "fixed" });

      const killLines = (text: string, hit: number) => text.split("\n").filter((line) => new RegExp(`\\bhit ${hit}\\b`).test(line) && line.includes(".test.mjs"));
      const next = await briefWithReport(storytree, await reviews.brief(library, testChange, worktreeChange(dir)), dir, { run: everyTestPasses });
      const [gradeLine, ...moreGrade] = killLines(next.text, grade.id);
      assert.ok(gradeLine !== undefined && moreGrade.length === 0, next.text);
      assert.ok(gradeLine.includes(STRICT_TEST) && gradeLine.includes("grades a strict 101 huge"), gradeLine);
      assert.match(gradeLine, /\bred\b/);
      assert.doesNotMatch(gradeLine, /not red/);
      const [loudLine, ...moreLoud] = killLines(next.text, loud.id);
      assert.ok(loudLine !== undefined && moreLoud.length === 0, next.text);
      assert.ok(loudLine.includes("packages/demo/src/grade.test.mjs"), loudLine);
      assert.match(loudLine, /not red/);
      assert.ok(next.text.indexOf(gradeLine) > next.text.indexOf("Mutation report:"), next.text);

      const code = await briefWithReport(storytree, await reviews.brief(library, sliceChange(increment, "code"), worktreeChange(dir)), dir, { run: everyTestPasses });
      assert.deepEqual([...killLines(code.text, grade.id), ...killLines(code.text, loud.id)], []);
    });
  } finally {
    await removeTemp(dir);
  }
});

const SOURCE_BREAK = { file: GRADE, from: "n > 100 && strict", to: "n > 1000 && strict" };

async function reviewerHit(storytree: Parameters<typeof openReviews>[0], project: string, increment: string, iteration: number): Promise<HitRow> {
  const { hits: [hit] } = await (await openLedger(storytree)).record({
    project, review: `${increment}#${iteration}`, change: increment, packages: ["demo"],
    ran: [{ check: "check_reviewer", hits: [{ package: "demo", file: "packages/demo/src/loud.mjs", line: 2, found: "no test fails when the grade's strict cut-off moves" }] }],
  });
  return hit!;
}

function killVerb() {
  const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
  assert.ok(kill !== undefined, "the quality family has no kill verb");
  return kill;
}

test("20.48 · a kill run given a break plants it for a reviewer's own hit, a hit no mutation report found: red naming the one test that passed unbroken and fails planted, saved with the break's file, line and text, not red for a test file that misses it, and the checkout's file never changed", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);

      const noticed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { break: SOURCE_BREAK } as never);
      const { what, ...rest } = withoutAt(noticed);
      assert.deepEqual(rest, { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, red: true, failing: [STRICT_FAILS] });
      assert.ok(what.includes(SOURCE_BREAK.from) && what.includes(SOURCE_BREAK.to), what);
      const missed = await codeReview.killRun(storytree, library.name, hit.id, "packages/demo/src/grade.test.mjs", dir, { break: SOURCE_BREAK } as never);
      assert.deepEqual({ red: missed.red, failing: missed.failing, file: missed.file, line: missed.line }, { red: false, failing: [], file: GRADE, line: 2 });
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.48 · a break given with a survivor hit replaces the survivor's own break: the text spanning two lines is planted in a copy, unbroken run then planted run, and the line saved is the one the text starts on", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      const spanning = { file: GRADE, from: "\"big\";\n  return \"small\"", to: "\"big\";\n  return \"tiny\"" };
      const runs: { root: string; planted: boolean }[] = [];
      const run: TestRun = async (root) => {
        const planted = readFileSync(join(root, GRADE), "utf8").includes("return \"tiny\";");
        runs.push({ root: realpathSync(root), planted });
        return { passed: !planted, ms: 1, passing: planted ? [] : ["packages/demo/src/grade.test.mjs:4:1 grades"], failing: planted ? ["packages/demo/src/grade.test.mjs:4:1 grades"] : [] };
      };
      const killed = await codeReview.killRun(storytree, library.name, hit.id, "packages/demo/src/grade.test.mjs", dir, { run, break: spanning } as never);
      const { what, ...rest } = withoutAt(killed);
      assert.deepEqual(rest, { hit: hit.id, change: increment, test: "packages/demo/src/grade.test.mjs", file: GRADE, line: 3, red: true, failing: ["packages/demo/src/grade.test.mjs:4:1 grades"] });
      assert.ok(what.includes("\"small\"") && what.includes("\"tiny\""), what);
      assert.deepEqual(runs.map(({ planted }) => planted), [false, true]);
      assert.ok(runs.every(({ root }) => root !== realpathSync(dir)), JSON.stringify(runs.map(({ root }) => root)));
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.48 · `quality kill <hit> <test file> --file --from --to` answers red naming the failing test and the break's file and line for a reviewer's own hit, the run listed for the next test brief, the checkout's file as it was", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const { text } = await killVerb().act({ hit: String(hit.id), test: STRICT_TEST, checkout: dir, ...SOURCE_BREAK } as never, context, words);
      assert.ok(text.includes(`red, failing ${STRICT_FAILS}`), text);
      assert.ok(text.includes(`${GRADE}:2`), text);
      assert.doesNotMatch(text, /not red/);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id} `) && saved.includes(`red: ${STRICT_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.52 · a kill run of a survivor hit whose line was rewritten in the same file, no line holding the recorded source, is refused before any run and saved with nothing, the message naming the hit and the `quality kill <hit> <test file> --file --from --to` form, and that explicit retry with the current text plants its break and saves the red run with the hit", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      write(dir, { [GRADE]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n >= 101 && strict") });
      const rewritten = readFileSync(join(dir, GRADE), "utf8");
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };

      await assert.rejects(codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { run }), (error: Error) => {
        const words = [`quality kill ${hit.id} `, "<test file>", "--file <path>", "--from <current text>", "--to <break>"];
        assert.ok(new RegExp(`\\b${hit.id}\\b`).test(error.message) && words.every((word) => error.message.includes(word)), error.message);
        return true;
      });
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);

      const retried = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { break: { file: GRADE, from: "n >= 101 && strict", to: "n >= 1001 && strict" } } as never);
      const { what, ...rest } = withoutAt(retried);
      assert.deepEqual(rest, { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, red: true, failing: [STRICT_FAILS] });
      assert.ok(what.includes("n >= 101 && strict") && what.includes("n >= 1001 && strict"), what);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id} `) && saved.includes(`red: ${STRICT_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), rewritten);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.49 · a kill run is refused with nothing run and nothing saved, naming the hit, when the break's file is missing, outside the checkout, a test file or the test file run, for a survivor's hit and a reviewer's own", async () => {
  const dir = checkout();
  const outsideDir = mkdtempSync(join(tmpdir(), "qa-mutation-outside-"));
  const outside = join(outsideDir, "cut.mjs");
  try {
    writeFileSync(outside, "export const cut = (n) => n > 100 && strict;\n");
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      const reviewer = await reviewerHit(storytree, library.name, increment, iteration);
      const PROBE = "packages/demo/src/probe.mjs";
      write(dir, { ...STRICT, [PROBE]: "export const cut = (n) => n > 100 && strict;\n" });
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const cases: [string, string, { file: string; from: string; to: string }][] = [
        ["missing file", STRICT_TEST, { ...SOURCE_BREAK, file: "packages/demo/src/nope.mjs" }],
        ["outside the checkout, relative", STRICT_TEST, { ...SOURCE_BREAK, file: relative(dir, outside) }],
        ["outside the checkout, absolute", STRICT_TEST, { ...SOURCE_BREAK, file: outside }],
        ["a test file", STRICT_TEST, { file: "packages/demo/src/grade.test.mjs", from: "\"small\"", to: "\"tiny\"" }],
        ["the test file run", PROBE, { file: PROBE, from: "n > 100", to: "n > 1000" }],
      ];
      for (const [name, testFile, given] of cases) {
        for (const one of [survivor, reviewer]) {
          await assert.rejects(codeReview.killRun(storytree, library.name, one.id, testFile, dir, { run, break: given } as never), (error: Error) => new RegExp(`\\b${one.id}\\b`).test(error.message) && !/no break to plant/.test(error.message), `${name}, hit ${one.id}`);
        }
      }
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(outsideDir);
    await removeTemp(dir);
  }
});

test("20.49 · a kill run is refused with nothing run and nothing saved, naming the hit, when the break's text is found nowhere in its file, in more than one place, or is put in unchanged, for a survivor's hit and a reviewer's own", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      const reviewer = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const cases: [string, { file: string; from: string; to: string }][] = [
        ["found nowhere", { file: GRADE, from: "n > 7777", to: "n > 1" }],
        ["found in two places", { file: GRADE, from: "strict", to: "lax" }],
        ["put in unchanged", { file: GRADE, from: "n > 100 && strict", to: "n > 100 && strict" }],
      ];
      for (const [name, given] of cases) {
        for (const one of [survivor, reviewer]) {
          await assert.rejects(codeReview.killRun(storytree, library.name, one.id, STRICT_TEST, dir, { run, break: given } as never), (error: Error) => new RegExp(`\\b${one.id}\\b`).test(error.message) && !/no break to plant/.test(error.message), `${name}, hit ${one.id}`);
        }
      }
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.49 · a hit another check found, given no break, is refused naming --file, --from and --to, nothing run and nothing saved, and a survivor's hit given none is killed as 20.24 has it", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      const reviewer = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      await assert.rejects(codeReview.killRun(storytree, library.name, reviewer.id, STRICT_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${reviewer.id}\\b`).test(error.message) && ["--file", "--from", "--to"].every((option) => error.message.includes(option)));
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);
      const killed = await codeReview.killRun(storytree, library.name, survivor.id, STRICT_TEST, dir);
      assert.deepEqual({ file: killed.file, line: killed.line, what: killed.what, red: killed.red }, { file: GRADE, line: 2, what: "`>` to `<=`", red: true });
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.49 · `quality kill` given only some of --file, --from and --to is refused with nothing run and nothing saved", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      for (const some of [{ file: GRADE }, { from: SOURCE_BREAK.from }, { file: GRADE, from: SOURCE_BREAK.from }, { file: GRADE, to: SOURCE_BREAK.to }]) {
        await assert.rejects(killVerb().act({ hit: String(hit.id), test: STRICT_TEST, checkout: dir, ...some } as never, context, words), (error: Error) => /--file/.test(error.message) && /--from/.test(error.message) && /--to/.test(error.message), JSON.stringify(some));
      }
      assert.equal(await killListing(storytree, library.name, increment), undefined);
    });
  } finally {
    await removeTemp(dir);
  }
});

const PINNED = "packages/demo/src/pinned.test.mjs";
const HUGE_TITLE = "3.1 · a strict 101 is huge";
const PINNED_HUGE = `test("${HUGE_TITLE}", () => { assert.equal(grade(101, true), "huge"); });`;
const PINNED_LOOSE = `test("${HUGE_TITLE}", () => { assert.ok(grade(101, true)); });`;
const SMALL_TITLE = "3.2 · 5 is small";
const PINNED_SMALL = `test("${SMALL_TITLE}", () => { assert.equal(grade(5), "small"); });`;
const HUGE_FAILS = `${PINNED}:4:1 ${HUGE_TITLE}`;
const SMALL_FAILS = `${PINNED}:5:1 ${SMALL_TITLE}`;
const SMALL_BREAK = { file: GRADE, from: "\"small\"", to: "\"tiny\"" };

function pinned(...tests: string[]): Record<string, string> {
  return { [PINNED]: ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";", "import { grade } from \"./grade.mjs\";", ...tests].join("\n") + "\n" };
}

function marking(marker: string): Record<string, string> {
  return { [PINNED]: `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\ntest("3.3 · marks its run", () => writeFileSync(${JSON.stringify(marker)}, "ran"));\n` };
}

async function killByVerb(folder: string, library: Library, storytree: Parameters<typeof openReviews>[0], args: Record<string, string>, claims?: () => Promise<{ increment: string; branch: string }[]>): Promise<string> {
  const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
  const context = { folder, library, project: library.name, session: "person:test", server: storytree, ...(claims === undefined ? {} : { claims }) } as never;
  return (await killVerb().act(args as never, context, words)).text;
}

async function savedRuns(storytree: Parameters<typeof openReviews>[0], project: string): Promise<unknown[]> {
  await openLedger(storytree);
  return (await (await storytree.ownDatabase(codeReview.LEDGER_DATABASE)).query("SELECT hit, change, test, red, failing, file, line FROM quality_kills WHERE project = $1 ORDER BY id", [project])).rows;
}

const hugeRun = (increment: string) => ({ hit: null, change: increment, test: PINNED, red: true, failing: [HUGE_FAILS], file: GRADE, line: 2 });

const runLines = (text: string | undefined, increment: string): string[] => (text ?? "").split("\n").filter((line) => line.includes(increment) && line.includes(".test.mjs"));

const SPANNING_BREAK = { file: GRADE, from: "strict) {\n  if (n > 100", to: "strict) {\n  if (n >= 999" };

function assertHolds(line: string | undefined, parts: readonly string[], listing: string | undefined): void {
  let from = 0;
  for (const part of parts) {
    const at = line?.indexOf(part, from) ?? -1;
    assert.ok(at !== -1, `no ${JSON.stringify(part)} in order on the line ${JSON.stringify(line)} of\n${listing}`);
    from = at + part.length;
  }
}

test("20.56 · `quality kill <increment> <test file> --file --from --to` run before any review answers red naming the failing test and saves the run under the increment with no hit, so the first test brief lists it and reads the new test red, and its take raises no red-run hit", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      assert.ok(text.includes(`red, failing ${HUGE_FAILS}`), text);
      assert.ok(text.includes(increment) && text.includes(`${GRADE}:2`), text);
      assert.doesNotMatch(text, /not red/);
      assert.deepEqual(await savedRuns(storytree, library.name), [hugeRun(increment)]);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);

      const reviews = await openReviews(storytree);
      const testChange = sliceChange(increment, "test");
      const first = await reviews.brief(library, testChange, worktreeChange(dir));
      assert.equal(first.iteration, 1);
      assert.deepEqual(first.reds?.filter(({ file }) => file === PINNED), [{ file: PINNED, line: 4, test: HUGE_TITLE, red: true }]);
      const briefed = await briefWithReport(storytree, first, dir, { run: everyTestPasses });
      const [line, ...more] = runLines(briefed.text, increment).filter((one) => one.includes(PINNED));
      assert.ok(line !== undefined && more.length === 0, briefed.text);
      assert.ok(line.includes(`red: ${HUGE_FAILS}`), line);
      assert.doesNotMatch(line, /not red/);
      const taken = await reviews.take(library.name, testChange, sliceReturn(first));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.56 · runs saved before any review are listed naming the increment and, on one line each even when the break's text spans lines, the break's from and to text and the broken file and line, the latest of each break and test file: two breaks of one test file are both listed and both their new tests read red, the same break against another test file is listed beside them, and a later run of one break and test file replaces its line", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const kill = (test: string, given: typeof SOURCE_BREAK) => killByVerb(dir, library, storytree, { hit: increment, test, checkout: dir, ...given });

      await kill(PINNED, SOURCE_BREAK);
      await kill(PINNED, SMALL_BREAK);
      const two = await killListing(storytree, library.name, increment);
      assert.deepEqual([HUGE_FAILS, SMALL_FAILS].map((failing) => runLines(two, increment).filter((line) => line.includes(`red: ${failing}`)).length), [1, 1], two);
      assert.equal(runLines(two, increment).length, 2, two);
      for (const [failing, broken, line] of [[HUGE_FAILS, SOURCE_BREAK, 2], [SMALL_FAILS, SMALL_BREAK, 4]] as const) {
        const listed = runLines(two, increment).find((one) => one.includes(`red: ${failing}`));
        assertHolds(listed, [broken.from, broken.to], two);
        assertHolds(listed, [`${GRADE}:${line}`], two);
      }
      const brief = await (await openReviews(storytree)).brief(library, sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(brief.reds?.filter(({ file }) => file === PINNED), [
        { file: PINNED, line: 4, test: HUGE_TITLE, red: true },
        { file: PINNED, line: 5, test: SMALL_TITLE, red: true },
      ]);

      await kill("packages/demo/src/grade.test.mjs", SOURCE_BREAK);
      write(dir, pinned(PINNED_LOOSE, PINNED_SMALL));
      await kill(PINNED, SOURCE_BREAK);
      const after = await killListing(storytree, library.name, increment);
      const lines = runLines(after, increment);
      assert.equal(lines.length, 3, after);
      assert.equal(lines.filter((line) => line.includes(PINNED) && line.includes("not red")).length, 1, after);
      assert.equal(lines.filter((line) => line.includes("packages/demo/src/grade.test.mjs") && line.includes("not red")).length, 1, after);
      assert.equal(lines.filter((line) => line.includes(`red: ${SMALL_FAILS}`)).length, 1, after);
      assert.equal(lines.filter((line) => line.includes(HUGE_FAILS)).length, 0, after);

      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      await kill(PINNED, SPANNING_BREAK);
      const spanning = await killListing(storytree, library.name, increment);
      assert.equal(spanning?.split("\n").length, 5, spanning);
      const spanned = runLines(spanning, increment).find((one) => one.includes("999"));
      assertHolds(spanned, ["strict) {", "if (n > 100", "strict) {", "if (n >= 999"], spanning);
      assertHolds(spanned, [`${GRADE}:1`], spanning);
      assertHolds(spanned, [`red: ${HUGE_FAILS}`], spanning);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.56 · `quality kill <increment>` run with no --checkout plants the break in the worktree on the branch the door's claims hand it for that increment, and leaves that worktree's file as it was", async () => {
  const factory = checkout();
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const worktree = join(factory, "..", `${increment}-claimed-wt`);
      const branch = "kill-the-increment-claimed";
      execFileSync("git", ["worktree", "add", "-q", "-b", branch, worktree], { cwd: factory });
      try {
        write(worktree, pinned(PINNED_HUGE));
        process.env.STORYTREE_FACTORY = factory;
        const text = await killByVerb(factory, library, storytree, { hit: increment, test: PINNED, ...SOURCE_BREAK }, async () => [{ increment, branch }]);
        assert.ok(text.includes(`red, failing ${HUGE_FAILS}`), text);
        assert.deepEqual(await savedRuns(storytree, library.name), [hugeRun(increment)]);
        assert.equal(readFileSync(join(worktree, GRADE), "utf8"), PACKAGE[GRADE]);
      } finally {
        execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: factory });
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(factory);
  }
});

test("20.56 · `quality kill <increment>` run with no --checkout, from a root lacking the broken file, plants the break in the factory's worktree on a branch carrying the increment's id, and leaves that worktree's file as it was", async () => {
  const factory = checkout();
  const project = mkdtempSync(join(tmpdir(), "qa-kill-project-"));
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    writeFileSync(join(project, "README.md"), "a project checkout with none of the change\n");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const worktree = join(factory, "..", `${increment}-wt`);
      execFileSync("git", ["worktree", "add", "-q", "-b", `claude/increment-${increment.replace(/^increment_/, "")}-kill`, worktree], { cwd: factory });
      try {
        write(worktree, pinned(PINNED_HUGE));
        process.env.STORYTREE_FACTORY = factory;
        const text = await killByVerb(project, library, storytree, { hit: increment, test: PINNED, ...SOURCE_BREAK }, async () => []);
        assert.ok(text.includes(`red, failing ${HUGE_FAILS}`), text);
        assert.deepEqual(await savedRuns(storytree, library.name), [hugeRun(increment)]);
        assert.equal(readFileSync(join(worktree, GRADE), "utf8"), PACKAGE[GRADE]);
      } finally {
        execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: factory });
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(project);
    await removeTemp(factory);
  }
});

test("20.63 · `quality kill` given no --checkout, of an increment or a hit, is refused with no test run and nothing saved while the claim's checkout holds the test file as on main and another worktree holds its change, naming the claim's checkout, the test file and --checkout; given --checkout either one runs, and with no --checkout an uncommitted, a committed or an untracked change of the test file in the claim's checkout runs, a committed one also when its path is given starting ./", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  try {
    write(dir, marking(marker));
    git(dir, "add", "--", PINNED);
    git(dir, "commit", "-qm", "the test file as main holds it");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(dir, { "README.md": "the claim's branch changes another file\n" });
    git(dir, "commit", "-qm", "another file", "--", "README.md");
    const branch = git(dir, "symbolic-ref", "--short", "HEAD").trim();
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const hit = await reviewerHit(storytree, library.name, increment, 1);
      const worktree = join(dir, "..", `${increment}-tests-wt`);
      git(dir, "worktree", "add", "-q", "-b", "scratch/tests", worktree);
      try {
        write(worktree, pinned(PINNED_HUGE));
        git(worktree, "commit", "-qm", "the change's tests", "--", PINNED);
        const kill = (of: string, named: { checkout?: string; test?: string } = {}) => killByVerb(dir, library, storytree, { hit: of, test: PINNED, ...named, ...SOURCE_BREAK }, async () => [{ increment, branch }]);

        for (const of of [increment, String(hit.id)]) {
          await assert.rejects(kill(of), (error: Error) => [dir, PINNED, "--checkout"].every((part) => error.message.includes(part)), `the kill of ${of} with no --checkout`);
        }
        assert.equal(existsSync(marker), false, "a test was run");
        assert.deepEqual(await savedRuns(storytree, library.name), []);

        const red = hugeRun(increment);
        const notRed = { ...red, red: false, failing: [] };
        await kill(increment, { checkout: worktree });
        assert.deepEqual(await savedRuns(storytree, library.name), [red]);
        await kill(increment, { checkout: dir });
        assert.equal(existsSync(marker), true, "the unchanged test file runs once its checkout is named");
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed]);

        write(dir, pinned(PINNED_HUGE));
        await kill(increment);
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed, red]);
        git(dir, "commit", "-qm", "the change's tests", "--", PINNED);
        await kill(increment);
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed, red, red]);

        const added = "packages/demo/src/added.test.mjs";
        write(dir, { [added]: pinned(PINNED_HUGE)[PINNED]! });
        await kill(increment, { test: added });
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed, red, red, { ...red, test: added, failing: [`${added}:4:1 ${HUGE_TITLE}`] }]);
        assert.ok((await kill(increment, { test: `./${PINNED}` })).includes(`: red, failing ${HUGE_FAILS}`), "the committed change of the test file given as ./ runs red");
      } finally {
        git(dir, "worktree", "remove", "--force", worktree);
      }
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.63 · `quality kill` given no --checkout, of an increment with a named break or of a survivor hit with none, while the claim's checkout holds the test file as on main and lacks the text the break needs, is refused naming the claim's checkout, the test file and --checkout, with no test run and nothing saved", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  try {
    write(dir, marking(marker));
    git(dir, "add", "--", PINNED);
    git(dir, "commit", "-qm", "the test file as main holds it");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(dir, { "README.md": "the claim's branch changes another file\n" });
    git(dir, "commit", "-qm", "another file", "--", "README.md");
    const branch = git(dir, "symbolic-ref", "--short", "HEAD").trim();
    await withLibrary(async (library, storytree) => {
      const worktree = `${dir}-tests-wt`;
      git(dir, "worktree", "add", "-q", "-b", "scratch/tests", worktree);
      try {
        write(worktree, { ...pinned(PINNED_HUGE), [GRADE]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n > 50 && strict") });
        git(worktree, "commit", "-qm", "the change and its tests", "--", PINNED, GRADE);
        const { increment, hits } = await survivorHits(library, storytree, worktree);
        const survivor = hitOn(hits, GRADE, 2);
        const claims = async () => [{ increment, branch }];
        const answer = (args: Record<string, string>) => killByVerb(dir, library, storytree, args, claims).then((text) => `ran: ${text}`, (error: Error) => error.message);

        const answers = [
          await answer({ hit: increment, test: PINNED, file: GRADE, from: "n > 50 && strict", to: "n > 1000 && strict" }),
          await answer({ hit: String(survivor.id), test: PINNED }),
        ];

        assert.deepEqual(answers.filter((said) => ![dir, PINNED, "--checkout"].every((part) => said.includes(part))), [], "answers not naming the claim's checkout, the test file and --checkout");
        assert.equal(existsSync(marker), false, "a test was run");
        assert.deepEqual(await savedRuns(storytree, library.name), []);
      } finally {
        git(dir, "worktree", "remove", "--force", worktree);
      }
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.63 · `quality kill` given no --checkout runs a committed test file of the change whose path holds a space, answering red and saving the same run as with --checkout", async () => {
  const dir = checkout();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const spaced = "packages/demo/src/pinned huge.test.mjs";
  try {
    write(dir, { [spaced]: pinned(PINNED_HUGE)[PINNED]! });
    git("add", "--", spaced);
    git("commit", "-qm", "the change's tests");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const kill = (named: { checkout?: string } = {}) => killByVerb(dir, library, storytree, { hit: increment, test: spaced, ...named, ...SOURCE_BREAK });
      const failing = `${spaced}:4:1 ${HUGE_TITLE}`;
      const red = { ...hugeRun(increment), test: spaced, failing: [failing] };

      await kill({ checkout: dir });
      assert.deepEqual(await savedRuns(storytree, library.name), [red]);
      const text = await kill();

      assert.ok(text.includes(`: red, failing ${failing}`), text);
      assert.deepEqual(await savedRuns(storytree, library.name), [red, red]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.56 · an increment given with no break is refused, naming --file, --from and --to, with no test run and no kill run saved", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, marking(marker));
      const given = { hit: increment, test: PINNED, checkout: dir };
      await assert.rejects(killByVerb(dir, library, storytree, given), (error: Error) => error.message.includes(increment) && ["--file", "--from", "--to"].every((option) => error.message.includes(option)));
      assert.equal(existsSync(marker), false, "a test was run");
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      await killByVerb(dir, library, storytree, { ...given, ...SOURCE_BREAK });
      assert.equal(existsSync(marker), true, "the same test file runs once the break is given");
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.56 · an id the library holds no increment for, one of no record or of a story, is refused with its break given, with no test run and no kill run saved", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const story = (await library.addStory({ title: "Not an increment" })).id;
      write(dir, marking(marker));
      const kill = (id: string) => killByVerb(dir, library, storytree, { hit: id, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      const unknown = "increment_000000000000";
      await assert.rejects(kill(unknown), (error: Error) => error.message.includes(unknown) && /no (such )?increment/i.test(error.message));
      await assert.rejects(kill(story), (error: Error) => error.message.includes(story));
      assert.equal(existsSync(marker), false, "a test was run");
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      await kill(increment);
      assert.equal(existsSync(marker), true, "the same test file and break run for an increment the library holds");
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

async function savedMessages(storytree: Parameters<typeof openReviews>[0], project: string): Promise<{ failing: string[]; messages: Record<string, string> }[]> {
  await openLedger(storytree);
  return (await (await storytree.ownDatabase(codeReview.LEDGER_DATABASE)).query<{ failing: string[]; messages: Record<string, string> }>("SELECT failing, messages FROM quality_kills WHERE project = $1 ORDER BY id", [project])).rows;
}

function assertBeside(text: string | undefined, name: string, message: string, others: readonly string[]): void {
  const line = text?.split("\n").find((one) => one.includes(name)) ?? "";
  const after = line.slice(line.indexOf(name) + name.length);
  const at = line.includes(name) ? after.indexOf(message) : -1;
  assert.ok(at !== -1 && others.every((other) => !after.slice(0, at).includes(other)), `${JSON.stringify(message)} is not beside ${JSON.stringify(name)} on its line of\n${text}`);
}

async function briefedKillLine(library: Library, storytree: Parameters<typeof openReviews>[0], dir: string, increment: string): Promise<string> {
  const brief = await (await openReviews(storytree)).brief(library, sliceChange(increment, "test"), worktreeChange(dir));
  const briefed = await briefWithReport(storytree, brief, dir, { run: everyTestPasses });
  const [line, ...more] = runLines(briefed.text, increment).filter((one) => one.includes(PINNED));
  assert.ok(line !== undefined && more.length === 0, briefed.text);
  return line;
}

const HUGE_AGAIN_TITLE = `${HUGE_TITLE}, said again`;

function typedKill(words: readonly string[], flags: Record<string, string>): Record<string, unknown> {
  return commandInput(killVerb(), { word: (index) => words[index], flag: (name) => flags[name], flags: () => [], has: (name) => name in flags, names: () => Object.keys(flags) });
}

test("20.70 · `quality kill <increment> <test file> --name <title>` runs only the test of that title, once with nothing broken and once with the break planted, and answers red naming it alone though a test of a longer title would fail planted too, saved as that run", async () => {
  const dir = checkout();
  const ran = mkdtempSync(join(tmpdir(), "qa-kill-ran-"));
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const marked = (marker: string, said: string): string => `appendFileSync(${JSON.stringify(join(ran, marker))}, ${said} + "\\n");`;
      write(dir, pinned(
        "import { appendFileSync } from \"node:fs\";",
        `test("${HUGE_TITLE}", () => { ${marked("named", "grade(101, true)")} assert.equal(grade(101, true), "huge"); });`,
        `test("${HUGE_AGAIN_TITLE}", () => { ${marked("other", "\"ran\"")} assert.equal(grade(101, true), "huge"); });`,
        PINNED_SMALL,
      ));
      const named = `${PINNED}:5:1 ${HUGE_TITLE}`;

      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const given = typedKill([increment, PINNED], { checkout: dir, name: HUGE_TITLE, ...SOURCE_BREAK });
      const { text } = await killVerb().act(given as never, context, words);
      assert.ok(text.includes(`red, failing ${named}`), text);
      assert.ok(!text.includes(HUGE_AGAIN_TITLE), text);
      assert.doesNotMatch(text, /not red/);
      assert.deepEqual(await savedRuns(storytree, library.name), [{ ...hugeRun(increment), failing: [named] }]);
      assert.equal(readFileSync(join(ran, "named"), "utf8"), "huge\nbig\n");
      assert.equal(existsSync(join(ran, "other")), false, "a test the run did not name was run");
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(ran);
    await removeTemp(dir);
  }
});

test("20.70 · a kill run naming a test that still passes planted is not red though another test of the file fails, is saved naming that test beside the break, and replaces neither the line nor the red evidence of an earlier run naming another test", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const kill = async (name: string) => withoutAt(await codeReview.killRun(storytree, library.name, increment, PINNED, dir, { break: SOURCE_BREAK, name } as never));

      const huge = await kill(HUGE_TITLE);
      assert.deepEqual({ red: huge.red, failing: huge.failing }, { red: true, failing: [HUGE_FAILS] });
      const small = await kill(SMALL_TITLE);
      assert.deepEqual({ red: small.red, failing: small.failing }, { red: false, failing: [] });
      const listing = await killListing(storytree, library.name, increment);
      const lines = runLines(listing, increment);
      assert.equal(lines.length, 2, listing);
      assert.equal(lines.filter((line) => line.includes(`red: ${HUGE_FAILS}`)).length, 1, listing);
      const passed = lines.find((line) => line.includes("not red"));
      assert.ok(passed?.includes(SMALL_TITLE), listing);
      assertHolds(passed, [SOURCE_BREAK.from, SOURCE_BREAK.to], listing);
      const brief = await (await openReviews(storytree)).brief(library, sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(brief.reds?.filter(({ file }) => file === PINNED), [
        { file: PINNED, line: 4, test: HUGE_TITLE, red: true },
        { file: PINNED, line: 5, test: SMALL_TITLE, red: false },
      ]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.70 · `quality kill <increment> <test file> --name <title>` of a test that still passes planted, while another test of the file would fail, answers not red saying the named test still passes", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const given = typedKill([increment, PINNED], { checkout: dir, name: SMALL_TITLE, ...SOURCE_BREAK });

      const { text } = await killVerb().act(given as never, context, words);
      assert.ok(text.includes(`with ${PINNED}: not red: the named test still passes with the break planted.`), text);
      assert.ok(text.includes(SMALL_TITLE) && !text.includes(HUGE_TITLE), text);
      assert.deepEqual(await savedRuns(storytree, library.name), [{ hit: null, change: increment, test: PINNED, red: false, failing: [], file: GRADE, line: 2 }]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.70 · a hit's kill run naming a second test of the file keeps the line of its earlier red run naming another, and its not-red line names its own test", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      const kill = async (name: string) => (await codeReview.killRun(storytree, library.name, hit.id, PINNED, dir, { break: SOURCE_BREAK, name } as never)).red;

      assert.deepEqual([await kill(HUGE_TITLE), await kill(SMALL_TITLE)], [true, false]);
      const listing = await killListing(storytree, library.name, increment);
      const lines = (listing ?? "").split("\n").filter((line) => line.includes(`hit ${hit.id} `));
      assert.equal(lines.filter((line) => line.includes(`red: ${HUGE_FAILS}`)).length, 1, listing);
      const passed = lines.filter((line) => line.includes("not red"));
      assert.equal(passed.length, 1, listing);
      assert.ok(passed[0]!.includes(SMALL_TITLE), listing);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.70 · a --name that no top-level test passing with nothing broken carries, one no test has, one only a nested test has or one whose test or group fails unbroken though a test under it passes, is refused naming it, with nothing planted and nothing saved", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const nested = "3.6 · nested in a group";
      const red = "3.7 · fails with nothing broken";
      const redSteps = "3.8 · fails though its steps pass";
      const redGroup = "3.9 · a group with one test red";
      write(dir, pinned(
        "import { describe } from \"node:test\";",
        PINNED_HUGE,
        `describe("a group", () => { test("${nested}", () => { assert.equal(grade(101, true), "huge"); }); });`,
        `test("${red}", () => { assert.equal(grade(5), "huge"); });`,
        `test("${redSteps}", async (t) => { await t.test("a step", () => {}); await t.test("${redSteps}", () => {}); assert.equal(grade(5), "huge"); });`,
        `describe("${redGroup}", () => { test("holds", () => { assert.equal(grade(101, true), "huge"); }); test("breaks", () => { assert.equal(grade(5), "huge"); }); });`,
      ));
      const planted: boolean[] = [];
      const run: TestRun = (root, tests, limitMs, env, options) => {
        planted.push(readFileSync(join(root, GRADE), "utf8") !== PACKAGE[GRADE]);
        return runTests(root, tests, limitMs, env, options);
      };

      const accepted: string[] = [];
      for (const name of ["3.5 · a title no test carries", nested, red, redSteps, redGroup]) {
        try {
          await codeReview.killRun(storytree, library.name, increment, PINNED, dir, { run, break: SOURCE_BREAK, name } as never);
          accepted.push(name);
        } catch (error) {
          assert.ok((error as Error).message.includes(name), (error as Error).message);
        }
      }
      assert.deepEqual(accepted, []);
      assert.deepEqual(planted.filter(Boolean), []);
      assert.deepEqual(await savedRuns(storytree, library.name), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

const SMALL_PASSES = `${STRICT_TEST}:5:1 grades 5 small`;
const STATED_LIMIT = /\b(?:9[ -]?min|540 ?s(?:ec(?:ond)?s?)?\b|540[,_ ]?000 ?ms)/;

function reported(passing: readonly string[], more: { timedOut?: true; failing?: readonly string[] } = {}): Awaited<ReturnType<TestRun>> {
  const failing = [...(more.failing ?? [])];
  const tops = Object.fromEntries([...passing, ...failing].map((name) => [name, name.replace(/^\S+ /, "")]));
  return { passed: more.timedOut !== true && failing.length === 0, ms: more.timedOut === true ? 541_817 : 1, ...(more.timedOut === true ? { timedOut: true } : {}), passing: [...passing], failing, tops };
}

function twoRuns(unbroken: Awaited<ReturnType<TestRun>>, broken: Awaited<ReturnType<TestRun>>): TestRun {
  return async (root) => readFileSync(join(root, GRADE), "utf8") === PACKAGE[GRADE] ? unbroken : broken;
}

async function assertUnfinished(running: Promise<KillRun>, parts: readonly string[], label: string): Promise<void> {
  await assert.rejects(running, (error: Error) => {
    assert.match(error.message, /did not finish/, label);
    assert.match(error.message, STATED_LIMIT, label);
    assert.doesNotMatch(error.message, /not red/, label);
    for (const part of parts) assert.ok(error.message.includes(part), `${label}: no ${part} in ${error.message}`);
    return true;
  }, label);
}

test("20.71 · with no --name, a kill run whose unbroken run meets its limit is refused as not finished, naming the test file, the limit and --name with nothing saved, when nothing that passed fails planted, and is red when a test that passed does", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, STRICT);
      const kill = (unbroken: Awaited<ReturnType<TestRun>>, broken: Awaited<ReturnType<TestRun>>) => codeReview.killRun(storytree, library.name, increment, STRICT_TEST, dir, { run: twoRuns(unbroken, broken), break: SOURCE_BREAK } as never);
      const cut = reported([STRICT_FAILS], { timedOut: true });
      const none = reported([], { timedOut: true });
      const cases = {
        "the tests that passed still pass planted": [cut, reported([STRICT_FAILS, SMALL_PASSES])],
        "the planted run met its limit too": [cut, cut],
        "no test passed before the limit": [none, none],
      } as const;

      for (const [label, [unbroken, broken]] of Object.entries(cases)) await assertUnfinished(kill(unbroken, broken), [STRICT_TEST, "--name"], label);
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      const killed = await kill(reported([STRICT_FAILS, SMALL_PASSES], { timedOut: true }), reported([SMALL_PASSES], { failing: [STRICT_FAILS] }));
      assert.deepEqual({ red: killed.red, failing: killed.failing }, { red: true, failing: [STRICT_FAILS] });
      assert.deepEqual(await savedRuns(storytree, library.name), [{ hit: null, change: increment, test: STRICT_TEST, red: true, failing: [STRICT_FAILS], file: GRADE, line: 2 }]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.71 · with --name, a kill run whose unbroken run meets its limit before the named test has passed is refused as not finished, naming the test file and the limit with nothing saved, and is red when the named test passed before the limit and fails planted", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, STRICT);
      const kill = (name: string, unbroken: Awaited<ReturnType<TestRun>>, broken: Awaited<ReturnType<TestRun>>) => codeReview.killRun(storytree, library.name, increment, STRICT_TEST, dir, { run: twoRuns(unbroken, broken), break: SOURCE_BREAK, name } as never);
      const cut = reported([STRICT_FAILS], { timedOut: true });
      const none = reported([], { timedOut: true });

      await assertUnfinished(kill("grades 5 small", cut, reported([STRICT_FAILS])), [STRICT_TEST], "another test had passed");
      await assertUnfinished(kill("grades 5 small", none, none), [STRICT_TEST], "no test had passed");
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      const killed = await kill("grades a strict 101 huge", cut, reported([], { failing: [STRICT_FAILS] }));
      assert.deepEqual({ red: killed.red, failing: killed.failing }, { red: true, failing: [STRICT_FAILS] });
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · `quality kill` of a named break answers with, saves and lists in the next test brief, beside each failing test's name and on one line, the message that test's assertion or thrown error gave with its values, the failing names as before, and no message of a test already failing with nothing broken", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const thrownTitle = "3.4 · a strict 101 names its grade";
      const thrown = `test("${thrownTitle}", () => { const got = grade(101, true); if (got !== "huge") throw new Error("graded " + got + " for a strict 101,\\n\\n\\twhere every number over the strict cut-off of one hundred is graded huge and never given a lower grade\\n"); });`;
      const already = "test(\"3.5 · fails before any break\", () => { assert.fail(\"red before any break\"); });";
      const bareTitle = "3.8 · a strict 101 throws plain words";
      const bare = `test("${bareTitle}", () => { const got = grade(101, true); if (got !== "huge") throw "a strict 101 threw no Error, only the words for " + got; });`;
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL, thrown, already, bare));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const thrownFails = `${PINNED}:6:1 ${thrownTitle}`;
      const bareFails = `${PINNED}:8:1 ${bareTitle}`;
      const uttered = "a strict 101 threw no Error, only the words for big";
      const asserted = "Expected values to be strictly equal: 'big' !== 'huge'";
      const said = "graded big for a strict 101, where every number over the strict cut-off of one hundred is graded huge and never given a lower grade";

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      assertBeside(text, HUGE_FAILS, asserted, [thrownFails]);
      assertBeside(text, thrownFails, said, [HUGE_FAILS]);
      assertBeside(text, bareFails, uttered, [HUGE_FAILS, thrownFails]);
      assert.doesNotMatch(text, /red before any break/);

      assert.deepEqual(await savedMessages(storytree, library.name), [{ failing: [HUGE_FAILS, thrownFails, bareFails], messages: { [HUGE_FAILS]: asserted, [thrownFails]: said, [bareFails]: uttered } }]);

      const line = await briefedKillLine(library, storytree, dir, increment);
      assertBeside(line, HUGE_FAILS, asserted, [thrownFails]);
      assertBeside(line, thrownFails, said, [HUGE_FAILS]);
      assertBeside(line, bareFails, uttered, [HUGE_FAILS, thrownFails]);
      assert.doesNotMatch(line, /red before any break/);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · a long message is cut between whole emoji, its start kept and a NUL character in it folded to a space, in the answer, the saved row and the next test brief's listing, and a test failing with an error giving no message is listed by name alone", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const longTitle = "3.6 · a strict 101 says much";
      const shiftedTitle = "3.6 · a strict 101 says much, one along";
      const quietTitle = "3.7 · a strict 101 says nothing";
      const saying = (title: string, lead: number) => `test("${title}", () => { const got = grade(101, true); if (got !== "huge") throw new Error("graded\\u0000" + got + "\\n" + "y".repeat(${lead}) + "\\u{1F600}".repeat(10000)); });`;
      const quiet = `test("${quietTitle}", () => { if (grade(101, true) !== "huge") throw new Error(); });`;
      write(dir, pinned(saying(longTitle, 100), saying(shiftedTitle, 101), quiet));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const longFails = `${PINNED}:4:1 ${longTitle}`;
      const shiftedFails = `${PINNED}:5:1 ${shiftedTitle}`;
      const quietFails = `${PINNED}:6:1 ${quietTitle}`;

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      const [saved, ...more] = await savedMessages(storytree, library.name);
      assert.ok(saved !== undefined && more.length === 0, text);
      assert.deepEqual(saved.failing, [longFails, shiftedFails, quietFails], text);
      assert.deepEqual(Object.keys(saved.messages).sort(), [longFails, shiftedFails].sort(), text);
      assert.match(saved.messages[longFails]!, /^graded big y{100}\u{1F600}+$/u);
      assert.match(saved.messages[shiftedFails]!, /^graded big y{101}\u{1F600}+$/u);
      const cut = saved.messages[longFails]!;
      assert.ok(cut.startsWith(`graded big ${"y".repeat(100)}`), cut.slice(0, 200));
      assert.ok(cut.length < 2000, `the saved message is ${cut.length} characters long`);
      assertBeside(text, longFails, cut, [quietFails]);
      assert.ok(text.length < 4000, `the answer is ${text.length} characters long`);
      assert.ok(text.includes(`${quietFails}. Saved with the increment`), text);

      const line = await briefedKillLine(library, storytree, dir, increment);
      assertBeside(line, longFails, cut, [quietFails]);
      assert.ok(line.length < 4000, `the listed line is ${line.length} characters long`);
      assert.ok(line.endsWith(quietFails), line);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · a message holding half of a surrogate pair, first or second, still saves its run: the message is saved as well-formed text with its words and a whole emoji kept, and shown in the answer and the next test brief's listing", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const halvedTitle = "3.9 · a strict 101 splits an emoji";
      const halved = `test("${halvedTitle}", () => { const got = grade(101, true), face = "\\u{1F600}"; if (got !== "huge") throw new Error("graded " + got + ": " + face.slice(0, 1) + " then " + face.slice(1) + " then " + face); });`;
      write(dir, pinned(halved));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const halvedFails = `${PINNED}:4:1 ${halvedTitle}`;

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      const [saved, ...more] = await savedMessages(storytree, library.name);
      assert.ok(saved !== undefined && more.length === 0, text);
      assert.deepEqual(saved.failing, [halvedFails], text);
      const kept = saved.messages[halvedFails]!;
      assert.match(kept, /^graded big: (\uFFFD )?then (\uFFFD )?then \u{1F600}$/u);
      assertBeside(text, halvedFails, kept, []);

      const line = await briefedKillLine(library, storytree, dir, increment);
      assertBeside(line, halvedFails, kept, []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · a ledger kept before messages were gives its saved run none and lists it by its failing test's name alone", async () => {
  const database = `t-${randomBytes(4).toString("hex")}`;
  try {
    await withLibrary(async (library, storytree) => {
      const before = await storytree.ownDatabase(database);
      await before.query("CREATE TABLE quality_kills (id bigserial PRIMARY KEY, project text NOT NULL, hit bigint, change text NOT NULL, test text NOT NULL, red boolean NOT NULL, failing jsonb NOT NULL, file text NOT NULL, line integer NOT NULL, what text NOT NULL, at timestamptz NOT NULL DEFAULT now())");
      const increment = await plan(library);
      await before.query(
        "INSERT INTO quality_kills (project, change, test, red, failing, file, line, what) VALUES ($1, $2, $3, true, $4, $5, 2, 'a break')",
        [library.name, increment, PINNED, JSON.stringify([HUGE_FAILS]), GRADE],
      );

      const kept = { ownDatabase: ((_name, options) => storytree.ownDatabase(database, options)) as typeof storytree.ownDatabase };
      const listing = await killListing(kept, library.name, increment);
      assert.deepEqual(listing?.split("\n").slice(1), [`  ${increment}  ${PINNED}  a break at ${GRADE}:2  red: ${HUGE_FAILS}`], listing);
      assert.deepEqual((await before.query("SELECT messages FROM quality_kills")).rows, [{ messages: {} }]);
    });
  } finally {
    await dropTestDatabases([database]);
  }
});

const WORKFLOW = ".github/workflows/ci.yml";
const NIGHTLY = ".github/workflows/nightly.yaml";
const WORKFLOW_TEST = "packages/demo/src/workflow.test.mjs";
const WORKFLOWS: Record<string, string> = {
  [WORKFLOW]: "name: ci\non: push\njobs:\n  test:\n    steps:\n      - run: pnpm test\n",
  [NIGHTLY]: "name: nightly\non:\n  schedule:\n    - cron: \"0 2 * * *\"\n",
};
const SCRIPT = "packages/demo/box/greet.sh";
const SCRIPT_TEST = "packages/demo/src/script.test.mjs";
const SCRIPT_TEXT = "#!/bin/sh\necho hello\n";

async function killRows(storytree: Parameters<typeof openReviews>[0], project: string): Promise<unknown[]> {
  return (await savedRuns(storytree, project) as { hit: unknown }[]).map((row) => ({ ...row, hit: row.hit === null ? null : Number(row.hit) }));
}

test("20.61 · a kill run plants a named break in a tracked workflow file, `.yml` or `.yaml`, that its test file reads: red naming the one test that fails planted, saved with the hit, not red for a test file that never reads it, and the checkout's file never changed", async () => {
  const dir = checkout();
  try {
    write(dir, {
      ...WORKFLOWS,
      [WORKFLOW_TEST]: [
        "import assert from \"node:assert/strict\";",
        "import { readFileSync } from \"node:fs\";",
        "import { test } from \"node:test\";",
        "const workflow = (name) => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), \"utf8\");",
        "test(\"ci runs the tests\", () => { assert.match(workflow(\"ci.yml\"), /run: pnpm test$/m); });",
        "test(\"nightly runs at two\", () => { assert.match(workflow(\"nightly.yaml\"), /cron: \"0 2 /); });",
      ].join("\n") + "\n",
    });
    execFileSync("git", ["add", "--", WORKFLOW, NIGHTLY, WORKFLOW_TEST], { cwd: dir });
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      const kill = async (test: string, given: typeof SOURCE_BREAK) => withoutAt(await codeReview.killRun(storytree, library.name, hit.id, test, dir, { break: given } as never));
      const ci = { file: WORKFLOW, from: "pnpm test", to: "pnpm lint" };
      const nightly = { file: NIGHTLY, from: "0 2", to: "0 3" };
      const ciRed = { hit: hit.id, change: increment, test: WORKFLOW_TEST, file: WORKFLOW, line: 6, red: true, failing: [`${WORKFLOW_TEST}:5:1 ci runs the tests`] };
      const nightlyRed = { hit: hit.id, change: increment, test: WORKFLOW_TEST, file: NIGHTLY, line: 4, red: true, failing: [`${WORKFLOW_TEST}:6:1 nightly runs at two`] };
      const missedRun = { hit: hit.id, change: increment, test: "packages/demo/src/grade.test.mjs", file: WORKFLOW, line: 6, red: false, failing: [] };

      assert.deepEqual(await kill(WORKFLOW_TEST, ci), { ...ciRed, what: "`pnpm test` to `pnpm lint`" });
      assert.deepEqual(await kill(WORKFLOW_TEST, nightly), { ...nightlyRed, what: "`0 2` to `0 3`" });
      assert.deepEqual(await kill("packages/demo/src/grade.test.mjs", ci), { ...missedRun, what: "`pnpm test` to `pnpm lint`" });
      assert.deepEqual(await killRows(storytree, library.name), [ciRed, nightlyRed, missedRun]);
      for (const [file, text] of Object.entries(WORKFLOWS)) assert.equal(readFileSync(join(dir, file), "utf8"), text);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.61 · a kill run plants a named break in a tracked shell script that its test file runs, found in the fallback checkout too: red naming the test that fails planted, saved under the increment, not red for a test file that never runs it, and the checkout's script and mode never changed", { skip: process.platform === "win32" && "platform:posix: the test file runs the script with sh" }, async () => {
  const dir = checkout();
  const bare = mkdtempSync(join(tmpdir(), "qa-kill-bare-"));
  try {
    write(dir, {
      [SCRIPT]: SCRIPT_TEXT,
      [SCRIPT_TEST]: [
        "import assert from \"node:assert/strict\";",
        "import { execFileSync } from \"node:child_process\";",
        "import { test } from \"node:test\";",
        "import { fileURLToPath } from \"node:url\";",
        "test(\"the script greets\", () => { assert.equal(execFileSync(\"sh\", [fileURLToPath(new URL(\"../box/greet.sh\", import.meta.url))], { encoding: \"utf8\" }), \"hello\\n\"); });",
      ].join("\n") + "\n",
    });
    chmodSync(join(dir, SCRIPT), 0o755);
    execFileSync("git", ["add", "--", SCRIPT, SCRIPT_TEST], { cwd: dir });
    const mode = statSync(join(dir, SCRIPT)).mode;
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const given = { file: SCRIPT, from: "echo hello", to: "echo goodbye" };
      const kill = async (test: string, root: string) => withoutAt(await codeReview.killRun(storytree, library.name, increment, test, root, { break: given, fallback: dir } as never));
      const red = { hit: null, change: increment, test: SCRIPT_TEST, file: SCRIPT, line: 2, red: true, failing: [`${SCRIPT_TEST}:5:1 the script greets`] };
      const missedRun = { hit: null, change: increment, test: "packages/demo/src/grade.test.mjs", file: SCRIPT, line: 2, red: false, failing: [] };
      const what = "`echo hello` to `echo goodbye`";

      assert.deepEqual(await kill(SCRIPT_TEST, dir), { ...red, what });
      assert.deepEqual(await kill("packages/demo/src/grade.test.mjs", dir), { ...missedRun, what });
      assert.deepEqual(await kill(SCRIPT_TEST, bare), { ...red, what });
      assert.deepEqual(await killRows(storytree, library.name), [red, missedRun, red]);
      assert.equal(readFileSync(join(dir, SCRIPT), "utf8"), SCRIPT_TEXT);
      assert.equal(statSync(join(dir, SCRIPT)).mode, mode);
    });
  } finally {
    await removeTemp(bare);
    await removeTemp(dir);
  }
});

test("20.61 · a kill run is refused with nothing run and nothing saved, naming the file, for a break in an untracked workflow file or shell script, a shell test file or test-support script, and any other file that is not production code", async () => {
  const dir = checkout();
  try {
    const tracked = [
      "packages/demo/src/greet.test.sh",
      "packages/demo/src/greet.spec.sh",
      "packages/demo/testing/fake.sh",
      "packages/demo/box/greet.sh.orig",
      "packages/demo/config.yml",
      "packages/demo/.github/workflows/ci.yml",
      ".github/dependabot.yml",
      ".github/workflows/ci.yml.bak",
      ".github/workflows/nested/ci.yml",
    ];
    const untracked = [".github/workflows/untracked.yml", ".github/workflows/untracked.yaml", "packages/demo/box/untracked.sh"];
    write(dir, Object.fromEntries([...tracked, ...untracked].map((file) => [file, "echo one\n"])));
    execFileSync("git", ["add", "--", ...tracked], { cwd: dir });
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: ["grades"], failing: [] };
      };
      for (const file of [...tracked, ...untracked]) {
        await assert.rejects(codeReview.killRun(storytree, library.name, increment, "packages/demo/src/grade.test.mjs", dir, { run, break: { file, from: "one", to: "two" } } as never), (error: Error) => error.message.includes(file) && /is refused/.test(error.message), file);
      }
      assert.deepEqual(runs, []);
      assert.deepEqual(await savedRuns(storytree, library.name), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.61 · the mutation report of a change to a workflow file, a shell script and production code breaks the production code alone", async () => {
  const dir = checkout();
  try {
    const breakable = "if (n > 100 && strict) run();\n";
    const changed = {
      [WORKFLOW]: breakable,
      [NIGHTLY]: breakable,
      [SCRIPT]: `#!/bin/sh\n${breakable}`,
      "packages/demo/src/grade.mjs": PACKAGE["packages/demo/src/grade.mjs"]!,
    };
    write(dir, changed);
    execFileSync("git", ["add", "--", ...Object.keys(changed)], { cwd: dir });
    const report = await mutationReport(dir, adding(changed), [], { run: everyTestPasses });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual([...new Set([...report.survivors, ...report.notRun].map(({ file }) => file))], ["packages/demo/src/grade.mjs"]);
  } finally {
    await removeTemp(dir);
  }
});

const PICKED = "plugins/pick/src/pick.ts";
const PICKED_LINES = ["export const ready: boolean = [1, 2].length === 2;", "export function near(n: number): boolean {", "  return n > 10;", "}"];

function picked(marker: string): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/pick/package.json": JSON.stringify({ name: "pick", private: true, type: "module" }),
    [PICKED]: PICKED_LINES.join("\n") + "\n",
    "plugins/pick/src/pick.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "import { near, ready } from \"./pick.js\";",
      "test(\"near\", () => { assert.equal(near(11), true); assert.equal(near(10), false); });",
      `test("not near", () => { const lines = readFileSync(new URL("./pick.ts", import.meta.url), "utf8").split("\\n"); appendFileSync(${JSON.stringify(marker)}, JSON.stringify([lines[0], lines[2]]) + "\\n"); });`,
      "test(\"ready\", () => { assert.equal(ready, true); });",
    ].join("\n") + "\n",
  };
}

const pickedDiff = [
  `diff --git a/${PICKED} b/${PICKED}`, `--- a/${PICKED}`, `+++ b/${PICKED}`, "@@ -1,2 +1,4 @@",
  `+${PICKED_LINES[0]}`, ` ${PICKED_LINES[1]}`, `+${PICKED_LINES[2]}`, ` ${PICKED_LINES[3]}`,
].join("\n") + "\n";

test("20.26 · a break on a line only one top-level test runs is caught by that test while a test of the same file that never runs the line, though its title holds the other's, never runs with it planted; a break on a line run only at module load is caught, judged by every test of its file", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-picked-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-picked-marks-"));
  try {
    const marker = join(marks, "not-near.jsonl");
    write(dir, picked(marker));
    const report = await mutationReport(dir, pickedDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 2, caught: 2, survivors: [], notRun: [] });
    const runs = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as [string, string]);
    assert.deepEqual(runs.filter(([, third]) => third !== PICKED_LINES[2]), []);
    assert.deepEqual([...new Set(runs.map(([first]) => first))].sort(), [PICKED_LINES[0], "export const ready: boolean = [1, 2].length !== 2;"].sort());
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const DECLARED = "plugins/decl/src/decl.ts";
const DECLARED_LINES = ["export function shout(text: string): string {", "  return text.toUpperCase();", "}"];

function declared(marker: string): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/decl/package.json": JSON.stringify({ name: "decl", private: true, type: "module" }),
    [DECLARED]: DECLARED_LINES.join("\n") + "\n",
    "plugins/decl/src/decl.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "import { shout } from \"./decl.js\";",
      `test("quiet", () => { const first = readFileSync(new URL("./decl.ts", import.meta.url), "utf8").split("\\n")[0]; appendFileSync(${JSON.stringify(marker)}, JSON.stringify(first) + "\\n"); });`,
      "test(\"shout\", () => { assert.equal(shout(\"a\"), \"A\"); });",
    ].join("\n") + "\n",
  };
}

test("20.26 · a block-emptied break on a function's declaration line, whose block only one top-level test runs, is caught by that test while a test of the same file that loads the module but never calls the function never runs with it planted", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-declared-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-declared-marks-"));
  try {
    const marker = join(marks, "quiet.jsonl");
    write(dir, declared(marker));
    const report = await mutationReport(dir, adding({ [DECLARED]: DECLARED_LINES.join("\n") + "\n" }));
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    const runs = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as string);
    assert.deepEqual([...new Set(runs)], [DECLARED_LINES[0]]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const HELPED = "plugins/help/src/help.ts";
const HELPED_LINES = ["export function shout(text: string): string {", "  return text.toUpperCase();", "}"];
const HELPED_TEST = "plugins/help/src/help.test.ts";
const HELPER = "plugins/help/src/testing/shared.ts";

function helped(): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/help/package.json": JSON.stringify({ name: "help", private: true, type: "module" }),
    [HELPED]: HELPED_LINES.join("\n") + "\n",
    [HELPER]: [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { shout } from \"../help.js\";",
      "export function declareShoutTests(): void {",
      "  test(\"shouts a in capitals\", () => { assert.equal(shout(\"a\"), \"A\"); });",
      "}",
    ].join("\n") + "\n",
    [HELPED_TEST]: [
      "import { declareShoutTests } from \"./testing/shared.js\";",
      "declareShoutTests();",
    ].join("\n") + "\n",
  };
}

test("20.35 · a test run of a test file whose test a helper module declares, its test call written in the helper, names that test under the test file, as passing, so the file's run counts it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-helped-run-"));
  try {
    write(dir, helped());
    const result = await runTests(dir, [HELPED_TEST], 60_000);
    assert.deepEqual({ passed: result.passed, failing: result.failing }, { passed: true, failing: [] });
    assert.equal(result.passing?.length, 1, String(result.passing));
    assert.match(result.passing![0]!, new RegExp(`^${HELPED_TEST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\d+:\\d+ shouts a in capitals$`));
  } finally {
    await removeTemp(dir);
  }
});

test("20.35 · a break only a test a helper module declares for a test file notices is caught by the report, never a survivor, with nothing left unrun", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-helped-report-"));
  try {
    write(dir, helped());
    const report = await mutationReport(dir, adding({ [HELPED]: HELPED_LINES.join("\n") + "\n" }));
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const NESTED = "plugins/nest/src/nest.ts";
const NESTED_LINES = ["export let handler: ((y: { ok: boolean }) => boolean) | undefined;", "export function pick(flag: boolean): unknown {", "  return (handler = (y: { ok: boolean }) => y.ok) && flag;", "}"];

function nested(): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/nest/package.json": JSON.stringify({ name: "nest", private: true, type: "module" }),
    [NESTED]: NESTED_LINES.join("\n") + "\n",
    "plugins/nest/src/nest.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { handler, pick } from \"./nest.js\";",
      "test(\"handle\", () => { pick(true); assert.equal(handler?.({ ok: true }), true); assert.equal(handler?.({ ok: false }), false); });",
      "test(\"pick\", () => { assert.equal(pick(false), false); });",
    ].join("\n") + "\n",
  };
}

const nestedDiff = [
  `diff --git a/${NESTED} b/${NESTED}`, `--- a/${NESTED}`, `+++ b/${NESTED}`, "@@ -1,3 +1,4 @@",
  ` ${NESTED_LINES[0]}`, ` ${NESTED_LINES[1]}`, `+${NESTED_LINES[2]}`, ` ${NESTED_LINES[3]}`,
].join("\n") + "\n";

test("20.26 · a break on a line the catching top-level test runs, sitting just after a nested arrow function on that line which only another test of the same file calls, is caught by the test that runs it rather than judged by the arrow's caller alone", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-nested-"));
  try {
    write(dir, nested());
    const report = await mutationReport(dir, nestedDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const CONDITIONAL = "plugins/w/src/w.ts";
const CONDITIONAL_LINES = [
  "export async function pick(items: number[], asOf?: number, failedLast?: string): Promise<number[]> {",
  "  const kept = await Promise.all(items.map(async (one) => one));",
  "  const stood = asOf === undefined ? kept.map(() => true) : await Promise.all(kept.map(async (one) => one > asOf));",
  "  const since = kept.filter((_, index) => stood[index]);",
  "  const last = failedLast === undefined ? undefined : Date.parse(failedLast);",
  "  const about = last === undefined ? since : since.filter((one) => !(one > last));",
  "  return about;",
  "}",
];

function conditional(): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/w/package.json": JSON.stringify({ name: "w", private: true, type: "module" }),
    [CONDITIONAL]: CONDITIONAL_LINES.join("\n") + "\n",
    "plugins/w/src/w.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { pick } from \"./w.js\";",
      "test(\"as of\", async () => { assert.deepEqual(await pick([1, 2], 0), [1, 2]); });",
      "test(\"failed last\", async () => { assert.deepEqual(await pick([1, Date.parse(\"2026-01-01T00:00:00Z\") + 5], undefined, \"2026-01-01T00:00:00Z\"), [1]); });",
    ].join("\n") + "\n",
  };
}

const conditionalDiff = [
  `diff --git a/${CONDITIONAL} b/${CONDITIONAL}`, `--- a/${CONDITIONAL}`, `+++ b/${CONDITIONAL}`, "@@ -4,2 +4,3 @@",
  ` ${CONDITIONAL_LINES[3]}`, `+${CONDITIONAL_LINES[4]}`, ` ${CONDITIONAL_LINES[5]}`,
].join("\n") + "\n";

test("20.39 · a break on a line after a conditional whose untaken branch holds an await is caught by the test that takes the other branch, which V8 counts the break's place unrun, rather than left a survivor by the test it credits that never catches it", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-conditional-"));
  try {
    write(dir, conditional());
    const report = await mutationReport(dir, conditionalDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const PLAIN = "plugins/w/src/w.mjs";
const PLAIN_LINES = CONDITIONAL_LINES.map((one, index) => (index === 0 ? "export async function pick(items, asOf, failedLast) {" : one));

function plain(): Record<string, string> {
  const { [CONDITIONAL]: _typed, ...rest } = conditional();
  return {
    ...rest,
    [PLAIN]: PLAIN_LINES.join("\n") + "\n",
    "plugins/w/src/w.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { findSourceMap } from \"node:module\";",
      "import { test } from \"node:test\";",
      "import { pick } from \"./w.mjs\";",
      "test(\"no map\", () => { assert.equal(findSourceMap(import.meta.resolve(\"./w.mjs\")), undefined); });",
      "test(\"as of\", async () => { assert.deepEqual(await pick([1, 2], 0), [1, 2]); });",
      "test(\"failed last\", async () => { assert.deepEqual(await pick([1, Date.parse(\"2026-01-01T00:00:00Z\") + 5], undefined, \"2026-01-01T00:00:00Z\"), [1]); });",
    ].join("\n") + "\n",
  };
}

const plainDiff = [
  `diff --git a/${PLAIN} b/${PLAIN}`, `--- a/${PLAIN}`, `+++ b/${PLAIN}`, "@@ -4,2 +4,3 @@",
  ` ${PLAIN_LINES[3]}`, `+${PLAIN_LINES[4]}`, ` ${PLAIN_LINES[5]}`,
].join("\n") + "\n";

test("20.39 · the same break in a plain JavaScript file run with no source map, which the test run reads no map for, is caught by the test that takes the other branch rather than left a survivor", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-conditional-plain-"));
  try {
    write(dir, plain());
    const report = await mutationReport(dir, plainDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const ADJACENT = "plugins/w/src/w.mjs";
const ADJACENT_LINES = [
  "export function first() { return 1; }",
  "export function pick(x) { return x === 1; }",
  "export function other() { return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].length; }",
];

function adjacent(marker: string): Record<string, string> {
  const seen = (name: string): string => `test(${JSON.stringify(name)}, () => { assert.equal(${name === "first" ? "first()" : "other()"}, ${name === "first" ? "1" : "20"}); appendFileSync(${JSON.stringify(marker)}, JSON.stringify([${JSON.stringify(name)}, readFileSync(new URL("./w.mjs", import.meta.url), "utf8").split("\\n")[1]]) + "\\n"); });`;
  const { [CONDITIONAL]: _typed, ...rest } = conditional();
  return {
    ...rest,
    [ADJACENT]: ADJACENT_LINES.join("\n") + "\n",
    "plugins/w/src/w.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "import { first, other, pick } from \"./w.mjs\";",
      seen("first"),
      "test(\"pick\", () => { assert.equal(pick(1), true); assert.equal(pick(2), false); });",
      seen("other"),
    ].join("\n") + "\n",
  };
}

const adjacentDiff = [
  `diff --git a/${ADJACENT} b/${ADJACENT}`, `--- a/${ADJACENT}`, `+++ b/${ADJACENT}`, "@@ -1,1 +1,2 @@",
  ` ${ADJACENT_LINES[0]}`, `+${ADJACENT_LINES[1]}`,
].join("\n") + "\n";

test("20.39 · in a plain JavaScript file, a break on a line is run only by the test that runs that line: a test running only the function on the line above, or only the one on the line below, never runs with it planted", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-adjacent-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-adjacent-marks-"));
  try {
    const marker = join(marks, "adjacent.jsonl");
    write(dir, adjacent(marker));
    const report = await mutationReport(dir, adjacentDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    const runs = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as [string, string]);
    assert.deepEqual([...new Set(runs.map(([name, second]) => `${name}: ${second}`))].sort(), [`first: ${ADJACENT_LINES[1]}`, `other: ${ADJACENT_LINES[1]}`]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const STOPPED = "plugins/stop/src/stop.ts";
const STOPPED_LINE = "export const ready: boolean = [1, 2].length === 2;";

function stopped(marker: string): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/stop/package.json": JSON.stringify({ name: "stop", private: true, type: "module" }),
    [STOPPED]: STOPPED_LINE + "\n",
    "plugins/stop/src/stop.test.ts": [
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { ready } from \"./stop.js\";",
      "test(\"ready\", () => { assert.equal(ready, true); });",
      `test("slow", async () => { const first = readFileSync(new URL("./stop.ts", import.meta.url), "utf8").split("\\n")[0]; await new Promise((done) => setTimeout(done, 4_000)); appendFileSync(${JSON.stringify(marker)}, JSON.stringify(first) + "\\n"); });`,
    ].join("\n") + "\n",
  };
}

test("20.27 · a break on a line run at module load, caught by its file's first top-level test, is caught while the file's later slow test never finishes with it planted", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-stopped-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-stopped-marks-"));
  try {
    const marker = join(marks, "slow.jsonl");
    write(dir, stopped(marker));
    const report = await mutationReport(dir, adding({ [STOPPED]: STOPPED_LINE + "\n" }));
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    const finished = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as string);
    assert.deepEqual(finished, [STOPPED_LINE, STOPPED_LINE]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const FORKED = "plugins/fork/src/near.ts";
const FORKED_LINES = ["export const LIMIT = 10;", "export function near(n: number): boolean {", "  return n > LIMIT;", "}"];
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

function forked(marker: string): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/fork/package.json": JSON.stringify({ name: "fork", private: true, type: "module" }),
    [FORKED]: FORKED_LINES.join("\n") + "\n",
    "plugins/fork/src/main.ts": "import { near } from \"./near.js\";\nprocess.stdout.write(String(near(Number(process.argv[2]))));\n",
    "plugins/fork/src/near.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { execFileSync } from \"node:child_process\";",
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "import { fileURLToPath } from \"node:url\";",
      "import { LIMIT } from \"./near.js\";",
      `test("limit", () => { assert.equal(LIMIT, 10); const third = readFileSync(new URL("./near.ts", import.meta.url), "utf8").split("\\n")[2]; appendFileSync(${JSON.stringify(marker)}, JSON.stringify(third) + "\\n"); });`,
      `test("near in a child", () => { const near = (n: number) => execFileSync(process.execPath, ["--import", ${JSON.stringify(TSX)}, fileURLToPath(new URL("./main.ts", import.meta.url)), String(n)], { encoding: "utf8" }); assert.equal(near(11), "true"); assert.equal(near(10), "false"); });`,
    ].join("\n") + "\n",
  };
}

const forkedDiff = [
  `diff --git a/${FORKED} b/${FORKED}`, `--- a/${FORKED}`, `+++ b/${FORKED}`, "@@ -1,3 +1,4 @@",
  ` ${FORKED_LINES[0]}`, ` ${FORKED_LINES[1]}`, `+${FORKED_LINES[2]}`, ` ${FORKED_LINES[3]}`,
].join("\n") + "\n";

test("20.28 · a break on a line one top-level test runs only in a node child process it starts is caught by that test, while a test of the same file declared before it, which never runs the line, never runs with it planted", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-forked-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-forked-marks-"));
  try {
    const marker = join(marks, "limit.jsonl");
    write(dir, forked(marker));
    const report = await mutationReport(dir, forkedDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    const runs = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as string);
    assert.deepEqual([...new Set(runs)], [FORKED_LINES[2]]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const EDITED = "plugins/edit/src/edit.ts";
const EDITED_LINES = ["export function isNegative(n: number): boolean {", "  return n < 0;", "}"];

function editedTests(marker: string, strong: boolean): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/edit/package.json": JSON.stringify({ name: "edit", private: true, type: "module" }),
    [EDITED]: EDITED_LINES.join("\n") + "\n",
    "plugins/edit/src/edit.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "import { isNegative } from \"./edit.js\";",
      strong ? "test(\"negative\", () => { assert.equal(isNegative(-1), true); assert.equal(isNegative(1), false); });" : "test(\"negative\", () => { isNegative(1); });",
      `test("slow", async () => { const second = readFileSync(new URL("./edit.ts", import.meta.url), "utf8").split("\\n")[1]; await new Promise((done) => setTimeout(done, 1_000)); appendFileSync(${JSON.stringify(marker)}, JSON.stringify(second) + "\\n"); });`,
    ].join("\n") + "\n",
  };
}

test("20.32 · a break on the source an edited test reaches runs, against the test's old and new versions, only the top-level tests whose unbroken run executed its line, so a test of either that never runs the line runs with it planted only in the one run of the whole new version that confirms a weakening", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-edited-probe-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-edited-probe-marks-"));
  try {
    const marker = join(marks, "slow.jsonl");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    write(dir, editedTests(marker, true));
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, editedTests(marker, false));
    git("commit", "-qam", "weaken");
    const diff = git("diff", from, "HEAD");
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ file, line, titles }) => ({ file, line, titles })), why })), [
      { test: "plugins/edit/src/edit.test.ts", planted: 2, caught: 2, notRun: 0, weakened: [{ file: EDITED, line: 1, titles: ["negative"] }, { file: EDITED, line: 2, titles: ["negative"] }], why: undefined },
    ]);
    const runs = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as string);
    assert.deepEqual(runs.filter((one) => one !== EDITED_LINES[1]), ["", "  return n >= 0;"]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const AT_LOAD = "plugins/load/src/load.ts";
const AT_LOAD_LINE = "export const ready: boolean = [1, 2].length === 2;";

function atLoadTests(strong: boolean): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/load/package.json": JSON.stringify({ name: "load", private: true, type: "module" }),
    [AT_LOAD]: AT_LOAD_LINE + "\n",
    "plugins/load/src/load.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { ready } from \"./load.js\";",
      strong ? "test(\"ready\", () => { assert.equal(ready, true); });" : "test(\"ready\", () => { void ready; });",
    ].join("\n") + "\n",
  };
}

test("20.32 · a break on a line run only at module load is run against every test of both versions of an edited test, caught by the old and missed by the new, judged old against new", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-edited-loaded-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    write(dir, atLoadTests(true));
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, atLoadTests(false));
    git("commit", "-qam", "weaken");
    const report = await mutationReport(dir, git("diff", from, "HEAD"), [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ file, line, titles }) => ({ file, line, titles })), why })), [
      { test: "plugins/load/src/load.test.ts", planted: 1, caught: 1, notRun: 0, weakened: [{ file: AT_LOAD, line: 1, titles: ["ready"] }], why: undefined },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.32 · an edited test's run with nothing broken that times out with time left, or ends after the report's time ran out, is judged by what it named, not as out of time", async () => {
  const dir = weakenedCheckout();
  try {
    const from = execFileSync("git", ["rev-parse", "origin/main"], { cwd: dir, encoding: "utf8" }).trim();
    const diff = execFileSync("git", ["diff", from, "HEAD"], { cwd: dir, encoding: "utf8" });
    const why = (report: Awaited<ReturnType<typeof mutationReport>>) => (report.ran ? report.edited ?? [] : []).map(({ why: reason }) => reason);
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, run: async () => ({ passed: false, ms: 1, timedOut: true }) })), ["its test run could not name the tests that passed"]);
    let clock = 0;
    const late: TestRun = async (_root, tests) => {
      clock = 10_000;
      return { passed: false, ms: 1, passing: tests.filter((one) => !one.includes("mutation-old")).map((one) => `${one}:4:1 grades`), failing: tests.filter((one) => one.includes("mutation-old")).map((one) => `${one}:4:1 grades`) };
    };
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, run: late, budgetMs: 5_000, now: () => clock })), ["its version before the change fails with nothing broken, so no break can be judged against it"]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.33 · an edited test file whose version before the change stands whole in its new one, the new only adding an import, a declaration and a test, is judged with no test run and the brief says no break can be weakened, while one that rewrites an existing test is still run old against new", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-edited-whole-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-edited-whole-marks-"));
  try {
    const marker = join(marks, "slow.jsonl");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const TEST = "plugins/edit/src/edit.test.ts";
    git("init", "-q");
    write(dir, editedTests(marker, true));
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    const calls: (readonly string[])[] = [];
    const counting: TestRun = (root, tests, ...rest) => {
      calls.push(tests);
      return runTests(root, tests, ...rest);
    };
    const judge = async () => {
      git("commit", "-qam", "edit the test");
      const report = await mutationReport(dir, git("diff", from, "HEAD"), [], { from, run: counting });
      assert.ok(report.ran);
      return report;
    };
    const base = editedTests(marker, true)[TEST]!;
    write(dir, { [TEST]: [
      "import { join } from \"node:path\";",
      base,
      "const POSITIVE = 5;",
      "test(\"positive\", () => { assert.equal(isNegative(POSITIVE), false); assert.equal(typeof join(\"a\"), \"string\"); });",
    ].join("\n") });
    const added = await judge();
    assert.deepEqual(calls, []);
    assert.deepEqual(added.edited?.map(({ test, caught, notRun, weakened }) => ({ test, caught, notRun, weakened })), [{ test: TEST, caught: 0, notRun: 0, weakened: [] }]);
    assert.match(mutationText(added), /edited test {2}plugins\/edit\/src\/edit\.test\.ts: .*no break can be weakened/);

    write(dir, editedTests(marker, false));
    const rewritten = await judge();
    assert.ok(calls.length > 0);
    assert.deepEqual(rewritten.edited?.map(({ test, weakened }) => ({ test, weakened: weakened.length })), [{ test: TEST, weakened: 2 }]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const MINUTE = 60_000;

test("20.29 · a report given a deadline has no five minutes of its own: when its unbroken run alone uses more than five of the clock's minutes before the deadline, it still runs and judges its breaks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-deadline-long-"));
  try {
    write(dir, PACKAGE);
    let clock = 0;
    const run: TestRun = async (root, tests, limitMs, env, given) => {
      clock += 6 * MINUTE;
      return runTests(root, tests, limitMs, env, given);
    };
    const report = await mutationReport(dir, adding(PACKAGE), [], { run, now: () => clock, deadline: 1_000 * MINUTE });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, {
      planted: 5,
      caught: 2,
      survivors: ["packages/demo/src/grade.mjs:2", "packages/demo/src/loud.mjs:2"],
      notRun: ["packages/demo/src/broken.mjs:1"],
    });
    assert.match(report.notRun[0]!.why, /fail with nothing broken/);
  } finally {
    await removeTemp(dir);
  }
});

test("20.29 · a report whose deadline has already passed runs no test and names each break it could have run not run, with the report's time ran out first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-deadline-past-"));
  try {
    write(dir, PACKAGE);
    const ran: (readonly string[])[] = [];
    const run: TestRun = async (_root, tests) => {
      ran.push(tests);
      return { passed: true, ms: 1 };
    };
    const report = await mutationReport(dir, adding(PACKAGE), [], { run, now: () => 100 * MINUTE, deadline: 100 * MINUTE });
    assert.ok(report.ran);
    assert.deepEqual(ran, []);
    assert.equal(report.caught, 0);
    assert.deepEqual(report.notRun.map(({ file, line, why }) => ({ file, line, why })), [
      { file: "packages/demo/src/broken.mjs", line: 1, why: "the report's time ran out first" },
      { file: "packages/demo/src/grade.mjs", line: 1, why: "the report's time ran out first" },
      { file: "packages/demo/src/grade.mjs", line: 2, why: "the report's time ran out first" },
      { file: "packages/demo/src/grade.mjs", line: 3, why: "the report's time ran out first" },
    ]);
    assert.deepEqual(report.survivors.map(({ file, line, untried }) => ({ file, line, untried })), [{ file: "packages/demo/src/loud.mjs", line: 2, untried: true }]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.29 · the brief's mutation reports share one deadline: the second half's breaks are named not run when the first half's runs used the time up, which a report given its own time would have judged", async () => {
  const own = checkout();
  const other = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      let clock = 0;
      const run: TestRun = async () => {
        clock += MINUTE;
        return { passed: true, ms: 1 };
      };
      const { mutation, outside } = await briefWithReport(storytree, brief, own, { run, now: () => clock, deadline: 3 * MINUTE });
      assert.ok(mutation?.ran);
      const report = outside![0]!.report;
      assert.ok(report.ran);
      assert.equal(report.caught, 0);
      assert.deepEqual(report.survivors.map(({ file, line }) => `${file}:${line}`), ["packages/demo/src/loud.mjs:2"]);
      assert.deepEqual(report.notRun.map(({ file, line, why }) => ({ file, line, why })), [
        { file: "packages/demo/src/broken.mjs", line: 1, why: "the report's time ran out first" },
        { file: "packages/demo/src/grade.mjs", line: 1, why: "the report's time ran out first" },
        { file: "packages/demo/src/grade.mjs", line: 2, why: "the report's time ran out first" },
        { file: "packages/demo/src/grade.mjs", line: 3, why: "the report's time ran out first" },
      ]);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.29 · a brief given no deadline gives its mutation reports nine minutes after they start: a run that ends a millisecond inside them is followed by one more, given that millisecond, and none after it is given any time", async () => {
  const own = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own));
      let clock = 0;
      const limits: number[] = [];
      const run: TestRun = async (_root, _tests, limitMs) => {
        limits.push(limitMs);
        clock += limits.length === 1 ? 9 * MINUTE - 1 : 1;
        return { passed: true, ms: 1 };
      };

      const { mutation } = await codeReview.briefWithReports(storytree, brief, own, { run, now: () => clock });

      assert.ok(mutation?.ran, JSON.stringify(mutation));
      assert.deepEqual(limits.filter((limit) => limit > 0), [9 * MINUTE, 1]);
    });
  } finally {
    await removeTemp(own);
  }
});

const COPY_RUN = "plugins/copy/src/limit.ts";
const COPY_RUN_LINES = ["export const LIMIT = 10;", "export function over(n: number): boolean {", "  return n > LIMIT;", "}"];

function copyRun(prefix = "qa-copied-run-"): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/copy/package.json": JSON.stringify({ name: "copy", private: true, type: "module" }),
    [COPY_RUN]: COPY_RUN_LINES.join("\n") + "\n",
    "plugins/copy/src/limit.test.ts": [
      "import { test } from \"node:test\";",
      "import { over } from \"./limit.js\";",
      "test(\"over runs\", () => { over(11); over(10); });",
    ].join("\n") + "\n",
    "plugins/copy/src/limit-copy.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from \"node:fs\";",
      "import { tmpdir } from \"node:os\";",
      "import { join } from \"node:path\";",
      "import { test } from \"node:test\";",
      "import { fileURLToPath, pathToFileURL } from \"node:url\";",
      "import { Worker } from \"node:worker_threads\";",
      "import { LIMIT } from \"./limit.js\";",
      `test("over on a worker thread, from a copy", async () => {`,
      "  assert.equal(LIMIT, 10);",
      `  const folder = mkdtempSync(join(tmpdir(), ${JSON.stringify(prefix)}));`,
      "  try {",
      "    copyFileSync(fileURLToPath(new URL(\"./limit.ts\", import.meta.url)), join(folder, \"elsewhere.ts\"));",
      "    writeFileSync(join(folder, \"worker.mjs\"), `import { parentPort } from \"node:worker_threads\";\\nimport { over } from \"./elsewhere.ts\";\\nparentPort.postMessage([over(11), over(10)]);\\n`);",
      `    const answer = await new Promise((done, fail) => { const worker = new Worker(pathToFileURL(join(folder, "worker.mjs")), { execArgv: ["--import", ${JSON.stringify(TSX)}] }); worker.once("message", done); worker.once("error", fail); });`,
      "    assert.deepEqual(answer, [true, false]);",
      "  } finally {",
      "    rmSync(folder, { recursive: true, force: true });",
      "  }",
      "});",
    ].join("\n") + "\n",
  };
}

const copyRunDiff = [
  `diff --git a/${COPY_RUN} b/${COPY_RUN}`, `--- a/${COPY_RUN}`, `+++ b/${COPY_RUN}`, "@@ -1,3 +1,4 @@",
  ` ${COPY_RUN_LINES[0]}`, ` ${COPY_RUN_LINES[1]}`, `+${COPY_RUN_LINES[2]}`, ` ${COPY_RUN_LINES[3]}`,
].join("\n") + "\n";

test("20.36 · a break on a line a test runs only from a copy of its file at another path on a worker thread is caught by that test, which the report credits as it does a test running the line from the file itself, though another test runs the line in its own process without telling the break", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-copied-"));
  try {
    write(dir, copyRun());
    const report = await mutationReport(dir, copyRunDiff);
    const evidence = JSON.stringify({ leftOut: [], leftOutEvidence: {}, ...report }, null, 2);
    assert.ok(report.ran, evidence);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] }, evidence);
  } finally {
    await removeTemp(dir);
  }
});

test("20.36 · a break on a line a test runs only from a copy of its file on a worker thread, in a folder whose name holds a ~, is caught by that test", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-copied-tilde-"));
  try {
    write(dir, copyRun("qa-copied~run-"));
    const report = await mutationReport(dir, copyRunDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] }, JSON.stringify(report, null, 2));
  } finally {
    await removeTemp(dir);
  }
});

const ESBUILT = "plugins/bundle/src/over.ts";
const ESBUILT_LINES = ["export const LIMIT = 10;", "export function over(n: number): boolean {", "  return n > LIMIT;", "}"];
const ESBUILD = pathToFileURL(createRequire(createRequire(import.meta.url).resolve("tsx")).resolve("esbuild")).href;

function esbuilt(prefix = "qa-bundled-run-", format: "esm" | "cjs" = "esm", into: "folder" | "link" = "folder"): Record<string, string> {
  const bin = format === "esm" ? "bin.mjs" : "bin.cjs";
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/bundle/package.json": JSON.stringify({ name: "bundle", private: true, type: "module" }),
    [ESBUILT]: ESBUILT_LINES.join("\n") + "\n",
    "plugins/bundle/src/bin.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { execFileSync } from \"node:child_process\";",
      "import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from \"node:fs\";",
      "import { tmpdir } from \"node:os\";",
      "import { join } from \"node:path\";",
      "import { test } from \"node:test\";",
      "import { fileURLToPath } from \"node:url\";",
      `test("over in a bundle run in a child", async () => {`,
      `  const { build } = await import(${JSON.stringify(ESBUILD)});`,
      `  const folder = mkdtempSync(join(tmpdir(), ${JSON.stringify(prefix)}));`,
      "  try {",
      ...(into === "link" ? [
        "    mkdirSync(join(folder, \"deeper\", \"real\"), { recursive: true });",
        "    symlinkSync(join(folder, \"deeper\", \"real\"), join(folder, \"link\"), \"junction\");",
      ] : []),
      `    const outfile = join(folder, ${(into === "link" ? ["link", bin] : [bin]).map((part) => JSON.stringify(part)).join(", ")});`,
      `    await build({ stdin: { contents: 'import { over } from \"./over.ts\";\\nprocess.stdout.write(String(over(Number(process.argv[2]))));\\n', resolveDir: fileURLToPath(new URL(\".\", import.meta.url)), sourcefile: \"bin.ts\", loader: \"ts\" }, outfile, bundle: true, platform: \"node\", format: ${JSON.stringify(format)}, sourcemap: true, logLevel: \"silent\" });`,
      "    const over = (n: number) => execFileSync(process.execPath, [outfile, String(n)], { encoding: \"utf8\" });",
      "    assert.equal(over(11), \"true\");",
      "    assert.equal(over(10), \"false\");",
      "  } finally {",
      "    rmSync(folder, { recursive: true, force: true });",
      "  }",
      "});",
    ].join("\n") + "\n",
  };
}

const esbuiltDiff = [
  `diff --git a/${ESBUILT} b/${ESBUILT}`, `--- a/${ESBUILT}`, `+++ b/${ESBUILT}`, "@@ -1,3 +1,4 @@",
  ` ${ESBUILT_LINES[0]}`, ` ${ESBUILT_LINES[1]}`, `+${ESBUILT_LINES[2]}`, ` ${ESBUILT_LINES[3]}`,
].join("\n") + "\n";

test("20.36 · a break on a line of a file no test imports, which the only test runs bundled by esbuild in a child process, is caught by that test, not reported untried", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-bundled-"));
  try {
    write(dir, esbuilt());
    const report = await mutationReport(dir, esbuiltDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.36 · a break on a line of a file no test imports, which the only test runs from a CommonJS bundle in a folder whose name holds a ~, is caught by that test, not reported untried", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-bundled-tilde-"));
  try {
    write(dir, esbuilt("qa-bundled~run-", "cjs"));
    const report = await mutationReport(dir, esbuiltDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] }, JSON.stringify(report, null, 2));
  } finally {
    await removeTemp(dir);
  }
});

test("20.36 · a break on a line of a file no test imports, which the only test runs from an esbuild bundle in a folder reached through a symlink at another depth than its target, so the bundle's source map holds the file's text while its paths resolve elsewhere, is caught by that test, not reported untried", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-bundled-link-"));
  try {
    write(dir, esbuilt("qa-bundled-link-run-", "esm", "link"));
    const report = await mutationReport(dir, esbuiltDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] }, JSON.stringify(report, null, 2));
  } finally {
    await removeTemp(dir);
  }
});

const BLIND = "plugins/blind/src/limit.ts";
const BLIND_LINES = ["export const LIMIT = 10;", "export function over(n: number): boolean {", "  return n > LIMIT;", "}"];

function blind(): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/blind/package.json": JSON.stringify({ name: "blind", private: true, type: "module" }),
    [BLIND]: BLIND_LINES.join("\n") + "\n",
    "plugins/blind/src/runs.test.ts": [
      "import { test } from \"node:test\";",
      "import { over } from \"./limit.js\";",
      "test(\"over runs\", () => { over(11); over(10); });",
    ].join("\n") + "\n",
    "plugins/blind/src/child.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { execFileSync } from \"node:child_process\";",
      "import { test } from \"node:test\";",
      "test(\"over in a child that drops the coverage variable\", () => {",
      `  const script = 'import { over } from ' + JSON.stringify(new URL("./limit.ts", import.meta.url).href) + '; process.stdout.write(JSON.stringify([over(11), over(10)]));';`,
      `  const out = execFileSync(process.execPath, ["--import", ${JSON.stringify(TSX)}, "--input-type=module", "-e", script], { encoding: "utf8", env: { PATH: process.env.PATH, NODE_V8_COVERAGE: "" } });`,
      "  assert.equal(out, \"[true,false]\");",
      "});",
    ].join("\n") + "\n",
  };
}

const blindDiff = [
  `diff --git a/${BLIND} b/${BLIND}`, `--- a/${BLIND}`, `+++ b/${BLIND}`, "@@ -1,3 +1,4 @@",
  ` ${BLIND_LINES[0]}`, ` ${BLIND_LINES[1]}`, `+${BLIND_LINES[2]}`, ` ${BLIND_LINES[3]}`,
].join("\n") + "\n";

test("20.40 · a break on a line one test runs in its own process without telling the break, which another test file runs only in a child started with an environment holding no NODE_V8_COVERAGE and fails on the break, is caught by that file, not left a survivor", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-blind-"));
  try {
    write(dir, blind());
    const report = await mutationReport(dir, blindDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const SEEN = "plugins/seen/src/seen.mjs";
const SEEN_LINES = [
  "export function first() { return 1; }",
  "export function pick(x) { return x === 1; }",
  "export function other() { return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].length; }",
];

function seen(marker: string): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/seen/package.json": JSON.stringify({ name: "seen", private: true, type: "module" }),
    [SEEN]: SEEN_LINES.join("\n") + "\n",
    "plugins/seen/src/runs.test.ts": [
      "import { test } from \"node:test\";",
      "import { pick } from \"./seen.mjs\";",
      "test(\"pick runs\", () => { pick(1); pick(2); });",
    ].join("\n") + "\n",
    "plugins/seen/src/elsewhere.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "import { first } from \"./seen.mjs\";",
      `test("first", () => { assert.equal(first(), 1); appendFileSync(${JSON.stringify(marker)}, JSON.stringify(readFileSync(new URL("./seen.mjs", import.meta.url), "utf8").split("\\n")[1]) + "\\n"); });`,
    ].join("\n") + "\n",
  };
}

const seenDiff = [
  `diff --git a/${SEEN} b/${SEEN}`, `--- a/${SEEN}`, `+++ b/${SEEN}`, "@@ -1,1 +1,2 @@",
  ` ${SEEN_LINES[0]}`, `+${SEEN_LINES[1]}`,
].join("\n") + "\n";

test("20.40 · a test file that imports the file in its own process and runs only another line of it, never the break's, is never run with the break planted, so the break the other test file runs without telling is left a survivor", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-seen-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-seen-marks-"));
  try {
    const marker = join(marks, "seen.jsonl");
    write(dir, seen(marker));
    const report = await mutationReport(dir, seenDiff);
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, notRun: report.notRun }, { planted: 1, caught: 0, notRun: [] });
    assert.deepEqual(report.survivors.map(({ file, line }) => ({ file, line })), [{ file: SEEN, line: 2 }]);
    const runs = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as string);
    assert.deepEqual([...new Set(runs)], [SEEN_LINES[1]]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

test("20.41 · a break that hangs the test files its probe credits with its line is limited to three times the time those files took in one run of them with nothing broken plus 5 s and never under 20 s, that run made once for each such set of files before the first break planted against it with the planted runs' heap ceiling and file count, not three times their share of the slow probed run of every file reaching the change", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-time-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const original = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;", "export const less = (a, b) => a < b;"].join("\n") + "\n";
    write(dir, { [file]: original });
    const [a, b, c, d] = ["own/a.test.mjs", "own/b.test.mjs", "own/c.test.mjs", "own/d.test.mjs"] as const;
    const heap = 300 * 1024 * 1024;
    const credited = (lines: readonly number[]) => ({ loose: lines.map((line) => `${file}:${line}`), tops: {}, heap });
    const none = { loose: [], tops: {}, heap };
    const hanging = async (ownMs: Record<string, number>) => {
      const runs: { tests: string; probed: boolean; broken: boolean; heapMb: number | undefined; slots: number | undefined; limitMs: number }[] = [];
      const run: TestRun = async (root, tests, limitMs, _env, given) => {
        const broken = readFileSync(join(root, file), "utf8") !== original;
        runs.push({ tests: tests.join(" "), probed: given?.probe !== undefined, broken, heapMb: given?.heapMb, slots: given?.slots, limitMs });
        if (broken) return { passed: false, ms: limitMs, timedOut: true };
        if (given?.probe !== undefined) return { passed: true, ms: 100_000, tops: {}, reading: { [a]: credited([1, 2]), [b]: credited([1, 2]), [c]: credited([3]), [d]: none } };
        return { passed: true, ms: ownMs[tests.join(" ")] ?? 999_999 };
      };
      const report = await mutationReport(dir, adding({ [file]: original }), [], { run, now: () => 0, reach: { tests: () => [a, b, c, d], downstream: () => [], damage: () => 0 }, machine: { memoryBytes: 64 * 1024 ** 3, cores: 64 } });
      assert.ok(report.ran);
      assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: report.planted, survivors: [], notRun: [] });
      assert.ok(report.planted >= 3);
      return runs;
    };
    const ceiling = { heapMb: 600, slots: 27 };
    const slow = await hanging({ [`${a} ${b}`]: 10_000, [c]: 20_000 });
    assert.deepEqual(slow.filter(({ probed }) => probed).map(({ tests, heapMb, slots }) => ({ tests, heapMb, slots })), [{ tests: `${a} ${b} ${c} ${d}`, heapMb: undefined, slots: undefined }]);
    const own = (tests: string) => slow.filter((one) => one.tests === tests);
    assert.deepEqual(own(`${a} ${b}`).map(({ probed, broken, heapMb, slots }) => ({ probed, broken, heapMb, slots })).slice(0, 2), [{ probed: false, broken: false, ...ceiling }, { probed: false, broken: true, ...ceiling }]);
    assert.equal(own(`${a} ${b}`).filter(({ broken }) => !broken).length, 1, "the files credited with two lines are timed once for both");
    assert.ok(own(`${a} ${b}`).filter(({ broken }) => broken).length >= 2);
    assert.ok(own(`${a} ${b}`).filter(({ broken }) => broken).every(({ limitMs }) => limitMs === 35_000));
    assert.deepEqual(own(c).map(({ probed, broken, heapMb, slots }) => ({ probed, broken, heapMb, slots })).slice(0, 2), [{ probed: false, broken: false, ...ceiling }, { probed: false, broken: true, ...ceiling }]);
    assert.ok(own(c).filter(({ broken }) => broken).every(({ limitMs }) => limitMs === 65_000));
    assert.deepEqual(slow.filter(({ probed, broken }) => !probed && !broken).map(({ tests }) => tests).sort(), [`${a} ${b}`, c].sort());
    const quick = await hanging({ [`${a} ${b}`]: 1_000, [c]: 1_000 });
    assert.ok(quick.filter(({ broken }) => broken).every(({ limitMs }) => limitMs === 20_000));
  } finally {
    await removeTemp(dir);
  }
});

const LAZY_WHOLE = "own/whole.test.mjs";
const LAZY_NAMED = "own/named.test.mjs";

async function lazily(wholeCatches: readonly number[]) {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-lazy-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const lines = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;"];
    const original = lines.join("\n") + "\n";
    write(dir, { [file]: original });
    const heap = 300 * 1024 * 1024;
    const reading = { [LAZY_WHOLE]: { loose: [`${file}:1`, `${file}:2`], tops: {}, heap }, [LAZY_NAMED]: { loose: [], tops: { top: [`${file}:1`, `${file}:2`] }, heap } };
    const runs: { tests: string; probed: boolean; brokenLine: number }[] = [];
    const run: TestRun = async (root, tests, limitMs, _env, given) => {
      const brokenLine = readFileSync(join(root, file), "utf8").split("\n").findIndex((one, index) => one !== original.split("\n")[index]) + 1;
      runs.push({ tests: tests.join(" "), probed: given?.probe !== undefined, brokenLine });
      if (given?.probe !== undefined) return { passed: true, ms: 100_000, tops: {}, reading };
      if (brokenLine === 0) return { passed: true, ms: 1_000 };
      return { passed: tests.includes(LAZY_WHOLE) && !wholeCatches.includes(brokenLine), ms: limitMs };
    };
    const report = await mutationReport(dir, adding({ [file]: original }), [], { run, now: () => 0, reach: { tests: () => [LAZY_WHOLE, LAZY_NAMED], downstream: () => [], damage: () => 0 }, machine: { memoryBytes: 64 * 1024 ** 3, cores: 64 } });
    assert.ok(report.ran);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: report.planted, survivors: [], notRun: [] });
    assert.ok(report.planted >= 2);
    return runs.filter(({ probed }) => !probed);
  } finally {
    await removeTemp(dir);
  }
}

test("20.41 · a break its probe credits to one file whole and to another by named tests, that the whole file's run catches, leaves the named files never run: a set no break reaches is not timed", async () => {
  const runs = await lazily([1, 2]);
  assert.deepEqual(runs.filter(({ tests }) => tests === LAZY_NAMED), []);
  assert.equal(runs.filter(({ tests, brokenLine }) => tests === LAZY_WHOLE && brokenLine === 0).length, 1);
});

test("20.41 · a break whose whole run misses it reaches its named run, which is timed first with the break taken out of the copy, after the whole run missed, the break back in the copy for the planted run", async () => {
  const runs = await lazily([1]);
  const named = runs.filter(({ tests }) => tests === LAZY_NAMED);
  assert.deepEqual(named.slice(0, 2).map(({ brokenLine }) => brokenLine), [0, 2]);
  assert.ok(named.slice(1).every(({ brokenLine }) => brokenLine === 2));
  assert.equal(named.filter(({ brokenLine }) => brokenLine === 0).length, 1);
  assert.ok(runs.findIndex(({ tests, brokenLine }) => tests === LAZY_WHOLE && brokenLine === 2) < runs.findIndex(({ tests }) => tests === LAZY_NAMED));
});

const TWO_FILES = ["packages/halfred/src/first.mjs", "packages/halfred/src/second.mjs"] as const;
const TWO_TEXT = (name: string) => `export const ${name} = (a, b) => a === b;\n`;
const TWO_REACH = {
  tests: (file: string) => [file === TWO_FILES[0] ? "own/first.test.mjs" : "own/second.test.mjs"],
  downstream: (file: string) => file === TWO_FILES[0] ? ["use/first.test.mjs"] : [],
  damage: () => 0,
};

test("20.42 · every changed file's breaks run against its own package's tests before any break runs against the tests downstream, so the second file's break its own tests catch is judged before the first file's survivor goes downstream", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-first-"));
  try {
    write(dir, HALF_RED);
    const texts = { [TWO_FILES[0]]: TWO_TEXT("first"), [TWO_FILES[1]]: TWO_TEXT("second") };
    write(dir, texts);
    const planted: string[] = [];
    const run: TestRun = async (root, tests) => {
      const broken = TWO_FILES.find((file) => readFileSync(join(root, file), "utf8") !== texts[file]);
      if (broken === undefined) return { passed: true, ms: 1 };
      planted.push(`${broken} <- ${tests.join(",")}`);
      return { passed: broken === TWO_FILES[0], ms: 1 };
    };
    const report = await mutationReport(dir, adding(texts), [], { run, now: () => 0, reach: TWO_REACH });
    assert.ok(report.ran);
    assert.deepEqual(planted, [
      `${TWO_FILES[0]} <- own/first.test.mjs`,
      `${TWO_FILES[1]} <- own/second.test.mjs`,
      `${TWO_FILES[0]} <- use/first.test.mjs`,
    ]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun }, { caught: 1, survivors: [`${TWO_FILES[0]}:1`], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.42 · a break the report's time runs out on at its downstream run is named not run, saying it survived the tests in its own package that ran its line, not that the report's time ran out first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-out-"));
  try {
    write(dir, HALF_RED);
    const texts = { [TWO_FILES[0]]: TWO_TEXT("first"), [TWO_FILES[1]]: TWO_TEXT("second") };
    write(dir, texts);
    let clock = 0;
    const run: TestRun = async (root, tests) => {
      const broken = TWO_FILES.find((file) => readFileSync(join(root, file), "utf8") !== texts[file]);
      if (broken === TWO_FILES[1]) clock = 2 * MINUTE;
      return { passed: broken !== TWO_FILES[1], ms: 1 };
    };
    const report = await mutationReport(dir, adding(texts), [], { run, now: () => clock, deadline: MINUTE, reach: TWO_REACH });
    assert.ok(report.ran);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, { caught: 1, survivors: [], notRun: [`${TWO_FILES[0]}:1`] });
    assert.match(report.notRun[0]!.why, /survived/);
    assert.match(report.notRun[0]!.why, /own package/);
  } finally {
    await removeTemp(dir);
  }
});

const CHANGED_FILE = TWO_FILES[0];
const CHANGED_TEST = "packages/halfred/src/first.test.mjs";
const CHANGED_TEST_TEXT = "import { test } from \"node:test\";\ntest(\"pins first\", () => {});\n";
const OTHER_TEST = "own/other.test.mjs";
const OTHER_TEST_TWO = "own/another.test.mjs";
const CHANGED_AND_OTHER = { tests: () => [OTHER_TEST, CHANGED_TEST], downstream: () => [], damage: () => 0 };

function changeWithTest(dir: string, how: "adds" | "edits"): string {
  const source = TWO_TEXT("first");
  write(dir, { [CHANGED_FILE]: source, [CHANGED_TEST]: CHANGED_TEST_TEXT });
  if (how === "adds") return adding({ [CHANGED_FILE]: source, [CHANGED_TEST]: CHANGED_TEST_TEXT });
  const edit = ["diff --git a/" + CHANGED_TEST + " b/" + CHANGED_TEST, "--- a/" + CHANGED_TEST, "+++ b/" + CHANGED_TEST, "@@ -1,2 +1,2 @@", " import { test } from \"node:test\";", "-test(\"pins\", () => {});", "+test(\"pins first\", () => {});"].join("\n") + "\n";
  return adding({ [CHANGED_FILE]: source }) + edit;
}

function recording(dir: string, passes: (broken: boolean, tests: readonly string[]) => boolean, after?: (broken: boolean, tests: readonly string[]) => void): { runs: string[]; run: TestRun } {
  const runs: string[] = [];
  const run: TestRun = async (root, tests) => {
    const broken = readFileSync(join(root, CHANGED_FILE), "utf8") !== TWO_TEXT("first");
    const one = `${broken ? "planted" : "unbroken"} ${tests.join(",")}`;
    if (runs.at(-1) !== one) runs.push(one);
    after?.(broken, tests);
    return { passed: passes(broken, tests), ms: 1 };
  };
  return { runs, run };
}

for (const how of ["adds", "edits"] as const) {
  test(`20.53 · a changed file's first run, with nothing broken, names only the test file the change ${how} among the tests credited to it, not the other credited test file`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-changed-first-"));
    try {
      const diff = changeWithTest(dir, how);
      const { runs, run } = recording(dir, () => true);
      const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
      assert.ok(report.ran);
      assert.equal(runs[0], `unbroken ${CHANGED_TEST}`);
    } finally {
      await removeTemp(dir);
    }
  });
}

test("20.53 · a break the change's own test file catches is counted caught, planted against that file alone, and the other credited test file is never run, unbroken or planted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-catches-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const { runs, run } = recording(dir, (broken) => !broken);
    const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a break the change's own test file misses is next judged against the other credited test file, run unbroken then planted, and is caught when that file catches it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-misses-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const { runs, run } = recording(dir, (broken, tests) => !(broken && tests.includes(OTHER_TEST)));
    const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`, `unbroken ${OTHER_TEST}`, `planted ${OTHER_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a break neither the change's own test file nor the other credited test file catches is a survivor of the changed file's line, after both ran", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-survives-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const { runs, run } = recording(dir, () => true);
    const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`, `unbroken ${OTHER_TEST}`, `planted ${OTHER_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun }, { caught: 0, survivors: [`${CHANGED_FILE}:1`], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a break the change's own test file misses, with the report's time out before the other credited test file runs, is named not run, saying it survived the change's own tests that reach its file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-out-"));
  try {
    const diff = changeWithTest(dir, "adds");
    let clock = 0;
    const { runs, run } = recording(dir, () => true, (broken) => {
      if (broken) clock = 2 * MINUTE;
    });
    const report = await mutationReport(dir, diff, [], { run, now: () => clock, deadline: MINUTE, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, {
      caught: 0,
      survivors: [],
      notRun: [{ file: CHANGED_FILE, line: 1, why: "the report's time ran out first; it survived the change's own tests that reach its file" }],
    });
    assert.equal(mutationTs.OUT_OF_TIME_AFTER_CHANGED, "the report's time ran out first; it survived the change's own tests that reach its file");
  } finally {
    await removeTemp(dir);
  }
});

test("20.68 · a not-run break that survived a changed file's first tests, none of them the change's, with the report's time out before the further test that loads its file judges it, says it survived the tests in its own package that ran its line, not the change's own tests", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-further-out-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const reach = { tests: () => [OTHER_TEST], candidates: () => [CHANGED_TEST], downstream: () => [], damage: () => 0 };
    let clock = 0;
    const runs: string[] = [];
    const run: TestRun = async (root, tests, _limitMs, env) => {
      const coverage = env?.NODE_V8_COVERAGE;
      const broken = readFileSync(join(root, CHANGED_FILE), "utf8") !== TWO_TEXT("first");
      const one = `${coverage !== undefined ? "measured" : broken ? "planted" : "unbroken"} ${tests.join(",")}`;
      if (runs.at(-1) !== one) runs.push(one);
      if (coverage !== undefined) {
        writeFileSync(join(coverage, "run.json"), JSON.stringify({ result: [{ url: pathToFileURL(join(realpathSync(root), CHANGED_FILE)).href }] }));
        clock = 2 * MINUTE;
      }
      return { passed: true, ms: 1 };
    };
    const report = await mutationReport(dir, diff, [], { run, now: () => clock, deadline: MINUTE, reach });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${OTHER_TEST}`, `planted ${OTHER_TEST}`, `measured ${CHANGED_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, {
      caught: 0,
      survivors: [],
      notRun: [{ file: CHANGED_FILE, line: 1, why: "the report's time ran out first; it survived the tests in its own package that ran its line" }],
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a changed file whose credited test files include none the change adds or edits runs all of them first, unbroken and then planted, as before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-none-"));
  try {
    const source = TWO_TEXT("first");
    write(dir, { [CHANGED_FILE]: source });
    const { runs, run } = recording(dir, (broken) => !broken);
    const report = await mutationReport(dir, adding({ [CHANGED_FILE]: source }), [], { run, now: () => 0, reach: { tests: () => [OTHER_TEST, OTHER_TEST_TWO], downstream: () => [], damage: () => 0 } });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${OTHER_TEST},${OTHER_TEST_TWO}`, `planted ${OTHER_TEST},${OTHER_TEST_TWO}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const TWICE_TEXT = TWO_TEXT("first") + "export const differ = (a, b) => a !== b;\n";
const OPENING = (breaks: string, notRun: string, seconds: number) => `Mutation report: ${breaks} planted on the change's lines, 0 caught by a test, 0 survived, ${notRun}, in ${seconds} s.`;

async function twoFilesOpening(files: Record<string, string>, run: (root: string, tests: readonly string[], late: () => void) => boolean): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), "qa-opening-"));
  try {
    write(dir, files);
    let clock = 0;
    const faked: TestRun = async (root, tests) => ({ passed: run(root, tests, () => { clock = 2 * MINUTE; }), ms: 1 });
    const reach = { tests: (file: string) => file === CHANGED_FILE ? [OTHER_TEST, CHANGED_TEST] : ["own/second.test.mjs"], downstream: () => [], damage: () => 0 };
    const report = await mutationReport(dir, adding(files), [], { run: faked, now: () => clock, deadline: MINUTE, reach });
    return mutationText(report).split("\n")[0];
  } finally {
    await removeTemp(dir);
  }
}

test("20.60 · the opening line says nothing more of not-run breaks that met no test, and of three not run counts as having survived the tests that ran only the two that survived the change's own test before the time ran out", async () => {
  const unmet = await twoFilesOpening({ [CHANGED_FILE]: TWO_TEXT("first"), [TWO_FILES[1]]: TWO_TEXT("second") }, (_root, _tests, late) => {
    late();
    return false;
  });
  assert.equal(unmet, OPENING("2 breaks", "2 not run", 120));

  const mixed = await twoFilesOpening({ [CHANGED_FILE]: TWICE_TEXT, [CHANGED_TEST]: CHANGED_TEST_TEXT, [TWO_FILES[1]]: TWO_TEXT("second") }, (root, _tests, late) => {
    if (readFileSync(join(root, CHANGED_FILE), "utf8").split("\n")[1] !== TWICE_TEXT.split("\n")[1]) late();
    return true;
  });
  assert.equal(mixed, OPENING("3 breaks", "3 not run (2 of them survived the tests that ran)", 120));
});

const OWN_TEST = "own/first.test.mjs";
const LATER_TEST = "use/first.test.mjs";
const LAST_TEST = "use/last.test.mjs";
const OWN_THEN_LATER: Reach = { tests: () => [OWN_TEST], downstream: () => [LATER_TEST], damage: () => 0 };
const WITH_FALLBACK: Reach = { ...OWN_THEN_LATER, downstreamFallback: () => [LAST_TEST] };

const MISSED_THEN_NOT_RUN: { what: string; reach: Reach; red: string[]; lateAt?: string; why: string; seconds: number }[] = [
  { what: "the tests in its own package, with the report's time out before the tests downstream", reach: OWN_THEN_LATER, red: [], lateAt: OWN_TEST, why: "the report's time ran out first; it survived the tests in its own package that ran its line", seconds: 120 },
  { what: "the tests in its own package, with the tests downstream all failing unbroken", reach: OWN_THEN_LATER, red: [LATER_TEST], why: "it survived the tests in its own package, and the 1 test file reaching packages/halfred/src/first.mjs fail with nothing broken (use/first.test.mjs)", seconds: 0 },
  { what: "only the tests downstream, its own all failing unbroken, with the report's time out before the fallback tests", reach: WITH_FALLBACK, red: [OWN_TEST], lateAt: LATER_TEST, why: "the report's time ran out first; it survived the earlier tests that ran against it", seconds: 120 },
  { what: "only the tests downstream, its own all failing unbroken, with the fallback tests all failing unbroken", reach: WITH_FALLBACK, red: [OWN_TEST, LAST_TEST], why: "it survived the earlier tests that ran against it, and the 1 test file reaching packages/halfred/src/first.mjs fail with nothing broken (use/last.test.mjs)", seconds: 0 },
];

for (const { what, reach, red, lateAt, why, seconds } of MISSED_THEN_NOT_RUN) {
  test(`20.60 · a not-run break that survived ${what}, says on its not-run line that it survived, and is counted on the opening line`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-missed-out-"));
    try {
      const source = TWO_TEXT("first");
      write(dir, { [CHANGED_FILE]: source });
      let clock = 0;
      const run: TestRun = async (root, tests) => {
        if (lateAt !== undefined && tests.includes(lateAt) && readFileSync(join(root, CHANGED_FILE), "utf8") !== source) clock = 2 * MINUTE;
        return { passed: !tests.some((one) => red.includes(one)), ms: 1 };
      };
      const report = await mutationReport(dir, adding({ [CHANGED_FILE]: source }), [], { run, now: () => clock, deadline: MINUTE, reach });
      const lines = mutationText(report).split("\n");
      const line = lines.find((one) => one.startsWith(`  not run  ${CHANGED_FILE}:1: `)) ?? "";
      assert.equal(line, `  not run  ${CHANGED_FILE}:1: ${why}`);
      assert.equal(lines[0], OPENING("1 break", "1 not run (1 of them survived the tests that ran)", seconds));
    } finally {
      await removeTemp(dir);
    }
  });
}

const NAMED_TEST = "own/named.test.mjs";

test("20.46 · the run with nothing broken that limits a break's planted run selects the same top-level tests the planted run does, so a break credited to named tests is timed by a run naming them and limited by that run's time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-names-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const original = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;"].join("\n") + "\n";
    write(dir, { [file]: original });
    const reading = { [NAMED_TEST]: { loose: [], tops: { first: [`${file}:1`], second: [`${file}:2`] }, heap: 300 * 1024 * 1024 } };
    const runs: { names: readonly string[] | undefined; brokenLine: number; limitMs: number }[] = [];
    const run: TestRun = async (root, tests, limitMs, _env, given) => {
      const brokenLine = readFileSync(join(root, file), "utf8").split("\n").findIndex((one, index) => one !== original.split("\n")[index]) + 1;
      if (given?.probe !== undefined) return { passed: true, ms: 100_000, tops: {}, reading };
      runs.push({ names: given?.names, brokenLine, limitMs });
      return brokenLine === 0 ? { passed: true, ms: given?.names?.includes("second") ? 20_000 : 1_000 } : { passed: false, ms: limitMs };
    };
    const report = await mutationReport(dir, adding({ [file]: original }), [], { run, now: () => 0, reach: { tests: () => [NAMED_TEST], downstream: () => [], damage: () => 0 }, machine: { memoryBytes: 64 * 1024 ** 3, cores: 64 } });
    assert.ok(report.ran);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: report.planted, survivors: [], notRun: [] });
    const planted = runs.filter(({ brokenLine }) => brokenLine > 0);
    assert.deepEqual(planted.map(({ names, brokenLine, limitMs }) => ({ names, brokenLine, limitMs })), [
      { names: ["first"], brokenLine: 1, limitMs: 20_000 },
      { names: ["second"], brokenLine: 2, limitMs: 65_000 },
    ]);
    assert.deepEqual(runs.filter(({ brokenLine }) => brokenLine === 0).map(({ names }) => names), [["first"], ["second"]]);
  } finally {
    await removeTemp(dir);
  }
});

const TOUCHED_SOURCE = "packages/halfred/src/lines.mjs";
const TOUCHED_LINES = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;", "export const less = (a, b) => a < b;"];
const TOUCHED_TEST = "packages/halfred/src/touched.test.mjs";
const TOUCHED_HEAD = ["import { test } from \"node:test\";", "import { same } from \"./lines.mjs\";"];
const TOUCHED_KEEPS = "test(\"keeps\", () => { same(1, 1); });";
const touchedText = (...some: string[]): string => [...TOUCHED_HEAD, ...some].join("\n") + "\n";

const TOUCHED_BEHAVES: Record<string, { catches: number[]; reads: number[] }> = {
  "old:edited": { catches: [1, 2], reads: [1, 2] },
  "new:edited": { catches: [], reads: [1, 2] },
  "new:added": { catches: [], reads: [1] },
  keeps: { catches: [2], reads: [1, 2, 3] },
};

interface TouchedRun {
  readonly tests: readonly string[];
  readonly names: readonly string[] | undefined;
  readonly brokenLine: number;
}

function touchedRun(runs: TouchedRun[], behaves = TOUCHED_BEHAVES): TestRun {
  return async (root, tests, _limit, _env, given) => {
    const brokenLine = readFileSync(join(root, TOUCHED_SOURCE), "utf8").split("\n").findIndex((one, index) => one !== (TOUCHED_LINES.join("\n") + "\n").split("\n")[index]) + 1;
    runs.push({ tests: [...tests], names: given?.names === undefined ? undefined : [...given.names].sort(), brokenLine });
    const passing: string[] = [];
    const failing: string[] = [];
    const tops: Record<string, string> = {};
    const reading: Record<string, { loose: string[]; tops: Record<string, string[]>; seen: string[] }> = {};
    for (const file of tests) {
      const old = file.includes(".mutation-old.");
      const titles = [...readFileSync(join(root, file), "utf8").matchAll(/^test\((["`])(.*?)\1/gm)].map((one) => one[2]!);
      for (const title of titles.filter((one) => given?.names === undefined || given.names.includes(one))) {
        const how = behaves[`${old ? "old" : "new"}:${title}`] ?? behaves[title] ?? { catches: [], reads: [1, 2] };
        const name = `${file}:4:1 ${title}`;
        (how.catches.includes(brokenLine) ? failing : passing).push(name);
        tops[name] = title;
        (reading[file] ??= { loose: [], tops: {}, seen: [TOUCHED_SOURCE] }).tops[title] = how.reads.map((line) => `${TOUCHED_SOURCE}:${line}`);
      }
    }
    return { passed: failing.length === 0, ms: 1, passing, failing, tops, ...(given?.probe === undefined ? {} : { reading }) };
  };
}

function touchedCheckout(before: string): { dir: string; git: (...args: string[]) => string; from: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-touched-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, HALF_RED);
  write(dir, { [TOUCHED_SOURCE]: TOUCHED_LINES.join("\n") + "\n", [TOUCHED_TEST]: before });
  git("add", ".");
  git("commit", "-qm", "base");
  return { dir, git, from: git("rev-parse", "HEAD").trim() };
}

const wholeBroken = (runs: readonly TouchedRun[]): TouchedRun[] => runs.filter(({ names, brokenLine }) => names === undefined && brokenLine > 0);
const confirming = (brokenLine: number): TouchedRun => ({ tests: [TOUCHED_TEST], names: undefined, brokenLine });

const touchedReach = { tests: () => [], downstream: () => [], damage: () => 0, sources: () => [TOUCHED_SOURCE] };

async function touchedReport(checkout: ReturnType<typeof touchedCheckout>, after: string, run: TestRun) {
  write(checkout.dir, { [TOUCHED_TEST]: after });
  checkout.git("commit", "-qam", "edit the test");
  const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach });
  assert.ok(report.ran);
  return report;
}

test("20.45 · an edited test file whose old version keeps every statement but its tests is run, old and new, with nothing broken and with each break, naming only the tests whose text the other version does not hold; a break none of those ran, in a file their coverage saw, is planted in no run; and a break the old catches and the new misses is a weakening only once the new version's other tests, run unbroken then with the break, miss it too, and then one run of the whole new version with the break, made for no other break", async () => {
  const before = touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 1); });");
  const checkout = touchedCheckout(before);
  try {
    const runs: TouchedRun[] = [];
    const report = await touchedReport(checkout, touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 2); });", "test(\"added\", () => { same(2, 2); });"), touchedRun(runs));
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ line, titles }) => ({ line, titles })), why })), [
      { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [{ line: 1, titles: ["edited"] }], why: undefined },
    ]);
    const old = ".mutation-old.";
    assert.deepEqual(wholeBroken(runs), [confirming(1)]);
    const narrowed = runs.filter(({ names, brokenLine }) => names !== undefined || brokenLine === 0);
    const touched = narrowed.filter(({ names }) => !names?.includes("keeps"));
    assert.ok(touched.length > 0);
    assert.ok(touched.every(({ names }) => names !== undefined), "every run of the edited file names its tests");
    assert.ok(runs.filter(({ tests }) => tests.some((one) => one.includes(old))).every(({ names }) => names?.includes("edited") === true && !names.includes("keeps")));
    assert.ok(narrowed.filter(({ tests, names }) => tests.includes(TOUCHED_TEST) && !names?.includes("keeps")).every(({ names }) => names?.includes("edited") === true && names.includes("added")));
    const others = runs.filter(({ names }) => names?.includes("keeps"));
    assert.ok(others.every(({ tests, names }) => tests.length === 1 && tests[0] === TOUCHED_TEST && names!.length === 1));
    assert.equal(others[0]?.brokenLine, 0, "the new version's other tests run with nothing broken first");
    assert.deepEqual([...new Set(others.map(({ brokenLine }) => brokenLine))].sort(), [0, 1, 2]);
    assert.deepEqual(runs.filter(({ brokenLine }) => brokenLine === 3), [], "a break no touched test ran is planted in no run");
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.45 · an edited test file that adds beside its tests a statement that is not an import or a declaration, names a test by anything but a plain string, or changes a statement its old version had beside its tests, is not narrowed to its touched tests: its run with nothing broken names no tests", async () => {
  const before = touchedText("const LIMIT = 1;", TOUCHED_KEEPS, "test(\"edited\", () => { same(1, LIMIT); });");
  const edited = "test(\"edited\", () => { same(1, 2); });";
  const variants: Record<string, string> = {
    "a call beside the tests": touchedText("const LIMIT = 1;", "setup();", TOUCHED_KEEPS, edited),
    "a test named by a template": touchedText("const LIMIT = 1;", TOUCHED_KEEPS, edited.replace("\"edited\"", "`edited`")),
    "a statement beside the tests changed": touchedText("const LIMIT = 2;", TOUCHED_KEEPS, edited),
  };
  const checkout = touchedCheckout(before);
  try {
    const control = touchedText("const LIMIT = 1;", TOUCHED_KEEPS, edited, "test(\"added\", () => { same(2, 2); });");
    const named: TouchedRun[] = [];
    await touchedReport(checkout, control, touchedRun(named));
    assert.deepEqual(wholeBroken(named), [confirming(1)]);
    assert.ok(named.length > 0 && named.every(({ names, brokenLine }) => names !== undefined || brokenLine === 1), "the control, adding only a test, names its tests in every run but the one that confirms a weakening");
    assert.ok(named.some(({ tests, brokenLine }) => brokenLine === 0 && tests.some((one) => one.includes("touched"))), "the control's run with nothing broken is among them");
    for (const [what, after] of Object.entries(variants)) {
      const runs: TouchedRun[] = [];
      await touchedReport(checkout, after, touchedRun(runs));
      const unbroken = runs.filter(({ tests, brokenLine }) => brokenLine === 0 && tests.some((one) => one.includes("touched")));
      assert.ok(unbroken.length > 0, what);
      assert.deepEqual(unbroken.map(({ names }) => names), unbroken.map(() => undefined), what);
    }
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.45 · an edited test file whose change only removes a test is run with its old version alone naming the removed test: no run names a test the version it runs does not hold, and its new version is left out of the touched runs", async () => {
  const before = touchedText(TOUCHED_KEEPS, "test(\"removed\", () => { same(1, 1); });");
  const checkout = touchedCheckout(before);
  try {
    const runs: (TouchedRun & { holding: string[][] })[] = [];
    const inner = touchedRun([]);
    const run: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      const holding = tests.map((file) => [...readFileSync(join(root, file), "utf8").matchAll(/^test\((["`])(.*?)\1/gm)].map((one) => one[2]!));
      runs.push({ tests: [...tests], names: given?.names === undefined ? undefined : [...given.names].sort(), brokenLine: 0, holding });
      return outcome;
    };
    await touchedReport(checkout, touchedText(TOUCHED_KEEPS), run);
    assert.deepEqual(runs.filter(({ names, holding }) => holding.some((held) => names?.some((name) => !held.includes(name)) === true)), [], "no run names a test its version does not hold");
    assert.deepEqual(runs.filter(({ tests, names }) => tests.includes(TOUCHED_TEST) && names?.includes("keeps") !== true), [], "the new version is run only to confirm, naming its other tests");
    assert.ok(runs.some(({ tests, names }) => tests.some((one) => one.includes(".mutation-old.")) && names?.includes("removed") === true), "the old version still runs the removed test");
  } finally {
    await removeTemp(checkout.dir);
  }
});

const CONFIRM_BEHAVES: typeof TOUCHED_BEHAVES = {
  "old:edited": { catches: [1, 2], reads: [1, 2, 3] },
  "new:edited": { catches: [], reads: [1, 2, 3] },
  keeps: { catches: [], reads: [1, 2, 3] },
  uncredited: { catches: [1], reads: [] },
  broken: { catches: [0, 1, 2, 3], reads: [1, 2] },
};
const UNCREDITED = "test(\"uncredited\", () => { same(2, 2); });";
const BROKEN = "test(\"broken\", () => { same(3, 3); });";

const judgedEdits = (report: Awaited<ReturnType<typeof touchedReport>>) => report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ line, titles }) => ({ line, titles })), why }));

const UNCREDITED_CASES = {
  "an edited test file run whole": {
    before: touchedText("const LIMIT = 1;", "test(\"edited\", () => { same(1, LIMIT); });", UNCREDITED, BROKEN),
    after: touchedText("const LIMIT = 2;", "test(\"edited\", () => { same(1, 2); });", UNCREDITED, BROKEN),
  },
  "an edited test file narrowed to its touched tests": {
    before: touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 1); });", UNCREDITED, BROKEN),
    after: touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 2); });", UNCREDITED, BROKEN),
  },
};

for (const [what, { before, after }] of Object.entries(UNCREDITED_CASES)) {
  test(`20.59 · in ${what}, a break its old version catches that only a test of the new one not credited with its line catches is no weakening, while one the whole new version misses is, though a test that fails with nothing broken fails with it too`, async () => {
    const checkout = touchedCheckout(before);
    try {
      const runs: TouchedRun[] = [];
      const report = await touchedReport(checkout, after, touchedRun(runs, CONFIRM_BEHAVES));
      assert.deepEqual(judgedEdits(report), [
        { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [{ line: 2, titles: ["edited"] }], why: undefined },
      ]);
      assert.deepEqual(wholeBroken(runs), [confirming(1), confirming(2)]);
    } finally {
      await removeTemp(checkout.dir);
    }
  });
}

test("20.59 · where the new version of an edited test file holds tests and none passed with nothing broken, a break its old version catches is not run, saying so, never weakened, while a new version holding no test at all is a weakening", async () => {
  const behaves: typeof TOUCHED_BEHAVES = { "old:removed": { catches: [1, 2, 3], reads: [1, 2, 3] }, keeps: { catches: [0, 1, 2, 3], reads: [1, 2, 3] } };
  const checkout = touchedCheckout(touchedText(TOUCHED_KEEPS, "test(\"removed\", () => { same(1, 1); });"));
  try {
    const unjudged = await touchedReport(checkout, touchedText(TOUCHED_KEEPS), touchedRun([], behaves));
    assert.deepEqual(judgedEdits(unjudged), [
      { test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "its new version fails with nothing broken" },
    ]);
    assert.ok(mutationText(unjudged).includes(`edited test  ${TOUCHED_TEST}: not judged: its new version fails with nothing broken`), mutationText(unjudged));
    const emptied = await touchedReport(checkout, touchedText(), touchedRun([], behaves));
    assert.deepEqual(judgedEdits(emptied), [
      { test: TOUCHED_TEST, planted: 3, caught: 3, notRun: 0, weakened: [1, 2, 3].map((line) => ({ line, titles: ["removed"] })), why: undefined },
    ]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.59 · a run of the whole new version that times out within the report's time leaves the break caught and not weakened; one the report's own deadline cuts off leaves the break not run, neither caught nor weakened; and with the report's time out before it, it is not made and the break is not run, never weakened", async () => {
  const { before, after } = UNCREDITED_CASES["an edited test file run whole"];
  const checkout = touchedCheckout(before);
  try {
    const inner = touchedRun([], CONFIRM_BEHAVES);
    const hanging: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      const planted = readFileSync(join(root, TOUCHED_SOURCE), "utf8") !== TOUCHED_LINES.join("\n") + "\n";
      return planted && given?.names === undefined ? { passed: false, ms: limit, timedOut: true } : outcome;
    };
    assert.deepEqual(judgedEdits(await touchedReport(checkout, after, hanging)), [
      { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [], why: undefined },
    ]);
    let clock = 0;
    const timedReport = async (run: TestRun) => {
      clock = 0;
      const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach, budgetMs: 5_000, now: () => clock });
      assert.ok(report.ran);
      return report;
    };
    const notRunForTime = [{ test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "the report's time ran out first" }];
    const cut: TouchedRun[] = [];
    const cutting = touchedRun(cut, CONFIRM_BEHAVES);
    const deadline: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await cutting(root, tests, limit, env, given);
      if (cut.at(-1)!.brokenLine === 0 || given?.names !== undefined) return outcome;
      clock = 10_000;
      return { passed: false, ms: limit, timedOut: true };
    };
    assert.deepEqual(judgedEdits(await timedReport(deadline)), notRunForTime);
    assert.deepEqual(wholeBroken(cut), [confirming(1)]);
    const runs: TouchedRun[] = [];
    const timed = touchedRun(runs, CONFIRM_BEHAVES);
    const late: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await timed(root, tests, limit, env, given);
      if (runs.at(-1)!.brokenLine > 0) clock = 10_000;
      return outcome;
    };
    assert.deepEqual(judgedEdits(await timedReport(late)), notRunForTime);
    assert.deepEqual(wholeBroken(runs), []);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.59 · where the new version of an edited test file holds tests and none passed with nothing broken, and the report's time runs out before its last break, why holds both reasons, each once, in the order met", async () => {
  const behaves: typeof TOUCHED_BEHAVES = { "old:removed": { catches: [1, 2, 3], reads: [1, 2, 3] }, keeps: { catches: [0, 1, 2, 3], reads: [1, 2, 3] } };
  const checkout = touchedCheckout(touchedText(TOUCHED_KEEPS, "test(\"removed\", () => { same(1, 1); });"));
  try {
    let clock = 0;
    const runs: TouchedRun[] = [];
    const inner = touchedRun(runs, behaves);
    const run: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      if (runs.at(-1)!.brokenLine === 2) clock = 10_000;
      return outcome;
    };
    writeFileSync(join(checkout.dir, TOUCHED_TEST), touchedText(TOUCHED_KEEPS));
    checkout.git("commit", "-qam", "remove a test");
    const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach, budgetMs: 5_000, now: () => clock });
    assert.ok(report.ran);
    assert.deepEqual(runs.filter(({ brokenLine }) => brokenLine === 3), [], "the last break is left unrun by the deadline");
    assert.deepEqual(judgedEdits(report), [
      { test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "its new version fails with nothing broken; the report's time ran out first" },
    ]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

const TOUCHED_OLD = "packages/halfred/src/touched.mutation-old.test.mjs";
const TOUCHED_UNBROKEN = TOUCHED_LINES.join("\n") + "\n";

function replantedRun(runs: TouchedRun[], first: typeof TOUCHED_BEHAVES, again: typeof TOUCHED_BEHAVES): TestRun {
  const opening = touchedRun(runs, first);
  const repeating = touchedRun(runs, again);
  const planted = new Set<string>();
  return (root, tests, limit, env, given) => {
    const source = readFileSync(join(root, TOUCHED_SOURCE), "utf8");
    const old = tests.includes(TOUCHED_OLD) && source !== TOUCHED_UNBROKEN;
    const repeat = old && planted.has(source);
    if (old) planted.add(source);
    return (repeat ? repeating : opening)(root, tests, limit, env, given);
  };
}

const plantedAt = (runs: readonly TouchedRun[], line: number) => runs.filter(({ brokenLine }) => brokenLine === line).map(({ tests, names }) => ({ tests, names }));

test("20.67 · an old test that fails when a break is first planted and passes when it is planted again neither catches it nor is weakened by it, and no run of the new version is made to confirm it, while one that fails both times still is weakened; the second run runs the old version alone, naming the first run's tests, and only where the old version fails and the new passes", async () => {
  const checkout = touchedCheckout(touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 1); });"));
  try {
    const reads = [1, 2, 3];
    const first: typeof TOUCHED_BEHAVES = { "old:edited": { catches: [1, 2, 3], reads }, "new:edited": { catches: [3], reads }, keeps: { catches: [], reads } };
    const runs: TouchedRun[] = [];
    const report = await touchedReport(checkout, touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 2); });"), replantedRun(runs, first, { ...first, "old:edited": { catches: [2, 3], reads } }));
    assert.deepEqual(judgedEdits(report), [
      { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [{ line: 2, titles: ["edited"] }], why: undefined },
    ]);
    const both = { tests: [TOUCHED_OLD, TOUCHED_TEST], names: ["edited"] };
    const oldAlone = { tests: [TOUCHED_OLD], names: ["edited"] };
    assert.deepEqual(plantedAt(runs, 1), [both, oldAlone]);
    assert.deepEqual(plantedAt(runs, 2), [both, oldAlone, { tests: [TOUCHED_TEST], names: ["keeps"] }, { tests: [TOUCHED_TEST], names: undefined }]);
    assert.deepEqual(plantedAt(runs, 3), [both]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.67 · of the old tests run with a break, a weakening names only the one that failed both times, not one that passes when the break is planted again or one that fails only then; a break no old test fails on twice is neither caught nor weakened, on a line run as its file loads too", async () => {
  const titles = ["flaky", "steady", "late", "elsewhere"];
  const holding = titles.map((title) => `test("${title}", () => { same(1, LIMIT); });`);
  const checkout = touchedCheckout(touchedText("const LIMIT = 1;", ...holding));
  try {
    const reads = [1, 2, 3];
    const passes = { catches: [], reads };
    const behaves: typeof TOUCHED_BEHAVES = { flaky: passes, steady: passes, late: passes, elsewhere: { catches: [], reads: [] } };
    const runs: TouchedRun[] = [];
    const inner = replantedRun(
      runs,
      { ...behaves, "old:flaky": { catches: [1, 2], reads }, "old:steady": { catches: [1], reads } },
      { ...behaves, "old:steady": { catches: [1], reads }, "old:late": { catches: [1, 2], reads } },
    );
    const lineTwoAtLoad: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      const reading = Object.entries(outcome.reading ?? {}).map(([file, read]) => [file, { ...read, loose: [`${TOUCHED_SOURCE}:2`] }] as const);
      return outcome.reading === undefined ? outcome : { ...outcome, reading: Object.fromEntries(reading) };
    };
    const report = await touchedReport(checkout, touchedText("const LIMIT = 2;", ...holding), lineTwoAtLoad);
    assert.deepEqual(judgedEdits(report), [
      { test: TOUCHED_TEST, planted: 3, caught: 1, notRun: 0, weakened: [{ line: 1, titles: ["steady"] }], why: undefined },
    ]);
    const names = ["flaky", "late", "steady"];
    assert.deepEqual(plantedAt(runs, 1), [{ tests: [TOUCHED_OLD, TOUCHED_TEST], names }, { tests: [TOUCHED_OLD], names }, { tests: [TOUCHED_TEST], names: undefined }]);
    assert.deepEqual(plantedAt(runs, 2), [{ tests: [TOUCHED_OLD, TOUCHED_TEST], names: undefined }, { tests: [TOUCHED_OLD], names: undefined }]);
    assert.deepEqual(plantedAt(runs, 3), [{ tests: [TOUCHED_OLD, TOUCHED_TEST], names }]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.67 · the second run of the old version, limited as the first is, leaves a break caught and not weakened when it times out within the report's time, and not run when it cannot name its tests or the report's time runs out during it; with the report's time out before it, it is not made and the break is not run", async () => {
  const { before, after } = UNCREDITED_CASES["an edited test file run whole"];
  const checkout = touchedCheckout(before);
  try {
    let clock = 0;
    const judgedWith = async (second: (limit: number) => Awaited<ReturnType<TestRun>>, firstTakes = 0) => {
      clock = 0;
      const planted: { alone: boolean; limit: number }[] = [];
      const inner = touchedRun([], CONFIRM_BEHAVES);
      const run: TestRun = async (root, tests, limit, env, given) => {
        const outcome = await inner(root, tests, limit, env, given);
        if (!tests.includes(TOUCHED_OLD) || readFileSync(join(root, TOUCHED_SOURCE), "utf8") === TOUCHED_UNBROKEN) return outcome;
        const alone = tests.length === 1;
        planted.push({ alone, limit });
        if (alone) return second(limit);
        clock += firstTakes;
        return outcome;
      };
      const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach, budgetMs: 60_000, now: () => clock });
      assert.ok(report.ran);
      return { judged: judgedEdits(report)!, planted };
    };
    write(checkout.dir, { [TOUCHED_TEST]: after });
    checkout.git("commit", "-qam", "edit the test");

    const hung = await judgedWith((limit) => ({ passed: false, ms: limit, timedOut: true }));
    assert.deepEqual(hung.judged, [{ test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [], why: undefined }]);
    const limit = hung.planted[0]!.limit;
    assert.deepEqual(hung.planted, [false, true, false, true, false].map((alone) => ({ alone, limit })));

    const notRunForTime = [{ test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "the report's time ran out first" }];
    const cut = await judgedWith((ms) => {
      clock = 2 * 60_000;
      return { passed: false, ms, timedOut: true };
    });
    assert.deepEqual(cut.judged, notRunForTime);
    assert.deepEqual(cut.planted.map(({ alone }) => alone), [false, true]);

    const late = await judgedWith(() => assert.fail("a second run was made with the report's time out"), 2 * 60_000);
    assert.deepEqual(late.judged, notRunForTime);
    assert.deepEqual(late.planted.map(({ alone }) => alone), [false]);

    const unnamed = await judgedWith(() => ({ passed: true, ms: 1 }));
    assert.deepEqual(unnamed.judged.map(({ planted, caught, notRun, weakened }) => ({ planted, caught, notRun, weakened })), [{ planted: 3, caught: 0, notRun: 2, weakened: [] }]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

const HOT = "packages/hot/src/over.mjs";
const HOT_TEST = "packages/hot/src/over.test.mjs";
const HOT_EARLIER = ["first", "second", "third", "fourth", "fifth"];
const HOT_FILES: Record<string, string> = {
  "packages/hot/package.json": JSON.stringify({ name: "@t/hot", type: "module" }),
  [HOT]: "export const over = (n) => n > 10;\n",
  [HOT_TEST]: [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { over } from \"./over.mjs\";",
    ...HOT_EARLIER.map((title) => `test("${title}", () => { for (let n = 0; n < 1_000_000; n++) over(n); });`),
    "test(\"last\", () => { assert.equal(over(11), true); assert.equal(over(10), false); });",
  ].join("\n") + "\n",
};

test("20.58 · a line a top-level test runs credits that test however many times earlier tests of its file ran it: after five tests run a line a million times each, the real test run credits all six that run it, so its break is caught by the sixth, the only one that checks it", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-hot-line-"));
  try {
    write(dir, HOT_FILES);
    const credited: string[][] = [];
    const run: TestRun = async (root, tests, limitMs, env, options) => {
      const result = await runTests(root, tests, limitMs, env, options);
      const reading = result.reading?.[HOT_TEST];
      if (reading !== undefined) credited.push(Object.keys(reading.tops).filter((top) => reading.tops[top]!.includes(`${HOT}:1`)));
      return result;
    };
    const report = await mutationReport(dir, adding({ [HOT]: HOT_FILES[HOT]! }), [], { run });
    assert.ok(report.ran);
    assert.deepEqual(credited, [[...HOT_EARLIER, "last"]]);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const HEAVY_LOCK = new URL("../../heavy-lock.mjs", import.meta.url).href;

async function heldSlots(): Promise<{ root: string; env: NodeJS.ProcessEnv; freeOne(): void; close(): Promise<void> }> {
  const base = mkdtempSync(join(tmpdir(), "qa-held-slots-"));
  const home = join(base, "home");
  const root = join(base, "root");
  mkdirSync(home);
  mkdirSync(root);
  const env: NodeJS.ProcessEnv = { ...process.env, STORYTREE_HOME: home };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", [
    `import { acquireHeavyLock } from ${JSON.stringify(HEAVY_LOCK)};`,
    "const take = () => acquireHeavyLock({ root: process.cwd(), what: 'slot-holder', scope: 'files', env: { ...process.env }, log: () => {} });",
    "const first = await take();",
    "await take();",
    "process.stdin.once('data', () => first());",
    "console.log('holding');",
    "setInterval(() => {}, 1000);",
  ].join("\n")], { cwd: base, env, stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  holder.stdout.on("data", (chunk) => { output += chunk; });
  holder.stderr.on("data", (chunk) => { output += chunk; });
  const done = new Promise<void>((resolve) => holder.once("close", () => resolve()));
  const close = async (): Promise<void> => {
    holder.kill("SIGKILL");
    await done;
    await removeTemp(base);
  };
  try {
    await waitUntil(() => output.includes("holding"), 20_000, `the separate holder to take both light slots: ${output}`);
  } catch (error) {
    await close();
    throw error;
  }
  return { root, env, freeOne: () => { holder.stdin.write("free\n"); }, close };
}

async function waitingRun(t: TestContext, slots: { root: string; env: NodeJS.ProcessEnv }, tests: string[], limitMs: number): Promise<{ running: ReturnType<TestRun>; waits: number[]; settled(): boolean; lockLimit: number }> {
  const { WAIT_LIMIT_MS } = await import(HEAVY_LOCK) as { WAIT_LIMIT_MS: number };
  const said = t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const waits: number[] = [];
  let settled = false;
  const running = runTests(slots.root, tests, limitMs, slots.env, { waited: (ms: number) => { waits.push(ms); } });
  const settle = (): void => { settled = true; };
  running.then(settle, settle);
  await waitUntil(() => said.mock.calls.some((call) => String(call.arguments[0]).includes("waiting for a light slot")), 20_000, "the run to start waiting for a light slot");
  return { running, waits, settled: () => settled, lockLimit: WAIT_LIMIT_MS };
}

test("20.57 · a run begun while both light slots are held is still waiting just short of the lock's wait limit, far past its own time limit, then passes once one frees, its measured time counting none of the wait, and reports that whole wait", { timeout: 60_000 }, async (t) => {
  const slots = await heldSlots();
  try {
    write(slots.root, { "quick.test.mjs": "import { test } from \"node:test\";\ntest(\"quick\", () => {});\n" });
    const run = await waitingRun(t, slots, ["quick.test.mjs"], 20_000);
    t.mock.timers.tick(run.lockLimit - 1);
    await quietFor(run.settled, 1_500, "the run settling with both light slots still held");
    slots.freeOne();
    const result = await run.running;
    assert.deepEqual({ passed: result.passed, timedOut: result.timedOut, passing: result.passing, ms: result.ms }, { passed: true, timedOut: undefined, passing: ["quick.test.mjs:2:1 quick"], ms: 0 }, result.output);
    assert.deepEqual(run.waits, [run.lockLimit - 1]);
  } finally {
    await slots.close();
  }
});

test("20.57 · a run still waiting for its slot when the lock's wait limit passes rejects with the lock's give-up and reports that whole wait", { timeout: 60_000 }, async (t) => {
  const slots = await heldSlots();
  try {
    const run = await waitingRun(t, slots, ["never.test.mjs"], 20_000);
    t.mock.timers.tick(run.lockLimit + 5_000);
    await assert.rejects(run.running, { message: "gave up after 60 min waiting for a light slot of the heavy-run lock: its queue had not moved in that time" });
    assert.deepEqual(run.waits, [run.lockLimit + 5_000]);
  } finally {
    await slots.close();
  }
});

test("20.57 · a report whose runs wait for slots past its deadline, or past its own budget, still judges every break, carries the total wait and says it in its text", async () => {
  for (const [named, limits] of [["deadline", { deadline: 3 * MINUTE }], ["budget", { budgetMs: 3 * MINUTE }]] as const) {
    const dir = mkdtempSync(join(tmpdir(), `qa-slot-wait-${named}-`));
    try {
      write(dir, PACKAGE);
      let clock = 0;
      let calls = 0;
      const run: TestRun = async (root, tests, limitMs, env, given) => {
        const { waited, ...rest } = given ?? {};
        calls++;
        clock += 10 * MINUTE;
        waited?.(10 * MINUTE);
        return runTests(root, tests, limitMs, env, rest);
      };
      const report = await mutationReport(dir, adding(PACKAGE), [], { run, now: () => clock, ...limits });
      assert.ok(report.ran);
      assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, {
        planted: 5,
        caught: 2,
        survivors: ["packages/demo/src/grade.mjs:2", "packages/demo/src/loud.mjs:2"],
        notRun: ["packages/demo/src/broken.mjs:1"],
      }, named);
      assert.match(report.notRun[0]!.why, /fail with nothing broken/);
      assert.equal(report.waitedMs, calls * 10 * MINUTE, named);
      assert.ok(mutationText(report).includes(`waited ${calls * 10} min for a light slot`), mutationText(report));
    } finally {
      await removeTemp(dir);
    }
  }
});

test("20.57 · a report says a wait under a minute in seconds and a longer one in minutes, rounded, on a change with breaks or with only edited tests, and says nothing of a wait under a second", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-slot-wait-words-"));
  try {
    write(dir, PACKAGE);
    for (const [ms, carried, said] of [[999, undefined, undefined], [1_000, 1_000, "1 s"], [20_600, 20_600, "21 s"], [100_000, 100_000, "2 min"]] as const) {
      let calls = 0;
      const run: TestRun = async (_root, _tests, _limitMs, _env, given) => {
        if (calls++ === 0) given?.waited?.(ms);
        return { passed: true, ms: 1 };
      };
      const report = await mutationReport(dir, adding(PACKAGE), [], { run });
      assert.ok(report.ran);
      assert.equal(report.waitedMs, carried, `${ms} ms`);
      assert.equal(/waited (\d+ \w+) for a light slot/.exec(mutationText(report))?.[1], said, mutationText(report));
      if (said === undefined) assert.doesNotMatch(mutationText(report), /light slot/);
    }
    const edited = mutationText({ ran: true, planted: 0, caught: 0, survivors: [], notRun: [], candidates: 0, edited: [{ test: "a.test.mjs", at: 1, planted: 1, caught: 1, weakened: [], notRun: 0 }], ms: 1_000, waitedMs: 120_000 });
    assert.ok(edited.includes("waited 2 min for a light slot"), edited);
  } finally {
    await removeTemp(dir);
  }
});

test("20.57 · a test brief whose first mutation report waits for a slot past the brief's deadline still judges the next report's breaks, and only the report that waited says so", async () => {
  const own = checkout();
  const other = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      let clock = 0;
      let calls = 0;
      const run: TestRun = async (_root, _tests, _limitMs, _env, given) => {
        if (calls++ === 0) {
          clock += 30 * MINUTE;
          given?.waited?.(30 * MINUTE);
        }
        return { passed: true, ms: 1 };
      };
      const shown = await codeReview.briefWithReports(storytree, brief, own, { run, now: () => clock, deadline: 3 * MINUTE });
      const reports = [shown.mutation!, shown.outside![0]!.report].map((report) => {
        assert.ok(report.ran);
        return { planted: report.planted, survivors: report.survivors.length, notRun: report.notRun, waitedMs: report.waitedMs };
      });
      assert.deepEqual(reports, [
        { planted: 5, survivors: 5, notRun: [], waitedMs: 30 * MINUTE },
        { planted: 5, survivors: 5, notRun: [], waitedMs: undefined },
      ]);
      assert.equal(shown.text.split("for a light slot").length - 1, 1, shown.text);
      assert.ok(shown.text.includes("waited 30 min for a light slot"), shown.text);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.57 · a test brief's mutation report that gives up waiting for a slot is not run, its reason giving the refusal and the total it waited", async () => {
  const own = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own));
      const gaveUp = "gave up after 60 min waiting for a light slot of the heavy-run lock: its queue had not moved in that time";
      let clock = 0;
      let calls = 0;
      const run: TestRun = async (_root, _tests, _limitMs, _env, given) => {
        const wait = (calls++ === 0 ? 20 : 60) * MINUTE;
        clock += wait;
        given?.waited?.(wait);
        if (calls > 1) throw new Error(gaveUp);
        return { passed: true, ms: 1 };
      };
      const shown = await codeReview.briefWithReports(storytree, brief, own, { run, now: () => clock });
      const mutation = shown.mutation!;
      assert.ok(!mutation.ran, JSON.stringify(mutation));
      assert.ok(mutation.reason.includes(gaveUp), mutation.reason);
      assert.ok(mutation.reason.includes("waited 80 min for a light slot"), mutation.reason);
      assert.ok(shown.text.includes(mutationText(mutation)), shown.text);
    });
  } finally {
    await removeTemp(own);
  }
});
