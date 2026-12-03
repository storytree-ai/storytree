// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-swallowed-assert"];
const RULE = "storytree/no-swallowed-assert";
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shaped = (messageId, data = {}) => new RegExp(`^${rule.meta.messages[messageId].split(/\{\{\s*(\w+)\s*\}\}/).map((part, at) => at % 2 === 0 ? escaped(part) : data[part] === undefined ? "[\\s\\S]+?" : escaped(String(data[part]))).join("")}$`);
const lint = ({ valid, invalid }, extension = "mjs") => {
  const cases = [...valid.map((entry) => ({ errors: [], ...(typeof entry === "string" ? { code: entry } : entry) })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, filename = `packages/x/src/case.${extension}` }) => ({ file: filename, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, errors } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), errors.map(({ line }) => line), `case ${index}: ${code}`);
    hits.forEach((hit, at) => {
      const { messageId, data, message } = errors[at];
      assert.match(hit.message, message ?? shaped(messageId, data), `case ${index}: ${code}`);
    });
  });
};

const FAIL = [
  `import assert from "node:assert/strict";`,
  `import { test } from "node:test";`,
  `const run = async () => { throw new Error("boom"); };`,
  `test("3.1 swallowed", async () => {`,
  `  try { await run(); } catch (error) {`,
  `    assert.match(error.message, /boom/);`,
  `  }`,
  `});`,
  `test("3.2 rethrown", async () => {`,
  `  try { await run(); } catch (error) { assert.match(error.message, /boom/); throw error; }`,
  `});`,
  `test("3.3 deferred", async () => {`,
  `  try { await run(); } catch (error) { setTimeout(() => assert.ok(error)); }`,
  `  assert.ok(true);`,
  `});`,
  "",
].join("\n");

const OTHER_CALLEES = [
  `import { equal } from "node:assert/strict";`,
  `import { test } from "node:test";`,
  `const run = (): void => { throw new Error("boom"); };`,
  `test("3.4 t.assert", (t) => {`,
  `  try { run(); } catch (error) { t.assert.ok(error); }`,
  `});`,
  `test("3.5 named import", () => {`,
  `  try { run(); } catch (error: unknown) { equal((error as Error).message, "boom"); }`,
  `});`,
  "",
].join("\n");

const swallowed = (line, callee) => ({ messageId: "swallowed", line, data: { callee } });

test("8.14 · storytree/no-swallowed-assert refuses, in a test file, an assertion call (assert.match, t.assert.ok, a named node:assert import) in a catch block that does not rethrow, at the assertion's line, its message naming the call and assert.rejects or assert.throws; a catch that rethrows, an assertion in a function written inside the catch and the same code in a file that is not a test file pass", () => {
  assert.match(rule?.meta?.messages?.swallowed ?? "", /assert\.rejects or assert\.throws/);

  lint({
    valid: [
      { code: FAIL, filename: "packages/b/src/fail.mjs" },
      { code: OTHER_CALLEES, filename: "packages/b/src/other.ts" },
    ],
    invalid: [
      { code: FAIL, filename: "packages/b/src/fail.test.mjs", errors: [swallowed(6, "assert.match")] },
      { code: OTHER_CALLEES, filename: "packages/b/src/other.test.ts", errors: [swallowed(5, "t.assert.ok"), swallowed(8, "equal")] },
    ],
  }, "ts");

  lint({
    valid: [],
    invalid: [{ code: FAIL, filename: "packages/b/src/fail.test.mjs", errors: [{ line: 6, message: /^assert\.match sits in a catch block that does not rethrow.*use assert\.rejects or assert\.throws instead/ }] }],
  });
});
