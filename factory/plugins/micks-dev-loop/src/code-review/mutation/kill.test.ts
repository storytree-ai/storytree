import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { DoorWords } from "@storytree/library/verbs";

import "../testing/no-host-factory.js";
import { forgetProjectActivity, openActivityLog, readClaims } from "@storytree/session-management";

import { testServerUrl, withLibrary } from "../testing/pg.js";
import { killListing } from "./kill.js";
import { briefWithReport, MUTATION_SURVIVOR, mutationReport, openLedger, openReviews, sliceChange, takenWithSurvivors, worktreeChange, type TestRun } from "../index.js";
import * as codeReview from "../index.js";
import { sliceReturn } from "../testing/review-fixtures.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import { adding, write, PACKAGE, FACTORY, checkout, plan, GRADE, STRICT_TEST, STRICT_FAILS, STRICT, everyTestPasses, survivorHits, hitOn, withoutAt, SOURCE_BREAK, reviewerHit, killVerb, savedRuns } from "./testing/mutation-fixtures.js";

test("20.24 · a kill run plants a survivor hit's break in a copy of its checkout: red naming the one test that passed unbroken and fails planted for a test file that notices it, not red with none failing for one that misses it, red again once the hit's text moves down a line, and the checkout's file is never changed", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);

      const noticed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual(withoutAt(noticed), { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, what: "`>` to `<=`", red: true, failing: [STRICT_FAILS] });
      const missed = await codeReview.killRun(storytree, library.name, hit.id, "packages/demo/src/grade.test.mjs", dir);
      assert.deepEqual(withoutAt(missed), { hit: hit.id, change: increment, test: "packages/demo/src/grade.test.mjs", file: GRADE, line: 2, what: "`>` to `<=`", red: false, failing: [] });
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);

      const moved = `export const LEVELS = 3;\n${PACKAGE[GRADE]}`;
      write(dir, { [GRADE]: moved });
      const again = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual({ line: again.line, red: again.red, failing: again.failing }, { line: 3, red: true, failing: [STRICT_FAILS] });
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), moved);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · a test that passed unbroken and hangs with the break planted makes the kill run red, the test file run as given, unbroken then planted, both in a copy of the checkout and never in the checkout itself", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const runs: { root: string; tests: readonly string[]; planted: boolean }[] = [];
      const run: TestRun = async (root, tests) => {
        const planted = readFileSync(join(root, GRADE), "utf8").includes("if (n <= 100 && strict)");
        runs.push({ root: realpathSync(root), tests, planted });
        return planted ? { passed: false, ms: 1, timedOut: true, passing: [], failing: [] } : { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const killed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { run });
      assert.equal(killed.red, true);
      assert.deepEqual(runs.map(({ tests, planted }) => ({ tests, planted })), [{ tests: [STRICT_TEST], planted: false }, { tests: [STRICT_TEST], planted: true }]);
      assert.ok(runs.every(({ root }) => root !== realpathSync(dir)), JSON.stringify(runs.map(({ root }) => root)));
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · a kill run is refused with nothing run for a hit the mutation report did not find, though its check, file, line and text match a survivor, and for a survivor hit whose break fits no line with the text it kept", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const { hits: [byReviewer] } = await (await openLedger(storytree)).record({
        project: library.name, review: `${increment}#${iteration}`, change: increment, packages: ["demo"],
        ran: [{ check: MUTATION_SURVIVOR, hits: [{ package: "demo", file: GRADE, line: 2, found: "a reviewer's own", source: survivor.source! }] }],
      });
      await assert.rejects(codeReview.killRun(storytree, library.name, byReviewer!.id, STRICT_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${byReviewer!.id}\\b`).test(error.message) && /mutation/i.test(error.message));

      write(dir, { [GRADE]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n > 1000 && strict") });
      await assert.rejects(codeReview.killRun(storytree, library.name, survivor.id, STRICT_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${survivor.id}\\b`).test(error.message));
      assert.deepEqual(runs, []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · a survivor hit found in an outside checkout is killed in a copy of that checkout, not the change's own worktree, and red for its noticing test", async () => {
  const own = mkdtempSync(join(tmpdir(), "qa-kill-own-"));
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
      const { increment, hits } = await survivorHits(library, storytree, own, [other]);
      const hit = hitOn(hits, GRADE, 2);
      write(other, STRICT);
      const killed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, own);
      assert.deepEqual(withoutAt(killed), { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, what: "`>` to `<=`", red: true, failing: [STRICT_FAILS] });
      assert.equal(readFileSync(join(other, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.24 · a survivor's hit names `quality kill`, and the verb `quality kill <hit> <test file> --checkout` answers red naming the test that failed, leaving the checkout's file as it was", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      assert.match(hit.found ?? "", /quality kill/);
      write(dir, STRICT);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const { text } = await kill.act({ hit: String(hit.id), test: STRICT_TEST, checkout: dir } as never, context, words);
      assert.ok(text.includes("grades a strict 101 huge"), text);
      assert.match(text, /\bred\b/);
      assert.doesNotMatch(text, /not red/);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · quality kill resolves a caller-relative test path prefixed by a relative factory --checkout and saves red for the plugin's own test", async () => {
  const caller = mkdtempSync(join(tmpdir(), "qa-kill-caller-"));
  const dir = join(caller, ".claude/worktrees/factory");
  const HOST = "plugins/voice/src/host.ts";
  const HOST_TEST = "plugins/voice/src/host.test.ts";
  const HOST_FAILS = `${HOST_TEST}:1:97 4.10 · ready`;
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "README.md"), "factory\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(dir, FACTORY);
  git("add", ".");
  git("commit", "-qm", "change");
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, HOST, 1);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: caller, library, project: library.name, session: "person:test", server: storytree } as never;
      const control = await kill.act({ hit: String(hit.id), test: HOST_TEST, checkout: dir } as never, context, words);
      assert.ok(control.text.includes(`red, failing ${HOST_FAILS}`), control.text);

      const checkout = relative(caller, dir);
      const { text } = await kill.act({ hit: String(hit.id), test: join(checkout, HOST_TEST), checkout } as never, context, words);
      assert.ok(text.includes(`with ${HOST_TEST}: red, failing ${HOST_FAILS}`), text);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id}  ${HOST_TEST}  red: ${HOST_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, HOST), "utf8"), FACTORY[HOST]);
    });
  } finally {
    await removeTemp(caller);
  }
});

