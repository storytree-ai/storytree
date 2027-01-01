import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { runWhat, takeWorktreeRun } from "./worktree-run.mjs";

function folder(t, prefix) {
  const made = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => removeTemp(made));
  return made;
}

const PASSING = ["EPERM", "EACCES", "EBUSY"];
const HELD_AND_LET_GO = "held, then let go";
const readUnfailed = fs.readFileSync;
const briefly = (calls) => calls <= 3;
const elsewhere = (pid) => JSON.stringify({ pid, token: "elsewhere", what: "units: packages/forest", startedAt: "2026-11-10T05:37:00.000Z" });
const endedPid = () => 2 ** 31 - 1;

function worktree(t) {
  const work = path.join(folder(t, "worktree-run-"), ".pgtest");
  mkdirSync(work);
  return { work, file: path.join(work, "run.json") };
}

function failing(t, name, file, code, fails) {
  const real = fs[name];
  let calls = 0;
  const mock = t.mock.method(fs, name, (...args) => {
    if (args[name === "linkSync" ? 1 : 0] === file && fails(++calls)) throw Object.assign(new Error(`${name} ${code}`), { code });
    return real(...args);
  });
  syncBuiltinESMExports();
  return () => {
    mock.mock.restore();
    syncBuiltinESMExports();
  };
}

function skewedClock(t) {
  let skew = 0;
  for (const clock of [Date, performance]) {
    const now = clock.now.bind(clock);
    t.mock.method(clock, "now", () => now() + skew);
  }
  return (ms) => (skew += ms);
}

async function contend(work, { looks = 5, onLook = () => {} } = {}) {
  const said = [];
  let seen = 0;
  const stopped = () => {
    onLook(++seen);
    return seen >= looks;
  };
  const result = await takeWorktreeRun(work, { what: "files: b.test.mjs", log: (line) => said.push(line), everyMs: 5, stopped });
  return { result, said };
}

test("4.31 · a live run whose record cannot be read for a lasting EPERM, EACCES or EBUSY is waited for without a limit and never removed, saying once that the holder could not be read and naming the file, and the wait can be stopped", async (t) => {
  const advance = skewedClock(t);
  const aSecondEach = (calls) => (advance(1_000), calls <= 2_000);
  for (const code of PASSING) {
    for (const faulted of [["readFileSync"], ["linkSync", "readFileSync"]]) {
      const what = `${faulted.join(" and ")} ${code}`;
      const { work, file } = worktree(t);
      writeFileSync(file, elsewhere(process.ppid));
      const restores = faulted.map((name) => failing(t, name, file, code, aSecondEach));
      const { result, said } = await contend(work, { onLook: () => advance(3_600_000) }).finally(() => restores.forEach((restore) => restore()));
      assert.equal(readUnfailed(file, "utf8"), elsewhere(process.ppid), `${what}: the live run's record is left as it was`);
      assert.deepEqual(result, { stopped: true }, what);
      assert.equal(said.length, 1, `${what}: ${said.join(" | ")}`);
      assert.match(said[0], /waiting/, what);
      assert.match(said[0], /could not be read/, what);
      assert.match(said[0], /\.pgtest[\\/]run\.json/, what);
      assert.doesNotMatch(said[0], /pid \d|\b(undefined|null|NaN)\b/, what);
      assert.deepEqual(readdirSync(work), ["run.json"], what);
    }

    const { work, file } = worktree(t);
    writeFileSync(file, elsewhere(process.ppid));
    const restore = failing(t, "readFileSync", file, code, aSecondEach);
    const letGo = (look) => { if (look === 3) rmSync(file); };
    const { result } = await contend(work, { looks: 100, onLook: letGo }).finally(restore);
    assert.equal(typeof result.release, "function", `${code}: once the unreadable record is gone, the waiting run takes the worktree`);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).what, "files: b.test.mjs", code);
    result.release();
  }
});

test("4.31 · a passing EPERM, EACCES or EBUSY reading a live run's record does not remove it: the second run waits, naming the first", async (t) => {
  for (const code of PASSING) {
    const { work, file } = worktree(t);
    writeFileSync(file, elsewhere(process.ppid));
    const restore = failing(t, "readFileSync", file, code, briefly);
    const { result, said } = await contend(work).finally(restore);
    assert.equal(readFileSync(file, "utf8"), elsewhere(process.ppid), `${code}: the live run's record is left as it was`);
    assert.deepEqual(result, { stopped: true }, code);
    assert.equal(said.length, 1, `${code}: ${said.join(" | ")}`);
    assert.match(said[0], new RegExp(`waiting for another run \\(pid ${process.ppid}, units: packages/forest, started 2026-11-10T05:37:00\\.000Z\\)`), code);
  }
});

