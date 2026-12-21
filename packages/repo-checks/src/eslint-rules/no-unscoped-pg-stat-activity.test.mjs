import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-unscoped-pg-stat-activity";
const DIAGNOSTIC = "reads pg_stat_activity in a test without narrowing to the test's own connections, so a parallel test's same statement or a background worker matches it (escape_2aa8fe44730d): narrow the WHERE by its pids, pg_blocking_pids of its holder, its application_name, or backend_type = 'client backend'";
const HEAD = `import assert from "node:assert/strict";\n`;
const lineOf = (code) => code.split("\n").findIndex((text) => text.includes("const sql")) + 1;
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, refused: false })), ...invalid.map((entry) => ({ ...entry, refused: true }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file: file ?? "packages/x/src/case.test.mjs", text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, refused } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), refused ? [lineOf(code)] : [], `case ${index}: ${code}`);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index}: ${code}`));
  });
};
const quoted = (sql, file) => ({ code: `${HEAD}const sql = "${sql}";\nassert.ok(sql);\n`, ...(file === undefined ? {} : { file }) });
const template = (sql, file) => ({ code: `${HEAD}const x = 1;\nconst sql = \`${sql}\`;\nassert.ok(sql);\n`, ...(file === undefined ? {} : { file }) });

const PRE_FIX_3_24 = "SELECT count(*) FROM pg_stat_activity WHERE datname = 'storytree-activity' AND pid <> $1 AND state = 'active' AND query LIKE '%pg_advisory_xact_lock(hashtext(''storytree.activity''), hashtext($1))%'";
const FIXED_3_24 = "SELECT count(*) FROM pg_stat_activity WHERE datname = 'storytree-activity' AND pg_blocking_pids(pid) @> ARRAY[$1]::int[] AND state = 'active' AND query LIKE '%pg_advisory_xact_lock(hashtext(''storytree.activity''), hashtext($1))%'";

const VALID = [
  quoted(FIXED_3_24),
  quoted("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND application_name = $2"),
  quoted("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'"),
  quoted("SELECT state FROM pg_stat_activity WHERE pid = $1"),
  quoted("SELECT state FROM pg_stat_activity WHERE datname = $1 AND pid = ANY($2)"),
  quoted("SELECT state FROM pg_stat_activity WHERE pid IN (1, 2)"),
  quoted("select state from pg_stat_activity where application_name = $1"),
  template("SELECT state FROM pg_stat_activity WHERE pid = ${x}"),
  template("SELECT count(*)\n  FROM pg_stat_activity\n  WHERE state = ${x}\n    AND backend_type = 'client backend'"),
  quoted("SELECT a.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE l.granted = false"),
  quoted(PRE_FIX_3_24, "packages/x/src/case.ts"),
  quoted(PRE_FIX_3_24, "packages/x/src/case.mjs"),
  quoted("SELECT count(*) FROM pg_locks WHERE granted = false"),
  quoted("SELECT 1"),
];

const INVALID = [
  quoted(PRE_FIX_3_24),
  quoted(PRE_FIX_3_24, "packages/x/src/case.test.ts"),
  quoted("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1"),
  quoted("SELECT pid FROM pg_stat_activity"),
  template("SELECT count(*) FROM pg_stat_activity WHERE state = ${state}"),
  template("SELECT count(*)\n  FROM pg_stat_activity\n  WHERE state = ${state}"),
  quoted("SELECT application_name, backend_type FROM pg_stat_activity WHERE state = 'idle'"),
  quoted("select count(*) from PG_STAT_ACTIVITY where state = 'active'"),
];

test("8.60 · storytree/no-unscoped-pg-stat-activity refuses, in a test file, a string or template literal reading pg_stat_activity whose WHERE narrows by none of pg_blocking_pids, application_name, backend_type or a pid equal to a parameter, ANY or IN list (a pid <> exclusion and a query with no WHERE are no narrowing), at its line, its message naming escape_2aa8fe44730d and the fix; one joining pg_locks, one so narrowed, and the same text outside a test file pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
