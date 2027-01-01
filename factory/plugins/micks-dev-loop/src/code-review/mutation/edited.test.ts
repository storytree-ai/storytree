import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { withLibrary } from "../testing/pg.js";
import { movedInto } from "./edited.js";
import { MUTATION_WEAKENING, mutationReport, mutationText, runTests, type TestRun } from "../index.js";
import { write, plan, tools, CLEAN } from "./testing/mutation-fixtures.js";

const WEAKENED: Record<string, string> = {
  "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
  "packages/demo/src/grade.mjs": [
    "export function grade(n) {",
    "  if (n > 10) return \"big\";",
    "  return n < 0 ? \"negative\" : \"small\";",
    "}",
  ].join("\n") + "\n",
  "packages/demo/src/grade.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { grade } from \"./grade.mjs\";",
    "test(\"grades\", () => {",
    "  assert.equal(grade(11), \"big\");",
    "  assert.equal(grade(5), \"small\");",
    "});",
  ].join("\n") + "\n",
};

function weakenedCheckout(): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakened-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q");
  write(dir, WEAKENED);
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(dir, { "packages/demo/src/grade.test.mjs": WEAKENED["packages/demo/src/grade.test.mjs"]!.replace("  assert.equal(grade(5), \"small\");\n", "") });
  git("commit", "-qam", "weaken");
  return dir;
}

test("20.15 · a test the change edits is judged old against new on the source it reaches: a break its old version caught and its new one misses is a hit on the test naming the break and the old test, in an outside checkout too", async () => {
  const dir = weakenedCheckout();
  const other = weakenedCheckout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const call = { library, storytree, project: library.name };
      const brief = await tools().quality_brief!({ increment, worktree: dir, also: [other] }, call);
      assert.match(brief.text, /edited test {2}packages\/demo\/src\/grade\.test\.mjs: 3 breaks planted on the source it reaches, each run against its version before the change and its new one: the old caught 3, the new missed 1 of those/);
      assert.match(brief.text, /weakened {2}packages\/demo\/src\/grade\.mjs:3 {2}`<` to `>=`, caught by its old "grades", missed by the new/);
      assert.ok(brief.text.includes(`Mutation report on the checkout ${other}: the change adds no line a break fits outside arid code; the test file it edits is judged old against new below.`), brief.text);

      const taken = await tools().quality_take!({ increment, return: CLEAN, worktree: dir, also: [other] }, call);
      const hits = (taken.data["taken"] as { hits: { check: string; file: string; line: number; found: string; source?: string }[] }).hits.filter(({ check }) => check === MUTATION_WEAKENING);
      assert.deepEqual(hits.map(({ file, line, source, found }) => ({ file, line, source, outside: found.includes(other) })), [
        { file: "packages/demo/src/grade.test.mjs", line: 6, source: undefined, outside: false },
        { file: "packages/demo/src/grade.test.mjs", line: 6, source: undefined, outside: true },
      ]);
      assert.match(hits[0]!.found, /misses `<` to `>=` at packages\/demo\/src\/grade\.mjs:3/);
    });
  } finally {
    await removeTemp(dir);
    await removeTemp(other);
  }
});

test("20.15 · an edited test whose version before the change fails with nothing broken (re-pinned beside a bug), or with no commit to read that version from, is not judged and says why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-repinned-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    write(dir, WEAKENED);
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.mjs": WEAKENED["packages/demo/src/grade.mjs"]!.replace("return \"big\"", "return \"huge\""),
      "packages/demo/src/grade.test.mjs": WEAKENED["packages/demo/src/grade.test.mjs"]!.replace("\"big\"", "\"huge\""),
    });
    git("commit", "-qam", "re-pin beside a bug");
    const diff = git("diff", from, "HEAD");
    const judged = await mutationReport(dir, diff, [], { from });
    assert.ok(judged.ran);
    assert.deepEqual(judged.edited?.map(({ test, caught, weakened, why }) => ({ test, caught, weakened: weakened.length, why })), [
      { test: "packages/demo/src/grade.test.mjs", caught: 0, weakened: 0, why: "its version before the change fails with nothing broken, so no break can be judged against it" },
    ]);
    assert.match(mutationText(judged), /edited test {2}packages\/demo\/src\/grade\.test\.mjs: not judged: its version before the change fails with nothing broken/);
    const unread = await mutationReport(dir, diff);
    assert.ok(unread.ran);
    assert.equal(unread.edited?.[0]?.why, "no commit to read its version before the change from");
  } finally {
    await removeTemp(dir);
  }
});

