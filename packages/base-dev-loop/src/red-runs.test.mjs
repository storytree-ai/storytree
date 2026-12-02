// Capability 4 · Running the tests
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const record = path.join(root, ".pgtest", "red-runs.jsonl");

function run(dir, files) {
  const env = { ...process.env, STORYTREE_HOME: path.join(dir, "home") };
  return spawnSync(process.execPath, ["--import", "tsx", "packages/base-dev-loop/src/test.mjs", ...files], { cwd: root, env, encoding: "utf8" });
}

function rows() {
  try {
    return readFileSync(record, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

test("4.25 · a run keeps each test that failed by its full name, and a file that failed to load, in the checkout's red runs, which a later green run does not erase", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "red-runs-")));
  t.after(() => removeTemp(dir));
  const failing = path.join(dir, "failing.test.mjs");
  const unloadable = path.join(dir, "unloadable.test.mjs");
  writeFileSync(failing, `import { describe, test } from "node:test";
describe("suite", () => {
  test("9.1 · fails until built", () => { throw new Error("not built"); });
  test("9.2 · passes", () => {});
});`);
  writeFileSync(unloadable, `import { notBuilt } from "node:fs";
import { test } from "node:test";
test("9.3 · its import is not built", () => notBuilt());`);

  const red = run(dir, [failing, unloadable]);
  assert.equal(red.status, 1, red.stdout + red.stderr);
  const mine = (file) => rows().filter((row) => row.file === path.relative(root, file).replaceAll("\\", "/"));
  assert.deepEqual(mine(failing).map((row) => row.test).filter((name) => name.includes("9.")), ["suite › 9.1 · fails until built"]);
  assert.deepEqual(mine(unloadable).map((row) => row.test), [null]);
  assert.ok(mine(failing).every((row) => typeof row.at === "string" && typeof row.head === "string"));

  writeFileSync(failing, `import { test } from "node:test";\ntest("9.1 · fails until built", () => {});`);
  const green = run(dir, [failing]);
  assert.equal(green.status, 0, green.stdout + green.stderr);
  assert.deepEqual(mine(failing).map((row) => row.test).filter((name) => name.includes("9.")), ["suite › 9.1 · fails until built"]);
});

test("4.26 · the reds a run keeps in a worktree are also added to its clone's shared copy, with the commit they were seen at", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "red-runs-shared-")));
  t.after(() => removeTemp(dir));
  const clone = path.join(dir, "clone");
  const worktree = path.join(dir, "worktree");
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).stdout.trim();
  mkdirSync(clone);
  git(clone, "init", "-q");
  git(clone, "commit", "-q", "--allow-empty", "-m", "base");
  git(clone, "worktree", "add", "-q", "-b", "lane", worktree);
  const { recordReds } = await import("./red-runs.mjs");

  recordReds(worktree, { tests: [{ file: "a.test.mjs", name: "9.1 · fails", result: "fail" }, { file: "a.test.mjs", name: "9.2 · passes", result: "pass" }] });
  const shared = readFileSync(path.join(clone, ".git", "storytree", "red-runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(shared.map(({ head, file, test }) => ({ head, file, test })), [{ head: git(worktree, "rev-parse", "HEAD"), file: "a.test.mjs", test: "9.1 · fails" }]);
});

test("4.36 · a worktree on no branch keeps its reds in its own log and adds nothing to its clone's shared copy", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "red-runs-detached-")));
  t.after(() => removeTemp(dir));
  const clone = path.join(dir, "clone");
  const worktree = path.join(dir, "worktree");
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).stdout.trim();
  mkdirSync(clone);
  git(clone, "init", "-q");
  git(clone, "commit", "-q", "--allow-empty", "-m", "base");
  git(clone, "worktree", "add", "-q", "--detach", worktree);
  const { recordReds } = await import("./red-runs.mjs");

  recordReds(worktree, { tests: [{ file: "hidden.test.mjs", name: "9.7 · hidden acceptance fails", result: "fail" }] });
  const own = readFileSync(path.join(worktree, ".pgtest", "red-runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(own.map(({ head, file, test }) => ({ head, file, test })), [{ head: git(worktree, "rev-parse", "HEAD"), file: "hidden.test.mjs", test: "9.7 · hidden acceptance fails" }]);
  let shared = "";
  try {
    shared = readFileSync(path.join(clone, ".git", "storytree", "red-runs.jsonl"), "utf8");
  } catch {}
  assert.ok(!shared.includes("9.7 · hidden acceptance fails"), shared);
});

test("4.39 · a run on a detached HEAD that keeps reds says they were kept out of the shared log the review reads, and that a named branch (git worktree add -b) makes them seen; a run with no red, or on a branch, says nothing", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "red-runs-notice-")));
  t.after(() => removeTemp(dir));
  const clone = path.join(dir, "clone");
  const detached = path.join(dir, "detached");
  const branched = path.join(dir, "branched");
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).stdout.trim();
  mkdirSync(clone);
  git(clone, "init", "-q");
  git(clone, "commit", "-q", "--allow-empty", "-m", "base");
  git(clone, "worktree", "add", "-q", "--detach", detached);
  git(clone, "worktree", "add", "-q", "-b", "lane", branched);
  const { recordReds } = await import("./red-runs.mjs");
  const red = { tests: [{ file: "a.test.mjs", name: "9.8 · fails", result: "fail" }] };

  const notice = recordReds(detached, red);
  assert.equal(typeof notice, "string");
  assert.match(notice, /not added to the shared/);
  assert.match(notice, /review/);
  assert.ok(notice.includes("git worktree add -b"), notice);

  assert.ok(!recordReds(detached, { tests: [{ file: "a.test.mjs", name: "9.9 · passes", result: "pass" }] }));
  assert.ok(!recordReds(branched, red));
});

test("4.39 · pnpm test's own output carries the notice when a run on a detached HEAD keeps reds, and none when the run is on a branch", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "red-runs-print-")));
  t.after(() => removeTemp(dir));
  const clone = path.join(dir, "clone");
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  mkdirSync(clone);
  git(clone, "init", "-q");
  git(clone, "commit", "-q", "--allow-empty", "-m", "base");
  const harness = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;
  const env = { ...process.env, STORYTREE_HOME: path.join(dir, "home"), STORYTREE_TEST_PG_URL: "postgres://unused" };
  for (const name of ["STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "NODE_TEST_CONTEXT"]) delete env[name];
  const runIn = (worktree) => {
    writeFileSync(path.join(worktree, "package.json"), JSON.stringify({ name: "fixture", private: true }));
    writeFileSync(path.join(worktree, "failing.test.mjs"), `import { test } from "node:test";\ntest("9.1 · fails until built", () => { throw new Error("not built"); });\n`);
    const entry = `const { testCommand } = await import(${JSON.stringify(harness)}); testCommand({ argv: ["failing.test.mjs"], root: ${JSON.stringify(worktree)} });`;
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], { cwd: root, env, encoding: "utf8", timeout: 120_000 });
    return result.stdout + result.stderr;
  };
  const detached = path.join(dir, "detached");
  const branched = path.join(dir, "branched");
  git(clone, "worktree", "add", "-q", "--detach", detached);
  git(clone, "worktree", "add", "-q", "-b", "lane", branched);

  assert.match(runIn(detached), /test harness: .*not added to the shared.*review.*git worktree add -b/s);
  assert.doesNotMatch(runIn(branched), /git worktree add -b/);
});
