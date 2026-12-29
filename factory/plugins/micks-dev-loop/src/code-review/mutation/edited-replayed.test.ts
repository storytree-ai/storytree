import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, mutationText, type TestRun } from "../index.js";
import { write, HALF_RED } from "./testing/mutation-fixtures.js";

const TOUCHED_SOURCE = "packages/halfred/src/lines.mjs";
const TOUCHED_LINES = ["export const same = (a, b) => a === b;", "export const differ = (a, b) => a !== b;", "export const less = (a, b) => a < b;"];
const TOUCHED_TEST = "packages/halfred/src/touched.test.mjs";
const TOUCHED_HEAD = ["import { test } from \"node:test\";", "import { same } from \"./lines.mjs\";"];
const TOUCHED_KEEPS = "test(\"keeps\", () => { same(1, 1); });";
const touchedText = (...some: string[]): string => [...TOUCHED_HEAD, ...some].join("\n") + "\n";

const TOUCHED_BEHAVES: Record<string, { catches: number[]; reads: number[] }> = {
  "old:edited": { catches: [1, 2], reads: [1, 2] },
  "new:edited": { catches: [], reads: [1, 2] },
  "new:added": { catches: [], reads: [1] },
  keeps: { catches: [2], reads: [1, 2, 3] },
};

interface TouchedRun {
  readonly tests: readonly string[];
  readonly names: readonly string[] | undefined;
  readonly brokenLine: number;
}

