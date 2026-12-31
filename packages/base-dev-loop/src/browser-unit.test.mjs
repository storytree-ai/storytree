import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, globSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { runBrowserUnit } from "./browser-unit.mjs";
import { parseJunit } from "./junit.mjs";
import { browserCheckout, junit, table } from "./testing/browser-checkout.mjs";
import { browserSpec, stubBrowser } from "./testing/browser-stub.mjs";

const A = "packages/web/src/a.browser.test.ts";
const B = "packages/web/src/b.browser.test.ts";
const C = "packages/web/src/c.browser.test.ts";
const OTHER = "packages/other/src/b.browser.test.ts";
const PLAIN = "packages/web/src/plain.test.ts";
const nodeTests = (...titles) => `import { test } from "node:test";\n${titles.map((title) => `test(${JSON.stringify(title)}, () => {});\n`).join("")}`;

test("4.56 · pnpm test starts the caller's browser runner once for every chosen browser file, and keeps each browser test's pass, failure and skip in the table, the red-runs log, the tests-run record and the timings", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([
      { title: "1.1 · passes slowly", suites: ["page"], result: "pass", ms: 25_000 },
      { title: "1.2 · fails", result: "fail" },
      { title: "1.3 · is skipped", result: "skip" },
    ]),
    [OTHER]: browserSpec([{ title: "3.1 · passes", result: "pass" }]),
    [PLAIN]: nodeTests("2.1 · node passes"),
  });

  const without = at.run(["--full"], { browser: false });
  assert.equal(without.status, 0, without.output);
  assert.deepEqual(table(without.output), ["PASS packages/other", "PASS packages/web"], without.output);
  assert.deepEqual(at.starts(), []);

  at.newCommit();
  const run = at.run(["--full"]);
  assert.deepEqual(at.starts(), [{ files: [OTHER, A], titles: [], timeoutMs: 60_000 }], run.output);
  assert.equal(run.status, 1, run.output);
  assert.deepEqual(table(run.output), ["FAIL browser-tests", "PASS packages/web"], run.output);
  assert.match(run.output, /^ {2}FAIL +browser-tests — .*, 1 skipped/m);
  assert.deepEqual(at.reds(), [{ file: A, test: "1.2 · fails" }], run.output);
  assert.deepEqual(at.kept(), [
    { file: OTHER, name: "3.1 · passes", suites: [], status: "passed" },
    { file: A, name: "1.1 · passes slowly", suites: ["page"], status: "passed" },
    { file: A, name: "1.2 · fails", suites: [], status: "failed" },
    { file: A, name: "1.3 · is skipped", suites: [], status: "skipped" },
    { file: PLAIN, name: "2.1 · node passes", suites: [], status: "passed" },
  ], run.output);
  assert.deepEqual(at.timings().filter((row) => row.test !== undefined).map(({ file, test: name, result, ms }) => ({ file, test: name, result, ms })), [{ file: A, test: "page › 1.1 · passes slowly", result: "pass", ms: 25_000 }]);
  assert.deepEqual(at.timings().filter((row) => row.unit === "browser-tests").map(({ result }) => result), ["fail"]);

  at.newCommit();
  const named = at.run([OTHER]);
  assert.equal(named.status, 0, named.output);
  assert.deepEqual(at.starts().at(-1).files, [OTHER]);
  assert.deepEqual(at.kept(), [{ file: OTHER, name: "3.1 · passes", suites: [], status: "passed" }], named.output);
});

