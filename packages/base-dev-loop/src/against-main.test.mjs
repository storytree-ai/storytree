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
const harness = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;

const BASE_LIB = "export const answer = () => 1;\n";
const FIXED_LIB = "export const answer = () => 2;\n";
const REGRESSION_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { answer } from "./lib.mjs";
test("9.1 · the answer is two", () => assert.equal(answer(), 2));
`;

function branchWithAFix(dir) {
  const origin = path.join(dir, "origin.git");
  const checkout = path.join(dir, "checkout");
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: checkout, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  mkdirSync(origin);
  spawnSync("git", ["init", "-q", "--bare", "-b", "main"], { cwd: origin });
  mkdirSync(checkout);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "fixture", private: true }));
  writeFileSync(path.join(checkout, ".gitignore"), ".pgtest/\n");
  writeFileSync(path.join(checkout, "lib.mjs"), BASE_LIB);
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("push", "-q", "origin", "main");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "lane");
  writeFileSync(path.join(checkout, "lib.mjs"), FIXED_LIB);
  writeFileSync(path.join(checkout, "fix.test.mjs"), REGRESSION_TEST);
  git("add", ".");
  git("commit", "-q", "-m", "fix lib and pin it");
  return { checkout, base, head: git("rev-parse", "HEAD") };
}

function pnpmTest(dir, checkout, argv) {
  const env = { ...process.env, STORYTREE_HOME: path.join(dir, "home"), STORYTREE_TEST_PG_URL: "postgres://unused" };
  for (const name of ["STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "NODE_TEST_CONTEXT"]) delete env[name];
  const entry = `const { testCommand } = await import(${JSON.stringify(harness)}); testCommand({ argv: ${JSON.stringify(argv)}, root: ${JSON.stringify(checkout)} });`;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], { cwd: root, env, encoding: "utf8", timeout: 120_000 });
  return { status: result.status, output: result.stdout + result.stderr };
}

function redRuns(checkout) {
  try {
    return readFileSync(path.join(checkout, ".pgtest", "red-runs.jsonl"), "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

test("4.40 · --against-main runs a regression test against the production file as the merge base has it, keeps its red with the head and the base it was seen against, and leaves the file as HEAD has it", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "against-main-")));
  t.after(() => removeTemp(dir));
  const { checkout, base, head } = branchWithAFix(dir);

  const atHead = pnpmTest(dir, checkout, ["fix.test.mjs"]);
  assert.equal(atHead.status, 0, atHead.output);
  assert.deepEqual(redRuns(checkout), []);

  const againstMain = pnpmTest(dir, checkout, ["--against-main", "fix.test.mjs"]);
  assert.equal(againstMain.status, 1, againstMain.output);
  assert.match(againstMain.output, /lib\.mjs/);
  assert.deepEqual(
    redRuns(checkout).map(({ file, test, head: seenAt, against }) => ({ file, test, head: seenAt, against })),
    [{ file: "fix.test.mjs", test: "9.1 · the answer is two", head, against: base }],
  );
  assert.equal(readFileSync(path.join(checkout, "lib.mjs"), "utf8"), FIXED_LIB);
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: checkout, encoding: "utf8" }).stdout;
  assert.equal(status, "");
});

test("4.40 · --against-main refuses, running nothing and changing nothing, when a production file has uncommitted changes", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "against-main-dirty-")));
  t.after(() => removeTemp(dir));
  const { checkout } = branchWithAFix(dir);
  const edited = "export const answer = () => 3;\n";
  writeFileSync(path.join(checkout, "lib.mjs"), edited);

  const refused = pnpmTest(dir, checkout, ["--against-main", "fix.test.mjs"]);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /uncommitted/i);
  assert.match(refused.output, /lib\.mjs/);
  assert.doesNotMatch(refused.output, /unknown flag/);
  assert.equal(readFileSync(path.join(checkout, "lib.mjs"), "utf8"), edited);
  assert.deepEqual(redRuns(checkout), []);
});
