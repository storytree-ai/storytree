import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp, retryStep } from "@storytree/test-waits";

import { schemaMerged } from "./schema-merged.js";

test("1.29 · the schema counts as merged outside a checkout or in a bundle, or when its last change is on origin/main with nothing uncommitted", async (t: TestContext) => {
  const retryTest = { diagnostic: (message: string) => t.diagnostic(message), ...(t.filePath === undefined ? {} : { filePath: t.filePath }) };
  const timedOut = (error: unknown) => (error as { code?: unknown } | null | undefined)?.code === "ETIMEDOUT";
  const read = (target: string) => retryStep(retryTest, "schemaMerged", () => schemaMerged(target), { retries: 2, retryable: timedOut });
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
