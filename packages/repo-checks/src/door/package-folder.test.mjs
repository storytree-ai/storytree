import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

test("13.9 · with INIT_CWD at a package folder, the door runs a package-relative test file", (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "package-folder-"));
  t.after(() => removeTemp(home));
  const env = { ...process.env, STORYTREE_HOME: home, INIT_CWD: path.join(root, "packages", "test-waits") };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const run = spawnSync(process.execPath, ["--import", "tsx", "packages/repo-checks/src/door/test.mjs", "src/waits.test.ts", "--scope"], { cwd: root, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^scope: files — the files named on the command line$/m);
  assert.match(run.stdout, /2\.1 · a wait backs off and returns what the check found as soon as it holds/);
  assert.doesNotMatch(run.stdout + run.stderr, /Could not find/);
});

function workspacePackageFiles() {
  const globs = readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8").split("\n").map((line) => /^ {2}- "([^"]+)\/\*"$/.exec(line)?.[1]).filter(Boolean);
  assert.deepEqual(globs, ["packages", "apps"]);
  return globs.flatMap((dir) => readdirSync(path.join(root, dir), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(root, dir, entry.name, "package.json")))
    .map((entry) => `${dir}/${entry.name}/package.json`));
}

test("13.10 · every workspace package's package.json defines scripts.test as exactly `pnpm -w test`", () => {
  const files = workspacePackageFiles();
  assert.ok(files.length > 30, files.join(", "));
  const wrong = files.filter((file) => JSON.parse(readFileSync(path.join(root, file), "utf8")).scripts?.test !== "pnpm -w test");
  assert.deepEqual(wrong, []);
});