const CI = { STORYTREE_TEST_EVIDENCE: ".pgtest/windows-evidence", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "storytree-ai/storytree", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2", GITHUB_SHA: "not-the-checkout" };

function evidence(root) {
  const directory = path.join(root, CI.STORYTREE_TEST_EVIDENCE);
  const sorted = (rows) => rows.toSorted((a, b) => JSON.stringify([a.file, a.name]).localeCompare(JSON.stringify([b.file, b.name])));
  const rows = (results, file) => sorted(results.map((result) => ({ file: file(result.file), name: result.name, suites: result.suites, status: result.status })));
  return readdirSync(directory).map((folder) => {
    const { results, ...result } = JSON.parse(readFileSync(path.join(directory, folder, "result.json"), "utf8"));
    const report = parseJunit(readFileSync(path.join(directory, folder, "tests.xml"), "utf8"));
    return { ...result, results: rows(results, (file) => file), report: rows(report, (file) => path.relative(root, file).replaceAll("\\", "/")) };
  }).toSorted((a, b) => a.unit.localeCompare(b.unit));
}

test("4.56 · pnpm test with STORYTREE_TEST_EVIDENCE set writes the browser unit's result.json and report as it writes a node unit's, holding the browser tests' passes, failures and skips", (t) => {
  const written = (at, unit, code, results) => ({ unit, commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: at.root, encoding: "utf8" }).trim(), platform: process.platform, run: "https://github.com/storytree-ai/storytree/actions/runs/123/attempts/2", code, spared: [], results, report: results });
  const failing = browserCheckout(t, {
    [A]: browserSpec([
      { title: "1.1 · passes", suites: ["page"], result: "pass" },
      { title: "1.2 · fails", result: "fail" },
      { title: "1.3 · is skipped", result: "skip" },
    ]),
    [OTHER]: browserSpec([{ title: "3.1 · passes", result: "pass" }]),
    [PLAIN]: nodeTests("2.1 · node passes"),
  });

  const run = failing.run(["--full"], { env: CI });
  assert.deepEqual(evidence(failing.root), [
    written(failing, "browser-tests", 1, [
      { file: OTHER, name: "3.1 · passes", suites: [], status: "passed" },
      { file: A, name: "1.1 · passes", suites: ["page"], status: "passed" },
      { file: A, name: "1.2 · fails", suites: [], status: "failed" },
      { file: A, name: "1.3 · is skipped", suites: [], status: "skipped" },
    ]),
    written(failing, "packages/web", 0, [{ file: PLAIN, name: "2.1 · node passes", suites: [], status: "passed" }]),
  ], run.output);
  assert.equal(run.status, 1, run.output);

  const passing = browserCheckout(t, {
    [A]: browserSpec([{ title: "1.1 · passes", result: "pass" }, { title: "1.3 · is skipped", result: "skip" }]),
  });

  const green = passing.run(["--full"], { env: CI });
  assert.equal(green.status, 0, green.output);
  assert.deepEqual(evidence(passing.root), [
    written(passing, "browser-tests", 0, [
      { file: A, name: "1.1 · passes", suites: [], status: "passed" },
      { file: A, name: "1.3 · is skipped", suites: [], status: "skipped" },
    ]),
  ], green.output);
});

test("4.56 · pnpm test gives a browser test the time limit it gives a node test, learned from its past passes or as --test-timeout gives it, and keeps one that passes it as timed out", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "1.1 · slow", result: "pass" }, { title: "1.2 · times out", result: "timeout" }]),
  });
  mkdirSync(at.home, { recursive: true });
  const past = JSON.stringify({ at: "2026-12-01T00:00:00.000Z", platform: process.platform, arch: process.arch, file: A, test: "1.1 · slow", result: "pass", ms: 30_000 });
  writeFileSync(path.join(at.home, "test-timings.jsonl"), `${past}\n`.repeat(5));

  const run = at.run(["--full"]);
  assert.deepEqual(at.starts().map(({ timeoutMs }) => timeoutMs), [90_000], run.output);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /browser-tests — .*timed out at the per-test limit of 90 s \(learned[^)]*\): packages\/web\/src\/a\.browser\.test\.ts › 1\.2 · times out$/m);
  assert.deepEqual(at.timings().filter((row) => row.test === "1.2 · times out").map(({ file, result, ms, timedOut }) => ({ file, result, ms, timedOut })), [{ file: A, result: "fail", ms: 90_000, timedOut: true }]);

  at.run(["--full", "--test-timeout=45000"]);
  assert.equal(at.starts().at(-1).timeoutMs, 45_000);
});

