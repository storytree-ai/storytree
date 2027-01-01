import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { RULES } from "./index.mjs";

const ESCAPE = "escape_a7ff38152c69";
const HARNESS = "packages/repo-checks/src/door/test.mjs";
const REPEAT = "packages/base-dev-loop/src/repeat-new-tests.mjs";
const GUARD = "packages/base-dev-loop/src/provision-worktree.mjs";

async function problemsAt(root) {
  const { bareTestHarnessProblems } = await import("./bare-test-harness.mjs");
  return bareTestHarnessProblems(root);
}

async function problemsOf(t, files, deleted = []) {
  const root = mkdtempSync(path.join(tmpdir(), "bare-test-harness-"));
  t.after(() => removeTemp(root));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "-A"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  for (const file of deleted) rmSync(path.join(root, file));
  return problemsAt(root);
}

function rootPackage(scripts) {
  return JSON.stringify({ name: "storytree", private: true, type: "module", scripts }, null, 2);
}

function scriptFiles(...files) {
  return Object.fromEntries(files.map((file) => [file, "process.exitCode = 0;\n"]));
}

const REPOSITORY_FILES = {
  "package.json": rootPackage({
    storytree: `node ${GUARD} --check && node --import tsx packages/cli/src/bins/storytree.ts`,
    test: `node ${GUARD} --check && node --import tsx ${HARNESS}`,
    "test:repeat": `node ${REPEAT} ${HARNESS}`,
  }),
  ...scriptFiles(GUARD, HARNESS, REPEAT, "packages/cli/src/bins/storytree.ts", "scripts/wrap.mjs", "scripts/seed.mjs"),
};

function ciYml(...runs) {
  return [
    `name: CI\n`,
    `on: [pull_request]\n`,
    `jobs:\n`,
    `  platforms:\n    runs-on: ubuntu-latest\n    steps:\n`,
    `      - uses: actions/checkout@v6\n`,
    ...runs.map((run) => run.includes("\n")
      ? `      - run: |\n${run.split("\n").map((line) => `          ${line}\n`).join("")}`
      : `      - run: ${run}\n`),
  ].join("");
}

function assertRefuses(problem, { workflow, job, at }) {
  assert.ok(problem.includes(workflow), `names the workflow ${workflow}: ${problem}`);
  assert.match(problem, new RegExp(`\\bjob ${job}\\b`), `names job ${job}: ${problem}`);
  assert.ok(problem.includes(at), `names ${at}: ${problem}`);
  assert.match(problem, /\bnpm_execpath\b/, `names npm_execpath: ${problem}`);
  assert.ok(problem.includes(ESCAPE), `names ${ESCAPE}: ${problem}`);
  assert.match(problem, /\bpnpm script\b/, `says to run it through a pnpm script: ${problem}`);
}

test(`14.19 · bareTestHarnessProblems refuses ${ESCAPE}'s own instance, ci.yml's repeat step running node ${REPEAT} ${HARNESS}: exactly one problem names ci.yml, job platforms, a test entry of the command, npm_execpath, the escape and a pnpm script`, async (t) => {
  const workflow = [
    `name: CI\n`,
    `on: [pull_request]\n`,
    `jobs:\n`,
    `  platforms:\n    runs-on: ubuntu-latest\n    steps:\n`,
    `      - uses: actions/checkout@v6\n`,
    `      - run: pnpm install --frozen-lockfile\n`,
    `      - run: pnpm test\n`,
    `      - name: Repeat the tests this pull request adds\n`,
    `        if: github.event_name == 'pull_request' && matrix.shard == 1\n`,
    `        timeout-minutes: 15\n`,
    `        run: node ${REPEAT} ${HARNESS}\n`,
  ].join("");
  const problems = await problemsOf(t, { ...REPOSITORY_FILES, ".github/workflows/ci.yml": workflow });
  assert.equal(problems.length, 1, problems.join("\n"));
  const entry = problems[0].includes(HARNESS) ? HARNESS : REPEAT;
  assertRefuses(problems[0], { workflow: "ci.yml", job: "platforms", at: entry });
});

