import assert from "node:assert/strict";
import { test } from "node:test";

import { calledTitles } from "./test-titles.js";

const titlesIn = (text: string): readonly string[] => calledTitles({ path: "src/page.test.ts", text }, []);

const STALL = { timeout: 5_000 };

const titlesThenYield = async (text: string): Promise<readonly string[]> => {
  const titles = titlesIn(text);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return titles;
};

const after = `test("3.1 after", run);\n`;

test("8.80 · a 480,000-character file of comment openings that never close has its titles read without stalling, the title after them found", STALL, async () => {
  assert.deepEqual(await titlesThenYield(`/*${"a/*".repeat(160_000)}\n${after}`), ["3.1 after"]);
});

test("8.80 · files of over 90,000 characters of escaped quotes that never close, ended by a backslash-newline or by the file's end, have their titles read without stalling, the title after them found", STALL, async () => {
  const cut = await titlesThenYield(`${"\\\"\\'\\`".repeat(16_000)}\\\n${after}`);
  const unended = await titlesThenYield(`${"\\\"\\'".repeat(23_000)}\ntest(\`3.1 after\`, run);\n`);

  assert.deepEqual({ cut, unended }, { cut: ["3.1 after"], unended: ["3.1 after"] });
});

test("8.80 · a 77,000-character file of thousands of strings that only blank space and comments stand between, after a call's paren and after const, has its titles read without stalling, each string after the paren and the constant's last string among them", STALL, async () => {
  const bare = '""/**/""//\n'.repeat(3_500);

  assert.deepEqual(await titlesThenYield(`run(${bare});\nconst late = ${bare}"3.2 last";\ntest(late, run);\n${after}`), [...Array<string>(7_000).fill(""), "3.2 last", "3.1 after"]);
});

test("8.80 · a 115,000-character file whose 100,000-character constant name stands before thousands of strings has its titles read without stalling, the title after them found", STALL, async () => {
  assert.deepEqual(await titlesThenYield(`const ${"a".repeat(100_000)} = ${'""\n'.repeat(5_000)}${after}`), ["3.1 after"]);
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
