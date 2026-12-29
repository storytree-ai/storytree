import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { changeNewTests, repeatTests } from "./repeat-new-tests.mjs";

function repository(t, files) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "repeat-new-")));
  t.after(() => removeTemp(dir));
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
  };
  git("init", "-q");
  write(dir, files);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { dir, git };
}

function write(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    if (text === null) rmSync(path.join(dir, file));
    else writeFileSync(path.join(dir, file), text);
  }
}

const ENTRY = `import { appendFileSync, mkdirSync } from "node:fs";
import { run } from "node:test";
const args = process.argv.slice(2);
const pattern = args.find((arg) => arg.startsWith("--test-name-pattern="));
const stream = run({ files: args.filter((arg) => !arg.startsWith("--")), testNamePatterns: pattern ? [new RegExp(pattern.slice(20))] : undefined });
mkdirSync(".pgtest", { recursive: true });
for await (const event of stream) {
  if (event.type === "test:fail" && event.data.details.type !== "suite") {
    process.exitCode = 1;
    appendFileSync(".pgtest/red-runs.jsonl", JSON.stringify({ file: "a.test.mjs", test: event.data.name }) + "\\n");
  }
}
`;

test("6.1 · the tests a change adds are its numbered tests whose titles open on added lines, less one reworded in its file, moved or renumbered, or written in a string", (t) => {
  const { dir, git } = repository(t, {
    "a.test.mjs": `import { test } from "node:test";\ntest("1.1 · old", () => { kept(); });\ntest("1.3 · reworded", () => { before(); });\n`,
    "b.test.mjs": `import { test } from "node:test";\ntest("2.1 · moving", () => {\n  movingBody();\n});\ntest("2.2 · moving twin", () => {\n  movingBody();\n});\n`,
    "src/c.mjs": `export const c = 1;\n`,
  });
  write(dir, {
    "a.test.mjs": `import { test } from "node:test";\ntest("1.1 · old", () => { kept(); changed(); });\ntest("1.2 · new", () => { added(); });\n`
      + `const fixture = 'test("1.9 · in a string", () => {})';\ntest("helper, not numbered", () => {});\n`
      + `test("1.3 · reworded", () => { after(); });\n`,
    "b.test.mjs": null,
    "c.test.mjs": `import { test } from "node:test";\ntest("3.1 · moved", () => {\n  movingBody();\n});\ntest("3.2 · also new", () => {});\n`
      + `test("3.3 · moved twin", () => {\n  movingBody();\n});\ntest("3.4 · new, with a moved test's body", () => {\n  movingBody();\n});\n`
      + `test("3.5 · it\\u2019s \\"escaped\\"", () => {});\n`
      + `const reading = (line) => /^His voice session's reading$/.test(line);\ntest("3.6 · below a regex holding a quote", () => { reading('x'); });\n`,
    "src/c.mjs": `export const c = 2;\ntest("4.1 · not a test file", () => {});\n`,
  });
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  write(dir, { "d.test.mjs": `import { test } from "node:test";\ntest("5.1 · uncommitted", () => {});\n` });
  git("add", "d.test.mjs");

  assert.deepEqual(changeNewTests(dir).map(({ file, test }) => `${file} › ${test}`).sort(),
    ["a.test.mjs › 1.2 · new", "c.test.mjs › 3.2 · also new", "c.test.mjs › 3.4 · new, with a moved test's body",
      "c.test.mjs › 3.5 · it\u2019s \"escaped\"", "c.test.mjs › 3.6 · below a regex holding a quote", "d.test.mjs › 5.1 · uncommitted"]);
});

test("6.2 · each new test runs five times through the test entry, old tests never; a failure among the repeats fails the run naming it flaky, and no new test runs nothing", (t) => {
  const { dir, git } = repository(t, { "a.test.mjs": `import { test } from "node:test";\ntest("1.1 · old", () => { throw new Error("an old test ran"); });\n` });
  writeFileSync(path.join(dir, "entry.mjs"), ENTRY);
  const lines = [];
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const repeat = () => repeatTests({ root: dir, tests: changeNewTests(dir), entry: [path.join(dir, "entry.mjs")], env, print: (line) => lines.push(line) });

  assert.equal(repeat(), 0);
  assert.match(lines.join("\n"), /adds no numbered test, so nothing repeats/);

  writeFileSync(path.join(dir, "a.test.mjs"), `import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
test("1.1 · old", () => { throw new Error("an old test ran"); });
test("1.2 · new (flaky)", () => {
  let runs = 0;
  try { runs = Number(readFileSync("runs.txt", "utf8")); } catch {}
  writeFileSync("runs.txt", String(runs + 1));
  if (runs + 1 === 2) throw new Error("fails on its second run");
});
`);
  git("add", "a.test.mjs");
  lines.length = 0;
  assert.equal(repeat(), 1, lines.join("\n"));
  assert.equal(readFileSync(path.join(dir, "runs.txt"), "utf8"), "5");
  assert.deepEqual(lines.filter((line) => line.startsWith("flaky:")),
    ["flaky: a.test.mjs › 1.2 · new (flaky) failed 1 of 5 repeats. A new test that does not pass every time is weak: investigate it (ADR-1352), never file it as friction."]);
  assert.ok(!readFileSync(path.join(dir, ".pgtest", "red-runs.jsonl"), "utf8").includes("1.1 · old"));

  writeFileSync(path.join(dir, "dies.mjs"), "process.exit(1);\n");
  lines.length = 0;
  assert.equal(repeatTests({ root: dir, tests: changeNewTests(dir), times: 2, entry: [path.join(dir, "dies.mjs")], env, print: (line) => lines.push(line) }), 1);
  assert.deepEqual(lines.filter((line) => line.startsWith("flaky:")),
    ["flaky: a.test.mjs failed 2 of 2 repeats. A new test that does not pass every time is weak: investigate it (ADR-1352), never file it as friction."]);
});

