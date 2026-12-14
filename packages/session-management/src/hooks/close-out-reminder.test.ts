import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import type { Library } from "@storytree/library";
import type { DoorWords } from "@storytree/library/verbs";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { SESSION_VERBS } from "../door/verbs.js";
import { CLOSE_OUT_REMINDER, runHook } from "./index.js";

interface Site {
  readonly dir: string;
  readonly site: string;
  readonly stop: (session: string, extra?: Record<string, unknown>, harness?: string) => Promise<string | undefined>;
}

async function inSite(body: (site: Site) => Promise<void>): Promise<void> {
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
      await body({ dir, site, stop });
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    if (lane !== undefined) process.env.STORYTREE_LANE_RUN = lane;
    await dropTestProjects([project]);
  }
}

function mergeBranch(site: string): void {
  git(site, "checkout", "-q", "-b", "fix-login");
  git(site, "commit", "-q", "--allow-empty", "-m", "fix");
  git(site, "push", "-q", "origin", "fix-login:main");
  git(site, "fetch", "-q", "origin");
}

test("3.17 a turn (or a Pi run) that ends with its branch merged and no close-out is asked, once, to close out; a fresh branch with no commits of its own (made by checkout or as a workspace), a branch still ahead, main, a stop the reminder caused, a session that closed out, or a pool lane its runner started is not", async () => {
  await inSite(async ({ dir, site, stop }) => {
    const [asked, again] = [randomUUID(), randomUUID()];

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
  });
});

test("3.17 a session closed out through the door's close-out verb is not asked; one whose close-out failed, one whose hook only saw a close_out call or a --help command, and one that never closed out are", async () => {
  await inSite(async ({ dir, site, stop }) => {
    mergeBranch(site);
    const sees = (session: string, input: Record<string, unknown>) =>
      runHook({ argv: ["claude-code"], input: JSON.stringify({ session_id: session, cwd: site, ...input }) });
    const words: DoorWords = { door: "command", say: (step) => (step.command === undefined ? step.tool! : `storytree ${step.command}`) };
    const closeOutVerb = SESSION_VERBS.find((one) => "name" in one.tool && one.tool.name === "close_out");
    assert.ok(closeOutVerb, "the door's session verbs carry close_out");
    const verbHome = path.join(dir, "verb-home");
    mkdirSync(verbHome);
    const verbProject = uniqueProjectName();
    const log = await openActivityLog(testServerUrl());
    try {
      const asVerb = (session: string, through: ActivityLog) => ({ log: through, library: {} as Library, project: verbProject, session, harness: "claude-code", folder: verbHome, home: verbHome });
      const closedByVerb = randomUUID();
      await closeOutVerb.act({ safe: true, why: "merged" }, asVerb(closedByVerb, log), words);
      assert.equal(await stop(closedByVerb), undefined, "a session closed out through the door's close-out verb is not asked");

      const failed = randomUUID();
      const broken = new Proxy(log, { get: (target, key) => (key === "locked" ? async () => { throw new Error("the log is unavailable"); } : Reflect.get(target, key)) });
      await assert.rejects(closeOutVerb.act({ safe: true, why: "merged" }, asVerb(failed, broken), words), /the log is unavailable/);
      const stillAsked = JSON.parse((await stop(failed)) ?? "{}") as { decision?: string };
      assert.equal(stillAsked.decision, "block", "a close-out that failed leaves the session asked");
    } finally {
      await log.close();
      await dropTestProjects([verbProject]);
    }

    const [helped, requested, never] = [randomUUID(), randomUUID(), randomUUID()];
    await sees(helped, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "toolu_help", tool_input: { command: "pnpm storytree session close-out --help" }, tool_response: { stdout: "" } });
    await sees(requested, { hook_event_name: "PreToolUse", tool_name: "mcp__storytree__close_out", tool_use_id: "toolu_close_out", tool_input: { safe: true, why: "merged" } });
    for (const [name, session] of [["only asked for the close-out command's help", helped], ["only had a close_out call seen before it ran", requested], ["never closed out", never]] as const) {
      const asking = JSON.parse((await stop(session)) ?? "{}") as { decision?: string };
      assert.equal(asking.decision, "block", `${name}: still asked`);
    }
  });
});
