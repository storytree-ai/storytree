import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-unscoped-pg-stat-activity";
const DIAGNOSTIC = "reads pg_stat_activity in a test without narrowing to the test's own connections, so a parallel test's same statement, another test file's connection to a shared database or a background worker matches it (escape_2aa8fe44730d): narrow the WHERE by its pids, pg_blocking_pids of its holder or its application_name; backend_type = 'client backend' narrows only beside datname or usename = $n bound to the test's own database or role";
const HEAD = `import assert from "node:assert/strict";\n`;
const lineOf = (code) => code.split("\n").findIndex((text) => text.includes("const sql") || text.includes(".query")) + 1;
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, refused: false })), ...invalid.map((entry) => ({ ...entry, refused: true }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file: file ?? "packages/x/src/case.test.mjs", text: code })));
  assert.equal(results.length, cases.length);
  const found = results.map((all) => all.filter(({ rule: id }) => id === RULE));
  found.forEach((hits, index) => {
    const { code, refused } = cases[index];
    assert.deepEqual(hits.map(({ line }) => line), refused ? [lineOf(code)] : [], `case ${index}: ${code}`);
  });
  found.forEach((hits, index) => hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index}: ${cases[index].code}`)));
};
const TABLE = ["pg", "stat", "activity"].join("_");
const fill = (sql) => sql.replaceAll("@T@", TABLE).replaceAll("@U@", TABLE.toUpperCase());
const quoted = (sql, file) => ({ code: `${HEAD}const sql = "${fill(sql)}";\nassert.ok(sql);\n`, ...(file === undefined ? {} : { file }) });
const called = (sql, binding, file, typed = "") => ({ code: `${HEAD}const name = "x";\nconst rows = await db.query${typed}("${fill(sql)}", ${binding});\nassert.ok(rows);\n`, ...(file === undefined ? {} : { file }) });
const template = (sql, file) => ({ code: `${HEAD}const x = 1;\nconst sql = \`${fill(sql)}\`;\nassert.ok(sql);\n`, ...(file === undefined ? {} : { file }) });

const PRE_FIX_3_24 = "SELECT count(*) FROM @T@ WHERE datname = 'storytree-activity' AND pid <> $1 AND state = 'active' AND query LIKE '%pg_advisory_xact_lock(hashtext(''storytree.activity''), hashtext($1))%'";
const FIXED_3_24 = "SELECT count(*) FROM @T@ WHERE datname = 'storytree-activity' AND pg_blocking_pids(pid) @> ARRAY[$1]::int[] AND state = 'active' AND query LIKE '%pg_advisory_xact_lock(hashtext(''storytree.activity''), hashtext($1))%'";

const VALID = [
  quoted(FIXED_3_24),
  quoted("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND application_name = $2"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND backend_type = 'client backend'", "[name]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND backend_type = 'client backend'", "[projectDatabase(project)]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND backend_type = 'client backend'", "[`storytree_${name}`]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE usename = $1 AND backend_type = 'client backend'", "[name]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $2 AND backend_type = 'client backend'", '["x", name]'),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND usename = current_user AND backend_type = 'client backend'", "[name]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = current_database() AND usename = $1 AND backend_type = 'client backend'", "[name]"),
  called("SELECT COUNT(*)::int AS N FROM @U@ WHERE DATNAME = $1 AND BACKEND_TYPE = 'client backend'", "[name]"),
  called("SELECT state FROM @T@ WHERE state = 'idle in transaction' AND application_name LIKE $1", "[`storytree % ${process.pid}%`]"),
  quoted("SELECT state FROM @T@ WHERE pid = $1"),
  quoted("SELECT state FROM @T@ WHERE datname = $1 AND pid = ANY($2)"),
  quoted("SELECT state FROM @T@ WHERE pid IN (1, 2)"),
  quoted("select state from @T@ where application_name = $1"),
  template("SELECT state FROM @T@ WHERE pid = ${x}"),
  quoted("SELECT a.pid FROM pg_locks l JOIN @T@ a ON a.pid = l.pid WHERE l.granted = false"),
  quoted(PRE_FIX_3_24, "packages/x/src/case.ts"),
  quoted(PRE_FIX_3_24, "packages/x/src/case.mjs"),
  quoted("SELECT count(*) FROM pg_locks WHERE granted = false"),
  quoted("SELECT 1"),
];

const INVALID = [
  quoted(PRE_FIX_3_24),
  quoted(PRE_FIX_3_24, "packages/x/src/case.test.ts"),
  quoted("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1"),
  quoted("SELECT pid FROM @T@"),
  template("SELECT count(*) FROM @T@ WHERE state = ${state}"),
  template("SELECT count(*)\n  FROM @T@\n  WHERE state = ${state}"),
  quoted("SELECT application_name, backend_type FROM @T@ WHERE state = 'idle'"),
  quoted("select count(*) from @U@ where state = 'active'"),
  quoted("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND backend_type = 'client backend'"),
  quoted("SELECT count(*)::int AS n FROM @T@ WHERE datname = 'storytree-plan-usage' AND backend_type = 'client backend'"),
  quoted("SELECT count(*)::int AS n FROM @T@ WHERE datname = current_database() AND backend_type = 'client backend'"),
  quoted("SELECT count(*)::int AS n FROM @T@ WHERE usename = current_user AND backend_type = 'client backend'"),
  quoted("SELECT count(*)::int AS n FROM @T@ WHERE backend_type = 'client backend'"),
  quoted("SELECT pid FROM @T@ WHERE state = 'idle in transaction' AND datname = current_database() AND backend_type = 'client backend'"),
  template("SELECT count(*)\n  FROM @T@\n  WHERE state = ${x}\n    AND backend_type = 'client backend'"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND backend_type = 'client backend'", '["storytree-plan-usage"]', "packages/x/src/case.test.ts", "<{ n: number }>"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND backend_type = 'client backend'", "[`storytree-plan-usage`]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE usename = $1 AND backend_type = 'client backend'", '["storytree"]'),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $2 AND backend_type = 'client backend'", '[name, "storytree-plan-usage"]'),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1 AND backend_type = 'client backend'", "[]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = 'x' AND backend_type = 'client backend'", "[name]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = $1", "[name]"),
  called("SELECT count(*)::int AS n FROM @T@ WHERE datname = current_database() AND backend_type = 'client backend'", "[name]"),
];

test("8.60 · storytree/no-unscoped-pg-stat-activity refuses, in a test file, a string or template literal reading @T@ whose WHERE narrows by none of pg_blocking_pids, application_name, a pid equal to a parameter, ANY or IN list, or backend_type together with datname or usename = $n bound in the same call to a value that is not a fixed string (a pid <> exclusion, a query with no WHERE, backend_type alone or beside current_database(), current_user, a quoted name or a fixed-string or unseen binding are no narrowing), at its line, its message naming escape_2aa8fe44730d and the fix; one joining pg_locks, one so narrowed, and the same text outside a test file pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
