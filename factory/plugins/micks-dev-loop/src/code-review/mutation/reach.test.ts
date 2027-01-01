import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, mutationText, readReach, runTests, type TestRun } from "../index.js";
import { adding, write, browserTest, BROWSER_TEST, PACKAGE, INFRA, FACTORY, SPAWNED, REPORTED, BROWSER_NEIGHBOURS } from "./testing/mutation-fixtures.js";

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

test("20.2 · a surviving break's damage counts the production file depending on its file alone, not the shared suite file, fixture and tests/ helper that depend on it too", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-damage-"));
  try {
    const size = { "packages/demo/src/size.mjs": "export const big = (n) => n > 10;\n" };
    write(dir, {
      ...size,
      "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
      "packages/demo/src/label.mjs": "import { big } from \"./size.mjs\";\nexport const label = big;\n",
      "packages/demo/src/store/behaviour-suite-writes.mjs": "import { big } from \"../size.mjs\";\nexport const writes = big;\n",
      "packages/demo/fixtures/rows.mjs": "import { big } from \"../src/size.mjs\";\nexport const rows = big;\n",
      "packages/demo/tests/helper.mjs": "import { big } from \"../src/size.mjs\";\nexport const help = big;\n",
      "packages/demo/src/size.test.mjs": "import { test } from \"node:test\";\nimport { big } from \"./size.mjs\";\ntest(\"1.1 · sizes\", () => { big(11); });\n",
    });
    const report = await mutationReport(dir, adding(size));
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.survivors.map(({ file, damage, untried }) => ({ file, damage, untried })), [{ file: "packages/demo/src/size.mjs", damage: 1, untried: undefined }], JSON.stringify(report));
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

test("20.77 · a *.browser.test.ts file that starts a process is not one of the tests a file no test imports is measured against, and a node test beside it starting one is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-browser-neighbours-"));
  try {
    write(dir, BROWSER_NEIGHBOURS);
    const reach = readReach(dir, ["packages/tool"]);
    assert.deepEqual(reach.candidates!("packages/tool/src/cli.mjs"), ["packages/tool/src/cli.test.mjs"]);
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

test("20.77 · the mutation report runs no *.browser.test.ts file: a break that only browser tests reach is not run, saying so, never a survivor, and one a node test reaches is still judged by it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-browser-reach-"));
  try {
    const shown = "packages/demo/src/shown.mjs";
    const both = "packages/demo/src/both.mjs";
    const files = {
      "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module", exports: { "./both": "./src/both.mjs" } }),
      "packages/report/package.json": JSON.stringify({ name: "@t/report", type: "module", dependencies: { "@t/demo": "workspace:*" } }),
      [shown]: "export const shown = (n) => n > 10;\n",
      "packages/demo/src/shown.browser.test.ts": browserTest("./shown.mjs", "shown", ["shown(20)"]),
      [both]: "export const both = (n) => n > 10;\n",
      "packages/demo/src/both.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { both } from \"./both.mjs\";\ntest(\"answers\", () => { assert.equal(typeof both(1), \"boolean\"); });\n",
      "packages/demo/src/both.browser.test.ts": browserTest("./both.mjs", "both", ["both(20)"]),
      "packages/report/src/line.browser.test.ts": browserTest("@t/demo/both", "both", ["both(20)"]),
      "packages/demo/src/lone.mjs": "export const lone = (n) => n > 10;\n",
    };
    write(dir, files);
    const ran: string[] = [];
    const report = await mutationReport(dir, adding(files), [], { run: (root, tests, ...rest) => { ran.push(...tests); return runTests(root, tests, ...rest); } });
    assert.ok(report.ran);
    const of = <Row extends { file: string }>(rows: readonly Row[]) => rows.filter(({ file }) => file === shown || file === both);
    assert.deepEqual(ran.filter((file) => BROWSER_TEST.test(file)), []);
    assert.deepEqual([...new Set(of(report.survivors).map(({ file }) => file))], [both]);
    assert.deepEqual([...new Set(of(report.notRun).map(({ file }) => file))], [shown]);
    assert.match(of(report.notRun)[0]!.why, /browser test/i);
  } finally {
    await removeTemp(dir);
  }
});