test("6.3 · a numbered test titled through a local wrapper over two backends is found from the wrapper's added call and not its older one, both its variants run every repeat, and one variant's red repeat names it flaky", (t) => {
  const wrapped = (calls) => [
    'import { readFileSync, writeFileSync } from "node:fs";',
    'import { test } from "node:test";',
    'const memory = { label: "memory" };',
    'const postgres = { label: "postgres" };',
    "for (const backend of [memory, postgres]) {",
    "  const contract = (number, title, body) => {",
    "    test(`${number} [${backend.label}] ${title}`, body);",
    "  };",
    '  contract("4.1", "old through the wrapper", () => { throw new Error("an old test ran"); });',
    ...calls,
    "}",
    "",
  ].join("\n");
  const { dir, git } = repository(t, { "a.test.mjs": wrapped([]) });
  writeFileSync(path.join(dir, "entry.mjs"), ENTRY);
  write(dir, { "a.test.mjs": wrapped([
    '  contract("4.2", "new through the wrapper", () => {',
    '    const counter = "runs-" + backend.label + ".txt";',
    "    let runs = 0;",
    '    try { runs = Number(readFileSync(counter, "utf8")); } catch {}',
    "    writeFileSync(counter, String(runs + 1));",
    '    if (backend === postgres && runs + 1 === 2) throw new Error("the postgres variant fails on its second run");',
    "  });",
  ]) });
  git("add", "a.test.mjs");

  const found = changeNewTests(dir);
  assert.deepEqual(found.map(({ file }) => file), ["a.test.mjs"], JSON.stringify(found));
  assert.ok(found[0].test.startsWith("4.2 ") && found[0].test.endsWith(" new through the wrapper"), found[0].test);

  const lines = [];
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  assert.equal(repeatTests({ root: dir, tests: found, entry: [path.join(dir, "entry.mjs")], env, print: (line) => lines.push(line) }), 1, lines.join("\n"));
  assert.equal(readFileSync(path.join(dir, "runs-memory.txt"), "utf8"), "5");
  assert.equal(readFileSync(path.join(dir, "runs-postgres.txt"), "utf8"), "5");
  const flaky = lines.filter((line) => line.startsWith("flaky:"));
  assert.equal(flaky.length, 1, lines.join("\n"));
  assert.match(flaky[0], /^flaky: a\.test\.mjs › 4\.2 .*new through the wrapper failed 1 of 5 repeats\. /);
  assert.ok(!readFileSync(path.join(dir, ".pgtest", "red-runs.jsonl"), "utf8").includes("4.1"));
});

