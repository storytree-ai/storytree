import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { DoorWords } from "@storytree/library/verbs";

import "../testing/no-host-factory.js";

import { withLibrary } from "../testing/pg.js";
import { killListing } from "./kill.js";
import { mutationReport, openReviews, type TestRun } from "../index.js";
import * as codeReview from "../index.js";
import { adding, write, PACKAGE, checkout, plan, GRADE, STRICT_TEST, STRICT_FAILS, STRICT, everyTestPasses, survivorHits, hitOn, withoutAt, SOURCE_BREAK, reviewerHit, killVerb, savedRuns } from "./testing/mutation-fixtures.js";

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

test("20.61 · a kill run is refused with nothing run and nothing saved, naming the file, for a break in an untracked workflow file or shell script, a shell test file or test-support script, a JavaScript or TypeScript suite file, fixture or tests/ helper, and any other file that is not production code", async () => {
  const dir = checkout();
  try {
    const tracked = [
      "packages/demo/src/greet.test.sh",
      "packages/demo/src/greet.spec.sh",
      "packages/demo/testing/fake.sh",
      "packages/demo/src/store/behaviour-suite-writes.ts",
      "packages/demo/fixtures/rows.ts",
      "packages/demo/tests/helper.mjs",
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

test("20.77 · `quality kill` given a *.browser.test.ts file is refused, saying browser tests run on Playwright's runner, which it does not start, with nothing run and nothing saved, for a survivor's hit and a break it is given", async () => {
  const dir = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const { increment, hits } = await survivorHits(library, storytree, dir);
      const browser = "packages/demo/src/grade.browser.test.ts";
      write(dir, { [browser]: "import { test } from \"@playwright/test\";\ntest(\"4.1 · grades\", () => {});\n" });
      const runs: string[] = [];
      const run: TestRun = async (root) => {
        runs.push(root);
        return { passed: false, ms: 1, passing: [], failing: [] };
      };
      for (const [of, options] of [[hitOn(hits, GRADE, 2).id, { run }], [increment, { run, break: SOURCE_BREAK }]] as const) {
        await assert.rejects(codeReview.killRun(storytree, library.name, of, browser, dir, options), (error: Error) => {
          assert.match(error.message, /browser test/i);
          assert.match(error.message, /Playwright/);
          assert.match(error.message, /(does not|doesn't) start/);
          return true;
        });
      }
      assert.deepEqual(runs, []);
      assert.deepEqual(await savedRuns(storytree, library.name), []);
    });
  } finally {
    await removeTemp(dir);
  }
});

