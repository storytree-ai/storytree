import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { removeTemp } from "@storytree/test-waits";

import { leaseOpener, newKey } from "./leases.mjs";
import { ROOMY } from "./readings.mjs";

export const start = Date.parse("2026-10-06T00:00:00Z");
export const command = (script) => [process.execPath, "-e", script, "--"];
export const receipt = `console.log(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd(),token:process.env.CLAUDE_CODE_OAUTH_TOKEN,keys:['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','ANTHROPIC_API_KEY'].filter(k=>process.env[k]),stdin:require('node:fs').readFileSync(0,'utf8')})); console.error('engine stderr');`;

export async function lane(t) {
  const home = await mkdtemp(join(tmpdir(), "lane-runner-"));
  t.after(() => removeTemp(home));
  const lanesDir = join(home, "lanes"), cwd = join(home, "worktree");
  await mkdir(lanesDir); await mkdir(cwd); await mkdir(join(home, ".storytree"));
  await writeFile(join(home, ".storytree", "secrets.json"), JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: "test-login" }));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" }, kimi: { active: true } },
    identity: { name: "Lane Owner", email: "owner@example.com" }, machineOnly: true }));
  const brief = join(home, "brief.md"), log = join(lanesDir, "lane.log"), err = join(lanesDir, "lane.err");
  await writeFile(brief, "Build this increment. Preserve `literal` $text and \"quotes\".\n");
  const lines = [];
  const { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: _hooks, STORYTREE_SESSION_FILE: _file, INVOCATION_ID: _unit, STORYTREE_GITHUB_AS: _as, AGENT_POOL_CONFIG: _pool, KIMI_API_KEY: _kimi, ...shell } = process.env;
  const inherited = Object.fromEntries(Object.entries(shell)
    .filter(([name]) => !/^(GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)|GIT_AUTHOR_\w+|GIT_COMMITTER_\w+)$/.test(name))
    .map(([name, value]) => name.toUpperCase() === "PATH"
      ? [name, value.split(delimiter).filter((entry) => !/[\\/]micks-agent-runner[\\/]box[\\/]gh[\\/]?$/.test(entry)).join(delimiter)]
      : [name, value]));
  return { home, lanesDir, cwd, brief, log, err, addDirs: [join(home, "directory with spaces"), "another"],
    env: { ...inherited, LANES_DIR: lanesDir, CODEX_STOP_AT: "95", FAST_FAIL_S: "120", CLAUDE_CODE_OAUTH_TOKEN: "", OPENAI_API_KEY: "test-api", CODEX_API_KEY: "test-api", CODEX_ACCESS_TOKEN: "test-api", ANTHROPIC_API_KEY: "test-api" },
    commands: { codex: command(receipt), claude: command(receipt) }, now: () => start, say: (line) => lines.push(line), lines, failed: async () => [], exited: async () => {},
    fetch: async () => new Response("model list unavailable in test", { status: 503 }),
    count: async () => 0, reading: async () => ROOMY, leases: leaseOpener(t), slotKey: newKey(),
    pulls: async () => [], git: async () => "", handover: async () => {} };
}

export function startingLibrary({ refuse } = {}) {
  const calls = [];
  let holder;
  const storytree = async (args, as) => {
    calls.push({ args, as: as?.as, harness: as?.harness, cwd: as?.cwd });
    if (args[0] === "workspace" && args[1] === "increment_abc") {
      if (refuse) throw Object.assign(new Error("Command failed"), { stderr: `${refuse}\n` });
      holder = as?.as;
      return "Made workspace /checkout/.claude/worktrees/abc\nBranch: claude/increment-abc-1, from freshly fetched origin/main.\n";
    }
    if (args[0] === "workspace" && args[1] === "claim" && args[2] === "increment_abc") holder = as?.as;
    if (args[0] === "workspace" && args[1] === "release" && args[2] === "increment_abc" && holder === as?.as) holder = undefined;
    if (args[0] === "noticeboard") {
      if (!holder) return "0 claims now.\n";
      return `2 claims now:\n  - increment increment_abc  storytree ${holder} (live), since then: Build the thing\n  - capability capability_1  storytree ${holder} (live), since then: Build the thing\n`;
    }
    return "";
  };
  return { calls, storytree };
}
