import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { noteCodexHookRan } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";

import type { RunHarness } from "../connect/index.js";
import { registerHooks } from "../setup/index.js";
import { setupHelpActions } from "../door/index.js";

test("3.5 the first-run guide says Codex waits for the user to trust storytree's hooks, with the one step, until one has run, then that they run; with no Codex hooks it says nothing of Codex", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-app-agents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storytreeHome = path.join(dir, ".storytree", "0.3");
  const codexHome = path.join(dir, ".codex");
  mkdirSync(codexHome, { recursive: true });
  const unused = async () => { throw new Error("not used here"); };
  const help = setupHelpActions({ licenseFile: "", storytreeHome, codexHome, chooseFolder: unused, openExternal: unused, copyText: unused, library: () => { throw new Error("not used here"); } });

  assert.deepEqual(await help.agentConnections(), []);
  registerHooks({ codex: codexHome }, { node: process.execPath, script: path.join(dir, "storytree-hook.mjs") });
  const [waiting] = await help.agentConnections();
  assert.equal(waiting?.agent, "Codex");
  assert.equal(waiting?.state, "waiting");
  assert.match(waiting?.step ?? "", /type \/hooks/);
  noteCodexHookRan({ storytreeHome, codexHome });
  const [running] = await help.agentConnections();
  assert.equal(running?.state, "running");
  assert.equal(running?.step, undefined);
});

test("3.13 the guide's agents are the ones this computer runs, connected only when one is chosen, to the tools the installer recorded or else the app's own", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-app-connect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const user = path.join(dir, "user");
  const storytreeHome = path.join(user, ".storytree", "0.3");
  const node = process.platform === "win32" ? "node.exe" : "node";
  const tools = (folder: string) => {
    mkdirSync(folder, { recursive: true });
    for (const file of [node, "storytree-mcp.mjs"]) writeFileSync(path.join(folder, file), "");
    return folder;
  };
  const own = tools(path.join(dir, "app", "agent-tools"));
  const run: RunHarness = async (executable, args) => {
    if (executable === "claude" && args[0] === "--version") return "2.0.0";
    throw new Error("not installed");
  };
  const unused = async () => { throw new Error("not used here"); };
  const help = setupHelpActions({ licenseFile: "", storytreeHome, chooseFolder: unused, openExternal: unused, copyText: unused, library: () => { throw new Error("not used here"); }, agentTools: own, connections: { home: user, env: {}, run } });
  const listed = async () => {
    const offered = await help.agentsToConnect();
    assert.ok(Array.isArray(offered), "an installed copy is offered its agents");
    return offered;
  };

  assert.deepEqual(await help.agentsToConnect(), [{ harness: "claude-code", agent: "Claude Code", connected: false }]);
  assert.equal(existsSync(path.join(user, ".claude.json")), false, "reading the agents connects nothing");
  const done = await help.connectAgent("claude-code");
  assert.deepEqual([done.agent, done.connected], ["Claude Code", true]);
  assert.match(done.next, /check_setup/);
  assert.match(done.where ?? "", /Claude Code's user settings/, "where it was written reaches the guide, for its fold");
  assert.equal(JSON.parse(readFileSync(path.join(user, ".claude.json"), "utf8")).mcpServers.storytree.command, path.join(own, node), "the app's own tools, with no delivery record");
  assert.deepEqual((await listed()).map((found) => found.connected), [true]);
  await assert.rejects(help.connectAgent("nobody"), /Choose an agent this computer runs/);
  assert.equal((await help.connectAgent("codex")).connected, false, "an agent not installed here is not connected");

  const recorded = tools(path.join(dir, "installed", "agent-tools"));
  mkdirSync(storytreeHome, { recursive: true });
  writeFileSync(path.join(storytreeHome, "delivery.json"), JSON.stringify({ schema: 1, installDir: path.join(dir, "installed"), tools: { node: path.join(recorded, node), mcp: path.join(recorded, "storytree-mcp.mjs") } }));
  assert.deepEqual((await listed()).map((found) => found.connected), [false], "Claude Code holds the app's tools, not the recorded ones");
});

test("3.13 a copy the installer did not deliver (no delivery record, no agent tools of its own) is told plainly that connecting is for installed copies, with no error", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-app-connect-dev-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const user = path.join(dir, "user");
  const unused = async () => { throw new Error("not used here"); };
  const help = setupHelpActions({ licenseFile: "", storytreeHome: path.join(user, ".storytree", "0.3"), chooseFolder: unused, openExternal: unused, copyText: unused, library: () => { throw new Error("not used here"); }, agentTools: path.join(dir, "app", "agent-tools"), connections: { home: user, env: {}, run: unused } });

  const offered = await help.agentsToConnect();
  assert.ok(!Array.isArray(offered), "no list of agents to connect to tools that are not there");
  assert.match(offered.notInstalled, /installed cop/);
  assert.match(offered.notInstalled, /dev-home/);
});

test("3.20 an agent that has not answered within the search's bound reaches the guide with its note", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-app-connect-slow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const user = path.join(dir, "user");
  const own = path.join(dir, "app", "agent-tools");
  mkdirSync(own, { recursive: true });
  for (const file of [process.platform === "win32" ? "node.exe" : "node", "storytree-mcp.mjs"]) writeFileSync(path.join(own, file), "");
  const run: RunHarness = (executable) => executable === "claude" ? new Promise<string>(() => {}) : Promise.reject(new Error("not installed"));
  const unused = async () => { throw new Error("not used here"); };
  const help = setupHelpActions({ licenseFile: "", storytreeHome: path.join(user, ".storytree", "0.3"), chooseFolder: unused, openExternal: unused, copyText: unused, library: () => { throw new Error("not used here"); }, agentTools: own, connections: { home: user, env: {}, run, probeTimeoutMs: 50 } });

  const offered = await help.agentsToConnect();
  assert.ok(Array.isArray(offered));
  assert.deepEqual(offered.map(({ harness, connected }) => ({ harness, connected })), [{ harness: "claude-code", connected: false }]);
  assert.match(offered[0]!.note ?? "", /did not answer claude --version/);
});

test("3.5 the first-run guide looks for Codex's hooks in the folder CODEX_HOME names, and in ~/.codex when it is not set", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-app-codex-home-"));
  const kept = { CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(async () => {
    for (const [name, value] of Object.entries(kept)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await removeTemp(dir);
  });
  const user = path.join(dir, "user");
  const custom = path.join(dir, "custom codex");
  for (const folder of [path.join(user, ".codex"), custom]) mkdirSync(folder, { recursive: true });
  process.env.HOME = user;
  process.env.USERPROFILE = user;
  const unused = async () => { throw new Error("not used here"); };
  const help = setupHelpActions({ licenseFile: "", storytreeHome: path.join(user, ".storytree", "0.3"), chooseFolder: unused, openExternal: unused, copyText: unused, library: () => { throw new Error("not used here"); } });
  const hook = { node: process.execPath, script: path.join(dir, "storytree-hook.mjs") };
  const states = async () => (await help.agentConnections()).map((connection) => `${connection.agent}: ${connection.state}`);

  registerHooks({ codex: custom }, hook);
  process.env.CODEX_HOME = custom;
  assert.deepEqual(await states(), ["Codex: waiting"]);
  delete process.env.CODEX_HOME;
  assert.deepEqual(await states(), []);
  registerHooks({ codex: path.join(user, ".codex") }, hook);
  assert.deepEqual(await states(), ["Codex: waiting"]);
});
