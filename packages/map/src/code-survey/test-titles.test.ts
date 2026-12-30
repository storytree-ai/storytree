import assert from "node:assert/strict";
import { test } from "node:test";

import { calledTitles } from "./test-titles.js";

const titlesIn = (text: string): readonly string[] => calledTitles({ path: "src/page.test.ts", text }, []);

const PROCESSOR_MILLISECONDS = 1000;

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

  const read = Object.entries(files).map(([shape, text]) => {
    const before = process.cpuUsage();
    const titles = titlesIn(text);
    const { user, system } = process.cpuUsage(before);
    return { shape, titles, milliseconds: Math.round((user + system) / 1000) };
  });

  assert.deepEqual(read.map(({ shape, titles }) => [shape, titles]), Object.keys(files).map((shape) => [shape, ["3.1 after"]]));
  assert.deepEqual(read.filter(({ milliseconds }) => milliseconds > PROCESSOR_MILLISECONDS).map(({ shape, milliseconds }) => `${shape}: ${milliseconds} ms`), []);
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