function touchedRun(runs: TouchedRun[], behaves = TOUCHED_BEHAVES): TestRun {
  return async (root, tests, _limit, _env, given) => {
    const brokenLine = readFileSync(join(root, TOUCHED_SOURCE), "utf8").split("\n").findIndex((one, index) => one !== (TOUCHED_LINES.join("\n") + "\n").split("\n")[index]) + 1;
    runs.push({ tests: [...tests], names: given?.names === undefined ? undefined : [...given.names].sort(), brokenLine });
    const passing: string[] = [];
    const failing: string[] = [];
    const tops: Record<string, string> = {};
    const reading: Record<string, { loose: string[]; tops: Record<string, string[]>; seen: string[] }> = {};
    for (const file of tests) {
      const old = file.includes(".mutation-old.");
      const titles = [...readFileSync(join(root, file), "utf8").matchAll(/^test\((["`])(.*?)\1/gm)].map((one) => one[2]!);
      for (const title of titles.filter((one) => given?.names === undefined || given.names.includes(one))) {
        const how = behaves[`${old ? "old" : "new"}:${title}`] ?? behaves[title] ?? { catches: [], reads: [1, 2] };
        const name = `${file}:4:1 ${title}`;
        (how.catches.includes(brokenLine) ? failing : passing).push(name);
        tops[name] = title;
        (reading[file] ??= { loose: [], tops: {}, seen: [TOUCHED_SOURCE] }).tops[title] = how.reads.map((line) => `${TOUCHED_SOURCE}:${line}`);
      }
    }
    return { passed: failing.length === 0, ms: 1, passing, failing, tops, ...(given?.probe === undefined ? {} : { reading }) };
  };
}

function touchedCheckout(before: string): { dir: string; git: (...args: string[]) => string; from: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-touched-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, HALF_RED);
  write(dir, { [TOUCHED_SOURCE]: TOUCHED_LINES.join("\n") + "\n", [TOUCHED_TEST]: before });
  git("add", ".");
  git("commit", "-qm", "base");
  return { dir, git, from: git("rev-parse", "HEAD").trim() };
}

const wholeBroken = (runs: readonly TouchedRun[]): TouchedRun[] => runs.filter(({ names, brokenLine }) => names === undefined && brokenLine > 0);
const confirming = (brokenLine: number): TouchedRun => ({ tests: [TOUCHED_TEST], names: undefined, brokenLine });

const touchedReach = { tests: () => [], downstream: () => [], damage: () => 0, sources: () => [TOUCHED_SOURCE] };

async function touchedReport(checkout: ReturnType<typeof touchedCheckout>, after: string, run: TestRun) {
  write(checkout.dir, { [TOUCHED_TEST]: after });
  checkout.git("commit", "-qam", "edit the test");
  const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach });
  assert.ok(report.ran);
  return report;
}

test("20.45 · an edited test file whose old version keeps every statement but its tests is run, old and new, with nothing broken and with each break, naming only the tests whose text the other version does not hold; a break none of those ran, in a file their coverage saw, is planted in no run; and a break the old catches and the new misses is a weakening only once the new version's other tests, run unbroken then with the break, miss it too, and then one run of the whole new version with the break, made for no other break", async () => {
  const before = touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 1); });");
  const checkout = touchedCheckout(before);
  try {
    const runs: TouchedRun[] = [];
    const report = await touchedReport(checkout, touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 2); });", "test(\"added\", () => { same(2, 2); });"), touchedRun(runs));
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ line, titles }) => ({ line, titles })), why })), [
      { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [{ line: 1, titles: ["edited"] }], why: undefined },
    ]);
    const old = ".mutation-old.";
    assert.deepEqual(wholeBroken(runs), [confirming(1)]);
    const narrowed = runs.filter(({ names, brokenLine }) => names !== undefined || brokenLine === 0);
    const touched = narrowed.filter(({ names }) => !names?.includes("keeps"));
    assert.ok(touched.length > 0);
    assert.ok(touched.every(({ names }) => names !== undefined), "every run of the edited file names its tests");
    assert.ok(runs.filter(({ tests }) => tests.some((one) => one.includes(old))).every(({ names }) => names?.includes("edited") === true && !names.includes("keeps")));
    assert.ok(narrowed.filter(({ tests, names }) => tests.includes(TOUCHED_TEST) && !names?.includes("keeps")).every(({ names }) => names?.includes("edited") === true && names.includes("added")));
    const others = runs.filter(({ names }) => names?.includes("keeps"));
    assert.ok(others.every(({ tests, names }) => tests.length === 1 && tests[0] === TOUCHED_TEST && names!.length === 1));
    assert.equal(others[0]?.brokenLine, 0, "the new version's other tests run with nothing broken first");
    assert.deepEqual([...new Set(others.map(({ brokenLine }) => brokenLine))].sort(), [0, 1, 2]);
    assert.deepEqual(runs.filter(({ brokenLine }) => brokenLine === 3), [], "a break no touched test ran is planted in no run");
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.45 · an edited test file that adds beside its tests a statement that is not an import or a declaration, names a test by anything but a plain string, or changes a statement its old version had beside its tests, is not narrowed to its touched tests: its run with nothing broken names no tests", async () => {
  const before = touchedText("const LIMIT = 1;", TOUCHED_KEEPS, "test(\"edited\", () => { same(1, LIMIT); });");
  const edited = "test(\"edited\", () => { same(1, 2); });";
  const variants: Record<string, string> = {
    "a call beside the tests": touchedText("const LIMIT = 1;", "setup();", TOUCHED_KEEPS, edited),
    "a test named by a template": touchedText("const LIMIT = 1;", TOUCHED_KEEPS, edited.replace("\"edited\"", "`edited`")),
    "a statement beside the tests changed": touchedText("const LIMIT = 2;", TOUCHED_KEEPS, edited),
  };
  const checkout = touchedCheckout(before);
  try {
    const control = touchedText("const LIMIT = 1;", TOUCHED_KEEPS, edited, "test(\"added\", () => { same(2, 2); });");
    const named: TouchedRun[] = [];
    await touchedReport(checkout, control, touchedRun(named));
    assert.deepEqual(wholeBroken(named), [confirming(1)]);
    assert.ok(named.length > 0 && named.every(({ names, brokenLine }) => names !== undefined || brokenLine === 1), "the control, adding only a test, names its tests in every run but the one that confirms a weakening");
    assert.ok(named.some(({ tests, brokenLine }) => brokenLine === 0 && tests.some((one) => one.includes("touched"))), "the control's run with nothing broken is among them");
    for (const [what, after] of Object.entries(variants)) {
      const runs: TouchedRun[] = [];
      await touchedReport(checkout, after, touchedRun(runs));
      const unbroken = runs.filter(({ tests, brokenLine }) => brokenLine === 0 && tests.some((one) => one.includes("touched")));
      assert.ok(unbroken.length > 0, what);
      assert.deepEqual(unbroken.map(({ names }) => names), unbroken.map(() => undefined), what);
    }
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.45 · an edited test file whose change only removes a test is run with its old version alone naming the removed test: no run names a test the version it runs does not hold, and its new version is left out of the touched runs", async () => {
  const before = touchedText(TOUCHED_KEEPS, "test(\"removed\", () => { same(1, 1); });");
  const checkout = touchedCheckout(before);
  try {
    const runs: (TouchedRun & { holding: string[][] })[] = [];
    const inner = touchedRun([]);
    const run: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      const holding = tests.map((file) => [...readFileSync(join(root, file), "utf8").matchAll(/^test\((["`])(.*?)\1/gm)].map((one) => one[2]!));
      runs.push({ tests: [...tests], names: given?.names === undefined ? undefined : [...given.names].sort(), brokenLine: 0, holding });
      return outcome;
    };
    await touchedReport(checkout, touchedText(TOUCHED_KEEPS), run);
    assert.deepEqual(runs.filter(({ names, holding }) => holding.some((held) => names?.some((name) => !held.includes(name)) === true)), [], "no run names a test its version does not hold");
    assert.deepEqual(runs.filter(({ tests, names }) => tests.includes(TOUCHED_TEST) && names?.includes("keeps") !== true), [], "the new version is run only to confirm, naming its other tests");
    assert.ok(runs.some(({ tests, names }) => tests.some((one) => one.includes(".mutation-old.")) && names?.includes("removed") === true), "the old version still runs the removed test");
  } finally {
    await removeTemp(checkout.dir);
  }
});

const CONFIRM_BEHAVES: typeof TOUCHED_BEHAVES = {
  "old:edited": { catches: [1, 2], reads: [1, 2, 3] },
  "new:edited": { catches: [], reads: [1, 2, 3] },
  keeps: { catches: [], reads: [1, 2, 3] },
  uncredited: { catches: [1], reads: [] },
  broken: { catches: [0, 1, 2, 3], reads: [1, 2] },
};
const UNCREDITED = "test(\"uncredited\", () => { same(2, 2); });";
const BROKEN = "test(\"broken\", () => { same(3, 3); });";

const judgedEdits = (report: Awaited<ReturnType<typeof touchedReport>>) => report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ line, titles }) => ({ line, titles })), why }));

