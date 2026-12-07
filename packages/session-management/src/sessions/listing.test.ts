// Capability 4 · Sessions
import assert from "node:assert/strict";
import { test } from "node:test";

import { openActivityLog } from "../activity/index.js";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { sessionsListing } from "./index.js";

test("4.13 the sessions listing shows each listed session's state and why it needs you; a verified close-out shows only with all", async () => {
  const log = await openActivityLog(testServerUrl());
  try {
    const project = uniqueProjectName();
    const at = (session: string, branch: string) => ({ session, harness: "claude-code", source: "hook", folder: `/work/site/.claude/worktrees/${branch}`, branch }) as const;
    await log.append(project, { ...at("login", "fix-login"), kind: "prompt-submitted" });
    await log.append(project, { ...at("login", "fix-login"), kind: "turn-ended" });
    await log.append(project, { ...at("login", "fix-login"), kind: "closed-out", safe: true, why: "all landed", running: 0 });
    await log.append(project, { ...at("done", "fix-done"), kind: "file-edited", files: ["a.ts"] });
    await log.append(project, { ...at("done", "main"), kind: "branch-state", of: "fix-done", open: false, how: "merged", pr: 3 });
    const last = await log.append(project, { ...at("done", "fix-done"), kind: "closed-out", safe: true, why: "PR 3 merged", running: 0 });
    const now = new Date(Date.parse(last.at) + 1_000);

    const listed = await sessionsListing(log, project, { now, quietMs: 60_000, leaveMs: 60_000 });
    assert.match(listed, /login/);
    assert.match(listed, /waiting/);
    assert.match(listed, /says safe, but fix-login is unmerged/);
    assert.doesNotMatch(listed, /PR 3 merged/);

    const all = await sessionsListing(log, project, { now, quietMs: 60_000, leaveMs: 60_000, all: true });
    assert.match(all, /PR 3 merged/);

    const json = JSON.parse(await sessionsListing(log, project, { now, quietMs: 60_000, leaveMs: 60_000, json: true })) as { session: string; closeOut?: { needsYou?: string } }[];
    assert.deepEqual(json.map((one) => [one.session, one.closeOut?.needsYou]), [["login", "says safe, but fix-login is unmerged"]]);
  } finally {
    await log.close();
  }
});

test("4.13 the sessions listing asks GitHub about merges itself, so a merge no hook recorded never reads unmerged", async () => {
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (folder) => {
      const project = uniqueProjectName();
      const at = { session: "login", harness: "claude-code", source: "hook", folder: "/work/site/.claude/worktrees/fix-login", branch: "fix-login" } as const;
      await log.append(project, { ...at, kind: "prompt-submitted" });
      await log.append(project, { ...at, kind: "turn-ended" });
      const last = await log.append(project, { ...at, kind: "closed-out", safe: true, why: "PR 7 merged", running: 0 });
      const now = new Date(Date.parse(last.at) + 1_000);
      const allMergedPulls = async () => new Map([["fix-login", [{ number: 7, mergedAt: now.toISOString() }]]]);
      const look = { context: { log, project, folder, session: "reader", source: "tool" }, watch: { allMergedPulls } } as const;

      const json = JSON.parse(await sessionsListing(log, project, { now, quietMs: 60_000, leaveMs: 60_000, all: true, json: true, look })) as { session: string; closeOut?: { verified: boolean } }[];
      assert.deepEqual(json.filter((one) => one.session === "login").map((one) => one.closeOut?.verified), [true]);
    });
  } finally {
    await log.close();
  }
});

test("4.32 a session in a harness storytree has no hooks for reads as connected, never flagged hooks not running; a watched harness's session without hooks still is", async () => {
  const log = await openActivityLog(testServerUrl());
  try {
    const project = uniqueProjectName();
    await log.append(project, { session: "zed-1", harness: "zed", source: "tool", folder: "/work/site", kind: "tool-called", tool: "show_plan" });
    await log.append(project, { session: "shell-1", source: "tool", folder: "/work/site", kind: "door-answered", door: "command", verb: "arc list", outcome: "answered", next: [] });
    const last = await log.append(project, { session: "claude-1", harness: "claude-code", source: "tool", folder: "/work/site", kind: "tool-called", tool: "show_plan" });
    const now = new Date(Date.parse(last.at) + 1_000);

    const json = JSON.parse(await sessionsListing(log, project, { now, json: true })) as { session: string; tier: string }[];
    assert.deepEqual(Object.fromEntries(json.map((one) => [one.session, one.tier])), { "zed-1": "connected", "shell-1": "connected", "claude-1": "watched" });
    const blocks = (await sessionsListing(log, project, { now })).split(/\n(?=\S)/);
    const block = (session: string) => blocks.find((one) => one.includes(session)) ?? "";
    assert.match(block("zed-1"), /connected, not watched/);
    assert.doesNotMatch(block("zed-1"), /hooks not running/);
    assert.match(block("claude-1"), /hooks not running/);
    assert.doesNotMatch(block("claude-1"), /connected/);
  } finally {
    await log.close();
  }
});

test("4.60 · the sessions listing prints a session's model by its short label from the latest session-started line that records one, and no model line for a session with none", async () => {
  const log = await openActivityLog(testServerUrl());
  try {
    const project = uniqueProjectName();
    const at = (session: string) => ({ session, harness: "claude-code", source: "hook", folder: `/work/${session}` }) as const;
    await log.append(project, { ...at("lane-opus"), kind: "session-started", model: "claude-sonnet-4-5" });
    await log.append(project, { ...at("lane-opus"), kind: "session-started", model: "claude-opus-5-5" });
    await log.append(project, { ...at("lane-kimi"), kind: "session-started", model: "k3.1-pro" });
    await log.append(project, { ...at("lane-odd"), kind: "session-started", model: "gpt-5.5" });
    const last = await log.append(project, { ...at("lane-none"), kind: "session-started" });
    const now = new Date(Date.parse(last.at) + 1_000);

    const blocks = (await sessionsListing(log, project, { now })).split(/\n(?=\S)/);
    const block = (session: string) => blocks.find((one) => one.includes(session)) ?? "";
    assert.match(block("lane-opus"), /^ {2}model: opus$/m);
    assert.match(block("lane-kimi"), /^ {2}model: k3$/m);
    assert.match(block("lane-odd"), /^ {2}model: gpt-5\.5$/m, "a model with no short label is printed as recorded");
    assert.doesNotMatch(block("lane-none"), /model:/);

    const json = JSON.parse(await sessionsListing(log, project, { now, json: true })) as { session: string; model?: string }[];
    assert.deepEqual(Object.fromEntries(json.map((one) => [one.session, one.model])), { "lane-opus": "claude-opus-5-5", "lane-kimi": "k3.1-pro", "lane-odd": "gpt-5.5", "lane-none": undefined });
  } finally {
    await log.close();
  }
});
