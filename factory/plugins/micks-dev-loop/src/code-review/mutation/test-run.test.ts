import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, runTests, type TestRun } from "../index.js";
import { adding, write } from "./testing/mutation-fixtures.js";

const ENVIRONED: Record<string, string> = {
  "packages/environed/package.json": JSON.stringify({ name: "@t/environed", type: "module" }),
  "packages/environed/src/same.mjs": "export const same = (a, b) => a === b;\n",
  "packages/environed/src/same.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { test } from \"node:test\";",
    "import { same } from \"./same.mjs\";",
    "test(\"same, as no session\", () => {",
    "  assert.deepEqual([process.env.STORYTREE_SESSION_ID, process.env.CODEX_THREAD_ID, process.env.CLAUDE_CODE_SESSION_ID, process.env.STORYTREE_EMBEDDER], [undefined, undefined, undefined, \"off\"]);",
    "  assert.equal(same(1, 1), true);",
    "});",
  ].join("\n") + "\n",
};

test("20.7 · a report run from inside an agent's session gives its tests the environment `pnpm test` gives them, so a test reading it passes unbroken and catches its break", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-environed-"));
  try {
    write(dir, ENVIRONED);
    const lane: TestRun = (root, tests, limitMs, env = process.env) => runTests(root, tests, limitMs, { ...env, STORYTREE_SESSION_ID: "a-lane", CODEX_THREAD_ID: "a-thread", CLAUDE_CODE_SESSION_ID: "a-claude" });
    const report = await mutationReport(dir, adding({ "packages/environed/src/same.mjs": ENVIRONED["packages/environed/src/same.mjs"]! }), [], { run: lane });
    assert.ok(report.ran);
    assert.deepEqual({ planted: report.planted, caught: report.caught, notRun: report.notRun }, { planted: 1, caught: 1, notRun: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.13 · a test run the report times out leaves no process of its tests running, even a busy loop below a parent in a process group of its own", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-leaky-"));
  const pids = join(dir, "pids");
  write(dir, { "leaky.test.mjs": [
    "import { spawn } from \"node:child_process\";",
    "import { writeFileSync } from \"node:fs\";",
    "import { test } from \"node:test\";",
    "test(\"waits on a spinning grandchild\", () => {",
    `  const parent = spawn(process.execPath, ["-e", ${JSON.stringify(`const spin = require("node:child_process").spawn(process.execPath, ["-e", "for (;;) {}"], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(pids)}, process.pid + " " + spin.pid); setInterval(() => {}, 1000);`)}], { stdio: "ignore", detached: true });`,
    "  return new Promise(() => {}).finally(() => process.kill(-parent.pid, \"SIGKILL\"));",
    "});",
  ].join("\n") + "\n" });
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let left: number[] = [];
  try {
    const run = runTests(dir, ["leaky.test.mjs"], 10_000);
    await waitUntil(() => existsSync(pids) && readFileSync(pids, "utf8").includes(" "), 20_000, "the test to start its spinning grandchild");
    left = readFileSync(pids, "utf8").split(" ").map(Number);
    assert.ok(left.every(alive), "both run while the test waits");
    const result = await run;
    assert.equal(result.timedOut, true);
    await waitUntil(() => !left.some(alive), 5_000, "the timed-out run's detached parent and its spinning child to be gone");
  } finally {
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
      }
    }
    await removeTemp(dir);
  }
});

const KILLED = { file: "packages/killed/src/on.mjs", text: "export const on = (x) => x === 1;\n" };
const KILLED_REACH = { tests: () => ["packages/killed/src/on.test.mjs"], downstream: () => [], damage: () => 0 };

