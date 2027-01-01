import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import * as repeatNewTests from "./repeat-new-tests.mjs";
import { changeNewTests, repeatTests } from "./repeat-new-tests.mjs";

function repository(t, files) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "repeat-new-")));
  t.after(() => removeTemp(dir));
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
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

test("6.1 · a numbered added test is still found below a regex whose character class holds a slash and a quote, and below a division followed by an array left open at its line's end", (t) => {
  const { dir, git } = repository(t, { "src/c.mjs": `export const c = 1;\n` });
  write(dir, {
    "e.test.mjs": `const cls = /[/']/;\n`
      + `test("7.1 · below a class holding a slash and a quote", () => { cls.test('x'); });\n`
      + `const share = sum\n  / [count++ / '/'.length,\n  1].length;\n`
      + `test("7.2 · below a bracket left open at its line's end", () => { use('x'); });\n`,
  });
  git("add", "-A");

  assert.deepEqual(changeNewTests(dir).map(({ line, test }) => `${line} ${test}`),
    ["2 7.1 · below a class holding a slash and a quote", "6 7.2 · below a bracket left open at its line's end"]);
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

const OTHER_IDENTITY = Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((role) => [
  [`GIT_${role}_NAME`, "someone else"], [`GIT_${role}_EMAIL`, "else@example.com"], [`GIT_${role}_DATE`, "2001-02-03T04:05:06Z"],
]));

function underIdentity(identity, run) {
  const before = Object.fromEntries(Object.keys(identity).map((name) => [name, process.env[name]]));
  Object.assign(process.env, identity);
  try {
    return run();
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("6.8 · --moved-from with --to lists one record of the copied folder beside the hashes, replaced by the next run and dropped by a run without --to; movedBase then gives the same commit every time, holding the folder's HEAD files at that path and no ref, the merge base itself for a record already on it, and an error naming commit, folder and command when the files are not held", async (t) => {
  const there = repository(t, {
    "README.md": "their repository\n",
    "plugins/voice/package.json": "{}\n",
    "plugins/voice/src/host.mjs": "export const host = 1;\n",
    "plugins/voice/src/left.mjs": "export const left = 1;\n",
    "plugins/voice/src/a.test.mjs": noting([["9.1 · over there", "carried"]]),
  });
  write(there.dir, { "plugins/voice/src/host.mjs": "export const host = 'not committed there';\n" });
  const source = path.join(there.dir, "plugins", "voice");
  const commit = there.git("rev-parse", "HEAD").trim();
  const tree = there.git("rev-parse", "HEAD:plugins/voice").trim();
  const rows = (listing) => listing.split("\n").filter(Boolean);
  const theirs = rows(there.git("ls-tree", "-r", "HEAD:plugins/voice")).map((row) => row.replaceAll("\t", "\tfactory/plugins/voice/"));

  const { dir, git } = repository(t, { "packages/base-dev-loop/package.json": "{}\n", "src/own.mjs": "export const own = 1;\n" });
  const from = git("rev-parse", "HEAD").trim();
  const commitAll = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  write(dir, {
    "factory/plugins/voice/src/host.mjs": "export const host = 2;\n",
    "factory/plugins/voice/src/a.test.mjs": noting([["1.1 · carried", "carried"], ["1.2 · really new", "fresh"]]),
    "src/own.mjs": "export const own = 2;\n",
  });
  commitAll();
  const list = path.join(dir, "packages", "base-dev-loop", "moved-tests.json");
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const moveFrom = (...to) => {
    const run = spawnSync(process.execPath, [COMMAND, "--moved-from", source, ...to], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    const listed = JSON.parse(readFileSync(list, "utf8"));
    return { listed, hashes: listed.filter((entry) => typeof entry === "string"), records: listed.filter((entry) => typeof entry !== "string") };
  };
  const refs = () => git("for-each-ref");
  const before = refs();

  const first = moveFrom("--to", "factory/plugins/voice");
  assert.equal(first.records.length, 1, `one record of the copy beside the hashes: ${JSON.stringify(first.listed)}`);
  const [record] = first.records;
  assert.deepEqual(Object.keys(record).sort(), ["commit", "folder", "to", "tree"]);
  assert.deepEqual([record.commit, record.to, record.tree], [commit, "factory/plugins/voice", tree]);
  assert.match(record.folder, /(?:^|[\\/])plugins[\\/]voice$/);
  assert.equal(first.hashes.length, 1, JSON.stringify(first.listed));
  assert.equal(refs(), before, "no branch or ref holds the copied files");

  assert.deepEqual(moveFrom("--to", ".\\factory\\plugins\\voice\\").records, [record], "a second run replaces the record");
  const without = moveFrom();
  assert.deepEqual(without.records, [], "a run without --to drops the record");
  assert.deepEqual(without.hashes, first.hashes);
  assert.equal(repeatNewTests.movedBase(dir, from), from, "a list with no record leaves the merge base");
  moveFrom("--to", "factory/plugins/voice");
  commitAll();
  assert.deepEqual(changeNewTests(dir).map(({ test }) => test), ["1.2 · really new"], "the hashes excuse tests beside a record");

  await removeTemp(there.dir);
  const held = refs();
  const base = repeatNewTests.movedBase(dir, from);
  assert.equal(underIdentity(OTHER_IDENTITY, () => repeatNewTests.movedBase(dir, from)), base, "the same commit for the same inputs");
  assert.notEqual(base, from);
  assert.deepEqual(rows(git("ls-tree", "-r", base)).sort(), [...rows(git("ls-tree", "-r", from)), ...theirs].sort());
  assert.equal(git("cat-file", "blob", `${base}:factory/plugins/voice/src/host.mjs`), "export const host = 1;\n");
  assert.equal(refs(), held, "no branch or ref holds the comparison commit");

  const kept = readFileSync(list, "utf8");
  const lost = { ...record, folder: "their-repository/plugins/voice", tree: "2".repeat(40) };
  write(dir, { "packages/base-dev-loop/moved-tests.json": JSON.stringify([lost]) });
  commitAll();
  assert.throws(() => repeatNewTests.movedBase(dir, from), (error) => {
    for (const named of [commit, lost.folder, "repeat-new-tests.mjs", "--moved-from", "--to factory/plugins/voice"]) {
      assert.ok(error.message.includes(named), `the refusal names ${named}: ${error.message}`);
    }
    return true;
  });

  write(dir, { "packages/base-dev-loop/moved-tests.json": kept });
  commitAll();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const landed = git("rev-parse", "HEAD").trim();
  write(dir, { "packages/base-dev-loop/moved-tests.json": JSON.stringify([...JSON.parse(kept), "0".repeat(16)]) });
  commitAll();
  assert.equal(repeatNewTests.movedBase(dir, landed), landed, "a record the merge base already lists counts for no later change");
});

const FILLER = "(x.) ".repeat(800);
const longTitle = (number) => `${number} · ${FILLER}end`;

const RECORDING = `import { appendFileSync } from "node:fs";
appendFileSync("commands.txt", [process.execPath, ...process.argv.slice(1)].join(" ").length + "\\n");
`;

const ENTRY_BY_FILE = `${RECORDING}import { mkdirSync } from "node:fs";
import { run } from "node:test";
const args = process.argv.slice(2);
const pattern = args.find((arg) => arg.startsWith("--test-name-pattern="));
const stream = run({ files: args.filter((arg) => !arg.startsWith("--")), testNamePatterns: pattern ? [new RegExp(pattern.slice(20))] : undefined });
mkdirSync(".pgtest", { recursive: true });
for await (const event of stream) {
  if (event.type === "test:fail" && event.data.details.type !== "suite") {
    process.exitCode = 1;
    appendFileSync(".pgtest/red-runs.jsonl", JSON.stringify({ file: event.data.file.split(/[\\\\/]/).at(-1), test: event.data.name }) + "\\n");
  }
}
`;

const DIES_ON_B_ALONE = `${RECORDING}if (process.argv.slice(2).filter((arg) => !arg.startsWith("--")).join() === "b.test.mjs") process.exit(1);
`;

test("6.7 · new tests whose titles overrun one Windows command line all run in every repeat and the old test never, in commands under 32,767 characters; passing repeats pass, a repeat with failing commands fails once and names each flaky test with its count, a command dying unnamed blames only its own files, and a change that fits one command starts one per repeat", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "repeat-long-")));
  t.after(() => removeTemp(dir));
  const first = "1.1";
  const inA = [first, "1.2"];
  const inB = Array.from({ length: 11 }, (_, at) => `2.${at + 1}`);
  const last = inB.at(-1);
  const fails = { [first]: [2], [last]: [2, 3] };
  const file = (numbers) => [
    'import { appendFileSync, readFileSync } from "node:fs";',
    'import { test } from "node:test";',
    `const fails = ${JSON.stringify(fails)};`,
    "const body = (number) => () => {",
    '  appendFileSync("ran.txt", number + "\\n");',
    '  const runs = readFileSync("ran.txt", "utf8").split("\\n").filter((line) => line === number).length;',
    '  if (fails[number]?.includes(runs)) throw new Error(number + " fails on run " + runs);',
    "};",
    ...numbers.map((number) => `test(${JSON.stringify(longTitle(number))}, body("${number}"));`),
    'test("3.1 · short", body("3.1"));',
    'test("9.9 · old", body("9.9"));',
    "",
  ].join("\n");
  write(dir, { "a.test.mjs": file(inA), "b.test.mjs": file(inB), "entry.mjs": ENTRY_BY_FILE, "dies.mjs": DIES_ON_B_ALONE });
  const tests = [...inA.map((number) => ({ file: "a.test.mjs", test: longTitle(number) })), ...inB.map((number) => ({ file: "b.test.mjs", test: longTitle(number) }))];
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const read = (name) => existsSync(path.join(dir, name)) ? readFileSync(path.join(dir, name), "utf8").split("\n").filter(Boolean) : [];
  const repeat = (changed, times, entry) => {
    for (const name of ["ran.txt", "commands.txt"]) rmSync(path.join(dir, name), { force: true });
    const lines = [];
    const status = repeatTests({ root: dir, tests: changed, times, entry: [path.join(dir, entry)], env, print: (line) => lines.push(line.replaceAll(FILLER, "…")) });
    const lengths = read("commands.txt").map(Number);
    assert.ok(lengths.every((length) => length < 32_767), `a command reached Windows' 32,767 characters: ${lengths.join(", ")}\n${lines.join("\n")}`);
    return { status, lines, commands: lengths.length, ran: read("ran.txt").sort() };
  };
  const each = (times) => [...inA, ...inB].flatMap((number) => Array(times).fill(number)).sort();
  const rounds = (lines) => lines.filter((line) => /^repeat \d/.test(line)).map((line) => line.replace(/ in [\d.]+ s$/, ""));
  const flaky = (lines) => lines.filter((line) => line.startsWith("flaky:")).sort();
  const weak = "A new test that does not pass every time is weak: investigate it (ADR-1352), never file it as friction.";

  const passed = repeat(tests, 1, "entry.mjs");
  assert.equal(passed.status, 0, passed.lines.join("\n"));
  assert.deepEqual(passed.ran, each(1), passed.lines.join("\n"));
  assert.deepEqual(flaky(passed.lines), []);

  const failed = repeat(tests, 3, "entry.mjs");
  assert.equal(failed.status, 1, failed.lines.join("\n"));
  assert.deepEqual(failed.ran, each(3), failed.lines.join("\n"));
  assert.deepEqual(rounds(failed.lines), ["repeat 1 of 3: passed", "repeat 2 of 3: FAILED", "repeat 3 of 3: FAILED"]);
  assert.deepEqual(flaky(failed.lines), [
    `flaky: a.test.mjs › ${first} · …end failed 1 of 3 repeats. ${weak}`,
    `flaky: b.test.mjs › ${last} · …end failed 2 of 3 repeats. ${weak}`,
  ]);

  const died = repeat(tests, 2, "dies.mjs");
  assert.equal(died.status, 1, died.lines.join("\n"));
  assert.deepEqual(rounds(died.lines), ["repeat 1 of 2: FAILED", "repeat 2 of 2: FAILED"]);
  assert.deepEqual(flaky(died.lines), [`flaky: b.test.mjs failed 2 of 2 repeats. ${weak}`]);

  const small = repeat([{ file: "a.test.mjs", test: "3.1 · short" }, { file: "b.test.mjs", test: "3.1 · short" }], 2, "entry.mjs");
  assert.equal(small.status, 0, small.lines.join("\n"));
  assert.equal(small.commands, 2, "tests that fit one command start one per repeat");
  assert.deepEqual(small.ran, ["3.1", "3.1", "3.1", "3.1"]);
});