const UNCREDITED_CASES = {
  "an edited test file run whole": {
    before: touchedText("const LIMIT = 1;", "test(\"edited\", () => { same(1, LIMIT); });", UNCREDITED, BROKEN),
    after: touchedText("const LIMIT = 2;", "test(\"edited\", () => { same(1, 2); });", UNCREDITED, BROKEN),
  },
  "an edited test file narrowed to its touched tests": {
    before: touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 1); });", UNCREDITED, BROKEN),
    after: touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 2); });", UNCREDITED, BROKEN),
  },
};

for (const [what, { before, after }] of Object.entries(UNCREDITED_CASES)) {
  test(`20.59 · in ${what}, a break its old version catches that only a test of the new one not credited with its line catches is no weakening, while one the whole new version misses is, though a test that fails with nothing broken fails with it too`, async () => {
    const checkout = touchedCheckout(before);
    try {
      const runs: TouchedRun[] = [];
      const report = await touchedReport(checkout, after, touchedRun(runs, CONFIRM_BEHAVES));
      assert.deepEqual(judgedEdits(report), [
        { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [{ line: 2, titles: ["edited"] }], why: undefined },
      ]);
      assert.deepEqual(wholeBroken(runs), [confirming(1), confirming(2)]);
    } finally {
      await removeTemp(checkout.dir);
    }
  });
}

