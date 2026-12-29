import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, readReach, runTests, TEST_CAP, type TestRun } from "../index.js";
import { adding, write } from "./testing/mutation-fixtures.js";

const DOWNSTREAM: Record<string, string> = {
  "packages/pick/package.json": JSON.stringify({ name: "@t/pick", type: "module", exports: { ".": "./src/pick.mjs" } }),
  "packages/pick/src/pick.mjs": "export const pick = (n) => (n > 0 ? \"up\" : \"down\");\nexport const flag = (n) => n === 3;\n",
  "packages/pick/src/pick.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { flag } from \"./pick.mjs\";\ntest(\"flags\", () => { assert.equal(flag(3), true); });\n",
  "packages/use/package.json": JSON.stringify({ name: "@t/use", type: "module", dependencies: { "@t/pick": "workspace:*" } }),
  "packages/use/src/use.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { pick } from \"@t/pick\";\nimport { twice } from \"outside\";\ntest(\"picks\", () => { assert.equal(pick(1), \"up\"); assert.equal(pick(-1), \"down\"); assert.equal(twice(2), 4); });\n",
};

test("20.5 · a break its own package's tests miss, or cannot judge because they all fail unbroken, is run against the tests downstream that reach its file before it is called a survivor; one those tests cannot judge either, or the report's time runs out on, is not run, never a survivor", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-downstream-"));
  const outside = mkdtempSync(join(tmpdir(), "qa-outside-"));
  const scratch = mkdtempSync(join(tmpdir(), "qa-downstream-scratch-"));
  try {
    write(dir, DOWNSTREAM);
    write(outside, { "package.json": JSON.stringify({ name: "outside", type: "module", exports: "./index.mjs" }), "index.mjs": "export const twice = (n) => n * 2;\n" });
    mkdirSync(join(dir, "packages/use/node_modules/@t"), { recursive: true });
    symlinkSync(join(dir, "packages/pick"), join(dir, "packages/use/node_modules/@t/pick"), "junction");
    symlinkSync(outside, join(dir, "packages/use/node_modules/outside"), "junction");
    const diff = adding({ "packages/pick/src/pick.mjs": DOWNSTREAM["packages/pick/src/pick.mjs"]! });
    const report = await mutationReport(dir, diff, [], { scratch });
    assert.equal(report.ran, true);
    if (!report.ran) return;
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 2, caught: 2, survivors: [], notRun: [] });
    assert.equal(readFileSync(join(dir, "packages/pick/src/pick.mjs"), "utf8"), DOWNSTREAM["packages/pick/src/pick.mjs"]);

    let clock = 0;
    const run: TestRun = async (_root, tests, limitMs) => {
      if (!tests.includes("packages/use/src/use.test.mjs")) return { passed: true, ms: 1 };
      clock += limitMs;
      return { passed: false, ms: limitMs, timedOut: true };
    };
    const timed = await mutationReport(dir, diff, [], { run, budgetMs: 300, now: () => clock });
    assert.ok(timed.ran);
    assert.deepEqual({ caught: timed.caught, survivors: timed.survivors }, { caught: 0, survivors: [] });
    assert.deepEqual(timed.notRun.map(({ line, why }) => ({ line, why })), [{ line: 1, why: "the report's time ran out first; it survived the tests in its own package that ran its line" }, { line: 2, why: "the report's time ran out first; it survived the tests in its own package that ran its line" }]);

    write(dir, { "packages/pick/src/pick.test.mjs": "import { test } from \"node:test\";\nimport { flag } from \"./pick.mjs\";\ntest(\"needs what this run lacks\", () => { flag(3); throw new Error(\"red\"); });\n" });
    const ownRed = await mutationReport(dir, diff);
    assert.ok(ownRed.ran);
    assert.deepEqual({ caught: ownRed.caught, survivors: ownRed.survivors.map(({ line }) => line), notRun: ownRed.notRun.map(({ line }) => line) }, { caught: 1, survivors: [2], notRun: [] });

    write(dir, {
      "packages/pick/src/pick.test.mjs": DOWNSTREAM["packages/pick/src/pick.test.mjs"]!,
      "packages/use/src/use.test.mjs": "import { test } from \"node:test\";\nimport { pick } from \"@t/pick\";\ntest(\"needs what this run lacks\", () => { pick(1); throw new Error(\"red\"); });\n",
    });
    const downstreamRed = await mutationReport(dir, diff);
    assert.ok(downstreamRed.ran);
    assert.deepEqual({ caught: downstreamRed.caught, survivors: downstreamRed.survivors }, { caught: 1, survivors: [] });
    assert.deepEqual(downstreamRed.notRun.map(({ line }) => line), [1]);
    assert.match(downstreamRed.notRun[0]!.why, /packages\/use\/src\/use\.test\.mjs/);
    assert.match(downstreamRed.notRun[0]!.why, /fail with nothing broken/);
  } finally {
    await removeTemp(dir);
    await removeTemp(outside);
    await removeTemp(scratch);
  }
});

