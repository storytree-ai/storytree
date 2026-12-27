import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import * as unitRun from "./unit-run.mjs";
import { clearUnitLimit, DEADLINE_GRACE_MS, recentPassTimes, recordTimings, runUnit, setUnitLimit, TEST_LIMIT_MS, testLimit, TIMING_ROWS_KEPT, UNIT_LIMIT_CEILING_MS, UNIT_LIMIT_FLOOR_MS, UNIT_LIMIT_MS, unitLimit, unitReason, unitTestLimit, withMacRetry } from "./unit-run.mjs";
import { captured, fixture } from "./testing/unit-run-fixtures.mjs";
import { git, repoRoot, write } from "./testing/test-scope-fixtures.mjs";

test("each unit's time is added to the machine's timing history, outside the checkout", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "unit-run-home-"));
  t.after(() => removeTemp(home));
  recordTimings({ scripts: { result: "pass", ms: 1234 }, cli: { result: "fail", ms: 180_000, timedOut: true } }, { home });
  recordTimings({ scripts: { result: "pass", ms: 1500 } }, { home });
  const lines = readFileSync(path.join(home, "test-timings.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(lines.map(({ unit, result, ms, timedOut }) => ({ unit, result, ms, timedOut })), [
    { unit: "scripts", result: "pass", ms: 1234, timedOut: false },
    { unit: "cli", result: "fail", ms: 180_000, timedOut: true },
    { unit: "scripts", result: "pass", ms: 1500, timedOut: false },
  ]);
  assert.equal(lines[0].platform, process.platform);
  assert.equal(lines[0].arch, process.arch);
});

function history(t, rows = []) {
  const home = mkdtempSync(path.join(tmpdir(), "unit-run-limits-"));
  t.after(() => removeTemp(home));
  const at = "2026-09-29T00:00:00.000Z";
  const lines = rows.map(([unit, result, ms, timedOut = false]) => JSON.stringify({ at, platform: "win32", arch: "arm64", unit, result, ms, timedOut }));
  if (lines.length > 0) writeFileSync(path.join(home, "test-timings.jsonl"), `${lines.join("\n")}\n`);
  return home;
}
const machine = { platform: "win32", arch: "arm64", env: {} };
const passes = (unit, ...ms) => ms.map((each) => [unit, "pass", each]);

test("a unit with too little history on this machine keeps the fixed deadline", (t) => {
  const home = history(t, [...passes("cli", 40_000, 50_000), ...passes("forest", 1_000, 1_000, 1_000, 1_000, 1_000)]);
  assert.deepEqual(unitLimit("cli", { home, ...machine }), { ms: UNIT_LIMIT_MS, source: "default" });
  assert.equal(unitLimit("forest", { home, platform: "linux", arch: "x64", env: {} }).source, "default", "another machine's times are not this one's");
});

test("a unit with too little history takes the run's own default deadline when it gives one", (t) => {
  const home = history(t, passes("cli", 40_000));
  const env = { STORYTREE_UNIT_LIMIT_MS: "360000" };
  assert.deepEqual(unitLimit("cli", { home, ...machine, env }), { ms: 360_000, source: "STORYTREE_UNIT_LIMIT_MS" });
  assert.deepEqual(unitLimit("cli", { home, ...machine }), { ms: UNIT_LIMIT_MS, source: "default" });
  const learned = history(t, passes("cli", 200_000, 200_000, 200_000, 200_000, 200_000));
  assert.deepEqual(unitLimit("cli", { home: learned, ...machine, env }), { ms: 400_000, source: "learned" }, "a longer learned deadline still wins");
});

function packages(t, limits) {
  const root = mkdtempSync(path.join(tmpdir(), "unit-run-stated-"));
  t.after(() => removeTemp(root));
  for (const [unit, testLimitMs] of Object.entries(limits)) {
    mkdirSync(path.join(root, unit), { recursive: true });
    writeFileSync(path.join(root, unit, "package.json"), JSON.stringify({ name: path.basename(unit), ...(testLimitMs === undefined ? {} : { testLimitMs }) }));
  }
  return root;
}

test("4.54 · a unit with no history to learn from whose package.json gives testLimitMs above the run's default is stopped at that limit, never above the 15-minute ceiling", (t) => {
  const root = packages(t, { "factory/plugins/slow": 600_000, "packages/endless": 3_600_000, "packages/brief": 60_000, "packages/middling": 300_000, "packages/plain": undefined });
  const home = history(t, passes("packages/plain", 40_000));
  const limits = (units, env = {}) => units.map((unit) => unitLimit(unit, { root, home, ...machine, env }).ms);
  assert.deepEqual(limits(["factory/plugins/slow", "packages/endless", "packages/brief", "packages/middling", "packages/plain", "packages/absent"]),
    [600_000, 900_000, UNIT_LIMIT_MS, 300_000, UNIT_LIMIT_MS, UNIT_LIMIT_MS]);
  assert.deepEqual(limits(["factory/plugins/slow", "packages/middling"], { STORYTREE_UNIT_LIMIT_MS: "360000" }), [600_000, 360_000]);
  const few = history(t, passes("factory/plugins/slow", 40_000));
  assert.equal(unitLimit("factory/plugins/slow", { root, home: few, ...machine }).ms, 600_000, "one pass is too few to learn from");
});

test("4.54 · a limit learned from a unit's passes, or set on the machine, wins over its package's testLimitMs", (t) => {
  const root = packages(t, { "packages/slow": 600_000 });
  const asked = (home) => unitLimit("packages/slow", { root, home, ...machine }).ms;
  assert.equal(asked(history(t, passes("packages/slow", 100_000, 100_000, 100_000, 100_000, 100_000))), 200_000);
  assert.equal(asked(history(t, passes("packages/slow", 400_000, 400_000, 400_000, 400_000, 400_000))), 800_000);
  const set = history(t);
  setUnitLimit("packages/slow", 240_000, { reason: "a test's own", home: set });
  assert.equal(asked(set), 240_000);
});

test("4.54 · asked with no root, a unit's testLimitMs is read from this checkout's own package.json", (t) => {
  const unit = "factory/plugins/micks-dev-loop";
  const { testLimitMs } = JSON.parse(readFileSync(path.join(repoRoot, unit, "package.json"), "utf8"));
  assert.ok(testLimitMs > UNIT_LIMIT_MS, `${unit} states ${testLimitMs}`);
  assert.equal(unitLimit(unit, { home: history(t), ...machine }).ms, Math.min(testLimitMs, UNIT_LIMIT_CEILING_MS));
});

