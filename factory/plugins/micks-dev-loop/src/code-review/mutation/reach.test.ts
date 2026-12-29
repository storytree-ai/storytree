import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, readReach, runTests, TEST_CAP, type TestRun } from "../index.js";
import { adding, write, PACKAGE, INFRA, FACTORY } from "./testing/mutation-fixtures.js";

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
