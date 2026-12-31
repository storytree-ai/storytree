import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";
import { COPIED_TO, copiedCheckout } from "../testing/copied-checkout.js";

import { withLibrary } from "../testing/pg.js";
import { aridList, briefWithReport, MUTATION_SURVIVOR, mutationReport, openLedger, openReviews, runTests, worktreeChange, type TestRun } from "../index.js";
import * as codeReview from "../index.js";
import { adding, write, PACKAGE, INFRA, FACTORY, checkout, plan, tools, survivorHits, hitOn, CLEAN, MINUTE } from "./testing/mutation-fixtures.js";

test("20.3 · the brief read from a change's worktree carries its mutation report, and taking its return records each survivor as a hit found by the mutation report, standing until answered", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: dir }, call);
      assert.match(brief.text, /Mutation report: 5 breaks planted on the change's lines, 2 caught by a test, 2 survived, 1 not run/);
      assert.match(brief.text, /packages\/demo\/src\/grade\.mjs:2 {2}`>` to `<=` {2}\(2 files depend on it\)/);

      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: dir }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; file: string; line: number; foundBy: string; source?: string }[] }).hits;
      assert.deepEqual(hits.map(({ check, file, line, foundBy, source }) => ({ check, file, line, foundBy, source })), [
        { check: MUTATION_SURVIVOR, file: "packages/demo/src/grade.mjs", line: 2, foundBy: "mutation", source: "if (n > 100 && strict) return \"huge\";" },
        { check: MUTATION_SURVIVOR, file: "packages/demo/src/loud.mjs", line: 2, foundBy: "mutation", source: "export const loud = (n) => grade(n) === \"big\";" },
      ]);
      assert.equal((await (await openReviews(storytree)).standing(library.name, increment)).length, 2);
      assert.match(taken.text, /2 findings stand/);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.10 · the brief's mutation report runs on each outside checkout it reads too, its survivors named by their checkout and recorded as hits with the review; one that cannot run there says why under its name", async () => {
  const own = mkdtempSync(join(tmpdir(), "qa-mutation-own-"));
  const other = checkout();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: own });
    git("init", "-q");
    writeFileSync(join(own, "README.md"), "demo\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(own, "README.md"), "demo, changed\n");
    git("commit", "-qam", "change");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: own, also: [other] }, call);
      assert.ok(brief.text.includes(`Mutation report on the checkout ${other}: 5 breaks planted on the change's lines, 2 caught by a test, 2 survived, 1 not run`), brief.text);

      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: own, also: [other] }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; package: string; file: string; line: number; found: string }[] }).hits.filter(({ check }) => check === MUTATION_SURVIVOR);
      assert.deepEqual(hits.map(({ package: pkg, file, line }) => ({ package: pkg, file, line })), [
        { package: "demo", file: "packages/demo/src/grade.mjs", line: 2 },
        { package: "demo", file: "packages/demo/src/loud.mjs", line: 2 },
      ]);
      assert.ok(hits.every(({ found }) => found.includes(other)), hits.map(({ found }) => found).join("\n"));

      const reviews = await openReviews(storytree);
      const again = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      const { text } = await briefWithReport(storytree, again, own, { run: async () => { throw new Error("no node to run tests with"); } });
      assert.ok(text.includes(`Mutation report on the checkout ${other}: not run (no node to run tests with)`), text);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.20 · the brief's report on its factory worktree runs that worktree's tests with STORYTREE_CHECKOUT naming the own checkout when that checkout's package.json is named storytree, and neither the own checkout's runs nor an also half's get it; an own checkout named otherwise gives the factory's runs no such variable", async () => {
  const repo = (prefix: string, files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
    git("init", "-q");
    writeFileSync(join(dir, "README.md"), "demo\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    write(dir, files);
    git("add", ".");
    git("commit", "-qm", "change");
    return dir;
  };
  const own = repo("qa-checkout-own-", { ...PACKAGE, "package.json": JSON.stringify({ name: "storytree", private: true, type: "module" }) });
  const factory = repo("qa-checkout-factory-", FACTORY);
  const half = repo("qa-checkout-half-", INFRA);
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const read = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(half)]);
      const brief = { ...read, factory: { plugins: ["voice"], folder: factory, diff: worktreeChange(factory).diff } };
      const runs: { tests: readonly string[]; checkout: string | undefined }[] = [];
      const run: TestRun = async (_root, tests, _limitMs, env) => {
        runs.push({ tests, checkout: env?.["STORYTREE_CHECKOUT"] });
        return { passed: true, ms: 1 };
      };
      const under = (folder: string) => runs.filter(({ tests }) => tests.every((file) => file.startsWith(folder)));

      await briefWithReport(storytree, brief, own, { run });
      assert.ok(under("plugins/").length > 0 && under("packages/").length > 0 && under("infra/").length > 0, JSON.stringify(runs));
      assert.deepEqual(under("plugins/").map(({ checkout }) => checkout), under("plugins/").map(() => own));
      assert.ok(under("packages/").every(({ checkout }) => checkout !== own), JSON.stringify(under("packages/")));
      assert.ok(under("infra/").every(({ checkout }) => checkout !== own), JSON.stringify(under("infra/")));

      write(own, { "package.json": JSON.stringify({ name: "storytree-docs", private: true, type: "module" }) });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "renamed"], { cwd: own });
      runs.length = 0;
      await briefWithReport(storytree, brief, own, { run });
      assert.ok(under("plugins/").length > 0, JSON.stringify(runs));
      assert.ok(under("plugins/").every(({ checkout }) => checkout !== own), JSON.stringify(under("plugins/")));
    });
  } finally {
    await removeTemp(own);
    await removeTemp(factory);
    await removeTemp(half);
  }
});

