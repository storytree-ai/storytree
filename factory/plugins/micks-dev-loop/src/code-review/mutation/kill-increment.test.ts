import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { removeTemp } from "@storytree/test-waits";

import type { Library } from "@storytree/library";
import { commandInput } from "@storytree/library/command-input";
import type { DoorWords } from "@storytree/library/verbs";

import "../testing/no-host-factory.js";

import { withLibrary } from "../testing/pg.js";
import { killListing } from "./kill.js";
import { briefWithReport, openLedger, openReviews, runTests, sliceChange, worktreeChange, type TestRun } from "../index.js";
import * as codeReview from "../index.js";
import type { KillRun } from "../index.js";
import { RED_RUN } from "../review/review.js";
import { sliceReturn } from "../testing/review-fixtures.js";
import { write, PACKAGE, checkout, plan, GRADE, STRICT_TEST, STRICT_FAILS, STRICT, everyTestPasses, survivorHits, hitOn, withoutAt, SOURCE_BREAK, reviewerHit, killVerb, savedRuns } from "./testing/mutation-fixtures.js";

const PINNED = "packages/demo/src/pinned.test.mjs";
const HUGE_TITLE = "3.1 · a strict 101 is huge";
const PINNED_HUGE = `test("${HUGE_TITLE}", () => { assert.equal(grade(101, true), "huge"); });`;
const PINNED_LOOSE = `test("${HUGE_TITLE}", () => { assert.ok(grade(101, true)); });`;
const SMALL_TITLE = "3.2 · 5 is small";
const PINNED_SMALL = `test("${SMALL_TITLE}", () => { assert.equal(grade(5), "small"); });`;
const HUGE_FAILS = `${PINNED}:4:1 ${HUGE_TITLE}`;
const SMALL_FAILS = `${PINNED}:5:1 ${SMALL_TITLE}`;
const SMALL_BREAK = { file: GRADE, from: "\"small\"", to: "\"tiny\"" };

function pinned(...tests: string[]): Record<string, string> {
  return { [PINNED]: ["import assert from \"node:assert/strict\";", "import { test } from \"node:test\";", "import { grade } from \"./grade.mjs\";", ...tests].join("\n") + "\n" };
}

function marking(marker: string): Record<string, string> {
  return { [PINNED]: `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\ntest("3.3 · marks its run", () => writeFileSync(${JSON.stringify(marker)}, "ran"));\n` };
}

async function killByVerb(folder: string, library: Library, storytree: Parameters<typeof openReviews>[0], args: Record<string, string>, claims?: () => Promise<{ increment: string; branch: string }[]>): Promise<string> {
  const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
  const context = { folder, library, project: library.name, session: "person:test", server: storytree, ...(claims === undefined ? {} : { claims }) } as never;
  return (await killVerb().act(args as never, context, words)).text;
}

const hugeRun = (increment: string) => ({ hit: null, change: increment, test: PINNED, red: true, failing: [HUGE_FAILS], file: GRADE, line: 2 });

const runLines = (text: string | undefined, increment: string): string[] => (text ?? "").split("\n").filter((line) => line.includes(increment) && line.includes(".test.mjs"));

const SPANNING_BREAK = { file: GRADE, from: "strict) {\n  if (n > 100", to: "strict) {\n  if (n >= 999" };

function assertHolds(line: string | undefined, parts: readonly string[], listing: string | undefined): void {
  let from = 0;
  for (const part of parts) {
    const at = line?.indexOf(part, from) ?? -1;
    assert.ok(at !== -1, `no ${JSON.stringify(part)} in order on the line ${JSON.stringify(line)} of\n${listing}`);
    from = at + part.length;
  }
}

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

async function savedMessages(storytree: Parameters<typeof openReviews>[0], project: string): Promise<{ failing: string[]; messages: Record<string, string> }[]> {
  await openLedger(storytree);
  return (await (await storytree.ownDatabase(codeReview.LEDGER_DATABASE)).query<{ failing: string[]; messages: Record<string, string> }>("SELECT failing, messages FROM quality_kills WHERE project = $1 ORDER BY id", [project])).rows;
}

