import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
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
const PROSE = "folded.fields.what";
const withTemplate = (template, ...lines) => ({ code: [template, ...lines].join("\n") });
const read = (expression, template = TEMPLATE) => withTemplate(template, `export const count = (text) => ${expression};`);
const refused = (expression, template = TEMPLATE, line = 2) => ({ ...read(expression, template), hits: [line] });
const passes = (expression, template = TEMPLATE) => read(expression, template);
const exec = (pattern, subject = PROSE) => `${pattern}.exec(${subject})`;
const match = (pattern, subject = PROSE) => `(${subject}).match(${pattern})`;
const matchAll = (pattern, subject = PROSE) => `(${subject}).matchAll(${pattern})`;
const global = (pattern) => pattern.replace(/\/$/, "/g");

const FULL = String.raw`/It carries (\d+) still-red verdicts/`;
const DOTTED = String.raw`/It carries (\d+) still-red verdicts\./`;
const BEFORE = String.raw`/It carries (\d+)/`;
const AFTER = String.raw`/(\d+) still-red verdicts/`;
const STRING = String.raw`"It carries (\\d+) still-red verdicts"`;
const BARE = exec(FULL);
const INSTANCE = "const count = carried === 1 ? \"\" : ` It carries ${carried} still-red verdicts.`;";

