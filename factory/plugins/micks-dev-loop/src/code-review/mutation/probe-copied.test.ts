import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport } from "../index.js";
import { write, TSX } from "./testing/mutation-fixtures.js";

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
