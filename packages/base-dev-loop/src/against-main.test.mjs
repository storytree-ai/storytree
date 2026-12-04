// Capability 4 · Running the tests
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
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

function put(checkout, file, entry) {
  const at = path.join(checkout, file);
  if (entry === null) {
    rmSync(at);
    return;
  }
  const { content, mode } = typeof entry === "string" ? { content: entry } : entry;
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, content);
  if (mode !== undefined) chmodSync(at, mode);
}

function branchWithAFix(dir, { base: baseFiles = {}, lane = {} } = {}) {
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
  for (const [file, entry] of Object.entries(baseFiles)) put(checkout, file, entry);
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("push", "-q", "origin", "main");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "lane");
  writeFileSync(path.join(checkout, "lib.mjs"), FIXED_LIB);
  writeFileSync(path.join(checkout, "fix.test.mjs"), REGRESSION_TEST);
  for (const [file, entry] of Object.entries(lane)) put(checkout, file, entry);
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

const GONE = "export const gone = 1;\n";
const ADDED = "export const added = 1;\n";
const SEES_THE_BASE = `import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
test("9.2 · the branch's added file is absent and its deleted file is back", () => {
  assert.equal(existsSync(new URL("./added.mjs", import.meta.url)), false);
  assert.equal(readFileSync(new URL("./gone.mjs", import.meta.url), "utf8"), ${JSON.stringify(GONE)});
});
`;

test("4.40 · --against-main removes a production file the branch added and restores one it deleted for the run, then puts both back as HEAD has them", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "against-main-added-")));
  t.after(() => removeTemp(dir));
  const { checkout } = branchWithAFix(dir, {
    base: { "gone.mjs": GONE },
    lane: { "gone.mjs": null, "added.mjs": ADDED, "sees-the-base.test.mjs": SEES_THE_BASE },
  });

  const againstMain = pnpmTest(dir, checkout, ["--against-main", "sees-the-base.test.mjs"]);
  assert.equal(againstMain.status, 0, againstMain.output);
  assert.equal(readFileSync(path.join(checkout, "added.mjs"), "utf8"), ADDED);
  assert.equal(existsSync(path.join(checkout, "gone.mjs")), false);
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: checkout, encoding: "utf8" }).stdout;
  assert.equal(status, "");
});

test("4.40 · --against-main leaves an executable production file the branch added as executable as HEAD has it", { skip: process.platform === "win32" ? "platform:posix: Windows has no executable file mode bit" : false }, (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "against-main-mode-")));
  t.after(() => removeTemp(dir));
  const { checkout } = branchWithAFix(dir, { lane: { "bin/tool.mjs": { content: ADDED, mode: 0o755 } } });

  const againstMain = pnpmTest(dir, checkout, ["--against-main", "fix.test.mjs"]);
  assert.equal(againstMain.status, 1, againstMain.output);
  assert.equal(statSync(path.join(checkout, "bin", "tool.mjs")).mode & 0o777, 0o755);
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: checkout, encoding: "utf8" }).stdout;
  assert.equal(status, "");
});

test("4.40 · --against-main that cannot put a production file back puts back the ones it did, runs nothing, and fails with that file's own error", { skip: process.platform === "win32" ? "platform:posix: Windows does not enforce POSIX directory permissions" : process.getuid?.() === 0 ? "platform:posix: root is not stopped by POSIX directory permissions" : false }, (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "against-main-swap-fails-")));
  const { checkout } = branchWithAFix(dir, {
    base: { "zz-gone.mjs": GONE },
    lane: { "zz-gone.mjs": null, "sub/new.mjs": ADDED },
  });
  const locked = path.join(checkout, "sub");
  chmodSync(locked, 0o555);
  t.after(() => {
    chmodSync(locked, 0o755);
    removeTemp(dir);
  });

  const againstMain = pnpmTest(dir, checkout, ["--against-main", "fix.test.mjs"]);
  assert.notEqual(againstMain.status, 0, againstMain.output);
  assert.match(againstMain.output, /EACCES/);
  assert.doesNotMatch(againstMain.output, /ENOENT/);
  assert.deepEqual(redRuns(checkout), []);
  assert.equal(readFileSync(path.join(checkout, "lib.mjs"), "utf8"), FIXED_LIB);
  assert.equal(readFileSync(path.join(locked, "new.mjs"), "utf8"), ADDED);
  assert.equal(existsSync(path.join(checkout, "zz-gone.mjs")), false);
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: checkout, encoding: "utf8" }).stdout;
  assert.equal(status, "");
});
