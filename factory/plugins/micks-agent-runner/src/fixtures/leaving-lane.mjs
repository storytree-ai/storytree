import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { removeTemp } from "@storytree/test-waits";

export { force } from "./force-engine.mjs";

export const start = Date.parse("2026-10-06T00:00:00Z");
export const command = (script) => [process.execPath, "-e", script, "--"];

export async function lane(t, engines = {}) {
  const home = await mkdtemp(join(tmpdir(), "lane-runner-"));
  t.after(() => removeTemp(home));
  const lanesDir = join(home, "lanes"), cwd = join(home, "worktree");
  await mkdir(lanesDir); await mkdir(cwd); await mkdir(join(home, ".storytree"));
  await writeFile(join(home, ".storytree", "secrets.json"), JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" }));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" }, kimi: { active: true }, ...engines },
    identity: { name: "Lane Owner", email: "owner@example.com" }, machineOnly: true }));
  const brief = join(home, "brief.md"), log = join(lanesDir, "lane.log"), err = join(lanesDir, "lane.err");
  await writeFile(brief, "Build this increment.\n");
  const lines = [];
  const { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: _hooks, STORYTREE_SESSION_FILE: _file, INVOCATION_ID: _unit, STORYTREE_GITHUB_AS: _as, AGENT_POOL_CONFIG: _pool, KIMI_API_KEY: _kimi, ...inherited } = process.env;
  return { home, lanesDir, cwd, brief, log, err, addDirs: [],
    env: { ...inherited, LANES_DIR: lanesDir, CODEX_STOP_AT: "95", FAST_FAIL_S: "120", CLAUDE_CODE_OAUTH_TOKEN: "" },
    commands: { codex: command(""), claude: command(""), kimi: command("") }, now: () => start, say: (line) => lines.push(line), lines,
    failed: async () => [], exited: async () => {}, recordRateLimit: async () => {},
    fetch: async () => new Response(JSON.stringify({ data: [{ id: "k3.1-pro" }] }), { status: 200 }),
    pulls: async () => [], git: async () => "", handover: async () => {} };
}