test("20.15 · an edited test is not judged, saying why, when its new version fails unbroken, its old version cannot be read, the source it reaches has no breakable line, its run names no passing tests, or time runs out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-unjudged-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const NAME = {
      "packages/demo/src/name.mjs": "export const name = \"demo\";\n",
      "packages/demo/src/name.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\nimport { name } from \"./name.mjs\";\ntest(\"names\", () => { assert.equal(name, \"demo\"); });\n",
    };
    git("init", "-q");
    write(dir, { ...WEAKENED, ...NAME });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.test.mjs": WEAKENED["packages/demo/src/grade.test.mjs"]!.replace("\"big\"", "\"huge\""),
      "packages/demo/src/name.test.mjs": NAME["packages/demo/src/name.test.mjs"].replace("test(\"names\"", "test(\"names the demo\""),
    });
    git("commit", "-qam", "edit two tests");
    const diff = git("diff", from, "HEAD");
    const why = (report: Awaited<ReturnType<typeof mutationReport>>) => (report.ran ? report.edited ?? [] : []).map(({ test, why: reason }) => ({ test: test.split("/").pop(), why: reason }));
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from })), [
      { test: "grade.test.mjs", why: "its new version fails with nothing broken" },
      { test: "name.test.mjs", why: "the source it reaches has no line a break fits" },
    ]);
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from: "0123456789abcdef0123456789abcdef01234567" }))[0], { test: "grade.test.mjs", why: "its version at 0123456789ab could not be read" });
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, run: async () => ({ passed: true, ms: 1 }) }))[0], { test: "grade.test.mjs", why: "its test run could not name the tests that passed" });
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, budgetMs: 0 }))[0], { test: "grade.test.mjs", why: "the report's time ran out first" });
  } finally {
    await removeTemp(dir);
  }
});

test("20.69 · an edited test file that does not exist at the commit its old version is read from is not judged, saying it is new on the branch, with no earlier version to compare", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-new-on-branch-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const { "packages/demo/src/grade.test.mjs": graded, ...source } = WEAKENED;
    git("init", "-q");
    write(dir, source);
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, { "packages/demo/src/grade.test.mjs": graded! });
    git("add", ".");
    git("commit", "-qm", "add the test");
    const added = git("rev-parse", "HEAD").trim();
    write(dir, { "packages/demo/src/grade.test.mjs": graded!.replace("  assert.equal(grade(5), \"small\");\n", "") });
    git("commit", "-qam", "edit the test");
    const report = await mutationReport(dir, git("diff", added, "HEAD"), [], { from });
    assert.ok(report.ran);
    const why = `new on the branch: not in ${from.slice(0, 12)}, so there is no earlier version to compare`;
    assert.deepEqual(report.edited?.map(({ test, planted, caught, weakened, notRun, why }) => ({ test, planted, caught, weakened: weakened.length, notRun, why })), [
      { test: "packages/demo/src/grade.test.mjs", planted: 0, caught: 0, weakened: 0, notRun: 0, why },
    ]);
    assert.ok(mutationText(report).includes(`edited test  packages/demo/src/grade.test.mjs: not judged: ${why}`), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.69 · an edited test file that is listed at the commit its old version is read from, but that git cannot show there, is not judged, saying its version there could not be read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-lost-blob-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const file = "packages/demo/src/grade.test.mjs";
    git("init", "-q");
    write(dir, WEAKENED);
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, { [file]: WEAKENED[file]!.replace("  assert.equal(grade(5), \"small\");\n", "") });
    git("commit", "-qam", "edit the test");
    const diff = git("diff", from, "HEAD");
    const blob = git("rev-parse", `${from}:${file}`).trim();
    rmSync(join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    assert.equal(git("ls-tree", "--name-only", from, "--", file).trim(), file);
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    const why = `its version at ${from.slice(0, 12)} could not be read`;
    assert.deepEqual(report.edited?.map(({ test, planted, caught, weakened, notRun, why }) => ({ test, planted, caught, weakened: weakened.length, notRun, why })), [
      { test: file, planted: 0, caught: 0, weakened: 0, notRun: 0, why },
    ]);
    assert.ok(mutationText(report).includes(`edited test  ${file}: not judged: ${why}`), mutationText(report));
  } finally {
    await removeTemp(dir);
  }
});

