import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { CLOSE_OUT_REMINDER, runHook } from "./index.js";

test("3.17 a turn (or a Pi run) that ends with its branch merged and no close-out is asked, once, to close out; a fresh branch with no commits of its own (made by checkout or as a workspace), a branch still ahead, main, a stop the reminder caused, a session that closed out, or a pool lane its runner started is not", async () => {
  const project = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  const lane = process.env.STORYTREE_LANE_RUN;
  delete process.env.STORYTREE_LANE_RUN;
  try {
    await withTempDir(async (dir) => {
      const origin = path.join(dir, "origin.git");
      const site = path.join(dir, "site");
      git(dir, "init", "--bare", "-b", "main", origin);
      git(dir, "init", "-b", "main", site);
      writeFileSync(path.join(site, ".storytree.json"), `${JSON.stringify({ project })}\n`);
      const home = path.join(dir, "storytree-home");
      mkdirSync(home);
      process.env.STORYTREE_HOME = home;
      await approveCheckout(site, project, home);
      git(site, "add", ".");
      git(site, "commit", "-m", "first");
      git(site, "remote", "add", "origin", origin);
      git(site, "push", "-q", "origin", "main");
      const stop = (session: string, extra: Record<string, unknown> = {}, harness = "claude-code") =>
        runHook({ argv: [harness, CLOSE_OUT_REMINDER], input: JSON.stringify({ hook_event_name: "Stop", session_id: session, cwd: site, ...extra }) });
      const [asked, again, caused, done] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

      assert.equal(await stop(asked), undefined, "on main: nothing to close out");
      const workspace = path.join(dir, "workspace");
      git(site, "fetch", "-q", "origin");
      git(site, "worktree", "add", "-q", "-b", "claude/increment-x", workspace, "refs/remotes/origin/main");
      assert.equal(await stop(asked, { cwd: workspace }), undefined, "a fresh workspace branch at main has no work of its own to have merged");
      git(site, "checkout", "-q", "-b", "fix-login");
      assert.equal(await stop(asked), undefined, "a fresh branch at main has no work of its own to have merged");
      git(site, "commit", "-q", "--allow-empty", "-m", "fix");
      assert.equal(await stop(asked), undefined, "its branch is still ahead of main");

      git(site, "push", "-q", "origin", "fix-login:main");
      git(site, "fetch", "-q", "origin");
      const reminder = JSON.parse((await stop(asked)) ?? "{}") as { decision?: string; reason?: string };
      assert.equal(reminder.decision, "block");
      assert.match(reminder.reason ?? "", /fix-login/);
      assert.match(reminder.reason ?? "", /storytree session close-out --safe yes\|no --why/);
      assert.equal(await stop(asked), undefined, "asked once per session");
      process.env.STORYTREE_LANE_RUN = "4242-lane";
      try {
        assert.equal(await stop(randomUUID()), undefined, "a pool lane is not asked");
        assert.equal(await stop(randomUUID(), {}, "codex"), undefined, "a Codex pool lane is not asked");
      } finally {
        delete process.env.STORYTREE_LANE_RUN;
      }
      const codex = JSON.parse((await stop(randomUUID(), {}, "codex")) ?? "{}") as { decision?: string };
      assert.equal(codex.decision, "block", "a Codex session is asked the same way");
      const settle = (session: string, extra: Record<string, unknown> = {}) =>
        runHook({ argv: ["pi", CLOSE_OUT_REMINDER], input: JSON.stringify({ type: "agent_before_settle", hook_event_name: "agent_before_settle", session_id: session, cwd: site, outcome: "completed", continue: false, ...extra }) });
      const piSession = randomUUID();
      assert.equal(await settle(piSession, { outcome: "aborted" }), undefined, "a run the user stopped is not asked");
      assert.equal(await settle(piSession, { continue: true }), undefined, "a run something else continues settles again later");
      const pi = JSON.parse((await settle(piSession)) ?? "{}") as { continue?: boolean; entries?: { type?: string; customType?: string; content?: string; display?: boolean }[] };
      assert.equal(pi.continue, true);
      assert.equal(pi.entries?.length, 1);
      assert.equal(pi.entries?.[0]?.type, "custom_message");
      assert.equal(pi.entries?.[0]?.display, true);
      assert.match(pi.entries?.[0]?.content ?? "", /storytree session close-out --safe yes\|no --why/);
      assert.equal(await settle(piSession), undefined, "a Pi session is asked once too");
      assert.equal(await stop(again, { stop_hook_active: true }), undefined, "never again for the turn the reminder itself caused");

      const sees = (harness: string, session: string, input: Record<string, unknown>) =>
        runHook({ argv: [harness], input: JSON.stringify({ session_id: session, cwd: site, ...input }) });
      const closedByTool = randomUUID();
      const closedByShell = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      const [neverClosed, listedOnly, readOnly, wrongEvent] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await sees("claude-code", closedByTool, { hook_event_name: "PreToolUse", tool_name: "mcp__storytree__close_out", tool_use_id: "toolu_close_out", tool_input: { safe: true, why: "merged" } });
      await sees("claude-code", closedByShell[0]!, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "toolu_shell", tool_input: { command: "pnpm storytree session close-out --safe yes --why merged" }, tool_response: { stdout: "" } });
      await sees("claude-code", closedByShell[1]!, { hook_event_name: "PostToolUse", tool_name: "PowerShell", tool_use_id: "toolu_powershell", tool_input: { command: "pnpm -s storytree session close-out --safe no --why waiting" }, tool_response: { stdout: "" } });
      await sees("codex", closedByShell[2]!, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "call_shell", tool_input: { command: "pnpm storytree session close-out --safe yes --why merged" }, tool_response: "" });
      await sees("codex", closedByShell[3]!, { hook_event_name: "PreToolUse", tool_name: "mcp__storytree__close_out", tool_use_id: "call_close_out", tool_input: { safe: true, why: "merged" } });
      await sees("claude-code", listedOnly, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "toolu_list", tool_input: { command: "pnpm storytree session list" }, tool_response: { stdout: "" } });
      await sees("claude-code", readOnly, { hook_event_name: "PreToolUse", tool_name: "mcp__storytree__open", tool_use_id: "toolu_open", tool_input: { id: "x" } });
      await sees("claude-code", wrongEvent, { hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "toolu_before", tool_input: { command: "pnpm storytree session close-out --safe yes --why merged" } });

      assert.equal(await stop(closedByTool), undefined, "a session whose close_out tool call the hook saw is not asked");
      for (const session of closedByShell) assert.equal(await stop(session, {}, session === closedByShell[2] || session === closedByShell[3] ? "codex" : "claude-code"), undefined, "a session whose close-out command or tool call the hook saw is not asked");
      for (const [name, session] of [["never closed out", neverClosed], ["only listed sessions", listedOnly], ["only opened a record", readOnly], ["a close-out command seen before it ran", wrongEvent]] as const) {
        const asking = JSON.parse((await stop(session)) ?? "{}") as { decision?: string };
        assert.equal(asking.decision, "block", `${name}: still asked`);
      }
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    if (lane !== undefined) process.env.STORYTREE_LANE_RUN = lane;
    await dropTestProjects([project]);
  }
});
