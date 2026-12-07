import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-sentence-readback"];
const RULE = "storytree/no-sentence-readback";
const SOURCE = "packages/agent-pool/src/verdicts.mjs";
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ hits: [], ...entry })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, file = SOURCE }) => ({ file, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, hits: expected } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    const wanted = typeof expected === "number" ? expected : expected.length;
    assert.equal(hits.length, wanted, `case ${index}: ${code}`);
    if (typeof expected !== "number") assert.deepEqual(hits.map(({ line }) => line), expected, `case ${index}: ${code}`);
    hits.forEach((hit) => {
      assert.match(hit.message, /escape_015925541a87/, `case ${index}: ${code}`);
      assert.match(hit.message, /field of the record/, `case ${index}: ${code}`);
    });
  });
};
const TEMPLATE = "export const said = (carried) => (carried === 1 ? \"\" : ` It carries ${carried} still-red verdicts.`);";
const withTemplate = (template, ...lines) => ({ code: [template, ...lines].join("\n") });
const read = (expression, template = TEMPLATE) => withTemplate(template, `export const count = (text) => ${expression};`);
const refused = (expression, template = TEMPLATE) => ({ ...read(expression, template), hits: [2] });
const passes = (expression, template = TEMPLATE) => read(expression, template);

const FULL = String.raw`/It carries (\d+) still-red verdicts/`;
const DOTTED = String.raw`/It carries (\d+) still-red verdicts\./`;
const BEFORE = String.raw`/It carries (\d+)/`;
const AFTER = String.raw`/(\d+) still-red verdicts/`;
const BARE = String.raw`/It carries (\d+) still-red verdicts/.exec(text)`;
const STRING = String.raw`"It carries (\\d+) still-red verdicts"`;

test("8.47 · storytree/no-sentence-readback refuses, in a non-test source file under packages/ or apps/, a capturing regex (a literal, new RegExp or RegExp of a string, directly or through a const) read with exec, match or matchAll whose literal text around a group is the text around a template literal's interpolation in the same file, its message naming escape_015925541a87 and a field of the record; it passes where no template in the file has that text, a regex with no capturing group, flanking text with no word of three letters, a regex used only by replace, split or test, and a test file", () => {
  assert.equal(typeof rule?.create, "function");

  lint({
    valid: [
      passes(BARE, "export const said = (n) => `Found ${n} items.`;"),
      passes(BARE, "export const said = (n) => `Total carries ${n} still-red verdicts.`;"),
      passes(BARE, "export const said = (n) => `It carries ${n} verdicts.`;"),
      passes(BARE, "export const said = (n) => `It carries only ${n} still-red verdicts.`;"),
      passes(BARE, "export const said = () => `It carries many still-red verdicts.`;"),
      passes(BARE, "export const said = () => 'It carries many still-red verdicts.';"),
      { code: `export const count = (text) => ${BARE};` },
      passes(String.raw`/It carries \d+ still-red verdicts/.exec(text)`),
      passes(String.raw`/It carries (?:\d+) still-red verdicts/.exec(text)`),
      passes(String.raw`/It carries (\d+) still-red verdicts/.exec(text)`, "export const said = (n) => `It carries ${n}`;"),
      passes(String.raw`/ab (\d+) cd/.exec(text)`, "export const said = (n) => `ab ${n} cd`;"),
      passes(String.raw`/\[(\d+)\]/.exec(text)`, "export const said = (n) => `[${n}]`;"),
      passes(String.raw`/=== (\d+) ===/.exec(text)`, "export const said = (n) => `=== ${n} ===`;"),
      passes(`${FULL}.test(text)`),
      passes(`text.replace(${FULL}, "")`),
      passes(`text.replaceAll(${FULL.replace(/\/$/, "/g")}, "")`),
      passes(`text.split(${FULL})`),
      withTemplate(TEMPLATE, `const pattern = ${FULL};`, "export const count = (text) => pattern.test(text);"),
      { ...withTemplate(TEMPLATE, `export const count = (text) => ${BARE};`), file: "packages/agent-pool/src/verdicts.test.mjs" },
      { ...withTemplate(TEMPLATE, `export const count = (text) => ${BARE};`), file: "scripts/verdicts.mjs" },
    ],
    invalid: [
      { ...withTemplate(
        "const count = carried === 1 ? \"\" : ` It carries ${carried} still-red verdicts.`;",
        String.raw`const found = /It carries (\d+) still-red verdicts/.exec(folded.fields.what);`,
      ), hits: [2] },
      { ...withTemplate(
        "const count = carried === 1 ? \"\" : ` It carries ${carried} still-red verdicts.`;",
        String.raw`const found = /It carries (\d+) still-red verdicts\./.exec(folded.fields.what);`,
      ), hits: [2] },
      refused(BARE),
      refused(`${DOTTED}.exec(text)`),
      refused(`text.match(${FULL})`),
      refused(`text.match(${DOTTED})`),
      refused(`text.matchAll(${FULL.replace(/\/$/, "/g")})`),
      refused(`new RegExp(${STRING}).exec(text)`),
      refused(`RegExp(${STRING}).exec(text)`),
      refused(`text.match(new RegExp(${STRING}))`),
      refused(`text.matchAll(new RegExp(${STRING}, "g"))`),
      refused(`new RegExp(${STRING.replace(/"$/, String.raw`\\."`)}).exec(text)`),
      refused(`${BEFORE}.exec(text)`),
      refused(`${AFTER}.exec(text)`),
      refused(`text.match(${BEFORE})`),
      refused(`text.matchAll(${AFTER.replace(/\/$/, "/g")})`),
      refused(BARE, "export const first = (n) => `Found ${n} items.`;\nexport const said = (n) => `It carries ${n} still-red verdicts.`;"),
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL};`, "export const count = (text) => pattern.exec(text);"), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL};`, "export const count = (text) => text.match(pattern);"), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL.replace(/\/$/, "/g")};`, "export const count = (text) => [...text.matchAll(pattern)];"), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = new RegExp(${STRING});`, "export const count = (text) => pattern.exec(text);"), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL};`, "export const ok = (text) => pattern.test(text);", "export const count = (text) => pattern.exec(text);"), hits: 1 },
      { ...read(BARE), file: "apps/desktop/src/verdicts.mjs", hits: [2] },
    ],
  });
});
