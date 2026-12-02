// Capability 4 · Running the tests
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const root = fileURLToPath(new URL("../../..", import.meta.url));

test("4.27 · a plain node --test run outside storytree, given the base dev loop's red-run reporter by its package name, keeps its reds in its own checkout's red runs", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "red-runs-factory-")));
  t.after(() => removeTemp(dir));
  const factory = path.join(dir, "factory");
  mkdirSync(path.join(factory, "node_modules", "@storytree"), { recursive: true });
  symlinkSync(path.join(root, "packages", "base-dev-loop"), path.join(factory, "node_modules", "@storytree", "base-dev-loop"), "junction");
  spawnSync("git", ["init", "-q"], { cwd: factory });
  mkdirSync(path.join(factory, "plugins", "p"), { recursive: true });
  writeFileSync(path.join(dir, "events.mjs"), `export default async function* (source) { for await (const event of source) yield JSON.stringify(event) + "\\n"; }`);
  writeFileSync(path.join(factory, "plugins", "p", "failing.test.mjs"), `import { describe, test } from "node:test";
describe("suite", () => {
  test("9.1 · fails until built", () => { throw new Error("not built"); });
  test("9.2 · passes", () => {});
});`);
  writeFileSync(path.join(factory, "plugins", "p", "unloadable.test.mjs"), `import { notBuilt } from "node:fs";
import { test } from "node:test";
test("9.3 · its import is not built", () => notBuilt());`);

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const red = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "--test-reporter-destination=stdout",
    "--test-reporter=@storytree/base-dev-loop/red-run-reporter", "--test-reporter-destination=stderr",
    `--test-reporter=${pathToFileURL(path.join(dir, "events.mjs")).href}`, `--test-reporter-destination=${path.join(dir, "events.jsonl")}`,
    path.join("plugins", "p", "failing.test.mjs"), path.join("plugins", "p", "unloadable.test.mjs")], { cwd: factory, env, encoding: "utf8" });
  assert.equal(red.status, 1, red.stdout + red.stderr);
  const saved = readFileSync(path.join(factory, ".pgtest", "red-runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(saved.map(({ file, test }) => ({ file, test })), [
    { file: "plugins/p/failing.test.mjs", test: "suite › 9.1 · fails until built" },
    { file: "plugins/p/unloadable.test.mjs", test: null },
  ]);

  rmSync(path.join(factory, ".pgtest"), { recursive: true });
  const events = readFileSync(path.join(dir, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const { keepReds } = await import("./red-run-reporter.mjs");
  await keepReds((async function* () { yield* events; })(), path.join(factory, "plugins"));
  const again = readFileSync(path.join(factory, ".pgtest", "red-runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(again.map(({ file, test }) => ({ file, test })), saved.map(({ file, test }) => ({ file, test })));
});

test("4.39 · the red-run reporter, run in a checkout on a detached HEAD whose test fails, prints that the reds were kept out of the shared log and that git worktree add -b makes them seen", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "red-runs-reporter-notice-")));
  t.after(() => removeTemp(dir));
  const clone = path.join(dir, "clone");
  const worktree = path.join(dir, "worktree");
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  mkdirSync(clone);
  git(clone, "init", "-q");
  git(clone, "commit", "-q", "--allow-empty", "-m", "base");
  git(clone, "worktree", "add", "-q", "--detach", worktree);
  mkdirSync(path.join(worktree, "node_modules", "@storytree"), { recursive: true });
  symlinkSync(path.join(root, "packages", "base-dev-loop"), path.join(worktree, "node_modules", "@storytree", "base-dev-loop"), "junction");
  writeFileSync(path.join(worktree, "failing.test.mjs"), `import { test } from "node:test";\ntest("9.1 · fails until built", () => { throw new Error("not built"); });\n`);

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const red = spawnSync(process.execPath, ["--test", "--test-reporter=@storytree/base-dev-loop/red-run-reporter", "--test-reporter-destination=stdout", "failing.test.mjs"], { cwd: worktree, env, encoding: "utf8" });
  assert.match(red.stdout, /test harness: .*not added to the shared.*review.*git worktree add -b/s, red.stdout + red.stderr);
});