test("20.59 · where the new version of an edited test file holds tests and none passed with nothing broken, a break its old version catches is not run, saying so, never weakened, while a new version holding no test at all is a weakening", async () => {
  const behaves: typeof TOUCHED_BEHAVES = { "old:removed": { catches: [1, 2, 3], reads: [1, 2, 3] }, keeps: { catches: [0, 1, 2, 3], reads: [1, 2, 3] } };
  const checkout = touchedCheckout(touchedText(TOUCHED_KEEPS, "test(\"removed\", () => { same(1, 1); });"));
  try {
    const unjudged = await touchedReport(checkout, touchedText(TOUCHED_KEEPS), touchedRun([], behaves));
    assert.deepEqual(judgedEdits(unjudged), [
      { test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "its new version fails with nothing broken" },
    ]);
    assert.ok(mutationText(unjudged).includes(`edited test  ${TOUCHED_TEST}: not judged: its new version fails with nothing broken`), mutationText(unjudged));
    const emptied = await touchedReport(checkout, touchedText(), touchedRun([], behaves));
    assert.deepEqual(judgedEdits(emptied), [
      { test: TOUCHED_TEST, planted: 3, caught: 3, notRun: 0, weakened: [1, 2, 3].map((line) => ({ line, titles: ["removed"] })), why: undefined },
    ]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.59 · a run of the whole new version that times out within the report's time leaves the break caught and not weakened; one the report's own deadline cuts off leaves the break not run, neither caught nor weakened; and with the report's time out before it, it is not made and the break is not run, never weakened", async () => {
  const { before, after } = UNCREDITED_CASES["an edited test file run whole"];
  const checkout = touchedCheckout(before);
  try {
    const inner = touchedRun([], CONFIRM_BEHAVES);
    const hanging: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      const planted = readFileSync(join(root, TOUCHED_SOURCE), "utf8") !== TOUCHED_LINES.join("\n") + "\n";
      return planted && given?.names === undefined ? { passed: false, ms: limit, timedOut: true } : outcome;
    };
    assert.deepEqual(judgedEdits(await touchedReport(checkout, after, hanging)), [
      { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [], why: undefined },
    ]);
    let clock = 0;
    const timedReport = async (run: TestRun) => {
      clock = 0;
      const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach, budgetMs: 5_000, now: () => clock });
      assert.ok(report.ran);
      return report;
    };
    const notRunForTime = [{ test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "the report's time ran out first" }];
    const cut: TouchedRun[] = [];
    const cutting = touchedRun(cut, CONFIRM_BEHAVES);
    const deadline: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await cutting(root, tests, limit, env, given);
      if (cut.at(-1)!.brokenLine === 0 || given?.names !== undefined) return outcome;
      clock = 10_000;
      return { passed: false, ms: limit, timedOut: true };
    };
    assert.deepEqual(judgedEdits(await timedReport(deadline)), notRunForTime);
    assert.deepEqual(wholeBroken(cut), [confirming(1)]);
    const runs: TouchedRun[] = [];
    const timed = touchedRun(runs, CONFIRM_BEHAVES);
    const late: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await timed(root, tests, limit, env, given);
      if (runs.at(-1)!.brokenLine > 0) clock = 10_000;
      return outcome;
    };
    assert.deepEqual(judgedEdits(await timedReport(late)), notRunForTime);
    assert.deepEqual(wholeBroken(runs), []);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.59 · where the new version of an edited test file holds tests and none passed with nothing broken, and the report's time runs out before its last break, why holds both reasons, each once, in the order met", async () => {
  const behaves: typeof TOUCHED_BEHAVES = { "old:removed": { catches: [1, 2, 3], reads: [1, 2, 3] }, keeps: { catches: [0, 1, 2, 3], reads: [1, 2, 3] } };
  const checkout = touchedCheckout(touchedText(TOUCHED_KEEPS, "test(\"removed\", () => { same(1, 1); });"));
  try {
    let clock = 0;
    const runs: TouchedRun[] = [];
    const inner = touchedRun(runs, behaves);
    const run: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      if (runs.at(-1)!.brokenLine === 2) clock = 10_000;
      return outcome;
    };
    writeFileSync(join(checkout.dir, TOUCHED_TEST), touchedText(TOUCHED_KEEPS));
    checkout.git("commit", "-qam", "remove a test");
    const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach, budgetMs: 5_000, now: () => clock });
    assert.ok(report.ran);
    assert.deepEqual(runs.filter(({ brokenLine }) => brokenLine === 3), [], "the last break is left unrun by the deadline");
    assert.deepEqual(judgedEdits(report), [
      { test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "its new version fails with nothing broken; the report's time ran out first" },
    ]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

const TOUCHED_OLD = "packages/halfred/src/touched.mutation-old.test.mjs";
const TOUCHED_UNBROKEN = TOUCHED_LINES.join("\n") + "\n";

function replantedRun(runs: TouchedRun[], first: typeof TOUCHED_BEHAVES, again: typeof TOUCHED_BEHAVES): TestRun {
  const opening = touchedRun(runs, first);
  const repeating = touchedRun(runs, again);
  const planted = new Set<string>();
  return (root, tests, limit, env, given) => {
    const source = readFileSync(join(root, TOUCHED_SOURCE), "utf8");
    const old = tests.includes(TOUCHED_OLD) && source !== TOUCHED_UNBROKEN;
    const repeat = old && planted.has(source);
    if (old) planted.add(source);
    return (repeat ? repeating : opening)(root, tests, limit, env, given);
  };
}

const plantedAt = (runs: readonly TouchedRun[], line: number) => runs.filter(({ brokenLine }) => brokenLine === line).map(({ tests, names }) => ({ tests, names }));

test("20.67 · an old test that fails when a break is first planted and passes when it is planted again neither catches it nor is weakened by it, and no run of the new version is made to confirm it, while one that fails both times still is weakened; the second run runs the old version alone, naming the first run's tests, and only where the old version fails and the new passes", async () => {
  const checkout = touchedCheckout(touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 1); });"));
  try {
    const reads = [1, 2, 3];
    const first: typeof TOUCHED_BEHAVES = { "old:edited": { catches: [1, 2, 3], reads }, "new:edited": { catches: [3], reads }, keeps: { catches: [], reads } };
    const runs: TouchedRun[] = [];
    const report = await touchedReport(checkout, touchedText(TOUCHED_KEEPS, "test(\"edited\", () => { same(1, 2); });"), replantedRun(runs, first, { ...first, "old:edited": { catches: [2, 3], reads } }));
    assert.deepEqual(judgedEdits(report), [
      { test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [{ line: 2, titles: ["edited"] }], why: undefined },
    ]);
    const both = { tests: [TOUCHED_OLD, TOUCHED_TEST], names: ["edited"] };
    const oldAlone = { tests: [TOUCHED_OLD], names: ["edited"] };
    assert.deepEqual(plantedAt(runs, 1), [both, oldAlone]);
    assert.deepEqual(plantedAt(runs, 2), [both, oldAlone, { tests: [TOUCHED_TEST], names: ["keeps"] }, { tests: [TOUCHED_TEST], names: undefined }]);
    assert.deepEqual(plantedAt(runs, 3), [both]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.67 · of the old tests run with a break, a weakening names only the one that failed both times, not one that passes when the break is planted again or one that fails only then; a break no old test fails on twice is neither caught nor weakened, on a line run as its file loads too", async () => {
  const titles = ["flaky", "steady", "late", "elsewhere"];
  const holding = titles.map((title) => `test("${title}", () => { same(1, LIMIT); });`);
  const checkout = touchedCheckout(touchedText("const LIMIT = 1;", ...holding));
  try {
    const reads = [1, 2, 3];
    const passes = { catches: [], reads };
    const behaves: typeof TOUCHED_BEHAVES = { flaky: passes, steady: passes, late: passes, elsewhere: { catches: [], reads: [] } };
    const runs: TouchedRun[] = [];
    const inner = replantedRun(
      runs,
      { ...behaves, "old:flaky": { catches: [1, 2], reads }, "old:steady": { catches: [1], reads } },
      { ...behaves, "old:steady": { catches: [1], reads }, "old:late": { catches: [1, 2], reads } },
    );
    const lineTwoAtLoad: TestRun = async (root, tests, limit, env, given) => {
      const outcome = await inner(root, tests, limit, env, given);
      const reading = Object.entries(outcome.reading ?? {}).map(([file, read]) => [file, { ...read, loose: [`${TOUCHED_SOURCE}:2`] }] as const);
      return outcome.reading === undefined ? outcome : { ...outcome, reading: Object.fromEntries(reading) };
    };
    const report = await touchedReport(checkout, touchedText("const LIMIT = 2;", ...holding), lineTwoAtLoad);
    assert.deepEqual(judgedEdits(report), [
      { test: TOUCHED_TEST, planted: 3, caught: 1, notRun: 0, weakened: [{ line: 1, titles: ["steady"] }], why: undefined },
    ]);
    const names = ["flaky", "late", "steady"];
    assert.deepEqual(plantedAt(runs, 1), [{ tests: [TOUCHED_OLD, TOUCHED_TEST], names }, { tests: [TOUCHED_OLD], names }, { tests: [TOUCHED_TEST], names: undefined }]);
    assert.deepEqual(plantedAt(runs, 2), [{ tests: [TOUCHED_OLD, TOUCHED_TEST], names: undefined }, { tests: [TOUCHED_OLD], names: undefined }]);
    assert.deepEqual(plantedAt(runs, 3), [{ tests: [TOUCHED_OLD, TOUCHED_TEST], names }]);
  } finally {
    await removeTemp(checkout.dir);
  }
});

test("20.67 · the second run of the old version, limited as the first is, leaves a break caught and not weakened when it times out within the report's time, and not run when it cannot name its tests or the report's time runs out during it; with the report's time out before it, it is not made and the break is not run", async () => {
  const { before, after } = UNCREDITED_CASES["an edited test file run whole"];
  const checkout = touchedCheckout(before);
  try {
    let clock = 0;
    const judgedWith = async (second: (limit: number) => Awaited<ReturnType<TestRun>>, firstTakes = 0) => {
      clock = 0;
      const planted: { alone: boolean; limit: number }[] = [];
      const inner = touchedRun([], CONFIRM_BEHAVES);
      const run: TestRun = async (root, tests, limit, env, given) => {
        const outcome = await inner(root, tests, limit, env, given);
        if (!tests.includes(TOUCHED_OLD) || readFileSync(join(root, TOUCHED_SOURCE), "utf8") === TOUCHED_UNBROKEN) return outcome;
        const alone = tests.length === 1;
        planted.push({ alone, limit });
        if (alone) return second(limit);
        clock += firstTakes;
        return outcome;
      };
      const report = await mutationReport(checkout.dir, checkout.git("diff", checkout.from, "HEAD"), [], { from: checkout.from, run, reach: touchedReach, budgetMs: 60_000, now: () => clock });
      assert.ok(report.ran);
      return { judged: judgedEdits(report)!, planted };
    };
    write(checkout.dir, { [TOUCHED_TEST]: after });
    checkout.git("commit", "-qam", "edit the test");

    const hung = await judgedWith((limit) => ({ passed: false, ms: limit, timedOut: true }));
    assert.deepEqual(hung.judged, [{ test: TOUCHED_TEST, planted: 3, caught: 2, notRun: 0, weakened: [], why: undefined }]);
    const limit = hung.planted[0]!.limit;
    assert.deepEqual(hung.planted, [false, true, false, true, false].map((alone) => ({ alone, limit })));

    const notRunForTime = [{ test: TOUCHED_TEST, planted: 3, caught: 0, notRun: 3, weakened: [], why: "the report's time ran out first" }];
    const cut = await judgedWith((ms) => {
      clock = 2 * 60_000;
      return { passed: false, ms, timedOut: true };
    });
    assert.deepEqual(cut.judged, notRunForTime);
    assert.deepEqual(cut.planted.map(({ alone }) => alone), [false, true]);

    const late = await judgedWith(() => assert.fail("a second run was made with the report's time out"), 2 * 60_000);
    assert.deepEqual(late.judged, notRunForTime);
    assert.deepEqual(late.planted.map(({ alone }) => alone), [false]);

    const unnamed = await judgedWith(() => ({ passed: true, ms: 1 }));
    assert.deepEqual(unnamed.judged.map(({ planted, caught, notRun, weakened }) => ({ planted, caught, notRun, weakened })), [{ planted: 3, caught: 0, notRun: 2, weakened: [] }]);
  } finally {
    await removeTemp(checkout.dir);
  }
});