test("6.7 · a numbered test titled through a wrapper imported by name or alias, or one an imported or same-file function returns, is found from its added call and not its older one, every variant runs every repeat, one variant's red repeat names it flaky, and an import that cannot be read lists nothing and stops nothing", (t) => {
  const file = "src/flight/a.test.ts";
  const unread = "src/flight/b.test.ts";
  const maker = (name, mark) => [
    `export function ${name}(backend) {`,
    "  return (number, title, body) => {",
    `    test(\`\${number} ${mark[0]}\${backend.label}${mark[1]} \${title}\`, body);`,
    "  };",
    "}",
  ];
  const helpers = [
    'import { test } from "node:test";',
    ...maker("contractOn", "[]"),
    ...maker("storedOn", "{}"),
    "export function named(number, title, body) {",
    "  test(`${number} · named ${title}`, body);",
    "}",
    "export function plain(number, title, body) {",
    "  body();",
    "}",
    "",
  ].join("\n");
  const pinned = [
    'import { test } from "node:test";',
    "export const pinned = (number, title, body) => {",
    "  test(`${number} · pinned ${title}`, body);",
    "};",
    "",
  ].join("\n");
  const written = (inLoop, after) => [
    'import { appendFileSync, readFileSync } from "node:fs";',
    'import { test } from "node:test";',
    'import { pinned as held } from "../testing/pinned.mjs";',
    'import { contractOn, named, plain, storedOn as keptOn } from "./testing/work-in-flight.js";',
    'const note = (name) => appendFileSync("ran.txt", name + "\\n");',
    'const runsOf = (name) => readFileSync("ran.txt", "utf8").split("\\n").filter((line) => line === name).length;',
    ...maker("madeHere", "<>").map((line) => line.replace("export ", "")),
    'for (const backend of [{ label: "memory" }, { label: "postgres" }]) {',
    "  const contract = contractOn(backend);",
    "  const kept = keptOn(backend);",
    "  const local = madeHere(backend);",
    '  contract("4.1", "old on the imported maker", () => { throw new Error("an old test ran"); });',
    ...inLoop,
    "}",
    ...after,
    "",
  ].join("\n");
  const added = [
    '  contract("4.2", "new on the imported maker", () => {',
    '    note("4.2 " + backend.label);',
    '    if (backend.label === "postgres" && runsOf("4.2 postgres") === 2) throw new Error("the postgres variant fails on its second run");',
    "  });",
    '  kept("4.3", "new on the aliased maker", () => { note("4.3 " + backend.label); });',
    '  local("4.4", "new on the local maker", () => { note("4.4 " + backend.label); });',
  ];
  const outside = [
    'held("4.5", "new under an alias", () => { note("4.5"); });',
    'named("4.6", "new by name", () => { note("4.6"); });',
    'plain("4.7", "no test of its own", () => {});',
  ];
  const { dir, git } = repository(t, {
    "package.json": '{ "type": "module" }\n',
    "src/flight/testing/work-in-flight.ts": helpers,
    "src/testing/pinned.mjs": pinned,
    [file]: written([], []),
  });
  writeFileSync(path.join(dir, "entry.mjs"), ENTRY.replace('"a.test.mjs"', JSON.stringify(file)));
  write(dir, {
    [file]: written(added, outside),
    [unread]: [
      'import { test } from "node:test";',
      'import { gone } from "./testing/missing.js";',
      'gone("9.1", "through a helper that cannot be read", () => {});',
      'test("9.2 · beside it", () => {});',
      "",
    ].join("\n"),
  });
  git("add", "-A");

  const found = changeNewTests(dir);
  const lineOf = (call) => written(added, outside).split("\n").findIndex((line) => line.includes(call)) + 1;
  assert.deepEqual(found.map(({ file, line, test }) => ({ file, line, test })).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line), [
    { file, line: lineOf('contract("4.2"'), test: "4.2 [${backend.label}] new on the imported maker" },
    { file, line: lineOf('kept("4.3"'), test: "4.3 {${backend.label}} new on the aliased maker" },
    { file, line: lineOf('local("4.4"'), test: "4.4 <${backend.label}> new on the local maker" },
    { file, line: lineOf('held("4.5"'), test: "4.5 · pinned new under an alias" },
    { file, line: lineOf('named("4.6"'), test: "4.6 · named new by name" },
    { file: unread, line: 4, test: "9.2 · beside it" },
  ]);

  const lines = [];
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const entry = ["--import", import.meta.resolve("tsx"), path.join(dir, "entry.mjs")];
  assert.equal(repeatTests({ root: dir, tests: found.filter((one) => one.file === file), entry, env, print: (line) => lines.push(line) }), 1, lines.join("\n"));
  assert.deepEqual(readFileSync(path.join(dir, "ran.txt"), "utf8").trim().split("\n").sort(),
    ["4.2 memory", "4.2 postgres", "4.3 memory", "4.3 postgres", "4.4 memory", "4.4 postgres", "4.5", "4.6"].flatMap((name) => Array(5).fill(name)), lines.join("\n"));
  assert.deepEqual(lines.filter((line) => line.startsWith("flaky:")),
    [`flaky: ${file} › 4.2 [\${backend.label}] new on the imported maker failed 1 of 5 repeats. A new test that does not pass every time is weak: investigate it (ADR-1352), never file it as friction.`]);
});

test("6.7 · a one-line helper call edited in place under the same title, of a wrapper declared in the test file or made by an imported function, is not among the new tests, while one given a new title is", (t) => {
  const helper = [
    'import { test } from "node:test";',
    "export function contractOn(backend) {",
    "  return (number, title, body) => {",
    "    test(`${number} [${backend.label}] ${title}`, body);",
    "  };",
    "}",
    "",
  ].join("\n");
  const local = (calls) => [
    'import { test } from "node:test";',
    "const local = (number, title, body) => {",
    "  test(`${number} <local> ${title}`, body);",
    "};",
    ...calls,
    "",
  ].join("\n");
  const imported = (calls) => [
    'import { contractOn } from "./testing/helpers.mjs";',
    'const contract = contractOn({ label: "memory" });',
    ...calls,
    "",
  ].join("\n");
  const { dir, git } = repository(t, {
    "src/testing/helpers.mjs": helper,
    "src/a.test.mjs": local(['local("4.1", "edited in place", () => { check(1); });', 'local("4.2", "old words", () => { check(2); });']),
    "src/b.test.mjs": imported(['contract("5.1", "edited through the import", () => { check(3); });', 'contract("5.2", "old words", () => { check(4); });']),
  });
  write(dir, {
    "src/a.test.mjs": local(['local("4.1", "edited in place", () => { check(10); });', 'local("4.2", "new words", () => { check(20); });']),
    "src/b.test.mjs": imported(['contract("5.1", "edited through the import", () => { check(30); });', 'contract("5.2", "new words", () => { check(40); });']),
  });
  git("add", "-A");
  git("commit", "-q", "-m", "change");

  assert.deepEqual(changeNewTests(dir).map(({ file, line, test }) => ({ file, line, test })), [
    { file: "src/a.test.mjs", line: 6, test: "4.2 <local> new words" },
    { file: "src/b.test.mjs", line: 4, test: "5.2 [${backend.label}] new words" },
  ]);
});

