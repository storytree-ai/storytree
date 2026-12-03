// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-partial-escape"];
const RULE = "storytree/no-partial-escape";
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
const code = (line) => line.replaceAll("#", "$").replaceAll("'", "`");
const refused = (line) => ({ code: code(line), errors: [{ messageId: "partialEscape", line: 1 }] });

test("8.11 · storytree/no-partial-escape refuses a replace or replaceAll by a backslash-led string of a regex of one character, a class or a group of them that misses backslash (PR #724's /\\./g), its message naming js/incomplete-sanitization and the full escape /[.*+?^${}()|[\\]\\\\]/g, \"\\\\$&\"; a pattern matching backslash (the full escape, \\\\, a range over it, \\W), a negated class, a chain escaping backslash first, a replacement without a backslash, a one-character string pattern and the pattern in a string or comment pass", () => {
  assert.match(rule?.meta?.messages?.partialEscape ?? "", /js\/incomplete-sanitization/);
  assert.ok(rule.meta.messages.partialEscape.includes(code(String.raw`/[.*+?^#{}()|[\]\\]/g, "\\#&"`)), rule.meta.messages.partialEscape);

  lint({
    valid: [
      String.raw`export const full = (text: string): string => text.replace(/[.*+?^#{}()|[\]\\]/g, "\\#&");`,
      String.raw`export const slashes = (text: string): string => text.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");`,
      String.raw`export const shell = (text: string): string => text.replace(/[\\#']/g, "\\#&");`,
      String.raw`export const wordy = (text: string): string => text.replace(/[\W]/g, "\\#&");`,
      String.raw`export const negated = (text: string): string => text.replace(/[^a-z]/g, "\\#&");`,
      String.raw`export const ranged = (text: string): string => text.replace(/[!-~]/g, "\\#&");`,
      String.raw`export const dashed = (text: string): string => text.replace(/\./g, "-");`,
      String.raw`export const fixture = "at.replace(/\\./g, \"\\\\.\")";`,
      String.raw`export const said = 1;` + "\n" + String.raw`// at.replace(/\./g, "\\.")`,
      String.raw`export const dotted = (at: string): string => at.replaceAll(".", "\\.");`,
    ].map(code),
    invalid: [
      refused(String.raw`export const dotted = (at: string): RegExp => new RegExp(at.replace(/\./g, "\\."));`),
      refused(String.raw`export const listed = (text: string): string => text.replace(/[.*+?^#{}()|[\]]/g, "\\#&");`),
      refused(String.raw`export const grouped = (text: string): string => text.replace(/([."])/g, "\\#1");`),
      refused(String.raw`export const quoted = (text: string): string => text.replaceAll(new RegExp("\"", "g"), "\\\"");`),
    ],
  }, "ts");

  lint({
    valid: [code(String.raw`export const full = (text) => text.replace(/[.*+?^#{}()|[\]\\]/g, "\\#&");`)],
    invalid: [refused(String.raw`export const dotted = (at) => at.replace(/\./g, "\\.");`)],
  });
});
