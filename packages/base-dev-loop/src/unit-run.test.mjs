import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { retryStep, waitUntil } from "@storytree/test-waits";
import { SESSION_ENV, WATCHED_HARNESSES } from "@storytree/project-and-caller/caller";

import { CAPTURE_LIMIT_MS, killTree, runUnit, unitReason } from "./unit-run.mjs";
import { captured, fixture } from "./testing/unit-run-fixtures.mjs";

test("4.8 CI evidence keeps each unit and repeated run separately, without leaking its destination to nested runs", async (t) => {
  const root = fixture(t, {
    "first.test.mjs": `import assert from "node:assert/strict"; import { test } from "node:test";
test("1.9 words", () => assert.equal(process.env.STORYTREE_TEST_EVIDENCE, undefined));`,
    "second.test.mjs": `import { test } from "node:test";
test("1.12 words", { skip: "platform:win32: needs Windows" }, () => {});`,
  });
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture");
  const commit = git("rev-parse", "HEAD");
  const directory = path.join(root, "evidence");
  const env = { ...process.env, GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "storytree-ai/storytree", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2", GITHUB_SHA: "not-the-checkout", STORYTREE_TEST_EVIDENCE: directory };
  for (const [unit, file] of [["app-setup", "first.test.mjs"], ["cli", "second.test.mjs"], ["app-setup", "first.test.mjs"]]) {
    const run = await runUnit({ root, files: [file], env, stdio: "ignore", evidence: { directory, unit } });
    assert.equal(run.code, 0);
  }
  const reports = readdirSync(directory).map((dir) => JSON.parse(readFileSync(path.join(directory, dir, "result.json"), "utf8")));
  assert.equal(reports.length, 3, "a later unit or rerun must not overwrite a prior unit");
  assert.deepEqual(reports.map(({ unit }) => unit).sort(), ["app-setup", "app-setup", "cli"]);
  for (const report of reports) {
    assert.equal(report.commit, commit, "actual checkout, not GITHUB_SHA");
    assert.equal(report.platform, process.platform);
    assert.equal(report.run, "https://github.com/storytree-ai/storytree/actions/runs/123/attempts/2");
    assert.equal(report.code, 0);
    assert.equal(report.results.length, 1);
    assert.deepEqual(report.results[0].suites, []);
    assert.equal(report.results[0].file, report.unit === "cli" ? "second.test.mjs" : "first.test.mjs");
    assert.equal(report.results[0].status, report.unit === "cli" ? "skipped" : "passed");
  }
});

test("4.14 · a unit's tests get a temp folder of their own, removed with what they left in it when the unit ends", async (t) => {
  const root = fixture(t, {
    "litters.test.mjs": `import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import { test } from "node:test";
test("leaves files behind", () => {
  writeFileSync(path.join(tmpdir(), "stamp"), "");
  mkdtempSync(path.join(tmpdir(), "folder-"));
  writeFileSync("RECORD", JSON.stringify({ tmpdir: tmpdir(), TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP }));
});`,
  });
  const run = await runUnit({ root, files: ["litters.test.mjs"], env: process.env, stdio: "ignore" });
  assert.equal(run.code, 0);
  const seen = JSON.parse(readFileSync(path.join(root, "RECORD"), "utf8"));
  assert.equal(path.dirname(seen.tmpdir), tmpdir(), "a folder inside the system temp folder");
  assert.deepEqual([seen.TMPDIR, seen.TMP, seen.TEMP], [seen.tmpdir, seen.tmpdir, seen.tmpdir], "every platform's temp variable names it");
  assert.equal(existsSync(seen.tmpdir), false, "removed with the stamp and the folder the test left in it");
});

test("4.15 · a unit's tests start with no agent session: no watched harness's session variable and no STORYTREE_SESSION_ID", async (t) => {
  const root = fixture(t, {
    "session.test.mjs": `import { writeFileSync } from "node:fs"; import { test } from "node:test";
test("records its environment", () => writeFileSync("RECORD", JSON.stringify(process.env)));`,
  });
  const named = Object.fromEntries([...WATCHED_HARNESSES.flatMap((harness) => (harness.shellSession === undefined ? [] : [harness.shellSession])), SESSION_ENV].map((name) => [name, "agent-1"]));
  const run = await runUnit({ root, files: ["session.test.mjs"], env: { ...process.env, ...named }, stdio: "ignore" });
  assert.equal(run.code, 0);
  assert.ok(Object.keys(named).length >= 5, "every watched harness's variable and storytree's own");
  const seen = JSON.parse(readFileSync(path.join(root, "RECORD"), "utf8"));
  assert.deepEqual(Object.keys(named).filter((name) => name in seen), []);
});

test("4.33 · a unit's tests start with no inherited STORYTREE_FACTORY, so a run with it set names no factory folder to them", async (t) => {
  const root = fixture(t, {
    "factory.test.mjs": `import assert from "node:assert/strict"; import { test } from "node:test";
test("sees no factory", () => assert.equal(process.env.STORYTREE_FACTORY, undefined));`,
  });
  const run = await runUnit({ root, files: ["factory.test.mjs"], env: { ...process.env, STORYTREE_FACTORY: path.join(root, "factory") }, stdio: "ignore" });
  assert.equal(run.code, 0, "the unit's test saw STORYTREE_FACTORY set");
});

test("4.53 · a unit's tests start with none of the variables a lane runner puts in its engine's shell and without the agent runner's gh wrapper folder on PATH, the rest of the environment kept and the runner's own left as it was", async (t) => {
  const root = fixture(t, {
    "lane.test.mjs": `import { writeFileSync } from "node:fs"; import { test } from "node:test";
test("records its environment", () => writeFileSync("SEEN", JSON.stringify({ env: { ...process.env }, path: process.env.PATH })));`,
  });
  const lane = Object.fromEntries(["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM",
    "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "STORYTREE_GITHUB_AS", "STORYTREE_LANE_RUN", "STORYTREE_LANE_INCREMENT",
    "STORYTREE_SESSION_FILE", "STORYTREE_SESSION_ID", "STORYTREE_FACTORY", "CLAUDECODE", "CLAUDE_CODE_REMOTE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CONFIG_DIR",
    "CODEX_HOME", "CODEX_THREAD_ID", "KIMI_API_KEY", "ANTHROPIC_API_KEY", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "ENABLE_CLAUDEAI_MCP_SERVERS", "AI_AGENT"]
    .map((name) => [name, name === "GIT_CONFIG_COUNT" ? "0" : "from-the-lane"]));
  const kept = { STORYTREE_HOME: path.join(root, "home"), STORYTREE_TEST_PG_URL: "postgres://kept", GIT_CEILING_DIRECTORIES: root,
    NOT_CLAUDE_CODE: "kept", MY_ANTHROPIC_KEY: "kept", UNRELATED: "kept" };
  const wrapper = path.join(root, "storytree", "factory", "plugins", "micks-agent-runner", "box", "gh");
  const installed = path.join(root, ".storytree", "your-factory", "plugins", "micks-agent-runner", "box", "gh") + path.sep;
  const others = [path.join(root, "first"), path.join(root, "plugins", "micks-agent-runner", "box", "gh-tools"), path.join(root, "box", "gh")];
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"));
  const env = { ...inherited, ...lane, ...kept, [process.platform === "win32" ? "Path" : "PATH"]: [others[0], wrapper, others[1], installed, others[2]].join(path.delimiter) };
  const given = { ...env };
  const run = await runUnit({ root, files: ["lane.test.mjs"], env, stdio: "ignore" });
  assert.equal(run.code, 0);
  const seen = JSON.parse(readFileSync(path.join(root, "SEEN"), "utf8"));
  assert.deepEqual(Object.keys(seen.env).filter((name) => name in lane || /^(GIT_CONFIG_|CLAUDE|CODEX_|KIMI_|ANTHROPIC_)/.test(name)), [], "the lane's variables the unit's test saw");
  assert.deepEqual(Object.fromEntries(Object.keys(kept).map((name) => [name, seen.env[name]])), kept);
  assert.equal(seen.path, others.join(path.delimiter));
  assert.deepEqual(env, given);
});

test("4.6 file failures name the file, exit status and its own stderr under concurrent execution", async (t) => {
  const files = {
    "exit.test.mjs": `import { writeSync } from "node:fs";
writeSync(2, "loader stopped before tests\\n"); process.exit(7);`,
    "load.test.mjs": `throw new Error("cannot load relief fixture");`,
    "rejection.test.mjs": `Promise.reject(new Error("unhandled fixture rejection"));`,
    "healthy.test.mjs": `import { test } from "node:test";
console.error("a different file's stderr"); test("healthy neighbor", () => {});`,
  };
  if (process.platform !== "win32") files["signal.test.mjs"] = `process.kill(process.pid, "SIGTERM");`;
  const root = fixture(t, files);
  const { out, closed, options } = captured();
  const result = await runUnit({ root, files: Object.keys(files), env: process.env, args: ["--test-concurrency=4"], ...options });
  await closed;
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false);
  const diagnostics = out.stderr;
  assert.match(diagnostics, /test harness: file failures/);
  assert.match(diagnostics, /exit\.test\.mjs\n  exit code: 7; signal: none\n  stderr:\n  loader stopped before tests/);
  assert.match(diagnostics, /load\.test\.mjs\n  exit code: 1; signal: none\n  stderr:[\s\S]*cannot load relief fixture/);
  assert.match(diagnostics, /rejection\.test\.mjs\n  exit code: 1; signal: none\n  stderr:[\s\S]*unhandled fixture rejection/);
  if (process.platform !== "win32") assert.match(diagnostics, /signal\.test\.mjs\n  exit code: none; signal: SIGTERM\n  stderr: \(empty\)/);
  assert.doesNotMatch(diagnostics, /healthy\.test\.mjs|a different file's stderr/);
});

test("4.19 · node's --test-* options given after a named file still reach node --test, so a name-filtered run runs only the matching tests", async (t) => {
  const root = fixture(t, {
    "named.test.mjs": `import { appendFileSync } from "node:fs";
import { test } from "node:test";
test("wanted", () => appendFileSync("RAN", "wanted\\n"));
test("unwanted", () => appendFileSync("RAN", "unwanted\\n"));`,
  });
  const run = await runUnit({ root, files: [], env: process.env, args: ["named.test.mjs", "--test-name-pattern=^wanted$"], stdio: "ignore" });
  assert.equal(run.code, 0);
  assert.equal(readFileSync(path.join(root, "RAN"), "utf8"), "wanted\n");
});

test("4.1 killTree's Windows path gives taskkill a three-second timeout", (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  const calls = [];
  const original = childProcess.execFileSync;
  const mock = t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    if (command !== "taskkill") return original(command, args, options);
    calls.push({ command, args, options });
    return Buffer.alloc(0);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const fallback = [];

  killTree({ pid: 42, exitCode: null, kill: (signal) => fallback.push(signal) });

  assert.deepEqual(calls, [{ command: "taskkill", args: ["/pid", "42", "/t", "/f"], options: { stdio: "ignore", timeout: 3_000 } }]);
  assert.deepEqual(fallback, []);
});

const listsItself = { timeout: 30_000, skip: process.platform === "win32" && "platform:posix: on Windows killTree hands the whole tree to taskkill /t and lists no processes itself" };

test("4.1 the runner starts no child while killTree lists processes, and none it started before is alive afterwards", listsItself, (t) => startedMidListingDies(t, "itself", 0));

test("4.1 a grandchild a descendant of the runner starts while killTree lists processes is dead afterwards, and that descendant starts none during later listings", listsItself, (t) => startedMidListingDies(t, "below", 1));

async function startedMidListingDies(t, starter, listingsBeforeStopped) {
  const listProcesses = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
  const dir = fixture(t, {
    "runner.mjs": `import { spawn } from "node:child_process"; import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const record = (child) => appendFileSync("started", child.pid + "\\n");
let next = 0;
if (process.argv[2] === "below") {
  record(spawn(process.execPath, ["runner.mjs"], { stdio: "ignore" }));
  setInterval(() => {}, 1000);
} else setInterval(() => {
  if (!existsSync("ask-" + next)) return;
  record(spawn("sleep", ["60"], { stdio: "ignore" }));
  writeFileSync("done-" + next++, "");
}, 10);`,
    "ask-0": "",
    "bin/ps": `#!/bin/sh
listing=$("${listProcesses}" "$@") || exit $?
cd "$(dirname "$0")/.." || exit 1
n=1
while [ -e "ask-$n" ]; do n=$((n + 1)); done
if [ "$n" -le 3 ]; then
  : > "ask-$n"
  waited=0
  while [ ! -e "done-$n" ] && [ "$waited" -lt 50 ]; do sleep 0.02; waited=$((waited + 1)); done
fi
printf '%s\\n' "$listing"
`,
  });
  chmodSync(path.join(dir, "bin", "ps"), 0o755);
  const started = () => existsSync(path.join(dir, "started")) ? readFileSync(path.join(dir, "started"), "utf8").split("\n").filter(Boolean).map(Number) : [];
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const runner = childProcess.spawn(process.execPath, ["runner.mjs", starter], { cwd: dir, stdio: "ignore" });
  const ended = once(runner, "exit");
  const searched = process.env.PATH;
  try {
    await waitUntil(() => existsSync(path.join(dir, "done-0")), 10_000, "a child to be started when asked");
    process.env.PATH = `${path.join(dir, "bin")}${path.delimiter}${searched}`;
    killTree(runner);
    process.env.PATH = searched;
    assert.ok(existsSync(path.join(dir, "ask-1")), "killTree took its listing through the ps that asks for a child");
    assert.deepEqual(await ended, [null, "SIGKILL"]);
    await waitUntil(() => !started().some(alive), 5_000, "every process started under the runner to die").catch(() => {});
    assert.deepEqual(started().map(alive), started().map(() => false), "whether each process started under the runner is still alive, in start order");
    assert.ok(existsSync(path.join(dir, `ask-${listingsBeforeStopped + 1}`)), "a child was asked for during a listing its starter should be stopped for");
    assert.deepEqual([1, 2, 3].filter((n) => n > listingsBeforeStopped && existsSync(path.join(dir, `done-${n}`))), [], "the listings during which a starter that should be stopped still started a child");
  } finally {
    process.env.PATH = searched;
    runner.kill("SIGKILL");
    for (const pid of started()) if (alive(pid)) process.kill(pid, "SIGKILL");
  }
}

test("4.1 a test that fails leaving a handle open ends its unit with that failure, not a hang", async (t) => {
  const root = fixture(t, {
    "leak.test.mjs": `import { test } from "node:test"; import assert from "node:assert"; import net from "node:net";
test("fails holding a server", () => { net.createServer().listen(0); assert.equal(1, 2); });`,
  });
  const { out, closed, options } = captured();
  const result = await runUnit({ root, files: ["leak.test.mjs"], env: process.env, unitLimitMs: 30_000, ...options });
  await closed;
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false, "it ended by itself, well before the unit's deadline");
  assert.match(out.text, /✖ fails holding a server/, "with the test's own failure");
});

