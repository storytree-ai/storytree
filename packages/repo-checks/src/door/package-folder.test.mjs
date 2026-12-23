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
  assert.deepEqual([...globs].sort(), ["apps", "factory/plugins", "packages"]);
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

test("13.11 · every package folder under factory/plugins/ is a workspace package pnpm installs, with a typecheck script, and is one of the units pnpm test plans", (t) => {
  const plugins = path.join(root, "factory", "plugins");
  const folders = existsSync(plugins) ? readdirSync(plugins, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `factory/plugins/${entry.name}`) : [];
  assert.ok(folders.length > 0, "factory/plugins/ holds at least the fixture plugin");
  for (const folder of folders) {
    const manifest = path.join(root, folder, "package.json");
    assert.ok(existsSync(manifest), `${folder} has a package.json`);
    assert.match(JSON.parse(readFileSync(manifest, "utf8")).scripts?.typecheck ?? "", /\S/, `${folder} has a typecheck script`);
  }

  const pnpm = process.env.npm_execpath;
  assert.ok(pnpm !== undefined, "run these tests through pnpm (pnpm test), which names itself in npm_execpath");
  const listed = spawnSync(process.execPath, [pnpm, "list", "--recursive", "--depth", "-1", "--json"], { cwd: root, encoding: "utf8", timeout: 60_000 });
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  const installed = JSON.parse(listed.stdout).map((entry) => path.relative(root, entry.path).split(path.sep).join("/"));
  assert.deepEqual(folders.filter((folder) => !installed.includes(folder)), [], "pnpm's workspace holds each");

  const home = mkdtempSync(path.join(tmpdir(), "factory-units-"));
  t.after(() => removeTemp(home));
  const env = { ...process.env, STORYTREE_HOME: home };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const run = spawnSync(process.execPath, ["--import", "tsx", "packages/repo-checks/src/door/test.mjs", "--full", "--scope"], { cwd: root, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const units = /^units: (.*)$/m.exec(run.stdout)?.[1].split(", ") ?? [];
  assert.deepEqual(folders.filter((folder) => !units.includes(folder)), [], run.stdout);
});
