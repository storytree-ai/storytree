import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { connectAgents, installedToolServerCommand, type RunHarness } from "@storytree/app-setup/connect";
import { removeTemp } from "@storytree/test-waits";

import { toolPaths } from "./payload.js";
import { openUninstaller, uninstall, uninstallAsks, withoutPathEntry } from "./uninstall.js";

const run: RunHarness = async (_executable, args, options) => {
  if (args[0] === "--version") return "test harness";
  const file = path.join(options.env.CODEX_HOME!, "config.toml");
  let source = existsSync(file) ? readFileSync(file, "utf8") : "";
  const block = /\n?\[mcp_servers\.storytree\]\ncommand = (.+)\nargs = (.+)\n(?:tool_timeout_sec = (\d+)\n)?/.exec(source);
  const server = block === null ? undefined : { name: "storytree", enabled: true, transport: { type: "stdio", command: JSON.parse(block[1]!), args: JSON.parse(block[2]!), env: null, env_vars: [], cwd: null }, enabled_tools: null, disabled_tools: [], tool_timeout_sec: block[3] === undefined ? null : Number(block[3]) };
  if (args[1] === "list") return JSON.stringify(server === undefined ? [] : [server]);
  if (args[1] === "get") return JSON.stringify(server);
  if (args[1] === "remove") { writeFileSync(file, source.replace(block![0], "")); return ""; }
  throw new Error(`Unexpected command ${args.join(" ")}`);
};

async function installedMachine(t: { after(fn: () => Promise<void>): void }) {
  const user = mkdtempSync(path.join(tmpdir(), "storytree uninstall "));
  t.after(() => removeTemp(user));
  const installDir = path.join(user, "AppData", "Local", "Programs", "storytree-0.3");
  const localAppData = path.join(user, "AppData", "Local");
  const home = path.join(user, ".storytree", "0.3");
  const tools = toolPaths(installDir);
  mkdirSync(tools.dir, { recursive: true });
  for (const file of [tools.node, tools.mcp, tools.hook]) writeFileSync(file, "installed");
  writeFileSync(path.join(installDir, "resources", "app-update.yml"), "provider: github\nupdaterCacheDirName: '@storytreedesktop-updater'\n");
  const cache = path.join(localAppData, "@storytreedesktop-updater");
  mkdirSync(cache, { recursive: true });
  writeFileSync(path.join(cache, "installer.exe"), "a downloaded update");
  for (const dir of [path.join(home, "pgdata"), path.join(home, "bin")]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(home, "pgdata", "PG_VERSION"), "17");
  writeFileSync(path.join(home, "bin", "storytree.cmd"), "@echo off\r\nrem storytree 0.3's command (put here by its setup check)\r\n");
  writeFileSync(path.join(home, "delivery.json"), JSON.stringify({ schema: 1, installDir, tools }));
  const old = path.join(user, ".storytree", "secrets.json");
  writeFileSync(old, "0.2's, never ours to remove");

  const claude = path.join(user, ".claude");
  const codex = path.join(user, ".codex");
  mkdirSync(claude);
  mkdirSync(codex);
  const claudeFile = path.join(user, ".claude.json");
  writeFileSync(claudeFile, JSON.stringify({ theme: "dark", mcpServers: { other: { type: "http", url: "https://example.test/mcp" } } }));
  writeFileSync(path.join(claude, "settings.json"), JSON.stringify({ theme: "dark", hooks: { Stop: [{ hooks: [{ type: "command", command: "the user's own hook" }] }] } }));
  writeFileSync(path.join(codex, "config.toml"), '# the user\'s own\nmodel = "kept"\n');
  const env = { PATH: path.join(home, "bin") };
  const installed = installedToolServerCommand(tools.node, tools.mcp);
  const connected = await connectAgents({ harnesses: ["claude-code", "codex"], installed, home: user, env, run });
  assert.deepEqual(connected.map((result) => result.tools), ["connected", "connected"]);

  const project = path.join(user, "My Project");
  mkdirSync(project);
  writeFileSync(path.join(project, ".storytree.json"), '{"project":"my-project"}');
  writeFileSync(path.join(project, "notes.md"), "the user's work");

  const pathEntry = path.join(home, "bin");
  let userPath: string | undefined = `C:\\Windows;${pathEntry};C:\\Users\\me\\.local\\bin`;
  const effects = { readUserPath: () => userPath, writeUserPath: (value: string) => { userPath = value; } };
  const options = { installDir, home, userHome: user, env, run, localAppData, effects, platform: "win32" as const };
  return { user, installDir, home, cache, old, claude, codex, claudeFile, project, options, userPath: () => userPath };
}

