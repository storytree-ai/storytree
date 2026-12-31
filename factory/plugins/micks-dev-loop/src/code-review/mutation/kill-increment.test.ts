import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { withLibrary } from "../testing/pg.js";
import { killListing } from "./kill.js";
import { briefWithReport, openReviews, sliceChange, worktreeChange } from "../index.js";
import { RED_RUN } from "../review/review.js";
import { sliceReturn } from "../testing/review-fixtures.js";
import { write, PACKAGE, checkout, plan, GRADE, everyTestPasses, survivorHits, hitOn, SOURCE_BREAK, reviewerHit, PINNED, HUGE_TITLE, PINNED_HUGE, SMALL_TITLE, PINNED_SMALL, HUGE_FAILS, pinned, killByVerb, savedRuns, hugeRun, runLines, assertHolds } from "./testing/mutation-fixtures.js";

const PINNED_LOOSE = `test("${HUGE_TITLE}", () => { assert.ok(grade(101, true)); });`;

const SMALL_FAILS = `${PINNED}:5:1 ${SMALL_TITLE}`;
const SMALL_BREAK = { file: GRADE, from: "\"small\"", to: "\"tiny\"" };

function marking(marker: string): Record<string, string> {
  return { [PINNED]: `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\ntest("3.3 · marks its run", () => writeFileSync(${JSON.stringify(marker)}, "ran"));\n` };
}

const SPANNING_BREAK = { file: GRADE, from: "strict) {\n  if (n > 100", to: "strict) {\n  if (n >= 999" };

