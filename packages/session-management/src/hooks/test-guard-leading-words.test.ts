import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { fc, propertyCheck } from "@storytree/property-checks";
import { shellWrites, type ShellWrites } from "./shell-writes.js";
import { folder, literally, refused, shell } from "./testing/test-guard-shell.js";

function keywordRefused(main: string): [string, RegExp][] {
  const refusedAt = (command: string, ...at: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(main, ...at))} is code.*\\bbuilder\\b`)];
  const inSrc = (command: string) => refusedAt(command, "src", "cart.ts");
  const interpreter = (command: string, name: string): [string, RegExp] => [command, new RegExp(`this ${name} one-liner writes a file.*\\bbuilder\\b`)];
  return [
    inSrc("for p in a b; do touch src/cart.ts; done"),
    inSrc("if true; then cp a src/cart.ts; fi"),
    inSrc("{ tee src/cart.ts; }"),
    inSrc("if false; then :; else mv a.test.ts src/cart.ts; fi"),
    inSrc("if false; then :; elif touch src/cart.ts; then :; fi"),
    inSrc("if touch src/cart.ts; then :; fi"),
    inSrc("while touch src/cart.ts; do break; done"),
    inSrc("until touch src/cart.ts; do :; done"),
    inSrc("! sed -i s/a/b/ src/cart.ts"),
    inSrc("for p in a; do { touch src/cart.ts; }; done"),
    inSrc("if ! cp a src/cart.ts; then :; fi"),
    inSrc("if true\nthen LC_ALL=C touch src/cart.ts\nfi"),
    inSrc("for p in a; do sh -c 'touch src/cart.ts'; done"),
    inSrc("bash -c 'for p in a; do touch src/cart.ts; done'"),
    interpreter("if true; then node -e \"require('fs').writeFileSync('src/a.test.ts','')\"; fi", "node"),
    interpreter("{ python3 -c \"open('x.py','w').write('')\"; }", "python3"),
    inSrc("for p in a; do cd src && echo x > cart.ts; done"),
    inSrc("if true; then cd src; echo x > cart.ts; fi"),
    inSrc("if false; then :; else cd src; echo x > cart.ts; fi"),
    inSrc("if false; then :; elif cd src; then echo x > cart.ts; fi"),
    inSrc("if cd src; then echo x > cart.ts; fi"),
    inSrc("while cd src; do echo x > cart.ts; break; done"),
    inSrc("until cd src; do :; done; echo x > cart.ts"),
    inSrc("! cd src || echo x > cart.ts"),
    inSrc("{ cd src && echo x > cart.ts; }"),
    inSrc("{ pushd src; touch cart.ts; }"),
    inSrc("if true; then { cd src && touch cart.ts; }; fi"),
    inSrc("time touch src/cart.ts"),
    inSrc("time -p cp a src/cart.ts"),
    inSrc("function f { touch src/cart.ts; }; f"),
    inSrc("for p in a; do time sh -c 'touch src/cart.ts'; done"),
    inSrc("time -p ! { function f { time tee src/cart.ts; }; }"),
    inSrc("time cd src; echo x > cart.ts"),
    inSrc("time -p pushd src; touch cart.ts"),
    inSrc("function f { cd src && echo x > cart.ts; }; f"),
    inSrc("if time cd src; then echo x > cart.ts; fi"),
    refusedAt("if true; then cp src/cart.test.ts do; fi", "do"),
    refusedAt("echo do cd tests && echo x > helper.ts", "helper.ts"),
    inSrc("env A=1 touch src/cart.ts"),
    inSrc("timeout -k 2 5 touch src/cart.ts"),
    inSrc("sudo -u me nice -n 5 touch src/cart.ts"),
    inSrc("command cd src && echo x > cart.ts"),
    inSrc("builtin cd src; echo x > cart.ts"),
    refusedAt("env cd tests; echo x > helper.ts", "helper.ts"),
  ];
}

function keywordThrough(away: string): string[] {
  return [
    "for p in a b; do touch src/cart.test.ts; done",
    "if true; then cp a src/fixtures/cart.json; fi",
    "{ tee src/cart.test.ts; }",
    "for p in a; do sh -c 'touch src/cart.test.ts'; done",
    "for p in a; do cd tests && echo x > helper.ts; done",
    "if true; then cd tests; echo x > helper.ts; fi",
    "{ pushd tests; echo x > helper.ts; }",
    "{ cd src && echo x > cart.test.ts; }",
    `for p in a b; do touch "${away}/cart.ts"; done`,
    `if true; then cp src/cart.ts "${away}/cart.ts"; fi`,
    `{ tee "${away}/cart.ts"; }`,
    `for p in a; do cd "${away}" && echo x > cart.ts; done`,
    `if cd "${away}"; then touch cart.ts; fi`,
    "{ cat src/cart.ts; }",
    "echo do touch src/cart.ts",
    "echo then cp a src/cart.ts",
    "echo { tee src/cart.ts",
    "time touch src/cart.test.ts",
    "time -p cd tests; echo x > helper.ts",
    "function f { touch src/cart.test.ts; }; f",
    "function f { cd tests && echo x > helper.ts; }; f",
    `time -p cp src/cart.ts "${away}/cart.ts"`,
    `function f { cd "${away}" && echo x > cart.ts; }; f`,
    "echo time touch src/cart.ts",
    "env A=1 touch src/cart.test.ts",
    `timeout -k 2 5 cp src/cart.ts "${away}/cart.ts"`,
    "sudo -u me nice -n 5 tee src/fixtures/cart.json",
    "command cd tests && echo x > helper.ts",
    "builtin cd tests; echo x > helper.ts",
    "A=1 cd tests && echo x > helper.ts",
    `command cd "${away}" && echo x > cart.ts`,
    "echo env touch src/cart.ts",
    "command -v touch src/cart.ts",
    "command -V tee src/cart.ts",
  ];
}

test("3.88 · The test guard reads a command behind any shell keyword, function's name, opening brace or wrapper command in a test writer's shell writes: its write, sh -c, interpreter one-liner, cd and pushd are judged as if it stood alone, the same shapes writing test code or outside every checkout go through, a cd behind env moves no folder and behind command or builtin does, and a keyword or wrapper that is only an argument, or a command that command -v only looks up, starts no command", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    const away = outside.replaceAll("\\", "/");

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of keywordThrough(away)) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of keywordRefused(main)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

type Leading = { rank: number; before: (command: string) => string };

const SHELL_KEYWORDS: Leading["before"][] = [
  (command) => `if true; then ${command}; fi`,
  (command) => `for p in a; do ${command}; done`,
  (command) => `if false; then :; else ${command}; fi`,
  (command) => `if false; then :; elif ${command}; then :; fi`,
  (command) => `if ${command}; then :; fi`,
  (command) => `while ${command}; do break; done`,
  (command) => `until ${command}; do break; done`,
  (command) => `! ${command}`,
  (command) => `time ${command}`,
  (command) => `time -p ${command}`,
  (command) => `function f { ${command}; }`,
  (command) => `{ ${command}; }`,
];

const ASSIGNMENTS = ["A=1", "LC_ALL=C", "EDITOR=tee", "GREETING='hello world'"];

const coproc: Leading["before"] = (command) => (command.startsWith("coproc ") ? command : `coproc ${command}`);

const WRAPPERS: { name: string; options: string[]; least?: number; operands?: string[] }[] = [
  { name: "env", options: ["-i", "--ignore-environment", "-u HOME", "-u touch", "--unset=HOME", "--unset HOME"], operands: ["", "B=2"] },
  { name: "command", options: ["-p"] },
  { name: "builtin", options: [] },
  { name: "exec", options: ["-c", "-l", "-cl", "-a name", "-a touch"] },
  { name: "nohup", options: [] },
  { name: "timeout", options: ["-k 2", "-k2", "--kill-after=2", "--kill-after 2", "-s KILL", "--signal=TERM", "--signal INT", "--preserve-status", "--foreground", "-v"], operands: ["5", "2.5s", "1m", "0.5h"] },
  { name: "sudo", options: ["-u me", "--user=me", "--user me", "-g staff", "-n", "-E", "-H", "-p tee", "--preserve-env"], operands: ["", "B=2"] },
  { name: "nice", options: ["-n 5", "-n5", "--adjustment=5", "--adjustment 5", "-5"] },
  { name: "xargs", options: ["-0", "-r", "-t", "-n 1", "-n1", "-P 4", "-I {}", "-L 1", "-d ,", "-a list.txt", "-E cp", "--max-args=1", "--max-procs 4", "--no-run-if-empty"] },
  { name: "stdbuf", options: ["-oL", "-o L", "-e0", "-i 0", "--output=L", "--error 0"], least: 1 },
  { name: "setsid", options: ["-f", "-w", "-c", "--fork", "--wait"] },
  { name: "ionice", options: ["-c 2", "-c2", "-n 7", "-n7", "--class idle", "--class=best-effort", "--classdata 7", "-t"] },
];

const wrapperWords = fc.constantFrom(...WRAPPERS).chain(({ name, options, least = 0, operands }) => fc.record({
  folderOf: fc.constantFrom("", "", "/usr/bin/", "./bin/"),
  given: options.length === 0 ? fc.constant<string[]>([]) : fc.array(fc.constantFrom(...options), { minLength: least, maxLength: 2 }),
  ended: fc.boolean(),
  operand: operands === undefined ? fc.constant("") : fc.constantFrom(...operands),
}).map(({ folderOf, given, ended, operand }) => [`${folderOf}${name}`, ...given, ended && !(name === "sudo" && operand !== "") ? "--" : "", operand].filter((word) => word !== "").join(" ")));

const leading: fc.Arbitrary<Leading> = fc.oneof(
  { weight: 12, arbitrary: fc.constantFrom(...SHELL_KEYWORDS).map((before) => ({ rank: 0, before })) },
  { weight: 1, arbitrary: fc.constant({ rank: 0.5, before: coproc }) },
  { weight: 3, arbitrary: fc.constantFrom(...ASSIGNMENTS).map((word) => ({ rank: 1, before: (command: string) => `${word} ${command}` })) },
  { weight: 16, arbitrary: wrapperWords.map((words) => ({ rank: 2, before: (command: string) => `${words} ${command}` })) },
);

const cartWritten: ShellWrites = { files: [path.resolve(folder, "src/cart.ts")], interpreters: [] };

const KNOWN_WRITES: [string, ShellWrites][] = [
  ["touch src/cart.ts", cartWritten],
  ["tee src/cart.ts", cartWritten],
  ["cp a src/cart.ts", cartWritten],
  ["sed -i s/a/b/ src/cart.ts", cartWritten],
  ["sh -c 'touch src/cart.ts'", cartWritten],
  [`node -e 'require("fs").writeFileSync("src/cart.ts","")'`, { files: [], interpreters: ["node"] }],
  [`python3 -c "open('src/cart.ts','w')"`, { files: [], interpreters: ["python3"] }],
];

test("3.88 · A known write behind a random stack of shell keywords, NAME=value words and wrapper commands with their options gives the shell reader the same answer as the bare command (escape_5654dd9d8d82, escape_a1b8e8b7b77a)", async (t) => {
  for (const [bare, expected] of KNOWN_WRITES) assert.deepEqual(shellWrites(bare, folder), expected, bare);

  const led = fc.tuple(fc.constantFrom(...KNOWN_WRITES), fc.array(leading, { minLength: 1, maxLength: 4 }))
    .map(([[bare, expected], stack]) => ({ line: [...stack].sort((a, b) => a.rank - b.rank).reduceRight((command, { before }) => before(command), bare), expected }));
  await propertyCheck(t, { why: { pattern: "escape_5654dd9d8d82, escape_a1b8e8b7b77a" }, runs: 300 }, fc.property(led, ({ line, expected }) => {
    assert.deepEqual(shellWrites(line, folder), expected, line);
  }));
});