test("4.31 · a lasting EPERM, EACCES or EBUSY linking a live run's record does not fail the second run: it waits, naming the first", async (t) => {
  const advance = skewedClock(t);
  for (const code of PASSING) {
    const { work, file } = worktree(t);
    writeFileSync(file, elsewhere(process.ppid));
    const restore = failing(t, "linkSync", file, code, (calls) => (advance(1_000), calls <= 2_000));
    const { result, said } = await contend(work).finally(restore);
    assert.deepEqual(result, { stopped: true }, code);
    assert.equal(readFileSync(file, "utf8"), elsewhere(process.ppid), code);
    assert.equal(said.length, 1, `${code}: ${said.join(" | ")}`);
    assert.match(said[0], new RegExp(`\\bpid ${process.ppid}\\b`), code);
  }
});

test("4.31 · a passing EPERM, EACCES or EBUSY linking the record, removing a dead run's or letting go is tried again: the run holds the worktree, then leaves no file", async (t) => {
  const cases = PASSING.flatMap((code) => [
    { code, when: "taking", name: "linkSync" },
    { code, when: "taking", name: "rmSync", dead: true },
    { code, when: "letting go", name: "readFileSync" },
    { code, when: "letting go", name: "rmSync" },
  ]);
  const outcomes = [];
  for (const { code, when, name, dead } of cases) {
    const what = `${name} ${code} ${when}`;
    const { work, file } = worktree(t);
    if (dead) writeFileSync(file, elsewhere(endedPid()));
    let restore = when === "taking" ? failing(t, name, file, code, briefly) : () => {};
    try {
      const { result } = await contend(work);
      assert.equal(JSON.parse(readUnfailed(file, "utf8")).pid, process.pid, what);
      if (when === "letting go") restore = failing(t, name, file, code, briefly);
      result.release();
      restore();
      outcomes.push([what, readdirSync(work).length === 0 ? HELD_AND_LET_GO : `left ${readdirSync(work).join(", ")}`]);
    } catch (error) {
      outcomes.push([what, `threw ${error.code ?? error.message}`]);
    } finally {
      restore();
    }
  }
  assert.deepEqual(outcomes, cases.map(({ code, when, name }) => [`${name} ${code} ${when}`, HELD_AND_LET_GO]));
});

test("4.31 · an error that does not pass, with no live or unreadable holder standing, fails the run rather than running it without the hold", async (t) => {
  const advance = skewedClock(t);
  const lasting = (calls) => (advance(1_000), calls <= 2_000);
  const cases = [...PASSING.flatMap((code) => [["linkSync", code, false], ["rmSync", code, true]]), ["linkSync", "ENOTSUP", false]];
  for (const [name, code, dead] of cases) {
    const what = `${name} ${code}`;
    const { work, file } = worktree(t);
    if (dead) writeFileSync(file, elsewhere(endedPid()));
    const restore = failing(t, name, file, code, lasting);
    await assert.rejects(contend(work).finally(restore), { code }, what);
    assert.deepEqual(readdirSync(work), dead ? ["run.json"] : [], what);
  }
});

test("4.31 · a record carrying this process's own pid under another token is a dead run's, its pid reused, and is taken over without waiting", async (t) => {
  const { work, file } = worktree(t);
  writeFileSync(file, elsewhere(process.pid));
  const { result, said } = await contend(work);
  assert.deepEqual(said, []);
  assert.equal(typeof result.release, "function", "the run holds the worktree");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).what, "files: b.test.mjs");
  result.release();
});

test("4.31 · a record that names no process (unreadable text, no pid, or a pid that is not positive) is taken over without waiting", async (t) => {
  const records = ["", "{\"pid\":", "{}", elsewhere(0), elsewhere(-1)];
  const outcomes = [];
  for (const text of records) {
    const { work, file } = worktree(t);
    writeFileSync(file, text);
    const { result, said } = await contend(work);
    const standing = readFileSync(file, "utf8");
    outcomes.push([text, result.release && said.length === 0 ? "taken over" : "waited for", standing === text ? "the old record" : JSON.parse(standing).what]);
    result.release?.();
  }
  assert.deepEqual(outcomes, records.map((text) => [text, "taken over", "files: b.test.mjs"]));
});

test("4.31 · of two runs that meet one dead run's record at once, only one holds the worktree and the other waits", async (t) => {
  const { work, file } = worktree(t);
  writeFileSync(file, elsewhere(endedPid()));
  let other;
  let met = false;
  const remove = fs.rmSync;
  const meeting = t.mock.method(fs, "rmSync", (target, options) => {
    if (target === file && !met) {
      met = true;
      other = contend(work, { looks: 20 });
    }
    return remove(target, options);
  });
  syncBuiltinESMExports();
  let runs;
  try {
    const one = await contend(work, { looks: 20 });
    assert.ok(met, "the second run started while the first was removing the dead record");
    runs = [one, await other];
  } finally {
    meeting.mock.restore();
    syncBuiltinESMExports();
  }
  const holding = runs.filter(({ result }) => result.release);
  t.after(() => holding.forEach(({ result }) => result.release()));
  assert.equal(holding.length, 1, "one run holds the worktree, not both");
});