test("20.15 · with an edited test's breaks under way, a break that makes its tests hang is caught, one whose run names no passing tests is not run, and once time runs out the rest are not run, saying so", async () => {
  const dir = weakenedCheckout();
  try {
    const from = execFileSync("git", ["rev-parse", "origin/main"], { cwd: dir, encoding: "utf8" }).trim();
    const diff = execFileSync("git", ["diff", from, "HEAD"], { cwd: dir, encoding: "utf8" });
    let clock = 0;
    let calls = 0;
    const run: TestRun = async (_root, tests) => {
      calls++;
      if (calls === 1) return { passed: true, ms: 1, passing: tests.map((test) => `${test}:4:1 grades`) };
      if (calls === 2) return { passed: false, ms: 1, timedOut: true };
      if (calls === 3) return { passed: true, ms: 1 };
      clock = 10_000;
      return { passed: false, ms: 1, timedOut: true };
    };
    const report = await mutationReport(dir, diff, [], { from, run, budgetMs: 5_000, now: () => clock });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ planted, caught, notRun, weakened, why }) => ({ planted, caught, notRun, weakened: weakened.length, why })), [
      { planted: 3, caught: 1, notRun: 2, weakened: 0, why: "its test run could not name the tests that passed; the report's time ran out first" },
    ]);
    assert.equal(calls, 4);
  } finally {
    await removeTemp(dir);
  }
});

test("20.78 · an edited test's breaks whose planted runs end in time but cannot name the tests that passed are not run, saying that once and nothing about time", async () => {
  const dir = weakenedCheckout();
  try {
    const from = execFileSync("git", ["rev-parse", "origin/main"], { cwd: dir, encoding: "utf8" }).trim();
    const diff = execFileSync("git", ["diff", from, "HEAD"], { cwd: dir, encoding: "utf8" });
    let calls = 0;
    const run: TestRun = async (_root, tests) => ++calls === 1 ? { passed: true, ms: 1, passing: tests.map((test) => `${test}:4:1 grades`) } : { passed: true, ms: 1 };
    const report = await mutationReport(dir, diff, [], { from, run });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ planted, caught, notRun, weakened, why }) => ({ planted, caught, notRun, weakened: weakened.length, why })), [
      { planted: 3, caught: 0, notRun: 3, weakened: 0, why: "its test run could not name the tests that passed" },
    ]);
    assert.equal(calls, 4);
  } finally {
    await removeTemp(dir);
  }
});

test("20.43 · a moved test with an empty title is paired by its exact title even though it has neither a number nor words", () => {
  const moved = "test(\"\", () => {});";
  assert.deepEqual(movedInto("old.test.ts", moved, "", new Map([["added.test.ts", moved]])), ["added.test.ts"]);
});

