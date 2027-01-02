import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { jsonLinesReadlineProblems, jsonLinesReadlineRepoProblems } from "./json-lines-readline.mjs";
import { RULES } from "./index.mjs";

const FILE = "packages/agent-pool/src/engine.mjs";
const messages = (text) => jsonLinesReadlineProblems(FILE, text.join("\n"));
const message = (file, line) => `${file}:${line} parses JSON from lines split by readline's createInterface, which also ends a line at U+2028 and U+2029 that JSON.stringify writes raw, so a record holding either is split and fails to parse; split on "\\n" only (escape_3860c1453406)`;

const OFFENDING = [
  `import { createInterface } from "node:readline";`,
  `async function* events(input) {`,
  `  const lines = createInterface({ input, crlfDelay: Infinity });`,
  `  for await (const line of lines) {`,
  `    let event;`,
  `    try { event = JSON.parse(line); } catch { continue; }`,
  `    yield event;`,
  `  }`,
  `  const again = JSON.parse(await next());`,
  `}`,
];

const WITHOUT_PARSE = [
  `import { createInterface } from "node:readline";`,
  `const lines = createInterface({ input });`,
  `for await (const line of lines) console.log(line);`,
];

const WITHOUT_INTERFACE = [
  `const text = await readFile(path, "utf8");`,
  `for (const line of text.split("\\n")) events.push(JSON.parse(line));`,
];

test("14.15 · pnpm lint's json-lines-readline rule refuses each JSON.parse line in a file that calls createInterface with the exact file, line, U+2028 and U+2029 consequence, split-on-newline remedy and escape_3860c1453406; createInterface without JSON.parse and JSON.parse without createInterface pass", () => {
  const names = RULES.map(({ name }) => name);
  assert.ok(names.includes("json-lines-readline"), names.join(", "));
  assert.equal(names[names.indexOf("pg-pool-outside-library") + 1], "json-lines-readline");
  assert.equal(RULES.find(({ name }) => name === "json-lines-readline").problems, jsonLinesReadlineRepoProblems);

  assert.deepEqual(messages(OFFENDING), [message(FILE, 6), message(FILE, 9)]);
  assert.deepEqual(messages(WITHOUT_PARSE), []);
  assert.deepEqual(messages(WITHOUT_INTERFACE), []);
});

test("14.15 · jsonLinesReadlineRepoProblems reads only tracked non-test .js, .mjs, .ts and .tsx files under packages/ and apps/: each tracked JSON.parse line beside createInterface is one exact problem, while an untracked source, test and spec files, a non-source file and a source outside those roots are none", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "json-lines-readline-"));
  t.after(() => removeTemp(root));
  const offending = (before) => `${"const before = true;\n".repeat(before)}const lines = createInterface({ input });\nconst event = JSON.parse(line);\n`;
  const files = {
    "apps/desktop/src/lines.js": offending(0),
    "apps/desktop/src/lines.mjs": offending(2),
    "apps/desktop/src/lines.spec.mjs": offending(0),
    "packages/kept/docs/lines.md": offending(0),
    "packages/kept/src/lines.test.ts": offending(0),
    "packages/pool/src/lines.ts": offending(1),
    "packages/pool/src/lines.tsx": offending(3),
    "packages/pool/src/clean.ts": `const lines = createInterface({ input });\n`,
    "packages/loose/src/lines.ts": offending(0),
    "scripts/lines.mjs": offending(0),
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const tracked = Object.keys(files).filter((file) => file !== "packages/loose/src/lines.ts");
  execFileSync("git", ["add", "--", ...tracked], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });

  assert.deepEqual(await jsonLinesReadlineRepoProblems(root), [
    message("apps/desktop/src/lines.js", 2),
    message("apps/desktop/src/lines.mjs", 4),
    message("packages/pool/src/lines.ts", 3),
    message("packages/pool/src/lines.tsx", 5),
  ]);
});

test("14.15 · this repository's tracked sources split JSON lines without readline's createInterface: pnpm lint's json-lines-readline rule finds no problem in them", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
  assert.deepEqual(await jsonLinesReadlineRepoProblems(root), []);
});

test("14.18 · pnpm lint's json-lines-readline rule reports a breach in a tracked source file under factory/plugins/ as it does one under packages/", async (t) => {
  const OFFENDS = "const lines = createInterface({ input });\nconst event = JSON.parse(line);\n";
  const root = mkdtempSync(path.join(tmpdir(), "json-lines-factory-"));
  t.after(() => removeTemp(root));
  const files = {
    "factory/plugins/voice/src/held.mjs": OFFENDS,
    "factory/plugins/voice/src/held.test.mjs": OFFENDS,
    "factory/plugins/voice/src/loose.mjs": OFFENDS,
    "docs/factory/plugins/voice/src/held.mjs": OFFENDS,
    "packages/x/src/held.mjs": OFFENDS,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "--", ...Object.keys(files).filter((file) => !file.endsWith("/loose.mjs"))], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });

  assert.deepEqual((await jsonLinesReadlineRepoProblems(root)).sort(), [message("factory/plugins/voice/src/held.mjs", 2), message("packages/x/src/held.mjs", 2)]);
});

test("14.21 · jsonLinesReadlineRepoProblems returns exactly the kept source's problem when another tracked offending source is deleted from disk and the deletion is not staged", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "json-lines-deleted-"));
  t.after(() => removeTemp(root));
  const offending = "const lines = createInterface({ input });\nconst event = JSON.parse(line);\n";
  for (const file of ["apps/desktop/src/gone.ts", "packages/kept/src/lines.ts"]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), offending);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "-A"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  rmSync(path.join(root, "apps/desktop/src/gone.ts"));

  assert.deepEqual(await jsonLinesReadlineRepoProblems(root), [message("packages/kept/src/lines.ts", 2)]);
});