test("20.44 · a custom run observing the selected tests gets the throwaway Postgres URL and data folder on every run, stopped and removed with the report, with an explicit environment value taking precedence", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-custom-run-pg-"));
  const scratch = mkdtempSync(join(tmpdir(), "qa-custom-run-pg-scratch-"));
  const names = ["STORYTREE_TEST_PG_URL", "STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_TEST_PG_DATA"] as const;
  const inherited = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  const testFile = "packages/killed/src/on.test.mjs";
  const admin = "postgres://explicit-admin.invalid/postgres";
  const pg = pathToFileURL(createRequire(createRequire(import.meta.url).resolve("@storytree/local-postgres")).resolve("pg")).href;
  const seen: { tests: string[]; url: string | undefined; admin: string | undefined; data: string | undefined; dataPresent: boolean }[] = [];
  try {
    write(dir, {
      [KILLED.file]: KILLED.text,
      [testFile]: [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { on } from \"./on.mjs\";",
        "test(\"uses the report's Postgres\", async () => {",
        "  assert.equal(typeof process.env.STORYTREE_TEST_PG_URL, \"string\");",
        "  assert.equal(typeof process.env.STORYTREE_TEST_PG_DATA, \"string\");",
        `  assert.equal(process.env.STORYTREE_TEST_PG_ADMIN_URL, ${JSON.stringify(admin)});`,
        `  const { default: pg } = await import(${JSON.stringify(pg)});`,
        "  const client = new pg.Client(process.env.STORYTREE_TEST_PG_URL);",
        "  await client.connect();",
        "  try { assert.equal((await client.query(\"SELECT 1 AS one\")).rows[0].one, 1); } finally { await client.end(); }",
        "  assert.equal(on(1), true);",
        "});",
      ].join("\n") + "\n",
    });
    const run: TestRun = async (root, tests, limitMs, env, options) => {
      const data = env?.["STORYTREE_TEST_PG_DATA"];
      seen.push({ tests: [...tests], url: env?.["STORYTREE_TEST_PG_URL"], admin: env?.["STORYTREE_TEST_PG_ADMIN_URL"], data, dataPresent: data !== undefined && existsSync(data) });
      return runTests(root, tests, limitMs, env, options);
    };
    const report = await mutationReport(dir, adding({ [KILLED.file]: KILLED.text }), [], { run, scratch, reach: KILLED_REACH, env: { STORYTREE_TEST_PG_ADMIN_URL: admin } });
    assert.ok(report.ran);
    const first = seen[0]!;
    assert.equal(typeof first.url, "string", "the custom run receives the throwaway Postgres URL");
    assert.equal(typeof first.data, "string");
    assert.equal(dirname(dirname(first.data!)), scratch);
    for (const one of seen) {
      assert.deepEqual(one.tests, [testFile]);
      assert.equal(one.url, first.url);
      assert.equal(one.admin, admin);
      assert.equal(one.data, first.data);
      assert.equal(one.dataPresent, true);
    }
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors, notRun: report.notRun }, { planted: 1, caught: 1, survivors: [], notRun: [] });
    assert.equal(existsSync(first.data!), false);
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith("st-mutation-pg-")), []);
  } finally {
    for (const [name, value] of inherited) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await removeTemp(dir);
    await removeTemp(scratch);
  }
});

async function killedMidBreak(dir: string, diff: string, scratch: string, beside: () => Promise<void> = async () => {}): Promise<void> {
  const script = join(dir, "hang.mjs");
  const planted = join(dir, "planted");
  writeFileSync(script, [
    `import { mutationReport } from ${JSON.stringify(new URL("./mutation.ts", import.meta.url).href)};`,
    "import { readFileSync, writeFileSync } from \"node:fs\";",
    "import { join } from \"node:path\";",
    "setInterval(() => {}, 1000);",
    `const reach = { tests: () => ["packages/killed/src/on.test.mjs"], downstream: () => [], damage: () => 0 };`,
    `const first = ${JSON.stringify(KILLED.text)};`,
    `await mutationReport(${JSON.stringify(dir)}, ${JSON.stringify(diff)}, [], { scratch: ${JSON.stringify(scratch)}, reach, run: async (root) => readFileSync(join(root, ${JSON.stringify(KILLED.file)}), "utf8") === first ? { passed: true, ms: 1 } : (writeFileSync(${JSON.stringify(planted)}, ""), new Promise(() => {})) });`,
  ].join("\n") + "\n");
  const hanging = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), script], { cwd: dir, stdio: "ignore" });
  const gone = new Promise((resolve) => hanging.once("exit", resolve));
  try {
    await waitUntil(() => existsSync(planted), 30_000, "the hanging report to plant its break");
    await beside();
  } finally {
    hanging.kill("SIGKILL");
    await gone;
  }
}