test("4.31 · a worktree's test run is held by one live run at a time: a second waits, saying so and naming the first's pid, what it runs and when it started, takes it once the first lets it go, and takes over a run whose process has gone; a coverage survey holding it is called another run, never a pnpm test", async (t) => {
  const work = path.join(folder(t, "worktree-run-"), ".pgtest");
  const other = path.join(work, "run.json");
  const first = await takeWorktreeRun(work, { what: "files: a.test.mjs" });
  assert.deepEqual((({ pid, what }) => ({ pid, what }))(JSON.parse(readFileSync(other, "utf8"))), { pid: process.pid, what: "files: a.test.mjs" }, "the first run holds it");

  first.release();
  writeFileSync(other, JSON.stringify({ pid: process.ppid, token: "elsewhere", what: "a `pnpm survey:coverage` run", startedAt: "2026-11-10T05:37:00.000Z" }));
  const surveyed = [];
  assert.deepEqual(await takeWorktreeRun(work, { what: "files: b.test.mjs", log: (line) => surveyed.push(line), everyMs: 5, stopped: () => true }), { stopped: true });
  assert.equal(surveyed.length, 1, surveyed.join(" | "));
  assert.doesNotMatch(surveyed[0], /pnpm test/);
  assert.match(surveyed[0], new RegExp(`waiting for another run \\(pid ${process.ppid}, a \`pnpm survey:coverage\` run, started 2026-11-10T05:37:00\\.000Z\\) in this worktree`));
  writeFileSync(other, JSON.stringify({ pid: process.ppid, token: "elsewhere", what: "units: packages/forest", startedAt: "2026-11-10T05:37:00.000Z" }));
  const said = [];
  let taken = false;
  let looks = 0;
  const second = takeWorktreeRun(work, { what: "files: b.test.mjs", log: (line) => said.push(line), everyMs: 20, stopped: () => (looks++, false) });
  second.then(() => { taken = true; });
  await waitUntil(() => looks >= 3, 10_000, "the second run to look again while the first holds it");
  assert.equal(taken, false, "the second run waits while the first holds the worktree");
  assert.equal(said.length, 1, "it says so once, not at every look");
  assert.match(said[0], new RegExp(`waiting for another run \\(pid ${process.ppid}, units: packages/forest, started 2026-11-10T05:37:00\\.000Z\\) in this worktree`));
  rmSync(other);
  const secondRun = await second;
  assert.deepEqual((({ pid, what }) => ({ pid, what }))(JSON.parse(readFileSync(other, "utf8"))), { pid: process.pid, what: "files: b.test.mjs" }, "the second run holds it now");
  secondRun.release();

  const gone = 2 ** 31 - 1;
  writeFileSync(other, JSON.stringify({ pid: gone, token: "elsewhere", what: "units: packages/forest", startedAt: "2026-11-10T05:37:00.000Z" }));
  const third = await takeWorktreeRun(work, { what: "files: c.test.mjs", log: () => assert.fail("a stale record is not waited for") });
  third.release();
  assert.equal(existsSync(other), false, "a release removes the run's record");

  writeFileSync(other, JSON.stringify({ pid: process.ppid, token: "elsewhere", what: "units: packages/forest", startedAt: "2026-11-10T05:37:00.000Z" }));
  let stop = false;
  const stopped = takeWorktreeRun(work, { what: "files: d.test.mjs", log: () => {}, everyMs: 20, stopped: () => stop });
  stop = true;
  assert.deepEqual(await stopped, { stopped: true });
  assert.equal(JSON.parse(readFileSync(other, "utf8")).token, "elsewhere", "the first run's record is left as it was");
});

test("4.31 · a run's record says what it runs: the files named on its command line, else its units", () => {
  const root = path.resolve("/repo");
  assert.equal(runWhat({ root, files: [path.join(root, "packages/a/src/x.test.mjs"), path.join(root, "packages/b/y.test.ts")], units: undefined }),
    "files: packages/a/src/x.test.mjs, packages/b/y.test.ts");
  assert.equal(runWhat({ root, files: [], units: ["packages/forest", "packages/cli"] }), "units: packages/forest, packages/cli");
});