test("4.54 · a test file run as a unit of its own with no history to learn from is stopped at its own package's testLimitMs, never above the 15-minute ceiling", (t) => {
  const root = packages(t, { "factory/plugins/slow": 600_000, "packages/endless": 3_600_000, "packages/plain": undefined });
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "root", testLimitMs: 700_000 }));
  const files = ["factory/plugins/slow/src/review.test.ts", "factory/plugins/slow/src/deep/er/loop.test.ts", "packages/endless/src/a.test.mjs", "packages/plain/src/a.test.mjs"];
  for (const file of files) {
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(root, file), "");
  }
  const home = history(t);
  const limits = (env = {}) => files.map((file) => unitLimit(file, { root, home, ...machine, env }).ms);
  assert.deepEqual(limits(), [600_000, 600_000, 900_000, UNIT_LIMIT_MS]);
  assert.deepEqual(limits({ STORYTREE_UNIT_LIMIT_MS: "360000" }).slice(0, 2), [600_000, 600_000]);
});

test("4.16 · a run that gives its own default deadline never gives a unit a learned one under it", (t) => {
  const env = { STORYTREE_UNIT_LIMIT_MS: "360000" };
  const fast = history(t, passes("cli", 50_000, 50_000, 50_000, 50_000, 50_000));
  assert.deepEqual(unitLimit("cli", { home: fast, ...machine, env }), { ms: 360_000, source: "STORYTREE_UNIT_LIMIT_MS, above its learned 100 s" });
  assert.deepEqual(unitLimit("cli", { home: fast, ...machine }), { ms: 100_000, source: "learned" }, "without one, the learned deadline stands");
  const drifting = history(t, passes("session-management", 235_000, 300_000, 357_000, 250_000, 240_000));
  assert.deepEqual(unitLimit("session-management", { home: drifting, ...machine, env }), { ms: 714_000, source: "learned" });
});

const cloud = { CLAUDE_CODE_REMOTE: "true" };

test("4.52 · in a cloud container a unit's default deadline is 810 s, or STORYTREE_UNIT_LIMIT_MS when that is longer, for a unit and for named files, and anywhere else it is unchanged", (t) => {
  const home = history(t);
  const forUnit = (env) => unitLimit("cli", { home, ...machine, env });
  const forNamed = (env) => unitRun.namedFilesLimit(["packages/cli/src/run.test.ts"], { home, ...machine, env }).unit;
  for (const env of [cloud, { ...cloud, STORYTREE_UNIT_LIMIT_MS: "360000" }]) {
    for (const limit of [forUnit(env), forNamed(env)]) {
      assert.equal(limit.ms, 810_000);
      assert.match(limit.source, /cloud container/);
    }
  }
  const longer = { ...cloud, STORYTREE_UNIT_LIMIT_MS: "840000" };
  for (const limit of [forUnit(longer), forNamed(longer)]) assert.deepEqual(limit, { ms: 840_000, source: "STORYTREE_UNIT_LIMIT_MS" });
  for (const elsewhere of [{}, { CLAUDE_CODE_REMOTE: "false" }]) {
    assert.deepEqual(forUnit(elsewhere), { ms: UNIT_LIMIT_MS, source: "default" });
    assert.equal(forNamed(elsewhere).ms, UNIT_LIMIT_MS);
    const given = { ...elsewhere, STORYTREE_UNIT_LIMIT_MS: "360000" };
    for (const limit of [forUnit(given), forNamed(given)]) assert.deepEqual(limit, { ms: 360_000, source: "STORYTREE_UNIT_LIMIT_MS" });
  }
});

test("4.52 · in a cloud container a learned deadline under the cloud default gives way to it and the row says so, and a longer learned one stands, for a unit and for named files", (t) => {
  const unit = "packages/cli";
  const limits = (slowest, env) => {
    const given = { home: history(t, passes(unit, ...Array(5).fill(slowest))), ...machine, env };
    return [unitLimit(unit, given), unitRun.namedFilesLimit([`${unit}/src/run.test.ts`], given).unit];
  };
  const set = { ...cloud, STORYTREE_UNIT_LIMIT_MS: "360000" };
  for (const [slowest, env, learned] of [[50_000, cloud, 100], [357_000, set, 714]]) {
    const [own, named] = limits(slowest, env);
    assert.equal(own.ms, 810_000);
    assert.match(own.source, /cloud container/);
    assert.match(own.source, new RegExp(`above its learned ${learned} s`));
    assert.equal(named.ms, 810_000);
    assert.match(named.source, /cloud container/);
  }
  assert.deepEqual(limits(420_000, set), [{ ms: 840_000, source: "learned" }, { ms: 840_000, source: `learned for ${unit}` }]);
});

test("4.52 · a STORYTREE_UNIT_LIMIT_MS that is not a finite positive number is ignored: the default stands, and in a cloud container 810 s", (t) => {
  const home = history(t);
  const forUnit = (env) => unitLimit("cli", { home, ...machine, env });
  for (const value of ["soon", "-5", "Infinity"]) {
    assert.deepEqual(forUnit({ STORYTREE_UNIT_LIMIT_MS: value }), { ms: UNIT_LIMIT_MS, source: "default" }, value);
    const inCloud = forUnit({ ...cloud, STORYTREE_UNIT_LIMIT_MS: value });
    assert.equal(inCloud.ms, 810_000, value);
    assert.match(inCloud.source, /cloud container/, value);
  }
});

