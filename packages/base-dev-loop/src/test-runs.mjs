import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const STATUS = { pass: "passed", fail: "failed", skip: "skipped" };

function git(root, ...args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  } catch {
    return undefined;
  }
}

function logFor(root, commit) {
  const common = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")?.trim();
  return common ? path.join(common, "storytree", "test-runs", `${commit}.jsonl`) : undefined;
}

export function recordTestRun(root, tests) {
  const commit = git(root, "rev-parse", "HEAD")?.trim();
  const status = git(root, "status", "--porcelain");
  tests = tests.filter(({ suite }) => !suite);
  if (!commit || status === undefined || tests.length === 0) return;
  if (status.split("\n").some((line) => line !== "" && !/^\S+\s+"?\.pgtest(\/|"?$)/.test(line))) return;
  const file = logFor(root, commit);
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, tests.map(({ file: from, test, suites, result }) => `${JSON.stringify({ file: from, name: test, suites, status: STATUS[result] })}\n`).join(""));
}

export function readTestRun(root, commit) {
  const file = logFor(root, commit);
  if (!file || !existsSync(file)) return [];
  const latest = new Map();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line === "") continue;
    const row = JSON.parse(line);
    latest.set(JSON.stringify([row.file, row.suites, row.name]), row);
  }
  return [...latest.values()];
}
