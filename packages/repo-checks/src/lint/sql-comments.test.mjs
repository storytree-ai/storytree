import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { RULES } from "./index.mjs";
import { sqlCommentProblems } from "./sql-comments.mjs";

const GRANTS_PATH = "packages/library-host/src/cloud-session-leases-grants.sql";
const GRANTS = readFileSync(fileURLToPath(new URL(`../../../../${GRANTS_PATH}`, import.meta.url)), "utf8");

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function commit(root, message) {
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);
}

async function problemsOf(t, { base, branch }) {
  const root = mkdtempSync(path.join(tmpdir(), "sql-comments-"));
  t.after(() => removeTemp(root));
  git(root, "init", "-q");
  write(root, "README.md", "base\n");
  for (const [file, text] of Object.entries(base ?? {})) write(root, file, text);
  commit(root, "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  for (const [file, text] of Object.entries(branch)) write(root, file, text);
  commit(root, "branch");
  return sqlCommentProblems(root);
}

test("14.16 · a -- line comment and a /* … */ block comment on added lines of a .sql file are refused, each naming its file and line", async (t) => {
  const grant = GRANTS.split("\n").findIndex((line) => line.startsWith("GRANT USAGE ON SCHEMA"));
  const lines = GRANTS.split("\n");
  lines[grant] += " -- trailing note";
  const text = [
    "-- grants the cloud role what it needs",
    "/* first line of a block",
    "   second line of a block */",
    ...lines,
  ].join("\n");
  const problems = await problemsOf(t, { branch: { [GRANTS_PATH]: text } });
  assert.equal(problems.length, 3, problems.join("\n"));
  assert.ok(problems[0].includes(`${GRANTS_PATH}:1`), problems[0]);
  assert.ok(problems[1].includes(`${GRANTS_PATH}:2`), problems[1]);
  assert.ok(problems[2].includes(`${GRANTS_PATH}:${grant + 4}`), problems[2]);
});

test("14.16 · text inside '…' strings and \"…\" identifiers on added lines is not a comment", async (t) => {
  const text = [
    "SELECT 'a -- b' AS dashes, 'x /* y */ z' AS block;",
    "SELECT 'it''s -- not a comment' AS escaped;",
    "GRANT CONNECT ON DATABASE \"storytree--leases\" TO :\"cloud_role\";",
    "SELECT \"a /* b */ c\" FROM t;",
    GRANTS,
  ].join("\n");
  const problems = await problemsOf(t, { branch: { [GRANTS_PATH]: text } });
  assert.deepEqual(problems, []);
});

test("14.16 · a comment already on origin/main passes while one the branch adds to the same .sql file is refused", async (t) => {
  const file = "packages/library-host/src/old.sql";
  const base = "-- old note\nSELECT 1;\n/* old block */\nSELECT 2;\n";
  const branch = `${base}SELECT 3; -- new note\n`;
  const problems = await problemsOf(t, { base: { [file]: base }, branch: { [file]: branch } });
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.ok(problems[0].includes(`${file}:5`), problems[0]);
  const untouched = await problemsOf(t, { base: { [file]: base }, branch: { "other.txt": "x\n" } });
  assert.deepEqual(untouched, []);
});

test("14.16 · pnpm lint registers the rule as sql-comments with sqlCommentProblems", () => {
  const rule = RULES.find(({ name }) => name === "sql-comments");
  assert.ok(rule, `RULES names: ${RULES.map(({ name }) => name).join(", ")}`);
  assert.equal(rule.problems, sqlCommentProblems);
});

test("14.21 · with no origin/main, sqlCommentProblems returns exactly the kept .sql file's problem when another tracked offending .sql file is deleted from disk and the deletion is not staged", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "sql-comments-deleted-"));
  t.after(() => removeTemp(root));
  git(root, "init", "-q");
  const offending = "SELECT 1;\n-- a note\n";
  write(root, "packages/gone/src/gone.sql", offending);
  write(root, "packages/kept/src/kept.sql", offending);
  commit(root, "base");
  rmSync(path.join(root, "packages/gone/src/gone.sql"));

  const problems = await sqlCommentProblems(root);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.ok(problems[0].startsWith("packages/kept/src/kept.sql:2 SQL comment: "), problems[0]);
});