test("a test that never ends fails at the per-test limit, and the unit goes on to end", async (t) => {
  const root = fixture(t, {
    "stuck.test.mjs": `import { test } from "node:test";
test("never ends", () => new Promise(() => { setInterval(() => {}, 1000); }));`,
  });
  const { out, closed, options } = captured();
  const result = await runUnit({ root, files: ["stuck.test.mjs"], env: process.env, testLimitMs: 1_000, unitLimitMs: 30_000, ...options });
  await closed;
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false);
  assert.match(out.text, /✖ never ends[\s\S]*timed out after 1000ms/, "node names the test and its limit");
});

test("4.1 a unit past its deadline keeps completed failure details and names the running test while killing its whole process tree", { timeout: 180_000 }, async (t) => {
  const pidFile = path.join(tmpdir(), `unit-run-grandchild-${process.pid}.txt`);
  let reaped = false;
  t.after(() => {
    try {
      if (!reaped) process.kill(Number(readFileSync(pidFile, "utf8")));
    } catch {}
    rmSync(pidFile, { force: true });
  });
  let started, result, out, root, unitLimitMs;
  for (unitLimitMs of [3_000, 6_000, 12_000, 24_000]) {
    rmSync(pidFile, { force: true });
    started = Date.now();
    ({ result, out, root } = await wedgedUnit(t, pidFile, unitLimitMs));
    if (existsSync(pidFile) && statSync(pidFile).mtimeMs < started + unitLimitMs - 1_000) break;
  }
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
  assert.ok(Date.now() - started < unitLimitMs + 17_000, "it ended soon after its deadline");
  assert.deepEqual(result.running.map((entry) => entry.name), ["waits on a wedged child"]);
  assert.match(result.running[0].file, /wedged\.test\.mjs$/);
  assert.match(out.stderr, /completed failure/);
  assert.match(out.stderr, /merged result differed/);
  assert.match(out.stderr, /actual merge/);
  assert.match(out.stderr, /expected merge/);
  assert.match(out.stderr, /z-failed\.test\.mjs:2:/, "a later file's assertion survives even while ordered results wait on the hung file");

  const grandchild = Number(readFileSync(pidFile, "utf8"));
  const gone = () => { try { process.kill(grandchild, 0); return false; } catch { return true; } };
  await waitUntil(gone, 5_000, "the test's own child process to be killed too");
  reaped = true;

  const reason = unitReason({ ...result, unitLimitMs }, root);
  assert.match(reason, /timed out/);
  assert.match(reason, new RegExp(`limit ${unitLimitMs / 1000}(\\.0)? s`));
  assert.match(reason, /wedged\.test\.mjs › waits on a wedged child/);
});

