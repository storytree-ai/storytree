import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import * as mutationTs from "./mutation.js";
import { mutationReport, mutationText, type TestRun } from "../index.js";
import type { Reach } from "./reach.js";
import { adding, write, HALF_RED, MINUTE } from "./testing/mutation-fixtures.js";

test("20.41 · a break that hangs the test files its probe credits with its line is limited to three times the time those files took in one run of them with nothing broken plus 5 s and never under 20 s, that run made once for each such set of files before the first break planted against it with the planted runs' heap ceiling and file count, not three times their share of the slow probed run of every file reaching the change", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-time-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const original = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;", "export const less = (a, b) => a < b;"].join("\n") + "\n";
    write(dir, { [file]: original });
    const [a, b, c, d] = ["own/a.test.mjs", "own/b.test.mjs", "own/c.test.mjs", "own/d.test.mjs"] as const;
    const heap = 300 * 1024 * 1024;
    const credited = (lines: readonly number[]) => ({ loose: lines.map((line) => `${file}:${line}`), tops: {}, heap });
    const none = { loose: [], tops: {}, heap };
    const hanging = async (ownMs: Record<string, number>) => {
      const runs: { tests: string; probed: boolean; broken: boolean; heapMb: number | undefined; slots: number | undefined; limitMs: number }[] = [];
      const run: TestRun = async (root, tests, limitMs, _env, given) => {
        const broken = readFileSync(join(root, file), "utf8") !== original;
        runs.push({ tests: tests.join(" "), probed: given?.probe !== undefined, broken, heapMb: given?.heapMb, slots: given?.slots, limitMs });
        if (broken) return { passed: false, ms: limitMs, timedOut: true };
        if (given?.probe !== undefined) return { passed: true, ms: 100_000, tops: {}, reading: { [a]: credited([1, 2]), [b]: credited([1, 2]), [c]: credited([3]), [d]: none } };
        return { passed: true, ms: ownMs[tests.join(" ")] ?? 999_999 };
      };
      const report = await mutationReport(dir, adding({ [file]: original }), [], { run, now: () => 0, reach: { tests: () => [a, b, c, d], downstream: () => [], damage: () => 0 }, machine: { memoryBytes: 64 * 1024 ** 3, cores: 64 } });
      assert.ok(report.ran);
      assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: report.planted, survivors: [], notRun: [] });
      assert.ok(report.planted >= 3);
      return runs;
    };
    const ceiling = { heapMb: 600, slots: 27 };
    const slow = await hanging({ [`${a} ${b}`]: 10_000, [c]: 20_000 });
    assert.deepEqual(slow.filter(({ probed }) => probed).map(({ tests, heapMb, slots }) => ({ tests, heapMb, slots })), [{ tests: `${a} ${b} ${c} ${d}`, heapMb: undefined, slots: undefined }]);
    const own = (tests: string) => slow.filter((one) => one.tests === tests);
    assert.deepEqual(own(`${a} ${b}`).map(({ probed, broken, heapMb, slots }) => ({ probed, broken, heapMb, slots })).slice(0, 2), [{ probed: false, broken: false, ...ceiling }, { probed: false, broken: true, ...ceiling }]);
    assert.equal(own(`${a} ${b}`).filter(({ broken }) => !broken).length, 1, "the files credited with two lines are timed once for both");
    assert.ok(own(`${a} ${b}`).filter(({ broken }) => broken).length >= 2);
    assert.ok(own(`${a} ${b}`).filter(({ broken }) => broken).every(({ limitMs }) => limitMs === 35_000));
    assert.deepEqual(own(c).map(({ probed, broken, heapMb, slots }) => ({ probed, broken, heapMb, slots })).slice(0, 2), [{ probed: false, broken: false, ...ceiling }, { probed: false, broken: true, ...ceiling }]);
    assert.ok(own(c).filter(({ broken }) => broken).every(({ limitMs }) => limitMs === 65_000));
    assert.deepEqual(slow.filter(({ probed, broken }) => !probed && !broken).map(({ tests }) => tests).sort(), [`${a} ${b}`, c].sort());
    const quick = await hanging({ [`${a} ${b}`]: 1_000, [c]: 1_000 });
    assert.ok(quick.filter(({ broken }) => broken).every(({ limitMs }) => limitMs === 20_000));
  } finally {
    await removeTemp(dir);
  }
});

