import assert from "node:assert/strict";
import { execFile, type ExecFileOptions } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const rowDetailFolder = fileURLToPath(new URL("../../../map-renderer/testing/row-detail", import.meta.url));
const checkout = path.resolve(rowDetailFolder, "../../../..");
const exec = promisify(execFile);
const captureTimeout = 360_000;
const run = (file: string, args: string[], options: ExecFileOptions) => {
  const result = exec(file, args, { ...options, encoding: "utf8" });
  result.child.stderr?.pipe(process.stderr, { end: false });
  return result;
};

test("7.2, 7.8 · in a real browser, a running session's subagent waits behind its \"+N\" while every row's detail starts closed, and its expander shows its worktrees, no Running or Files block, and the subagent beneath it", { timeout: captureTimeout + 20_000 }, async () => {
  const { stdout } = await run(process.execPath, ["--import", "tsx", path.join(rowDetailFolder, "capture.mjs"), "--smoke"],
    { cwd: checkout, timeout: captureTimeout, env: { ...process.env, CAPTURE_CHANNEL: process.env.CAPTURE_CHANNEL ?? "chrome" } });
  const summary = JSON.parse(stdout.trim().split("\n").findLast(line => line.startsWith("{"))!);
  assert.deepEqual(summary, { closed: 2, folded: 0, children: 1, worktrees: 3, blocks: ["Worktrees"] });
});