test("20.43 · a test the change moves, unchanged, out of an edited test file into a test file it adds is judged against its moved self: the edited file reports its breaks caught, none weakened and none not run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const head = [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { grade } from \"./grade.mjs\";",
    ];
    const big = (n: number) => ["test(\"20.1 · grades big\", () => {", `  assert.equal(grade(${n}), \"big\");`, "});"];
    const small = ["test(\"20.2 · grades small and negative\", () => {", "  assert.equal(grade(5), \"small\");", "  assert.equal(grade(-1), \"negative\");", "});"];
    git("init", "-q");
    write(dir, {
      ...WEAKENED,
      "packages/demo/src/grade.test.mjs": [...head, ...big(11), ...small].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.test.mjs": [...head, ...big(50)].join("\n") + "\n",
      "packages/demo/src/grade-small.test.mjs": [...head, ...small].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "move the small test into its own file");
    const diff = git("diff", from, "HEAD");
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.length, why })), [
      { test: "packages/demo/src/grade.test.mjs", planted: 3, caught: 3, notRun: 0, weakened: 0, why: undefined },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.66 · a test the change moves, unchanged, into an added test file while another test under its contract number stays is judged against its moved self: the edited file reports its breaks caught, none weakened and none not run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-shared-number-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const head = [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { grade } from \"./grade.mjs\";",
    ];
    const stays = ["test(\"20.1 · grades big\", () => {", "  assert.equal(grade(11), \"big\");", "});"];
    const moves = ["test(\"20.1 · grades small and negative\", () => {", "  assert.equal(grade(5), \"small\");", "  assert.equal(grade(-1), \"negative\");", "});"];
    git("init", "-q");
    write(dir, { ...WEAKENED, "packages/demo/src/grade.test.mjs": [...head, ...stays, ...moves].join("\n") + "\n" });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      "packages/demo/src/grade.test.mjs": [...head, ...stays].join("\n") + "\n",
      "packages/demo/src/grade-small.test.mjs": [...head, ...moves].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "move one of the two tests into its own file");
    const diff = git("diff", from, "HEAD");
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.length, why })), [
      { test: "packages/demo/src/grade.test.mjs", planted: 3, caught: 3, notRun: 0, weakened: 0, why: undefined },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.66 · a test retitled in place under its number is not paired by that number with an added file's differently worded test", () => {
  const titled = (title: string) => `test("${title}", () => {});`;
  assert.deepEqual(movedInto("old.test.mjs", titled("20.1 · grades small"), titled("20.1 · grades little numbers"), new Map([["added.test.mjs", titled("20.1 · reads a negative")]])), []);
});

async function helperMoved(retainedSameWords: boolean): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "qa-helper-moved-"));
  const edited = "packages/demo/src/grade.test.mjs";
  const added = "packages/demo/src/open-work.test.mjs";
  const before = "packages/demo/src/grade.mutation-old.test.mjs";
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const head = [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { grade } from \"./grade.mjs\";",
      "function contract(number, words, fn) { test(`${number} · ${words}`, fn); }",
    ];
    const big = (n: number) => [`test("5.27 · grades big", () => { assert.equal(grade(${n}), "big"); });`];
    const moved = (number: string, catches: boolean) => [
      "for (const backend of [\"memory\", \"postgres\"]) {",
      `  contract("${number}", "grades small and negative", () => {`,
      ...(catches ? [
        "    assert.equal(grade(5), \"small\");",
        "    assert.equal(grade(-1), \"negative\");",
      ] : ["    assert.ok([\"memory\", \"postgres\"].includes(backend));"]),
      "  });",
      "}",
    ];
    const retained = retainedSameWords ? moved("5.29", false) : [];
    git("init", "-q");
    write(dir, { ...WEAKENED, [edited]: [...head, ...big(11), ...moved("5.28", true), ...retained].join("\n") + "\n" });
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, {
      [edited]: [...head, ...big(50), ...retained].join("\n") + "\n",
      [added]: [...head, ...moved("32.8", true)].join("\n") + "\n",
    });
    git("add", ".");
    git("commit", "-qm", "move the helper-declared test");
    const diff = git("diff", from, "HEAD");
    const runs: string[][] = [];
    const run: TestRun = (root, tests, limitMs, env, options) => {
      runs.push([...tests]);
      return runTests(root, tests, limitMs, env, options);
    };
    const report = await mutationReport(dir, diff, [], { from, run });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.length, why })), [
      { test: edited, planted: 3, caught: 3, notRun: 0, weakened: 0, why: undefined },
    ]);
    assert.deepEqual(runs.find((files) => files.includes(before)), [before, edited, added]);
  } finally {
    await removeTemp(dir);
  }
}