test("4.17 · the timing history keeps each unit's most recent rows on each machine, so a history carried from run to run stays small", (t) => {
  const home = history(t, [...Array.from({ length: TIMING_ROWS_KEPT + 5 }, (_, i) => ["cli", "pass", 1_000 + i]), ...passes("forest", 7_000)]);
  const rows = () => readFileSync(path.join(home, "test-timings.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const before = rows().length;
  recordTimings({ forest: { result: "pass", ms: 8_000 } }, { home, trimAt: before });
  const kept = rows();
  assert.deepEqual(kept.filter((row) => row.unit === "cli").map((row) => row.ms), Array.from({ length: TIMING_ROWS_KEPT }, (_, i) => 1_005 + i), "the oldest rows go first");
  assert.deepEqual(kept.filter((row) => row.unit === "forest").map((row) => row.ms), [7_000, 8_000]);
  recordTimings({ forest: { result: "pass", ms: 9_000 } }, { home });
  assert.equal(rows().length, kept.length + 1, "under its size the history is only added to");
});

test("with enough passes, a unit's deadline is twice its slowest recent pass, never under the floor", (t) => {
  const home = history(t, [...passes("session-management", 60_000, 165_000, 61_000, 70_000, 90_000), ...passes("arc-surface", 2_000, 18_000, 2_000, 2_500, 3_000)]);
  assert.deepEqual(unitLimit("session-management", { home, ...machine }), { ms: 330_000, source: "learned" });
  assert.deepEqual(unitLimit("arc-surface", { home, ...machine }), { ms: UNIT_LIMIT_FLOOR_MS, source: "learned" });
});

test("only recent passes count, so a unit that got faster gets a tighter deadline", (t) => {
  const home = history(t, [...passes("cli", 115_000), ...Array.from({ length: 20 }, () => ["cli", "pass", 40_000])]);
  assert.equal(unitLimit("cli", { home, ...machine }).ms, 80_000);
});

test("each kill since the unit last passed doubles its next deadline, up to the ceiling", (t) => {
  const home = history(t, [...passes("cli", 50_000, 50_000, 50_000, 50_000, 50_000), ["cli", "fail", 100_000, true]]);
  assert.deepEqual(unitLimit("cli", { home, ...machine }), { ms: 200_000, source: "learned, grown after 1 kill" });
  const stuck = history(t, Array.from({ length: 6 }, () => ["cli", "fail", 180_000, true]));
  assert.deepEqual(unitLimit("cli", { home: stuck, ...machine }), { ms: UNIT_LIMIT_CEILING_MS, source: "default, grown after 6 kills" });
  const healed = history(t, [...passes("cli", 50_000, 50_000, 50_000, 50_000), ["cli", "fail", 100_000, true], ["cli", "pass", 150_000]]);
  assert.deepEqual(unitLimit("cli", { home: healed, ...machine }), { ms: 300_000, source: "learned" }, "a pass after the kill joins the history and the growth ends");
});

test("4.10 · a unit's deadline is learned only from runs that tested as many units at once, and each run records how many", (t) => {
  const home = history(t, passes("cli", 50_000, 50_000, 50_000, 50_000, 50_000));
  assert.deepEqual(unitLimit("cli", { home, ...machine }), { ms: 100_000, source: "learned" }, "rows from before jobs were recorded ran one at a time");
  assert.deepEqual(unitLimit("cli", { home, ...machine, jobs: 3 }), { ms: UNIT_LIMIT_MS, source: "default" }, "a unit alone is no measure of it beside others");
  const at = new Date().toISOString();
  const shared = Array.from({ length: 5 }, () => JSON.stringify({ at, platform: "win32", arch: "arm64", unit: "cli", result: "pass", ms: 80_000, timedOut: false, jobs: 3 }));
  writeFileSync(path.join(home, "test-timings.jsonl"), `${shared.join("\n")}\n`, { flag: "a" });
  assert.deepEqual(unitLimit("cli", { home, ...machine, jobs: 3 }), { ms: 160_000, source: "learned" });
  assert.deepEqual(unitLimit("cli", { home, ...machine }), { ms: 100_000, source: "learned" });
  const recorded = mkdtempSync(path.join(tmpdir(), "unit-run-home-"));
  t.after(() => removeTemp(recorded));
  recordTimings({ cli: { result: "pass", ms: 1 } }, { home: recorded, jobs: 3 });
  assert.equal(JSON.parse(readFileSync(path.join(recorded, "test-timings.jsonl"), "utf8")).jobs, 3);
});

test("4.13 · a unit with too few passes at this concurrency is never given less than twice its slowest recent pass at any", (t) => {
  const slow = history(t, [["session-management", "fail", 180_000, true], ...passes("session-management", 233_000)]);
  assert.deepEqual(unitLimit("session-management", { home: slow, ...machine }), { ms: 466_000, source: "twice its slowest pass, too few to learn from" });
  const alone = history(t, passes("cli", 160_000, 226_000, 150_000, 140_000, 133_000));
  assert.deepEqual(unitLimit("cli", { home: alone, ...machine, jobs: 2 }), { ms: 452_000, source: "twice its slowest pass, too few to learn from" }, "beside others it is no faster than alone");
  assert.deepEqual(unitLimit("cli", { home: alone, ...machine, jobs: 2, env: { STORYTREE_UNIT_LIMIT_MS: "600000" } }), { ms: 600_000, source: "STORYTREE_UNIT_LIMIT_MS" }, "the run's default when that is longer");
});

test("4.10 · a unit run beside others prints nothing and gives back its whole output, its last line included", async (t) => {
  const root = fixture(t, {
    "talks.test.mjs": `import { test } from "node:test";
test("speaks", () => { console.log("said on stdout"); console.error("said on stderr"); });
process.on("exit", () => process.stdout.write("last words\\n"));`,
  });
  let spawned;
  const result = await runUnit({ root, files: ["talks.test.mjs"], env: process.env, hold: true, onSpawn: (child) => (spawned = child) });
  assert.equal(result.code, 0);
  assert.equal(spawned.stdio[1] !== null && spawned.stdio[2] !== null, true, "its output went to pipes, not this terminal");
  for (const words of ["said on stdout", "said on stderr", "speaks", "last words"]) assert.match(result.output, new RegExp(words));
});

test("any agent can set a unit's deadline on this machine with a reason, and clear it", (t) => {
  const home = history(t, passes("cli", 50_000, 50_000, 50_000, 50_000, 50_000));
  assert.throws(() => setUnitLimit("cli", 300_000, { home, reason: " " }), /reason/);
  setUnitLimit("cli", 300_000, { home, reason: "two gates at once on this laptop" });
  assert.deepEqual(unitLimit("cli", { home, ...machine }), { ms: 300_000, source: "set: two gates at once on this laptop" });
  clearUnitLimit("cli", { home });
  assert.equal(unitLimit("cli", { home, ...machine }).source, "learned");
});

test("a unit's row gives its time, its deadline and where the deadline came from", () => {
  assert.equal(unitReason({ ms: 12_345, timedOut: false, unitLimitMs: 80_000, limitSource: "learned" }, "/"), "12.3 s (limit 80 s, learned)");
  assert.match(unitReason({ ms: 80_100, timedOut: true, running: [], unitLimitMs: 80_000, limitSource: "learned" }, "/"), /timed out after 80\.1 s \(limit 80 s, learned\), killed/);
});

test("4.32 · a unit's row counts the tests it skipped, so a skip is seen in the results table", async (t) => {
  const root = fixture(t, {
    "skips.test.mjs": `import { test } from "node:test";
test("runs", () => {});
test("skipped by option", { skip: "flaky: increment_x" }, () => {});
test("skipped from inside", (t) => t.skip("platform:win32: needs Windows"));
test("left to do", { todo: "not yet" }, () => {});`,
    "plain.test.mjs": `import { test } from "node:test";\ntest("runs", () => {});`,
  });
  const skipping = await runUnit({ root, files: ["skips.test.mjs"], env: process.env, stdio: "ignore" });
  assert.equal(skipping.code, 0);
  assert.match(unitReason(skipping, root), /^\d+\.\d s, 2 skipped$/);
  const plain = await runUnit({ root, files: ["plain.test.mjs"], env: process.env, stdio: "ignore" });
  assert.doesNotMatch(unitReason(plain, root), /skipped/, "a unit that skipped nothing says nothing of skips");
});

function testHistory(t, rows) {
  const home = mkdtempSync(path.join(tmpdir(), "unit-run-tests-"));
  t.after(() => removeTemp(home));
  const at = "2026-10-24T00:00:00.000Z";
  const lines = rows.map(([file, name, result, ms, timedOut = false]) => JSON.stringify({ at, platform: "win32", arch: "arm64", file, test: name, result, ms, timedOut }));
  writeFileSync(path.join(home, "test-timings.jsonl"), `${lines.join("\n")}\n`);
  return home;
}
const real = "packages/voice/src/real.test.ts";
const testPasses = (file, name, ...ms) => ms.map((each) => [file, name, "pass", each]);

test("4.24 · a test's limit is three times its slowest recent pass on this machine, never under 60 s; with fewer than five passes it keeps 60 s", (t) => {
  const home = testHistory(t, [...testPasses(real, "1.1 › answers", 36_000, 50_000, 41_000, 44_000, 39_000), ...testPasses(real, "1.2 · rings", 19_000, 20_000, 18_000, 19_000, 18_500), ...testPasses(real, "1.3 · new", 50_000, 50_000)]);
  assert.deepEqual(testLimit(real, "1.1 › answers", { home, ...machine }), { ms: 150_000, source: "learned" });
  assert.deepEqual(testLimit(real, "1.2 · rings", { home, ...machine }), { ms: TEST_LIMIT_MS, source: "learned" }, "never under 60 s");
  assert.deepEqual(testLimit(real, "1.3 · new", { home, ...machine }), { ms: TEST_LIMIT_MS, source: "default" });
  assert.deepEqual(testLimit(real, "never seen", { home, ...machine }), { ms: TEST_LIMIT_MS, source: "default" });
  assert.equal(testLimit(real, "1.1 › answers", { home, platform: "linux", arch: "x64" }).ms, TEST_LIMIT_MS, "another machine's times are not this one's");
});

test("4.24 · each timeout at its limit since a test last passed doubles its next limit, up to the ceiling, and its next pass ends the growth", (t) => {
  const timedOut = (ms) => [real, "1.1 › answers", "fail", ms, true];
  const home = testHistory(t, [...testPasses(real, "1.1 › answers", 50_000, 50_000, 50_000, 50_000, 50_000), timedOut(150_000)]);
  assert.deepEqual(testLimit(real, "1.1 › answers", { home, ...machine }), { ms: 300_000, source: "learned, grown after 1 timeout" });
  const fresh = testHistory(t, [timedOut(60_000), timedOut(120_000)]);
  assert.deepEqual(testLimit(real, "1.1 › answers", { home: fresh, ...machine }), { ms: 240_000, source: "default, grown after 2 timeouts" }, "a test with no history grows too");
  const stuck = testHistory(t, Array.from({ length: 6 }, () => timedOut(60_000)));
  assert.equal(testLimit(real, "1.1 › answers", { home: stuck, ...machine }).ms, UNIT_LIMIT_CEILING_MS);
  const healed = testHistory(t, [...testPasses(real, "1.1 › answers", 50_000, 50_000, 50_000, 50_000, 50_000), timedOut(150_000), [real, "1.1 › answers", "pass", 160_000]]);
  assert.deepEqual(testLimit(real, "1.1 › answers", { home: healed, ...machine }), { ms: 480_000, source: "learned" }, "the pass joins the history and the growth ends");
});

test("4.24 · a unit's tests run under the largest of its tests' limits, naming the test it came from; a unit with none learned keeps 60 s", (t) => {
  const home = testHistory(t, [...testPasses(real, "1.1 › answers", 50_000, 50_000, 50_000, 50_000, 50_000), ...testPasses("packages/voice/src/door.test.ts", "1.9 · hangs up", 30_000, 30_000, 30_000, 30_000, 30_000), ...testPasses("packages/voice-extra/src/a.test.ts", "slower", 90_000, 90_000, 90_000, 90_000, 90_000)]);
  assert.deepEqual(unitTestLimit("packages/voice", { home, ...machine }), { ms: 150_000, source: `learned for ${real} › 1.1 › answers` });
  assert.deepEqual(unitTestLimit("packages/cli", { home, ...machine }), { ms: TEST_LIMIT_MS, source: "default" });
  assert.deepEqual(unitTestLimit(real, { home, ...machine }), { ms: 150_000, source: `learned for ${real} › 1.1 › answers` }, "a file run alone is a unit of its own");
});

function namedHistory(t, units, tests = []) {
  const home = history(t, units);
  const at = "2026-12-02T00:00:00.000Z";
  const lines = tests.map(([file, name, result, ms, timedOut = false]) => JSON.stringify({ at, platform: "win32", arch: "arm64", file, test: name, result, ms, timedOut }));
  if (lines.length > 0) writeFileSync(path.join(home, "test-timings.jsonl"), `${lines.join("\n")}\n`, { flag: "a" });
  return home;
}
const smoke = "packages/forest/src/view/desktop-renderer-smoke.test.ts";
const unitRows = [...passes("packages/forest", ...Array(5).fill(200_000)), ...passes(smoke, ...Array(5).fill(100_000)), ...passes("packages/cli", ...Array(5).fill(300_000)), ...passes("packages/voice", ...Array(5).fill(50_000))];

test("4.37 · files named on the command line take the deadline of the unit each belongs to: the most specific unit in this machine's history that is the file or a folder holding it, and the largest of them", (t) => {
  const home = namedHistory(t, unitRows);
  const limit = (files, env = {}) => unitRun.namedFilesLimit(files, { home, ...machine, env }).unit;
  const folder = limit(["packages/forest/src/other.test.ts"]);
  assert.equal(folder.ms, 400_000);
  assert.match(folder.source, /packages\/forest(?![-\w/])/);
  const own = limit([smoke]);
  assert.equal(own.ms, 200_000, "a file with a unit of its own takes that, not its folder's");
  assert.match(own.source, /desktop-renderer-smoke\.test\.ts/);
  const both = ["packages/forest/src/other.test.ts", "packages/cli/src/run.test.ts"];
  for (const files of [both, both.toReversed()]) {
    const largest = limit(files);
    assert.equal(largest.ms, 600_000);
    assert.match(largest.source, /packages\/cli/);
  }
  assert.equal(limit(["packages/voice/src/a.test.ts", "packages/forest/src/other.test.ts"]).ms, 400_000);
  assert.equal(limit(["packages/voice/src/a.test.ts"]).ms, UNIT_LIMIT_MS, "never under the default deadline");
  assert.equal(limit(["packages/voice/src/a.test.ts"], { STORYTREE_UNIT_LIMIT_MS: "360000" }).ms, 360_000, "nor under the run's own default");
  assert.equal(limit(["packages/forest-extra/src/a.test.ts"]).ms, UNIT_LIMIT_MS, "a folder whose name only begins like a unit's is not in it");
});

test("4.37 · files named on the command line take the largest learned test limit among those files only, not their unit's other files", (t) => {
  const door = "packages/voice/src/door.test.ts";
  const big = "packages/voice/src/big.test.ts";
  const home = namedHistory(t, unitRows, [...testPasses(real, "1.1 › answers", ...Array(5).fill(50_000)), ...testPasses(door, "1.9 · hangs up", ...Array(5).fill(30_000)), ...testPasses(big, "2.1 · huge", ...Array(5).fill(90_000))]);
  for (const files of [[real, door], [door, real]]) {
    const limit = unitRun.namedFilesLimit(files, { home, ...machine }).test;
    assert.equal(limit.ms, 150_000);
    assert.match(limit.source, /1\.1 › answers/);
  }
  assert.equal(unitRun.namedFilesLimit([door], { home, ...machine }).test.ms, 90_000);
  assert.deepEqual(unitRun.namedFilesLimit(["packages/cli/src/run.test.ts"], { home, ...machine }).test, { ms: TEST_LIMIT_MS, source: "default" });
});

test("4.37 · files named on the command line with nothing learned keep the default deadline and its row says STORYTREE_UNIT_LIMIT_MS raises it; with that set it is that value", (t) => {
  const home = namedHistory(t, []);
  const bare = unitRun.namedFilesLimit(["packages/cli/src/run.test.ts"], { home, ...machine }).unit;
  assert.equal(bare.ms, UNIT_LIMIT_MS);
  assert.match(bare.source, /^default/);
  assert.match(bare.source, /STORYTREE_UNIT_LIMIT_MS/);
  assert.equal(unitRun.namedFilesLimit(["packages/cli/src/run.test.ts"], { home, ...machine, env: { STORYTREE_UNIT_LIMIT_MS: "360000" } }).unit.ms, 360_000);
});

test("4.37 · in a cloud container, files named on the command line with nothing learned have a row that names the cloud container and says STORYTREE_UNIT_LIMIT_MS raises it", (t) => {
  const home = namedHistory(t, []);
  for (const env of [cloud, { ...cloud, STORYTREE_UNIT_LIMIT_MS: "360000" }]) {
    const { source } = unitRun.namedFilesLimit(["packages/cli/src/run.test.ts"], { home, ...machine, env }).unit;
    assert.match(source, /cloud container/);
    assert.match(source, /STORYTREE_UNIT_LIMIT_MS raises it/);
  }
});

test("4.24 · a run records the tests that could need more than 60 s, and every run of a test it already holds, kept per test; units' own rows are unchanged", (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "unit-run-tests-"));
  t.after(() => removeTemp(home));
  const rows = () => readFileSync(path.join(home, "test-timings.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  recordTimings({ "packages/voice": { result: "pass", ms: 200_000 } }, { home, tests: [
    { file: real, name: "slow", result: "pass", ms: 36_000, timedOut: false },
    { file: real, name: "fast", result: "pass", ms: 400, timedOut: false },
    { file: real, name: "stuck", result: "fail", ms: 60_000, timedOut: true },
    { file: real, name: "broken", result: "fail", ms: 100, timedOut: false },
  ] });
  recordTimings({}, { home, tests: [{ file: real, name: "stuck", result: "pass", ms: 1_000, timedOut: false }, { file: real, name: "fast", result: "pass", ms: 500, timedOut: false }] });
  assert.deepEqual(rows().filter((row) => row.test !== undefined).map(({ file, test: name, result, ms, timedOut }) => [file, name, result, ms, timedOut]), [
    [real, "slow", "pass", 36_000, false],
    [real, "stuck", "fail", 60_000, true],
    [real, "stuck", "pass", 1_000, false],
  ], "a fast pass can never lift a limit above 60 s, so it is kept only for a test already held");
  assert.equal(rows().filter((row) => row.unit === "packages/voice").length, 1);
  assert.deepEqual([...recentPassTimes({ home })], [["packages/voice", 200_000]], "test rows are no unit's");

  writeFileSync(path.join(home, "test-timings.jsonl"), "");
  recordTimings({}, { home, tests: Array.from({ length: TIMING_ROWS_KEPT + 3 }, (_, i) => ({ file: real, name: "slow", result: "pass", ms: 30_000 + i, timedOut: false })) });
  recordTimings({ "packages/cli": { result: "pass", ms: 1_000 } }, { home, trimAt: 1 });
  assert.equal(rows().filter((row) => row.test === "slow").length, TIMING_ROWS_KEPT, "trimmed per test");
  assert.equal(rows().filter((row) => row.unit === "packages/cli").length, 1, "no unit's rows lost to the tests'");
});