async function wedgedUnit(t, pidFile, unitLimitMs) {
  const root = fixture(t, {
    "wedged.test.mjs": `import { test } from "node:test"; import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
test("finishes", () => {});
test("waits on a wedged child", () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
  writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
  return new Promise(() => {});
});`,
    "z-failed.test.mjs": `import { test } from "node:test"; import assert from "node:assert/strict";
test("completed failure", () => assert.equal("actual merge", "expected merge", "merged result differed"));`,
  });
  const { out, closed, options } = captured();
  const result = await runUnit({ root, files: ["wedged.test.mjs", "z-failed.test.mjs"], env: process.env, args: ["--test-concurrency=2"], testLimitMs: 60_000, unitLimitMs, ...options });
  await closed;
  return { result, out, root };
}

test("4.1 · a unit killed at its limit under the caller's own --test-reporter says test starts were not visible, not that a file may be stuck", async (t) => {
  const root = fixture(t, {
    "slow.test.mjs": `import { test } from "node:test";\ntest("only slow", () => new Promise(() => { setInterval(() => {}, 1000); }));`,
    "quick.test.mjs": `import { test } from "node:test";\ntest("quick", () => {});`,
  });
  const args = ["--test-reporter=junit", "--test-reporter-destination=caller.xml"];

  const killed = await runUnit({ root, files: ["slow.test.mjs"], env: process.env, args, unitLimitMs: 2_000, stdio: "ignore" });
  assert.equal(killed.timedOut, true);
  assert.notEqual(killed.code, 0);
  const reason = unitReason(killed, root);
  assert.match(reason, /^timed out after \d+\.\d s \(limit 2 s\), killed; .*test starts were not visible/);
  assert.doesNotMatch(reason, /may be stuck|stuck loading|no test had started|still running/);

  const passed = await runUnit({ root, files: ["quick.test.mjs"], env: process.env, args, stdio: "ignore" });
  assert.equal(passed.code, 0);
  assert.match(unitReason(passed, root), /^\d+\.\d s$/, "a unit that was not killed says nothing of test starts");
});

test("4.1 · a unit killed at its limit before any test starts, with no reporter of the caller's, still says a file may be stuck loading, with CI evidence or without", async (t) => {
  const { root, env, evidence } = evidenceFixture(t, {
    "hang.cjs": `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);`,
    "never-reached.test.mjs": `import { test } from "node:test";\ntest("never reached", () => {});`,
  });
  const args = [`--require=${path.join(root, "hang.cjs")}`];
  for (const [kind, given] of [["no evidence", undefined], ["CI evidence", evidence]]) {
    const killed = await runUnit({ root, files: ["never-reached.test.mjs"], env, evidence: given, args, unitLimitMs: 2_000, stdio: "ignore" });
    assert.equal(killed.timedOut, true, kind);
    assert.match(unitReason(killed, root), /^timed out after \d+\.\d s \(limit 2 s\), killed; no test had started or all had ended; a file may be stuck loading$/, kind);
  }
});

