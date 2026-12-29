import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { withLibrary } from "../testing/pg.js";
import { movedInto } from "./edited.js";
import { MUTATION_WEAKENING, mutationReport, mutationText, runTests, type TestRun } from "../index.js";
import { write, HALF_RED, plan, tools, CLEAN } from "./testing/mutation-fixtures.js";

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
      { planted: 3, caught: 1, notRun: 2, weakened: 0, why: "the report's time ran out first" },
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