test("20.24 · an absolute test file inside the explicit checkout runs against the planted copy and saves red naming the test that passed unbroken and fails planted", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const { text } = await kill.act({ hit: String(hit.id), test: join(dir, STRICT_TEST), checkout: dir } as never, context, words);
      assert.ok(text.includes(`red, failing ${STRICT_FAILS}`), text);
      assert.doesNotMatch(text, /not red/);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id} `), saved);
      assert.ok(saved?.includes(`red: ${STRICT_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.24 · an absolute test file outside the explicit checkout is refused before either test run and saves no kill result", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-outside-test-"));
  const marker = join(outside, "ran");
  const testFile = join(outside, "outside.test.mjs");
  try {
    write(outside, { "outside.test.mjs": [
      "import { writeFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      `test("outside the selected checkout", () => writeFileSync(${JSON.stringify(marker)}, "ran"));`,
    ].join("\n") + "\n" });
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
      assert.ok(kill !== undefined, "the quality family has no kill verb");
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      await assert.rejects(kill.act({ hit: String(hit.id), test: testFile, checkout: dir } as never, context, words), (error: Error) => /outside/i.test(error.message) && error.message.includes(testFile));
      assert.equal(existsSync(marker), false, "the outside test file was run");
      assert.equal(await killListing(storytree, library.name, increment), undefined);
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.30 · `quality kill <hit> <test file>` run with no --checkout, from a root lacking the survivor's file, plants the break in the factory's worktree on a branch carrying the increment's id and answers red naming the test that failed, leaving that worktree's file as it was", async () => {
  const factory = checkout();
  const project = mkdtempSync(join(tmpdir(), "qa-kill-project-"));
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    writeFileSync(join(project, "README.md"), "a project checkout with none of the change\n");
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, factory);
      const hit = hitOn(hits, GRADE, 2);
      const worktree = join(factory, "..", `${increment}-wt`);
      execFileSync("git", ["worktree", "add", "-q", "-b", `claude/increment-${increment.replace(/^increment_/, "")}-kill`, worktree], { cwd: factory });
      try {
        write(worktree, STRICT);
        process.env.STORYTREE_FACTORY = factory;
        const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
        assert.ok(kill !== undefined, "the quality family has no kill verb");
        const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
        const context = { folder: project, library, project: library.name, session: "person:test", server: storytree, claims: async () => [] } as never;
        const { text } = await kill.act({ hit: String(hit.id), test: STRICT_TEST } as never, context, words);
        assert.ok(text.includes("grades a strict 101 huge"), text);
        assert.match(text, /\bred\b/);
        assert.doesNotMatch(text, /not red/);
        assert.equal(readFileSync(join(worktree, GRADE), "utf8"), PACKAGE[GRADE]);
      } finally {
        execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: factory });
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(project);
    await removeTemp(factory);
  }
});

