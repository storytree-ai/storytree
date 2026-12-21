import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DOOR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DOOR, "..", "..", "..", "..");
const ENTRY = path.join(DOOR, "cold-blind-entry.mjs");

type HookEntry = { matcher?: string; hooks: { type: string; command: string }[] };

function preToolUse(file: string): HookEntry[] {
  return (JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as { hooks: { PreToolUse: HookEntry[] } }).hooks.PreToolUse;
}

function commandsFor(entries: HookEntry[], matcher: string): string[] {
  return entries.filter((entry) => entry.matcher === matcher).flatMap((entry) => entry.hooks.map((hook) => hook.command));
}

test("21.1 Claude Code runs the fence's entry by $CLAUDE_PROJECT_DIR before every tool, and Codex runs it from the project's root before every tool", () => {
  assert.ok(commandsFor(preToolUse(".claude/settings.json"), "*").includes('node "$CLAUDE_PROJECT_DIR/packages/session-management/src/door/cold-blind-entry.mjs" claude-code'));
  assert.ok(commandsFor(preToolUse(".codex/hooks.json"), ".*").includes("node packages/session-management/src/door/cold-blind-entry.mjs codex"));
});

function runEntry(env: NodeJS.ProcessEnv) {
  const input = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: ROOT, tool_name: "Read", tool_input: { file_path: "/home/someone/storytree-experiments/library-rebuild-pilot/analysis.json" } });
  return spawnSync(process.execPath, [ENTRY, "claude-code"], { cwd: ROOT, input, env, encoding: "utf8", timeout: 60_000 });
}

test("21.1 with no lane increment the entry prints nothing and exits 0 without loading the fence, and in a lane whose fence cannot load it refuses with exit 2 and a reason", () => {
  const outside = { ...process.env };
  delete outside.STORYTREE_LANE_INCREMENT;
  const missing = path.join(DOOR, "no-such-cold-blind.ts");

  const quiet = runEntry({ ...outside, STORYTREE_COLD_BLIND_MODULE: missing });
  assert.equal(quiet.error, undefined);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, "");

  const lane = runEntry({ ...outside, STORYTREE_LANE_INCREMENT: "increment_pass", STORYTREE_COLD_BLIND_MODULE: missing });
  assert.equal(lane.status, 2, lane.stdout);
  assert.match(lane.stderr, /COLD AND BLIND/);
});

test("21.1 in a lane whose fence cannot load, an entry whose stdin is a pipe left open with nothing written still refuses with exit 2 and a reason within seconds instead of waiting on the pipe", async () => {
  const env = { ...process.env, STORYTREE_LANE_INCREMENT: "increment_pass", STORYTREE_COLD_BLIND_MODULE: path.join(DOOR, "no-such-cold-blind.ts") };
  const child = spawn(process.execPath, [ENTRY, "claude-code"], { cwd: ROOT, env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  const started = Date.now();
  const guard = setTimeout(() => child.kill("SIGKILL"), 15_000);
  const [status, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.on("close", (code, sig) => resolve([code, sig])));
  clearTimeout(guard);
  assert.equal(signal, null, `the entry was still waiting on stdin after ${Date.now() - started} ms: ${stderr}`);
  assert.equal(status, 2, stderr);
  assert.match(stderr, /COLD AND BLIND/);
});

test("21.1 in a lane whose fence cannot load, an entry whose stdin is written and then closed refuses with exit 2 at once, not after the 2 s read limit", async () => {
  const env = { ...process.env, STORYTREE_LANE_INCREMENT: "increment_pass", STORYTREE_COLD_BLIND_MODULE: path.join(DOOR, "no-such-cold-blind.ts") };
  const timing = `import { writeSync } from "node:fs"; let limitFired = false; const realSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (callback, delay, ...rest) => realSetTimeout((...given) => { if (delay === 2000) limitFired = true; return callback(...given); }, delay, ...rest); process.on("exit", () => writeSync(2, "LIMIT_TIMER_FIRED " + limitFired + "\\n"));`;
  const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(timing)}`, ENTRY, "claude-code"], { cwd: ROOT, env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  child.stdin.end(JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: ROOT, tool_name: "Read", tool_input: { file_path: "/x/analysis.json" } }));
  const guard = setTimeout(() => child.kill("SIGKILL"), 15_000);
  const [status, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.on("close", (code, sig) => resolve([code, sig])));
  clearTimeout(guard);
  assert.equal(signal, null, stderr);
  assert.equal(status, 2, stderr);
  assert.match(stderr, /COLD AND BLIND/);
  assert.match(stderr, /LIMIT_TIMER_FIRED false/, `the closed stdin was read to its end, so the 2 s read limit never fires: ${stderr}`);
});