test("4.56 · a browser unit killed at its deadline names the browser test still running", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "1.1 · passes", result: "pass" }, { title: "1.2 · never ends", result: "hang" }]),
  });

  at.run(["--set-limit=browser-tests=10", "--reason=a hang"]);
  const run = at.run(["--full"]);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /^ {2}FAIL +browser-tests — timed out after [\d.]+ s \(limit 10 s, set: a hang\), killed; still running: packages\/web\/src\/a\.browser\.test\.ts › 1\.2 · never ends$/m);
});

test("4.57 · a browser test file that does not load fails its run and is named, and costs no other browser file its results, in the run's records and in its junit report", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "1.1 · passes", result: "pass" }]),
    [B]: browserSpec([{ broken: "b throws as it loads", at: "self" }]),
    [C]: browserSpec([{ broken: "the helper throws", at: "packages/web/src/testing/helper.ts" }]),
  });

  const run = at.run(["--full"]);
  assert.equal(run.status, 1, run.output);
  assert.deepEqual(table(run.output), ["FAIL browser-tests"], run.output);
  assert.deepEqual(at.kept(), [{ file: A, name: "1.1 · passes", suites: [], status: "passed" }], run.output);
  assert.deepEqual(at.reds(), [{ file: B, test: null }, { file: C, test: null }], run.output);

  const report = path.join(at.dir, "report.xml");
  const named = at.run([A, B, C, "--test-reporter=junit", `--test-reporter-destination=${report}`]);
  assert.equal(named.status, 1, named.output);
  const { documents, rows } = junit(at.root, report);
  assert.equal(documents, 1);
  assert.deepEqual(rows.map(({ file, status }) => ({ file, status })), [{ file: A, status: "passed" }, { file: B, status: "failed" }, { file: C, status: "failed" }], named.output);
});

test("4.58 · globs named to pnpm test that hold node and browser tests run each on its own runner, under the same name patterns and time limit, and the junit report asked for holds both kinds' results", (t) => {
  const mjs = "packages/web/src/loop.test.mjs";
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "3.1 · browser fails", suites: ["page"], result: "fail" }, { title: "3.2 · browser other", result: "pass" }]),
    [PLAIN]: nodeTests("1.1 · node matches", "1.2 · node other"),
    [mjs]: nodeTests("2.1 · mjs matches"),
  });
  const patterns = ["^(?:1\\.1 · node matches)$", "^(?:2\\.1 · mjs matches)$", "^(?:3\\.1 · browser fails)$", "^(?:9\\.9 · run under node)$"];
  const report = path.join(at.dir, "report.xml");

  const run = at.run(["packages/web/src/**/*.test.ts", "packages/web/src/**/*.test.mjs", ...patterns.map((pattern) => `--test-name-pattern=${pattern}`), "--test-timeout=45000", "--test-reporter=junit", `--test-reporter-destination=${report}`]);
  assert.deepEqual(at.starts(), [{ files: [A], titles: patterns, timeoutMs: 45_000 }], run.output);
  assert.equal(run.status, 1, run.output);
  const { documents, rows } = junit(at.root, report);
  assert.equal(documents, 1);
  assert.deepEqual(rows, [
    { file: A, name: "3.1 · browser fails", suites: ["page"], status: "failed" },
    { file: mjs, name: "2.1 · mjs matches", suites: [], status: "passed" },
    { file: PLAIN, name: "1.1 · node matches", suites: [], status: "passed" },
  ], run.output);
});