test(`14.19 · bareTestHarnessProblems refuses node on ${HARNESS} with flags before it, written with ./, through pnpm exec, after xvfb-run -a, in a multi-line run block, and handed as an argument to a script that is no test entry: one problem each, naming ${HARNESS} (${ESCAPE})`, async (t) => {
  const variants = {
    "the entry as node's script, after flags": `node --import tsx ${HARNESS}`,
    "written with ./": `node --import tsx ./${HARNESS}`,
    "through pnpm exec": `pnpm exec node --import tsx ${HARNESS}`,
    "after a wrapper": `xvfb-run -a node --import tsx ${HARNESS}`,
    "in a multi-line run block": `pnpm install --frozen-lockfile\nnode --import tsx ${HARNESS}\necho done`,
    "as an argument": `node scripts/wrap.mjs ${HARNESS}`,
  };
  for (const [variant, run] of Object.entries(variants)) {
    const problems = await problemsOf(t, { ...REPOSITORY_FILES, ".github/workflows/ci.yml": ciYml(run) });
    assert.equal(problems.length, 1, `${variant}:\n${problems.join("\n")}`);
    assertRefuses(problems[0], { workflow: "ci.yml", job: "platforms", at: HARNESS });
  }
});

test(`14.19 · bareTestHarnessProblems refuses node --test on a file that is no test entry, directly, through pnpm exec, or after a script file handed to --import, --import= or --require: one problem each, naming --test (${ESCAPE})`, async (t) => {
  const file = "packages/cli/src/arguments.test.ts";
  const runs = [
    `node --test ${file}`,
    `node --import tsx --test ${file}`,
    `pnpm exec node --test ${file}`,
    `node --import ./scripts/register.mjs --test ${file}`,
    `node --import=./scripts/register.mjs --test ${file}`,
    `node --require ./scripts/register.cjs --test ${file}`,
  ];
  for (const run of runs) {
    const files = { ...REPOSITORY_FILES, ...scriptFiles(file, "scripts/register.mjs", "scripts/register.cjs"), ".github/workflows/ci.yml": ciYml(run) };
    const problems = await problemsOf(t, files);
    assert.equal(problems.length, 1, `${run}:\n${problems.join("\n")}`);
    assertRefuses(problems[0], { workflow: "ci.yml", job: "platforms", at: "--test" });
  }
});

test(`14.19 · bareTestHarnessProblems refuses the steps of every job, each under its own job's name: in a ci.yml whose job platforms runs node on ${HARNESS} and whose second job repeat-added runs node --test, one problem names job platforms and ${HARNESS} and the other job repeat-added and --test (${ESCAPE})`, async (t) => {
  const file = "packages/cli/src/arguments.test.ts";
  const second = `  repeat-added:\n    runs-on: windows-latest\n    steps:\n      - uses: actions/checkout@v6\n      - run: node --test ${file}\n`;
  const workflow = `${ciYml(`node --import tsx ${HARNESS}`)}${second}`;
  const problems = await problemsOf(t, { ...REPOSITORY_FILES, ...scriptFiles(file), ".github/workflows/ci.yml": workflow });
  assert.equal(problems.length, 2, problems.join("\n"));
  for (const [job, at] of [["platforms", HARNESS], ["repeat-added", "--test"]]) {
    const found = problems.filter((problem) => new RegExp(`\\bjob ${job}\\b`).test(problem));
    assert.equal(found.length, 1, `one problem for job ${job}:\n${problems.join("\n")}`);
    assertRefuses(found[0], { workflow: "ci.yml", job, at });
  }
});

test(`14.19 · bareTestHarnessProblems takes its test entries from the last command of the root package.json's own test and test:<name> scripts: in a nightly.yaml, node scripts/run-tests.mjs and node --import tsx tools/e2e.ts are each refused, while the test script's earlier guard, the register.mjs its last command hands to --import and the scripts testdata and gate name pass (${ESCAPE})`, async (t) => {
  const files = {
    "package.json": rootPackage({
      test: "node scripts/check-setup.mjs && node --import ./scripts/register.mjs scripts/run-tests.mjs",
      "test:e2e": "node --import tsx tools/e2e.ts",
      testdata: "node scripts/testdata.mjs",
      gate: "node scripts/gate.mjs",
    }),
    ...scriptFiles("scripts/check-setup.mjs", "scripts/run-tests.mjs", "tools/e2e.ts", "scripts/testdata.mjs", "scripts/gate.mjs", "scripts/register.mjs"),
    ".github/workflows/nightly.yaml": ciYml(
      "node scripts/check-setup.mjs",
      "node scripts/run-tests.mjs",
      "node --import tsx tools/e2e.ts",
      "node scripts/testdata.mjs",
      "node scripts/gate.mjs",
      "node scripts/register.mjs",
      "node --import ./scripts/register.mjs scripts/gate.mjs",
    ),
  };
  const problems = await problemsOf(t, files);
  assert.equal(problems.length, 2, problems.join("\n"));
  for (const entry of ["scripts/run-tests.mjs", "tools/e2e.ts"]) {
    const found = problems.filter((problem) => problem.includes(entry));
    assert.equal(found.length, 1, `one problem for ${entry}:\n${problems.join("\n")}`);
    assertRefuses(found[0], { workflow: "nightly.yaml", job: "platforms", at: entry });
  }
});

