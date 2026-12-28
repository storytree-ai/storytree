import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL, fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { fixture } from "./testing/unit-run-fixtures.mjs";
import { DEFAULT_JOBS, runPool, shardPlan, shardUnits, slowestFirst, takeShard, testJobs } from "./unit-pool.mjs";
import { recordTimings } from "./unit-run.mjs";

const runner = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;

test("4.10 · a pool runs at most its jobs at once, starts the next as one ends, and starts none once stopped", async () => {
  let now = 0;
  let most = 0;
  const started = [];
  await runPool(["a", "b", "c", "d", "e"], 2, async (unit) => {
    started.push(unit);
    most = Math.max(most, ++now);
    await delay(unit === "a" ? 60 : 10);
    now--;
  });
  assert.equal(most, 2);
  assert.deepEqual(started, ["a", "b", "c", "d", "e"]);

  let stop = false;
  const ran = [];
  await runPool(["a", "b", "c", "d"], 2, async (unit) => {
    ran.push(unit);
    await delay(5);
    stop = true;
  }, { stopped: () => stop });
  assert.deepEqual(ran, ["a", "b"], "the two running finish; nothing more starts");
});

test("4.10 · units start slowest first: by this machine's recent passes, then a unit with none by the size of its tests", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "unit-pool-"));
  t.after(() => removeTemp(root));
  const tests = { "packages/small": 10, "packages/big": 5_000, "packages/mid": 500, "packages/timed": 1 };
  for (const [unit, bytes] of Object.entries(tests)) {
    mkdirSync(path.join(root, unit, "src", "deep"), { recursive: true });
    writeFileSync(path.join(root, unit, "src", "deep", "a.test.ts"), "x".repeat(bytes));
    writeFileSync(path.join(root, unit, "src", "not-a-test.ts"), "x".repeat(100_000));
  }
  writeFileSync(path.join(root, "packages", "one.test.mjs"), "x".repeat(800));
  const units = ["packages/small", "packages/big", "packages/one.test.mjs", "packages/mid", "packages/timed"];
  assert.deepEqual(slowestFirst(units, { root }), ["packages/big", "packages/one.test.mjs", "packages/mid", "packages/small", "packages/timed"]);
  const history = (unit) => ({ "packages/timed": 90_000, "packages/small": 120_000 })[unit];
  assert.deepEqual(slowestFirst(units, { root, history }), ["packages/small", "packages/timed", "packages/big", "packages/one.test.mjs", "packages/mid"]);
});

test("4.10 · how many units run at once: --jobs, else STORYTREE_TEST_JOBS, else the default, leaving a core free; anything but a whole number from 1 is refused", () => {
  const native = { platform: "linux", arch: "x64" };
  assert.deepEqual(testJobs({ env: {}, cpus: 12, ...native }), { jobs: DEFAULT_JOBS, source: "default" });
  assert.deepEqual(testJobs({ env: {}, cpus: 2, ...native }), { jobs: 1, source: "default" }, "a core is left for the Postgres and the browsers");
  assert.deepEqual(testJobs({ env: {}, cpus: 1, ...native }), { jobs: 1, source: "default" });
  assert.deepEqual(testJobs({ env: { STORYTREE_TEST_JOBS: "4" }, cpus: 2, ...native }), { jobs: 4, source: "STORYTREE_TEST_JOBS" });
  assert.deepEqual(testJobs({ flag: "1", env: { STORYTREE_TEST_JOBS: "4" } }), { jobs: 1, source: "--jobs" });
  for (const bad of ["0", "two", "1.5", ""]) assert.throws(() => testJobs({ flag: bad, env: {} }), /--jobs is a whole number/);
});

test("4.13 · where the test Postgres runs under emulation the default is one unit at a time, with the reason; --jobs and STORYTREE_TEST_JOBS still decide", () => {
  const emulated = { platform: "win32", arch: "arm64", cpus: 12 };
  const { jobs, source } = testJobs({ env: {}, ...emulated });
  assert.equal(jobs, 1);
  assert.match(source, /^default: .*emulation/);
  assert.equal(testJobs({ env: {}, platform: "win32", arch: "x64", cpus: 4 }).jobs, DEFAULT_JOBS, "Windows on x64 runs it natively");
  assert.equal(testJobs({ env: {}, platform: "darwin", arch: "arm64", cpus: 3 }).jobs, DEFAULT_JOBS, "arm64 elsewhere has a build of its own");
  assert.deepEqual(testJobs({ flag: "2", env: {}, ...emulated }), { jobs: 2, source: "--jobs" });
  assert.deepEqual(testJobs({ env: { STORYTREE_TEST_JOBS: "2" }, ...emulated }), { jobs: 2, source: "STORYTREE_TEST_JOBS" });
});

test("4.12 · a unit run alone starts only once every other unit has ended, and nothing starts beside it", async () => {
  let now = 0;
  const log = [];
  await runPool(["proof", "a", "b", "c"], 2, async (unit) => {
    log.push([unit, ++now]);
    await delay(unit === "a" ? 40 : 10);
    now--;
  }, { alone: (unit) => unit === "proof" });
  assert.deepEqual(log.map(([unit]) => unit), ["a", "b", "c", "proof"]);
  assert.equal(log.find(([unit]) => unit === "proof")[1], 1, "nothing else was running when it started");
});