test("4.1 a file whose tests ended but whose process does not exit fails fast, naming the file", { timeout: 240_000 }, async (t) => {
  const unitLimitMs = 180_000;
  const root = fixture(t, {
    "nested/exit-hang.test.mjs": `import { test } from "node:test";
process.on("exit", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)); // blocked for good, idle, as a deadlock is
test("passes", () => {});
test("passes too", () => {});`,
    "neighbour.test.mjs": `import { test } from "node:test";\ntest("quick", () => {});`,
  });
  const started = Date.now();
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs", "neighbour.test.mjs"], env: process.env, unitLimitMs, exitGraceMs: process.platform === "win32" ? 10_000 : 2_000, ...captured().options });
  assert.ok(Date.now() - started < unitLimitMs / 3, "it ended within seconds of its tests, not at the unit's deadline");
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false, "an exit hang is not a slow unit: its deadline does not grow");
  assert.deepEqual(result.exitHung.map((file) => path.relative(root, file).replaceAll("\\", "/")), ["nested/exit-hang.test.mjs"]);
  assert.match(unitReason({ ...result, unitLimitMs }, root), /killed; nested\/exit-hang\.test\.mjs: its last reported test ended, and its process sat idle without exiting/);
});

test("4.1 a file still computing synchronously after its last reported test ended runs to its end, not killed as a hung exit", { skip: process.platform === "win32" && "platform:posix: on Windows the exit watch reads CPU through a PowerShell process listing, started only after min(3 s, grace/4) without an exit and taken at most once per that interval, and this test's 1 s grace is too short for that listing to land twice in time" }, async (t) => {
  const root = fixture(t, {
    "computes.test.mjs": `import { after, test } from "node:test";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100)); // the ended test reaches the reporter
  const end = Date.now() + 4_000;
  for (let i = 0; i < availableParallelism(); i++) new Worker('const { workerData: end } = require("node:worker_threads"); while (Date.now() < end) {}', { eval: true, workerData: end });
  while (Date.now() < end) {}
});
test("reported", () => {});`,
  });
  const result = await runUnit({ root, files: ["computes.test.mjs"], env: process.env, unitLimitMs: 60_000, exitGraceMs: 1_000, ...captured().options });
  assert.deepEqual(result.exitHung, []);
  assert.equal(result.code, 0);
});

test("4.1 a file blocked in a synchronous child process after its last reported test ended is busy, not killed as a hung exit", { skip: process.platform === "win32" && "platform:posix: on Windows the exit watch reads CPU through a PowerShell process listing, started only after min(3 s, grace/4) without an exit and taken at most once per that interval, and this test's 1 s grace is too short for that listing to land twice in time" }, async (t) => {
  const root = fixture(t, {
    "blocked.test.mjs": `import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 4000)"]);
});
test("reported", () => {});`,
  });
  const result = await runUnit({ root, files: ["blocked.test.mjs"], env: process.env, unitLimitMs: 60_000, exitGraceMs: 1_000, ...captured().options });
  assert.deepEqual(result.exitHung, []);
  assert.equal(result.code, 0);
});

test("4.50 · a test file whose test passed while a key derivation was still pending exits, with V8's background allocation forced: the unit passes and is not killed", { timeout: 120_000 }, async (t) => {
  const root = fixture(t, {
    "pending.test.mjs": `import { pbkdf2 } from "node:crypto";
import { test } from "node:test";
test("passes", () => { pbkdf2("a", "b", 6_000_000, 64, "sha512", () => {}); });`,
  });
  const unitLimitMs = 45_000;
  const result = await runUnit({ root, files: ["pending.test.mjs"], env: process.env, args: ["--stress-concurrent-allocation"], unitLimitMs, exitGraceMs: 10_000, stdio: "ignore" });
  assert.deepEqual({ code: result.code, timedOut: result.timedOut, exitHung: relative(root, result.exitHung) }, { code: 0, timedOut: false, exitHung: [] }, unitReason({ ...result, unitLimitMs }, root));
});

test("4.51 · a finished file that never exits, with a child it started that has exited and was never reaped, is killed at the exit grace and named, not left to the unit's limit", { timeout: 120_000, skip: process.platform === "win32" && "platform:posix: Windows keeps no exited, unreaped process in its process table" }, async (t) => {
  const root = fixture(t, {
    "nested/exit-hang.test.mjs": `import { spawn } from "node:child_process";
import { test } from "node:test";
process.on("exit", () => {
  spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
test("passes", () => {});`,
  });
  const unitLimitMs = 30_000;
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env: process.env, unitLimitMs, exitGraceMs: 2_000, stdio: "ignore" });
  assert.deepEqual({ timedOut: result.timedOut, exitHung: relative(root, result.exitHung) }, { timedOut: false, exitHung: ["nested/exit-hang.test.mjs"] }, unitReason({ ...result, unitLimitMs }, root));
  assert.notEqual(result.code, 0);
});

test("4.1 on Windows a file whose process has a live child, read from the listing, is busy past the grace, not killed as a hung exit", async (t) => {
  const root = fixture(t, {
    "blocked.test.mjs": `import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 5000)"]);
});
test("reported", () => {});`,
  });
  let runner;
  const windowsProcesses = async () => [
    { pid: runner.pid, ppid: process.pid, cpuMs: 300, createdMs: 10_000, commandLine: "node --test" },
    { pid: runner.pid + 1, ppid: runner.pid, cpuMs: 80, createdMs: 10_100, commandLine: `node ${path.join(root, "blocked.test.mjs")}` },
    { pid: runner.pid + 2, ppid: runner.pid + 1, cpuMs: 40, createdMs: 10_200, commandLine: "node -e setTimeout" },
  ];
  const result = await runUnit({ root, files: ["blocked.test.mjs"], env: process.env, unitLimitMs: 60_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses, stdio: "ignore", onSpawn: (child) => (runner = child) });
  assert.deepEqual(result.exitHung, []);
  assert.equal(result.code, 0);
});

async function orphanedListingUnit(t, orphan) {
  const root = fixture(t, { "nested/exit-hang.test.mjs": exitHang("passes") });
  let runner;
  let readings = 0;
  const windowsProcesses = async () => {
    readings++;
    return [
      { pid: runner.pid, ppid: process.pid, cpuMs: 300, createdMs: 10_000, commandLine: "node --test" },
      { pid: runner.pid + 1, ppid: runner.pid, cpuMs: 80, createdMs: 10_100, commandLine: `node ${path.join(root, "nested", "exit-hang.test.mjs")}` },
      orphan(runner.pid, readings),
    ];
  };
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env: process.env, unitLimitMs: 15_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses, stdio: "ignore", onSpawn: (child) => (runner = child) });
  return { result, root };
}