test("1.8: uninstalling removes everything storytree added, and leaves the user's projects and settings", async (t) => {
  const m = await installedMachine(t);
  assert.equal(uninstallAsks(m.installDir, m.home), "ask");

  const report = await uninstall({ ...m.options, library: "remove" });
  assert.equal(report.complete, true, report.lines.join("\n"));

  const claudeConfig = JSON.parse(readFileSync(m.claudeFile, "utf8"));
  assert.equal(claudeConfig.mcpServers.storytree, undefined);
  assert.deepEqual(claudeConfig.mcpServers.other, { type: "http", url: "https://example.test/mcp" });
  assert.equal(claudeConfig.theme, "dark");
  const settings = JSON.parse(readFileSync(path.join(m.claude, "settings.json"), "utf8"));
  assert.deepEqual(settings, { theme: "dark", hooks: { Stop: [{ hooks: [{ type: "command", command: "the user's own hook" }] }] } });
  assert.equal(readFileSync(path.join(m.codex, "config.toml"), "utf8"), '# the user\'s own\nmodel = "kept"\n');
  assert.equal(existsSync(path.join(m.codex, "hooks.json")), false);
  assert.equal(existsSync(path.join(m.codex, "AGENTS.md")), false, "connecting Codex wrote a storytree section there; it held nothing else");

  assert.equal(m.userPath(), "C:\\Windows;C:\\Users\\me\\.local\\bin");
  assert.equal(existsSync(m.home), false);
  assert.equal(existsSync(m.cache), false);
  assert.equal(readFileSync(m.old, "utf8"), "0.2's, never ours to remove");

  assert.equal(readFileSync(path.join(m.project, "notes.md"), "utf8"), "the user's work");
  assert.equal(readFileSync(path.join(m.project, ".storytree.json"), "utf8"), '{"project":"my-project"}');
});