test("4.58 · files named to pnpm test whose node test fails and browser test passes fail the run, and keep both kinds' results", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "3.1 · browser passes", result: "pass" }]),
    [PLAIN]: 'import { test } from "node:test";\ntest("1.1 · node fails", () => { throw new Error("not built"); });\n',
  });

  const run = at.run([PLAIN, A]);
  assert.deepEqual(at.starts().map(({ files }) => files), [[A]], run.output);
  assert.equal(run.status, 1, run.output);
  assert.deepEqual(at.reds(), [{ file: PLAIN, test: "1.1 · node fails" }], run.output);
  assert.deepEqual(at.kept(), [
    { file: A, name: "3.1 · browser passes", suites: [], status: "passed" },
    { file: PLAIN, name: "1.1 · node fails", suites: [], status: "failed" },
  ], run.output);
});

const passing = (folder, count) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`packages/${folder}/src/f${at}.browser.test.ts`, browserSpec([{ title: `1.${at + 1} · passes`, result: "pass" }])]));

test("4.56 · the browser-tests unit's deadline is the largest of its learned or default limit, the default limit and 60 s a chosen browser file, never above the ceiling, unless it was set by hand", (t) => {
  const at = browserCheckout(t, { ...passing("one", 1), ...passing("four", 4), ...passing("many", 16) });
  mkdirSync(at.home, { recursive: true });
  const history = (ms) => appendFileSync(path.join(at.home, "test-timings.jsonl"), `${JSON.stringify({ at: "2026-12-01T00:00:00.000Z", platform: process.platform, arch: process.arch, unit: "browser-tests", result: "pass", ms, timedOut: false, jobs: 1 })}\n`.repeat(5));
  const seconds = (folder) => {
    const run = at.run([`--only=${folder}`]);
    assert.equal(run.status, 0, run.output);
    return Number(/^ {2}PASS +browser-tests — .*?\(limit (\d+) s/m.exec(run.output)?.[1]);
  };

  history(1_000);
  const quick = { one: seconds("one"), four: seconds("four"), many: seconds("many") };
  history(300_000);
  const slow = seconds("four");
  at.run(["--set-limit=browser-tests=30", "--reason=by hand"]);
  const byHand = seconds("many");
  assert.deepEqual({ ...quick, slow, byHand }, { one: 180, four: 240, many: 900, slow: 600, byHand: 30 });
});

test("4.56 · --set-limit for a package whose only tests are browser tests is refused naming the unit that runs them, and --set-limit=browser-tests sets that unit's deadline", (t) => {
  const at = browserCheckout(t, passing("pages", 1));

  const refused = at.run(["--set-limit=pages=30", "--reason=slow"]);
  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.output, /pages.*browser-tests/);
  assert.equal(existsSync(path.join(at.home, "test-limits.json")), false, refused.output);

  const set = at.run(["--set-limit=browser-tests=30", "--reason=slow"]);
  assert.equal(set.status, 0, set.output);
  const run = at.run(["--full"]);
  assert.match(run.output, /^ {2}PASS +browser-tests — .*\(limit 30 s, set: slow\)/m);
});

test("4.56 · a run of named browser files is given the larger of the named files' limit and the browser-tests unit's", (t) => {
  const at = browserCheckout(t, { [A]: browserSpec([{ title: "1.1 · never ends", result: "hang" }]) });
  const killedAt = (unitSeconds, namedSeconds) => {
    at.run([`--set-limit=browser-tests=${unitSeconds}`, "--reason=by hand"]);
    const run = at.run([A], { env: { STORYTREE_UNIT_LIMIT_MS: `${namedSeconds}000` } });
    return Number(/the named files timed out after [\d.]+ s \(limit (\d+) s/.exec(run.output)?.[1]);
  };

  assert.deepEqual([killedAt(6, 2), killedAt(2, 6)], [6, 6]);
});

test("4.56 · the browser runner is given an output folder under .pgtest/browser-tests, removed after a passing run and kept with its trace after a failing one", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "1.1 · passes", result: "pass" }]),
    [B]: browserSpec([{ title: "1.2 · fails", result: "fail" }]),
  });
  const traces = () => globSync(".pgtest/browser-tests/*/trace.zip", { cwd: at.root });

  const passed = at.run([A]);
  assert.equal(passed.status, 0, passed.output);
  assert.deepEqual(traces(), [], passed.output);

  const failed = at.run([B]);
  assert.equal(failed.status, 1, failed.output);
  assert.equal(traces().length, 1, failed.output);
});

