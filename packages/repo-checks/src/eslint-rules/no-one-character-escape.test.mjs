// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-one-character-escape"];
const RULE = "storytree/no-one-character-escape";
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
const refused = (code, count = 1) => ({ code, errors: Array.from({ length: count }, () => ({ messageId: "oneCharacterEscape", line: 1 })) });

test("8.12 · storytree/no-one-character-escape refuses a replace or replaceAll of a one-character string pattern other than backslash by a backslash-led string (replaceAll(\".\", \"\\\\.\")), each in a chain refused, its message naming js/incomplete-sanitization; a chain escaping backslash first, a pattern of two characters, a replacement without a backslash and a regex pattern pass", () => {
  assert.match(rule?.meta?.messages?.oneCharacterEscape ?? "", /js\/incomplete-sanitization/);

  lint({
    valid: [
      String.raw`export const slashes = (text: string): string => text.replaceAll("\\", "\\\\").replaceAll("'", "\\'");`,
      String.raw`export const dashed = (text: string): string => text.replaceAll(".", "-");`,
      String.raw`export const words = (text: string): string => text.replaceAll("ab", "\\ab");`,
      String.raw`export const fixture = "at.replaceAll(\".\", \"\\\\.\")";`,
      String.raw`export const dotted = (at: string): string => at.replace(/\./g, "\\.");`,
    ],
    invalid: [
      refused(String.raw`export const dotted = (at: string): RegExp => new RegExp(at.replaceAll(".", "\\."));`),
      refused(String.raw`export const first = (at: string): RegExp => new RegExp(at.replace(".", "\\."));`),
      refused(String.raw`export const slashed = (at: string): RegExp => new RegExp(at.replaceAll("/", "\\/"));`),
      refused(String.raw`export const quoted = (text: string): string => text.replaceAll("x", "\\x").replaceAll(".", "\\.");`, 2),
    ],
  }, "ts");

  lint({
    valid: [String.raw`export const slashes = (text) => text.replaceAll("\\", "\\\\").replaceAll(".", "\\.");`],
    invalid: [refused(String.raw`export const dotted = (at) => at.replaceAll(".", "\\.");`)],
  });
});
