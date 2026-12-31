import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, mutationText, type TestRun } from "../index.js";
import { adding, write, HALF_RED } from "./testing/mutation-fixtures.js";

const MIXED: Record<string, string> = {
  "packages/mixed/package.json": JSON.stringify({ name: "@t/mixed", type: "module" }),
  "packages/mixed/src/same.mjs": "export const same = (a, b) => a === b;\n",
  "packages/mixed/src/same.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { same } from \"./same.mjs\";",
    "test(\"always red\", () => { assert.fail(\"needs what this run lacks\"); });",
    "test(\"same\", () => { assert.equal(same(1, 1), true); });",
  ].join("\n") + "\n",
};

test("20.6 · a break is caught when a test that passed with nothing broken no longer passes with it planted, so a test failing unbroken leaves out only itself, not the other tests in its file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-mixed-"));
  try {
    write(dir, MIXED);
    const report = await mutationReport(dir, adding({ "packages/mixed/src/same.mjs": MIXED["packages/mixed/src/same.mjs"]! }));
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    assert.equal(readFileSync(join(dir, "packages/mixed/src/same.mjs"), "utf8"), MIXED["packages/mixed/src/same.mjs"]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.12 · a report names each test file it left out for failing with nothing broken beside the survivors of the file it reaches", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-halfred-"));
  try {
    write(dir, HALF_RED);
    const report = await mutationReport(dir, adding({ "packages/halfred/src/same.mjs": HALF_RED["packages/halfred/src/same.mjs"]! }));
    assert.ok(report.ran);
    assert.deepEqual({ survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), leftOut: report.leftOut }, {
      survivors: ["packages/halfred/src/same.mjs:1"],
      leftOut: [{ file: "packages/halfred/src/same.mjs", tests: ["packages/halfred/src/red.test.mjs"] }],
    });
    assert.match(mutationText(report), /left out {2}packages\/halfred\/src\/same\.mjs: packages\/halfred\/src\/red\.test\.mjs fails with nothing broken, so it judged none of the file's breaks/);

    const file = "packages/halfred/src/same.mjs";
    const red = new Set(["own/red1.test.mjs", "own/red2.test.mjs", "use/red.test.mjs"]);
    const run: TestRun = async (_root, tests) => ({ passed: tests.every((one) => !red.has(one)), ms: 1 });
    const reach = (own: string[], downstream: string[]) => ({ tests: () => own, downstream: () => downstream, damage: () => 0 });
    const both = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], { run, reach: reach(["own/weak.test.mjs", "own/red1.test.mjs", "own/red2.test.mjs"], ["use/weak.test.mjs", "use/red.test.mjs"]) });
    assert.ok(both.ran);
    assert.deepEqual({ survivors: both.survivors.length, leftOut: both.leftOut }, { survivors: 1, leftOut: [{ file, tests: ["own/red1.test.mjs", "own/red2.test.mjs", "use/red.test.mjs"] }] });
    assert.match(mutationText(both), /left out {2}packages\/halfred\/src\/same\.mjs: own\/red1\.test\.mjs, own\/red2\.test\.mjs, use\/red\.test\.mjs fail with nothing broken, so they judged none of the file's breaks/);

    const none = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], { run, reach: reach(["own/red1.test.mjs"], []) });
    assert.ok(none.ran);
    assert.deepEqual({ notRun: none.notRun.length, leftOut: none.leftOut }, { notRun: 1, leftOut: undefined });
  } finally {
    await removeTemp(dir);
  }
});

test("20.51 · a left-out test file's real unbroken failure output is kept as evidence and quoted by mutationText", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-halfred-evidence-"));
  try {
    write(dir, HALF_RED);
    const report = await mutationReport(dir, adding({ "packages/halfred/src/same.mjs": HALF_RED["packages/halfred/src/same.mjs"]! }));
    assert.ok(report.ran);
    const text = mutationText(report);
    const evidence = report.leftOutEvidence?.["packages/halfred/src/same.mjs"]?.["packages/halfred/src/red.test.mjs"];
    assert.ok(evidence, `the left-out run's failure output is missing from ${text}`);
    assert.match(evidence, /AssertionError/);
    assert.match(evidence, /needs what this run lacks/);
    assert.ok(text.includes(evidence), `mutationText must quote the left-out run's failure output: ${text}`);
  } finally {
    await removeTemp(dir);
  }
});