function assertBeside(text: string | undefined, name: string, message: string, others: readonly string[]): void {
  const line = text?.split("\n").find((one) => one.includes(name)) ?? "";
  const after = line.slice(line.indexOf(name) + name.length);
  const at = line.includes(name) ? after.indexOf(message) : -1;
  assert.ok(at !== -1 && others.every((other) => !after.slice(0, at).includes(other)), `${JSON.stringify(message)} is not beside ${JSON.stringify(name)} on its line of\n${text}`);
}

async function briefedKillLine(library: Library, storytree: Parameters<typeof openReviews>[0], dir: string, increment: string): Promise<string> {
  const brief = await (await openReviews(storytree)).brief(library, sliceChange(increment, "test"), worktreeChange(dir));
  const briefed = await briefWithReport(storytree, brief, dir, { run: everyTestPasses });
  const [line, ...more] = runLines(briefed.text, increment).filter((one) => one.includes(PINNED));
  assert.ok(line !== undefined && more.length === 0, briefed.text);
  return line;
}

const HUGE_AGAIN_TITLE = `${HUGE_TITLE}, said again`;

function typedKill(words: readonly string[], flags: Record<string, string>): Record<string, unknown> {
  return commandInput(killVerb(), { word: (index) => words[index], flag: (name) => flags[name], flags: () => [], has: (name) => name in flags, names: () => Object.keys(flags) });
}

test("20.70 · `quality kill <increment> <test file> --name <title>` runs only the test of that title, once with nothing broken and once with the break planted, and answers red naming it alone though a test of a longer title would fail planted too, saved as that run", async () => {
  const dir = checkout();
  const ran = mkdtempSync(join(tmpdir(), "qa-kill-ran-"));
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const marked = (marker: string, said: string): string => `appendFileSync(${JSON.stringify(join(ran, marker))}, ${said} + "\\n");`;
      write(dir, pinned(
        "import { appendFileSync } from \"node:fs\";",
        `test("${HUGE_TITLE}", () => { ${marked("named", "grade(101, true)")} assert.equal(grade(101, true), "huge"); });`,
        `test("${HUGE_AGAIN_TITLE}", () => { ${marked("other", "\"ran\"")} assert.equal(grade(101, true), "huge"); });`,
        PINNED_SMALL,
      ));
      const named = `${PINNED}:5:1 ${HUGE_TITLE}`;

      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const given = typedKill([increment, PINNED], { checkout: dir, name: HUGE_TITLE, ...SOURCE_BREAK });
      const { text } = await killVerb().act(given as never, context, words);
      assert.ok(text.includes(`red, failing ${named}`), text);
      assert.ok(!text.includes(HUGE_AGAIN_TITLE), text);
      assert.doesNotMatch(text, /not red/);
      assert.deepEqual(await savedRuns(storytree, library.name), [{ ...hugeRun(increment), failing: [named] }]);
      assert.equal(readFileSync(join(ran, "named"), "utf8"), "huge\nbig\n");
      assert.equal(existsSync(join(ran, "other")), false, "a test the run did not name was run");
      assert.equal(readFileSync(join(dir, GRADE), "utf8"), PACKAGE[GRADE]);
    });
  } finally {
    await removeTemp(ran);
    await removeTemp(dir);
  }
});