test("4.1 on Windows a process created before the stuck file's process, whose parent id is that process's reused pid, is not its child: the file is still killed as a hung exit", async (t) => {
  const { result, root } = await orphanedListingUnit(t, (pid) => ({ pid: pid + 2, ppid: pid + 1, cpuMs: 40, createdMs: 5_000, commandLine: "postgres.exe" }));
  assert.equal(result.timedOut, false, "the orphan held the exit watch off to the unit's deadline");
  assert.notEqual(result.code, 0);
  assert.deepEqual(relative(root, result.exitHung), ["nested/exit-hang.test.mjs"]);
});

test("4.1 on Windows a busy process created before the runner, whose parent id is the runner's reused pid, is not in the runner's tree: it holds nothing off", async (t) => {
  const { result, root } = await orphanedListingUnit(t, (pid, readings) => ({ pid: pid + 2, ppid: pid, cpuMs: 10_000 * readings, createdMs: 5_000, commandLine: "postgres.exe" }));
  assert.equal(result.timedOut, false, "the busy orphan held the exit watch off to the unit's deadline");
  assert.notEqual(result.code, 0);
  assert.deepEqual(relative(root, result.exitHung), ["nested/exit-hang.test.mjs"]);
});

const exitHang = (...names) => `import { writeFileSync } from "node:fs"; import { test } from "node:test";
process.on("exit", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0));
${names.map((name) => `test(${JSON.stringify(name)}, () => writeFileSync("LAST", ${JSON.stringify(name)}));`).join("\n")}`;

const exitHangSettled = (...names) => `import { readFileSync, writeFileSync } from "node:fs"; import { test } from "node:test";
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ended = () => {
  try {
    return readFileSync(process.env.STORYTREE_TEST_RUNNING, "utf8").split("\\n").some((line) => line.includes('"event":"end"') && line.includes('"name":"${names.at(-1)}"'));
  } catch {
    return false;
  }
};
process.on("exit", () => {
  for (let waited = 0; waited < 20_000 && !ended(); waited += 20) pause(20);
  writeFileSync("EXITING", "");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
${names.map((name) => `test(${JSON.stringify(name)}, () => {});`).join("\n")}`;

const exitSlow = `import { readFileSync } from "node:fs";
import { test } from "node:test";
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ended = () => {
  try {
    return readFileSync(process.env.STORYTREE_TEST_RUNNING, "utf8").split("\\n").some((line) => line.includes('"event":"end"') && line.includes('"name":"passes"'));
  } catch {
    return false;
  }
};
process.on("exit", () => {
  for (let waited = 0; waited < 20_000 && !ended(); waited += 20) pause(20);
  pause(4_000);
});
test("passes", () => {});`;

const relative = (root, files) => files.map((file) => path.relative(root, file).replaceAll("\\", "/")).sort();

function evidenceFixture(t, files) {
  const root = fixture(t, files);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture");
  const directory = path.join(root, "evidence");
  const env = { ...process.env, GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "storytree-ai/storytree", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1" };
  const folder = () => {
    const units = readdirSync(directory);
    assert.equal(units.length, 1, "one unit, one evidence folder");
    return path.join(directory, units[0]);
  };
  return { root, env, evidence: { directory, unit: "base-dev-loop" }, folder };
}

test("4.34 · on Windows a busy unit holds off the exit kill: the stuck file is killed only after its runner's process tree, read from the listing, has sat quiet for the grace, and a busy process outside the tree holds nothing off", async (t) => {
  const aheadOfFiles = 3_600_000;
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() + aheadOfFiles });
  const busyListings = 6;
  const quietListings = 2;
  const endedOnItsOwn = "the unit ended without the exit watch's kill";
  const { root, calls, result } = await retryStep(t, "the exit watch's kill", async () => {
    const root = fixture(t, { "nested/exit-hang.test.mjs": exitHangSettled("passes", "passes too") });
    const settled = () => existsSync(path.join(root, "EXITING"));
    let runner;
    const calls = [];
    const windowsProcesses = async () => {
      calls.push({ at: Date.now(), ended: settled() });
      return [
        { pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" },
        { pid: runner.pid + 1, ppid: runner.pid, cpuMs: 80, commandLine: `node ${path.join(root, "nested", "exit-hang.test.mjs")}` },
        { pid: runner.pid + 4, ppid: runner.pid, cpuMs: 50, commandLine: "node helper.mjs" },
        { pid: runner.pid + 2, ppid: runner.pid + 4, cpuMs: 1_000 + 10_000 * Math.min(calls.length, busyListings), commandLine: "node worker.mjs" },
        { pid: runner.pid + 3, ppid: 4, cpuMs: 10_000 * calls.length, commandLine: "MsMpEng.exe" },
      ];
    };
    let result;
    const run = runUnit({ root, files: ["nested/exit-hang.test.mjs"], env: process.env, unitLimitMs: 60_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses, stdio: "ignore", onSpawn: (child) => (runner = child) }).then((value) => (result = value));
    await waitUntil(settled, 60_000, "the stuck file's last test to end and its running record to settle");
    await waitUntil(() => {
      if (result !== undefined) return true;
      t.mock.timers.tick(1_000);
      return false;
    }, 120_000, "the unit's result while the mocked clock ticks the listings");
    await run;
    if (result.exitHung.length === 0 && result.timedOut === false) throw new Error(`${endedOnItsOwn}, code ${result.code}, after listing ${calls.length}`);
    return { root, calls, result };
  }, { retryable: (error) => error instanceof Error && error.message.startsWith(endedOnItsOwn) });
  assert.equal(calls[0]?.ended, true, "the listing is read only once a file has ended but not exited");
  const quiet = calls.length - busyListings;
  assert.ok(quiet >= 1, `killed after listing ${calls.length}, while a grandchild of the runner was still busy through listing ${busyListings}; the unit ended with code ${result.code}, exitHung ${JSON.stringify(relative(root, result.exitHung))}`);
  assert.equal(quiet, quietListings, `killed ${quiet} listings after the tree went quiet, exactly the two a 2 s grace takes at one listing a second`);
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false, "a process outside the runner's tree, busy throughout, held the kill off to the unit's deadline");
  assert.deepEqual(relative(root, result.exitHung), ["nested/exit-hang.test.mjs"]);
  const gaps = calls.slice(1).map(({ at }, i) => at - calls[i].at);
  assert.ok(Math.min(...gaps) >= 400, `listings ${gaps.join(", ")} ms apart, more often than once every 500 ms for a 2 s grace`);
});

