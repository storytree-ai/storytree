import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-polynomial-prefix-regex"];
const RULE = "storytree/no-polynomial-prefix-regex";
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
const refused = (code) => ({ code, errors: [{ messageId: "polynomialPrefix", line: 1 }] });

test("8.56 · storytree/no-polynomial-prefix-regex refuses an unanchored regex (a literal, or new RegExp of a string literal) whose literal prefix the repeating quantifier after it can re-match (PR #1822's pre-fix github.com remote regex), once, its message naming the prefix; its start-anchored form, a sticky form, a quantifier that comes last, /\\n\\s*\\n/ and a match-anything quantifier pass", () => {
  assert.ok(rule?.meta?.messages?.polynomialPrefix, "the rule has a polynomialPrefix message");
  assert.match(rule.meta.messages.polynomialPrefix, /\{\{\s*prefix\s*\}\}/);
  assert.match(rule.meta.messages.polynomialPrefix, /\{\{\s*quantifier\s*\}\}/);

  const pre = String.raw`/github\.com(?:-[\w.-]+)?[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/`;
  lint({
    valid: [
      String.raw`export const anchored = /^(?:git@|https:\/\/)?github\.com(?:-[\w.-]+)?[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;`,
      `export const sticky = ${pre.slice(0, -1)}/y;`,
      String.raw`export const last = /github\.com-[\w.-]+/;`,
      String.raw`export const blank = /\n\s*\n/;`,
      String.raw`export const assertion = /knowledge-core.*no package/;`,
    ],
    invalid: [
      refused(`export const remote = ${pre};`),
      refused(String.raw`export const remote = new RegExp("github\\.com(?:-[\\w.-]+)?[:/]+([\\w.-]+)\\/([\\w.-]+?)(?:\\.git)?\\/?$");`),
    ],
  });

  const [hit] = oxlint.ruleHits([{ file: "packages/x/src/case.mjs", text: `export const remote = ${pre};` }])[0].filter(({ rule: id }) => id === RULE);
  assert.match(hit.message, /github\.com/);
});