test("20.47 · a helper-declared test moved under a new number into an added file is paired by its words and runs beside the edited file, whose breaks are all caught with none weakened", () => helperMoved(false));

test("20.47 · a helper-declared test moved under a new number into an added file is paired by its words despite an edited retained test with the same words, so every break is caught with none weakened", () => helperMoved(true));

const EDITED = "plugins/edit/src/edit.ts";
const EDITED_LINES = ["export function isNegative(n: number): boolean {", "  return n < 0;", "}"];

function editedTests(marker: string, strong: boolean): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/edit/package.json": JSON.stringify({ name: "edit", private: true, type: "module" }),
    [EDITED]: EDITED_LINES.join("\n") + "\n",
    "plugins/edit/src/edit.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "import { isNegative } from \"./edit.js\";",
      strong ? "test(\"negative\", () => { assert.equal(isNegative(-1), true); assert.equal(isNegative(1), false); });" : "test(\"negative\", () => { isNegative(1); });",
      `test("slow", async () => { const second = readFileSync(new URL("./edit.ts", import.meta.url), "utf8").split("\\n")[1]; await new Promise((done) => setTimeout(done, 1_000)); appendFileSync(${JSON.stringify(marker)}, JSON.stringify(second) + "\\n"); });`,
    ].join("\n") + "\n",
  };
}

test("20.32 · a break on the source an edited test reaches runs, against the test's old and new versions, only the top-level tests whose unbroken run executed its line, so a test of either that never runs the line runs with it planted only in the one run of the whole new version that confirms a weakening", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-edited-probe-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-edited-probe-marks-"));
  try {
    const marker = join(marks, "slow.jsonl");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    write(dir, editedTests(marker, true));
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, editedTests(marker, false));
    git("commit", "-qam", "weaken");
    const diff = git("diff", from, "HEAD");
    const report = await mutationReport(dir, diff, [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ file, line, titles }) => ({ file, line, titles })), why })), [
      { test: "plugins/edit/src/edit.test.ts", planted: 2, caught: 2, notRun: 0, weakened: [{ file: EDITED, line: 1, titles: ["negative"] }, { file: EDITED, line: 2, titles: ["negative"] }], why: undefined },
    ]);
    const runs = readFileSync(marker, "utf8").split("\n").filter(Boolean).map((one) => JSON.parse(one) as string);
    assert.deepEqual(runs.filter((one) => one !== EDITED_LINES[1]), ["", "  return n >= 0;"]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});

const AT_LOAD = "plugins/load/src/load.ts";
const AT_LOAD_LINE = "export const ready: boolean = [1, 2].length === 2;";

function atLoadTests(strong: boolean): Record<string, string> {
  return {
    "package.json": JSON.stringify({ name: "storytree-factory", private: true, type: "module" }),
    "pnpm-workspace.yaml": "packages:\n  - \"plugins/*\"\n",
    "plugins/load/package.json": JSON.stringify({ name: "load", private: true, type: "module" }),
    [AT_LOAD]: AT_LOAD_LINE + "\n",
    "plugins/load/src/load.test.ts": [
      "import assert from \"node:assert/strict\";",
      "import { test } from \"node:test\";",
      "import { ready } from \"./load.js\";",
      strong ? "test(\"ready\", () => { assert.equal(ready, true); });" : "test(\"ready\", () => { void ready; });",
    ].join("\n") + "\n",
  };
}

