// Capability 3 · Hooks
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HOOKS, "..", "..", "..", "..");
const ENTRY = path.join(HOOKS, "cold-blind-entry.mjs");

type HookEntry = { matcher?: string; hooks: { type: string; command: string }[] };

function preToolUse(file: string): HookEntry[] {
  return (JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as { hooks: { PreToolUse: HookEntry[] } }).hooks.PreToolUse;
}

function commandsFor(entries: HookEntry[], matcher: string): string[] {
  return entries.filter((entry) => entry.matcher === matcher).flatMap((entry) => entry.hooks.map((hook) => hook.command));
}

test("3.70 Claude Code runs the fence's entry by $CLAUDE_PROJECT_DIR before every tool, and Codex runs it from the project's root before every tool", () => {
  assert.ok(commandsFor(preToolUse(".claude/settings.json"), "*").includes('node "$CLAUDE_PROJECT_DIR/packages/session-management/src/hooks/cold-blind-entry.mjs" claude-code'));
  assert.ok(commandsFor(preToolUse(".codex/hooks.json"), ".*").includes("node packages/session-management/src/hooks/cold-blind-entry.mjs codex"));
});

function runEntry(env: NodeJS.ProcessEnv) {
  const input = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: ROOT, tool_name: "Read", tool_input: { file_path: "/home/someone/storytree-experiments/library-rebuild-pilot/analysis.json" } });
  return spawnSync(process.execPath, [ENTRY, "claude-code"], { cwd: ROOT, input, env, encoding: "utf8", timeout: 60_000 });
}

test("3.70 with no lane increment the entry prints nothing and exits 0 without loading the fence, and in a lane whose fence cannot load it refuses with exit 2 and a reason", () => {
  const outside = { ...process.env };
  delete outside.STORYTREE_LANE_INCREMENT;
  const missing = path.join(HOOKS, "no-such-cold-blind.ts");

  const quiet = runEntry({ ...outside, STORYTREE_COLD_BLIND_MODULE: missing });
  assert.equal(quiet.error, undefined);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, "");

  const lane = runEntry({ ...outside, STORYTREE_LANE_INCREMENT: "increment_pass", STORYTREE_COLD_BLIND_MODULE: missing });
  assert.equal(lane.status, 2, lane.stdout);
  assert.match(lane.stderr, /COLD AND BLIND/);
});
