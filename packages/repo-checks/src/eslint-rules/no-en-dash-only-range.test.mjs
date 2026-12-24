import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const RULE = "storytree/no-en-dash-only-range";
const lines = (...each) => each.join("\n");
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ at: [], ...(typeof entry === "string" ? { code: entry } : entry) })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, filename = "packages/x/src/case.mjs" }) => ({ file: filename, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, at, filename } = cases[index];
    assert.deepEqual(all.filter(({ rule }) => rule === "parse"), [], `case ${index} parses: ${code}`);
    const hits = all.filter(({ rule }) => rule === RULE);
    assert.deepEqual(hits.map(({ line }) => line), at, `case ${index} (${filename ?? "packages/x/src/case.mjs"}): ${code}`);
    for (const { message } of hits) {
      assert.match(message, /escape_bc692af5ec5b/, `case ${index}: ${code}`);
      assert.ok(message.includes("[–-]"), `case ${index} names the fix [–-]: ${message}`);
    }
  });
};
const refused = (code, at = [1], filename) => ({ code, at, filename });
const ts = (code) => ({ code, filename: "packages/x/src/case.ts" });

test("8.66 · storytree/no-en-dash-only-range refuses, at its line and once a regex, an en-dash-only range separator between two digit patterns (the pre-fix lines of leadingContracts and proofTitles; \\u2013, an en-dash class without a hyphen, [0-9], RegExp of a string) and a split on a lone en dash, its message naming escape_bc692af5ec5b and [–-]; either dash, an en dash elsewhere, other splits, test files and files outside the workspaces pass", () => {
  assert.ok(plugin.rules["no-en-dash-only-range"], "the plugin has the no-en-dash-only-range rule");

  const breach = String.raw`export const range = /(\d+\.\d+)–(\d+\.\d+)/;`;
  lint({
    valid: [
      lines(
        "export function leadingContracts(title) {",
        String.raw`  const prefix = /^(\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*):?(?=\s|$)/.exec(title)?.[1];`,
        String.raw`  return prefix.split(/[,/]|\sand\s/).map((entry) => entry.trim().split(/[–-]/));`,
        "}",
      ),
      ts(String.raw`export const lead = (title: string) => /^(?:([a-z][a-z0-9-]*)\s+)?(\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*):?(?=\s|$)/.exec(title!);`),
      ts(String.raw`export const ranges = (lead: string[]) => lead[2]!.matchAll(/(?<!\d)(\d+\.\d+)(?:[–-](\d+\.\d+))?/g);`),
      String.raw`export const either = /(\d+)(?:–|-)(\d+)/;`,
      String.raw`export const spacedEither = /(\d+)\s*[–-]\s*(\d+)/;`,
      String.raw`export const paddedEither = /(\d+) [–-] (\d+)/;`,
      String.raw`export const words = /[a-z]+–[a-z]+/;`,
      String.raw`export const before = /\d+–[a-z]+/;`,
      String.raw`export const after = /[a-z]+–\d+/;`,
      "export const quiet = /01:00–05:00/;",
      `export const parts = (text) => text.split(" – ");`,
      `export const halves = (text) => text.split("-");`,
      `export const shown = (ends) => ends.join("–");`,
      { code: lines(breach, `export const ends = (text) => text.split("–");`), filename: "packages/x/src/case.test.mjs" },
      { code: breach, filename: "docs/x/case.mjs" },
    ],
    invalid: [
      refused(lines(
        "export function leadingContracts(title) {",
        String.raw`  const prefix = /^(\d+\.\d+(?:–\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:–\d+\.\d+)?)*):?(?=\s|$)/.exec(title)?.[1];`,
        "  if (prefix === undefined) return [];",
        String.raw`  for (const [first, last] of prefix.split(/[,/]|\sand\s/).map((entry) => entry.trim().split("–"))) {`,
        "  }",
        "}",
      ), [2, 4]),
      refused(String.raw`export const leadOf = (title: string) => /^(?:([a-z][a-z0-9-]*)\s+)?(\d+\.\d+(?:–\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:–\d+\.\d+)?)*):?(?=\s|$)/.exec(title!);`, [1], "packages/x/src/case.ts"),
      refused(String.raw`export const rangesOf = (lead: string[]) => lead[2]!.matchAll(/(?<!\d)(\d+\.\d+)(?:–(\d+\.\d+))?/g);`, [1], "packages/x/src/case.ts"),
      refused(String.raw`export const escapedDash = /(\d+)\u2013(\d+)/;`),
      refused(String.raw`export const inClass = /\d+[–]\d+/;`),
      refused(String.raw`export const dashes = /\d+[–—]\d+/;`),
      refused("export const digits = /[0-9]–[0-9]{4}/;"),
      refused(String.raw`export const built = new RegExp("(\\d+)–(\\d+)");`),
      refused(String.raw`export const called = RegExp("(\\d+)–(\\d+)");`),
      refused(String.raw`export const spaced = /(\d+)\s*–\s*(\d+)/;`),
      refused(String.raw`export const padded = /(\d+) – (\d+)/;`),
      refused("export const ends = (text) => text.split(/–/);"),
      refused(breach, [1], "apps/x/src/case.mjs"),
    ],
  });
});
