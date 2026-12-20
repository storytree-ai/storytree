import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-first-only-sanitize"];
const RULE = "storytree/no-first-only-sanitize";
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((code) => ({ code, lines: [] })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code }) => ({ file: "packages/x/src/case.mjs", text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, lines } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), lines, `case ${index}: ${code}`);
    hits.forEach((hit) => {
      assert.match(hit.message, /js\/incomplete-sanitization/, `case ${index}: ${code}`);
      assert.match(hit.message, /replaceAll/, `case ${index}: ${code}`);
      assert.match(hit.message, /\/g/, `case ${index}: ${code}`);
    });
  });
};
const call = (pattern, replacement = "x") => `export const f = (text, x) => text.replace(${pattern}, ${replacement});`;
const refused = (code, count = 1) => ({ code, lines: Array.from({ length: count }, () => 1) });
const loop = (head) => `export const f = (text) => { let s = text; ${head} { s = s.replace("*", "x"); } return s; };`;
const chain = (first, second) => `export const f = (s) => s.replace(${first}, "").replace(${second}, "");`;

test("8.45 · storytree/no-first-only-sanitize refuses a first-only replace (a string or no-expression template pattern, or a regex without the g flag, literal or new RegExp) of a metacharacter, a URL escape in the pattern or the replacement, or a path pattern, its message naming js/incomplete-sanitization, replaceAll and /g", () => {
  assert.match(rule?.meta?.messages?.firstOnly ?? "", /js\/incomplete-sanitization/);
  assert.match(rule.meta.messages.firstOnly, /replaceAll/);
  assert.match(rule.meta.messages.firstOnly, /\/g/);

  const metacharacters = [
    `"'"`, `'"'`, String.raw`"\\"`, `"&"`, `"<"`, `">"`, String.raw`"\n"`, String.raw`"\r"`, String.raw`"\t"`,
    `"*"`, `"|"`, `"{"`, `"}"`, `"["`, `"]"`, `"%"`, `"$"`,
  ];
  const paths = [`".."`, `"../"`, `"/.."`, `"/../"`];
  const regexes = ["/</", "/[<>]/", "/&/i", `new RegExp("<")`, `new RegExp("<", "i")`, "`*`"];

  lint({
    valid: [],
    invalid: [
      refused(call('"*"', "x")),
      ...metacharacters.map((pattern) => refused(call(pattern))),
      ...regexes.map((pattern) => refused(call(pattern))),
      ...paths.map((pattern) => refused(call(pattern))),
      refused(call('"../"', '""')),
      refused(call('"%20"', '" "')),
      refused(call('" "', '"%20"')),
      refused(`export const f = (s) => s.replace("$", "").replace("x", "y");`),
      refused(String.raw`export const f = (s) => s.replace("\n", "").replace("x", "y");`),
      refused(`export const f = (s) => s.replace("$", "y");`),
      ...[String.raw`/\*/`, String.raw`/\</`, String.raw`/\$/`, String.raw`/\t/`, String.raw`/\n/`].map((pattern) => refused(call(pattern))),
      refused(`export const top = "a*b*c".replace("*", "x");`),
      refused(`if (process.argv.length > 2) { console.log(process.argv[2].replace("*", "x")); }`),
      refused(`export const f = (items) => { for (const item of items) { const g = (t) => t.replace("*", "x"); g(item); } };`),
      refused(`export const f = (n) => { while (n--) { const g = function (t) { return t.replace("*", "x"); }; g(n); } };`),
      refused(`export const f = (n) => { for (let i = 0; i < n; i++) { function g(t) { return t.replace("*", "x"); } g(i); } };`),
      refused(`export const f = (s) => s.replace("*", "x").replace("|", "y");`, 2),
    ],
  });
});

test("8.45 · storytree/no-first-only-sanitize passes replaceAll, a /g regex, an anchored regex, a first-only replace of other text, a replace inside a loop, a delimiter unwrap chain and a lone removal of a newline, % or $", () => {
  assert.equal(typeof rule?.create, "function");

  lint({
    valid: [
      call('"*"').replace(".replace(", ".replaceAll("),
      call('"<"').replace(".replace(", ".replaceAll("),
      call("/</g"),
      call("/[<>]/g"),
      call(`new RegExp("<", "g")`),
      call(String.raw`/^\$/`, '"x"'),
      call(String.raw`/\n$/`, '"x"'),
      call('"T"', '" "'),
      call('","', '"."'),
      call('"-"', '" "'),
      "export const f = (text, p, x) => text.replace(`${p}`, x);",
      loop("while (s.includes('*'))"),
      loop("for (let i = 0; i < 3; i++)"),
      loop("for (const c of text)"),
      `export const f = (text) => { let s = text; do { s = s.replace("*", "x"); } while (s.includes("*")); return s; };`,
      chain('"["', '"]"'),
      chain('"]"', '"["'),
      chain('"{"', '"}"'),
      chain('"}"', '"{"'),
      chain('"("', '")"'),
      chain('")"', '"("'),
      chain("'\"'", "'\"'"),
      chain('"\'"', '"\'"'),
      String.raw`export const f = (s) => s.replace("\n", "");`,
      `export const f = (s) => s.replace("%", "");`,
      `export const f = (s) => s.replace("$", "");`,
    ],
    invalid: [],
  });
});