test("20.8 · a report never changes the checkout it is given: its breaks are planted in a copy, so a reader of the checkout, or a report beside it, sees its files unchanged, and a killed report's copy is removed by the next report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-killed-"));
  const scratch = mkdtempSync(join(tmpdir(), "qa-killed-scratch-"));
  const target = join(dir, KILLED.file);
  const diff = adding({ [KILLED.file]: KILLED.text });
  try {
    write(dir, { [KILLED.file]: KILLED.text });
    const seen: { checkout: string; ran: string }[] = [];
    const report = await mutationReport(dir, diff, [], { scratch, reach: KILLED_REACH, run: async (root) => { seen.push({ checkout: readFileSync(target, "utf8"), ran: readFileSync(join(root, KILLED.file), "utf8") }); return { passed: seen[seen.length - 1]!.ran === KILLED.text, ms: 1 }; } });
    assert.deepEqual({ ran: report.ran, caught: report.ran && report.caught }, { ran: true, caught: 1 });
    assert.deepEqual(seen.map(({ checkout }) => checkout), [KILLED.text, KILLED.text, KILLED.text], "the checkout unchanged while every run runs");
    assert.deepEqual(seen.map(({ ran }) => ran), [KILLED.text, KILLED.text, "export const on = (x) => x !== 1;\n"], "the break planted where the tests run");

    await killedMidBreak(dir, diff, scratch, async () => {
      assert.equal(readFileSync(target, "utf8"), KILLED.text, "the checkout unchanged while a break is planted");
      const beside = await mutationReport(dir, diff, [], { scratch, reach: KILLED_REACH, run: async (root) => ({ passed: readFileSync(join(root, KILLED.file), "utf8") === KILLED.text, ms: 1 }) });
      assert.deepEqual({ ran: beside.ran, caught: beside.ran && beside.caught }, { ran: true, caught: 1 }, "a report beside it runs on the original");
    });
    const left = readdirSync(scratch).filter((name) => name.startsWith("st-mutation-copy-"));
    assert.equal(left.length, 1, "the killed report's copy is left");
    assert.equal(readFileSync(target, "utf8"), KILLED.text);
    await mutationReport(dir, diff, [], { scratch, reach: KILLED_REACH, run: async () => ({ passed: true, ms: 1 }) });
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith("st-mutation-copy-")), [], "the next report removes it, and its own");
  } finally {
    await removeTemp(dir);
    await removeTemp(scratch);
  }
});

const ASKS_GIT: Record<string, string> = {
  "plugins/lab/package.json": JSON.stringify({ name: "lab", private: true, type: "module" }),
  "plugins/lab/src/on.mjs": "export const on = (x) => x === 1;\n",
  "plugins/lab/src/on.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import { realpathSync } from \"node:fs\";",
    "import { resolve } from \"node:path\";",
    "import { test } from \"node:test\";",
    "import { on } from \"./on.mjs\";",
    "const git = (...args) => execFileSync(\"git\", args, { cwd: import.meta.dirname, encoding: \"utf8\" }).trim();",
    "const top = realpathSync.native(git(\"rev-parse\", \"--show-toplevel\"));",
    "const head = git(\"rev-parse\", \"HEAD\");",
    "test(\"on\", () => { assert.equal(top, realpathSync.native(resolve(import.meta.dirname, \"../../..\"))); assert.match(head, /^[0-9a-f]{40}$/); assert.equal(on(1), true); });",
  ].join("\n") + "\n",
};

test("20.8 · a report's copy is a Git checkout of its own at the checkout's commit, so a test asking Git where it runs finds the copy and judges the break, and the checkout's repository is left as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-git-"));
  try {
    write(dir, ASKS_GIT);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "lab");
    const before = git("status", "--porcelain");
    const report = await mutationReport(dir, adding({ "plugins/lab/src/on.mjs": ASKS_GIT["plugins/lab/src/on.mjs"]! }));
    assert.deepEqual({ ran: report.ran, caught: report.ran && report.caught, notRun: report.ran && report.notRun }, { ran: true, caught: 1, notRun: [] });
    assert.equal(git("status", "--porcelain"), before);
  } finally {
    await removeTemp(dir);
  }
});

test("20.9 · the throwaway Postgres of a report killed outright is stopped and its folder removed when the next report starts, and a live report's, or a process its stale pid file names that is not its server, is left alone", async () => {
  const gone = spawn(process.execPath, ["-e", ""]);
  await new Promise((resolve) => gone.once("exit", resolve));
  const scratch = mkdtempSync(join(tmpdir(), "qa-scratch-"));
  const orphan = mkdtempSync(join(scratch, `st-mutation-pg-${gone.pid}-`));
  const stale = mkdtempSync(join(scratch, `st-mutation-pg-${gone.pid}-`));
  const live = mkdtempSync(join(scratch, `st-mutation-pg-${process.pid}-`));
  const dir = mkdtempSync(join(tmpdir(), "qa-orphan-"));
  const sleep = (...args: string[]) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ...args], { stdio: "ignore" });
  const server = sleep("-D", join(orphan, "data"));
  const stranger = sleep();
  try {
    assert.notEqual(server.pid, gone.pid, "the dead report's pid was handed to its server; run again");
    write(orphan, { "data/postmaster.pid": `${server.pid}\n${join(orphan, "data")}\n` });
    write(stale, { "data/postmaster.pid": `${stranger.pid}\n${join(stale, "data")}\n` });
    write(live, { "data/postmaster.pid": `${server.pid}\n${join(live, "data")}\n` });
    const report = await mutationReport(dir, "", [], { scratch });
    assert.ok(report.ran);
    await waitUntil(() => server.exitCode !== null || server.signalCode !== null, 10_000, "the orphaned server to stop");
    assert.equal(existsSync(orphan), false, "its folder goes");
    assert.equal(existsSync(live), true, "a live report's folder stays");
    await quietFor(() => stranger.exitCode !== null || stranger.signalCode !== null, 1_000, "a process that is not the folder's server ending");
  } finally {
    server.kill("SIGKILL");
    stranger.kill("SIGKILL");
    await removeTemp(scratch);
    await removeTemp(dir);
  }
});

