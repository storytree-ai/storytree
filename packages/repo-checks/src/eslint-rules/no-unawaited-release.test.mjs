import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-unawaited-release";
const DIAGNOSTIC = "an asynchronous release called without await lets the work finish while the resource is still held (escape_60677c3729bd): await or return it";
const SOURCE = "packages/x/src/case.mjs";
const lineOf = (code, needle) => code.split("\n").findIndex((line) => line.includes(needle)) + 1;
const source = (code, file = SOURCE) => ({ code, file });
const refused = (code, needles = ["release();"]) => ({ code, lines: needles.map((needle) => lineOf(code, needle)) });
const hitLines = (code) => oxlint.ruleHits([{ file: SOURCE, text: code }])[0].filter(({ rule: id }) => id === RULE).map(({ line }) => line);

test("8.52 · in non-test source storytree/no-unawaited-release refuses bare local release, unlock, close, stop and dispose calls in finally when their binding came from an awaited acquisition, including a conditional awaited branch, and calls in release loops; awaited, returned, unbound, synchronous, member, test-file and non-release-loop calls pass", () => {
  const valid = [
    source(`async function run() { const release = await acquireHeavyLock(); try { await work(); } finally { await release(); } }`),
    source(`async function run() { const release = await acquireHeavyLock(); try { await work(); } finally { return release(); } }`),
    source(`async function run() { try { await work(); } finally { release(); } }`),
    source(`async function run() { const release = acquireHeavyLock(); try { await work(); } finally { release(); } }`),
    source(`async function run() { const client = acquireClient(); try { await work(); } finally { client.release(); } }`),
    source(`async function run() { const resource = await acquireResource(); try { await work(); } finally { resource.stop(); } }`),
    source(`async function run() { const release = await acquireHeavyLock(); try { await work(); } finally { release(); } }`, "packages/x/src/case.test.mjs"),
    source(`async function run() { try { await work(); } finally { releaseAll(); } }`),
    source(`for (const one of tasks) one();`),
    source(`async function run() { for (const one of releases) await one(); }`),
    source(`function run() { for (const one of releases) return one(); }`),
  ];
  const invalid = [
    refused(`async function runHeavyCommand(what) {
  const release = await acquireHeavyLock({ what });
  try { await work(); } finally { release(); }
}`),
    refused(`async function asynchronous() {
  const release = await acquireHeavyLock();
  try { await work(); } finally { release(); }
}
async function synchronous() {
  const release = acquireHeavyLock();
  try { await work(); } finally { release(); }
}`),
    refused(`async function outer() {
  const release = await acquireHeavyLock();
  try { await work(); } finally { release(); }
  function inner() {
    const release = acquireHeavyLock();
    try { work(); } finally { release(); }
  }
}`),
    ...["unlock", "close", "stop", "dispose"].map((name) => refused(`async function run() { const ${name} = await acquireHold(); try { await work(); } finally { ${name}(); } }`, [`${name}();`])),
    refused(`async function runGate({ unready, hold, root, stopped }) {
  const release = unready ? () => {} : await hold({ root, what: "pnpm gate", stopped });
  try { return await work(); } finally { release(); }
}`),
    refused(`async function run() {
  const stop = await acquireStop();
  const dispose = await acquireDispose();
  try { await work(); } finally {
    if (failed) { stop(); }
    else { try { await cleanup(); } finally { dispose(); } }
  }
}`, ["if (failed) { stop(); }", "dispose();"]),
    refused(`for (const one of releases) one();`, ["one();"]),
    refused(`for (const one of releases.splice(0).reverse()) one();`, ["one();"]),
    refused(`for (const release of releases) { if (release) release(); }`, ["release(); }"]),
  ];
  const cases = [...valid.map((entry) => ({ ...entry, lines: [] })), ...invalid.map((entry) => ({ file: SOURCE, ...entry }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, file, lines } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), lines, `case ${index} (${file}): ${code}`);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index} (${file}): ${code}`));
  });
});

test("8.52 · a synchronous block-scoped release shadows an awaited outer release only within its block", () => {
  const code = `async function run() {
  const release = await acquireHeavyLock();
  {
    const release = acquireHeavyLock();
    try { work(); } finally { release(); }
  }
  try { await work(); } finally { release(); }
}`;
  assert.deepEqual(hitLines(code), [7], code);
});

test("8.52 · an awaited block-scoped release shadows a synchronous outer release only within its block", () => {
  const code = `async function run() {
  const release = acquireHeavyLock();
  {
    const release = await acquireHeavyLock();
    try { await work(); } finally { release(); }
  }
  try { work(); } finally { release(); }
}`;
  assert.deepEqual(hitLines(code), [5], code);
});

test("8.52 · a no-init var redeclaration does not replace release's awaited acquisition", () => {
  const code = `async function run() {
  var release = await acquire();
  var release;
  try { await work(); } finally { release(); }
}`;
  assert.deepEqual(hitLines(code), [4], code);
});

test("8.52 · a release call is judged by the binding in force at the call, so a later var redeclaration with an awaited acquisition does not change an earlier call's verdict", () => {
  const code = `async function f() {
  var release = syncThing();
  try { work(); } finally { release(); }
  var release = await acquire();
}`;
  assert.deepEqual(hitLines(code), [], code);
});

test("8.52 · a release call after an awaited var acquisition is refused even when a later synchronous var redeclaration follows the call", () => {
  const code = `async function f() {
  var release = await acquire();
  try { work(); } finally { release(); }
  var release = syncThing();
}`;
  assert.deepEqual(hitLines(code), [3], code);
});

test("8.52 · a release call after a synchronous var redeclaration that replaced an awaited acquisition is allowed", () => {
  const code = `async function f() {
  var release = await acquire();
  var release = syncThing();
  try { work(); } finally { release(); }
}`;
  assert.deepEqual(hitLines(code), [], code);
});

test("8.52 · a later plain assignment of an awaited acquisition to a declared release is refused at a bare release call in finally", () => {
  const code = `async function f() {
  let release;
  release = await acquire();
  try { work(); } finally { release(); }
}`;
  assert.deepEqual(hitLines(code), [4], code);
});