test("6.1 · tests declared through a helper that move to another folder with the helper they import, renumbered or with the file around them rewritten, are not new while the move is staged or committed, and a call added there is", (t) => {
  const helpers = [
    'import { test } from "node:test";',
    "export function contractOn(backend) {",
    "  return (number, title, body) => {",
    "    test(`${number} [${backend.label}] ${title}`, body);",
    "  };",
    "}",
    "",
  ].join("\n");
  const importing = (lines) => ['import { contractOn } from "./testing/helpers.js";', 'const contract = contractOn({ label: "memory" });', ...lines, ""].join("\n");
  const setup = (word) => Array.from({ length: 12 }, (_, at) => `const ${word}${at} = "${word} number ${at}";`);
  const { dir, git } = repository(t, {
    "src/old/testing/helpers.ts": helpers,
    "src/old/a.test.ts": importing([...setup("kept"), 'contract("5.1", "carried", () => { one(); });', 'contract("5.2", "also carried", () => { two(); });']),
    "src/old/b.test.ts": importing([...setup("before"), 'contract("5.3", "same words", () => { three(); });']),
  });
  mkdirSync(path.join(dir, "src/new/testing"), { recursive: true });
  git("mv", "src/old/testing/helpers.ts", "src/new/testing/helpers.ts");
  git("mv", "src/old/a.test.ts", "src/new/a.test.ts");
  git("mv", "src/old/b.test.ts", "src/new/b.test.ts");
  write(dir, {
    "src/new/a.test.ts": importing([...setup("kept"), 'contract("6.1", "carried", () => { one(); });', 'contract("6.2", "also carried", () => { two(); });',
      'contract("6.9", "added there", () => { nine(); });']),
    "src/new/b.test.ts": importing([...setup("rewritten").map((line) => line.toUpperCase().replace("CONST", "let")), 'contract("5.3", "same words", () => { three(); });']),
  });
  git("add", "-A");
  const found = () => changeNewTests(dir).map(({ file, test }) => ({ file, test }));
  const added = [{ file: "src/new/a.test.ts", test: "6.9 [${backend.label}] added there" }];

  assert.deepEqual(found(), added, "staged, not committed");
  git("commit", "-q", "-m", "move");
  assert.deepEqual(found(), added, "committed");
  write(dir, { "src/other.mjs": "export const other = 1;\n" });
  git("add", "-A");
  git("commit", "-q", "-m", "a later commit");
  assert.deepEqual(found(), added, "committed, with a later commit on top");
});

function repeating(t, dir, tests) {
  writeFileSync(path.join(dir, "entry.mjs"), ENTRY);
  const lines = [];
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const status = repeatTests({ root: dir, tests, entry: [path.join(dir, "entry.mjs")], env, print: (line) => lines.push(line) });
  assert.equal(status, 0, lines.join("\n"));
  return readFileSync(path.join(dir, "ran.txt"), "utf8").trim().split("\n").sort();
}

const fiveEach = (names) => names.flatMap((name) => Array(5).fill(name)).sort();

test("6.7 · a call of a helper that passes its title on to another helper is found by the title it gives, the passing line is not, and only the new tests repeat", (t) => {
  const source = (after) => [
    'import { appendFileSync } from "node:fs";',
    'import { test } from "node:test";',
    'const note = (name) => () => appendFileSync("ran.txt", name + "\\n");',
    'for (const backend of [{ label: "memory" }, { label: "postgres" }]) {',
    "  const numbered = (number, title, body) => {",
    "    test(`${number} [${backend.label}] ${title}`, body);",
    "  };",
    '  numbered("10.89", "an old one", () => { throw new Error("an old test ran"); });',
    ...after,
    "}",
    "",
  ].join("\n");
  const { dir, git } = repository(t, { "a.test.mjs": source([]) });
  write(dir, { "a.test.mjs": source([
    '  const contract = (title, body) => numbered("10.89", title, body);',
    '  const clearing = (title, body) => numbered("10.99", title, body);',
    "  const unholding = (title, body) => {",
    '    numbered("10.100", title, body);',
    "  };",
    '  contract("kept together", note("contract " + backend.label));',
    '  clearing("cleared alone", note("clearing " + backend.label));',
    '  unholding("taken off", note("unholding " + backend.label));',
  ]) });
  git("add", "-A");

  const found = changeNewTests(dir);
  assert.deepEqual(found.map(({ line, test }) => ({ line, test })), [
    { line: 14, test: "10.89 [${backend.label}] kept together" },
    { line: 15, test: "10.99 [${backend.label}] cleared alone" },
    { line: 16, test: "10.100 [${backend.label}] taken off" },
  ]);
  assert.deepEqual(repeating(t, dir, found), fiveEach(["contract", "clearing", "unholding"].flatMap((name) => [`${name} memory`, `${name} postgres`])));
});

test("6.7 · a call of an arrow helper whose body is an expression, or of one a concise arrow returns, declared in the file or imported, is found by its title and repeats", (t) => {
  const helpers = [
    'import { test } from "node:test";',
    "export const short = (number, title, body) => test(`${number} · short ${title}`, body);",
    "export const contractOn = (backend) => (number, title, body) => {",
    "  test(`${number} [${backend.label}] ${title}`, body);",
    "};",
    "",
  ].join("\n");
  const source = (calls) => [
    'import { appendFileSync } from "node:fs";',
    'import { test } from "node:test";',
    'import { contractOn, short } from "./testing/helpers.mjs";',
    'const note = (name) => () => appendFileSync("ran.txt", name + "\\n");',
    "const shout = (number, title) => String(number + title);",
    "const local = (number, title, body) => test(`${number} ${title}`, body);",
    "const madeOn = (backend) => (number, title, body) => {",
    "  test(`${number} <${backend.label}> ${title}`, body);",
    "};",
    'const made = madeOn({ label: "here" });',
    'const contract = contractOn({ label: "there" });',
    ...calls,
    "",
  ].join("\n");
  const { dir, git } = repository(t, { "testing/helpers.mjs": helpers, "a.test.mjs": source([]) });
  write(dir, { "a.test.mjs": source([
    'shout("4.0", "declares no test");',
    'local("4.1", "in the file", note("local"));',
    'short("4.2", "imported", note("short"));',
    'made("4.3", "made in the file", note("made"));',
    'contract("4.4", "made by an import", note("contract"));',
  ]) });
  git("add", "-A");

  const found = changeNewTests(dir);
  assert.deepEqual(found.map(({ line, test }) => ({ line, test })), [
    { line: 13, test: "4.1 in the file" },
    { line: 14, test: "4.2 · short imported" },
    { line: 15, test: "4.3 <${backend.label}> made in the file" },
    { line: 16, test: "4.4 [${backend.label}] made by an import" },
  ]);
  assert.deepEqual(repeating(t, dir, found), fiveEach(["local", "short", "made", "contract"]));
});