test("20.22 · runTests from mutation.ts loaded by a require under tsx, as storytree's plugin loader loads it, runs a passing test file and resolves passed with that test named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-required-"));
  try {
    write(dir, { "ok.test.mjs": "import { test } from \"node:test\";\ntest(\"passes\", () => {});\n" });
    const required = createRequire(import.meta.url)(fileURLToPath(new URL("./mutation.ts", import.meta.url))) as { runTests: TestRun };
    const result = await required.runTests(dir, ["ok.test.mjs"], 30_000);
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["ok.test.mjs:2:1 passes"], failing: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.23 · runTests given an environment whose STORYTREE_FACTORY names a factory worktree runs a test file whose test sees no STORYTREE_FACTORY, and resolves passed with that test named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-unfactoried-"));
  try {
    write(dir, { "unfactoried.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\ntest(\"sees no factory\", () => {\n  assert.equal(process.env.STORYTREE_FACTORY, undefined);\n});\n" });
    const result = await runTests(dir, ["unfactoried.test.mjs"], 30_000, { ...process.env, STORYTREE_FACTORY: join(dir, "a-factory-worktree") });
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["unfactoried.test.mjs:3:1 sees no factory"], failing: [] });
  } finally {
    await removeTemp(dir);
  }
});

const LANE_VARIABLES = [
  "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL",
  "STORYTREE_GITHUB_AS", "STORYTREE_LANE_RUN", "STORYTREE_LANE_INCREMENT", "STORYTREE_SESSION_FILE", "STORYTREE_SESSION_ID",
  "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE", "CODEX_HOME", "CODEX_THREAD_ID", "KIMI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL",
];

test("20.64 · runTests, the run of the mutation report and of quality kill, starts its test files with none of the variables a lane runner puts in its engine's shell and without the box's gh wrapper folder on PATH, keeping the rest of PATH and the other variables", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-laned-"));
  try {
    const wrappers = [join(dir, "factory", "plugins", "micks-agent-runner", "box", "gh"), join(dir, "clone", "plugins", "micks-agent-runner", "box", "gh")];
    const kept = [join(dir, "tools"), join(dir, "other", "box", "gh")];
    write(dir, { "laned.test.mjs": [
      "import assert from \"node:assert/strict\";",
      "import path from \"node:path\";",
      "import { test } from \"node:test\";",
      "test(\"sees no lane\", () => {",
      `  assert.deepEqual(${JSON.stringify(LANE_VARIABLES)}.filter((name) => process.env[name] !== undefined), []);`,
      "  const folders = (process.env.PATH ?? \"\").split(path.delimiter);",
      `  assert.deepEqual(folders.filter((folder) => ${JSON.stringify(wrappers)}.includes(folder)), []);`,
      `  assert.deepEqual(folders.slice(0, ${kept.length}), ${JSON.stringify(kept)});`,
      "  assert.equal(process.env.LANED_KEPT, \"kept\");",
      "  assert.notEqual(process.env.STORYTREE_TEST_PG_URL, undefined);",
      "});",
    ].join("\n") + "\n" });
    const env: NodeJS.ProcessEnv = { ...process.env, ...Object.fromEntries(LANE_VARIABLES.map((name) => [name, "lane"])), LANED_KEPT: "kept", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "lane" };
    const pathKey = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = [kept[0], wrappers[0], kept[1], wrappers[1], env[pathKey]].join(delimiter);
    const result = await runTests(dir, ["laned.test.mjs"], 30_000, env);
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["laned.test.mjs:4:1 sees no lane"], failing: [] }, result.output);
  } finally {
    await removeTemp(dir);
  }
});
