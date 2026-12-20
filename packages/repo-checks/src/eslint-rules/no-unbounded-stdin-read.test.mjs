import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-unbounded-stdin-read";
const DIAGNOSTIC = "reads stdin to end-of-file with no time limit, so a parent that leaves the pipe open and writes nothing hangs this script (escape_273c0c3028d5): read it asynchronously and end the read with a setTimeout that destroys stdin, as provision-worktree.mjs's collectStdin does";
const SOURCE = "packages/x/src/case.mjs";
const TEST_FILE = "packages/x/src/case.test.mjs";
const lint = ({ valid, invalid }, file = SOURCE) => {
  const cases = [...valid.map((code) => ({ code, errors: [] })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code }) => ({ file, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, errors } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), errors.map(({ line }) => line), `case ${index}: ${code}`);
    hits.forEach((hit, at) => assert.equal(hit.message, errors[at].message, `case ${index}: ${code}`));
  });
};
const refused = (code, line = 1) => ({ code, errors: [{ message: DIAGNOSTIC, line }] });

test("8.59 · storytree/no-unbounded-stdin-read refuses readFileSync of descriptor 0, process.stdin.fd or /dev/stdin, bare or as a member, even beside a setTimeout, its message naming escape_273c0c3028d5 and the collectStdin fix; the same call on a file, another descriptor or as only a string passes", () => {
  lint({
    valid: [
      `const config = readFileSync("config.json", "utf8");`,
      `const config = fs.readFileSync("config.json");`,
      `const input = readFileSync(fd, "utf8");`,
      `const input = readFileSync(1, "utf8");`,
      `const input = readFileSync(2);`,
      `const input = readFileSync(path.join(root, "stdin"), "utf8");`,
      `const script = "const input = readFileSync(0, 'utf8');";`,
      "writeFileSync(script, `const input = readFileSync(0, \"utf8\");`);",
    ],
    invalid: [
      refused(`const input = readFileSync(0, "utf8");`),
      refused(`const input = readFileSync(0);`),
      refused(`const input = fs.readFileSync(0);`),
      refused(`const input = readFileSync(process.stdin.fd, "utf8");`),
      refused(`const input = readFileSync("/dev/stdin", "utf8");`),
      refused(`const input = fs.readFileSync("/dev/stdin");`),
      refused(`function read() {\n  setTimeout(() => process.exit(0), 2000);\n  return readFileSync(0, "utf8");\n}`, 3),
      refused(`const input = (() => {\n  const timer = setTimeout(() => {}, 2000);\n  return readFileSync(0, "utf8");\n})();`, 3),
    ],
  });
});

test("8.59 · storytree/no-unbounded-stdin-read refuses a for-await over process.stdin and an end listener on it, in a function or at module top level, when that function or module calls no setTimeout; one that calls setTimeout, a data listener alone and a stdin read inside a string pass", () => {
  lint({
    valid: [
      `function collectStdin(limitMs) {\n  return new Promise((resolve) => {\n    const chunks = [];\n    const finish = () => {\n      clearTimeout(timer);\n      process.stdin.destroy();\n      resolve(Buffer.concat(chunks).toString("utf8"));\n    };\n    const timer = setTimeout(finish, limitMs);\n    process.stdin.on("data", (chunk) => chunks.push(chunk));\n    process.stdin.on("end", finish);\n    process.stdin.on("error", finish);\n  });\n}`,
      `const collectStdin = (limitMs) => new Promise((resolve) => {\n  const finish = () => resolve("");\n  const timer = setTimeout(finish, limitMs);\n  process.stdin.on("end", finish);\n});`,
      `function read() {\n  setTimeout(() => process.exit(0), 2000);\n  process.stdin.on("end", () => process.exit(0));\n}`,
      `async function read() {\n  const timer = setTimeout(() => process.stdin.destroy(), 2000);\n  for await (const chunk of process.stdin) chunks.push(chunk);\n  clearTimeout(timer);\n}`,
      `setTimeout(() => process.exit(0), 2000);\nfor await (const chunk of process.stdin) chunks.push(chunk);`,
      `process.stdin.on("data", (chunk) => chunks.push(chunk));`,
      `function read() {\n  process.stdin.on("data", (chunk) => chunks.push(chunk));\n}`,
      `for await (const chunk of source) chunks.push(chunk);`,
      `for await (const chunk of process.stdout) chunks.push(chunk);`,
      `child.stdin.on("end", done);`,
      "const script = `for await (const chunk of process.stdin) chunks.push(chunk);`;",
    ],
    invalid: [
      refused(`async function read() {\n  for await (const chunk of process.stdin) chunks.push(chunk);\n}`, 2),
      refused(`const read = async () => {\n  for await (const chunk of process.stdin) chunks.push(chunk);\n};`, 2),
      refused(`for await (const chunk of process.stdin) chunks.push(chunk);`),
      refused(`function read() {\n  process.stdin.on("end", () => done());\n}`, 2),
      refused(`function read() {\n  process.stdin.once("end", () => done());\n}`, 2),
      refused(`process.stdin.on("end", () => done());`),
      refused(`function bounded() {\n  setTimeout(() => process.exit(0), 2000);\n}\nfunction read() {\n  process.stdin.on("end", () => done());\n}`, 5),
      refused(`function bounded() {\n  setTimeout(() => process.exit(0), 2000);\n}\nasync function read() {\n  for await (const chunk of process.stdin) chunks.push(chunk);\n}`, 5),
    ],
  });
});

test("8.59 · storytree/no-unbounded-stdin-read leaves a test file alone: the same refused reads in a .test file pass", () => {
  lint({
    valid: [
      `const input = readFileSync(0, "utf8");`,
      `const input = fs.readFileSync("/dev/stdin");`,
      `async function read() {\n  for await (const chunk of process.stdin) chunks.push(chunk);\n}`,
      `process.stdin.on("end", () => done());`,
    ],
    invalid: [],
  }, TEST_FILE);
});