const madeBy = (name, mark) => [
  `export function ${name}(backend) {`,
  "  return (number, title, body) => {",
  `    test(\`\${number} ${mark[0]}\${backend.label}${mark[1]} \${title}\`, body);`,
  "  };",
  "}",
];
const moduleOf = (...lines) => ['import { test } from "node:test";', ...lines, ""].join("\n");

test("6.1 · tests declared through a helper the change moves out of a module it keeps are not new while the move is staged, committed, or under a later commit that edits the kept module again, and a call added beside them is", (t) => {
  const importing = (from, calls) => [`import { contractOn } from "./testing/${from}.js";`, 'const contract = contractOn({ label: "memory" });', ...calls, ""].join("\n");
  const { dir, git } = repository(t, {
    "src/testing/work.ts": moduleOf(...madeBy("contractOn", "[]"), 'export const ARC = "arc";'),
    "src/a.test.ts": importing("work", ['contract("5.1", "carried", () => { one(); });', 'contract("5.2", "also carried", () => { two(); });']),
  });
  write(dir, {
    "src/testing/work.ts": 'export const ARC = "arc";\n',
    "src/testing/contracts.ts": moduleOf(...madeBy("contractOn", "[]")),
    "src/a.test.ts": importing("contracts", ['contract("6.1", "carried", () => { one(); });', 'contract("6.2", "also carried", () => { two(); });',
      'contract("6.9", "added there", () => { nine(); });']),
  });
  git("add", "-A");
  const found = () => changeNewTests(dir).map(({ test }) => test);
  const seen = { staged: found() };
  git("commit", "-q", "-m", "move the helper");
  seen.committed = found();
  write(dir, { "src/testing/work.ts": 'export const ARC = "another arc";\n' });
  git("add", "-A");
  git("commit", "-q", "-m", "edit the kept module again");
  seen.later = found();

  const added = ["6.9 [${backend.label}] added there"];
  assert.deepEqual(seen, { staged: added, committed: added, later: added });
});

test("6.1 · after a branch merges an origin/main that added a helper to a module and calls of it to a test file, those calls moved with their helper out of the module are not new", (t) => {
  const importing = (imports, calls) => [...imports, 'const contract = contractOn({ label: "memory" });', 'const kept = storedOn({ label: "memory" });', ...calls, ""].join("\n");
  const first = ['import { contractOn } from "./testing/work.js";', 'const contract = contractOn({ label: "memory" });', 'contract("5.0", "stays", () => { zero(); });', ""].join("\n");
  const { dir, git } = repository(t, { "src/testing/work.ts": moduleOf(...madeBy("contractOn", "[]")), "src/a.test.ts": first });
  git("checkout", "-q", "-b", "mine");
  write(dir, { "src/own.mjs": "export const own = 1;\n" });
  git("add", "-A");
  git("commit", "-q", "-m", "the branch's first work");
  git("checkout", "-q", "-b", "theirs", "origin/main");
  write(dir, {
    "src/testing/work.ts": moduleOf(...madeBy("contractOn", "[]"), ...madeBy("storedOn", "{}")),
    "src/a.test.ts": importing(['import { contractOn, storedOn } from "./testing/work.js";'], ['contract("5.0", "stays", () => { zero(); });', 'kept("5.1", "carried", () => { one(); });']),
  });
  git("add", "-A");
  git("commit", "-q", "-m", "main adds a helper and a call");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "mine");
  git("merge", "-q", "--no-edit", "theirs");
  write(dir, {
    "src/testing/work.ts": moduleOf(...madeBy("contractOn", "[]")),
    "src/testing/contracts.ts": moduleOf(...madeBy("storedOn", "{}")),
    "src/a.test.ts": importing(['import { contractOn } from "./testing/work.js";', 'import { storedOn } from "./testing/contracts.js";'],
      ['contract("5.0", "stays", () => { zero(); });', 'kept("6.1", "carried", () => { one(); });', 'kept("6.9", "added there", () => { nine(); });']),
  });
  git("add", "-A");
  git("commit", "-q", "-m", "move the helper");

  assert.deepEqual(changeNewTests(dir).map(({ test }) => test), ["6.9 {${backend.label}} added there"]);
});

test("6.7 · a name declared with a type annotation from a function that returns a helper, imported or in the file, is read as that helper", (t) => {
  const type = "type Contract = (number: string, title: string, body: () => void) => void;";
  const source = (calls) => [
    'import { test } from "node:test";',
    'import { contractOn } from "./testing/work.js";',
    type,
    ...madeBy("madeHere", "<>").map((line) => line.replace("export ", "")),
    'const backend = { label: "memory" };',
    "const contract: Contract = contractOn(backend);",
    "const local: Contract = madeHere(backend);",
    "const spelt: (number: string, title: string, body: () => void) => void = contractOn(backend);",
    ...calls,
    "",
  ].join("\n");
  const { dir, git } = repository(t, { "src/testing/work.ts": moduleOf(...madeBy("contractOn", "[]")), "src/a.test.ts": source([]) });
  write(dir, { "src/a.test.ts": source([
    'contract("7.1", "typed by name", () => {});',
    'local("7.2", "typed from the file", () => {});',
    'spelt("7.3", "typed in full", () => {});',
  ]) });
  git("add", "-A");

  assert.deepEqual(changeNewTests(dir).map(({ test }) => test), [
    "7.1 [${backend.label}] typed by name",
    "7.2 <${backend.label}> typed from the file",
    "7.3 [${backend.label}] typed in full",
  ]);
});