test("4.23 · shards split the units longest-first onto the lightest shard, so their times are near equal; a unit with no pass weighs the known median", () => {
  const times = { "packages/cli": 330_000, "packages/a": 200_000, "packages/b": 150_000, "packages/c": 120_000, "packages/d": 60_000 };
  const units = ["packages/a", "packages/b", "packages/c", "packages/cli", "packages/d", "packages/new"];
  const shards = shardUnits(units, 2, { history: (unit) => times[unit] });
  assert.deepEqual(shards, [
    ["packages/cli", "packages/new"],
    ["packages/a", "packages/b", "packages/c", "packages/d"],
  ]);
  assert.deepEqual(shardUnits(units, 2, { history: (unit) => times[unit] }), shards, "every shard decides the same split");
  assert.deepEqual(shards.flat().toSorted(), units.toSorted(), "every unit is in exactly one shard");
  assert.deepEqual(shardUnits(["x", "y", "z"], 2), [["x", "z"], ["y"]], "with no history every unit weighs the same, in the order given");
  assert.deepEqual(shardUnits(["x"], 2), [["x"], []]);
});

test("4.23 · a shard's plan names every shard's units, one line each, and a shard with none says so", () => {
  assert.equal(shardPlan([["packages/cli", "packages/new"], []]), "shard 1/2: packages/cli, packages/new\nshard 2/2: none\n");
});

test("4.23 · --shard=<i>/<n> is taken from the arguments as shard i of n; one malformed or out of range is refused", () => {
  assert.deepEqual(takeShard(["--full", "--shard=2/2", "a.test.mjs"]), { shard: { index: 2, count: 2 }, argv: ["--full", "a.test.mjs"], refusal: undefined });
  assert.deepEqual(takeShard(["--full"]), { shard: undefined, argv: ["--full"], refusal: undefined });
  for (const bad of ["--shard=3/2", "--shard=0/2", "--shard=1/1", "--shard=a/2", "--shard=1"]) {
    assert.match(takeShard([bad]).refusal ?? "", /--shard=<i>\/<n>/, bad);
  }
});

test("4.55 · pnpm test --shard counts a unit with no recorded pass as long as its package.json's testLimitMs says, a recorded pass time still wins, and a unit that states nothing weighs the median of the recorded passes", (t) => {
  const stated = {
    "factory/plugins/dev-loop": 900_000,
    "factory/plugins/runner": 600_000,
    "packages/brief": 20_000,
    "packages/cli": undefined,
    "packages/forest": undefined,
    "packages/library": undefined,
    "packages/map": 900_000,
    "packages/plain": undefined,
  };
  const files = { "package.json": JSON.stringify({ name: "root", private: true }) };
  for (const [unit, testLimitMs] of Object.entries(stated)) {
    files[`${unit}/package.json`] = JSON.stringify({ name: `@w/${path.basename(unit)}`, testLimitMs });
    files[`${unit}/src/a.test.mjs`] = "";
  }
  const root = fixture(t, files);
  writeFileSync(path.join(root, "run.mjs"), `const { testCommand } = await import(${JSON.stringify(runner)});
testCommand({ root: ${JSON.stringify(root)} });
`);
  const home = path.join(root, "home");
  const passed = (ms) => ({ result: "pass", ms });
  recordTimings({
    "packages/cli": passed(330_000),
    "packages/forest": passed(200_000),
    "packages/library": passed(140_000),
    "packages/map": passed(120_000),
    "factory/plugins/runner": { result: "fail", ms: 360_000, timedOut: true },
  }, { home });
  const env = { ...process.env, STORYTREE_HOME: home };
  for (const name of ["NODE_TEST_CONTEXT", "STORYTREE_TEST_DEADLINE", "STORYTREE_TEST_JOBS", "STORYTREE_TEST_SCOPE"]) delete env[name];

  const run = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "run.mjs", "--full", "--shard=1/3", "--scope"], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, output);
  assert.deepEqual(run.stdout.split("\n").filter((line) => /^shard \d+\/\d+: /.test(line)), [
    "shard 1/3: factory/plugins/dev-loop",
    "shard 2/3: factory/plugins/runner, packages/plain, packages/brief",
    "shard 3/3: packages/cli, packages/forest, packages/library, packages/map",
  ], output);
});

test("4.55 · pnpm test --shard counts a test file that runs as a unit of its own and has no recorded pass as long as its package's testLimitMs says", (t) => {
  const alone = "factory/plugins/dev-loop/src/big.test.mjs";
  const files = { "package.json": JSON.stringify({ name: "root", private: true }), [alone]: "" };
  for (const [unit, testLimitMs] of Object.entries({ "factory/plugins/dev-loop": 900_000, "packages/cli": undefined, "packages/forest": undefined, "packages/library": undefined })) {
    files[`${unit}/package.json`] = JSON.stringify({ name: `@w/${path.basename(unit)}`, testLimitMs });
    files[`${unit}/src/a.test.mjs`] = "";
  }
  const root = fixture(t, files);
  writeFileSync(path.join(root, "run.mjs"), `const { testCommand } = await import(${JSON.stringify(runner)});
testCommand({ root: ${JSON.stringify(root)}, alone: [${JSON.stringify(alone)}] });
`);
  const home = path.join(root, "home");
  const passed = (ms) => ({ result: "pass", ms });
  recordTimings({
    "factory/plugins/dev-loop": passed(100_000),
    "packages/cli": passed(330_000),
    "packages/forest": passed(200_000),
    "packages/library": passed(140_000),
  }, { home });
  const env = { ...process.env, STORYTREE_HOME: home };
  for (const name of ["NODE_TEST_CONTEXT", "STORYTREE_TEST_DEADLINE", "STORYTREE_TEST_JOBS", "STORYTREE_TEST_SCOPE"]) delete env[name];

  const run = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "run.mjs", "--full", "--shard=1/2", "--scope"], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, output);
  assert.deepEqual(run.stdout.split("\n").filter((line) => /^shard \d+\/\d+: /.test(line)), [
    `shard 1/2: ${alone}`,
    "shard 2/2: packages/cli, packages/forest, packages/library, factory/plugins/dev-loop",
  ], output);
});
