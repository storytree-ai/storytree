import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";

const RULE = "storytree/no-non-excluding-lock";
const DIAGNOSTIC = "a lock stand-in that calls its function without waiting on an earlier caller never makes a second caller wait, so concurrent callers interleave whenever a step under it awaits (escape_a68ab6d46f4a): chain each caller on the previous one, or run one caller at a time";
const lineOf = (code) => code.split("\n").findIndex((text) => /=>|function\s*\(/.test(text)) + 1;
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
const plain = (code) => ({ code });
const source = (code) => ({ code, file: "packages/x/src/case.mjs" });
const typed = (code) => ({ code, file: "packages/x/src/case.ts" });

test("8.51 · storytree/no-non-excluding-lock refuses a lock, locked or mutex named function that calls its parameter before any await or .then( call, its message naming escape_a68ab6d46f4a and the fix; chained, awaiting, queued, differently named and parameter-free ones pass", () => {
  lint({
    valid: [
      plain(`const stand = {
  lock: (fn) => { const run = tail.then(async () => { await fn(); }); tail = run.catch(() => {}); return run; },
};`),
      plain(`const stand = {
  withLock: async (fn) => { await previous; return fn(); },
};`),
      plain(`const stand = {
  lock: (fn) => queue.then(fn),
};`),
      plain(`const stand = {
  lock: (fn) => tail.then(() => 1).then(() => fn()),
};`),
      plain(`const stand = {
  clock: async (fn) => fn(),
};`),
      plain(`const stand = {
  blocker: (fn) => fn(),
};`),
      plain(`const stand = {
  unlock: (fn) => fn(),
};`),
      plain(`const stand = {
  lock: async () => { events.push("lock"); },
};`),
      source(`let tail = Promise.resolve();
const stand = {
  lock: (fn) => {
    const run = tail.then(async () => { events.push("lock"); await fn(); events.push("unlock"); });
    tail = run.catch(() => {});
    return run;
  },
};`),
    ],
    invalid: [
      plain(`const events = [];
const stand = {
  lock: async (fn) => { events.push("lock"); await fn(); events.push("unlock"); },
};`),
      plain(`const withLock = async (fn) => fn();`),
      plain(`const stand = {
  lock: (fn) => fn(),
};`),
      plain(`let mutex;
mutex = async function (work) { log(); return work(); };`),
      source(`const stand = {
  runLocked: async (fn) => {
    events.push("lock");
    await fn();
    events.push("unlock");
  },
};`),
      typed(`const stand = {
  locked: async (fn: () => Promise<void>) => {
    await fn();
  },
};`),
    ],
  });
});