test("20.4 · a rejected survivor's line joins the arid list and is not offered again, and stands no longer without a review accepting it; a report that cannot run says why and the brief goes on", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      await tools().quality_brief!({ increment, worktree: dir }, call);
      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: dir }, call);
      const [grade, loud] = (taken.data["taken"] as { hits: { id: number }[] }).hits;
      const ledger = await openLedger(storytree);
      await ledger.answer(library.name, grade!.id, { answer: "rejected", reason: "a strict grade above 100 is never asked for" });
      await ledger.answer(library.name, loud!.id, { answer: "fixed" });

      const reviews = await openReviews(storytree);
      assert.deepEqual(await reviews.standing(library.name, increment), []);
      assert.deepEqual(await aridList(storytree, library.name), [{ file: "packages/demo/src/grade.mjs", source: "if (n > 100 && strict) return \"huge\";" }]);
      const again = await mutationReport(dir, adding(PACKAGE), await aridList(storytree, library.name));
      assert.equal(again.ran && again.planted, 4);
      assert.ok(again.ran && !again.survivors.some(({ file }) => file === "packages/demo/src/grade.mjs"));

      const brief = await reviews.brief(library, increment, adding(PACKAGE));
      const { text, mutation } = await briefWithReport(storytree, brief, dir, { run: async () => { throw new Error("no node to run tests with"); } });
      assert.deepEqual(mutation, { ran: false, reason: "no node to run tests with" });
      assert.match(text, /Mutation report: not run \(no node to run tests with\)/);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.29 · a report given a deadline has no five minutes of its own: when its unbroken run alone uses more than five of the clock's minutes before the deadline, it still runs and judges its breaks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-deadline-long-"));
  try {
    write(dir, PACKAGE);
    let clock = 0;
    const run: TestRun = async (root, tests, limitMs, env, given) => {
      clock += 6 * MINUTE;
      return runTests(root, tests, limitMs, env, given);
    };
    const report = await mutationReport(dir, adding(PACKAGE), [], { run, now: () => clock, deadline: 1_000 * MINUTE });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, {
      planted: 5,
      caught: 2,
      survivors: ["packages/demo/src/grade.mjs:2", "packages/demo/src/loud.mjs:2"],
      notRun: ["packages/demo/src/broken.mjs:1"],
    });
    assert.match(report.notRun[0]!.why, /fail with nothing broken/);
  } finally {
    await removeTemp(dir);
  }
});