test("20.51 · a report leaves a test file whose unbroken run timed out beside a judging file and quotes that run's timeout reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-half-timeout-"));
  const hanging = "packages/halfred/src/red.test.mjs";
  const file = "packages/halfred/src/same.mjs";
  try {
    write(dir, {
      ...HALF_RED,
      [hanging]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { same } from \"./same.mjs\";",
        "test(\"same, after the run's cap\", async () => { assert.equal(same(1, 1), true); await new Promise(() => {}); });",
      ].join("\n") + "\n",
    });
    const run: TestRun = async (_root, tests) => {
      if (tests.length !== 1) return { passed: false, ms: 1 };
      if (tests[0] === hanging) return { passed: false, ms: 2000, timedOut: true };
      return { passed: true, ms: 1 };
    };
    const report = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], { run });
    assert.ok(report.ran);
    assert.deepEqual({ survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun, leftOut: report.leftOut?.map(({ file, tests }) => ({ file, tests })) }, {
      survivors: ["packages/halfred/src/same.mjs:1"],
      notRun: [],
      leftOut: [{ file, tests: [hanging] }],
    });
    const text = mutationText(report);
    assert.match(text, /left out {2}packages\/halfred\/src\/same\.mjs: packages\/halfred\/src\/red\.test\.mjs fails with nothing broken, so it judged none of the file's breaks/);
    const evidence = report.leftOutEvidence?.[file]?.[hanging];
    assert.ok(evidence, `the left-out run's timeout reason is missing from ${text}`);
    assert.match(evidence, /timed out after 2000 ms/i);
    assert.ok(text.includes(evidence), `mutationText must quote the left-out run's timeout reason: ${text}`);
  } finally {
    await removeTemp(dir);
  }
});

test("20.51 · a non-timeout failure completed at budget expiry keeps its left-out output while the break goes not run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-expired-completed-"));
  const file = "packages/halfred/src/same.mjs";
  const weak = "packages/halfred/src/weak.test.mjs";
  const red = "packages/halfred/src/red.test.mjs";
  const output = "AssertionError: needs what this run lacks";
  const calls: string[][] = [];
  let time = 0;
  try {
    write(dir, HALF_RED);
    const run: TestRun = async (_root, tests) => {
      calls.push([...tests]);
      if (tests.length !== 1) return { passed: false, ms: 1 };
      if (tests[0] === weak) return { passed: true, ms: 1 };
      assert.deepEqual(tests, [red]);
      time = 11;
      return { passed: false, ms: 11, output };
    };
    const report = await mutationReport(dir, adding({ [file]: HALF_RED[file]! }), [], {
      run,
      reach: { tests: () => [weak, red], downstream: () => [], damage: () => 0 },
      budgetMs: 10,
      now: () => time,
    });
    assert.ok(report.ran);
    assert.deepEqual(calls, [[weak, red], [weak], [red]]);
    assert.deepEqual({ survivors: report.survivors, notRun: report.notRun.map(({ file, line }) => `${file}:${line}`), leftOut: report.leftOut?.map(({ file, tests }) => ({ file, tests })) }, {
      survivors: [],
      notRun: ["packages/halfred/src/same.mjs:1"],
      leftOut: [{ file, tests: [red] }],
    });
    assert.equal(report.leftOutEvidence?.[file]?.[red], output);
    assert.ok(mutationText(report).includes(output), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.37 · when the combined unbroken run of the test files reaching a file fails on one test, only the file holding that failure and the file the run named no test of are run again alone, the others' passing tests are kept, and a break they catch is counted caught", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-combined-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const original = HALF_RED[file]!;
    const [a, b, c, d] = ["own/a.test.mjs", "own/b.test.mjs", "own/c.test.mjs", "own/d.test.mjs"] as const;
    const unbrokenRuns: string[][] = [];
    const run: TestRun = async (root, tests) => {
      if (readFileSync(join(root, file), "utf8") !== original) return { passed: false, ms: 1, passing: tests.filter((one) => one !== a).map((one) => `${one}:1:1 ok`), failing: [] };
      unbrokenRuns.push([...tests]);
      if (tests.length > 1) return { passed: false, ms: 1, passing: [a, b, c].map((one) => `${one}:1:1 ok`), failing: [`${b}:2:1 bad`] };
      return tests[0] === b ? { passed: false, ms: 1, passing: [`${b}:1:1 ok`], failing: [`${b}:2:1 bad`] } : { passed: true, ms: 1, passing: [`${tests[0]}:1:1 ok`], failing: [] };
    };
    const report = await mutationReport(dir, adding({ [file]: original }), [], { run, reach: { tests: () => [a, b, c, d], downstream: () => [], damage: () => 0 } });
    assert.ok(report.ran);
    assert.deepEqual(unbrokenRuns, [[a, b, c, d], [b], [d], [a, b, c, d]]);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});