test("20.77 · the mutation report does not judge an edited *.browser.test.ts file, saying so, and runs neither of its versions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-browser-edited-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const file = "packages/demo/src/grade.browser.test.ts";
    git("init", "-q");
    write(dir, {
      "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
      "packages/demo/src/grade.mjs": "export const big = (n) => n > 10;\n",
      [file]: browserTest("./grade.mjs", "big", ["big(11)", "!big(5)"]),
    });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, { [file]: browserTest("./grade.mjs", "big", ["big(11)"]) });
    git("commit", "-qam", "drop a check");
    const ran: string[] = [];
    const report = await mutationReport(dir, git("diff", from, "HEAD"), [], { from, run: (root, tests, ...rest) => { ran.push(...tests); return runTests(root, tests, ...rest); } });
    assert.ok(report.ran);
    assert.deepEqual(ran.filter((one) => BROWSER_TEST.test(one)), []);
    assert.deepEqual(report.edited?.map(({ test, caught, weakened }) => ({ test, caught, weakened: weakened.length })), [{ test: file, caught: 0, weakened: 0 }]);
    assert.match(report.edited![0]!.why!, /browser test/i);
    assert.ok(mutationText(report).includes(`edited test  ${file}: not judged: `), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.77 · the mutation report does not judge a node test file some of whose tests moved into an added *.browser.test.ts file: nothing in it is weakened, saying so, and no browser test runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-browser-moved-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const file = "packages/demo/src/grade.test.mjs";
    const moved = "1.2 · small is not big";
    const head = ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";", "import { big } from \"./grade.mjs\";"];
    const stays = "test(\"1.1 · big is big\", () => { assert.equal(big(11), true); });";
    git("init", "-q");
    write(dir, {
      "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
      "packages/demo/src/grade.mjs": "export const big = (n) => n > 10;\n",
      [file]: [...head, stays, `test(${JSON.stringify(moved)}, () => { assert.equal(big(5), false); });`].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      [file]: [...head, stays].join("\n") + "\n",
      "packages/demo/src/grade-small.browser.test.ts": browserTest("./grade.mjs", "big", ["!big(5)"], moved),
    });
    git("add", ".");
    git("commit", "-qm", "move the small test onto the browser runner");
    const ran: string[] = [];
    const report = await mutationReport(dir, git("diff", from, "HEAD"), [], { from, run: (root, tests, ...rest) => { ran.push(...tests); return runTests(root, tests, ...rest); } });
    assert.ok(report.ran);
    assert.deepEqual(ran.filter((one) => BROWSER_TEST.test(one)), []);
    assert.deepEqual(report.edited?.map(({ test, caught, weakened }) => ({ test, caught, weakened: weakened.length })), [{ test: file, caught: 0, weakened: 0 }]);
    assert.match(report.edited![0]!.why!, /browser test/i);
    assert.ok(mutationText(report).includes(`edited test  ${file}: not judged: `), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.77 · the mutation report does not choose a *.browser.test.ts file downstream for running a command the changed file declares: the node test running it is the one chosen and catches the break, and no browser test runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-browser-command-"));
  try {
    const file = "packages/library/src/verbs.mjs";
    const node = "packages/cli/src/command.test.mjs";
    const files = {
      "packages/library/package.json": JSON.stringify({ name: "@t/library", type: "module" }),
      [file]: "export const greet = { command: { family: \"adr\", name: \"greet\" }, act: (n) => n > 10 };\n",
      "packages/library/src/verbs.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { greet } from \"./verbs.mjs\";\ntest(\"answers\", () => { assert.equal(typeof greet.act(1), \"boolean\"); });\n",
      "packages/cli/package.json": JSON.stringify({ name: "@t/cli", type: "module", dependencies: { "@t/library": "workspace:*" } }),
      [node]: "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { greet } from \"../../library/src/verbs.mjs\";\nconst argv = [\"adr\", \"greet\"];\ntest(\"runs the command\", () => { assert.equal(argv.length, 2); assert.equal(greet.act(20), true); });\n",
      "packages/cli/src/command.browser.test.ts": "import { expect, test } from \"@playwright/test\";\nconst argv = [\"adr\", \"greet\"];\ntest(\"1.1 · runs the command\", () => { expect(argv.length).toBe(2); });\n",
    };
    write(dir, files);
    assert.deepEqual(readReach(dir, ["packages/library", "packages/cli"]).downstream(file), [node]);
    const ran: string[] = [];
    const report = await mutationReport(dir, adding({ [file]: files[file]! }), [], { run: (root, tests, ...rest) => { ran.push(...tests); return runTests(root, tests, ...rest); } });
    assert.ok(report.ran);
    assert.deepEqual(ran.filter((one) => BROWSER_TEST.test(one)), []);
    assert.ok(ran.includes(node), ran.join(", "));
    assert.ok(report.planted > 0);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: report.planted, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.77 · a *.browser.test.ts file that a package's coverage map credits to a file is not one of the tests chosen for it: beside a node test it is left out, and a break only it is credited with is not run, saying so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-browser-credited-"));
  try {
    const only = "packages/tool/src/only.mjs";
    const browser = "packages/tool/src/shown.browser.test.ts";
    const files = {
      "packages/tool/package.json": JSON.stringify({ name: "@t/tool", type: "module" }),
      "packages/tool/survey-coverage.json": JSON.stringify({ "src/only.mjs": { 3: 1 }, "src/both.mjs": { 3: 2, 4: 1 } }),
      [only]: "export const only = (n) => n > 10;\n",
      "packages/tool/src/both.mjs": "export const both = (n) => n > 10;\n",
      [browser]: "import { test } from \"@playwright/test\";\ntest(\"3.1 · shows\", () => {});\n",
      "packages/tool/src/other.test.mjs": "import { test } from \"node:test\";\ntest(\"4.1 · other\", () => {});\n",
    };
    write(dir, files);
    const reach = readReach(dir, ["packages/tool"]);
    assert.deepEqual(reach.tests("packages/tool/src/both.mjs"), ["packages/tool/src/other.test.mjs"]);
    assert.deepEqual(reach.tests(only), []);
    assert.deepEqual(reach.browser?.(only), [browser]);
    const report = await mutationReport(dir, adding({ [only]: files[only]! }));
    assert.ok(report.ran);
    assert.deepEqual(report.survivors, []);
    assert.deepEqual(report.notRun.map(({ file }) => file), [only]);
    assert.match(report.notRun[0]!.why, /only a browser test reaches the file/i);
  } finally {
    await removeTemp(dir);
  }
});
