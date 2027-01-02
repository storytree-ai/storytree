import assert from "node:assert/strict";
import { hostname } from "node:os";
import { test, type TestContext } from "node:test";
import { connect } from "@storytree/library";
import { liveReadings, PLAN_USAGE_DATABASE, planUsageStore } from "@storytree/plan-usage";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName, withTestServerTurn } from "@storytree/project-and-caller/testing/pg";
import { retryStep, waitUntil } from "@storytree/test-waits";
import pg from "pg";
import { runHook, storytreeHome, projectFolder, useHookBuild } from "../testing/hook-world.js";
import { statusLine } from "./status-line.js";

useHookBuild();

const GUARDED = { STORYTREE_TEST_GUARD_MS: "60000" };
const LINE = "storytree · holds nothing · no other agents working";

test("3.76 · the status line in a project records the Claude weekly reading its input carries, its printed line unchanged, and a malformed reading records nothing", { timeout: 300_000 }, () => withTestServerTurn(PLAN_USAGE_DATABASE, async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      const home = storytreeHome(dir, true);
      const resets = Math.floor(Date.now() / 1000) + 2 * 86_400;
      const status = async (session: string, rateLimits: unknown) => {
        const input = JSON.stringify({ hook_event_name: "Status", session_id: session, cwd: folder, workspace: { current_dir: folder, project_dir: folder }, rate_limits: rateLimits });
        const ran = await runHook("statusline", input, home, [], GUARDED);
        assert.deepEqual({ code: ran.code, stderr: ran.stderr, stdout: ran.stdout }, { code: 0, stderr: "", stdout: LINE }, session);
      };
      const db = await planUsageStore(storytree);
      const claude = async () => (await liveReadings(db)).find((reading) => reading.engine === "claude");

      const good = `${project}-good`;
      const started = Date.now();
      await status(good, { five_hour: { used_percentage: 99, resets_at: resets - 3600 }, seven_day: { used_percentage: 63, resets_at: resets } });
      const reading = await claude();
      const { seenAt, ...rest } = reading!;
      assert.deepEqual(rest, {
        engine: "claude",
        window: "week",
        percent: 63,
        resetsAt: new Date(resets * 1000).toISOString(),
        source: "Claude Code status line",
        machine: hostname(),
        session: good,
      });
      assert.ok(Date.parse(seenAt) >= started - 1000 && Date.parse(seenAt) <= Date.now() + 1000);

      await status(`${project}-bad`, { seven_day: { used_percentage: 150, resets_at: resets } });
      assert.equal((await claude())?.session, good, "a malformed reading leaves the earlier one");
    });
  } finally {
    await storytree.close();
    await dropTestProjects([project]);
  }
}));

test("3.76 · a status line whose reading waits on a locked plan_usage table past its window prints its line unchanged", { timeout: 300_000 }, (t: TestContext) => withTestServerTurn(PLAN_USAGE_DATABASE, async () => {
  const retryTest = { diagnostic: (message: string) => t.diagnostic(message), ...(t.filePath === undefined ? {} : { filePath: t.filePath }) };
  const project = uniqueProjectName();
  const usage = new URL(testServerUrl());
  usage.pathname = `/${PLAN_USAGE_DATABASE}`;
  const was = process.env.STORYTREE_HOME;
  try {
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      process.env.STORYTREE_HOME = storytreeHome(dir, true);
      const resets = Math.floor(Date.now() / 1000) + 2 * 86_400;
      const input = (session: string) => JSON.stringify({ hook_event_name: "Status", session_id: session, cwd: folder, workspace: { current_dir: folder, project_dir: folder }, rate_limits: { seven_day: { used_percentage: 41, resets_at: resets } } });
      assert.equal(await statusLine(input(`${project}-warm`), 60_000), LINE);

      const lock = new pg.Client({ connectionString: usage.href });
      const watcher = new pg.Client({ connectionString: usage.href });
      let lost: Error | undefined;
      lock.on("error", (error) => { lost ??= error; });
      watcher.on("error", (error) => { lost ??= error; });
      await lock.connect();
      await watcher.connect();
      try {
        const pid = (await lock.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
        await lock.query("BEGIN");
        await lock.query("LOCK TABLE plan_usage IN EXCLUSIVE MODE");
        const stalled = async () => (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).rows.length;

        const emptyLine = (error: unknown) => error instanceof assert.AssertionError && error.actual === "";
        await retryStep(retryTest, "the status line worked out inside its window", async () => {
          let line: string | undefined;
          const printed = statusLine(input(`${project}-stalled`), 4_500).then((answer) => (line = answer));
          await waitUntil(async () => (await stalled()) > 0 || line === "", 20_000, "the status line's recording to wait on the locked plan_usage table");
          await printed;
          await waitUntil(async () => (await stalled()) === 0, 20_000, "the stalled recording to end before the lock is given up");
          assert.equal(line, LINE);
        }, { retries: 2, retryable: emptyLine });
        assert.equal(lost, undefined, "the lock or the watcher lost its connection");
      } finally {
        await lock.end();
        await watcher.end();
      }
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    await dropTestProjects([project]);
  }
}));