test("20.29 · a report whose deadline has already passed runs no test and names each break it could have run not run, with the report's time ran out first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-deadline-past-"));
  try {
    write(dir, PACKAGE);
    const ran: (readonly string[])[] = [];
    const run: TestRun = async (_root, tests) => {
      ran.push(tests);
      return { passed: true, ms: 1 };
    };
    const report = await mutationReport(dir, adding(PACKAGE), [], { run, now: () => 100 * MINUTE, deadline: 100 * MINUTE });
    assert.ok(report.ran);
    assert.deepEqual(ran, []);
    assert.equal(report.caught, 0);
    assert.deepEqual(report.notRun.map(({ file, line, why }) => ({ file, line, why })), [
      { file: "packages/demo/src/broken.mjs", line: 1, why: "the report's time ran out first" },
      { file: "packages/demo/src/grade.mjs", line: 1, why: "the report's time ran out first" },
      { file: "packages/demo/src/grade.mjs", line: 2, why: "the report's time ran out first" },
      { file: "packages/demo/src/grade.mjs", line: 3, why: "the report's time ran out first" },
    ]);
    assert.deepEqual(report.survivors.map(({ file, line, untried }) => ({ file, line, untried })), [{ file: "packages/demo/src/loud.mjs", line: 2, untried: true }]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.29 · the brief's mutation reports share one deadline: the second half's breaks are named not run when the first half's runs used the time up, which a report given its own time would have judged", async () => {
  const own = checkout();
  const other = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      let clock = 0;
      const run: TestRun = async () => {
        clock += MINUTE;
        return { passed: true, ms: 1 };
      };
      const { mutation, outside } = await briefWithReport(storytree, brief, own, { run, now: () => clock, deadline: 3 * MINUTE });
      assert.ok(mutation?.ran);
      const report = outside![0]!.report;
      assert.ok(report.ran);
      assert.equal(report.caught, 0);
      assert.deepEqual(report.survivors.map(({ file, line }) => `${file}:${line}`), ["packages/demo/src/loud.mjs:2"]);
      assert.deepEqual(report.notRun.map(({ file, line, why }) => ({ file, line, why })), [
        { file: "packages/demo/src/broken.mjs", line: 1, why: "the report's time ran out first" },
        { file: "packages/demo/src/grade.mjs", line: 1, why: "the report's time ran out first" },
        { file: "packages/demo/src/grade.mjs", line: 2, why: "the report's time ran out first" },
        { file: "packages/demo/src/grade.mjs", line: 3, why: "the report's time ran out first" },
      ]);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.29 · a brief given no deadline gives its mutation reports nine minutes after they start: a run that ends a millisecond inside them is followed by one more, given that millisecond, and none after it is given any time", async () => {
  const own = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own));
      let clock = 0;
      const limits: number[] = [];
      const run: TestRun = async (_root, _tests, limitMs) => {
        limits.push(limitMs);
        clock += limits.length === 1 ? 9 * MINUTE - 1 : 1;
        return { passed: true, ms: 1 };
      };

      const { mutation } = await codeReview.briefWithReports(storytree, brief, own, { run, now: () => clock });

      assert.ok(mutation?.ran, JSON.stringify(mutation));
      assert.deepEqual(limits.filter((limit) => limit > 0), [9 * MINUTE, 1]);
    });
  } finally {
    await removeTemp(own);
  }
});

test("20.74 · the hit on an untried survivor says its reach is not known and never that no test reaches the file, naming the tests run to see whether they load it when there were any, and no test when there were none", async () => {
  const dir = checkout();
  try {
    write(dir, {
      "plugins/shell/package.json": JSON.stringify({ name: "shell", private: true, type: "module" }),
      "plugins/shell/src/idle.mjs": "export const idle = (n) => n === 4;\n",
      "plugins/shell/src/run.test.mjs": "import { execFileSync } from \"node:child_process\";\nimport { test } from \"node:test\";\ntest(\"1.1 · runs\", () => { execFileSync(process.execPath, [\"-v\"]); });\n",
    });
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
    git("add", "plugins");
    git("commit", "-qm", "shell");
    await withLibrary(async (library, storytree) => {
      const { hits } = await survivorHits(library, storytree, dir);
      const loud = hitOn(hits, "packages/demo/src/loud.mjs", 2).found!;
      const idle = hitOn(hits, "plugins/shell/src/idle.mjs", 1).found!;
      for (const found of [loud, idle]) {
        assert.match(found, /not known|unknown/i);
        assert.doesNotMatch(found, /no test reaches|reached by no test/i);
      }
      assert.ok(idle.includes("plugins/shell/src/run.test.mjs"), idle);
      assert.doesNotMatch(loud, /\.test\./);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.76 · in a folder recorded as copied, the report plants a break only on the line altered since the copy, none on a line or in a module copied unchanged", async () => {
  const graded = [
    "export function grade(n) {",
    "  if (n > 100) return \"huge\";",
    "  if (n > 10) return \"big\";",
    "  return \"small\";",
    "}",
  ].join("\n") + "\n";
  const theirs = {
    "package.json": JSON.stringify({ name: "voice", type: "module" }),
    "src/grade.mjs": graded,
    "src/same.mjs": "export const same = (a, b) => a === b;\n",
    "src/grade.test.mjs": [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { grade } from \"./grade.mjs\";",
      "import { same } from \"./same.mjs\";",
      "test(\"grades\", () => { assert.equal(typeof grade(50), \"string\"); assert.equal(typeof same(1, 1), \"boolean\"); });",
    ].join("\n") + "\n",
  };
  const dir = await copiedCheckout(theirs, { ...theirs, "src/grade.mjs": graded.replace("n > 10)", "n > 20)") });
  try {
    const change = worktreeChange(dir);
    const report = await mutationReport(dir, change.diff, [], { from: change.mark!.from });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual({
      planted: report.planted,
      survivors: report.survivors.map(({ file, line }) => `${file}:${line}`),
      notRun: report.notRun.map(({ file, line }) => `${file}:${line}`),
    }, { planted: 1, survivors: [`${COPIED_TO}/src/grade.mjs:3`], notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});