const LAZY_WHOLE = "own/whole.test.mjs";
const LAZY_NAMED = "own/named.test.mjs";

async function lazily(wholeCatches: readonly number[]) {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-lazy-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const lines = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;"];
    const original = lines.join("\n") + "\n";
    write(dir, { [file]: original });
    const heap = 300 * 1024 * 1024;
    const reading = { [LAZY_WHOLE]: { loose: [`${file}:1`, `${file}:2`], tops: {}, heap }, [LAZY_NAMED]: { loose: [], tops: { top: [`${file}:1`, `${file}:2`] }, heap } };
    const runs: { tests: string; probed: boolean; brokenLine: number }[] = [];
    const run: TestRun = async (root, tests, limitMs, _env, given) => {
      const brokenLine = readFileSync(join(root, file), "utf8").split("\n").findIndex((one, index) => one !== original.split("\n")[index]) + 1;
      runs.push({ tests: tests.join(" "), probed: given?.probe !== undefined, brokenLine });
      if (given?.probe !== undefined) return { passed: true, ms: 100_000, tops: {}, reading };
      if (brokenLine === 0) return { passed: true, ms: 1_000 };
      return { passed: tests.includes(LAZY_WHOLE) && !wholeCatches.includes(brokenLine), ms: limitMs };
    };
    const report = await mutationReport(dir, adding({ [file]: original }), [], { run, now: () => 0, reach: { tests: () => [LAZY_WHOLE, LAZY_NAMED], downstream: () => [], damage: () => 0 }, machine: { memoryBytes: 64 * 1024 ** 3, cores: 64 } });
    assert.ok(report.ran);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: report.planted, survivors: [], notRun: [] });
    assert.ok(report.planted >= 2);
    return runs.filter(({ probed }) => !probed);
  } finally {
    await removeTemp(dir);
  }
}

test("20.41 · a break its probe credits to one file whole and to another by named tests, that the whole file's run catches, leaves the named files never run: a set no break reaches is not timed", async () => {
  const runs = await lazily([1, 2]);
  assert.deepEqual(runs.filter(({ tests }) => tests === LAZY_NAMED), []);
  assert.equal(runs.filter(({ tests, brokenLine }) => tests === LAZY_WHOLE && brokenLine === 0).length, 1);
});

test("20.41 · a break whose whole run misses it reaches its named run, which is timed first with the break taken out of the copy, after the whole run missed, the break back in the copy for the planted run", async () => {
  const runs = await lazily([1]);
  const named = runs.filter(({ tests }) => tests === LAZY_NAMED);
  assert.deepEqual(named.slice(0, 2).map(({ brokenLine }) => brokenLine), [0, 2]);
  assert.ok(named.slice(1).every(({ brokenLine }) => brokenLine === 2));
  assert.equal(named.filter(({ brokenLine }) => brokenLine === 0).length, 1);
  assert.ok(runs.findIndex(({ tests, brokenLine }) => tests === LAZY_WHOLE && brokenLine === 2) < runs.findIndex(({ tests }) => tests === LAZY_NAMED));
});

const TWO_FILES = ["packages/halfred/src/first.mjs", "packages/halfred/src/second.mjs"] as const;
const TWO_TEXT = (name: string) => `export const ${name} = (a, b) => a === b;\n`;
const TWO_REACH = {
  tests: (file: string) => [file === TWO_FILES[0] ? "own/first.test.mjs" : "own/second.test.mjs"],
  downstream: (file: string) => file === TWO_FILES[0] ? ["use/first.test.mjs"] : [],
  damage: () => 0,
};

