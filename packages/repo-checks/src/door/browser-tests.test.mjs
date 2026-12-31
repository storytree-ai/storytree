import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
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

function assertRunsOnTheRunner(t, program) {
  const home = mkdtempSync(path.join(tmpdir(), "door-browser-"));
  t.after(() => removeTemp(home));
  const report = path.join(home, "report.xml");
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_TEST_PG_URL: "postgres://unused" };
  for (const name of ["STORYTREE_HEAVY_LOCK_HOLDER", "STORYTREE_TEST_EVIDENCE", "STORYTREE_GATE_RUN", "NODE_TEST_CONTEXT", "INIT_CWD"]) delete env[name];
  const run = spawnSync(process.execPath, ["--import", "tsx", program, "--test-reporter=junit", `--test-reporter-destination=${report}`, FILE],
    { cwd: root, env, encoding: "utf8", timeout: scaled(180_000) });
  const said = `${run.stdout}${run.stderr}${existsSync(report) ? readFileSync(report, "utf8") : "no report was written"}`;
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