test("4.34 · on Windows a file whose exit was waited on past the grace because its unit was busy is reported spared with its seconds, in the result, the unit's row and the CI evidence", async (t) => {
  const { root, env, evidence, folder } = evidenceFixture(t, {
    "nested/exit-slow.test.mjs": exitSlow,
    "quick.test.mjs": `import { test } from "node:test";\ntest("quick", () => {});`,
  });
  let runner;
  let readings = 0;
  const windowsProcesses = async () => [{ pid: runner.pid, ppid: process.pid, cpuMs: 10_000 * ++readings, commandLine: "node --test" }];
  const result = await runUnit({ root, files: ["nested/exit-slow.test.mjs", "quick.test.mjs"], env, evidence, unitLimitMs: 60_000, exitGraceMs: 3_000, platform: "win32", windowsProcesses, stdio: "ignore", onSpawn: (child) => (runner = child) });
  assert.equal(result.code, 0);
  assert.deepEqual(result.exitHung, []);
  assert.deepEqual(result.spared?.map(({ file }) => file), [path.join(root, "nested", "exit-slow.test.mjs")]);
  const { seconds } = result.spared[0];
  assert.ok(seconds >= 3.5 && seconds * 1_000 <= result.ms, `${seconds} s from its last test's end to its exit, which blocked 4 s, within the unit's ${result.ms} ms`);
  assert.equal(seconds, Number(seconds.toFixed(1)), "seconds to one decimal");
  const reason = unitReason(result, root);
  const clause = reason.split(";").find((part) => part.includes("nested/exit-slow.test.mjs"));
  assert.equal(clause?.includes(`${seconds.toFixed(1)} s`), true, `the row names the spared file with its seconds: ${reason}`);
  assert.doesNotMatch(reason, /quick\.test\.mjs/);
  assert.equal(reason.includes(root), false, "the file is named from the root");
  const report = JSON.parse(readFileSync(path.join(folder(), "result.json"), "utf8"));
  assert.deepEqual(report.spared, [{ file: "nested/exit-slow.test.mjs", seconds }]);
});

test("4.34 · an exit-watch kill names a file's running test as killed mid-test, never spared, while an idle file keeps its exit-hang wording", async (t) => {
  const root = fixture(t, {
    "nested/exit-hang.test.mjs": `import { existsSync } from "node:fs"; import { test } from "node:test";
process.on("exit", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0));
test("passes", async () => {
  while (!existsSync("MID-TEST")) await new Promise((resolve) => setTimeout(resolve, 10));
});`,
    "killed-mid-test.test.mjs": `import { writeFileSync } from "node:fs"; import { test } from "node:test";
test("first completes", () => {});
test("second still running", async () => {
  writeFileSync("MID-TEST", "started");
  await new Promise(() => { setInterval(() => {}, 1000); });
});`,
  });
  let runner;
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs", "killed-mid-test.test.mjs"], env: process.env, args: ["--test-concurrency=2"], unitLimitMs: 60_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses: async () => [{ pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" }], stdio: "ignore", onSpawn: (child) => (runner = child) });
  assert.equal(existsSync(path.join(root, "MID-TEST")), true, "the neighbouring file was inside its second test");
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false, "the exit watch, not the unit deadline, killed the unit");
  assert.deepEqual(relative(root, result.exitHung), ["nested/exit-hang.test.mjs"]);
  const reason = unitReason(result, root);
  assert.deepEqual(relative(root, result.spared.map(({ file }) => file)), [], `the killed file is not a spared slow exit: ${reason}`);
  const killed = reason.split(";").find((part) => part.includes("killed-mid-test.test.mjs"));
  assert.ok(killed, `the killed file is named in the unit's row: ${reason}`);
  assert.match(killed, /killed mid-test/);
  assert.match(killed, /second still running/);
  assert.doesNotMatch(killed, /spared|exit was waited on|sat idle/);
  assert.match(reason, /nested\/exit-hang\.test\.mjs: its last reported test ended, and its process sat idle without exiting/);
});

test("4.34 · a killed unit's row gives a file with a running test no spared or exit-waited clause", () => {
  const root = path.join(tmpdir(), "unit-run-reason");
  const killed = path.join(root, "killed-mid-test.test.mjs");
  const reason = unitReason({
    ms: 4_000,
    timedOut: false,
    running: [{ file: killed, name: "second still running" }],
    exitHung: [path.join(root, "nested", "exit-hang.test.mjs")],
    spared: [{ file: killed, seconds: 4 }],
    unitLimitMs: 60_000,
  }, root);
  const spared = reason.split(";").filter((part) => part.includes("killed-mid-test.test.mjs") && /spared|exit was waited on/.test(part));
  assert.deepEqual(spared, [], `a file killed mid-test has no spared slow-exit wording: ${reason}`);
});

test("4.34 · a nameless running entry stays outside any test and keeps its spared slow-exit wording", async (t) => {
  const root = fixture(t, {
    "loading.test.mjs": "",
    "hanging.test.mjs": `import { appendFileSync } from "node:fs"; import path from "node:path"; import { test } from "node:test";
test("holds the unit open", () => {
  const file = path.resolve("loading.test.mjs");
  const at = Date.now();
  const entries = [
    { event: "end", file, name: "finished", fullName: "finished", nesting: 1, at: at - 120_000, ms: 0, passed: true },
    { event: "end", file, name: file, nesting: 0, at: at - 10_000, passed: true },
    { event: "start", file, name: file, nesting: 0, at },
  ];
  appendFileSync(process.env.STORYTREE_TEST_RUNNING, entries.map((entry) => JSON.stringify(entry)).join("\\n") + "\\n");
  return new Promise(() => { setInterval(() => {}, 1000); });
});`,
  });
  const result = await runUnit({ root, files: ["hanging.test.mjs"], env: process.env, unitLimitMs: 6_000, exitGraceMs: 60_000, stdio: "ignore" });
  assert.equal(result.timedOut, true);
  const loading = path.join(root, "loading.test.mjs");
  assert.equal(result.running.find(({ file }) => file === loading)?.name, undefined, "the file is outside any test");
  assert.match(unitReason(result, root), /loading\.test\.mjs \(outside any test\)[\s\S]*loading\.test\.mjs: its exit was waited on 110\.0 s past its last test, spared because its unit was busy/);
});

test("4.34 · on Windows a process listing that fails or never settles kills nothing at the grace: the stuck file is killed at the unit's limit and named as idle without exiting, with one listing in flight at a time", async (t) => {
  const listings = {
    fails: { calls: 0, read() { this.calls++; return Promise.reject(new Error("Get-CimInstance: access denied")); } },
    "never settles": { calls: 0, read() { this.calls++; return new Promise(() => {}); } },
  };
  for (const [kind, listing] of Object.entries(listings)) {
    const root = fixture(t, { "nested/exit-hang.test.mjs": exitHang("passes") });
    const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env: process.env, unitLimitMs: 8_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses: () => listing.read(), stdio: "ignore" });
    assert.notEqual(result.code, 0, kind);
    assert.equal(result.timedOut, true, `${kind}: no reading, no kill at the 2 s grace, so the unit's 8 s limit killed it`);
    assert.deepEqual(result.exitHung, [], `${kind}: the watch killed nothing`);
    assert.deepEqual(relative(root, result.idle), ["nested/exit-hang.test.mjs"], kind);
    const reason = unitReason(result, root);
    assert.match(reason, /nested\/exit-hang\.test\.mjs: its last reported test ended, and its process sat idle without exiting/, `${kind}: ${reason}`);
    assert.doesNotMatch(reason, /a file may be stuck loading/, kind);
  }
  assert.ok(listings.fails.calls >= 1, "the failing listing was read");
  assert.equal(listings["never settles"].calls, 1, "a listing still in flight is never read again");
});

