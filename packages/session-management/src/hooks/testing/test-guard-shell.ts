import assert from "node:assert/strict";
import path from "node:path";

import { runHook, TEST_GUARD } from "../index.js";

export const folder = path.resolve("/work/tests-of-mine/shop");

export function shell(harness: "claude-code" | "codex", agent: string | undefined, command: string, cwd = folder): Promise<string | undefined> {
  const who = agent === undefined ? {} : { agent_id: "a1", agent_type: agent };
  return runHook({ argv: [harness, TEST_GUARD, "by-agent"], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd, ...who, tool_name: "Bash", tool_input: { command } }) });
}

export function refused(answer: string | undefined): string {
  assert.ok(answer !== undefined, "expected a refusal, got none");
  const parsed = JSON.parse(answer) as { decision?: string; hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  return parsed.hookSpecificOutput.permissionDecisionReason;
}

export function literally(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
