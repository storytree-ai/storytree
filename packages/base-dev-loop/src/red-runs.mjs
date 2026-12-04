import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export function recordReds(root, { tests = [], unloaded = [], against }) {
  const failed = [...tests.filter((test) => test.result === "fail").map(({ file, name }) => ({ file, test: name })), ...unloaded.map((file) => ({ file, test: null }))];
  if (failed.length === 0) return;
  const at = new Date().toISOString();
  const git = (...args) => {
    try {
      return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
    } catch {
      return "";
    }
  };
  const head = git("rev-parse", "HEAD");
  const lines = failed.map((row) => `${JSON.stringify({ at, head, ...(against ? { against } : {}), ...row })}\n`).join("");
  const detached = head !== "" && git("symbolic-ref", "-q", "HEAD") === "";
  const common = head === "" || detached ? "" : git("rev-parse", "--path-format=absolute", "--git-common-dir");
  for (const file of [path.join(root, ".pgtest", "red-runs.jsonl"), ...(common === "" ? [] : [path.join(common, "storytree", "red-runs.jsonl")])]) {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, lines);
  }
  if (detached) return "reds kept only in .pgtest/red-runs.jsonl: HEAD is detached, so they were not added to the shared red-runs log the review reads; to see a red meant for review, run on a named branch (git worktree add -b <branch> <path>)";
}