test("4.24 · a unit gives back each test it ran, by its full name, with its time and whether it timed out at the limit; a test's own longer timeout still holds", { timeout: 60_000 }, async (t) => {
  const root = fixture(t, {
    "src/limits.test.mjs": `import { describe, it, test } from "node:test";
describe("outer", () => { it("inner", () => {}); });
test("parent", async (t) => { await t.test("child", () => {}); });
test("too slow", () => new Promise(() => { setInterval(() => {}, 1000); }));
test("its own limit", { timeout: 10_000 }, () => new Promise((resolve) => setTimeout(resolve, 600)));
test.skip("skipped", () => {});`,
  });
  const { closed, options } = captured();
  const result = await runUnit({ root, files: ["src/limits.test.mjs"], env: process.env, testLimitMs: 300, unitLimitMs: 30_000, ...options });
  await closed;
  const ran = Object.fromEntries(result.tests.map(({ file, name, result: outcome, timedOut }) => [name, { file, outcome, timedOut }]));
  const file = "src/limits.test.mjs";
  assert.deepEqual(ran, {
    "outer › inner": { file, outcome: "pass", timedOut: false },
    outer: { file, outcome: "pass", timedOut: false },
    "parent › child": { file, outcome: "pass", timedOut: false },
    parent: { file, outcome: "pass", timedOut: false },
    "too slow": { file, outcome: "fail", timedOut: true },
    "its own limit": { file, outcome: "pass", timedOut: false },
  }, "its own 10 s held over the run's 0.3 s, which a 0.6 s wait would cross");
});