const GIVEN = `import { appendFileSync } from "node:fs";
appendFileSync("given.txt", JSON.stringify({ length: [process.execPath, ...process.argv.slice(1)].join(" ").length, args: process.argv.slice(2) }) + "\\n");
`;

const longPath = (number) => `packages/library/src/${"a-deeply-nested-folder/".repeat(6)}case-${number}.test.ts`;

function commandsFit(t, tests) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "repeat-paths-")));
  t.after(() => removeTemp(dir));
  write(dir, { "entry.mjs": GIVEN });
  const given = path.join(dir, "given.txt");
  const repeats = [];
  let seen = 0;
  const print = (line) => {
    if (!/^repeat \d/.test(line)) return;
    const commands = existsSync(given) ? readFileSync(given, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one)) : [];
    repeats.push(commands.slice(seen));
    seen = commands.length;
  };
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const status = repeatTests({ root: dir, tests, times: 2, entry: [path.join(dir, "entry.mjs")], env, print });

  const lengths = repeats.flat().map(({ length }) => length);
  assert.ok(lengths.every((length) => length < 32_767), `a command reached Windows' 32,767 characters: ${lengths.join(", ")}`);
  assert.equal(status, 0);
  assert.equal(repeats.length, 2);
  for (const [round, commands] of repeats.entries()) {
    const named = commands.map(({ args }) => {
      const pattern = args.find((arg) => arg.startsWith("--test-name-pattern="));
      assert.ok(pattern, "a command with no name pattern would run old tests");
      return { files: new Set(args.filter((arg) => !arg.startsWith("--"))), pattern: new RegExp(pattern.slice(20)) };
    });
    const missed = tests.filter(({ file, test }) => !named.some(({ files, pattern }) => files.has(file) && pattern.test(test)));
    assert.deepEqual(missed.map(({ file, test }) => `${file} › ${test}`), [], `repeat ${round + 1} left new tests out`);
  }
}

