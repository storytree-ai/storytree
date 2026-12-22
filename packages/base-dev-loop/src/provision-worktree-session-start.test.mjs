import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import * as provisionWorktree from "./provision-worktree.mjs";
import { git, repoPair, script, worktree } from "./testing/provision-worktree-fixtures.mjs";

const FRONT = [
  "---",
  "name: session-start",
  'description: "How a session starts. Use at the start of every interactive session."',
  "---",
  "",
  "<!-- GENERATED from the library's \"Session start and claims\" process; do not edit by hand. -->",
  "",
].join("\n");

const BODY = "# Session start and claims\n\nOrient on the arc before acting.\n\n1. Read the load-bearing decisions.\n2. Claim what you will write.\n";

function withSkill(root, text) {
  const folder = path.join(root, ".claude", "skills", "session-start");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "SKILL.md"), text);
  return root;
}

const none = (value) => assert.ok(value === undefined || value === "", `expected nothing, got: ${String(value).slice(0, 120)}`);

test("3.16 · sessionStartNote at a startup or a clear hands over the session-start skill's body under a first line saying it is handed over at session start, with its front matter and GENERATED comment stripped", (t) => {
  const root = withSkill(worktree(t, "current"), FRONT + BODY);
  for (const source of ["startup", "clear"]) {
    const note = provisionWorktree.sessionStartNote({ root, env: {}, source });
    assert.equal(typeof note, "string", `${source}: a note`);
    assert.match(note.split("\n")[0], /handed over at session start/i, `${source}: first line`);
    assert.ok(note.includes(BODY.trim()), `${source}: the body, whole`);
    assert.ok(note.indexOf("handed over") < note.indexOf("# Session start and claims"), `${source}: heading line before the body`);
    for (const stripped of ["name: session-start", "description:", "GENERATED", "---"]) assert.ok(!note.includes(stripped), `${source}: no ${stripped}`);
  }
});

test("3.16 · sessionStartNote, when the handed text would pass 10,000 characters, returns a line telling the agent to invoke the session-start skill now, under that cap, and none of the skill's body", (t) => {
  const big = `${BODY}\n${"Claim every capability you will write before the first edit.\n".repeat(200)}`;
  assert.ok(big.length > 10_000);
  const root = withSkill(worktree(t, "current"), FRONT + big);
  const note = provisionWorktree.sessionStartNote({ root, env: {}, source: "startup" });
  assert.equal(typeof note, "string");
  assert.ok(note.length <= 10_000, `the note is ${note.length} characters`);
  assert.match(note, /invoke/i);
  assert.match(note, /`session-start`/);
  assert.match(note, /now/i);
  assert.ok(!note.includes("Orient on the arc before acting."), "the body is not handed over");

  const small = withSkill(worktree(t, "current"), FRONT + `${BODY}\n${"A step.\n".repeat(900)}`);
  assert.ok(provisionWorktree.sessionStartNote({ root: small, env: {}, source: "startup" }).includes("Orient on the arc before acting."), "under the cap, the body is handed over");
});

test("3.16 · sessionStartNote hands nothing to a pool lane (STORYTREE_LANE_INCREMENT set), at a resume or a compact, or where the project has no session-start skill", (t) => {
  const root = withSkill(worktree(t, "current"), FRONT + BODY);
  assert.equal(typeof provisionWorktree.sessionStartNote({ root, env: {}, source: "startup" }), "string", "the same root, interactive, is handed it");
  none(provisionWorktree.sessionStartNote({ root, env: { STORYTREE_LANE_INCREMENT: "increment_77e5de8ec136" }, source: "startup" }));
  none(provisionWorktree.sessionStartNote({ root, env: { STORYTREE_LANE_INCREMENT: "increment_77e5de8ec136" }, source: "clear" }));
  none(provisionWorktree.sessionStartNote({ root, env: {}, source: "resume" }));
  none(provisionWorktree.sessionStartNote({ root, env: {}, source: "compact" }));
  none(provisionWorktree.sessionStartNote({ root: worktree(t, "current"), env: {}, source: "startup" }));
});

test("3.16 · run as the session-start hook, the script carries the session-start skill's body as SessionStart additionalContext at a startup, and says nothing at a resume or for a pool lane", async (t) => {
  const { root } = await repoPair(t);
  await git(root, "checkout", "-b", "feature");
  withSkill(root, FRONT + BODY);
  const hook = (stdin, env = {}) => spawnSync(process.execPath, [script, "--hook", "--root", root], { input: JSON.stringify(stdin), encoding: "utf8", timeout: 60_000, windowsHide: true, env: { ...process.env, STORYTREE_LANE_INCREMENT: undefined, ...env } });

  const started = hook({ session_id: "session-start-note", cwd: root, source: "startup" });
  assert.equal(started.status, 0, started.stderr);
  const output = JSON.parse(started.stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, "SessionStart");
  assert.ok(output.hookSpecificOutput.additionalContext.includes("Orient on the arc before acting."), started.stdout);
  assert.match(output.hookSpecificOutput.additionalContext, /handed over at session start/i);

  const resumed = hook({ session_id: "session-start-note", cwd: root, source: "resume" });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(resumed.stdout, "");

  const lane = hook({ session_id: "session-start-lane", cwd: root, source: "startup" }, { STORYTREE_LANE_INCREMENT: "increment_77e5de8ec136" });
  assert.equal(lane.status, 0, lane.stderr);
  assert.equal(lane.stdout, "");
});