test("4.24 · a unit whose test timed out at a learned limit names the test, the limit and where it came from", () => {
  const reason = unitReason({ ms: 160_000, timedOut: false, unitLimitMs: 360_000, limitSource: "learned", testLimitMs: 150_000, testLimitSource: `learned for ${real} › 1.1 › answers`, tests: [{ file: real, name: "1.1 › answers", result: "fail", ms: 150_010, timedOut: true }] }, "/");
  assert.equal(reason, `160.0 s (limit 360 s, learned); timed out at the per-test limit of 150 s (learned for ${real} › 1.1 › answers): ${real} › 1.1 › answers`);
  assert.equal(unitReason({ ms: 61_000, timedOut: false, unitLimitMs: 180_000, testLimitMs: 60_000, testLimitSource: "default", tests: [{ file: real, name: "x", result: "fail", ms: 60_001, timedOut: true }] }, "/"), `61.0 s; timed out at the per-test limit of 60 s (default): ${real} › x`);
});

const suite = (what) => Array.from({ length: 8 }, (_, i) => `test("${what} ${i}", () => {});\n`).join("");

function testRepository(t, files) {
  const root = fixture(t, files);
  const commit = () => {
    git(root, "add", "-A");
    git(root, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "step");
  };
  git(root, "init", "-q", "-b", "main");
  commit();
  const move = (from, to, added = "") => {
    write(root, to, `${readFileSync(path.join(root, from), "utf8")}${added}`);
    rmSync(path.join(root, from));
  };
  return { root, commit, move };
}