test("4.34 · on Windows a stuck file is killed by the exit watch about a grace after the first process listing that lands quiet, never at the grace after its last test while listings were failing", async (t) => {
  const root = fixture(t, { "nested/exit-hang.test.mjs": exitHang("passes") });
  let runner;
  let firstCall;
  let firstReading;
  const failingForMs = 5_000;
  const windowsProcesses = async () => {
    firstCall ??= Date.now();
    if (Date.now() - firstCall < failingForMs) throw new Error("Get-CimInstance: access denied");
    firstReading ??= Date.now();
    return [{ pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" }];
  };
  const started = Date.now();
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env: process.env, unitLimitMs: 60_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses, stdio: "ignore", onSpawn: (child) => (runner = child) });
  const killedAt = started + result.ms;
  assert.ok(firstReading !== undefined, "a listing landed before the unit ended");
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false, "the exit watch, not the unit's 60 s limit, killed the unit");
  assert.deepEqual(relative(root, result.exitHung), ["nested/exit-hang.test.mjs"]);
  assert.ok(killedAt - firstReading >= 1_900, `killed ${killedAt - firstReading} ms after the first quiet reading, short of the 2 s grace`);
});

test("4.34 · on Windows a file waited on past the grace with no process listing that then exits by itself is reported spared with its seconds, its row saying the listing was missing, not that its unit was busy", async (t) => {
  const { root, env, evidence, folder } = evidenceFixture(t, {
    "nested/exit-slow.test.mjs": exitSlow,
    "quick.test.mjs": `import { test } from "node:test";\ntest("quick", () => {});`,
  });
  const result = await runUnit({ root, files: ["nested/exit-slow.test.mjs", "quick.test.mjs"], env, evidence, unitLimitMs: 60_000, exitGraceMs: 3_000, platform: "win32", windowsProcesses: () => Promise.reject(new Error("Get-CimInstance: access denied")), stdio: "ignore" });
  assert.equal(result.code, 0);
  assert.equal(result.timedOut, false);
  assert.deepEqual(result.exitHung, []);
  assert.deepEqual(result.spared?.map(({ file }) => file), [path.join(root, "nested", "exit-slow.test.mjs")]);
  const { seconds } = result.spared[0];
  assert.ok(seconds >= 3.5 && seconds * 1_000 <= result.ms, `${seconds} s from its last test's end to its exit, which blocked 4 s, within the unit's ${result.ms} ms`);
  const reason = unitReason(result, root);
  const clause = reason.split(";").find((part) => part.includes("nested/exit-slow.test.mjs"));
  assert.equal(clause?.includes(`${seconds.toFixed(1)} s`), true, `the row names the file with its seconds: ${reason}`);
  assert.match(clause, /listing/, `the row says the process listing was missing: ${reason}`);
  assert.doesNotMatch(clause, /because its unit was busy/);
  const report = JSON.parse(readFileSync(path.join(folder(), "result.json"), "utf8"));
  assert.deepEqual(report.spared.map((spared) => ({ file: spared.file, seconds: spared.seconds })), [{ file: "nested/exit-slow.test.mjs", seconds }]);
});

test("4.34 · on Windows the default process listing reads this process with its parent, its command line and its CPU time in milliseconds", { skip: process.platform !== "win32" && "platform:win32: needs Windows" }, async () => {
  const { windowsProcesses } = await import("./unit-run.mjs");
  const own = async () => (await windowsProcesses()).find((row) => row.pid === process.pid);
  const used = () => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1_000;
  };
  const outer = used();
  const before = await own();
  const spinFrom = used();
  while (used() - spinFrom < 500) {}
  const spun = used() - spinFrom;
  const after = await own();
  const between = used() - outer;
  assert.equal(before.ppid, process.ppid);
  const startedMs = Date.now() - process.uptime() * 1_000;
  assert.ok(Math.abs(after.createdMs - startedMs) < 5_000, `created at ${after.createdMs}, in milliseconds since the epoch, where node reads this process starting at ${startedMs.toFixed(0)}`);
  assert.match(after.commandLine, /unit-run\.test\.mjs/);
  const grew = after.cpuMs - before.cpuMs;
  assert.ok(grew >= spun - 50 && grew <= between + 50, `${grew} ms of CPU in the listing, against ${spun.toFixed(0)} ms spun and ${between.toFixed(0)} ms used between the listings' calls by node's own reading`);
});

test("4.35 · on Windows, before the exit watch kills, it saves a capture beside the unit's result: each stuck file's last ended test and whether its process is alive, the runner's process tree, and two thread listings about 2 s apart", async (t) => {
  const { root, env, evidence, folder } = evidenceFixture(t, {
    "nested/exit-hang.test.mjs": exitHang("passes", "passes too"),
    "other-hang.test.mjs": exitHang("only"),
  });
  let runner;
  const rows = () => [
    { pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" },
    { pid: runner.pid + 1, ppid: runner.pid, cpuMs: 80, commandLine: "node --import tsx nested\\exit-hang.test.mjs" },
    { pid: runner.pid + 2, ppid: 4, cpuMs: 9_000, commandLine: "explorer.exe" },
  ];
  const listings = [];
  const windowsThreads = async (pids) => {
    listings.push({ pids, at: Date.now(), runnerUp: runner.exitCode === null && runner.signalCode === null });
    return [{ pid: runner.pid + 1, tid: listings.length, cpuMs: 5, waitReason: "UserRequest", state: 5 }];
  };
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs", "other-hang.test.mjs"], env, evidence, unitLimitMs: 60_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses: async () => rows(), windowsThreads, stdio: "ignore", onSpawn: (child) => (runner = child) });
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false);
  assert.deepEqual(relative(root, result.exitHung), ["nested/exit-hang.test.mjs", "other-hang.test.mjs"]);
  assert.equal(existsSync(path.join(folder(), "result.json")), true);
  const capture = JSON.parse(readFileSync(path.join(folder(), "exit-capture.json"), "utf8"));
  assert.deepEqual(capture.files.toSorted((a, b) => a.file.localeCompare(b.file)), [
    { file: "nested/exit-hang.test.mjs", lastEnded: "passes too", alive: true },
    { file: "other-hang.test.mjs", lastEnded: "only", alive: false },
  ]);
  assert.deepEqual(capture.processes.toSorted((a, b) => a.pid - b.pid), rows().slice(0, 2));
  assert.equal(listings.length, 2, "two thread listings");
  assert.ok(listings.every(({ runnerUp }) => runnerUp), "both taken before the kill");
  assert.ok(listings[0].pids.includes(runner.pid + 1), "the stuck file's process is among the threads' processes");
  assert.deepEqual(capture.threads.map(({ rows: listed }) => listed.map(({ tid }) => tid)), [[1], [2]]);
  assert.equal(capture.cut, undefined, "a capture that finished is not marked cut");
  assert.equal(capture.error, undefined, "a capture that finished carries no error");
  const at = capture.threads.map(({ at: when }) => new Date(when).getTime());
  assert.ok(at[1] - at[0] >= 1_500, `thread listings ${at[1] - at[0]} ms apart`);
});