test(`14.19 · bareTestHarnessProblems passes pnpm test, pnpm run test:repeat, node on the test script's provision-worktree guard, node on a script that is no test entry (with a --test-data option too, or a --test of its own, also after an --import of a script file), and a command other than node that names ${HARNESS} (${ESCAPE})`, async (t) => {
  const workflow = ciYml(
    "pnpm test",
    "pnpm run test:repeat",
    `node ${GUARD} --check`,
    "node --import tsx packages/cli/src/bins/storytree.ts",
    "pnpm exec node scripts/seed.mjs",
    "node scripts/seed.mjs --test-data scripts/seed.json",
    "node scripts/seed.mjs --test",
    "node --import ./scripts/register.mjs scripts/seed.mjs --test",
    `git diff --exit-code ${HARNESS}`,
  );
  const files = { ...REPOSITORY_FILES, ...scriptFiles("scripts/register.mjs"), ".github/workflows/ci.yml": workflow };
  assert.deepEqual(await problemsOf(t, files), []);
});

test(`14.19 · bareTestHarnessProblems reads no command in a shell comment line of a multi-line run block, indented or holding && too: a block of such lines has no problem, and node on ${HARNESS} on the line after a comment ending in a backslash is still refused, once (${ESCAPE})`, async (t) => {
  const comments = [
    `# node --import tsx ${HARNESS}`,
    `  # node --test packages/cli/src/arguments.test.ts`,
    `# once: pnpm install && node --import tsx ${HARNESS}`,
    "pnpm test",
  ];
  const commented = ciYml(comments.join("\n"));
  assert.deepEqual(await problemsOf(t, { ...REPOSITORY_FILES, ".github/workflows/ci.yml": commented }), []);
  const followed = ciYml([...comments, "# the harness again \\", `node --import tsx ${HARNESS}`].join("\n"));
  const problems = await problemsOf(t, { ...REPOSITORY_FILES, ".github/workflows/ci.yml": followed });
  assert.equal(problems.length, 1, problems.join("\n"));
  assertRefuses(problems[0], { workflow: "ci.yml", job: "platforms", at: HARNESS });
});

test(`14.19 · pnpm lint's RULES include a rule named bare-test-harness whose problems are bareTestHarnessProblems (${ESCAPE})`, async () => {
  const rule = RULES.find(({ name }) => name === "bare-test-harness");
  assert.ok(rule, `no rule named bare-test-harness among: ${RULES.map(({ name }) => name).join(", ")}`);
  const { bareTestHarnessProblems } = await import("./bare-test-harness.mjs");
  assert.equal(rule.problems, bareTestHarnessProblems);
});

test(`14.19 · bareTestHarnessProblems finds no problem in this checkout's own .github/workflows (${ESCAPE})`, async () => {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  assert.deepEqual(await problemsAt(root), []);
});

test("14.21 · bareTestHarnessProblems returns exactly the kept workflow's problem when another tracked offending workflow is deleted from disk and the deletion is not staged", async (t) => {
  const offending = ciYml(`node --import tsx ${HARNESS}`);
  const files = { ...REPOSITORY_FILES, ".github/workflows/archived.yml": offending, ".github/workflows/ci.yml": offending };
  const problems = await problemsOf(t, files, [".github/workflows/archived.yml"]);
  assert.equal(problems.length, 1, problems.join("\n"));
  assertRefuses(problems[0], { workflow: "ci.yml", job: "platforms", at: HARNESS });
});