test("20.32 · a break on a line run only at module load is run against every test of both versions of an edited test, caught by the old and missed by the new, judged old against new", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-edited-loaded-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    write(dir, atLoadTests(true));
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    write(dir, atLoadTests(false));
    git("commit", "-qam", "weaken");
    const report = await mutationReport(dir, git("diff", from, "HEAD"), [], { from });
    assert.ok(report.ran);
    assert.deepEqual(report.edited?.map(({ test, planted, caught, notRun, weakened, why }) => ({ test, planted, caught, notRun, weakened: weakened.map(({ file, line, titles }) => ({ file, line, titles })), why })), [
      { test: "plugins/load/src/load.test.ts", planted: 1, caught: 1, notRun: 0, weakened: [{ file: AT_LOAD, line: 1, titles: ["ready"] }], why: undefined },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.32 · an edited test's run with nothing broken that times out with time left, or ends after the report's time ran out, is judged by what it named, not as out of time", async () => {
  const dir = weakenedCheckout();
  try {
    const from = execFileSync("git", ["rev-parse", "origin/main"], { cwd: dir, encoding: "utf8" }).trim();
    const diff = execFileSync("git", ["diff", from, "HEAD"], { cwd: dir, encoding: "utf8" });
    const why = (report: Awaited<ReturnType<typeof mutationReport>>) => (report.ran ? report.edited ?? [] : []).map(({ why: reason }) => reason);
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, run: async () => ({ passed: false, ms: 1, timedOut: true }) })), ["its test run could not name the tests that passed"]);
    let clock = 0;
    const late: TestRun = async (_root, tests) => {
      clock = 10_000;
      return { passed: false, ms: 1, passing: tests.filter((one) => !one.includes("mutation-old")).map((one) => `${one}:4:1 grades`), failing: tests.filter((one) => one.includes("mutation-old")).map((one) => `${one}:4:1 grades`) };
    };
    assert.deepEqual(why(await mutationReport(dir, diff, [], { from, run: late, budgetMs: 5_000, now: () => clock })), ["its version before the change fails with nothing broken, so no break can be judged against it"]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.33 · an edited test file whose version before the change stands whole in its new one, the new only adding an import, a declaration and a test, is judged with no test run and the brief says no break can be weakened, while one that rewrites an existing test is still run old against new", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-edited-whole-"));
  const marks = mkdtempSync(join(tmpdir(), "qa-edited-whole-marks-"));
  try {
    const marker = join(marks, "slow.jsonl");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    const TEST = "plugins/edit/src/edit.test.ts";
    git("init", "-q");
    write(dir, editedTests(marker, true));
    git("add", ".");
    git("commit", "-qm", "base");
    const from = git("rev-parse", "HEAD").trim();
    const calls: (readonly string[])[] = [];
    const counting: TestRun = (root, tests, ...rest) => {
      calls.push(tests);
      return runTests(root, tests, ...rest);
    };
    const judge = async () => {
      git("commit", "-qam", "edit the test");
      const report = await mutationReport(dir, git("diff", from, "HEAD"), [], { from, run: counting });
      assert.ok(report.ran);
      return report;
    };
    const base = editedTests(marker, true)[TEST]!;
    write(dir, { [TEST]: [
      "import { join } from \"node:path\";",
      base,
      "const POSITIVE = 5;",
      "test(\"positive\", () => { assert.equal(isNegative(POSITIVE), false); assert.equal(typeof join(\"a\"), \"string\"); });",
    ].join("\n") });
    const added = await judge();
    assert.deepEqual(calls, []);
    assert.deepEqual(added.edited?.map(({ test, caught, notRun, weakened }) => ({ test, caught, notRun, weakened })), [{ test: TEST, caught: 0, notRun: 0, weakened: [] }]);
    assert.match(mutationText(added), /edited test {2}plugins\/edit\/src\/edit\.test\.ts: .*no break can be weakened/);

    write(dir, editedTests(marker, false));
    const rewritten = await judge();
    assert.ok(calls.length > 0);
    assert.deepEqual(rewritten.edited?.map(({ test, weakened }) => ({ test, weakened: weakened.length })), [{ test: TEST, weakened: 2 }]);
  } finally {
    await removeTemp(dir);
    await removeTemp(marks);
  }
});
