import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, runTests, type TestRun } from "../index.js";
import { adding, write } from "./testing/mutation-fixtures.js";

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