test("8.47 · storytree/no-sentence-readback refuses, in a non-test source file under packages/ or apps/, a capturing regex (a literal, new RegExp or RegExp of a string, directly or through a const) read with exec, match or matchAll over a record's prose field (note, what, body, or a property of fields) or a plain variable or parameter named note, what or body (each with or without ?? \"\") whose literal text around a group is the text around a template literal's interpolation in the same file, its message naming escape_015925541a87 and a field of the record; it passes where no template in the file has that text, a regex with no capturing group, flanking text with no word of three letters, a regex used only by replace, split or test, a regex run over a plain variable not named note, what or body, commit.message or another non-prose property, and a test file", () => {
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
      passes(exec(String.raw`/It carries \d+ still-red verdicts/`)),
      passes(exec(String.raw`/It carries\s(\d+)\sstill-red verdicts/`)),
      passes(exec(String.raw`/(\d+) still-red verdicts\. Done/`), "export const said = (n) => `${n} still-red verdicts Done`;"),
      passes(exec(String.raw`/It carries (?:\d+) still-red verdicts/`)),
      passes(BARE, "export const said = (n) => `It carries ${n}`;"),
      passes(exec(String.raw`/ab (\d+) cd/`), "export const said = (n) => `ab ${n} cd`;"),
      passes(exec(String.raw`/\[(\d+)\]/`), "export const said = (n) => `[${n}]`;"),
      passes(exec(String.raw`/=== (\d+) ===/`), "export const said = (n) => `=== ${n} ===`;"),
      passes(`${FULL}.test(${PROSE})`),
      passes(`${PROSE}.replace(${FULL}, "")`),
      passes(`${PROSE}.replaceAll(${global(FULL)}, "")`),
      passes(`${PROSE}.split(${FULL})`),
      withTemplate(TEMPLATE, `const pattern = ${FULL};`, `export const count = () => pattern.test(${PROSE});`),
      passes(exec(FULL, "text")),
      passes(exec(DOTTED, "text")),
      passes(match(FULL, "text")),
      passes(matchAll(global(FULL), "text")),
      passes(exec(FULL, "commit.message")),
      passes(match(FULL, "commit.message")),
      passes(matchAll(global(FULL), "commit.message")),
      passes(`new RegExp(${STRING}).exec(commit.message)`),
      passes(exec(FULL, "file")),
      passes(exec(FULL, "url")),
      passes(exec(FULL, "row.name")),
      passes(exec(FULL, "entry.title")),
      passes(exec(FULL, "folded.what.text")),
      withTemplate(TEMPLATE, `const pattern = ${FULL};`, "export const count = (text) => pattern.exec(text);"),
      withTemplate(TEMPLATE, `const pattern = ${FULL};`, "export const count = (commit) => commit.message.match(pattern);"),
      { ...withTemplate(TEMPLATE, `export const count = () => ${BARE};`), file: "packages/agent-pool/src/verdicts.test.mjs" },
      { ...withTemplate(TEMPLATE, `export const count = () => ${BARE};`), file: "scripts/verdicts.mjs" },
    ],
    invalid: [
      { ...withTemplate(INSTANCE, `const found = /It carries (\\d+) still-red verdicts/.exec(folded.fields.what);`), hits: [2] },
      { ...withTemplate(INSTANCE, `const found = /It carries (\\d+) still-red verdicts\\./.exec(folded.fields.what);`), hits: [2] },
      refused(BARE),
      refused(exec(DOTTED)),
      refused(match(FULL)),
      refused(match(DOTTED)),
      refused(matchAll(global(FULL))),
      refused(exec(FULL, "entry.note")),
      refused(exec(FULL, "record.body")),
      refused(exec(FULL, "x.fields.title")),
      refused(exec(FULL, "x.fields.title ?? \"\"")),
      refused(exec(FULL, "x.fields[\"title\"]")),
      refused(match(FULL, "entry.note")),
      refused(match(FULL, "record.body")),
      refused(match(FULL, "x.fields.title ?? \"\"")),
      refused(matchAll(global(FULL), "x.fields.title ?? \"\"")),
      refused(exec(FULL, "entry.note ?? \"\"")),
      refused(exec(FULL, "note")),
      refused(exec(FULL, "what")),
      refused(exec(FULL, "body")),
      refused(exec(FULL, "note ?? ''")),
      refused(exec(FULL, "body ?? \"\"")),
      refused(match(FULL, "note ?? ''")),
      refused(match(FULL, "what")),
      refused(matchAll(global(FULL), "body ?? \"\"")),
      refused(`new RegExp(${STRING}).exec(${PROSE})`),
      refused(`RegExp(${STRING}).exec(${PROSE})`),
      refused(match(`new RegExp(${STRING})`)),
      refused(matchAll(`new RegExp(${STRING}, "g")`)),
      refused(`new RegExp(${STRING.replace(/"$/, String.raw`\\."`)}).exec(${PROSE})`),
      refused(exec(String.raw`/(\d+) still-red verdicts\. Done/`), "export const said = (n) => `${n} still-red verdicts. Done`;"),
      refused(exec(String.raw`/ab{2}(\d+) items/`), "export const said = (n) => `${n} items`;"),
      refused(exec(String.raw`/ab{2,3}(\d+) items/`), "export const said = (n) => `${n} items`;"),
      refused(exec(String.raw`/(\d+) still-red verdicts?/`), "export const said = (n) => `${n} still-red verdict.`;"),
      refused(exec(String.raw`/It carries (\d+)\s+still-red verdicts/`)),
      refused(exec(BEFORE)),
      refused(exec(AFTER)),
      refused(match(BEFORE)),
      refused(matchAll(global(AFTER))),
      refused(BARE, "export const first = (n) => `Found ${n} items.`;\nexport const said = (n) => `It carries ${n} still-red verdicts.`;", 3),
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL};`, `export const count = () => pattern.exec(${PROSE});`), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL};`, `export const count = () => ${PROSE}.match(pattern);`), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL};`, "export const count = (entry) => entry.note.match(pattern);"), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = ${global(FULL)};`, `export const count = () => [...${PROSE}.matchAll(pattern)];`), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = new RegExp(${STRING});`, `export const count = () => pattern.exec(${PROSE});`), hits: 1 },
      { ...withTemplate(TEMPLATE, `const pattern = ${FULL};`, `export const ok = (text) => pattern.test(text);`, `export const count = () => pattern.exec(${PROSE});`), hits: 1 },
      { ...read(BARE), file: "apps/desktop/src/verdicts.mjs", hits: [2] },
    ],
  });
});
