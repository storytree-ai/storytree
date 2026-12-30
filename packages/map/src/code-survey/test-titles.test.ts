import assert from "node:assert/strict";
import { test } from "node:test";

import { calledTitles } from "./test-titles.js";

const titlesIn = (text: string): readonly string[] => calledTitles({ path: "src/page.test.ts", text }, []);

const PROCESSOR_MILLISECONDS = 1000;

const assertReadWithinASecond = (files: Readonly<Record<string, { readonly text: string; readonly titles: readonly string[] }>>): void => {
  const read = Object.entries(files).map(([shape, { text }]) => {
    const before = process.cpuUsage();
    const titles = titlesIn(text);
    const { user, system } = process.cpuUsage(before);
    return { shape, titles, milliseconds: Math.round((user + system) / 1000) };
  });

  assert.deepEqual(read.map(({ shape, titles }) => [shape, titles]), Object.entries(files).map(([shape, { titles }]) => [shape, titles]));
  assert.deepEqual(read.filter(({ milliseconds }) => milliseconds > PROCESSOR_MILLISECONDS).map(({ shape, milliseconds }) => `${shape}: ${milliseconds} ms`), []);
};

test("8.80 · each file of 48,000 to 240,000 characters whose comment or string openings never close has its titles read within a second of processor time, the title after them found", () => {
  const openings = 24_000;
  const files = {
    "comment openings": `/*${"a/*".repeat(80_000)}\ntest("3.1 after", run);\n`,
    "escaped double quotes": `"${'\\"'.repeat(openings)}\ntest('3.1 after', run);\n`,
    "escaped single quotes": `'${"\\'".repeat(openings)}\ntest("3.1 after", run);\n`,
    "escaped backticks": `\`${"\\`".repeat(openings)}\ntest("3.1 after", run);\n`,
    "comment openings among two kinds of escaped quote": `${"a/*\\\"\\'".repeat(openings / 3)}\ntest(\`3.1 after\`, run);\n`,
    "escaped quotes ended by a backslash-newline": `"${'\\"'.repeat(openings)}\\\ntest("3.1 after", run);\n`,
  };

  assertReadWithinASecond(Object.fromEntries(Object.entries(files).map(([shape, text]) => [shape, { text, titles: ["3.1 after"] }])));
});

test("8.80 · each file of 18,000 to 42,000 characters with thousands of strings that only blank space or comments stand between, on their own, after a call's paren, after const and a short name and after const and a 30,000-character name, has its titles read within a second of processor time, the same titles as before", () => {
  const strings = 6_000;
  const after = `test("3.1 after", run);\n`;
  const bare = '""\n'.repeat(strings);

  assertReadWithinASecond({
    "blank space between": { text: `${bare}${after}`, titles: ["3.1 after"] },
    "block comments between": { text: `${'""/**/'.repeat(4_000)}\n${after}`, titles: ["3.1 after"] },
    "line comments between": { text: `${'""//\n'.repeat(4_500)}${after}`, titles: ["3.1 after"] },
    "after a call's paren": { text: `run(${bare});\n${after}`, titles: [...Array<string>(strings).fill(""), "3.1 after"] },
    "after const and a name": { text: `const late = ${bare}"3.2 last";\ntest(late, run);\n${after}`, titles: ["3.2 last", "3.1 after"] },
    "after const and a long name": { text: `const ${"a".repeat(30_000)} = ${'""\n'.repeat(4_000)}${after}`, titles: ["3.1 after"] },
  });
});

test("8.80 · a comment or a string that never closes, one cut by a backslash at a line's end among them, hides no title after it, while later comments and strings still hide theirs", () => {
  const lineEnds = { "line feed": "\n", "carriage return and line feed": "\r\n", "carriage return": "\r", "line separator": "\u2028", "paragraph separator": "\u2029" };
  const cut = Object.entries(lineEnds).flatMap(([name, end]) => ['"', "'", "`"].map((quote) =>
    [`${quote} cut by a ${name}`, `const a = ${quote}cut \\${end}test(${quote}3.1 after${quote}, run);\n`] as const));
  const open = [
    ["comment", '/* open\ntest("3.1 after", run);\n'],
    ["comment opened with a slash after it", '/*/\ntest("3.1 after", run);\n'],
    ["line comment starting inside a comment opening", '/*//test("3.8 commented", run);\ntest("3.1 after", run);\n'],
    ["comment then a line comment and a string", '/* open\n// test("3.8 commented", run);\nconst s = \'test("3.9 quoted", run)\';\ntest("3.1 after", run);\n'],
    ["double quote", 'const a = "open;\ntest(\'3.1 after\', run);\n'],
    ["single quote", "const a = 'open;\n/* test(\"3.8 commented\", run) */\ntest(\"3.1 after\", run);\n"],
    ["backtick", 'const a = `open \\` \\`;\ntest("3.1 after", run);\n'],
  ] as const;

  assert.deepEqual(
    Object.fromEntries([...open, ...cut].map(([name, text]) => [name, titlesIn(text)])),
    Object.fromEntries([...open, ...cut].map(([name]) => [name, ["3.1 after"]])),
  );
});

test("8.80 · blank space and comments between a call's name, its paren and a title, and between const, a constant's name, its equals sign and its string, are read through, while a second argument or a bare bracket makes no title", () => {
  const files = {
    "comments around a call's paren": { text: 'test /* a */ ( /* b */\n  // c\n  "3.1 direct", run);\n', titles: ["3.1 direct"] },
    "comments around a constant's declaration": { text: 'const /* a */ NAME /* b */ = // c\n  "3.2 named";\ntest( /* d */ NAME /* e */ , run);\n', titles: ["3.2 named"] },
    "comments before a templated title": { text: 'const LEAD =\n  /* a */ "3.3";\ntest(/* b */ // c\n  `${LEAD} templated`, run);\n', titles: ["3.3 templated"] },
    "a second argument and a bare bracket": { text: 'run(1, /* a */ "3.9 second");\nconst value = [ /* b */ "3.9 listed"];\n( /* c */ "3.9 bracketed");\n', titles: [] },
    "strings in a row after a paren": { text: 'run("3.4 first" /* a */\n "3.5 second");\n', titles: ["3.4 first", "3.5 second"] },
    "strings in a row after a constant": { text: 'const NAME = "3.6 first" /* a */\n "3.7 last";\ntest(NAME, run);\n', titles: ["3.7 last"] },
  };

  assert.deepEqual(
    Object.fromEntries(Object.entries(files).map(([name, { text }]) => [name, titlesIn(text)])),
    Object.fromEntries(Object.entries(files).map(([name, { titles }]) => [name, titles])),
  );
});
