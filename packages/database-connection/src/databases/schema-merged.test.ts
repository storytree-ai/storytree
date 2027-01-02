import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp, retryStep } from "@storytree/test-waits";

import { schemaMerged } from "./schema-merged.js";

test("1.29 · the schema counts as merged outside a checkout or in a bundle, or when its last change is on origin/main with nothing uncommitted", async (t: TestContext) => {
  const retryTest = { diagnostic: (message: string) => t.diagnostic(message), ...(t.filePath === undefined ? {} : { filePath: t.filePath }) };
  const unanswered = (error: unknown) => /did not answer/.test((error as { message?: unknown } | null | undefined)?.message as string);
  const read = (target: string) => retryStep(retryTest, "schemaMerged", () => {
    const standing = schemaMerged(target);
    if (!standing.merged && /did not answer/.test(standing.why)) throw new Error(standing.why);
    return standing;
  }, { retries: 2, retryable: unanswered });
  const folder = mkdtempSync(path.join(tmpdir(), "schema-merged-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const file = path.join(folder, "schema.ts");
  const commit = (text: string) => {
    writeFileSync(file, text);
    git("add", "schema.ts");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", text);
  };
  const notMerged = async (why: RegExp, what?: string) => {
    const standing = await read(file);
    assert.equal(standing.merged, false, what);
    assert.match(standing.merged ? "" : standing.why, why, what);
  };
  try {
    writeFileSync(file, "a");
    assert.deepEqual(await read(file), { merged: true }, "released code, outside a checkout");
    assert.deepEqual(await read(path.join(folder, "gone.ts")), { merged: true }, "a bundle, with no schema file on disk");

    git("init", "-q", "-b", "work");
    await notMerged(/not committed/);
    writeFileSync(path.join(folder, ".gitignore"), "dist/\n");
    mkdirSync(path.join(folder, "dist"));
    writeFileSync(path.join(folder, "dist", "main.mjs"), "a");
    assert.deepEqual(await read(path.join(folder, "dist", "main.mjs")), { merged: true }, "a bundle built into a folder its checkout ignores");
    commit("a");
    await notMerged(/origin\/main cannot be read/);
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    assert.deepEqual(await read(file), { merged: true }, "its last change is on origin/main");

    writeFileSync(file, "ab");
    await notMerged(/uncommitted/);
    commit("ab");
    await notMerged(/not on origin\/main/, "a branch's own commit");

    writeFileSync(path.join(folder, "other.ts"), "x");
    git("add", "other.ts");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "other");
    git("update-ref", "refs/remotes/origin/main", "HEAD~1");
    assert.deepEqual(await read(file), { merged: true }, "main holds the schema change, and the branch has moved on in other files");
  } finally {
    await removeTemp(folder);
  }
});

const SLOW_LIMIT_MS = 1500;
const SLOW_GIT = ["#!/bin/sh", 'if [ "$3 $4" = "$SLOW_GIT_CALL" ]; then exec sleep 60; fi', 'PATH="$REAL_PATH" exec git "$@"', ""].join("\n");

for (const slowed of ["rev-parse --show-toplevel", "check-ignore --quiet", "ls-files --error-unmatch", "status --porcelain", "rev-parse --verify", "merge-base --is-ancestor"]) {
  test(`1.29 · a git call (${slowed}) that does not answer within its time limit gives merged false saying git did not answer, and does not throw`, { skip: process.platform === "win32" && "platform:posix: the stand-in git is a shell script" }, async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "schema-merged-slow-"));
    try {
      const bin = path.join(folder, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "git"), SLOW_GIT);
      chmodSync(path.join(bin, "git"), 0o755);
      const repo = path.join(folder, "repo");
      mkdirSync(repo);
      const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      git("init", "-q", "-b", "work");
      writeFileSync(path.join(repo, "schema.ts"), "a");
      git("add", "schema.ts");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const env = (call: string): NodeJS.ProcessEnv => ({ ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, REAL_PATH: process.env.PATH ?? "", SLOW_GIT_CALL: call });
      assert.deepEqual(schemaMerged(path.join(repo, "schema.ts"), { env: env("none"), timeoutMs: SLOW_LIMIT_MS }), { merged: true }, "with no slow call, its last change is on origin/main");
      const standing = schemaMerged(path.join(repo, "schema.ts"), { env: env(slowed), timeoutMs: SLOW_LIMIT_MS });
      assert.equal(standing.merged, false);
      assert.match(standing.merged ? "" : standing.why, /did not answer/);
    } finally {
      await removeTemp(folder);
    }
  });
}