const COMMAND_SELECTION: Record<string, string> = {
  "packages/library/package.json": JSON.stringify({ name: "@t/library", type: "module" }),
  "packages/library/src/verbs.mjs": [
    "export const adrNew = {",
    "  command: { family: \"adr\", name: \"new\" },",
    "  inputs: { clauses: { kind: \"text\", optional: true } },",
    "  act: async () => \"made\",",
    "};",
  ].join("\n") + "\n",
  "packages/library/src/verbs.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { adrNew } from \"./verbs.mjs\";",
    "test(\"acts directly\", async () => { assert.equal(await adrNew.act({}), \"made\"); });",
  ].join("\n") + "\n",
  "packages/noise/package.json": JSON.stringify({ name: "@t/noise", type: "module", dependencies: { "@t/library": "workspace:*" } }),
  ...Object.fromEntries(Array.from({ length: TEST_CAP + 1 }, (_, index) => [`packages/noise/src/unrelated${index}.test.mjs`, [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { adrNew } from \"../../library/src/verbs.mjs\";",
    "test(\"unrelated\", async () => { assert.equal(await adrNew.act({}), \"made\"); });",
  ].join("\n") + "\n"])),
  "packages/cli/package.json": JSON.stringify({ name: "@t/cli", type: "module", dependencies: { "@t/library": "workspace:*" } }),
  "packages/cli/src/command-input.mjs": [
    "import { adrNew } from \"../../library/src/verbs.mjs\";",
    "const adrGet = { command: { family: \"adr\", name: \"get\" }, inputs: {}, act: async () => \"got\" };",
    "const commands = [adrNew, adrGet];",
    "export function commandInput(argv) {",
    "  const mounted = commands.find(({ command }) => command.family === argv[0] && command.name === argv[1]);",
    "  if (mounted === undefined) throw new Error(\"unknown command\");",
    "  const missing = Object.entries(mounted.inputs).some(([, input]) => input.optional === false && argv[2] === undefined);",
    "  if (missing) throw new Error(\"missing clauses\");",
    "  return mounted.act({});",
    "}",
  ].join("\n") + "\n",
  "packages/cli/src/integration.mjs": "import { commandInput } from \"./command-input.mjs\";\nexport const invoke = (argv) => commandInput(argv);\n",
  "packages/cli/src/command.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { invoke } from \"./integration.mjs\";",
    "test(\"adr new\", async () => { assert.equal(await invoke([\"adr\", \"new\"]), \"made\"); });",
  ].join("\n") + "\n",
  "packages/cli/src/fixture.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "test(\"adr new fixture\", () => {",
    "  const source = String.raw`invoke([\"adr\", \"new\"])`;",
    "  assert.equal(source, 'invoke([\"adr\", \"new\"])');",
    "});",
  ].join("\n") + "\n",
  "packages/cli/src/other.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { invoke } from \"./integration.mjs\";",
    "test(\"adr get\", async () => { assert.equal(await invoke([\"adr\", \"get\"]), \"got\"); });",
  ].join("\n") + "\n",
};

test("20.5 · a verb input's optional flip selects only the downstream test invoking its exact command beyond the import cap, which catches it; same-family, fixture-text and unrelated tests stay unrun", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-command-selection-"));
  const file = "packages/library/src/verbs.mjs";
  const killer = "packages/cli/src/command.test.mjs";
  const fixture = "packages/cli/src/fixture.test.mjs";
  const other = "packages/cli/src/other.test.mjs";
  const runs: string[][] = [];
  const run: TestRun = (root, tests, limitMs, env) => {
    runs.push([...tests]);
    return runTests(root, tests, limitMs, env);
  };
  try {
    write(dir, COMMAND_SELECTION);
    const report = await mutationReport(dir, adding({ [file]: COMMAND_SELECTION[file]! }), [], { run });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    assert.deepEqual(readReach(dir, ["packages/library", "packages/noise", "packages/cli"]).downstream(file), [killer]);
    const ran = runs.flat();
    assert.ok(ran.includes(killer), runs.map((tests) => tests.join(", ")).join("\n"));
    assert.equal(ran.includes(fixture), false, runs.map((tests) => tests.join(", ")).join("\n"));
    assert.equal(ran.includes(other), false, runs.map((tests) => tests.join(", ")).join("\n"));
    assert.equal(ran.some((test) => test.startsWith("packages/noise/")), false, runs.map((tests) => tests.join(", ")).join("\n"));
  } finally {
    await removeTemp(dir);
  }
});