test("4.57 · when the deadline passes while files are being run one by one, the run counts as timed out, starts no further file and keeps the results so far", async (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "1.1 · passes", result: "pass" }]),
    [B]: browserSpec([{ broken: "b throws as it loads", at: "self" }]),
    [C]: browserSpec([{ title: "1.3 · passes", result: "pass" }]),
  });
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const browser = (options) => {
    if (options.files.length === 1) t.mock.timers.tick(60_000);
    return stubBrowser(options);
  };

  const run = await runBrowserUnit({ root: at.root, files: [A, B, C], env: { ...process.env, STUB_BROWSER_LOG: at.log }, browser, junit: true, unitLimitMs: 60_000, hold: true });
  assert.deepEqual(at.starts().map(({ files }) => files), [[A, B, C], [A]], run.output);
  assert.equal(run.timedOut, true, run.output);
  assert.equal(run.code, 1, run.output);
  assert.deepEqual(run.tests.map(({ file, name, result }) => ({ file, name, result })), [{ file: A, name: "1.1 · passes", result: "pass" }], run.output);
  assert.deepEqual(parseJunit(run.junit).map(({ file, status }) => `${status} ${path.relative(at.root, file).replaceAll("\\", "/")}`).sort(), [`failed ${B}`, `passed ${A}`], run.output);
});

test("4.57 · with STORYTREE_TEST_EVIDENCE set, a run whose files were then run one by one keeps each file's own result as evidence and not the combined run's", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "1.1 · passes", result: "pass" }]),
    [B]: browserSpec([{ broken: "b throws as it loads", at: "self" }]),
  });

  const run = at.run(["--full"], { env: CI });
  const kept = evidence(at.root).map(({ unit, code, results }) => ({ unit, code, results: results.map(({ file, status }) => ({ file, status })) }));
  assert.deepEqual(kept.toSorted((a, b) => a.code - b.code), [
    { unit: "browser-tests", code: 0, results: [{ file: A, status: "passed" }] },
    { unit: "browser-tests", code: 1, results: [{ file: B, status: "failed" }] },
  ], run.output);
});

test("4.58 · a junit reporter with no destination prints the joined report on stdout, and a run says which node --test options do not reach the browser tests", (t) => {
  const at = browserCheckout(t, {
    [A]: browserSpec([{ title: "3.1 · passes", result: "pass" }]),
    [PLAIN]: nodeTests("2.1 · node passes"),
  });
  const reaching = ["--test-name-pattern=.", "--test-timeout=45000"];
  const told = (output) => output.split("\n").filter((line) => line.includes("--test-concurrency=1"));

  const named = at.run([PLAIN, A, ...reaching, "--test-concurrency=1", "--test-reporter=junit"]);
  assert.equal(named.status, 0, named.output);
  assert.equal(named.stdout.match(/<testsuites[\s>]/g)?.length, 1, named.output);
  const report = /<\?xml[\s\S]*<\/testsuites>/.exec(named.stdout)[0];
  assert.deepEqual(parseJunit(report).map(({ name, status }) => `${status} ${name}`).sort(), ["passed 2.1 · node passes", "passed 3.1 · passes"], named.output);

  const whole = at.run(["--only=web", ...reaching, "--test-concurrency=1"]);
  for (const run of [named, whole]) {
    assert.equal(told(run.output).length, 1, run.output);
    assert.match(told(run.output)[0], /browser/);
    assert.doesNotMatch(told(run.output)[0], /--test-name-pattern|--test-timeout|--test-reporter/);
  }
});

