import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-rewritten-lease-teardown";
const DIAGNOSTIC = "rewrites a lease ticket's holder column in a test while no teardown in this file deletes that row by something the rewrite left alone, so the row outlives the test on the shared lease database and a rerun on the same Postgres finds its own leftover holding the key (escape_01ff787a356f): delete the rewritten row by its ticket in a finally";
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
const withFile = (file) => (file === undefined ? {} : { file });
const quoted = (update, teardown, file) => ({ code: `${HEAD}const sql = "${update}";\n${teardown === undefined ? "" : `const teardown = "${teardown}";\n`}assert.ok(sql);\n`, ...withFile(file) });
const template = (update, teardown, file) => ({ code: `${HEAD}const x = 1;\nconst sql = \`${update}\`;\n${teardown === undefined ? "" : `const teardown = \`${teardown}\`;\n`}assert.ok(sql);\n`, ...withFile(file) });

const REWRITE_PID = "UPDATE lease_tickets SET pid = $1 WHERE ticket = $2";
const INSTANCE_TEARDOWN = "DELETE FROM lease_tickets WHERE key LIKE 'question-prep%' AND pid = $1";
const BY_TICKET = "DELETE FROM lease_tickets WHERE ticket = $1";
const BY_KEY = "DELETE FROM lease_tickets WHERE key = $1";

const VALID = [
  quoted(REWRITE_PID, BY_TICKET),
  quoted(REWRITE_PID, BY_KEY),
  quoted("UPDATE lease_tickets SET since = now() WHERE ticket = $1"),
  quoted("UPDATE lease_tickets SET held_at = now(), since = now() WHERE ticket = $1"),
  quoted("UPDATE lease_tickets SET since = $1 WHERE key = $2 AND pid IN (31, 32)"),
  quoted("UPDATE lease_tickets SET since = $1 WHERE key = $2 AND pid IN (31, 32)", INSTANCE_TEARDOWN),
  quoted("UPDATE lease_tickets SET session = $1 WHERE ticket = $2", BY_KEY),
  template(REWRITE_PID.replace("$1", "${x}"), BY_TICKET),
  quoted(REWRITE_PID, undefined, "packages/x/src/case.ts"),
  quoted(REWRITE_PID, undefined, "packages/x/src/case.mjs"),
  quoted(REWRITE_PID, INSTANCE_TEARDOWN, "packages/x/src/case.mjs"),
  quoted("SELECT pid FROM lease_tickets WHERE ticket = $1"),
  quoted("UPDATE other_table SET pid = $1 WHERE ticket = $2"),
];

const INVALID = [
  quoted(REWRITE_PID),
  quoted(REWRITE_PID, INSTANCE_TEARDOWN),
  quoted("UPDATE lease_tickets SET session = $1 WHERE ticket = $2", "DELETE FROM lease_tickets WHERE session = $1"),
  quoted("UPDATE lease_tickets SET pid = $1, session = $2 WHERE ticket = $3", "DELETE FROM lease_tickets WHERE session = $1"),
  quoted(REWRITE_PID, "DELETE FROM lease_tickets WHERE key = $1 AND pid = $2"),
  quoted(REWRITE_PID, "DELETE FROM lease_tickets"),
  quoted(REWRITE_PID, "DELETE FROM lease_tickets WHERE since < $1"),
  quoted(REWRITE_PID, "DELETE FROM other_table WHERE ticket = $1"),
  template(REWRITE_PID.replace("$1", "${x}")),
  quoted(REWRITE_PID, undefined, "packages/x/src/case.test.ts"),
];

test("8.62 · storytree/no-rewritten-lease-teardown refuses, in a test file, a string or template literal that UPDATEs lease_tickets setting a holder column (key, session, machine, pid or reason) when no literal in the same file DELETEs FROM lease_tickets with a WHERE that names ticket or a holder column and names none of the columns the file's updates set, at the update's line, its message naming escape_01ff787a356f and the fix (delete the rewritten row by its ticket in a finally); an update setting only other columns, one whose file deletes by ticket or by an unrewritten column, and the same text outside a test file pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