test("20.5 · an exact command test that survives does not exclude an ordinary import-reached downstream test, which catches the break", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-command-survivor-"));
  const file = "packages/library/src/verbs.mjs";
  const exact = "packages/cli/src/command.test.mjs";
  const ordinary = "packages/cli/src/ordinary.test.mjs";
  const runs: string[][] = [];
  const run: TestRun = (root, tests, limitMs, env) => {
    runs.push([...tests]);
    return runTests(root, tests, limitMs, env);
  };
  try {
    write(dir, {
      ...COMMAND_SELECTION,
      [exact]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { invoke } from \"./integration.mjs\";",
        "test(\"adr new with clauses\", async () => { assert.equal(await invoke([\"adr\", \"new\", \"clauses\"]), \"made\"); });",
      ].join("\n") + "\n",
      [ordinary]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { adrNew } from \"../../library/src/verbs.mjs\";",
        "test(\"clauses stay optional\", () => { assert.equal(adrNew.inputs.clauses.optional, true); });",
      ].join("\n") + "\n",
    });
    const report = await mutationReport(dir, adding({ [file]: COMMAND_SELECTION[file]! }), [], { run });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    const ran = runs.flat();
    const ranList = runs.map((tests) => tests.join(", ")).join("\n");
    assert.ok(ran.includes(exact), ranList);
    assert.ok(ran.includes(ordinary), ranList);
  } finally {
    await removeTemp(dir);
  }
});

const HELPER_COMMAND_SELECTION: Record<string, string> = {
  "packages/plans/package.json": JSON.stringify({ name: "@t/plans", type: "module" }),
  "packages/plans/src/plan.mjs": [
    "export function estimateHoursOf(text) {",
    "  const hours = Number(text);",
    "  return hours > 0 ? hours : \"refused\";",
    "}",
  ].join("\n") + "\n",
  "packages/plans/src/increments.mjs": [
    "import { estimateHoursOf } from \"./plan.mjs\";",
    "export const incrementEdit = {",
    "  command: { family: \"arc increment\", name: \"edit\" },",
    "  inputs: {},",
    "  act: async (flags) => estimateHoursOf(flags.estimateHours),",
    "};",
  ].join("\n") + "\n",
  "packages/plans/src/increments.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { incrementEdit } from \"./increments.mjs\";",
    "test(\"edit is declared\", () => { assert.equal(incrementEdit.command.name, \"edit\"); });",
  ].join("\n") + "\n",
  "packages/noise/package.json": JSON.stringify({ name: "@t/noise", type: "module", dependencies: { "@t/plans": "workspace:*" } }),
  ...Object.fromEntries(Array.from({ length: TEST_CAP + 1 }, (_, index) => [`packages/noise/src/unrelated${index}.test.mjs`, [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { estimateHoursOf } from \"../../plans/src/plan.mjs\";",
    "test(\"unrelated\", () => { assert.equal(typeof estimateHoursOf, \"function\"); });",
  ].join("\n") + "\n"])),
  "packages/cli/package.json": JSON.stringify({ name: "@t/cli", type: "module", dependencies: { "@t/plans": "workspace:*" } }),
  "packages/cli/src/run.mjs": [
    "import { incrementEdit } from \"../../plans/src/increments.mjs\";",
    "const commands = [incrementEdit];",
    "export async function run(argv) {",
    "  const mounted = commands.find(({ command }) => argv.slice(0, 3).join(\" \") === `${command.family} ${command.name}`);",
    "  if (mounted === undefined) throw new Error(\"unknown command\");",
    "  const at = argv.indexOf(\"--estimate-hours\");",
    "  return mounted.act({ estimateHours: at < 0 ? undefined : argv[at + 1] });",
    "}",
  ].join("\n") + "\n",
  "packages/cli/src/arcs-increment-edit.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { run } from \"./run.mjs\";",
    "test(\"a zero estimate is refused\", async () => { assert.equal(await run([\"arc\", \"increment\", \"edit\", \"id\", \"--estimate-hours\", \"0\"]), \"refused\"); });",
  ].join("\n") + "\n",
};

test("20.5 · a break in a helper file declaring no command, imported by a verb file declaring a two-word family's command, is caught by the downstream test running that command's argv beyond the import cap, with the cap's unrelated importers unrun", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-helper-command-"));
  const file = "packages/plans/src/plan.mjs";
  const killer = "packages/cli/src/arcs-increment-edit.test.mjs";
  const runs: string[][] = [];
  const run: TestRun = (root, tests, limitMs, env) => {
    runs.push([...tests]);
    return runTests(root, tests, limitMs, env);
  };
  try {
    write(dir, HELPER_COMMAND_SELECTION);
    const report = await mutationReport(dir, adding({ [file]: HELPER_COMMAND_SELECTION[file]! }), [], { run });
    assert.ok(report.ran);
    const ranList = runs.map((tests) => tests.join(", ")).join("\n");
    assert.ok(readReach(dir, ["packages/plans", "packages/noise", "packages/cli"]).downstream(file).includes(killer), ranList);
    assert.deepEqual({ survivors: report.survivors, notRun: report.notRun, uncaught: report.planted - report.caught }, { survivors: [], notRun: [], uncaught: 0 }, ranList);
    assert.ok(report.caught > 0, ranList);
    const ran = runs.flat();
    assert.ok(ran.includes(killer), ranList);
    assert.equal(ran.some((test) => test.startsWith("packages/noise/")), false, ranList);
  } finally {
    await removeTemp(dir);
  }
});
