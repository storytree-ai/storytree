import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { launcherFile } from "../setup/index.js";
import { installedToolServerCommand } from "./index.js";
import { deliveredCommand } from "./installed.js";
import { makeDevHome, removeDevHome } from "./dev-home.js";
import { legacy, run } from "./testing/connect-fixture.js";

test("2.1 before finish has recorded the delivery, connect uses the tools installed beside its own helper", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree unfinished "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tools = path.join(dir, "resources", "agent-tools");
  mkdirSync(tools, { recursive: true });
  const node = path.join(tools, process.platform === "win32" ? "node.exe" : "node");
  const mcp = path.join(tools, "storytree-mcp.mjs");
  for (const file of [node, mcp]) writeFileSync(file, "installed");
  const home = path.join(dir, "home without a delivery record");
  assert.deepEqual(deliveredCommand(home, tools), installedToolServerCommand(node, mcp));
  rmSync(mcp);
  assert.throws(() => deliveredCommand(home, tools), /finish/);
});

test("2.2 a dev build connects its own commands to a throwaway Codex home with its own database, reading nothing of the user's but the sign-in", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree dev home "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const signedIn = path.join(dir, "the user's codex");
  mkdirSync(signedIn);
  writeFileSync(path.join(signedIn, "auth.json"), '{"signed":"in"}');
  writeFileSync(path.join(signedIn, "config.toml"), legacy);
  const build = async (outdir: string) => {
    mkdirSync(outdir, { recursive: true });
    const names = ["storytree-mcp", "storytree-hook", "storytree-setup", "storytree"];
    for (const name of names) writeFileSync(path.join(outdir, `${name}.mjs`), `// ${name}\n`);
    writeFileSync(path.join(outdir, "storytree-launcher.exe"), "a stand-in launcher program");
    return Object.fromEntries(names.map((name) => [name, path.join(outdir, `${name}.mjs`)]));
  };
  const rig = path.join(dir, "rig");
  const made = await makeDevHome({ dir: rig, harnesses: ["codex"], signedIn: { codex: signedIn }, build, run });
  assert.deepEqual(made.results.map((r) => r.tools), ["connected"]);
  const codexHome = made.env.CODEX_HOME!;
  assert.ok(codexHome.startsWith(rig) && made.env.HOME!.startsWith(rig) && made.env.STORYTREE_HOME!.startsWith(rig));
  assert.equal(readFileSync(path.join(codexHome, "auth.json"), "utf8"), '{"signed":"in"}');
  const config = readFileSync(path.join(codexHome, "config.toml"), "utf8");
  assert.ok(config.includes(JSON.stringify(path.join(rig, "tools", "storytree-mcp.mjs"))), "Codex starts the dev build's own tool server");
  assert.ok(readFileSync(path.join(codexHome, "hooks.json"), "utf8").includes("storytree-hook.mjs"));
  assert.match(readFileSync(path.join(codexHome, "AGENTS.md"), "utf8"), /check_setup/);
  assert.equal(readFileSync(path.join(signedIn, "config.toml"), "utf8"), legacy, "the user's own Codex home is only read");
  const app = JSON.parse(readFileSync(path.join(made.env.STORYTREE_HOME!, "app.json"), "utf8"));
  assert.equal(app.command, process.execPath);
  const envFile = readFileSync(made.envFile, "utf8");
  for (const name of ["HOME", "CODEX_HOME", "STORYTREE_HOME"]) assert.ok(envFile.includes(made.env[name]!), name);
  assert.ok(existsSync(path.join(made.env.PATH!.split(path.delimiter)[0]!, launcherFile())));
});

test("2.2 a dev home never copies Claude Code's sign-in, and hands a Codex sign-in refreshed inside it back to the user's own, so its refresh cannot end the user's", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree dev home sign-in "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const codex = path.join(dir, "the user's codex");
  const claude = path.join(dir, "the user's claude");
  for (const folder of [codex, claude]) mkdirSync(folder);
  writeFileSync(path.join(codex, "auth.json"), '{"refresh":"one"}');
  writeFileSync(path.join(claude, ".credentials.json"), '{"refresh":"one"}');
  const build = async (outdir: string) => {
    mkdirSync(outdir, { recursive: true });
    const names = ["storytree-mcp", "storytree-hook", "storytree-setup", "storytree"];
    for (const name of names) writeFileSync(path.join(outdir, `${name}.mjs`), `// ${name}\n`);
    writeFileSync(path.join(outdir, "storytree-launcher.exe"), "a stand-in launcher program");
    return Object.fromEntries(names.map((name) => [name, path.join(outdir, `${name}.mjs`)]));
  };
  const rig = path.join(dir, "rig");
  const made = await makeDevHome({ dir: rig, harnesses: ["codex", "claude-code"], signedIn: { codex }, build, run });
  assert.equal(existsSync(path.join(made.env.CLAUDE_CONFIG_DIR!, ".credentials.json")), false, "a copied Claude Code sign-in refreshes on its own and ends the user's");
  writeFileSync(path.join(made.env.CODEX_HOME!, "auth.json"), '{"refresh":"two"}');
  await removeDevHome(rig);
  assert.equal(readFileSync(path.join(codex, "auth.json"), "utf8"), '{"refresh":"two"}');
  assert.equal(existsSync(rig), false);
});