test("20.70 · a kill run naming a test that still passes planted is not red though another test of the file fails, is saved naming that test beside the break, and replaces neither the line nor the red evidence of an earlier run naming another test", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const kill = async (name: string) => withoutAt(await codeReview.killRun(storytree, library.name, increment, PINNED, dir, { break: SOURCE_BREAK, name } as never));

      const huge = await kill(HUGE_TITLE);
      assert.deepEqual({ red: huge.red, failing: huge.failing }, { red: true, failing: [HUGE_FAILS] });
      const small = await kill(SMALL_TITLE);
      assert.deepEqual({ red: small.red, failing: small.failing }, { red: false, failing: [] });
      const listing = await killListing(storytree, library.name, increment);
      const lines = runLines(listing, increment);
      assert.equal(lines.length, 2, listing);
      assert.equal(lines.filter((line) => line.includes(`red: ${HUGE_FAILS}`)).length, 1, listing);
      const passed = lines.find((line) => line.includes("not red"));
      assert.ok(passed?.includes(SMALL_TITLE), listing);
      assertHolds(passed, [SOURCE_BREAK.from, SOURCE_BREAK.to], listing);
      const brief = await (await openReviews(storytree)).brief(library, sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(brief.reds?.filter(({ file }) => file === PINNED), [
        { file: PINNED, line: 4, test: HUGE_TITLE, red: true },
        { file: PINNED, line: 5, test: SMALL_TITLE, red: false },
      ]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.70 · `quality kill <increment> <test file> --name <title>` of a test that still passes planted, while another test of the file would fail, answers not red saying the named test still passes", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree } as never;
      const given = typedKill([increment, PINNED], { checkout: dir, name: SMALL_TITLE, ...SOURCE_BREAK });

      const { text } = await killVerb().act(given as never, context, words);
      assert.ok(text.includes(`with ${PINNED}: not red: the named test still passes with the break planted.`), text);
      assert.ok(text.includes(SMALL_TITLE) && !text.includes(HUGE_TITLE), text);
      assert.deepEqual(await savedRuns(storytree, library.name), [{ hit: null, change: increment, test: PINNED, red: false, failing: [], file: GRADE, line: 2 }]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.70 · a hit's kill run naming a second test of the file keeps the line of its earlier red run naming another, and its not-red line names its own test", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, iteration } = await survivorHits(library, storytree, dir);
      const hit = await reviewerHit(storytree, library.name, increment, iteration);
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL));
      const kill = async (name: string) => (await codeReview.killRun(storytree, library.name, hit.id, PINNED, dir, { break: SOURCE_BREAK, name } as never)).red;

      assert.deepEqual([await kill(HUGE_TITLE), await kill(SMALL_TITLE)], [true, false]);
      const listing = await killListing(storytree, library.name, increment);
      const lines = (listing ?? "").split("\n").filter((line) => line.includes(`hit ${hit.id} `));
      assert.equal(lines.filter((line) => line.includes(`red: ${HUGE_FAILS}`)).length, 1, listing);
      const passed = lines.filter((line) => line.includes("not red"));
      assert.equal(passed.length, 1, listing);
      assert.ok(passed[0]!.includes(SMALL_TITLE), listing);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.70 · a --name that no top-level test passing with nothing broken carries, one no test has, one only a nested test has or one whose test or group fails unbroken though a test under it passes, is refused naming it, with nothing planted and nothing saved", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const nested = "3.6 · nested in a group";
      const red = "3.7 · fails with nothing broken";
      const redSteps = "3.8 · fails though its steps pass";
      const redGroup = "3.9 · a group with one test red";
      write(dir, pinned(
        "import { describe } from \"node:test\";",
        PINNED_HUGE,
        `describe("a group", () => { test("${nested}", () => { assert.equal(grade(101, true), "huge"); }); });`,
        `test("${red}", () => { assert.equal(grade(5), "huge"); });`,
        `test("${redSteps}", async (t) => { await t.test("a step", () => {}); await t.test("${redSteps}", () => {}); assert.equal(grade(5), "huge"); });`,
        `describe("${redGroup}", () => { test("holds", () => { assert.equal(grade(101, true), "huge"); }); test("breaks", () => { assert.equal(grade(5), "huge"); }); });`,
      ));
      const planted: boolean[] = [];
      const run: TestRun = (root, tests, limitMs, env, options) => {
        planted.push(readFileSync(join(root, GRADE), "utf8") !== PACKAGE[GRADE]);
        return runTests(root, tests, limitMs, env, options);
      };

      for (const name of ["3.5 · a title no test carries", nested, red, redSteps, redGroup]) {
        await assert.rejects(codeReview.killRun(storytree, library.name, increment, PINNED, dir, { run, break: SOURCE_BREAK, name } as never), (error: Error) => error.message.includes(name), name);
      }
      assert.deepEqual(planted.filter(Boolean), []);
      assert.deepEqual(await savedRuns(storytree, library.name), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

const SMALL_PASSES = `${STRICT_TEST}:5:1 grades 5 small`;
const STATED_LIMIT = /\b(?:9[ -]?min|540 ?s(?:ec(?:ond)?s?)?\b|540[,_ ]?000 ?ms)/;

function reported(passing: readonly string[], more: { timedOut?: true; failing?: readonly string[] } = {}): Awaited<ReturnType<TestRun>> {
  const failing = [...(more.failing ?? [])];
  const tops = Object.fromEntries([...passing, ...failing].map((name) => [name, name.replace(/^\S+ /, "")]));
  return { passed: more.timedOut !== true && failing.length === 0, ms: more.timedOut === true ? 541_817 : 1, ...(more.timedOut === true ? { timedOut: true } : {}), passing: [...passing], failing, tops };
}

function twoRuns(unbroken: Awaited<ReturnType<TestRun>>, broken: Awaited<ReturnType<TestRun>>): TestRun {
  return async (root) => readFileSync(join(root, GRADE), "utf8") === PACKAGE[GRADE] ? unbroken : broken;
}

async function assertUnfinished(running: Promise<KillRun>, parts: readonly string[], label: string): Promise<void> {
  await assert.rejects(running, (error: Error) => {
    assert.match(error.message, /did not finish/, label);
    assert.match(error.message, STATED_LIMIT, label);
    assert.doesNotMatch(error.message, /not red/, label);
    for (const part of parts) assert.ok(error.message.includes(part), `${label}: no ${part} in ${error.message}`);
    return true;
  }, label);
}

test("20.71 · with no --name, a kill run whose unbroken run meets its limit is refused as not finished, naming the test file, the limit and --name with nothing saved, when nothing that passed fails planted, and is red when a test that passed does", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, STRICT);
      const kill = (unbroken: Awaited<ReturnType<TestRun>>, broken: Awaited<ReturnType<TestRun>>) => codeReview.killRun(storytree, library.name, increment, STRICT_TEST, dir, { run: twoRuns(unbroken, broken), break: SOURCE_BREAK } as never);
      const cut = reported([STRICT_FAILS], { timedOut: true });
      const none = reported([], { timedOut: true });
      const cases = {
        "the tests that passed still pass planted": [cut, reported([STRICT_FAILS, SMALL_PASSES])],
        "the planted run met its limit too": [cut, cut],
        "no test passed before the limit": [none, none],
      } as const;

      for (const [label, [unbroken, broken]] of Object.entries(cases)) await assertUnfinished(kill(unbroken, broken), [STRICT_TEST, "--name"], label);
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      const killed = await kill(reported([STRICT_FAILS, SMALL_PASSES], { timedOut: true }), reported([SMALL_PASSES], { failing: [STRICT_FAILS] }));
      assert.deepEqual({ red: killed.red, failing: killed.failing }, { red: true, failing: [STRICT_FAILS] });
      assert.deepEqual(await savedRuns(storytree, library.name), [{ hit: null, change: increment, test: STRICT_TEST, red: true, failing: [STRICT_FAILS], file: GRADE, line: 2 }]);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.71 · with --name, a kill run whose unbroken run meets its limit before the named test has passed is refused as not finished, naming the test file and the limit with nothing saved, and is red when the named test passed before the limit and fails planted", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      write(dir, STRICT);
      const kill = (name: string, unbroken: Awaited<ReturnType<TestRun>>, broken: Awaited<ReturnType<TestRun>>) => codeReview.killRun(storytree, library.name, increment, STRICT_TEST, dir, { run: twoRuns(unbroken, broken), break: SOURCE_BREAK, name } as never);
      const cut = reported([STRICT_FAILS], { timedOut: true });
      const none = reported([], { timedOut: true });

      await assertUnfinished(kill("grades 5 small", cut, reported([STRICT_FAILS])), [STRICT_TEST], "another test had passed");
      await assertUnfinished(kill("grades 5 small", none, none), [STRICT_TEST], "no test had passed");
      assert.deepEqual(await savedRuns(storytree, library.name), []);

      const killed = await kill("grades a strict 101 huge", cut, reported([], { failing: [STRICT_FAILS] }));
      assert.deepEqual({ red: killed.red, failing: killed.failing }, { red: true, failing: [STRICT_FAILS] });
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · `quality kill` of a named break answers with, saves and lists in the next test brief, beside each failing test's name and on one line, the message that test's assertion or thrown error gave with its values, the failing names as before, and no message of a test already failing with nothing broken", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const thrownTitle = "3.4 · a strict 101 names its grade";
      const thrown = `test("${thrownTitle}", () => { const got = grade(101, true); if (got !== "huge") throw new Error("graded " + got + " for a strict 101,\\n\\n\\twhere every number over the strict cut-off of one hundred is graded huge and never given a lower grade\\n"); });`;
      const already = "test(\"3.5 · fails before any break\", () => { assert.fail(\"red before any break\"); });";
      const bareTitle = "3.8 · a strict 101 throws plain words";
      const bare = `test("${bareTitle}", () => { const got = grade(101, true); if (got !== "huge") throw "a strict 101 threw no Error, only the words for " + got; });`;
      write(dir, pinned(PINNED_HUGE, PINNED_SMALL, thrown, already, bare));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const thrownFails = `${PINNED}:6:1 ${thrownTitle}`;
      const bareFails = `${PINNED}:8:1 ${bareTitle}`;
      const uttered = "a strict 101 threw no Error, only the words for big";
      const asserted = "Expected values to be strictly equal: 'big' !== 'huge'";
      const said = "graded big for a strict 101, where every number over the strict cut-off of one hundred is graded huge and never given a lower grade";

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      assertBeside(text, HUGE_FAILS, asserted, [thrownFails]);
      assertBeside(text, thrownFails, said, [HUGE_FAILS]);
      assertBeside(text, bareFails, uttered, [HUGE_FAILS, thrownFails]);
      assert.doesNotMatch(text, /red before any break/);

      assert.deepEqual(await savedMessages(storytree, library.name), [{ failing: [HUGE_FAILS, thrownFails, bareFails], messages: { [HUGE_FAILS]: asserted, [thrownFails]: said, [bareFails]: uttered } }]);

      const line = await briefedKillLine(library, storytree, dir, increment);
      assertBeside(line, HUGE_FAILS, asserted, [thrownFails]);
      assertBeside(line, thrownFails, said, [HUGE_FAILS]);
      assertBeside(line, bareFails, uttered, [HUGE_FAILS, thrownFails]);
      assert.doesNotMatch(line, /red before any break/);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · a long message is cut between whole emoji, its start kept and a NUL character in it folded to a space, in the answer, the saved row and the next test brief's listing, and a test failing with an error giving no message is listed by name alone", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const longTitle = "3.6 · a strict 101 says much";
      const shiftedTitle = "3.6 · a strict 101 says much, one along";
      const quietTitle = "3.7 · a strict 101 says nothing";
      const saying = (title: string, lead: number) => `test("${title}", () => { const got = grade(101, true); if (got !== "huge") throw new Error("graded\\u0000" + got + "\\n" + "y".repeat(${lead}) + "\\u{1F600}".repeat(10000)); });`;
      const quiet = `test("${quietTitle}", () => { if (grade(101, true) !== "huge") throw new Error(); });`;
      write(dir, pinned(saying(longTitle, 100), saying(shiftedTitle, 101), quiet));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const longFails = `${PINNED}:4:1 ${longTitle}`;
      const shiftedFails = `${PINNED}:5:1 ${shiftedTitle}`;
      const quietFails = `${PINNED}:6:1 ${quietTitle}`;

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      const [saved, ...more] = await savedMessages(storytree, library.name);
      assert.ok(saved !== undefined && more.length === 0, text);
      assert.deepEqual(saved.failing, [longFails, shiftedFails, quietFails], text);
      assert.deepEqual(Object.keys(saved.messages).sort(), [longFails, shiftedFails].sort(), text);
      assert.match(saved.messages[longFails]!, /^graded big y{100}\u{1F600}+$/u);
      assert.match(saved.messages[shiftedFails]!, /^graded big y{101}\u{1F600}+$/u);
      const cut = saved.messages[longFails]!;
      assert.ok(cut.startsWith(`graded big ${"y".repeat(100)}`), cut.slice(0, 200));
      assert.ok(cut.length < 2000, `the saved message is ${cut.length} characters long`);
      assertBeside(text, longFails, cut, [quietFails]);
      assert.ok(text.length < 4000, `the answer is ${text.length} characters long`);
      assert.ok(text.includes(`${quietFails}. Saved with the increment`), text);

      const line = await briefedKillLine(library, storytree, dir, increment);
      assertBeside(line, longFails, cut, [quietFails]);
      assert.ok(line.length < 4000, `the listed line is ${line.length} characters long`);
      assert.ok(line.endsWith(quietFails), line);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · a message holding half of a surrogate pair, first or second, still saves its run: the message is saved as well-formed text with its words and a whole emoji kept, and shown in the answer and the next test brief's listing", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const halvedTitle = "3.9 · a strict 101 splits an emoji";
      const halved = `test("${halvedTitle}", () => { const got = grade(101, true), face = "\\u{1F600}"; if (got !== "huge") throw new Error("graded " + got + ": " + face.slice(0, 1) + " then " + face.slice(1) + " then " + face); });`;
      write(dir, pinned(halved));
      execFileSync("git", ["add", "--", PINNED], { cwd: dir });
      const halvedFails = `${PINNED}:4:1 ${halvedTitle}`;

      const text = await killByVerb(dir, library, storytree, { hit: increment, test: PINNED, checkout: dir, ...SOURCE_BREAK });
      const [saved, ...more] = await savedMessages(storytree, library.name);
      assert.ok(saved !== undefined && more.length === 0, text);
      assert.deepEqual(saved.failing, [halvedFails], text);
      const kept = saved.messages[halvedFails]!;
      assert.match(kept, /^graded big: (\uFFFD )?then (\uFFFD )?then \u{1F600}$/u);
      assertBeside(text, halvedFails, kept, []);

      const line = await briefedKillLine(library, storytree, dir, increment);
      assertBeside(line, halvedFails, kept, []);
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.62 · a ledger kept before messages were gives its saved run none and lists it by its failing test's name alone", async () => {
  const database = `t-${randomBytes(4).toString("hex")}`;
  try {
    await withLibrary(async (library, storytree) => {
      const before = await storytree.ownDatabase(database);
      await before.query("CREATE TABLE quality_kills (id bigserial PRIMARY KEY, project text NOT NULL, hit bigint, change text NOT NULL, test text NOT NULL, red boolean NOT NULL, failing jsonb NOT NULL, file text NOT NULL, line integer NOT NULL, what text NOT NULL, at timestamptz NOT NULL DEFAULT now())");
      const increment = await plan(library);
      await before.query(
        "INSERT INTO quality_kills (project, change, test, red, failing, file, line, what) VALUES ($1, $2, $3, true, $4, $5, 2, 'a break')",
        [library.name, increment, PINNED, JSON.stringify([HUGE_FAILS]), GRADE],
      );

      const kept = { ownDatabase: ((_name, options) => storytree.ownDatabase(database, options)) as typeof storytree.ownDatabase };
      const listing = await killListing(kept, library.name, increment);
      assert.deepEqual(listing?.split("\n").slice(1), [`  ${increment}  ${PINNED}  a break at ${GRADE}:2  red: ${HUGE_FAILS}`], listing);
      assert.deepEqual((await before.query("SELECT messages FROM quality_kills")).rows, [{ messages: {} }]);
    });
  } finally {
    await dropTestDatabases([database]);
  }
});