test("20.42 · every changed file's breaks run against its own package's tests before any break runs against the tests downstream, so the second file's break its own tests catch is judged before the first file's survivor goes downstream", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-first-"));
  try {
    write(dir, HALF_RED);
    const texts = { [TWO_FILES[0]]: TWO_TEXT("first"), [TWO_FILES[1]]: TWO_TEXT("second") };
    write(dir, texts);
    const planted: string[] = [];
    const run: TestRun = async (root, tests) => {
      const broken = TWO_FILES.find((file) => readFileSync(join(root, file), "utf8") !== texts[file]);
      if (broken === undefined) return { passed: true, ms: 1 };
      planted.push(`${broken} <- ${tests.join(",")}`);
      return { passed: broken === TWO_FILES[0], ms: 1 };
    };
    const report = await mutationReport(dir, adding(texts), [], { run, now: () => 0, reach: TWO_REACH });
    assert.ok(report.ran);
    assert.deepEqual(planted, [
      `${TWO_FILES[0]} <- own/first.test.mjs`,
      `${TWO_FILES[1]} <- own/second.test.mjs`,
      `${TWO_FILES[0]} <- use/first.test.mjs`,
    ]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun }, { caught: 1, survivors: [`${TWO_FILES[0]}:1`], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.42 · a break the report's time runs out on at its downstream run is named not run, saying it survived the tests in its own package that ran its line, not that the report's time ran out first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-out-"));
  try {
    write(dir, HALF_RED);
    const texts = { [TWO_FILES[0]]: TWO_TEXT("first"), [TWO_FILES[1]]: TWO_TEXT("second") };
    write(dir, texts);
    let clock = 0;
    const run: TestRun = async (root, tests) => {
      const broken = TWO_FILES.find((file) => readFileSync(join(root, file), "utf8") !== texts[file]);
      if (broken === TWO_FILES[1]) clock = 2 * MINUTE;
      return { passed: broken !== TWO_FILES[1], ms: 1 };
    };
    const report = await mutationReport(dir, adding(texts), [], { run, now: () => clock, deadline: MINUTE, reach: TWO_REACH });
    assert.ok(report.ran);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, { caught: 1, survivors: [], notRun: [`${TWO_FILES[0]}:1`] });
    assert.match(report.notRun[0]!.why, /survived/);
    assert.match(report.notRun[0]!.why, /own package/);
  } finally {
    await removeTemp(dir);
  }
});

const CHANGED_FILE = TWO_FILES[0];
const CHANGED_TEST = "packages/halfred/src/first.test.mjs";
const CHANGED_TEST_TEXT = "import { test } from \"node:test\";\ntest(\"pins first\", () => {});\n";
const OTHER_TEST = "own/other.test.mjs";
const OTHER_TEST_TWO = "own/another.test.mjs";
const CHANGED_AND_OTHER = { tests: () => [OTHER_TEST, CHANGED_TEST], downstream: () => [], damage: () => 0 };

function changeWithTest(dir: string, how: "adds" | "edits"): string {
  const source = TWO_TEXT("first");
  write(dir, { [CHANGED_FILE]: source, [CHANGED_TEST]: CHANGED_TEST_TEXT });
  if (how === "adds") return adding({ [CHANGED_FILE]: source, [CHANGED_TEST]: CHANGED_TEST_TEXT });
  const edit = ["diff --git a/" + CHANGED_TEST + " b/" + CHANGED_TEST, "--- a/" + CHANGED_TEST, "+++ b/" + CHANGED_TEST, "@@ -1,2 +1,2 @@", " import { test } from \"node:test\";", "-test(\"pins\", () => {});", "+test(\"pins first\", () => {});"].join("\n") + "\n";
  return adding({ [CHANGED_FILE]: source }) + edit;
}

function recording(dir: string, passes: (broken: boolean, tests: readonly string[]) => boolean, after?: (broken: boolean, tests: readonly string[]) => void): { runs: string[]; run: TestRun } {
  const runs: string[] = [];
  const run: TestRun = async (root, tests) => {
    const broken = readFileSync(join(root, CHANGED_FILE), "utf8") !== TWO_TEXT("first");
    const one = `${broken ? "planted" : "unbroken"} ${tests.join(",")}`;
    if (runs.at(-1) !== one) runs.push(one);
    after?.(broken, tests);
    return { passed: passes(broken, tests), ms: 1 };
  };
  return { runs, run };
}

