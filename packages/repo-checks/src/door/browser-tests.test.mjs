import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseJunit } from "@storytree/base-dev-loop/junit";
import { readTestRun } from "@storytree/base-dev-loop/test-runs";
import { readImportGraph, readWorkspace } from "@storytree/base-dev-loop/test-scope";
import { removeTemp, scaled } from "@storytree/test-waits";

import { HARNESS } from "./test.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const FILE = "packages/map-renderer/src/story-panel/story-panel-fit.browser.test.ts";
const TITLE = "4.53 every contract row's icons end at one right edge, whether its title fits one line or wraps";

function temporary(t, prefix) {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => removeTemp(folder));
  return folder;
}

function testRun(t, cwd, program, ...files) {
  const home = temporary(t, "door-home-");
  const report = path.join(home, "report.xml");
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_TEST_PG_URL: "postgres://unused" };
  for (const name of ["STORYTREE_HEAVY_LOCK_HOLDER", "STORYTREE_TEST_EVIDENCE", "STORYTREE_GATE_RUN", "NODE_TEST_CONTEXT", "INIT_CWD"]) delete env[name];
  const run = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), program, "--test-reporter=junit", `--test-reporter-destination=${report}`, ...files],
    { cwd, env, encoding: "utf8", timeout: scaled(180_000) });
  const said = `${run.stdout}${run.stderr}${existsSync(report) ? readFileSync(report, "utf8") : "no report was written"}`;
  return { run, report, said };
}

function assertRunsOnTheRunner(t, program) {
  const { run, report, said } = testRun(t, root, program, FILE);
  assert.equal(run.status, 0, said);
  assert.deepEqual(parseJunit(readFileSync(report, "utf8")).map(({ name, file, status }) => ({ name, file: path.resolve(root, file), status })),
    [{ name: TITLE, file: path.join(root, FILE), status: "passed" }], said);
}

test("13.13 · storytree's pnpm test starts a *.browser.test.ts file on Browser pictures' runner, which the run-everything closure of the test harness does not hold", (t) => {
  const closure = [...readImportGraph(root, readWorkspace(root), { harness: HARNESS }).harness.keys()];
  assert.ok(closure.includes(HARNESS), closure.join(", "));
  assert.deepEqual(closure.filter((file) => file.startsWith("packages/browser-pictures/")), []);
  assertRunsOnTheRunner(t, HARNESS);
});

test("13.13 · own health's run of the tests starts a *.browser.test.ts file on Browser pictures' runner, its result in the report asked for", (t) => {
  assertRunsOnTheRunner(t, "packages/repo-checks/src/door/held-story-tests.mjs");
});

test("13.14 · a browser test failing through the test command on Browser pictures' runner leaves a trace.zip where the upload step of CI's workflow looks, and the run keeps each browser test's file, name, suites and status and names the file that did not load", (t) => {
  const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const looked = [...workflow.matchAll(/^[ \t]+path:[ \t]*(\S*trace\.zip)[ \t]*$/gm)].map(([, pattern]) => pattern);
  assert.equal(looked.length, 1, `ci.yml uploads traces from one path: ${looked.join(", ")}`);

  const checkout = temporary(t, "trace-checkout-");
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(path.join(checkout, "command.mjs"), `import { testCommand } from ${JSON.stringify(import.meta.resolve("@storytree/base-dev-loop/test"))};
import { browserTestCommand } from ${JSON.stringify(import.meta.resolve("@storytree/browser-pictures/runner"))};
testCommand({ root: ${JSON.stringify(checkout)}, browser: browserTestCommand });
`);
  writeFileSync(path.join(checkout, "failing.browser.test.ts"), `import { expect, test } from ${JSON.stringify(import.meta.resolve("@storytree/browser-pictures/runner"))};
test("fails with a page open", async ({ page }) => {
  await page.setContent("<p>here</p>");
  expect(await page.locator("p").textContent()).toBe("elsewhere");
});
test.describe("outer", () => { test.describe("inner", () => { test("holds", () => {}); }); });
test.skip("is skipped", () => {});
test.fail("fails as declared", () => { expect(1).toBe(2); });
`);
  writeFileSync(path.join(checkout, "unloaded.browser.test.ts"), 'throw new Error("broken as it loads");\n');
  writeFileSync(path.join(checkout, ".gitignore"), ".pgtest/\n");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: checkout, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "base");

  const { run, report, said } = testRun(t, checkout, "command.mjs", "failing.browser.test.ts", "unloaded.browser.test.ts");

  assert.equal(run.status, 1, said);
  assert.deepEqual(parseJunit(readFileSync(report, "utf8")).map(({ name, status }) => [name, status]), [
    ["fails with a page open", "failed"], ["holds", "passed"], ["is skipped", "skipped"], ["fails as declared", "passed"], [path.join(checkout, "unloaded.browser.test.ts"), "failed"],
  ], said);
  assert.deepEqual(readTestRun(checkout, git("rev-parse", "HEAD")).toSorted((a, b) => a.name.localeCompare(b.name)), [
    { file: "failing.browser.test.ts", name: "fails as declared", suites: [], status: "passed" },
    { file: "failing.browser.test.ts", name: "fails with a page open", suites: [], status: "failed" },
    { file: "failing.browser.test.ts", name: "holds", suites: ["outer", "inner"], status: "passed" },
    { file: "failing.browser.test.ts", name: "is skipped", suites: [], status: "skipped" },
  ], said);
  const reds = readFileSync(path.join(checkout, ".pgtest", "red-runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(reds.map(({ file, test: name }) => ({ file, test: name })).toSorted((a, b) => a.file.localeCompare(b.file)),
    [{ file: "failing.browser.test.ts", test: "fails with a page open" }, { file: "unloaded.browser.test.ts", test: null }], said);
  const traces = globSync(looked[0], { cwd: checkout });
  assert.equal(traces.length, 1, `${looked[0]} finds one trace of the failed test, not ${JSON.stringify(traces)}\n${said}`);
});