const before = "packages/forest/src/view/edge-marker.test.ts";
const after = "packages/map-renderer/src/map/edge-marker.test.ts";

test("4.43 · a test whose file was moved, once or several times, keeps the limit its passes and timeouts under the old paths earned, in a unit run and for files named on the command line", (t) => {
  const [first, second, last] = ["packages/voice/src/a.test.ts", "packages/voice/src/b.test.ts", "packages/cli/src/c.test.ts"];
  const { root, commit, move } = testRepository(t, { [before]: suite("marker"), [first]: suite("chain") });
  move(before, after, `test("added with the move", () => {});\n`);
  commit();
  move(first, second);
  commit();
  move(second, last);
  commit();
  const home = testHistory(t, [
    ...testPasses(before, "marked", 50_000, 50_000, 50_000, 50_000), ...testPasses(after, "marked", 40_000),
    ...testPasses(first, "chained", 30_000, 30_000), ...testPasses(second, "chained", 45_000, 30_000), ...testPasses(last, "chained", 20_000),
    ...testPasses(first, "slowed", 50_000, 50_000, 50_000, 50_000, 50_000), [last, "slowed", "fail", 150_000, true],
  ]);
  const moves = unitRun.movedTestFiles?.(root, { home });
  const moved = { home, ...machine, moves };
  assert.deepEqual(testLimit(after, "marked", moved), { ms: 150_000, source: "learned" });
  assert.deepEqual(testLimit(last, "chained", moved), { ms: 135_000, source: "learned" });
  assert.deepEqual(testLimit(last, "slowed", moved), { ms: 300_000, source: "learned, grown after 1 timeout" });
  assert.deepEqual(unitTestLimit("packages/map-renderer", moved), { ms: 150_000, source: `learned for ${after} › marked` });
  assert.deepEqual(unitTestLimit("packages/cli", moved), { ms: 300_000, source: `learned, grown after 1 timeout for ${last} › slowed` });
  assert.deepEqual(unitRun.namedFilesLimit([after], moved).test, { ms: 150_000, source: `learned for ${after} › marked` });
  assert.deepEqual(moves, new Map([[before, after], [first, last], [second, last]]));
});