for (const how of ["adds", "edits"] as const) {
  test(`20.53 · a changed file's first run, with nothing broken, names only the test file the change ${how} among the tests credited to it, not the other credited test file`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-changed-first-"));
    try {
      const diff = changeWithTest(dir, how);
      const { runs, run } = recording(dir, () => true);
      const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
      assert.ok(report.ran);
      assert.equal(runs[0], `unbroken ${CHANGED_TEST}`);
    } finally {
      await removeTemp(dir);
    }
  });
}

test("20.53 · a break the change's own test file catches is counted caught, planted against that file alone, and the other credited test file is never run, unbroken or planted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-catches-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const { runs, run } = recording(dir, (broken) => !broken);
    const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a break the change's own test file misses is next judged against the other credited test file, run unbroken then planted, and is caught when that file catches it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-misses-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const { runs, run } = recording(dir, (broken, tests) => !(broken && tests.includes(OTHER_TEST)));
    const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`, `unbroken ${OTHER_TEST}`, `planted ${OTHER_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a break neither the change's own test file nor the other credited test file catches is a survivor of the changed file's line, after both ran", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-survives-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const { runs, run } = recording(dir, () => true);
    const report = await mutationReport(dir, diff, [], { run, now: () => 0, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`, `unbroken ${OTHER_TEST}`, `planted ${OTHER_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun }, { caught: 0, survivors: [`${CHANGED_FILE}:1`], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a break the change's own test file misses, with the report's time out before the other credited test file runs, is named not run, saying it survived the change's own tests that reach its file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-out-"));
  try {
    const diff = changeWithTest(dir, "adds");
    let clock = 0;
    const { runs, run } = recording(dir, () => true, (broken) => {
      if (broken) clock = 2 * MINUTE;
    });
    const report = await mutationReport(dir, diff, [], { run, now: () => clock, deadline: MINUTE, reach: CHANGED_AND_OTHER });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${CHANGED_TEST}`, `planted ${CHANGED_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, {
      caught: 0,
      survivors: [],
      notRun: [{ file: CHANGED_FILE, line: 1, why: "the report's time ran out first; it survived the change's own tests that reach its file" }],
    });
    assert.equal(mutationTs.OUT_OF_TIME_AFTER_CHANGED, "the report's time ran out first; it survived the change's own tests that reach its file");
  } finally {
    await removeTemp(dir);
  }
});

test("20.68 · a not-run break that survived a changed file's first tests, none of them the change's, with the report's time out before the further test that loads its file judges it, says it survived the tests in its own package that ran its line, not the change's own tests", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-further-out-"));
  try {
    const diff = changeWithTest(dir, "adds");
    const reach = { tests: () => [OTHER_TEST], candidates: () => [CHANGED_TEST], downstream: () => [], damage: () => 0 };
    let clock = 0;
    const runs: string[] = [];
    const run: TestRun = async (root, tests, _limitMs, env) => {
      const coverage = env?.NODE_V8_COVERAGE === process.env.NODE_V8_COVERAGE ? undefined : env?.NODE_V8_COVERAGE;
      const broken = readFileSync(join(root, CHANGED_FILE), "utf8") !== TWO_TEXT("first");
      const one = `${coverage !== undefined ? "measured" : broken ? "planted" : "unbroken"} ${tests.join(",")}`;
      if (runs.at(-1) !== one) runs.push(one);
      if (coverage !== undefined) {
        writeFileSync(join(coverage, "run.json"), JSON.stringify({ result: [{ url: pathToFileURL(join(realpathSync(root), CHANGED_FILE)).href }] }));
        clock = 2 * MINUTE;
      }
      return { passed: true, ms: 1 };
    };
    const report = await mutationReport(dir, diff, [], { run, now: () => clock, deadline: MINUTE, reach });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${OTHER_TEST}`, `planted ${OTHER_TEST}`, `measured ${CHANGED_TEST}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, {
      caught: 0,
      survivors: [],
      notRun: [{ file: CHANGED_FILE, line: 1, why: "the report's time ran out first; it survived the tests in its own package that ran its line" }],
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.53 · a changed file whose credited test files include none the change adds or edits runs all of them first, unbroken and then planted, as before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-changed-none-"));
  try {
    const source = TWO_TEXT("first");
    write(dir, { [CHANGED_FILE]: source });
    const { runs, run } = recording(dir, (broken) => !broken);
    const report = await mutationReport(dir, adding({ [CHANGED_FILE]: source }), [], { run, now: () => 0, reach: { tests: () => [OTHER_TEST, OTHER_TEST_TWO], downstream: () => [], damage: () => 0 } });
    assert.ok(report.ran);
    assert.deepEqual(runs, [`unbroken ${OTHER_TEST},${OTHER_TEST_TWO}`, `planted ${OTHER_TEST},${OTHER_TEST_TWO}`]);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: 1, survivors: [], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

const TWICE_TEXT = TWO_TEXT("first") + "export const differ = (a, b) => a !== b;\n";
const OPENING = (breaks: string, notRun: string, seconds: number) => `Mutation report: ${breaks} planted on the change's lines, 0 caught by a test, 0 survived, ${notRun}, in ${seconds} s.`;

async function twoFilesOpening(files: Record<string, string>, run: (root: string, tests: readonly string[], late: () => void) => boolean): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), "qa-opening-"));
  try {
    write(dir, files);
    let clock = 0;
    const faked: TestRun = async (root, tests) => ({ passed: run(root, tests, () => { clock = 2 * MINUTE; }), ms: 1 });
    const reach = { tests: (file: string) => file === CHANGED_FILE ? [OTHER_TEST, CHANGED_TEST] : ["own/second.test.mjs"], downstream: () => [], damage: () => 0 };
    const report = await mutationReport(dir, adding(files), [], { run: faked, now: () => clock, deadline: MINUTE, reach });
    return mutationText(report).split("\n")[0];
  } finally {
    await removeTemp(dir);
  }
}

test("20.60 · the opening line says nothing more of not-run breaks that met no test, and of three not run counts as having survived the tests that ran only the two that survived the change's own test before the time ran out", async () => {
  const unmet = await twoFilesOpening({ [CHANGED_FILE]: TWO_TEXT("first"), [TWO_FILES[1]]: TWO_TEXT("second") }, (_root, _tests, late) => {
    late();
    return false;
  });
  assert.equal(unmet, OPENING("2 breaks", "2 not run", 120));

  const mixed = await twoFilesOpening({ [CHANGED_FILE]: TWICE_TEXT, [CHANGED_TEST]: CHANGED_TEST_TEXT, [TWO_FILES[1]]: TWO_TEXT("second") }, (root, _tests, late) => {
    if (readFileSync(join(root, CHANGED_FILE), "utf8").split("\n")[1] !== TWICE_TEXT.split("\n")[1]) late();
    return true;
  });
  assert.equal(mixed, OPENING("3 breaks", "3 not run (2 of them survived the tests that ran)", 120));
});

const OWN_TEST = "own/first.test.mjs";
const LATER_TEST = "use/first.test.mjs";
const LAST_TEST = "use/last.test.mjs";
const OWN_THEN_LATER: Reach = { tests: () => [OWN_TEST], downstream: () => [LATER_TEST], damage: () => 0 };
const WITH_FALLBACK: Reach = { ...OWN_THEN_LATER, downstreamFallback: () => [LAST_TEST] };

const MISSED_THEN_NOT_RUN: { what: string; reach: Reach; red: string[]; lateAt?: string; why: string; seconds: number }[] = [
  { what: "the tests in its own package, with the report's time out before the tests downstream", reach: OWN_THEN_LATER, red: [], lateAt: OWN_TEST, why: "the report's time ran out first; it survived the tests in its own package that ran its line", seconds: 120 },
  { what: "the tests in its own package, with the tests downstream all failing unbroken", reach: OWN_THEN_LATER, red: [LATER_TEST], why: "it survived the tests in its own package, and the 1 test file reaching packages/halfred/src/first.mjs fail with nothing broken (use/first.test.mjs)", seconds: 0 },
  { what: "only the tests downstream, its own all failing unbroken, with the report's time out before the fallback tests", reach: WITH_FALLBACK, red: [OWN_TEST], lateAt: LATER_TEST, why: "the report's time ran out first; it survived the earlier tests that ran against it", seconds: 120 },
  { what: "only the tests downstream, its own all failing unbroken, with the fallback tests all failing unbroken", reach: WITH_FALLBACK, red: [OWN_TEST, LAST_TEST], why: "it survived the earlier tests that ran against it, and the 1 test file reaching packages/halfred/src/first.mjs fail with nothing broken (use/last.test.mjs)", seconds: 0 },
];

for (const { what, reach, red, lateAt, why, seconds } of MISSED_THEN_NOT_RUN) {
  test(`20.60 · a not-run break that survived ${what}, says on its not-run line that it survived, and is counted on the opening line`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-missed-out-"));
    try {
      const source = TWO_TEXT("first");
      write(dir, { [CHANGED_FILE]: source });
      let clock = 0;
      const run: TestRun = async (root, tests) => {
        if (lateAt !== undefined && tests.includes(lateAt) && readFileSync(join(root, CHANGED_FILE), "utf8") !== source) clock = 2 * MINUTE;
        return { passed: !tests.some((one) => red.includes(one)), ms: 1 };
      };
      const report = await mutationReport(dir, adding({ [CHANGED_FILE]: source }), [], { run, now: () => clock, deadline: MINUTE, reach });
      const lines = mutationText(report).split("\n");
      const line = lines.find((one) => one.startsWith(`  not run  ${CHANGED_FILE}:1: `)) ?? "";
      assert.equal(line, `  not run  ${CHANGED_FILE}:1: ${why}`);
      assert.equal(lines[0], OPENING("1 break", "1 not run (1 of them survived the tests that ran)", seconds));
    } finally {
      await removeTemp(dir);
    }
  });
}

const NAMED_TEST = "own/named.test.mjs";

test("20.46 · the run with nothing broken that limits a break's planted run selects the same top-level tests the planted run does, so a break credited to named tests is timed by a run naming them and limited by that run's time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-own-names-"));
  try {
    write(dir, HALF_RED);
    const file = "packages/halfred/src/same.mjs";
    const original = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;"].join("\n") + "\n";
    write(dir, { [file]: original });
    const reading = { [NAMED_TEST]: { loose: [], tops: { first: [`${file}:1`], second: [`${file}:2`] }, heap: 300 * 1024 * 1024 } };
    const runs: { names: readonly string[] | undefined; brokenLine: number; limitMs: number }[] = [];
    const run: TestRun = async (root, tests, limitMs, _env, given) => {
      const brokenLine = readFileSync(join(root, file), "utf8").split("\n").findIndex((one, index) => one !== original.split("\n")[index]) + 1;
      if (given?.probe !== undefined) return { passed: true, ms: 100_000, tops: {}, reading };
      runs.push({ names: given?.names, brokenLine, limitMs });
      return brokenLine === 0 ? { passed: true, ms: given?.names?.includes("second") ? 20_000 : 1_000 } : { passed: false, ms: limitMs };
    };
    const report = await mutationReport(dir, adding({ [file]: original }), [], { run, now: () => 0, reach: { tests: () => [NAMED_TEST], downstream: () => [], damage: () => 0 }, machine: { memoryBytes: 64 * 1024 ** 3, cores: 64 } });
    assert.ok(report.ran);
    assert.deepEqual({ caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { caught: report.planted, survivors: [], notRun: [] });
    const planted = runs.filter(({ brokenLine }) => brokenLine > 0);
    assert.deepEqual(planted.map(({ names, brokenLine, limitMs }) => ({ names, brokenLine, limitMs })), [
      { names: ["first"], brokenLine: 1, limitMs: 20_000 },
      { names: ["second"], brokenLine: 2, limitMs: 65_000 },
    ]);
    assert.deepEqual(runs.filter(({ brokenLine }) => brokenLine === 0).map(({ names }) => names), [["first"], ["second"]]);
  } finally {
    await removeTemp(dir);
  }
});