test("20.56 · `quality kill <increment> <test file> --file --from --to` run before any review answers red naming the failing test and saves the run under the increment with no hit, so the first test brief lists it and reads the new test red, and its take raises no red-run hit", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      assert.ok(text.includes(`red, failing ${HUGE_FAILS}`), text);
      assert.ok(text.includes(increment) && text.includes(`${GRADE}:2`), text);
      assert.doesNotMatch(text, /not red/);
      assert.deepEqual(await savedRuns(storytree, library.name), [hugeRun(increment)]);
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);

      const reviews = await openReviews(storytree);
      const testChange = sliceChange(increment, "test");
      const first = await reviews.brief(library, testChange, worktreeChange(dir));
      assert.equal(first.iteration, 1);
      assert.deepEqual(first.reds?.filter(({ file }) => file === PINNED), [{ file: PINNED, line: 4, test: HUGE_TITLE, red: true }]);
      const briefed = await briefWithReport(storytree, first, dir, { run: everyTestPasses });
      const [line, ...more] = runLines(briefed.text, increment).filter((one) => one.includes(PINNED));
      assert.ok(line !== undefined && more.length === 0, briefed.text);
      assert.ok(line.includes(`red: ${HUGE_FAILS}`), line);
      assert.doesNotMatch(line, /not red/);
      const taken = await reviews.take(library.name, testChange, sliceReturn(first));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.56 · runs saved before any review are listed naming the increment and, on one line each even when the break's text spans lines, the break's from and to text and the broken file and line, the latest of each break and test file: two breaks of one test file are both listed and both their new tests read red, the same break against another test file is listed beside them, and a later run of one break and test file replaces its line", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const kill = (test: string, given: typeof SOURCE_BREAK) => killByVerb(dir, library, storytree, { hit: increment, test, checkout: dir, ...given });

      await kill(PINNED, SOURCE_BREAK);
      await kill(PINNED, SMALL_BREAK);
      const two = await killListing(storytree, library.name, increment);
      assert.deepEqual([HUGE_FAILS, SMALL_FAILS].map((failing) => runLines(two, increment).filter((line) => line.includes(`red: ${failing}`)).length), [1, 1], two);
      assert.equal(runLines(two, increment).length, 2, two);
      for (const [failing, broken, line] of [[HUGE_FAILS, SOURCE_BREAK, 2], [SMALL_FAILS, SMALL_BREAK, 4]] as const) {
        const listed = runLines(two, increment).find((one) => one.includes(`red: ${failing}`));
        assertHolds(listed, [broken.from, broken.to], two);
        assertHolds(listed, [`${GRADE}:${line}`], two);
      }
      const brief = await (await openReviews(storytree)).brief(library, sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(brief.reds?.filter(({ file }) => file === PINNED), [
        { file: PINNED, line: 4, test: HUGE_TITLE, red: true },
        { file: PINNED, line: 5, test: SMALL_TITLE, red: true },
      ]);

      await kill("packages/demo/src/grade.test.mjs", SOURCE_BREAK);
      write(dir, pinned(PINNED_LOOSE, PINNED_SMALL));
      await kill(PINNED, SOURCE_BREAK);
      const after = await killListing(storytree, library.name, increment);
      const lines = runLines(after, increment);
      assert.equal(lines.length, 3, after);
      assert.equal(lines.filter((line) => line.includes(PINNED) && line.includes("not red")).length, 1, after);
      assert.equal(lines.filter((line) => line.includes("packages/demo/src/grade.test.mjs") && line.includes("not red")).length, 1, after);
      assert.equal(lines.filter((line) => line.includes(`red: ${SMALL_FAILS}`)).length, 1, after);
      assert.equal(lines.filter((line) => line.includes(HUGE_FAILS)).length, 0, after);

      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      await kill(PINNED, SPANNING_BREAK);
      const spanning = await killListing(storytree, library.name, increment);
      assert.equal(spanning?.split("\n").length, 5, spanning);
      const spanned = runLines(spanning, increment).find((one) => one.includes("n >= 999"));
      assertHolds(spanned, ["strict) {", "if (n > 100", "strict) {", "if (n >= 999"], spanning);
      assertHolds(spanned, [`${GRADE}:1`], spanning);
      assertHolds(spanned, [`red: ${HUGE_FAILS}`], spanning);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.56 · `quality kill <increment>` run with no --checkout plants the break in the worktree on the branch the door's claims hand it for that increment, and leaves that worktree's file as it was", async () => {
  const factory = checkout();
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const worktree = join(factory, "..", `${increment}-claimed-wt`);
      const branch = "kill-the-increment-claimed";
      execFileSync("git", ["worktree", "add", "-q", "-b", branch, worktree], { cwd: factory });
      try {
        write(worktree, pinned(PINNED_HUGE));
        process.env.STORYTREE_FACTORY = factory;
        const text = await killByVerb(factory, library, storytree, { hit: increment, test: PINNED, ...SOURCE_BREAK }, async () => [{ increment, branch }]);
        assert.ok(text.includes(`red, failing ${HUGE_FAILS}`), text);
        assert.deepEqual(await savedRuns(storytree, library.name), [hugeRun(increment)]);
        assert.equal(readFileSync(join(worktree, GRADE), "utf8"), PACKAGE[GRADE]);
      } finally {
        execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: factory });
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(factory);
  }
});

