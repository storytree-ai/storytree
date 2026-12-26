import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { HELD_STORY_TESTS } from "./held-story-tests.mjs";
import { parseJunit } from "./test-run.mjs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TSX = import.meta.resolve("tsx");

test("7.30 · the program own health starts to run a story's tests under a held lock, started through a linked folder, runs the same tests and exits with the same code as by its real path", async (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), "linked-held-tests-"));
  const linked = path.join(temp, "linked");
  symlinkSync(ROOT, linked, "junction");
  t.after(async () => {
    unlinkSync(linked);
    await removeTemp(temp);
  });
  const story = path.join(temp, "kettle.test.mjs");
  writeFileSync(story, [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'test("1.1 boils", () => {});',
    'test("1.2 pours", () => assert.fail("spilt"));',
  ].join("\n"));
  const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|NODE_TEST_CONTEXT$|GITHUB_STEP_SUMMARY$)/i.test(name)));
  const env = { ...ownEnv, STORYTREE_HOME: path.join(temp, "home"), STORYTREE_TEST_PG_URL: "postgres://unused@127.0.0.1:1/postgres" };

  const start = (folder, report) => {
    const program = path.join(folder, "packages", "repo-checks", "src", ...HELD_STORY_TESTS);
    const run = spawnSync(process.execPath, ["--import", TSX, program, "--test-reporter=junit", `--test-reporter-destination=${report}`, story], { cwd: ROOT, env, encoding: "utf8", timeout: 120_000 });
    const tests = existsSync(report) ? parseJunit(readFileSync(report, "utf8")).map(({ name, status }) => [name, status]) : "no test report was written";
    return { outcome: { status: run.status, tests }, said: run.stdout + run.stderr };
  };

  const real = start(ROOT, path.join(temp, "real.xml"));
  assert.deepEqual(real.outcome, { status: 1, tests: [["1.1 boils", "passed"], ["1.2 pours", "failed"]] }, real.said);
  const through = start(linked, path.join(temp, "linked.xml"));
  assert.deepEqual(through.outcome, real.outcome, `started through a linked folder, the program said: ${through.said}`);
});
