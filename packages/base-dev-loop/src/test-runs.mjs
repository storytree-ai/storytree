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

function keptLog(root) {
  const commit = git(root, "rev-parse", "HEAD")?.trim();
  const status = git(root, "status", "--porcelain");
  if (!commit || status === undefined) return;
  if (status.split("\n").some((line) => line !== "" && !/^\S+\s+"?\.pgtest(\/|"?$)/.test(line))) return;
  const file = logFor(root, commit);
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

export function recordTestRun(root, tests) {
  tests = tests.filter(({ suite }) => !suite);
  if (tests.length === 0) return;
  const file = keptLog(root);
  if (!file) return;
  appendFileSync(file, tests.map(({ file: from, test, suites, result }) => `${JSON.stringify({ file: from, name: test, suites, status: STATUS[result] })}\n`).join(""));
}

export function recordEmptyRun(root) {
  const file = keptLog(root);
  if (file) appendFileSync(file, "");
}

export function testRunKept(root, commit) {
  const file = logFor(root, commit);
  return file !== undefined && existsSync(file);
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
