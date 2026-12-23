import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-cmd-stand-in-on-path";
const DIAGNOSTIC = "names a .cmd stand-in for a program storytree starts without a shell, in a test that sets PATH: on Windows a shell-less start finds only an .exe, so the stand-in is never run (escape_fb727ce550a2): write an .exe stand-in, or skip there with platform:posix and its reason";
const HEAD = `import path from "node:path";\nconst bin = "/tmp/stand-ins";\n`;
const linesOf = (code) => code.split("\n").flatMap((text, index) => (text.includes("@@") ? [index + 1] : []));
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, refused: false })), ...invalid.map((entry) => ({ ...entry, refused: true }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file: file ?? "packages/x/src/case.test.mjs", text: code.replaceAll("@@", "") })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, refused } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line).sort((a, b) => a - b), refused ? linesOf(code) : [], `case ${index}: ${code}`);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index}: ${code}`));
  });
};
const make = (body, file) => ({ code: `${HEAD}${body}\n`, ...(file === undefined ? {} : { file }) });

const SETS_PATH = `await run({ env: { ...process.env, PATH: bin } });`;
const NAMES_GH = `@@const gh = path.join(bin, "gh.cmd");`;
const ORIGINAL = `@@const gh = path.join(bin, process.platform === "win32" ? "gh.cmd" : "gh");\nawait run({ env: { ...process.env, PATH: \`\${bin}\${path.delimiter}\${process.env.PATH}\` } });`;

const VALID = [
  make(`${NAMES_GH}\nconst inherited = process.env.PATH;\nawait ghState(bin, inherited);`),
  make(`${NAMES_GH}\nconst { PATH: inherited } = process.env;\nawait ghState(bin, inherited);`),
  make(`@@const gh = path.join(bin, "gh.exe");\n${SETS_PATH}`),
  make(`@@const claude = path.join(bin, "claude.cmd");\nconst own = path.join(bin, "storytree.cmd");\nconst any = path.join(bin, \`\${name}.cmd\`);\n${SETS_PATH}`),
  make(`@@const high = path.join(bin, "high.cmd");\nconst mine = path.join(bin, "my-gh.cmd");\n${SETS_PATH}`),
  make(ORIGINAL, "packages/x/src/case.ts"),
  make(ORIGINAL, "packages/x/src/case.mjs"),
];

const INVALID = [
  make(ORIGINAL),
  make(`@@const git = path.join(bin, "git.cmd");\n${SETS_PATH}`),
  make(`@@const gh = \`\${bin}/gh.cmd\`;\n${SETS_PATH}`),
  make(`@@const gh = \`\${bin}\\\\gh.cmd\`;\n${SETS_PATH}`),
  make(`${NAMES_GH}\n@@const git = path.join(bin, "git.cmd");\n${SETS_PATH}`),
  make(`${SETS_PATH}\n${NAMES_GH}`),
  make(`${NAMES_GH}\nawait run({ env: { Path: bin } });`),
  make(`${NAMES_GH}\nawait run({ env: { "PATH": bin } });`),
  make(`${NAMES_GH}\nconst PATH = bin;\nawait run({ env: { PATH } });`),
  make(`${NAMES_GH}\nprocess.env.PATH = bin;`),
  make(`${NAMES_GH}\nconst env = { ...process.env };\nenv.Path = bin;`),
  make(ORIGINAL, "packages/x/src/case.test.ts"),
  make(ORIGINAL, "packages/x/src/testing/world.ts"),
  make(ORIGINAL, "packages/x/testing/world.mjs"),
];

test("8.63 · storytree/no-cmd-stand-in-on-path refuses, in a test file or a file under a testing/ folder that sets PATH (an object's PATH or Path key, or an assignment to .PATH or .Path), a string or template literal naming the file gh.cmd or git.cmd, at its line, its message naming escape_fb727ce550a2 and the fix (an .exe stand-in, or the platform:posix skip with its reason); the same literal in a file that sets no PATH, gh.exe, another program's .cmd, and the same code outside a test or testing/ file pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
