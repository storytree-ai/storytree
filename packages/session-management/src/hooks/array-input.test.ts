import assert from "node:assert/strict";
import { test } from "node:test";

import { claudeCodeLines } from "./claude-code.js";
import { hookLines } from "./hooks.js";

const SESSION = "s-1";
const FOLDER = "/work/site";
const every = (event: string) => ({ session_id: SESSION, cwd: FOLDER, hook_event_name: event });

test("3.5 · Claude Code's PostToolUse of a subagent-starting tool whose tool_input is a JSON array, not an object, makes no subagent line, as one whose input is an object does", () => {
  const started = (toolInput: unknown) => claudeCodeLines({ ...every("PostToolUse"), tool_name: "Agent", tool_input: toolInput, tool_response: { agentId: "a1" } });

  assert.deepEqual(started({ subagent_type: "explorer", description: "find it" }), { folder: FOLDER, lines: [{ session: SESSION, harness: "claude-code", source: "hook", folder: FOLDER, kind: "subagent-started", subagent: "a1", type: "explorer", task: "find it" }] });
  assert.equal(started([]), undefined, "an empty array");
  assert.equal(started(["explorer"]), undefined, "an array of words");
});

test("3.32 · Pi's tool_result of a write whose input is an array carrying a path makes no file-edited line, as an array is not the object Pi sends", () => {
  const written = (input: unknown) => hookLines("pi", { ...every("tool_result"), type: "tool_result", toolName: "write", toolCallId: "c1", input, content: [], isError: false });

  assert.equal((written({ path: "/work/site/a.ts", content: "x" }) as { lines: { kind: string }[] }).lines[0]?.kind, "file-edited");
  assert.equal(written(Object.assign([], { path: "/work/site/a.ts" })), undefined);
});

test("3.30 · a self-named harness's PostToolUse of an Edit whose tool_input is an array carrying a file_path makes no file-edited line, as an array is not the object it sends", () => {
  const edited = (toolInput: unknown) => hookLines("my-harness", { ...every("PostToolUse"), tool_name: "Edit", tool_input: toolInput });

  assert.equal((edited({ file_path: "/work/site/a.ts" }) as { lines: { kind: string }[] }).lines[0]?.kind, "file-edited");
  assert.equal(edited(Object.assign([], { file_path: "/work/site/a.ts" })), undefined);
});
