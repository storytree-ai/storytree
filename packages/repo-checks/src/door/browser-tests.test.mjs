import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseJunit } from "@storytree/base-dev-loop/junit";
import { readImportGraph, readWorkspace } from "@storytree/base-dev-loop/test-scope";
import { removeTemp, scaled } from "@storytree/test-waits";

import { HARNESS } from "./test.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const FILE = "packages/map-renderer/src/story-panel/story-panel-fit.browser.test.ts";
const TITLE = "4.53 every contract row's icons end at one right edge, whether its title fits one line or wraps";

function throughTheDoor(t, program, file, extra = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "door-browser-"));
  t.after(() => removeTemp(home));
  const report = path.join(home, "report.xml");
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_TEST_PG_URL: "postgres://unused", ...extra };
  for (const name of ["STORYTREE_HEAVY_LOCK_HOLDER", "STORYTREE_TEST_EVIDENCE", "STORYTREE_GATE_RUN", "NODE_TEST_CONTEXT", "INIT_CWD"]) delete env[name];
  const run = spawnSync(process.execPath, ["--import", "tsx", program, "--test-reporter=junit", `--test-reporter-destination=${report}`, file],
    { cwd: root, env, encoding: "utf8", timeout: scaled(180_000) });
  const said = `${run.stdout}${run.stderr}${existsSync(report) ? readFileSync(report, "utf8") : "no report was written"}`;
  return { run, report, said };
}

function assertRunsOnTheRunner(t, program) {
  const { run, report, said } = throughTheDoor(t, program, FILE);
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

test("13.14 · a browser test failing through storytree's own pnpm test leaves a trace.zip where the upload step of CI's workflow looks", (t) => {
  const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const looked = [...workflow.matchAll(/^[ \t]+path:[ \t]*(\S*trace\.zip)[ \t]*$/gm)].map(([, pattern]) => pattern);
  assert.equal(looked.length, 1, `ci.yml uploads traces from one path: ${looked.join(", ")}`);

  const probe = mkdtempSync(path.join(root, "packages/repo-checks/trace-probe-"));
  const mark = path.basename(probe).slice("trace-probe-".length);
  const title = `trace probe ${mark}`;
  const traces = () => globSync(looked[0], { cwd: root }).filter((file) => path.basename(path.dirname(file)).includes(mark));
  t.after(() => {
    for (const trace of traces()) rmSync(path.join(root, path.dirname(trace)), { recursive: true, force: true });
    return removeTemp(probe);
  });
  writeFileSync(path.join(probe, "failing.browser.test.ts"), `import { expect, test } from "@storytree/browser-pictures/runner";
test(${JSON.stringify(title)}, async ({ page }) => {
  await page.setContent("<p>here</p>");
  expect(process.env.STORYTREE_TRACE_PROBE).toBeUndefined();
});
`);

  const { run, report, said } = throughTheDoor(t, HARNESS, path.relative(root, path.join(probe, "failing.browser.test.ts")), { STORYTREE_TRACE_PROBE: "fail" });

  assert.equal(run.status, 1, said);
  assert.deepEqual(parseJunit(readFileSync(report, "utf8")).map(({ name, status }) => [name, status]), [[title, "failed"]], said);
  assert.equal(traces().length, 1, `${looked[0]} finds one trace of the failed test, not ${JSON.stringify(traces())}\n${said}`);
});