test("6.7 · a helper whose file imports the helper it passes its title to from a third file, its path read from the second, is found, also when those two files import each other", (t) => {
  const source = (calls) => ['import { contract } from "./testing/helpers.js";', ...calls, ""].join("\n");
  const helpers = [
    'import { numbered } from "../shared/numbered.js";',
    'export const mark = "mark";',
    'export const contract = (title, body) => numbered("10.89", title, body);',
    "",
  ].join("\n");
  const numbered = (imports) => moduleOf(
    ...imports,
    "export const numbered = (number, title, body) => {",
    "  test(`${number} · ${title}`, body);",
    "};",
  );
  const read = (imports) => {
    const { dir, git } = repository(t, { "src/x/testing/helpers.ts": helpers, "src/x/shared/numbered.ts": numbered(imports), "src/x/a.test.ts": source([]) });
    write(dir, { "src/x/a.test.ts": source(['contract("kept together", () => {});']) });
    git("add", "-A");
    return changeNewTests(dir).map(({ test }) => test);
  };

  const listed = ["10.89 · kept together"];
  assert.deepEqual({ oneWay: read([]), eachWay: read(['import { mark } from "../testing/helpers.js";']) }, { oneWay: listed, eachWay: listed });
});

test("6.7 · a helper declared in the test file or imported, with a type annotation or a written-out function type on its name, is read as that helper", (t) => {
  const declared = (name, type, mark) => [
    `const ${name}: ${type} = (number, title, body) => {`,
    `  test(\`\${number} ${mark} \${title}\`, body);`,
    "};",
  ];
  const spelt = "(number: string, title: string, body: () => void) => void";
  const type = `type Contract = ${spelt};`;
  const source = (calls) => [
    'import { test } from "node:test";',
    'import { theirs, theirsSpelt } from "./testing/work.js";',
    type,
    ...declared("named", "Contract", "named"),
    ...declared("full", spelt, "full"),
    ...calls,
    "",
  ].join("\n");
  const { dir, git } = repository(t, {
    "src/testing/work.ts": moduleOf(type, ...declared("theirs", "Contract", "theirs"), ...declared("theirsSpelt", spelt, "spelt")).replace(/^const /gm, "export const "),
    "src/a.test.ts": source([]),
  });
  write(dir, { "src/a.test.ts": source([
    'named("8.1", "typed by name", () => {});',
    'full("8.2", "typed in full", () => {});',
    'theirs("8.3", "imported, typed by name", () => {});',
    'theirsSpelt("8.4", "imported, typed in full", () => {});',
  ]) });
  git("add", "-A");

  assert.deepEqual(changeNewTests(dir).map(({ test }) => test), [
    "8.1 named typed by name",
    "8.2 full typed in full",
    "8.3 theirs imported, typed by name",
    "8.4 spelt imported, typed in full",
  ]);
});

const checksModule = (mark) => [
  'import { appendFileSync } from "node:fs";',
  'import { test } from "node:test";',
  'const note = (name) => appendFileSync("ran.txt", name + "\\n");',
  `export const check = (number, title, data) => test(\`\${number} \${title}\`, () => note(\`${mark}\${number} \${title}\`));`,
  "export const named = (name) => test(`1.1 ${name}`, () => note(`1.1 ${name}`));",
  "export const held = (number, title, body) => test(`${number} ${title}`, body);",
  "",
].join("\n");
const checking = (names, calls, from = "checks") => [`import { ${names} } from "./testing/${from}.mjs";`, "const rows = [];", "const columns = [];", "const shared = () => {};", ...calls, ""].join("\n");

