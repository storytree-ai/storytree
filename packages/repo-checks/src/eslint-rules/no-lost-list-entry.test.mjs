import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const RULE = "storytree/no-lost-list-entry";
const lines = (...each) => each.join("\n");
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ at: [], ...(typeof entry === "string" ? { code: entry } : entry) })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, filename = "packages/x/src/case.mjs" }) => ({ file: filename, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, at, lost, filename } = cases[index];
    assert.deepEqual(all.filter(({ rule }) => rule === "parse"), [], `case ${index} parses: ${code}`);
    const hits = all.filter(({ rule }) => rule === RULE);
    assert.deepEqual(hits.map(({ line }) => line), at, `case ${index} (${filename ?? "packages/x/src/case.mjs"}): ${code}`);
    for (const { message } of hits) {
      assert.match(message, /escape_bc692af5ec5b/, `case ${index}: ${code}`);
      const quoted = [...message.matchAll(/"([^"]*)"/g)].map(([, spelling]) => spelling);
      assert.deepEqual(quoted.sort(), [...lost].sort(), `case ${index} quotes the spellings it loses and no others: ${code}\n${message}`);
    }
  });
};
const COMMA = ", ";
const SLASH = "/";
const AND = " and ";
const DOT = " · ";
const EN = "–";
const HYPHEN = "-";
const refused = (code, lost, filename, at = [1]) => ({ code, lost, filename, at });
const ts = (code) => ({ code, filename: "packages/x/src/case.ts" });

test("8.72 · storytree/no-lost-list-entry refuses, once at its line, a regex whose repeated groups take a comma, slash or \"and\" list of N.M numbers but not every spelling (the drill's and the sister drill's lists, the pre-fix lines of leadingContracts and proofTitles, an entry-first group, [0-9], a {0,n} repeat, RegExp of a string, one dash only), its message naming escape_bc692af5ec5b and quoting just the spellings it loses; a list read in one group or across several, lists of words, whole numbers, decimals and versions, a \" · \" list, a regex with no repeated group, test files and files outside the workspaces pass", () => {
  assert.ok(plugin.rules["no-lost-list-entry"], "the plugin has the no-lost-list-entry rule");

  const drill = String.raw`export const lead = (title) => /^\d+\.\d+\b(?:\s*[,/]\s*\d+\.\d+\b)*/.exec(title)?.[0].split(/[,/]/);`;
  lint({
    valid: [
      String.raw`export const every = /^\d+\.\d+(?:(?:\s*[,/]\s*|\s+and\s+|\s+·\s+|[–-])\d+\.\d+)*/;`,
      ts(String.raw`export const nested = /^(\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*(?:\s+·\s+\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*(?=\s+·\s))*):?(?=\s|$)/;`),
      String.raw`export const apart = /^\d+\.\d+(?:\s*[,/]\s*\d+\.\d+)*(?:\s+and\s+\d+\.\d+)*(?:\s+·\s+\d+\.\d+)*(?:[–-]\d+\.\d+)*/;`,
      "export const names = /^[a-z]+(?:, [a-z]+)*$/;",
      String.raw`export const dotted = /^[\w.]+(?:\s*[,/]\s*[\w.]+)*$/;`,
      String.raw`export const dottedWords = /^[a-z0-9]+\.[a-z0-9]+(?:, [a-z0-9]+\.[a-z0-9]+)*$/;`,
      String.raw`export const counts = /^\d+(?:\s*,\s*\d+)*$/;`,
      String.raw`export const decimals = /^-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)*$/;`,
      String.raw`export const versions = /^\d+\.\d+\.\d+(?:, \d+\.\d+\.\d+)*$/;`,
      String.raw`export const version = /^\d+(?:\.\d+)*$/;`,
      String.raw`export const dots = /^\d+\.\d+(?:\s+·\s+\d+\.\d+)*/;`,
      String.raw`export const pair = /^\d+\.\d+(?:, \d+\.\d+)?/;`,
      String.raw`export const each = /\d+\.\d+/g;`,
      { code: drill, filename: "packages/x/src/case.test.mjs" },
      { code: drill, filename: "docs/x/case.mjs" },
    ],
    invalid: [
      refused(drill, [AND, DOT, EN, HYPHEN]),
      refused(String.raw`export const docstring = /^\s*"""(\d+\.\d+(?:, \d+\.\d+)*)(?=\s·|:|""")/m;`, [SLASH, AND, DOT, EN, HYPHEN]),
      refused(lines(
        "export function leadingContracts(title) {",
        String.raw`  const prefix = /^(\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*):?(?=\s|$)/.exec(title)?.[1];`,
        "  return prefix;",
        "}",
      ), [DOT], undefined, [2]),
      refused(String.raw`export const leadOf = (title: string) => /^(?:([a-z][a-z0-9-]*)\s+)?(\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*):?(?=\s|$)/.exec(title!);`, [DOT], "packages/x/src/case.ts"),
      refused(String.raw`export const entryFirst = /^(?:\d+\.\d+\s*[,/]\s*)*\d+\.\d+/;`, [AND, DOT, EN, HYPHEN]),
      refused(String.raw`export const ands = /^\d+\.\d+(?:\s+and\s+\d+\.\d+)+/;`, [COMMA, SLASH, DOT, EN, HYPHEN]),
      refused(String.raw`export const digits = /^[0-9]+\.[0-9]+(?:, [0-9]+\.[0-9]+)*/;`, [SLASH, AND, DOT, EN, HYPHEN]),
      refused(String.raw`export const bounded = /^\d+\.\d+(?:\s*\/\s*\d+\.\d+){0,9}/;`, [COMMA, AND, DOT, EN, HYPHEN]),
      refused(String.raw`export const built = new RegExp("^\\d+\\.\\d+(?:\\s*,\\s*\\d+\\.\\d+)*");`, [SLASH, AND, DOT, EN, HYPHEN]),
      refused(String.raw`export const called = RegExp("^\\d+\\.\\d+(?:\\s*,\\s*\\d+\\.\\d+)*");`, [SLASH, AND, DOT, EN, HYPHEN]),
      refused(String.raw`export const hyphenOnly = /^\d+\.\d+(?:(?:\s*[,/]\s*|\s+and\s+|\s+·\s+|-)\d+\.\d+)*/;`, [EN]),
      refused(String.raw`export const enOnly = /^\d+\.\d+(?:(?:\s*[,/]\s*|\s+and\s+|\s+·\s+|–)\d+\.\d+)*/;`, [HYPHEN]),
      refused(String.raw`export const twice = /^\d+\.\d+(?:, \d+\.\d+)*(?:\/\d+\.\d+)*/;`, [AND, DOT, EN, HYPHEN]),
      refused(drill, [AND, DOT, EN, HYPHEN], "apps/x/src/case.mjs"),
    ],
  });
});
