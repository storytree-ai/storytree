// Capability 3 · Hooks
import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCodeLines } from "./claude-code.js";
import { codexLines } from "./codex.js";

const start = { session_id: "s1", cwd: "/work/site", hook_event_name: "SessionStart", source: "startup" };
const startedBy = (answer: ReturnType<typeof claudeCodeLines>) => answer?.lines.find((line) => line.kind === "session-started");

test("3.78 · a Claude Code session-started line records the model its start input names over STORYTREE_MODEL's and ANTHROPIC_MODEL's, else STORYTREE_MODEL's, else ANTHROPIC_MODEL's, else none", () => {
  const both = { STORYTREE_MODEL: "from-storytree", ANTHROPIC_MODEL: "k3.1-pro" };
  assert.deepEqual(startedBy(claudeCodeLines({ ...start, model: "claude-opus-5-5" }, both)),
    { session: "s1", harness: "claude-code", source: "hook", folder: "/work/site", kind: "session-started", how: "startup", model: "claude-opus-5-5" });
  assert.equal((startedBy(claudeCodeLines(start, both)) as { model?: string }).model, "from-storytree");
  assert.equal((startedBy(claudeCodeLines(start, { ANTHROPIC_MODEL: "k3.1-pro" })) as { model?: string }).model, "k3.1-pro");
  assert.equal((startedBy(claudeCodeLines({ ...start, model: "" }, { ANTHROPIC_MODEL: "k3.1-pro" })) as { model?: string }).model, "k3.1-pro", "an empty model in the input names none");
  assert.equal("model" in startedBy(claudeCodeLines(start, {}))!, false, "no source of a model leaves no model field");
});

test("3.78 · a Codex session-started line records the model its start input names, else STORYTREE_MODEL's, never ANTHROPIC_MODEL's, else none", () => {
  assert.equal((startedBy(codexLines({ ...start, model: "gpt-5.5" }, { STORYTREE_MODEL: "from-storytree" })) as { model?: string }).model, "gpt-5.5");
  assert.equal((startedBy(codexLines(start, { STORYTREE_MODEL: "from-storytree", ANTHROPIC_MODEL: "k3.1-pro" })) as { model?: string }).model, "from-storytree");
  assert.equal("model" in startedBy(codexLines(start, { ANTHROPIC_MODEL: "k3.1-pro" }))!, false, "Codex does not read ANTHROPIC_MODEL");
});