test("6.7 · a helper call holding no function of its own is not new only when its title after the number, its other arguments and the helper's test body match one the change takes away, while a call holding its own function is matched by that function", (t) => {
  const { dir, git } = repository(t, {
    "testing/checks.mjs": checksModule(""),
    "testing/loose.mjs": checksModule("loose "),
    "old/testing/checks.mjs": checksModule(""),
    "old/b.test.mjs": checking("check", ['check("5.4", "kept when moved with its helper");', 'check("5.41", "kept with its data when moved", "rows");']),
    "a.test.mjs": checking("check, named, held", [
      'check("5.1", "reads a row");',
      'named("opens the door");',
      'named("kept in another file");',
      'check("5.3", "kept when renumbered");',
      'check("5.5", "holds nothing", null);',
      'check("5.7", "holds a shared function", shared);',
      'check("5.9", "kept with nothing", null);',
      'check("5.10", "swaps its names", rows);',
      'check("5.12", "swaps its text", "rows");',
      'check("5.21", "turns a => b");',
      'held("5.30", "old words", () => { kept(1); });',
      'held("5.31", "older words", function () { kept(2); });',
    ]),
    "c.test.mjs": checking("check", ['check("5.11", "checked by another body");']),
  });
  mkdirSync(path.join(dir, "new"));
  git("mv", "old/testing", "new/testing");
  git("mv", "old/b.test.mjs", "new/b.test.mjs");
  write(dir, {
    "new/b.test.mjs": checking("check", ['check("6.4", "kept when moved with its helper");', 'check("6.41", "kept with its data when moved", "rows");']),
    "a.test.mjs": checking("check, named, held", [
      'check("5.2", "writes a row");',
      'named("shuts the door");',
      'check("6.3", "kept when renumbered");',
      'check("5.6", "holds nothing either", null);',
      'check("5.8", "holds that function too", shared);',
      'check("6.9", "kept with nothing", null);',
      'check("6.10", "swaps its names", columns);',
      'check("6.12", "swaps its text", "columns");',
      'check("5.22", "turns a function into c");',
      'held("5.32", "new words", () => { kept(1); });',
      'held("5.33", "newer words", function () { kept(2); });',
    ]),
    "c.test.mjs": checking("check", ['check("6.11", "checked by another body");'], "loose"),
    "e.test.mjs": checking("named", ['named("kept in another file");']),
  });
  git("add", "-A");

  const found = changeNewTests(dir);
  assert.deepEqual(found.map(({ file, test }) => `${file} › ${test}`).sort(), [
    "a.test.mjs › 1.1 shuts the door",
    "a.test.mjs › 5.2 writes a row",
    "a.test.mjs › 5.22 turns a function into c",
    "a.test.mjs › 5.6 holds nothing either",
    "a.test.mjs › 5.8 holds that function too",
    "a.test.mjs › 6.10 swaps its names",
    "a.test.mjs › 6.12 swaps its text",
    "c.test.mjs › 6.11 checked by another body",
  ]);
  assert.deepEqual(repeating(t, dir, found), fiveEach(["1.1 shuts the door", "5.2 writes a row", "5.22 turns a function into c", "5.6 holds nothing either",
    "5.8 holds that function too", "6.10 swaps its names", "6.12 swaps its text", "loose 6.11 checked by another body"]));
});

test("6.5 · --moved-from lists a title-only helper call the other folder holds, and not one whose title, other argument or helper test body differs there", (t) => {
  const there = repository(t, {
    "tools/testing/checks.mjs": checksModule(""),
    "tools/a.test.mjs": checking("check", ['check("9.1", "over there");', 'check("9.4", "takes text", "rows");']),
    "tools/b.test.mjs": checking("check", ['check("9.3", "checked differently");']),
  });
  const { dir, git } = repository(t, { "packages/base-dev-loop/package.json": "{}\n" });
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  write(dir, {
    "packages/thing/src/testing/checks.mjs": checksModule(""),
    "packages/thing/src/testing/loose.mjs": checksModule("loose "),
    "packages/thing/src/b.test.mjs": checking("check", ['check("1.1", "something else");', 'check("1.2", "over there");', 'check("1.4", "takes text", "columns");']),
    "packages/thing/src/c.test.mjs": checking("check", ['check("1.3", "checked differently");'], "loose"),
  });
  commit();

  const wrote = spawnSync(process.execPath, [COMMAND, "--moved-from", there.dir], { cwd: dir, encoding: "utf8", timeout: 120_000 });
  assert.equal(wrote.status, 0, `${wrote.stdout}${wrote.stderr}`);
  commit();

  assert.deepEqual(changeNewTests(dir).map(({ test }) => test).sort(), ["1.1 something else", "1.3 checked differently", "1.4 takes text"]);
  assert.match(wrote.stdout, /listed 1 of 4 new tests as moved/);
});

const COMMAND = fileURLToPath(new URL("./repeat-new-tests.mjs", import.meta.url));

function noting(cases) {
  return [
    'import { appendFileSync } from "node:fs";',
    'import { test } from "node:test";',
    'const note = (name) => appendFileSync("ran.txt", name + "\\n");',
    ...cases.map(([title, body, options]) => `test("${title}", ${options === undefined ? "" : `${options}, `}() => { note("${body}"); });`),
    "",
  ].join("\n");
}

