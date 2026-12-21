import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/linux-only-test-skips";
const DIAGNOSTIC = "drives the Linux-only systemd-run shim (withFakeSystemdRun) with no skip in the test's options, so on a Windows runner its spawn throws ENOENT (escape_0b7456908214): give the test the platform skip its neighbours carry, { skip: NOT_WINDOWS }";
const HEAD = `import assert from "node:assert/strict";\nimport { test, it } from "node:test";\n`;
const lineOf = (code) => code.split("\n").findIndex((text) => text.includes("@@")) + 1;
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, refused: false })), ...invalid.map((entry) => ({ ...entry, refused: true }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file: file ?? "packages/x/src/case.test.mjs", text: code.replace("@@", "") })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, refused } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), refused ? [lineOf(code)] : [], `case ${index}: ${code}`);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index}: ${code}`));
  });
};
const make = (body, file) => ({ code: `${HEAD}const x = 1;\n${body}\n`, ...(file === undefined ? {} : { file }) });
const CALL = `await withFakeSystemdRun("exit 0", async (box) => {\n    assert.ok(box);\n  });`;

const VALID = [
  make(`@@test("a", { skip: NOT_WINDOWS }, async () => {\n  ${CALL}\n});`),
  make(`@@test("a", { skip: process.platform === "win32" ? "platform:win32: the prep launcher runs systemd-run" : false }, async () => {\n  ${CALL}\n});`),
  make(`@@test("a", { timeout: 1000, skip: NOT_WINDOWS }, async () => {\n  ${CALL}\n});`),
  make(`@@it("a", { skip: NOT_WINDOWS }, async () => {\n  ${CALL}\n});`),
  make(`@@test("a", async () => {\n  assert.ok(true);\n});`),
  make(`@@test("a", { timeout: 1000 }, async () => {\n  assert.ok(true);\n});`),
  make(`@@test("a", { skip: NOT_WINDOWS }, async () => {\n  await withRunner(async () => {\n    ${CALL}\n  });\n});`),
  make(`async function helper() {\n  ${CALL}\n}\n@@test("a", async () => {\n  await helper();\n});`),
  make(`@@test("a", async () => {\n  ${CALL}\n});`, "packages/x/src/case.mjs"),
  make(`@@test("a", async () => {\n  ${CALL}\n});`, "packages/x/src/case.ts"),
];

const INVALID = [
  make(`@@test("a", async () => {\n  ${CALL}\n});`),
  make(`@@test("a", { timeout: 1000 }, async () => {\n  ${CALL}\n});`),
  make(`@@test("a", async () => {\n  await withRunner(async () => {\n    ${CALL}\n  });\n});`),
  make(`@@it("a", async () => {\n  ${CALL}\n});`),
  make(`@@it("a", { timeout: 1000 }, async () => {\n  ${CALL}\n});`),
  make(`@@test("a", async () => {\n  ${CALL}\n});`, "packages/x/src/case.test.ts"),
  make(`@@test("a", { timeout: 1000 }, async () => {\n  await withRunner(async () => {\n    ${CALL}\n  });\n});`, "packages/x/src/case.test.ts"),
];

test("8.61 · storytree/linux-only-test-skips refuses, in a test file, a test or it call whose body calls withFakeSystemdRun (a Linux-only systemd-run shim) and whose options carry no skip, at the call's line, its message naming escape_0b7456908214 and the fix (the platform skip its neighbours carry); one with a skip in its options, one not calling the helper, and the same code outside a test file pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