test("6.7 · many short-titled new tests, each in its own file with a long path, start only commands under 32,767 characters, and every repeat names each test's file and title in one command", (t) => {
  commandsFit(t, Array.from({ length: 300 }, (_, at) => ({ file: longPath(at + 1), test: `1.${at + 1} · short` })));
});

test("6.7 · one title that is new in many files with long paths starts only commands under 32,767 characters, and every repeat names each of the files with the title in one command", (t) => {
  commandsFit(t, Array.from({ length: 300 }, (_, at) => ({ file: longPath(at + 1), test: "7.1 · shared by every backend file" })));
});

test("6.9 · when a repeat's command cannot start, the step fails printing the system's start error once, calls no test flaky and starts no further command or repeat", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "repeat-new-")));
  t.after(() => removeTemp(dir));
  const root = path.join(dir, "missing");
  const { code } = spawnSync(process.execPath, ["--version"], { cwd: root }).error;
  let started = 0;
  const env = Object.defineProperty({ ...process.env }, "REPEAT_STARTS", { enumerable: true, get: () => String(started += 1) });
  const tests = Array.from({ length: 300 }, (_, at) => ({ file: longPath(at + 1), test: `1.${at + 1} · short` }));
  const lines = [];
  const status = repeatTests({ root, tests, entry: [path.join(dir, "entry.mjs")], env, print: (line) => lines.push(line) });
  assert.deepEqual(
    { failed: status > 0, started, naming: lines.filter((line) => line.includes(code)).length, flaky: lines.filter((line) => /flaky/.test(line)).length },
    { failed: true, started: 1, naming: 1, flaky: 0 },
    `expected one line naming ${code}; the step printed ${lines.length} lines, of which:\n${lines.slice(1, 4).join("\n")}`,
  );
});