test("20.30 · `quality kill <hit> <test file>` run with no --checkout plants the break in the worktree on the branch the door's claims hand it for the hit's increment, though the activity log it was given holds no claim, and leaves that worktree's file as it was", async () => {
  const factory = checkout();
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, factory);
      const hit = hitOn(hits, GRADE, 2);
      const worktree = join(factory, "..", `${increment}-door-wt`);
      const branch = "kill-the-door-claimed";
      execFileSync("git", ["worktree", "add", "-q", "-b", branch, worktree], { cwd: factory });
      const log = await openActivityLog(testServerUrl());
      try {
        assert.deepEqual(await readClaims(log, library.name), [], "the log the verb is given holds no claim");
        write(worktree, STRICT);
        process.env.STORYTREE_FACTORY = factory;
        const kill = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "kill");
        assert.ok(kill !== undefined, "the quality family has no kill verb");
        const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
        const context = { folder: factory, library, project: library.name, session: "person:test", server: storytree, log, claims: async () => [{ increment, branch }] } as never;
        const { text } = await kill.act({ hit: String(hit.id), test: STRICT_TEST } as never, context, words);
        assert.ok(text.includes("grades a strict 101 huge"), text);
        assert.match(text, /\bred\b/);
        assert.doesNotMatch(text, /not red/);
        assert.equal(readFileSync(join(worktree, GRADE), "utf8"), PACKAGE[GRADE]);
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
        execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: factory });
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(factory);
  }
});

