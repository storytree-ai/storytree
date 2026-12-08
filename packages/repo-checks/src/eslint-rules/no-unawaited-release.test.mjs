import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";

const RULE = "storytree/no-unawaited-release";
const DIAGNOSTIC = "an asynchronous release called without await lets the work finish while the resource is still held (escape_60677c3729bd): await or return it";
const lineOf = (code, needle) => code.split("\n").findIndex((line) => line.includes(needle)) + 1;
const refused = (code, needles = ["release("]) => ({ code, lines: needles.map((needle) => lineOf(code, needle)) });

test("8.52 · storytree/no-unawaited-release refuses bare release, unlock, close, stop and dispose identifiers and members in finally and calls in release loops, naming escape_60677c3729bd and to await or return them; awaited, returned, unrelated and non-release-loop calls pass", () => {
  const valid = [
    `async function run() { try { await work(); } finally { await release(); } }`,
    `function run() { try { work(); } finally { return release(); } }`,
    `async function run() { try { await work(); } finally { await resource.unlock(); } }`,
    `function run() { try { work(); } finally { return resource.close(); } }`,
    `async function run() { try { await work(); } finally { refresh(); } }`,
    `async function run() { try { await work(); } finally { releaseAll(); } }`,
    `function run() { release(); }`,
    `for (const one of tasks) one();`,
    `async function run() { for (const one of releases) await one(); }`,
    `function run() { for (const one of releases) return one(); }`,
  ];
  const invalid = [
    refused(`async function run() { try { await work(); } finally { release(); } }`),
    ...["unlock", "close", "stop", "dispose"].map((name) => refused(`async function run() { try { await work(); } finally { ${name}(); } }`, [`${name}();`])),
    ...["release", "unlock", "close", "stop", "dispose"].map((name) => refused(`async function run() { try { await work(); } finally { resource.${name}(); } }`, [`resource.${name}();`])),
    refused(`async function run() {
  try { await work(); } finally {
    if (failed) { resource.stop(); }
    else { try { await cleanup(); } finally { dispose(); } }
  }
}`, ["resource.stop();", "dispose();"]),
    refused(`for (const one of releases) one();`, ["one();"]),
    refused(`for (const one of releases.splice(0).reverse()) one();`, ["one();"]),
    refused(`for (const release of releases) { if (release) release(); }`, ["release(); }"]),
  ];
  const cases = [...valid.map((code) => ({ code, lines: [] })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code }) => ({ file: "packages/x/src/case.mjs", text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, lines } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), lines, `case ${index}: ${code}`);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index}: ${code}`));
  });
});