test("4.35 · on Windows a capture that overruns its bound is cut off: the stuck file is killed by the grace plus the bound, failing as it would without one", async (t) => {
  const { root, env, evidence, folder } = evidenceFixture(t, { "nested/exit-hang.test.mjs": exitHang("passes") });
  let runner;
  let threadCalls = 0;
  const windowsThreads = () => {
    threadCalls++;
    return new Promise(() => {});
  };
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env, evidence, unitLimitMs: 12_000, exitGraceMs: 2_000, captureLimitMs: 1_000, platform: "win32", windowsProcesses: async () => [{ pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" }], windowsThreads, stdio: "ignore", onSpawn: (child) => (runner = child) });
  assert.ok(threadCalls >= 1, "the capture was attempted");
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, false, `killed at the 2 s grace and the 1 s bound, before the unit's 12 s deadline, which the default ${CAPTURE_LIMIT_MS / 1000} s bound would pass`);
  assert.deepEqual(relative(root, result.exitHung), ["nested/exit-hang.test.mjs"]);
  assert.equal(existsSync(path.join(folder(), "result.json")), true);
  const capture = JSON.parse(readFileSync(path.join(folder(), "exit-capture.json"), "utf8"));
  assert.ok(typeof capture.cut === "string" && capture.cut !== "", "the capture says it was cut at its bound");
  assert.deepEqual(capture.files, [{ file: "nested/exit-hang.test.mjs", lastEnded: "passes", alive: false }]);
  assert.deepEqual(capture.processes, [{ pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" }]);
  assert.equal(capture.error, undefined);
});

test("4.35 · on Windows a capture whose process listing fails still saves what it knows beside the result: the failure's message and the stuck file's last ended test, and the unit fails by its limit's kill", async (t) => {
  const { root, env, evidence, folder } = evidenceFixture(t, { "nested/exit-hang.test.mjs": exitHang("passes", "passes too") });
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env, evidence, unitLimitMs: 8_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses: () => Promise.reject(new Error("Get-CimInstance: access denied")), windowsThreads: async () => [], stdio: "ignore" });
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, true, "no reading, no kill at the grace: killed at the unit's 8 s limit");
  assert.deepEqual(relative(root, result.idle), ["nested/exit-hang.test.mjs"]);
  assert.equal(existsSync(path.join(folder(), "result.json")), true);
  const capture = JSON.parse(readFileSync(path.join(folder(), "exit-capture.json"), "utf8"));
  assert.equal(capture.error, "Get-CimInstance: access denied");
  assert.equal(capture.cut, undefined);
  assert.deepEqual(capture.files.map(({ file, lastEnded }) => ({ file, lastEnded })), [{ file: "nested/exit-hang.test.mjs", lastEnded: "passes too" }]);
});

test("4.35 · on Windows the capture runs before the unit's limit kills a unit with a file ended but not exited: the stuck file, the runner's process tree and two thread listings, all taken before the kill", async (t) => {
  const { root, env, evidence, folder } = evidenceFixture(t, { "nested/exit-hang.test.mjs": exitHang("passes") });
  let runner;
  let calls = 0;
  const rows = () => [
    { pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" },
    { pid: runner.pid + 1, ppid: runner.pid, cpuMs: 80, commandLine: "node --import tsx nested\\exit-hang.test.mjs" },
  ];
  const windowsProcesses = () => (++calls === 1 ? new Promise(() => {}) : Promise.resolve(rows()));
  const listings = [];
  const windowsThreads = async () => {
    listings.push({ runnerUp: runner.exitCode === null && runner.signalCode === null });
    return [{ pid: runner.pid + 1, tid: listings.length, cpuMs: 5, waitReason: "UserRequest", state: 5 }];
  };
  const result = await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env, evidence, unitLimitMs: 8_000, exitGraceMs: 2_000, platform: "win32", windowsProcesses, windowsThreads, stdio: "ignore", onSpawn: (child) => (runner = child) });
  assert.notEqual(result.code, 0);
  assert.equal(result.timedOut, true, "the first listing never settled, so only the unit's 8 s limit killed it");
  assert.deepEqual(relative(root, result.idle), ["nested/exit-hang.test.mjs"]);
  assert.equal(existsSync(path.join(folder(), "result.json")), true);
  const capture = JSON.parse(readFileSync(path.join(folder(), "exit-capture.json"), "utf8"));
  assert.deepEqual(capture.files, [{ file: "nested/exit-hang.test.mjs", lastEnded: "passes", alive: true }]);
  assert.deepEqual(capture.processes, rows());
  assert.deepEqual(listings.map(({ runnerUp }) => runnerUp), [true, true], "both thread listings were taken before the kill");
  assert.equal(capture.cut, undefined);
  assert.equal(capture.error, undefined);
});

test("4.35 · on Windows a capture that finishes after its bound leaves the cut capture in place, still naming the listing it was waiting on and holding no thread listing", async (t) => {
  const { root, env, evidence, folder } = evidenceFixture(t, { "nested/exit-hang.test.mjs": exitHang("passes") });
  let runner;
  let calls = 0;
  let release;
  let finished;
  const held = new Promise((done) => (release = done));
  const lateFinish = new Promise((done) => (finished = done));
  const windowsThreads = async () => {
    calls++;
    if (calls === 1) await held;
    else finished();
    return [{ pid: runner.pid, tid: calls, cpuMs: 5, waitReason: "UserRequest", state: 5 }];
  };
  await runUnit({ root, files: ["nested/exit-hang.test.mjs"], env, evidence, unitLimitMs: 12_000, exitGraceMs: 2_000, captureLimitMs: 1_000, platform: "win32", windowsProcesses: async () => [{ pid: runner.pid, ppid: process.pid, cpuMs: 300, commandLine: "node --test" }], windowsThreads, stdio: "ignore", onSpawn: (child) => (runner = child) });
  const cutCapture = readFileSync(path.join(folder(), "exit-capture.json"), "utf8");
  assert.match(JSON.parse(cutCapture).cut, /first thread listing/);
  release();
  await lateFinish;
  await new Promise(setImmediate);
  assert.equal(calls, 2, "the capture ran to its end after the bound");
  assert.equal(readFileSync(path.join(folder(), "exit-capture.json"), "utf8"), cutCapture);
  assert.deepEqual(JSON.parse(cutCapture).threads, []);
});
