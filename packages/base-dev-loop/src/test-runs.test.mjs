import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { keepReds } from "./red-run-reporter.mjs";

const SUITE_TEST = `import { describe, test } from "node:test";
describe("outer", () => {
  describe("inner", () => {
    test("9.1 · passes", () => {});
    test("9.2 · fails", () => { throw new Error("not built"); });
    test("9.3 · skipped", { skip: true }, () => {});
  });
  test("9.4 · flips", () => { if (process.env.FLIP === "fail") throw new Error("flipped"); });
});
`;

function fixture(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "test-runs-")));
  t.after(() => removeTemp(dir));
  const clone = path.join(dir, "clone");
  mkdirSync(clone);
  const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).stdout.trim();
  git(clone, "init", "-q");
  writeFileSync(path.join(clone, ".gitignore"), ".pgtest/\n");
  mkdirSync(path.join(clone, "pkg"));
  writeFileSync(path.join(clone, "pkg", "a.test.mjs"), SUITE_TEST);
  git(clone, "add", "-A");
  git(clone, "commit", "-q", "-m", "base");
  writeFileSync(path.join(dir, "events.mjs"), `export default async function* (source) { for await (const event of source) yield JSON.stringify(event) + "\\n"; }`);
  const events = path.join(dir, "events.jsonl");
  const run = async (cwd, files, env = {}) => {
    rmSync(events, { force: true });
    const childEnv = { ...process.env, ...env };
    delete childEnv.NODE_TEST_CONTEXT;
    spawnSync(process.execPath, ["--test", `--test-reporter=${pathToFileURL(path.join(dir, "events.mjs")).href}`, `--test-reporter-destination=${events}`, ...files], { cwd, env: childEnv, encoding: "utf8" });
    const lines = readFileSync(events, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    await keepReds((async function* () { yield* lines; })(), cwd);
  };
  return { dir, clone, git, run };
}

const byName = (rows) => [...rows].sort((a, b) => a.name.localeCompare(b.name));

test("4.42 · a run at a checkout with no uncommitted change keeps each test it ran, passed, failed or skipped, with its file, name and enclosing suites, under the commit it ran at, readable from the clone", async (t) => {
  const { dir, clone, git, run } = fixture(t);
  const worktree = path.join(dir, "worktree");
  git(clone, "commit", "-q", "--allow-empty", "-m", "second");
  git(clone, "worktree", "add", "-q", "-b", "lane", worktree);
  await run(worktree, [path.join("pkg", "a.test.mjs")]);
  const { readTestRun } = await import("./test-runs.mjs");
  const rows = readTestRun(clone, git(worktree, "rev-parse", "HEAD"));
  assert.deepEqual(byName(rows), [
    { file: "pkg/a.test.mjs", name: "9.1 · passes", suites: ["outer", "inner"], status: "passed" },
    { file: "pkg/a.test.mjs", name: "9.2 · fails", suites: ["outer", "inner"], status: "failed" },
    { file: "pkg/a.test.mjs", name: "9.3 · skipped", suites: ["outer", "inner"], status: "skipped" },
    { file: "pkg/a.test.mjs", name: "9.4 · flips", suites: ["outer"], status: "passed" },
  ]);
});

test("4.42 · a run with uncommitted changes, a modified tracked file or an untracked one, keeps no test in the shared log", async (t) => {
  const { clone, git, run } = fixture(t);
  const head = git(clone, "rev-parse", "HEAD");
  await run(clone, [path.join("pkg", "a.test.mjs")]);
  const { readTestRun } = await import("./test-runs.mjs");
  const kept = readTestRun(clone, head);
  assert.equal(kept.length, 4, JSON.stringify(kept));

  writeFileSync(path.join(clone, "pkg", "extra.test.mjs"), `import { test } from "node:test";\ntest("9.5 · untracked", () => {});\n`);
  await run(clone, [path.join("pkg", "extra.test.mjs")]);
  assert.deepEqual(readTestRun(clone, head), kept);

  rmSync(path.join(clone, "pkg", "extra.test.mjs"));
  writeFileSync(path.join(clone, "pkg", "a.test.mjs"), SUITE_TEST.replace("9.1 · passes", "9.1 · edited"));
  await run(clone, [path.join("pkg", "a.test.mjs")]);
  assert.deepEqual(readTestRun(clone, head), kept);
});

test("4.42 · the reader gives a commit's latest result of each test kept for it, a later run overriding an earlier one, and nothing for a commit no run kept", async (t) => {
  const { clone, git, run } = fixture(t);
  const head = git(clone, "rev-parse", "HEAD");
  const files = [path.join("pkg", "a.test.mjs")];
  await run(clone, files);
  await run(clone, files, { FLIP: "fail" });
  const { readTestRun } = await import("./test-runs.mjs");
  const rows = readTestRun(clone, head);
  assert.equal(rows.length, 4, JSON.stringify(rows));
  assert.deepEqual(rows.find(({ name }) => name === "9.4 · flips"), { file: "pkg/a.test.mjs", name: "9.4 · flips", suites: ["outer"], status: "failed" });

  await run(clone, files);
  assert.equal(readTestRun(clone, head).find(({ name }) => name === "9.4 · flips").status, "passed");

  git(clone, "commit", "-q", "--allow-empty", "-m", "later");
  assert.deepEqual(readTestRun(clone, git(clone, "rev-parse", "HEAD")), []);
  assert.deepEqual(readTestRun(clone, "0".repeat(40)), []);
});