test("20.56 · `quality kill <increment>` run with no --checkout, from a root lacking the broken file, plants the break in the factory's worktree on a branch carrying the increment's id, and leaves that worktree's file as it was", async () => {
  const factory = checkout();
  const project = mkdtempSync(join(tmpdir(), "qa-kill-project-"));
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    writeFileSync(join(project, "README.md"), "a project checkout with none of the change\n");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const worktree = join(factory, "..", `${increment}-wt`);
      execFileSync("git", ["worktree", "add", "-q", "-b", `claude/increment-${increment.replace(/^increment_/, "")}-kill`, worktree], { cwd: factory });
      try {
        write(worktree, pinned(PINNED_HUGE));
        process.env.STORYTREE_FACTORY = factory;
        const text = await killByVerb(project, library, storytree, { hit: increment, test: PINNED, ...SOURCE_BREAK }, async () => []);
        assert.ok(text.includes(`red, failing ${HUGE_FAILS}`), text);
        assert.deepEqual(await savedRuns(storytree, library.name), [hugeRun(increment)]);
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

test("20.63 · `quality kill` given no --checkout, of an increment or a hit, is refused with no test run and nothing saved while the claim's checkout holds the test file as on main and another worktree holds its change, naming the claim's checkout, the test file and --checkout; given --checkout either one runs, and with no --checkout an uncommitted, a committed or an untracked change of the test file in the claim's checkout runs, a committed one also when its path is given starting ./", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  try {
    write(dir, marking(marker));
    git(dir, "add", "--", PINNED);
    git(dir, "commit", "-qm", "the test file as main holds it");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(dir, { "README.md": "the claim's branch changes another file\n" });
    git(dir, "commit", "-qm", "another file", "--", "README.md");
    const branch = git(dir, "symbolic-ref", "--short", "HEAD").trim();
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const hit = await reviewerHit(storytree, library.name, increment, 1);
      const worktree = join(dir, "..", `${increment}-tests-wt`);
      git(dir, "worktree", "add", "-q", "-b", "scratch/tests", worktree);
      try {
        write(worktree, pinned(PINNED_HUGE));
        git(worktree, "commit", "-qm", "the change's tests", "--", PINNED);
        const kill = (of: string, named: { checkout?: string; test?: string } = {}) => killByVerb(dir, library, storytree, { hit: of, test: PINNED, ...named, ...SOURCE_BREAK }, async () => [{ increment, branch }]);

        for (const of of [increment, String(hit.id)]) {
          await assert.rejects(kill(of), (error: Error) => [dir, PINNED, "--checkout"].every((part) => error.message.includes(part)), `the kill of ${of} with no --checkout`);
        }
        assert.equal(existsSync(marker), false, "a test was run");
        assert.deepEqual(await savedRuns(storytree, library.name), []);

        const red = hugeRun(increment);
        const notRed = { ...red, red: false, failing: [] };
        await kill(increment, { checkout: worktree });
        assert.deepEqual(await savedRuns(storytree, library.name), [red]);
        await kill(increment, { checkout: dir });
        assert.equal(existsSync(marker), true, "the unchanged test file runs once its checkout is named");
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed]);

        write(dir, pinned(PINNED_HUGE));
        await kill(increment);
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed, red]);
        git(dir, "commit", "-qm", "the change's tests", "--", PINNED);
        await kill(increment);
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed, red, red]);

        const added = "packages/demo/src/added.test.mjs";
        write(dir, { [added]: pinned(PINNED_HUGE)[PINNED]! });
        await kill(increment, { test: added });
        assert.deepEqual(await savedRuns(storytree, library.name), [red, notRed, red, red, { ...red, test: added, failing: [`${added}:4:1 ${HUGE_TITLE}`] }]);
        assert.ok((await kill(increment, { test: `./${PINNED}` })).includes(`: red, failing ${HUGE_FAILS}`), "the committed change of the test file given as ./ runs red");
      } finally {
        git(dir, "worktree", "remove", "--force", worktree);
      }
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.63 · `quality kill` given no --checkout, of an increment with a named break or of a survivor hit with none, while the claim's checkout holds the test file as on main and lacks the text the break needs, is refused naming the claim's checkout, the test file and --checkout, with no test run and nothing saved", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  try {
    write(dir, marking(marker));
    git(dir, "add", "--", PINNED);
    git(dir, "commit", "-qm", "the test file as main holds it");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(dir, { "README.md": "the claim's branch changes another file\n" });
    git(dir, "commit", "-qm", "another file", "--", "README.md");
    const branch = git(dir, "symbolic-ref", "--short", "HEAD").trim();
    await withLibrary(async (library, storytree) => {
      const worktree = `${dir}-tests-wt`;
      git(dir, "worktree", "add", "-q", "-b", "scratch/tests", worktree);
      try {
        write(worktree, { ...pinned(PINNED_HUGE), [GRADE]: PACKAGE[GRADE]!.replace("n > 100 && strict", "n > 50 && strict") });
        git(worktree, "commit", "-qm", "the change and its tests", "--", PINNED, GRADE);
        const { increment, hits } = await survivorHits(library, storytree, worktree);
        const survivor = hitOn(hits, GRADE, 2);
        const claims = async () => [{ increment, branch }];
        const answer = (args: Record<string, string>) => killByVerb(dir, library, storytree, args, claims).then((text) => `ran: ${text}`, (error: Error) => error.message);

        const answers = [
          await answer({ hit: increment, test: PINNED, file: GRADE, from: "n > 50 && strict", to: "n > 1000 && strict" }),
          await answer({ hit: String(survivor.id), test: PINNED }),
        ];

        assert.deepEqual(answers.filter((said) => ![dir, PINNED, "--checkout"].every((part) => said.includes(part))), [], "answers not naming the claim's checkout, the test file and --checkout");
        assert.equal(existsSync(marker), false, "a test was run");
        assert.deepEqual(await savedRuns(storytree, library.name), []);
      } finally {
        git(dir, "worktree", "remove", "--force", worktree);
      }
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.63 · `quality kill` given no --checkout runs a committed test file of the change whose path holds a space, answering red and saving the same run as with --checkout", async () => {
  const dir = checkout();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const spaced = "packages/demo/src/pinned huge.test.mjs";
  try {
    write(dir, { [spaced]: pinned(PINNED_HUGE)[PINNED]! });
    git("add", "--", spaced);
    git("commit", "-qm", "the change's tests");
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const kill = (named: { checkout?: string } = {}) => killByVerb(dir, library, storytree, { hit: increment, test: spaced, ...named, ...SOURCE_BREAK });
      const failing = `${spaced}:4:1 ${HUGE_TITLE}`;
      const red = { ...hugeRun(increment), test: spaced, failing: [failing] };

      await kill({ checkout: dir });
      assert.deepEqual(await savedRuns(storytree, library.name), [red]);
      const text = await kill();

      assert.ok(text.includes(`: red, failing ${failing}`), text);
      assert.deepEqual(await savedRuns(storytree, library.name), [red, red]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.56 · an increment given with no break is refused, naming --file, --from and --to, with no test run and no kill run saved", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, marking(marker));
      const given = { hit: increment, test: PINNED, checkout: dir };
      await assert.rejects(killByVerb(dir, library, storytree, given), (error: Error) => error.message.includes(increment) && ["--file", "--from", "--to"].every((option) => error.message.includes(option)));
      assert.equal(existsSync(marker), false, "a test was run");
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      await killByVerb(dir, library, storytree, { ...given, ...SOURCE_BREAK });
      assert.equal(existsSync(marker), true, "the same test file runs once the break is given");
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});

test("20.56 · an id the library holds no increment for, one of no record or of a story, is refused with its break given, with no test run and no kill run saved", async () => {
  const dir = checkout();
  const outside = mkdtempSync(join(tmpdir(), "qa-kill-marker-"));
  const marker = join(outside, "ran");
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const story = (await library.addStory({ title: "Not an increment" })).id;
      write(dir, marking(marker));
      const kill = (id: string) => killByVerb(dir, library, storytree, { hit: id, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      const unknown = "increment_000000000000";
      await assert.rejects(kill(unknown), (error: Error) => error.message.includes(unknown) && /no (such )?increment/i.test(error.message));
      await assert.rejects(kill(story), (error: Error) => error.message.includes(story));
      assert.equal(existsSync(marker), false, "a test was run");
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      await kill(increment);
      assert.equal(existsSync(marker), true, "the same test file and break run for an increment the library holds");
    });
  } finally {
    await removeTemp(outside);
    await removeTemp(dir);
  }
});