test("4.31 · a second pnpm test in a worktree whose run holds its test Postgres waits for it, naming the first, a run stopped while it waits ends 130, a run given a server's url does not wait, and both pass", { timeout: 180_000 }, async (t) => {
  const root = folder(t, "worktree-run-root-");
  const marks = folder(t, "worktree-run-marks-");
  const started = path.join(marks, "started");
  const finish = path.join(marks, "finish");
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture", private: true }));
  mkdirSync(path.join(root, "tests"));
  const waits = path.join(root, "tests", "waits.test.mjs");
  writeFileSync(waits, `import { existsSync, writeFileSync } from "node:fs";
import { test } from "node:test";
test("waits for its finish mark", async () => {
  writeFileSync(${JSON.stringify(started)}, "");
  while (!existsSync(${JSON.stringify(finish)})) await new Promise((resolve) => setTimeout(resolve, 100));
});
`);
  const quick = path.join(root, "tests", "quick.test.mjs");
  writeFileSync(quick, `import { test } from "node:test";\ntest("passes", () => {});\n`);
  const harness = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;
  const entry = (file) => ["--import", "tsx", "--input-type=module", "-e",
    `const { testCommand } = await import(${JSON.stringify(harness)}); testCommand({ argv: [${JSON.stringify(file)}], root: ${JSON.stringify(root)} });`];
  const env = { ...process.env, STORYTREE_HOME: path.join(marks, "home") };
  for (const name of ["STORYTREE_TEST_PG_URL", "STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "NODE_TEST_CONTEXT"]) delete env[name];
  const repo = fileURLToPath(new URL("../../..", import.meta.url));

  const firstRun = spawn(process.execPath, entry(waits), { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  let firstOutput = "";
  firstRun.stdout.on("data", (chunk) => { firstOutput += chunk; });
  firstRun.stderr.on("data", (chunk) => { firstOutput += chunk; });
  const firstEnded = new Promise((resolve) => firstRun.on("close", resolve));
  t.after(() => { if (firstRun.exitCode === null) firstRun.kill(); });
  await waitUntil(() => existsSync(started) || firstRun.exitCode !== null, 120_000, "the first run to start its test");
  assert.equal(firstRun.exitCode, null, firstOutput);

  const secondRun = spawn(process.execPath, entry(quick), { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  let secondOutput = "";
  secondRun.stdout.on("data", (chunk) => { secondOutput += chunk; });
  secondRun.stderr.on("data", (chunk) => { secondOutput += chunk; });
  const secondEnded = new Promise((resolve) => secondRun.on("close", resolve));
  t.after(() => { if (secondRun.exitCode === null) secondRun.kill(); });
  await waitUntil(() => /waiting for another run/.test(secondOutput) || secondRun.exitCode !== null, 60_000, "the second run to say it waits");
  assert.equal(secondRun.exitCode, null, secondOutput);
  assert.match(secondOutput, new RegExp(`test harness: waiting for another run \\(pid ${firstRun.pid}, files: tests/waits\\.test\\.mjs, started [^)]+\\) in this worktree`), secondOutput);
  assert.doesNotMatch(secondOutput, /test Postgres:/, "the waiting run starts no Postgres while the first holds it");

  if (process.platform !== "win32") {
    const stoppedRun = spawn(process.execPath, entry(quick), { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
    let stoppedOutput = "";
    stoppedRun.stdout.on("data", (chunk) => { stoppedOutput += chunk; });
    stoppedRun.stderr.on("data", (chunk) => { stoppedOutput += chunk; });
    const stoppedEnded = new Promise((resolve) => stoppedRun.on("close", resolve));
    t.after(() => { if (stoppedRun.exitCode === null) stoppedRun.kill(); });
    await waitUntil(() => /waiting for another run/.test(stoppedOutput) || stoppedRun.exitCode !== null, 60_000, "the third run to say it waits");
    stoppedRun.kill("SIGINT");
    assert.equal(await stoppedEnded, 130, stoppedOutput);
    assert.doesNotMatch(stoppedOutput, /test Postgres:/, "the stopped run started no Postgres");
    assert.equal(JSON.parse(readFileSync(path.join(root, ".pgtest", "run.json"), "utf8")).pid, firstRun.pid, "the first run still holds the worktree");
  }

  const elsewhere = spawnSync(process.execPath, entry(quick), { cwd: repo, env: { ...env, STORYTREE_TEST_PG_URL: "postgres://unused" }, encoding: "utf8", timeout: 60_000 });
  assert.equal(elsewhere.status, 0, `${elsewhere.stdout}${elsewhere.stderr}`);

  assert.equal(secondRun.exitCode, null, "the second run still waits while the first holds the worktree");
  writeFileSync(finish, "");
  assert.equal(await firstEnded, 0, firstOutput);
  assert.equal(await secondEnded, 0, secondOutput);
  assert.equal(existsSync(path.join(root, ".pgtest", "run.json")), false, "each run let the worktree go");
});