test("20.31 · a kill run whose survivor hit's file no longer holds its line, the code moved to a new file of the change, plants the break in that file and saves the run naming it and its line, red for the noticing test, tracked but uncommitted or committed, and never changes the moved file", async () => {
  const dir = checkout();
  const MOVED = "packages/demo/src/rank.mjs";
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      write(dir, { [MOVED]: PACKAGE[GRADE]!, [GRADE]: "export { grade } from \"./rank.mjs\";\n" });
      execFileSync("git", ["add", "--", MOVED], { cwd: dir });

      const uncommitted = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual(withoutAt(uncommitted), { hit: hit.id, change: increment, test: STRICT_TEST, file: MOVED, line: 2, what: "`>` to `<=`", red: true, failing: [STRICT_FAILS] });
      assert.equal(readFileSync(join(dir, MOVED), "utf8"), PACKAGE[GRADE]);

      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "add", "."], { cwd: dir });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "move"], { cwd: dir });
      const committed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir);
      assert.deepEqual(withoutAt(committed), withoutAt(uncommitted));
      assert.equal(readFileSync(join(dir, MOVED), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.31 · a kill run whose survivor hit's file is gone, its code moved to another file of the change, plants the break in that file and answers red for a test of the moved file, and with the change unreadable is refused as fitting no line, nothing run", async () => {
  const dir = checkout();
  const MOVED = "packages/demo/src/rank.mjs";
  const RANKED_TEST = "packages/demo/src/ranked.test.mjs";
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, { [MOVED]: PACKAGE[GRADE]!, [RANKED_TEST]: STRICT[STRICT_TEST]!.replace("./grade.mjs", "./rank.mjs") });
      rmSync(join(dir, GRADE));
      execFileSync("git", ["add", "--", MOVED, RANKED_TEST], { cwd: dir });

      const killed = await codeReview.killRun(storytree, library.name, hit.id, RANKED_TEST, dir);
      assert.deepEqual(withoutAt(killed), { hit: hit.id, change: increment, test: RANKED_TEST, file: MOVED, line: 2, what: "`>` to `<=`", red: true, failing: [`${RANKED_TEST}:4:1 grades a strict 101 huge`] });
      assert.equal(readFileSync(join(dir, MOVED), "utf8"), PACKAGE[GRADE]);

      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      write(dir, { [MOVED]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n > 1000 && strict") });
      rmSync(join(dir, ".git"), { recursive: true });
      await assert.rejects(codeReview.killRun(storytree, library.name, hit.id, RANKED_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${hit.id}\\b`).test(error.message) && /fits no line/.test(error.message));
      assert.deepEqual(runs, []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.25 · the next test-slice brief lists beneath its mutation report the latest kill run of each survivor hit, red with the test that failed or not red, and the code slice's brief lists none", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const testChange = sliceChange(increment, "test");
      const first = await reviews.brief(library, testChange, worktreeChange(dir));
      await briefWithReport(storytree, first, dir, { run: everyTestPasses });
      const taken = await takenWithSurvivors(storytree, reviews, library.name, testChange, await reviews.take(library.name, testChange, sliceReturn(first)));
      const grade = hitOn(taken.hits, GRADE, 2);
      const loud = hitOn(taken.hits, "packages/demo/src/loud.mjs", 2);
      write(dir, STRICT);
      execFileSync("git", ["add", "--", STRICT_TEST], { cwd: dir });
      await codeReview.killRun(storytree, library.name, grade.id, "packages/demo/src/grade.test.mjs", dir);
      await codeReview.killRun(storytree, library.name, grade.id, STRICT_TEST, dir);
      await codeReview.killRun(storytree, library.name, loud.id, "packages/demo/src/grade.test.mjs", dir);
      const ledger = await openLedger(storytree);
      for (const { id } of taken.hits) await ledger.answer(library.name, id, { answer: "fixed" });

      const killLines = (text: string, hit: number) => text.split("\n").filter((line) => new RegExp(`\\bhit ${hit}\\b`).test(line) && line.includes(".test.mjs"));
      const next = await briefWithReport(storytree, await reviews.brief(library, testChange, worktreeChange(dir)), dir, { run: everyTestPasses });
      const [gradeLine, ...moreGrade] = killLines(next.text, grade.id);
      assert.ok(gradeLine !== undefined && moreGrade.length === 0, next.text);
      assert.ok(gradeLine.includes(STRICT_TEST) && gradeLine.includes("grades a strict 101 huge"), gradeLine);
      assert.match(gradeLine, /\bred\b/);
      assert.doesNotMatch(gradeLine, /not red/);
      const [loudLine, ...moreLoud] = killLines(next.text, loud.id);
      assert.ok(loudLine !== undefined && moreLoud.length === 0, next.text);
      assert.ok(loudLine.includes("packages/demo/src/grade.test.mjs"), loudLine);
      assert.match(loudLine, /not red/);
      assert.ok(next.text.indexOf(gradeLine) > next.text.indexOf("Mutation report:"), next.text);

      const code = await briefWithReport(storytree, await reviews.brief(library, sliceChange(increment, "code"), worktreeChange(dir)), dir, { run: everyTestPasses });
      assert.deepEqual([...killLines(code.text, grade.id), ...killLines(code.text, loud.id)], []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.48 · a kill run given a break plants it for a reviewer's own hit, a hit no mutation report found: red naming the one test that passed unbroken and fails planted, saved with the break's file, line and text, not red for a test file that misses it, and the checkout's file never changed", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);

      const noticed = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { break: SOURCE_BREAK } as never);
      const { what, ...rest } = withoutAt(noticed);
      assert.deepEqual(rest, { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, red: true, failing: [STRICT_FAILS] });
      assert.ok(what.includes(SOURCE_BREAK.from) && what.includes(SOURCE_BREAK.to), what);
      const missed = await codeReview.killRun(storytree, library.name, hit.id, "packages/demo/src/grade.test.mjs", dir, { break: SOURCE_BREAK } as never);
      assert.deepEqual({ red: missed.red, failing: missed.failing, file: missed.file, line: missed.line }, { red: false, failing: [], file: GRADE, line: 2 });
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.48 · a break given with a survivor hit replaces the survivor's own break: the text spanning two lines is planted in a copy, unbroken run then planted run, and the line saved is the one the text starts on", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      const spanning = { file: GRADE, from: "\"big\";\n  return \"small\"", to: "\"big\";\n  return \"tiny\"" };
      const runs: { root: string; planted: boolean }[] = [];
      const run: TestRun = async (root) => {
        const planted = readFileSync(join(root, GRADE), "utf8").includes("return \"tiny\";");
        runs.push({ root: realpathSync(root), planted });
        return { passed: !planted, ms: 1, passing: planted ? [] : ["packages/demo/src/grade.test.mjs:4:1 grades"], failing: planted ? ["packages/demo/src/grade.test.mjs:4:1 grades"] : [] };
      };
      const killed = await codeReview.killRun(storytree, library.name, hit.id, "packages/demo/src/grade.test.mjs", dir, { run, break: spanning } as never);
      const { what, ...rest } = withoutAt(killed);
      assert.deepEqual(rest, { hit: hit.id, change: increment, test: "packages/demo/src/grade.test.mjs", file: GRADE, line: 3, red: true, failing: ["packages/demo/src/grade.test.mjs:4:1 grades"] });
      assert.ok(what.includes("\"small\"") && what.includes("\"tiny\""), what);
      assert.deepEqual(runs.map(({ planted }) => planted), [false, true]);
      assert.ok(runs.every(({ root }) => root !== realpathSync(dir)), JSON.stringify(runs.map(({ root }) => root)));
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.48 · `quality kill <hit> <test file> --file --from --to` answers red naming the failing test and the break's file and line for a reviewer's own hit, the run listed for the next test brief, the checkout's file as it was", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const { text } = await killVerb().act({ hit: String(hit.id), test: STRICT_TEST, checkout: dir, ...SOURCE_BREAK } as never, context, words);
      assert.ok(text.includes(`red, failing ${STRICT_FAILS}`), text);
      assert.ok(text.includes(`${GRADE}:2`), text);
      assert.doesNotMatch(text, /not red/);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id} `) && saved.includes(`red: ${STRICT_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.52 · a kill run of a survivor hit whose line was rewritten in the same file, no line holding the recorded source, is refused before any run and saved with nothing, the message naming the hit and the `quality kill <hit> <test file> --file --from --to` form, and that explicit retry with the current text plants its break and saves the red run with the hit", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      write(dir, { [GRADE]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n >= 101 && strict") });
      const rewritten = readFileSync(join(dir, GRADE), "utf8");
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };

      await assert.rejects(codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { run }), (error: Error) => {
        const words = [`quality kill ${hit.id} `, "<test file>", "--file <path>", "--from <current text>", "--to <break>"];
        assert.ok(new RegExp(`\\b${hit.id}\\b`).test(error.message) && words.every((word) => error.message.includes(word)), error.message);
        return true;
      });
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);

      const retried = await codeReview.killRun(storytree, library.name, hit.id, STRICT_TEST, dir, { break: { file: GRADE, from: "n >= 101 && strict", to: "n >= 1001 && strict" } } as never);
      const { what, ...rest } = withoutAt(retried);
      assert.deepEqual(rest, { hit: hit.id, change: increment, test: STRICT_TEST, file: GRADE, line: 2, red: true, failing: [STRICT_FAILS] });
      assert.ok(what.includes("n >= 101 && strict") && what.includes("n >= 1001 && strict"), what);
      const saved = await killListing(storytree, library.name, increment);
      assert.ok(saved?.includes(`hit ${hit.id} `) && saved.includes(`red: ${STRICT_FAILS}`), saved);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), rewritten);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.49 · a kill run is refused with nothing run and nothing saved, naming the hit, when the break's file is missing, outside the checkout, a test file or the test file run, for a survivor's hit and a reviewer's own", async () => {
  const dir = checkout();
  const outsideDir = mkdtempSync(join(tmpdir(), "qa-mutation-outside-"));
  const outside = join(outsideDir, "cut.mjs");
  try {
    writeFileSync(outside, "export const cut = (n) => n > 100 && strict;\n");
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      const reviewer = await reviewerHit(storytree, library.name, increment, iteration);
      const PROBE = "packages/demo/src/probe.mjs";
      write(dir, { ...STRICT, [PROBE]: "export const cut = (n) => n > 100 && strict;\n" });
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const cases: [string, string, { file: string; from: string; to: string }][] = [
        ["missing file", STRICT_TEST, { ...SOURCE_BREAK, file: "packages/demo/src/nope.mjs" }],
        ["outside the checkout, relative", STRICT_TEST, { ...SOURCE_BREAK, file: relative(dir, outside) }],
        ["outside the checkout, absolute", STRICT_TEST, { ...SOURCE_BREAK, file: outside }],
        ["a test file", STRICT_TEST, { file: "packages/demo/src/grade.test.mjs", from: "\"small\"", to: "\"tiny\"" }],
        ["the test file run", PROBE, { file: PROBE, from: "n > 100", to: "n > 1000" }],
      ];
      for (const [name, testFile, given] of cases) {
        for (const one of [survivor, reviewer]) {
          await assert.rejects(codeReview.killRun(storytree, library.name, one.id, testFile, dir, { run, break: given } as never), (error: Error) => new RegExp(`\\b${one.id}\\b`).test(error.message) && !/no break to plant/.test(error.message), `${name}, hit ${one.id}`);
        }
      }
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(outsideDir);
    await removeTemp(dir);
  }
});

test("20.49 · a kill run is refused with nothing run and nothing saved, naming the hit, when the break's text is found nowhere in its file, in more than one place, or is put in unchanged, for a survivor's hit and a reviewer's own", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      const reviewer = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      const cases: [string, { file: string; from: string; to: string }][] = [
        ["found nowhere", { file: GRADE, from: "n > 7777", to: "n > 1" }],
        ["found in two places", { file: GRADE, from: "strict", to: "lax" }],
        ["put in unchanged", { file: GRADE, from: "n > 100 && strict", to: "n > 100 && strict" }],
      ];
      for (const [name, given] of cases) {
        for (const one of [survivor, reviewer]) {
          await assert.rejects(codeReview.killRun(storytree, library.name, one.id, STRICT_TEST, dir, { run, break: given } as never), (error: Error) => new RegExp(`\\b${one.id}\\b`).test(error.message) && !/no break to plant/.test(error.message), `${name}, hit ${one.id}`);
        }
      }
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.49 · a hit another check found, given no break, is refused naming --file, --from and --to, nothing run and nothing saved, and a survivor's hit given none is killed as 20.24 has it", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration, hits } = await survivorHits(library, storytree, dir);
      const survivor = hitOn(hits, GRADE, 2);
      const reviewer = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, STRICT);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: [STRICT_FAILS], failing: [] };
      };
      await assert.rejects(codeReview.killRun(storytree, library.name, reviewer.id, STRICT_TEST, dir, { run }), (error: Error) => new RegExp(`\\b${reviewer.id}\\b`).test(error.message) && ["--file", "--from", "--to"].every((option) => error.message.includes(option)));
      assert.deepEqual(runs, []);
      assert.equal(await killListing(storytree, library.name, increment), undefined);
      const killed = await codeReview.killRun(storytree, library.name, survivor.id, STRICT_TEST, dir);
      assert.deepEqual({ file: killed.file, line: killed.line, what: killed.what, red: killed.red }, { file: GRADE, line: 2, what: "`>` to `<=`", red: true });
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.49 · `quality kill` given only some of --file, --from and --to is refused with nothing run and nothing saved", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const hit = hitOn(hits, GRADE, 2);
      write(dir, STRICT);
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      for (const some of [{ file: GRADE }, { from: SOURCE_BREAK.from }, { file: GRADE, from: SOURCE_BREAK.from }, { file: GRADE, to: SOURCE_BREAK.to }]) {
        await assert.rejects(killVerb().act({ hit: String(hit.id), test: STRICT_TEST, checkout: dir, ...some } as never, context, words), (error: Error) => /--file/.test(error.message) && /--from/.test(error.message) && /--to/.test(error.message), JSON.stringify(some));
      }
      assert.equal(await killListing(storytree, library.name, increment), undefined);
    });
  } finally {
    await removeTemp(dir);
  }
});

const WORKFLOW = ".github/workflows/ci.yml";
const NIGHTLY = ".github/workflows/nightly.yaml";
const WORKFLOW_TEST = "packages/demo/src/workflow.test.mjs";
const WORKFLOWS: Record<string, string> = {
  [WORKFLOW]: "name: ci\non: push\njobs:\n  test:\n    steps:\n      - run: pnpm test\n",
  [NIGHTLY]: "name: nightly\non:\n  schedule:\n    - cron: \"0 2 * * *\"\n",
};
const SCRIPT = "packages/demo/box/greet.sh";
const SCRIPT_TEST = "packages/demo/src/script.test.mjs";
const SCRIPT_TEXT = "#!/bin/sh\necho hello\n";

async function killRows(storytree: Parameters<typeof openReviews>[0], project: string): Promise<unknown[]> {
  return (await savedRuns(storytree, project) as { hit: unknown }[]).map((row) => ({ ...row, hit: row.hit === null ? null : Number(row.hit) }));
}

test("20.61 · a kill run plants a named break in a tracked workflow file, `.yml` or `.yaml`, that its test file reads: red naming the one test that fails planted, saved with the hit, not red for a test file that never reads it, and the checkout's file never changed", async () => {
  const dir = checkout();
  try {
    write(dir, {
      ...WORKFLOWS,
      [WORKFLOW_TEST]: [
        "import assert from \"node:assert/strict\";",
        "import { readFileSync } from \"node:fs\";",
        "import { test } from \"node:test\";",
        "const workflow = (name) => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), \"utf8\");",
        "test(\"ci runs the tests\", () => { assert.match(workflow(\"ci.yml\"), /run: pnpm test$/m); });",
        "test(\"nightly runs at two\", () => { assert.match(workflow(\"nightly.yaml\"), /cron: \"0 2 /); });",
      ].join("\n") + "\n",
    });
    execFileSync("git", ["add", "--", WORKFLOW, NIGHTLY, WORKFLOW_TEST], { cwd: dir });
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      const kill = async (test: string, given: typeof SOURCE_BREAK) => withoutAt(await codeReview.killRun(storytree, library.name, hit.id, test, dir, { break: given } as never));
      const ci = { file: WORKFLOW, from: "pnpm test", to: "pnpm lint" };
      const nightly = { file: NIGHTLY, from: "0 2", to: "0 3" };
      const ciRed = { hit: hit.id, change: increment, test: WORKFLOW_TEST, file: WORKFLOW, line: 6, red: true, failing: [`${WORKFLOW_TEST}:5:1 ci runs the tests`] };
      const nightlyRed = { hit: hit.id, change: increment, test: WORKFLOW_TEST, file: NIGHTLY, line: 4, red: true, failing: [`${WORKFLOW_TEST}:6:1 nightly runs at two`] };
      const missedRun = { hit: hit.id, change: increment, test: "packages/demo/src/grade.test.mjs", file: WORKFLOW, line: 6, red: false, failing: [] };

      assert.deepEqual(await kill(WORKFLOW_TEST, ci), { ...ciRed, what: "`pnpm test` to `pnpm lint`" });
      assert.deepEqual(await kill(WORKFLOW_TEST, nightly), { ...nightlyRed, what: "`0 2` to `0 3`" });
      assert.deepEqual(await kill("packages/demo/src/grade.test.mjs", ci), { ...missedRun, what: "`pnpm test` to `pnpm lint`" });
      assert.deepEqual(await killRows(storytree, library.name), [ciRed, nightlyRed, missedRun]);
      for (const [file, text] of Object.entries(WORKFLOWS)) assert.equal(readFileSync(join(dir, file), "utf8"), text);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.61 · a kill run plants a named break in a tracked shell script that its test file runs, found in the fallback checkout too: red naming the test that fails planted, saved under the increment, not red for a test file that never runs it, and the checkout's script and mode never changed", { skip: process.platform === "win32" && "platform:posix: the test file runs the script with sh" }, async () => {
  const dir = checkout();
  const bare = mkdtempSync(join(tmpdir(), "qa-kill-bare-"));
  try {
    write(dir, {
      [SCRIPT]: SCRIPT_TEXT,
      [SCRIPT_TEST]: [
        "import assert from \"node:assert/strict\";",
        "import { execFileSync } from \"node:child_process\";",
        "import { test } from \"node:test\";",
        "import { fileURLToPath } from \"node:url\";",
        "test(\"the script greets\", () => { assert.equal(execFileSync(\"sh\", [fileURLToPath(new URL(\"../box/greet.sh\", import.meta.url))], { encoding: \"utf8\" }), \"hello\\n\"); });",
      ].join("\n") + "\n",
    });
    chmodSync(join(dir, SCRIPT), 0o755);
    execFileSync("git", ["add", "--", SCRIPT, SCRIPT_TEST], { cwd: dir });
    const mode = statSync(join(dir, SCRIPT)).mode;
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const given = { file: SCRIPT, from: "echo hello", to: "echo goodbye" };
      const kill = async (test: string, root: string) => withoutAt(await codeReview.killRun(storytree, library.name, increment, test, root, { break: given, fallback: dir } as never));
      const red = { hit: null, change: increment, test: SCRIPT_TEST, file: SCRIPT, line: 2, red: true, failing: [`${SCRIPT_TEST}:5:1 the script greets`] };
      const missedRun = { hit: null, change: increment, test: "packages/demo/src/grade.test.mjs", file: SCRIPT, line: 2, red: false, failing: [] };
      const what = "`echo hello` to `echo goodbye`";

      assert.deepEqual(await kill(SCRIPT_TEST, dir), { ...red, what });
      assert.deepEqual(await kill("packages/demo/src/grade.test.mjs", dir), { ...missedRun, what });
      assert.deepEqual(await kill(SCRIPT_TEST, bare), { ...red, what });
      assert.deepEqual(await killRows(storytree, library.name), [red, missedRun, red]);
      assert.equal(readFileSync(join(dir, SCRIPT), "utf8"), SCRIPT_TEXT);
      assert.equal(statSync(join(dir, SCRIPT)).mode, mode);
    });
  } finally {
    await removeTemp(bare);
    await removeTemp(dir);
  }
});

test("20.61 · a kill run is refused with nothing run and nothing saved, naming the file, for a break in an untracked workflow file or shell script, a shell test file or test-support script, and any other file that is not production code", async () => {
  const dir = checkout();
  try {
    const tracked = [
      "packages/demo/src/greet.test.sh",
      "packages/demo/src/greet.spec.sh",
      "packages/demo/testing/fake.sh",
      "packages/demo/box/greet.sh.orig",
      "packages/demo/config.yml",
      "packages/demo/.github/workflows/ci.yml",
      ".github/dependabot.yml",
      ".github/workflows/ci.yml.bak",
      ".github/workflows/nested/ci.yml",
    ];
    const untracked = [".github/workflows/untracked.yml", ".github/workflows/untracked.yaml", "packages/demo/box/untracked.sh"];
    write(dir, Object.fromEntries([...tracked, ...untracked].map((file) => [file, "echo one\n"])));
    execFileSync("git", ["add", "--", ...tracked], { cwd: dir });
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: true, ms: 1, passing: ["grades"], failing: [] };
      };
      for (const file of [...tracked, ...untracked]) {
        await assert.rejects(codeReview.killRun(storytree, library.name, increment, "packages/demo/src/grade.test.mjs", dir, { run, break: { file, from: "one", to: "two" } } as never), (error: Error) => error.message.includes(file) && /is refused/.test(error.message), file);
      }
      assert.deepEqual(runs, []);
      assert.deepEqual(await savedRuns(storytree, library.name), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.61 · the mutation report of a change to a workflow file, a shell script and production code breaks the production code alone", async () => {
  const dir = checkout();
  try {
    const breakable = "if (n > 100 && strict) run();\n";
    const changed = {
      [WORKFLOW]: breakable,
      [NIGHTLY]: breakable,
      [SCRIPT]: `#!/bin/sh\n${breakable}`,
      "packages/demo/src/grade.mjs": PACKAGE["packages/demo/src/grade.mjs"]!,
    };
    write(dir, changed);
    execFileSync("git", ["add", "--", ...Object.keys(changed)], { cwd: dir });
    const report = await mutationReport(dir, adding(changed), [], { run: everyTestPasses });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual([...new Set([...report.survivors, ...report.notRun].map(({ file }) => file))], ["packages/demo/src/grade.mjs"]);
  } finally {
    await removeTemp(dir);
  }
});
