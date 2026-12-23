import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { removeTemp } from "@storytree/test-waits";

import { installedToolServerCommand, type RunHarness } from "../index.js";

export const legacy = '# user comment\nmodel = "kept"\n[mcp_servers.legacy]\ncommand = "storytree-02"\n';

export const run: RunHarness = async (executable, args, options) => {
  if (args[0] === "--version") return "test harness";
  assert.equal(executable, "codex");
  const file = path.join(options.env.CODEX_HOME!, "config.toml");
  let source = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (source.includes("INVALID")) throw new Error("invalid TOML");
  const block = /\n?\[mcp_servers\.storytree\]\ncommand = (.+)\nargs = (.+)\n(?:env = \{ CODEX_HOME = (.+) \}\n)?(?:tool_timeout_sec = (\d+)\n)?/.exec(source);
  const env = block?.[3] === undefined ? null : { CODEX_HOME: JSON.parse(block[3]) };
  const server = block === null ? undefined : { name: "storytree", enabled: true, transport: { type: "stdio", command: JSON.parse(block[1]!), args: JSON.parse(block[2]!), env, env_vars: [], cwd: null }, enabled_tools: null, disabled_tools: [], tool_timeout_sec: block[4] === undefined ? null : Number(block[4]) };
  if (args[1] === "list") return JSON.stringify(server === undefined ? [] : [server]);
  if (args[1] === "get") return JSON.stringify(server);
  if (args[1] === "add") {
    source += `\n[mcp_servers.storytree]\ncommand = ${JSON.stringify(args[4])}\nargs = ${JSON.stringify(args.slice(5))}\n`;
  } else if (args[1] === "remove") source = source.replace(block![0], "");
  else throw new Error(`Unexpected command ${args.join(" ")}`);
  writeFileSync(file, source);
  return "";
};

export function fixture(t: { after(fn: () => Promise<void>): void }) {
  const home = mkdtempSync(path.join(tmpdir(), "storytree connect "));
  t.after(() => removeTemp(home));
  const claude = path.join(home, ".claude");
  const codex = path.join(home, ".codex");
  const bin = path.join(home, "bin");
  const tools = path.join(home, "installed tools");
  for (const dir of [claude, codex, bin, tools]) mkdirSync(dir);
  const script = path.join(tools, "storytree-mcp.mjs");
  writeFileSync(script, "// installed tool server\n");
  const installed = installedToolServerCommand(process.execPath, script);
  const options = { installed, home, env: { PATH: bin }, run };
  const claudeFile = path.join(home, ".claude.json");
  const codexFile = path.join(codex, "config.toml");
  return { home, claude, codex, bin, tools, script, options, claudeFile, codexFile };
}