test("4.43 · a run of a moved test at its new path is recorded as a run of a test already held", (t) => {
  const { root, commit, move } = testRepository(t, { [before]: suite("marker") });
  move(before, after);
  commit();
  const home = fixture(t, {});
  const run = (file, name, ms) => ({ file, name, result: "pass", ms, timedOut: false });
  recordTimings({}, { home, tests: [run(before, "held", 36_000)] });
  recordTimings({}, { home, tests: [run(after, "held", 400), run(after, "never held", 400)], moves: unitRun.movedTestFiles?.(root, { home }) });
  const rows = readFileSync(path.join(home, "test-timings.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows.map(({ file, test: name, ms }) => [file, name, ms]), [[before, "held", 36_000], [after, "held", 400]]);
});

test("4.43 · a path that is in the checkout again keeps its own rows", (t) => {
  const [reused, elsewhere] = ["packages/voice/src/reused.test.ts", "packages/cli/src/elsewhere.test.ts"];
  const [returned, away] = ["packages/voice/src/returned.test.ts", "packages/voice/src/away.test.ts"];
  const { root, commit, move } = testRepository(t, { [reused]: suite("reused"), [returned]: suite("returned") });
  move(reused, elsewhere);
  move(returned, away);
  commit();
  move(away, returned);
  commit();
  write(root, reused, suite("a new file at the old path"));
  const home = testHistory(t, [
    ...testPasses(reused, "stays", 50_000, 50_000, 50_000, 50_000, 50_000),
    ...testPasses(returned, "came back", 30_000, 30_000), ...testPasses(away, "came back", 45_000, 30_000, 30_000),
  ]);
  const moves = unitRun.movedTestFiles?.(root, { home });
  const moved = { home, ...machine, moves };
  assert.deepEqual(testLimit(returned, "came back", moved), { ms: 135_000, source: "learned" });
  assert.deepEqual(testLimit(reused, "stays", moved), { ms: 150_000, source: "learned" });
  assert.deepEqual(testLimit(elsewhere, "stays", moved), { ms: TEST_LIMIT_MS, source: "default" });
  assert.deepEqual(moves, new Map([[away, returned]]));
});

test("4.43 · with no git, no repository or no rename recorded, a test's rows stay under the path they were kept at and the test at the new path has 60 s", (t) => {
  const rows = testPasses(before, "marked", 50_000, 50_000, 50_000, 50_000, 50_000);
  const stays = (root, why) => {
    const home = testHistory(t, rows);
    const moves = unitRun.movedTestFiles?.(root, { home });
    assert.deepEqual(moves, new Map(), why);
    assert.deepEqual(testLimit(after, "marked", { home, ...machine, moves }), { ms: TEST_LIMIT_MS, source: "default" }, why);
    assert.deepEqual(testLimit(before, "marked", { home, ...machine, moves }), { ms: 150_000, source: "learned" }, why);
  };
  stays(fixture(t, { [after]: suite("marker") }), "no repository");

  const unrecorded = testRepository(t, { [before]: suite("marker") });
  rmSync(path.join(unrecorded.root, before));
  write(unrecorded.root, after, suite("another file"));
  unrecorded.commit();
  stays(unrecorded.root, "no rename recorded");

  const renamed = testRepository(t, { [before]: suite("marker") });
  renamed.move(before, after);
  renamed.commit();
  assert.deepEqual(unitRun.movedTestFiles?.(renamed.root, { home: testHistory(t, rows) }), new Map([[before, after]]), "with git, this rename is found");
  const searched = process.env.PATH;
  process.env.PATH = fixture(t, {});
  try {
    stays(renamed.root, "no git");
  } finally {
    process.env.PATH = searched;
  }
});

test("4.43 · pnpm test runs a moved test under the limit its passes under the old path earned, in its unit and named on the command line, and records its unit's run as one of a test already held", (t) => {
  const from = "packages/old/src/moved.test.mjs";
  const to = "packages/new/src/moved.test.mjs";
  const { root, commit, move } = testRepository(t, {
    "package.json": JSON.stringify({ name: "fixture", private: true }),
    ".gitignore": ".pgtest/\n",
    "packages/new/package.json": JSON.stringify({ name: "@x/new" }),
    [from]: `import { test } from "node:test";\ntest("9.1 · moved", () => console.log("given " + process.execArgv.findLast((arg) => arg.startsWith("--test-timeout="))));\n`,
  });
  move(from, to);
  commit();
  const home = fixture(t, {});
  const timings = path.join(home, "test-timings.jsonl");
  const passed = { at: "2026-10-24T00:00:00.000Z", platform: process.platform, arch: process.arch, file: from, test: "9.1 · moved", result: "pass", ms: 50_000, timedOut: false };
  writeFileSync(timings, `${JSON.stringify(passed)}\n`.repeat(5));
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_TEST_PG_URL: "postgres://unused" };
  for (const name of ["STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "STORYTREE_TEST_DEADLINE", "NODE_TEST_CONTEXT"]) delete env[name];
  const harness = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;
  const pnpmTest = (argv) => {
    const entry = `const { testCommand } = await import(${JSON.stringify(harness)}); testCommand({ argv: ${JSON.stringify(argv)}, root: ${JSON.stringify(root)} });`;
    const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], { cwd: repoRoot, env, encoding: "utf8", timeout: 40_000 });
    const output = `${run.stdout}${run.stderr}`;
    assert.equal(run.status, 0, output);
    return output;
  };

  assert.match(pnpmTest([to]), /given --test-timeout=150000\b/, "named on the command line");
  assert.match(pnpmTest(["--full"]), /given --test-timeout=150000\b/, "in its unit");
  const held = readFileSync(timings, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((row) => row.file === to);
  assert.deepEqual(held.map(({ test: name, result }) => [name, result]), [["9.1 · moved", "pass"]]);
});

test("4.1 a run of named files past its deadline says it was killed, naming the test still running", async (t) => {
  const dir = fixture(t, {
    "hangs.test.mjs": `import { test } from "node:test";\ntest("never ends", () => new Promise(() => { setInterval(() => {}, 1000); }));`,
  });
  const repo = fileURLToPath(new URL("../../..", import.meta.url));
  const env = { ...process.env, STORYTREE_HOME: path.join(dir, "home"), STORYTREE_TEST_PG_URL: "postgres://unused", STORYTREE_UNIT_LIMIT_MS: "3000" };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  delete env.CLAUDE_CODE_REMOTE;
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--import", "tsx", "packages/base-dev-loop/src/test.mjs", path.join(dir, "hangs.test.mjs")], { cwd: repo, env, encoding: "utf8", timeout: 40_000 });
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 1, output);
  assert.match(output, /test harness: .*timed out after .*limit 3(\.0)? s.*killed; still running: .*hangs\.test\.mjs › never ends/);
});

function harnessRun(t, files, { deadline, home, hold, timeout = 40_000 }) {
  const dir = fixture(t, files);
  let entry = "packages/base-dev-loop/src/test.mjs";
  if (hold !== undefined) {
    entry = path.join(dir, "entry.mjs");
    writeFileSync(entry, `import { testCommand } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href)};\ntestCommand({ hold: ${hold} });\n`);
  }
  const repo = fileURLToPath(new URL("../../..", import.meta.url));
  const env = { ...process.env, STORYTREE_HOME: home ?? path.join(dir, "home"), STORYTREE_TEST_PG_URL: "postgres://unused", STORYTREE_TEST_DEADLINE: String(deadline) };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  delete env.NODE_TEST_CONTEXT;
  const files_ = Object.keys(files).map((name) => path.join(dir, name));
  const run = spawnSync(process.execPath, ["--import", "tsx", entry, ...files_], { cwd: repo, env, encoding: "utf8", timeout });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

test("4.1 a run given a deadline cuts the unit it is running to the time left, naming the test still running", { timeout: 180_000 }, (t) => {
  const marks = mkdtempSync(path.join(tmpdir(), "unit-run-mark-"));
  t.after(() => removeTemp(marks));
  let run;
  for (const budget of [4, 8, 16, 32]) {
    const marker = path.join(marks, `started-${budget}`);
    const deadline = Math.ceil(Date.now() / 1000) + budget;
    run = harnessRun(t, {
      "hangs.test.mjs": `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\ntest("never ends", () => { writeFileSync(${JSON.stringify(marker)}, String(Date.now())); return new Promise(() => { setInterval(() => {}, 1000); }); });`,
    }, { deadline, timeout: budget * 1000 + 40_000 });
    const at = existsSync(marker) ? Number(readFileSync(marker, "utf8")) : 0;
    if (at > 0 && at < deadline * 1000 - 2000) break;
  }
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /test harness: .*timed out after .*cut to the run's deadline\), killed; still running: .*hangs\.test\.mjs › never ends/);
});

test("4.1 a run stalled outside any unit past its deadline names where it stalled and ends", (t) => {
  const run = harnessRun(t, { "passes.test.mjs": `import { test } from "node:test";\ntest("passes", () => {});` }, { deadline: Math.floor((Date.now() - DEADLINE_GRACE_MS) / 1000) + 2, hold: "() => new Promise(() => { setInterval(() => {}, 1000); })" });
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /test harness: past the run's deadline .* while waiting for the heavy-run lock; ending the run/);
});

test("4.29 · a run of files named on the command line tells its hold its scope is files, so the hold can let it pass the full runs' queue", (t) => {
  const run = harnessRun(t, { "passes.test.mjs": `import { test } from "node:test";\ntest("passes", () => {});` }, { deadline: Math.floor(Date.now() / 1000) + 60, hold: "(options) => { console.log(`hold taken for scope: ${options.scope}`); return () => {}; }" });
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /hold taken for scope: files/);
});

test("4.41 · a test command's completion waits for its asynchronous run-hold release to finish", { timeout: 60_000 }, (t) => {
  const dir = fixture(t, { "passes.test.mjs": `import { test } from "node:test";\ntest("passes", () => {});` });
  const entry = path.join(dir, "entry.mjs");
  const repo = fileURLToPath(new URL("../../..", import.meta.url));
  writeFileSync(entry, `
import assert from "node:assert/strict";
import { testCommand } from ${JSON.stringify(pathToFileURL(path.join(repo, "packages/base-dev-loop/src/test.mjs")).href)};
let releaseStarted;
const started = new Promise((resolve) => { releaseStarted = resolve; });
let finishRelease;
const finishing = new Promise((resolve) => { finishRelease = resolve; });
const events = [];
const running = testCommand({ argv: [${JSON.stringify(path.join(dir, "passes.test.mjs"))}], root: ${JSON.stringify(repo)}, hold: async () => async () => {
  events.push("release started");
  releaseStarted();
  await finishing;
  events.push("release finished");
} });
const completion = Promise.resolve(running).then(() => events.push("completed"));
await started;
await new Promise((resolve) => setImmediate(resolve));
assert.deepEqual(events, ["release started"], "the test command completed while its run-hold release was pending");
finishRelease();
await completion;
assert.deepEqual(events, ["release started", "release finished", "completed"]);
console.log(JSON.stringify(events));
`);
  const env = { ...process.env, STORYTREE_HOME: path.join(dir, "home"), STORYTREE_TEST_PG_URL: "postgres://unused", STORYTREE_TEST_DEADLINE: String(Math.floor(Date.now() / 1000) + 45) };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--import", "tsx", entry], { cwd: repo, env, encoding: "utf8", timeout: 40_000 });
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, output);
  assert.match(output, /\["release started","release finished","completed"\]/, output);
});