test("6.5 · --moved-from writes moved-tests.json and runs no test; committed, it leaves new only the tests whose bodies the other repository's HEAD test files lack, each listing excusing one test, the command printing how many counted as moved, and a file already on origin/main excuses nothing", (t) => {
  const committed = [["9.1 · over there", "carried"], ["9.2 · over there", "before"], ["9.3 · over there", "twin"], ["9.4 · over there", "twin"]];
  const there = repository(t, { "tools/a.test.mjs": noting(committed), "tools/helper.mjs": noting([["9.5 · not in a test file", "helper"]]) });
  write(there.dir, { "tools/a.test.mjs": noting([...committed, ["9.6 · never committed there", "uncommitted"]]) });

  const { dir, git } = repository(t, {
    ".gitignore": "node_modules\n.pgtest\nran.txt\n",
    "packages/base-dev-loop/package.json": "{}\n",
  });
  write(dir, {
    "entry.mjs": ENTRY,
    "node_modules/tsx/package.json": JSON.stringify({ name: "tsx", type: "module", exports: "./index.mjs" }),
    "node_modules/tsx/index.mjs": "",
    "packages/thing/src/b.test.mjs": noting([["1.1 · carried", "carried"], ["1.2 · altered", "after"], ["1.3 · really new", "fresh"],
      ["1.4 · first twin", "twin"], ["1.5 · second twin", "twin"], ["1.6 · never committed there", "uncommitted"], ["1.7 · in no test file there", "helper"]]),
  });
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  commit();
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const command = (...args) => {
    const run = spawnSync(process.execPath, [COMMAND, ...args], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
    return { status: run.status, out: `${run.stdout}${run.stderr}` };
  };
  const found = () => changeNewTests(dir).map(({ test }) => test).sort();
  const list = path.join(dir, "packages", "base-dev-loop", "moved-tests.json");

  const wrote = command("--moved-from", there.dir);
  assert.equal(wrote.status, 0, wrote.out);
  assert.doesNotMatch(wrote.out, /repeat 1 of/);
  assert.equal(existsSync(path.join(dir, "ran.txt")), false, "writing the list runs no test");
  assert.ok(existsSync(list), wrote.out);
  assert.doesNotMatch(readFileSync(list, "utf8"), /carried|twin|note\(/, "the list holds hashes, not bodies");
  commit();

  const stillNew = ["1.2 · altered", "1.3 · really new", "1.6 · never committed there", "1.7 · in no test file there"];
  assert.deepEqual(found(), stillNew);
  const again = command("--moved-from", there.dir);
  assert.equal(again.status, 0, again.out);
  assert.deepEqual(found(), stillNew, "writing the list a second time keeps what it excused");

  const repeated = command("entry.mjs");
  assert.equal(repeated.status, 0, repeated.out);
  assert.deepEqual(readFileSync(path.join(dir, "ran.txt"), "utf8").trim().split("\n").sort(),
    ["after", "fresh", "helper", "uncommitted"].flatMap((name) => Array(5).fill(name)), repeated.out);
  const said = repeated.out.split("\n").filter((line) => /\bmoved\b/.test(line));
  assert.ok(said.some((line) => /(?<![\d.])3(?![\d.])/.test(line)), `the three counted as moved are printed:\n${repeated.out}`);

  write(dir, { "packages/thing/src/d.test.mjs": noting([["1.8 · a second copy", "carried"]]) });
  commit();
  const copies = found();
  assert.deepEqual(copies.filter((title) => !/^1\.[18] /.test(title)), stillNew);
  assert.equal(copies.filter((title) => /^1\.[18] /.test(title)).length, 1, `one listing excuses one of the two tests with that body: ${copies.join("; ")}`);

  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(dir, { "packages/thing/src/c.test.mjs": noting([["2.1 · carried once more", "carried"], ["2.2 · twin once more", "twin"]]) });
  commit();
  assert.deepEqual(found(), ["2.1 · carried once more", "2.2 · twin once more"], "a list the change does not touch excuses nothing");

  const edited = command("--moved-from", there.dir);
  assert.equal(edited.status, 0, edited.out);
  commit();
  assert.deepEqual(found(), [], "a list the change edits excuses again");
});

test("6.5 · --moved-from lists a moved test declared through an imported helper, the other repository's helper read as its HEAD holds it, and one whose body altered is still new", (t) => {
  const helpers = [
    'import { test } from "node:test";',
    "export const contract = (number: string, title: string, body: () => void) => {",
    "  test(`${number} · ${title}`, body);",
    "};",
    "",
  ].join("\n");
  const importing = (lines) => ['import { contract } from "./testing/helpers.js";', ...lines, ""].join("\n");
  const there = repository(t, {
    "tools/testing/helpers.ts": helpers,
    "tools/a.test.ts": importing(['contract("9.1", "over there", () => { carried(); });', 'contract("9.2", "over there", () => { before(); });']),
  });
  write(there.dir, { "tools/testing/helpers.ts": "export const contract = () => {};\n" });
  const { dir, git } = repository(t, { "packages/base-dev-loop/package.json": "{}\n" });
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  write(dir, {
    "packages/thing/src/testing/helpers.ts": helpers,
    "packages/thing/src/b.test.ts": importing(['contract("1.1", "carried", () => { carried(); });', 'contract("1.2", "altered", () => { after(); });']),
  });
  commit();

  const wrote = spawnSync(process.execPath, [COMMAND, "--moved-from", there.dir], { cwd: dir, encoding: "utf8", timeout: 120_000 });
  assert.equal(wrote.status, 0, `${wrote.stdout}${wrote.stderr}`);
  assert.match(wrote.stdout, /listed 1 of 2 new tests as moved/);
  commit();

  assert.deepEqual(changeNewTests(dir).map(({ test }) => test), ["1.2 · altered"]);
});

test("6.5 · a test's body is the function it runs: one the other repository holds that only gained, lost or changed its options is not new, and one whose function altered still is", (t) => {
  const there = repository(t, { "tools/a.test.mjs": noting([["9.1 · over there", "untimed"], ["9.2 · over there", "unskipped"],
    ["9.3 · over there", "lost", "{ timeout: 60_000 }"], ["9.4 · over there", "retimed", "{ timeout: 60_000 }"], ["9.5 · over there", "before"]]) });
  const { dir, git } = repository(t, { "packages/base-dev-loop/package.json": "{}\n" });
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  write(dir, { "packages/thing/src/b.test.mjs": noting([
    ["1.1 · gained a timeout", "untimed", "{ timeout: 300_000 }"],
    ["1.2 · gained a skip", "unskipped", '{ skip: process.platform === "win32" && "platform:posix: signals, and process groups" }'],
    ["1.3 · lost its timeout", "lost"],
    ["1.4 · its timeout changed", "retimed", "{ timeout: 300_000 }"],
    ["1.5 · altered under its options", "after", "{ timeout: 300_000 }"],
  ]) });
  commit();

  const wrote = spawnSync(process.execPath, [COMMAND, "--moved-from", there.dir], { cwd: dir, encoding: "utf8", timeout: 120_000 });
  assert.equal(wrote.status, 0, `${wrote.stdout}${wrote.stderr}`);
  commit();

  assert.deepEqual(changeNewTests(dir).map(({ test }) => test), ["1.5 · altered under its options"]);
});