test("1.8: uninstalling removes a Codex registration storytree wrote before it allowed long tool calls", async (t) => {
  const m = await installedMachine(t);
  const file = path.join(m.codex, "config.toml");
  writeFileSync(file, readFileSync(file, "utf8").replace(/tool_timeout_sec = \d+\n/, ""));
  const report = await uninstall({ ...m.options, library: "remove" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.equal(readFileSync(file, "utf8"), '# the user\'s own\nmodel = "kept"\n');
});

test("1.8: uninstalling removes any registration that starts a tool server from the installation, whatever shape an older connect gave it", async (t) => {
  const m = await installedMachine(t);
  const tools = toolPaths(m.installDir);
  const node = tools.node.toUpperCase() === tools.node ? tools.node.toLowerCase() : tools.node.toUpperCase();
  const older = [path.join(m.installDir, "resources", "app.asar.unpacked", "storytree-mcp.mjs"), "--stdio"];
  const toml = path.join(m.codex, "config.toml");
  writeFileSync(toml, `# the user's own\nmodel = "kept"\n\n[mcp_servers.storytree]\ncommand = ${JSON.stringify(node)}\nargs = ${JSON.stringify(older)}\n`);
  const claudeConfig = JSON.parse(readFileSync(m.claudeFile, "utf8"));
  claudeConfig.mcpServers.storytree = { type: "stdio", command: node, args: older, env: { STORYTREE_DEBUG: "1" } };
  writeFileSync(m.claudeFile, JSON.stringify(claudeConfig));

  const report = await uninstall({ ...m.options, library: "remove" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.equal(readFileSync(toml, "utf8"), '# the user\'s own\nmodel = "kept"\n');
  assert.equal(JSON.parse(readFileSync(m.claudeFile, "utf8")).mcpServers.storytree, undefined);
  assert.ok(report.lines.some((line) => line.startsWith("Codex") && line.includes("removed")), report.lines.join("\n"));
});

test("1.8 / 1.19: uninstalling removes the registrations and hooks that run a build's copy of the tools under the home", async (t) => {
  const m = await installedMachine(t);
  const copy = path.join(m.home, "app-tools", "0123456789abcdef");
  mkdirSync(copy, { recursive: true });
  for (const file of ["node.exe", "storytree-mcp.mjs", "storytree-hook.mjs"]) writeFileSync(path.join(copy, file), "a build's copy");
  const staged = installedToolServerCommand(path.join(copy, "node.exe"), path.join(copy, "storytree-mcp.mjs"));
  writeFileSync(path.join(m.home, "delivery.json"), JSON.stringify({ schema: 1, installDir: m.installDir, tools: { dir: copy, node: staged.command, mcp: staged.args[0] } }));
  const connected = await connectAgents({ harnesses: ["claude-code", "codex"], installed: staged, home: m.user, env: m.options.env, run });
  assert.deepEqual(connected.map((result) => result.tools), ["connected", "connected"], connected.map((result) => result.next).join("\n"));

  const report = await uninstall({ ...m.options, library: "remove" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.equal(JSON.parse(readFileSync(m.claudeFile, "utf8")).mcpServers.storytree, undefined);
  assert.equal(readFileSync(path.join(m.codex, "config.toml"), "utf8"), '# the user\'s own\nmodel = "kept"\n');
  assert.deepEqual(JSON.parse(readFileSync(path.join(m.claude, "settings.json"), "utf8")).hooks, { Stop: [{ hooks: [{ type: "command", command: "the user's own hook" }] }] });
  assert.equal(existsSync(copy), false);
});

test("1.8 / 1.21: uninstalling while a session still runs a build's copy of the tools reports what stayed instead of failing", {
  skip: process.platform !== "win32" && "platform:win32: only Windows refuses to delete a running node.exe; Windows CI runs this proof",
}, async (t) => {
  const m = await installedMachine(t);
  const copy = path.join(m.home, "app-tools", "0123456789abcdef");
  mkdirSync(copy, { recursive: true });
  copyFileSync(process.execPath, path.join(copy, "node.exe"));
  const session = spawn(path.join(copy, "node.exe"), ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const ended = new Promise((resolve) => session.once("exit", resolve));
  try {
    await new Promise((resolve, reject) => { session.once("spawn", resolve); session.once("error", reject); });

    const report = await uninstall({ ...m.options, library: "remove" });
    assert.equal(report.complete, false);
    assert.ok(report.lines.some((line) => line.includes(m.home) && line.includes("in use")), report.lines.join("\n"));
    assert.ok(existsSync(path.join(copy, "node.exe")), "the running copy stayed");
  } finally { session.kill(); await ended; }
});

test("1.8: the uninstall's report is kept in a file that names what stayed and how to tell the removal is finished", async (t) => {
  const m = await installedMachine(t);
  const reportFile = path.join(m.user, "storytree-uninstall.txt");
  const broken: RunHarness = async () => { throw new Error("codex is not installed"); };
  const report = await uninstall({ ...m.options, run: broken, library: "remove", reportFile });
  assert.equal(report.complete, false);
  const kept = readFileSync(reportFile, "utf8");
  assert.ok(report.lines.every((line) => kept.includes(line)), kept);
  assert.ok(kept.includes(m.installDir), "it names the folder whose going means the uninstall is done");
});

test("1.8: removing the library also removes the empty factory folder the app made, so no ~/.storytree is left", async (t) => {
  const m = await installedMachine(t);
  rmSync(m.old);
  mkdirSync(path.join(m.user, ".storytree", "your-factory", "plugins"), { recursive: true });
  const report = await uninstall({ ...m.options, library: "remove" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.equal(existsSync(path.join(m.user, ".storytree")), false);
});

test("1.8: a factory folder holding the user's plugins stays, and the user is told where", async (t) => {
  const m = await installedMachine(t);
  const factory = path.join(m.user, ".storytree", "your-factory");
  mkdirSync(path.join(factory, "plugins", "mine"), { recursive: true });
  writeFileSync(path.join(factory, "plugins", "mine", "plugin.json"), "the user's plugin");
  const report = await uninstall({ ...m.options, library: "remove" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.equal(readFileSync(path.join(factory, "plugins", "mine", "plugin.json"), "utf8"), "the user's plugin");
  assert.ok(report.lines.some((line) => line.includes(factory)), "the user is told where their factory stayed");
});

test("1.8: keeping the library leaves only the library behind", async (t) => {
  const m = await installedMachine(t);
  mkdirSync(path.join(m.home, "electron", "Cache"), { recursive: true });
  writeFileSync(path.join(m.home, "electron", "Cache", "data_0"), "cached");
  for (const file of ["releases.log", "pgdata.log", "app.json"]) writeFileSync(path.join(m.home, file), "the app's");
  for (const file of ["machine.json", "project-choice.json"]) writeFileSync(path.join(m.home, file), "{}");
  mkdirSync(path.join(m.home, "pgdata.auth"));
  writeFileSync(path.join(m.home, "pgdata.auth", "installation.json"), "{}");
  const report = await uninstall({ ...m.options, library: "keep" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.deepEqual(readdirSync(m.home).sort(), ["machine.json", "pgdata", "pgdata.auth", "project-choice.json"]);
  assert.equal(readFileSync(path.join(m.home, "pgdata", "PG_VERSION"), "utf8"), "17");
  assert.equal(m.userPath(), "C:\\Windows;C:\\Users\\me\\.local\\bin");
  assert.equal(JSON.parse(readFileSync(m.claudeFile, "utf8")).mcpServers.storytree, undefined);
  assert.ok(report.lines.some((line) => line.includes(m.home)), "the user is told where the kept library is");
});

test("1.8: an uninstaller leaves another installation's home alone", async (t) => {
  const m = await installedMachine(t);
  const other = path.join(m.user, "another install");
  mkdirSync(path.join(other, "resources", "agent-tools"), { recursive: true });
  assert.equal(uninstallAsks(other, m.home), "not ours");
  const report = await uninstall({ ...m.options, installDir: other, library: "remove" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.equal(readFileSync(path.join(m.home, "pgdata", "PG_VERSION"), "utf8"), "17");
  assert.equal(existsSync(m.cache), true);
  assert.match(m.userPath()!, /\.storytree/);
  assert.ok(JSON.parse(readFileSync(m.claudeFile, "utf8")).mcpServers.storytree, "the other installation's connection stays");
});

test("1.8: a connection that cannot be removed is named, and the rest is still removed", async (t) => {
  const m = await installedMachine(t);
  const broken: RunHarness = async () => { throw new Error("codex is not installed"); };
  const report = await uninstall({ ...m.options, run: broken, library: "remove" });
  assert.equal(report.complete, false);
  assert.ok(report.lines.some((line) => line.startsWith("Codex") && line.includes("config.toml")), report.lines.join("\n"));
  assert.equal(JSON.parse(readFileSync(m.claudeFile, "utf8")).mcpServers.storytree, undefined);
  assert.equal(existsSync(m.home), false);
});

test("1.8 · uninstalling takes Windows' steps with no system named: the command comes off the user's Path and the update cache goes, and the app's folder is left to its own uninstaller", async (t) => {
  const m = await installedMachine(t);
  const { platform: _platform, ...options } = m.options;
  const report = await uninstall({ ...options, library: "keep" });
  assert.equal(report.complete, true, report.lines.join("\n"));
  assert.equal(m.userPath(), "C:\\Windows;C:\\Users\\me\\.local\\bin");
  assert.equal(existsSync(m.cache), false);
  assert.equal(existsSync(toolPaths(m.installDir).node), true);
  assert.ok(report.lines.includes("The storytree command is off your PATH."), report.lines.join("\n"));
});

test("1.8 · where the installation holds no Windows uninstaller, `storytree setup uninstall` is refused, saying only the installed Windows app has one, and removes nothing", async (t) => {
  const m = await installedMachine(t);
  const before = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = path.join(m.user, "a home that records nothing");
  t.after(async () => {
    if (before === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = before;
  });

  await assert.rejects(openUninstaller("remove", toolPaths(m.installDir).dir), {
    message: `This storytree has no Windows uninstaller at ${path.join(m.installDir, "Uninstall storytree-0.3.exe")}; only the installed Windows app has one. Your projects are not affected either way.`,
  });
  assert.equal(existsSync(toolPaths(m.installDir).node), true);
  assert.equal(existsSync(path.join(m.home, "delivery.json")), true);
});

test("1.8: taking storytree off a Windows PATH removes only its entry, however its slashes end, and a long run of slashes inside an entry does not stall it", () => {
  const entry = "C:\\Users\\u\\.storytree\\bin";
  assert.equal(withoutPathEntry(`C:\\Tools;"${entry}\\";c:\\users\\u\\.storytree\\BIN//;D:\\Other`, entry), "C:\\Tools;D:\\Other");
  const slashes = `C:${"/".repeat(100_000)}x`;
  const started = performance.now();
  assert.equal(withoutPathEntry(`${slashes};${entry}`, entry), slashes);
  assert.ok(performance.now() - started < 1000, `took ${Math.round(performance.now() - started)} ms`);
});
