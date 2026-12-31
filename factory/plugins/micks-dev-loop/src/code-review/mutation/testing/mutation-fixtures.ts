import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import type { Library } from "@storytree/library";
import type { DoorWords } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { briefWithReport, MUTATION_SURVIVOR, openLedger, openReviews, qualityTools, recordSurvivors, worktreeChange, type HitRow, type ReviewReturn, type TestRun } from "../../index.js";
import * as codeReview from "../../index.js";
import type { KillRun } from "../../index.js";
import { QUALITY_FAMILIES } from "../../verbs.js";

export function adding(files: Record<string, string>): string {
  return Object.entries(files).map(([file, text]) => {
    const lines = text.replace(/\n$/, "").split("\n");
    return [`diff --git a/${file} b/${file}`, "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n");
  }).join("\n") + "\n";
}

export function write(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

const spawning = (from: string) => `import { execFileSync } from "node:child_process";\nimport { test } from "${from}";\ntest("3.1 · runs", () => { execFileSync(process.execPath, ["--version"]); });\n`;

export const BROWSER_NEIGHBOURS: Record<string, string> = {
  "packages/tool/package.json": JSON.stringify({ name: "@t/tool", type: "module" }),
  "packages/tool/src/cli.mjs": "export const cli = (n) => n > 10;\n",
  "packages/tool/src/shown.browser.test.ts": spawning("@playwright/test"),
  "packages/tool/src/cli.test.mjs": spawning("node:test"),
};

export const SPAWNED: Record<string, string> = {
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

export const REPORTED: Record<string, string> = {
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

export const BROWSER_TEST = /\.browser\.(?:mutation-old\.)?test\.ts$/;

export const browserTest = (imported: string, call: string, checks: readonly string[], title = "1.1 · shows") => [
  "import { expect, test } from \"@playwright/test\";",
  `import { ${call} } from ${JSON.stringify(imported)};`,
  `test(${JSON.stringify(title)}, () => {`,
  ...checks.map((check) => `  expect(${check}).toBe(true);`),
  "});",
].join("\n") + "\n";

export const PACKAGE: Record<string, string> = {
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

export const INFRA: Record<string, string> = {
  "infra/host/host.mjs": "export const healthy = (rows) => rows > 0;\n",
  "infra/host/host.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { healthy } from \"./host.mjs\";\ntest(\"healthy\", () => { assert.equal(healthy(1), true); assert.equal(healthy(0), false); });\n",
  "infra/other/other.mjs": "export const same = (a, b) => a === b;\n",
  "packages/lone/package.json": JSON.stringify({ name: "@t/lone", type: "module" }),
  "packages/lone/src/lone.mjs": "export const lone = (n) => n === 1;\n",
};

export const FACTORY: Record<string, string> = {
  "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
  "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
  "plugins/voice/package.json": JSON.stringify({ name: "voice", private: true, type: "module" }),
  "plugins/voice/src/host.ts": "export const ready = (state: string): boolean => state === \"up\";\n",
  "plugins/voice/src/host.test.ts": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { ready } from \"./host.js\";\ntest(\"4.10 · ready\", () => { assert.equal(ready(\"up\"), true); assert.equal(ready(\"down\"), false); });\n",
};

export const HALF_RED: Record<string, string> = {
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

export function checkout(): string {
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

export async function plan(library: Library): Promise<string> {
  const story = await library.addStory({ title: "Grades" });
  const capability = await library.addCapability({ title: "1 · Grading", story: story.id });
  const arc = await workRecords(library).createArc({ title: "Grade", intent: "Grade numbers", endState: "Numbers graded", stories: [story.id] });
  return (await workRecords(library).addIncrement({ arc: arc.id, title: "Grade", objective: "Grade numbers", body: "Grade numbers.", capabilities: [capability.id] })).id;
}

export type Act = (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<{ text: string; data: Record<string, unknown> }>;

export function tools(): Record<string, Act> {
  const found: Record<string, Act> = {};
  qualityTools().registerTools!((name, _description, _input, act) => { found[name] = act as never; });
  return found;
}

export const CLEAN: ReviewReturn = { review: 1, checks: [], contracts: [] };

export const GRADE = "packages/demo/src/grade.mjs";
export const STRICT_TEST = "packages/demo/src/strict.test.mjs";
export const STRICT_FAILS = `${STRICT_TEST}:4:1 grades a strict 101 huge`;
export const STRICT: Record<string, string> = {
  [STRICT_TEST]: [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { grade } from \"./grade.mjs\";",
    "test(\"grades a strict 101 huge\", () => { assert.equal(grade(101, true), \"huge\"); });",
    "test(\"grades 5 small\", () => { assert.equal(grade(5), \"small\"); });",
  ].join("\n") + "\n",
};

export const everyTestPasses: TestRun = async () => ({ passed: true, ms: 1 });

export async function survivorHits(library: Library, storytree: Parameters<typeof openReviews>[0], dir: string, also: readonly string[] = []): Promise<{ increment: string; iteration: number; hits: HitRow[] }> {
  const increment = await plan(library);
  const brief = await (await openReviews(storytree)).brief(library, increment, worktreeChange(dir), undefined, undefined, also.map((folder) => worktreeChange(folder)));
  await briefWithReport(storytree, brief, dir, { run: everyTestPasses });
  return { increment, iteration: brief.iteration, hits: await recordSurvivors(storytree, library.name, increment, brief.iteration) };
}

export function hitOn(hits: readonly HitRow[], file: string, line: number): HitRow {
  const hit = hits.find((one) => one.check === MUTATION_SURVIVOR && one.file === file && one.line === line);
  assert.ok(hit !== undefined, JSON.stringify(hits.map(({ file: at, line: on }) => `${at}:${on}`)));
  return hit;
}

export const withoutAt = ({ at: _at, messages: _messages, ...rest }: KillRun) => rest;

export const SOURCE_BREAK = { file: GRADE, from: "n > 100 && strict", to: "n > 1000 && strict" };

export async function reviewerHit(storytree: Parameters<typeof openReviews>[0], project: string, increment: string, iteration: number): Promise<HitRow> {
  const { hits: [hit] } = await (await openLedger(storytree)).record({
    project, review: `${increment}#${iteration}`, change: increment, packages: ["demo"],
    ran: [{ check: "check_reviewer", hits: [{ package: "demo", file: "packages/demo/src/loud.mjs", line: 2, found: "no test fails when the grade's strict cut-off moves" }] }],
  });
  return hit!;
}

export function killVerb() {
  const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
  assert.ok(kill !== undefined, "the quality family has no kill verb");
  return kill;
}

export const PINNED = "packages/demo/src/pinned.test.mjs";
export const HUGE_TITLE = "3.1 · a strict 101 is huge";
export const PINNED_HUGE = `test("${HUGE_TITLE}", () => { assert.equal(grade(101, true), "huge"); });`;

export const SMALL_TITLE = "3.2 · 5 is small";
export const PINNED_SMALL = `test("${SMALL_TITLE}", () => { assert.equal(grade(5), "small"); });`;
export const HUGE_FAILS = `${PINNED}:4:1 ${HUGE_TITLE}`;

export function pinned(...tests: string[]): Record<string, string> {
  return { [PINNED]: ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";", "import { grade } from \"./grade.mjs\";", ...tests].join("\n") + "\n" };
}

export async function killByVerb(folder: string, library: Library, storytree: Parameters<typeof openReviews>[0], args: Record<string, string>, claims?: () => Promise<{ increment: string; branch: string }[]>): Promise<string> {
  const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
  const context = { folder, library, project: library.name, session: "person:test", server: storytree, ...(claims === undefined ? {} : { claims }) } as never;
  return (await killVerb().act(args as never, context, words)).text;
}

export async function savedRuns(storytree: Parameters<typeof openReviews>[0], project: string): Promise<unknown[]> {
  await openLedger(storytree);
  return (await (await storytree.ownDatabase(codeReview.LEDGER_DATABASE)).query("SELECT hit, change, test, red, failing, file, line FROM quality_kills WHERE project = $1 ORDER BY id", [project])).rows;
}

export const hugeRun = (increment: string) => ({ hit: null, change: increment, test: PINNED, red: true, failing: [HUGE_FAILS], file: GRADE, line: 2 });

export const runLines = (text: string | undefined, increment: string): string[] => (text ?? "").split("\n").filter((line) => line.includes(increment) && line.includes(".test.mjs"));

export function assertHolds(line: string | undefined, parts: readonly string[], listing: string | undefined): void {
  let from = 0;
  for (const part of parts) {
    const at = line?.indexOf(part, from) ?? -1;
    assert.ok(at !== -1, `no ${JSON.stringify(part)} in order on the line ${JSON.stringify(line)} of\n${listing}`);
    from = at + part.length;
  }
}

export const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

export const MINUTE = 60_000;