test("4.30 · on macOS a unit killed at its own deadline runs once more, and its row says its first try timed out", async () => {
  const killed = { code: 1, ms: 360_200, timedOut: true, running: [{ file: "/r/forest/planet-turn.test.ts", name: "3.86 · turns" }], exitHung: [], unitLimitMs: 257_000, limitSource: "learned", tests: [{ name: "3.85", result: "fail" }], unloaded: ["forest/a.test.ts"], output: "first\n" };
  const passed = { code: 0, ms: 90_000, timedOut: false, running: [], exitHung: [], unitLimitMs: 257_000, limitSource: "learned", tests: [{ name: "3.86", result: "pass" }], unloaded: [], output: "second\n" };
  const tries = (...results) => {
    const runs = [...results];
    const runOnce = async () => runs.shift();
    runOnce.count = () => results.length - runs.length;
    return runOnce;
  };

  const mac = tries(killed, passed);
  const run = await withMacRetry(mac, { platform: "darwin" });
  assert.equal(mac.count(), 2);
  assert.equal(run.code, 0);
  assert.deepEqual([run.tests, run.unloaded, run.output], [[...killed.tests, ...passed.tests], killed.unloaded, "first\nsecond\n"]);
  assert.equal((await withMacRetry(tries({ ...killed, output: undefined }, { ...passed, output: undefined }), { platform: "darwin" })).output, undefined);
  assert.equal(unitReason(run, "/r"), "first try timed out after 360.2 s (limit 257 s, learned), killed; still running: forest/planet-turn.test.ts › 3.86 · turns; second try: 90.0 s (limit 257 s, learned)");

  const twice = await withMacRetry(tries(killed, killed), { platform: "darwin" });
  assert.equal(twice.code, 1);
  assert.match(unitReason(twice, "/r"), /^first try timed out after .*; second try: timed out after 360\.2 s/);

  for (const [first, options] of [[killed, { platform: "linux" }], [killed, { platform: "win32" }], [{ ...killed, cut: true }, { platform: "darwin" }], [killed, { platform: "darwin", timeLeft: () => false }], [{ ...killed, timedOut: false, exitHung: ["/r/a.test.mjs"] }, { platform: "darwin" }], [passed, { platform: "darwin" }]]) {
    const once = tries(first, passed);
    assert.equal(await withMacRetry(once, options), first);
    assert.equal(once.count(), 1);
  }
});
