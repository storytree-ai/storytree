import assert from "node:assert/strict";
import { hostname } from "node:os";
import { test } from "node:test";
import { connect } from "@storytree/library";
import { liveReadings, PLAN_USAGE_DATABASE, planUsageStore } from "@storytree/plan-usage";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName, withTestServerTurn } from "@storytree/project-and-caller/testing/pg";
import { runHook, storytreeHome, projectFolder, useHookBuild } from "../testing/hook-world.js";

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
