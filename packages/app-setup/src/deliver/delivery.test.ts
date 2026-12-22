import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildLauncher, LAUNCHER_PROGRAM } from "../bins/build.js";
import { launcherRuns } from "../setup/index.js";
import { connectAgents, disconnectAgents, installedToolServerCommand, type RunHarness } from "@storytree/app-setup/connect";

import { finishDelivery, followBuildTools, installCommand, refreshTools, toolPaths, verifyPayload, writePayloadManifest } from "./index.js";
import { launch, runtimeProblem, waitForApp } from "./delivery.js";
import { runningFrom } from "./payload.js";

let program: Buffer | undefined;
function launcherProgram(): Buffer {
  if (process.platform !== "win32") return Buffer.from("a runnable fixture");
  if (program === undefined) {
    const dir = mkdtempSync(path.join(tmpdir(), "storytree launcher "));
    try {
      buildLauncher(path.join(dir, LAUNCHER_PROGRAM), process.arch === "arm64" ? "arm64" : "x64");
      program = readFileSync(path.join(dir, LAUNCHER_PROGRAM));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return program;
}

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree delivery "));
  const install = path.join(dir, "Program Files", "storytree-0.3");
  const home = path.join(dir, ".storytree", "0.3");
  const tools = toolPaths(install, "win32");
  mkdirSync(path.join(tools.dir, "chunks"), { recursive: true });
  for (const file of [tools.node, tools.mcp, tools.hook, tools.setup, tools.cli, tools.deliver, tools.app]) writeFileSync(file, "a runnable fixture");
  writeFileSync(path.join(tools.dir, LAUNCHER_PROGRAM), launcherProgram());
  writeFileSync(path.join(tools.dir, "chunks", "shared.mjs"), "export const compatible = true;");
  writePayloadManifest(tools.dir, "arm64", "24.21.0");
  return { dir, install, home, tools, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("1.1 / 1.5: a delivered payload includes every imported chunk and rejects a damaged or wrong-architecture runtime", () => {
  const f = fixture();
  try {
    const runtime = path.join(f.tools.dir, "node_modules", "@huggingface", "transformers", "package.json");
    mkdirSync(path.dirname(runtime), { recursive: true });
    writeFileSync(runtime, '{"name":"@huggingface/transformers"}');
    writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
    assert.equal(verifyPayload(f.install, "arm64", "win32").node, f.tools.node);
    writeFileSync(runtime, "changed without a release");
    assert.throws(() => verifyPayload(f.install, "arm64", "win32"), /Damaged payload file/);
    writeFileSync(runtime, '{"name":"@huggingface/transformers"}');
    assert.throws(() => verifyPayload(f.install, "x64", "win32"), /architecture/i);
    rmSync(path.join(f.tools.dir, "chunks", "shared.mjs"));
    assert.throws(() => verifyPayload(f.install, "arm64", "win32"), /shared.mjs/);
    writeFileSync(path.join(f.tools.dir, "chunks", "shared.mjs"), "changed without a release");
    assert.throws(() => verifyPayload(f.install, "arm64", "win32"), /shared.mjs/);
  } finally { f.close(); }
});

test("1.2 / 1.3: first delivery and a repeat always launch the app visibly, wait for its database, and preserve projects and settings", async () => {
  const f = fixture();
  const events: string[] = [];
  mkdirSync(f.home, { recursive: true });
  const old = path.join(f.dir, ".storytree", "secrets.json");
  writeFileSync(old, "0.2 must survive");
  writeFileSync(path.join(f.home, "project-choice.json"), "existing project choice");
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "" };
  const effects = {
    launch: async (exe: string) => { assert.equal(exe, f.tools.app); events.push("launch"); },
    waitForApp: async (home: string) => { assert.equal(home, f.home); events.push("database"); },
  };
  try {
    assert.equal(existsSync(path.join(f.home, "app.json")), false);
    const first = await finishDelivery(options, effects);
    const record = readFileSync(path.join(f.home, "delivery.json"), "utf8");
    const again = await finishDelivery(options, effects);
    assert.deepEqual(events, ["launch", "database", "launch", "database"]);
    assert.equal(first.command.status, "installed");
    assert.equal(again.command.status, "already installed");
    assert.equal(readFileSync(path.join(f.home, "delivery.json"), "utf8"), record);
    assert.equal(readFileSync(old, "utf8"), "0.2 must survive");
    assert.equal(readFileSync(path.join(f.home, "project-choice.json"), "utf8"), "existing project choice");
    assert.equal(existsSync(path.join(f.dir, ".storytree", "project.json")), false);
  } finally { f.close(); }
});

test("1.19 on Windows, finish records the agents' tools as a copy under the home, one folder per build, which outlives the installation's", async () => {
  const f = fixture();
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "" };
  const effects = { launch: async () => {}, waitForApp: async () => {} };
  const copies = path.join(f.home, "app-tools");
  try {
    const first = await finishDelivery(options, effects);
    const record = JSON.parse(readFileSync(path.join(f.home, "delivery.json"), "utf8"));
    assert.equal(record.installDir, path.resolve(f.install));
    assert.equal(record.tools.app, f.tools.app, "the app itself still runs from its installation");
    assert.equal(path.dirname(record.tools.dir), copies);
    for (const tool of ["node", "mcp", "hook", "setup", "cli", "deliver"] as const) {
      assert.equal(record.tools[tool], path.join(record.tools.dir, path.basename(f.tools[tool])));
      assert.equal(readFileSync(record.tools[tool], "utf8"), "a runnable fixture");
    }
    assert.equal(readFileSync(path.join(record.tools.dir, "chunks", "shared.mjs"), "utf8"), "export const compatible = true;");
    assert.deepEqual(first.tools, record.tools);
    if (process.platform === "win32") assert.deepEqual(launcherRuns(first.command.file), { node: record.tools.node, target: record.tools.cli });

    assert.equal((await finishDelivery(options, effects)).tools.dir, record.tools.dir);
    writeFileSync(record.tools.hook, "damaged");
    assert.equal((await finishDelivery(options, effects)).tools.dir, record.tools.dir);
    assert.equal(readFileSync(record.tools.hook, "utf8"), "a runnable fixture");

    writeFileSync(f.tools.cli, "the next build");
    writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
    const next = await finishDelivery(options, effects);
    assert.notEqual(next.tools.dir, record.tools.dir);
    assert.equal(readFileSync(next.tools.cli, "utf8"), "the next build");
    assert.equal(readFileSync(record.tools.cli, "utf8"), "a runnable fixture");
    assert.deepEqual(readdirSync(copies).sort(), [path.basename(record.tools.dir), path.basename(next.tools.dir)].sort(), "nothing half-copied is left beside them");
  } finally { f.close(); }
});

test("1.20 on Windows, the installed app's start points the record, the connected agents and the command at its own build's copy, and leaves another installation's record alone", async () => {
  const f = fixture();
  const user = path.join(f.dir, "user");
  mkdirSync(path.join(user, ".claude"), { recursive: true });
  const run: RunHarness = async (_executable, args) => { if (args[0] === "--version") return "a harness"; throw new Error(`unexpected ${args.join(" ")}`); };
  const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "", connections };
  const recordFile = path.join(f.home, "delivery.json");
  try {
    mkdirSync(f.home, { recursive: true });
    writeFileSync(recordFile, JSON.stringify({ schema: 1, installDir: path.resolve(f.install), tools: f.tools }));
    await connectAgents({ harnesses: ["claude-code"], installed: installedToolServerCommand(f.tools.node, f.tools.mcp), ...connections });

    assert.deepEqual(await followBuildTools(options), { moved: ["Claude Code"], notMoved: [] });
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    assert.equal(path.dirname(record.tools.dir), path.join(f.home, "app-tools"));
    assert.equal(readFileSync(record.tools.mcp, "utf8"), "a runnable fixture");
    const claude = JSON.parse(readFileSync(path.join(user, ".claude.json"), "utf8"));
    assert.deepEqual([claude.mcpServers.storytree.command, claude.mcpServers.storytree.args], [record.tools.node, [record.tools.mcp]]);
    const hooks = readFileSync(path.join(user, ".claude", "settings.json"), "utf8");
    assert.ok(hooks.includes(JSON.stringify(record.tools.hook)) && !hooks.includes(JSON.stringify(f.tools.hook)), hooks);
    assert.equal(existsSync(path.join(user, ".codex")), false, "an agent never connected is left alone");
    assert.ok(existsSync(path.join(f.home, "bin", "storytree.exe")));
    if (process.platform === "win32") assert.deepEqual(launcherRuns(path.join(f.home, "bin", "storytree.exe")), { node: record.tools.node, target: record.tools.cli });

    assert.equal(await followBuildTools(options), undefined, "a start on the same build changes nothing");
    const elsewhere = JSON.stringify({ schema: 1, installDir: path.join(f.dir, "another"), tools: f.tools });
    writeFileSync(recordFile, elsewhere);
    assert.equal(await followBuildTools(options), undefined);
    assert.equal(readFileSync(recordFile, "utf8"), elsewhere);
  } finally { f.close(); }
});

test("1.20 on Windows, an agent the start could not point at its build's copy is said with why, keeps its copy, and is pointed again at the next start", async () => {
  const f = fixture();
  const user = path.join(f.dir, "user");
  mkdirSync(path.join(user, ".claude"), { recursive: true });
  let found = true;
  const run: RunHarness = async (_executable, args) => { if (args[0] === "--version" && found) return "a harness"; throw new Error("claude is not recognized"); };
  const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "", connections };
  const registration = () => JSON.parse(readFileSync(path.join(user, ".claude.json"), "utf8")).mcpServers.storytree.args[0];
  try {
    const older = (await finishDelivery(options, { launch: async () => {}, waitForApp: async () => {} })).tools;
    await connectAgents({ harnesses: ["claude-code"], installed: installedToolServerCommand(older.node, older.mcp), ...connections });

    writeFileSync(f.tools.cli, "the next build");
    writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
    found = false;
    const failed = await followBuildTools(options);
    assert.deepEqual(failed?.moved, []);
    assert.deepEqual(failed?.notMoved.map((agent) => agent.agent), ["Claude Code"]);
    assert.match(failed!.notMoved[0]!.reason, /claude --version/);
    assert.equal(registration(), older.mcp, "Claude Code still runs the older copy");
    assert.ok(existsSync(older.mcp), "so that copy is kept, though no process runs it");

    found = true;
    const current = JSON.parse(readFileSync(path.join(f.home, "delivery.json"), "utf8")).tools;
    assert.deepEqual(await followBuildTools(options), { moved: ["Claude Code"], notMoved: [] });
    assert.equal(registration(), current.mcp);
    assert.equal(existsSync(older.dir), false);
    assert.equal(await followBuildTools(options), undefined, "and once every agent has moved, a start changes nothing");
  } finally { f.close(); }
});

test("1.21 on Windows, the installed app's start removes older builds' copies no session runs, and keeps one a session runs until it ends", async () => {
  const f = fixture();
  const user = path.join(f.dir, "user");
  mkdirSync(path.join(user, ".claude"), { recursive: true });
  const run: RunHarness = async (_executable, args) => { if (args[0] === "--version") return "a harness"; throw new Error(`unexpected ${args.join(" ")}`); };
  const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
  const copies = path.join(f.home, "app-tools");
  let session: ReturnType<typeof spawn> | undefined;
  let running: string | undefined;
  const remove = process.platform === "win32" ? undefined : (file: string) => {
    if (path.dirname(file) === running) throw Object.assign(new Error(`EPERM: operation not permitted, unlink '${file}'`), { code: "EPERM" });
    rmSync(file, { force: true });
  };
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "", connections, ...(remove ? { remove } : {}) };
  try {
    const older = (await finishDelivery(options, { launch: async () => {}, waitForApp: async () => {} })).tools.dir;
    const stale = path.join(copies, "fedcba9876543210");
    mkdirSync(stale);
    writeFileSync(path.join(stale, "node.exe"), "an older build's");
    mkdirSync(path.join(copies, "0011223344556677.old-123"));
    const copying = "8899aabbccddeeff.next-456";
    mkdirSync(path.join(copies, copying));
    running = older;
    if (process.platform === "win32") {
      copyFileSync(process.execPath, path.join(older, "node.exe"));
      session = spawn(path.join(older, "node.exe"), ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      await new Promise((resolve, reject) => { session!.once("spawn", resolve); session!.once("error", reject); });
    }

    writeFileSync(f.tools.cli, "the next build");
    writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
    assert.deepEqual(await followBuildTools(options), { moved: [], notMoved: [] });
    const current = JSON.parse(readFileSync(path.join(f.home, "delivery.json"), "utf8")).tools.dir;
    assert.deepEqual(readdirSync(copies).sort(), [path.basename(older), path.basename(current), copying].sort());
    assert.ok(existsSync(path.join(older, "storytree-hook.mjs")), "the copy a session runs keeps every file");

    if (session) { const ended = new Promise((resolve) => session!.once("exit", resolve)); session.kill(); await ended; session = undefined; }
    running = undefined;
    assert.equal(await followBuildTools(options), undefined);
    for (let start = 0; start < 20 && readdirSync(copies).length > 2; start++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await followBuildTools(options);
    }
    assert.deepEqual(readdirSync(copies).sort(), [path.basename(current), copying].sort());
  } finally {
    if (session) { const ended = new Promise((resolve) => session!.once("exit", resolve)); session.kill(); await ended; }
    rmSync(f.dir, { recursive: true, force: true, maxRetries: 10 });
  }
});

function heldMoves(refusalFor: (from: string, to: string) => string | undefined) {
  const events: string[] = [];
  const pauses: number[] = [];
  const held: { last?: Error } = {};
  let paused = 0;
  const moving = {
    rename(from: string, to: string): void {
      const code = refusalFor(from, to);
      if (code === undefined) {
        renameSync(from, to);
        events.push(/\.old-\d+$/.test(to) ? "moved aside" : "moved into place");
        return;
      }
      events.push(code);
      held.last = Object.assign(new Error(`${code}: operation not permitted, rename '${from}' -> '${to}'`), { code });
      throw held.last;
    },
    async pause(ms: number): Promise<void> {
      paused += ms;
      if (paused > 120_000 || pauses.length > 10_000) throw new Error("still trying after two minutes of waits");
      pauses.push(ms);
      await new Promise((resolve) => setImmediate(resolve));
      events.push("waited");
    },
  };
  return { moving, events, pauses, held };
}

test("1.25 · On Windows, the installed app's start tries again a move of the new copy refused with EPERM, EACCES or EBUSY, waiting between tries, and the record and connected agent name the new copy", async () => {
  const f = fixture();
  const user = path.join(f.dir, "user");
  mkdirSync(path.join(user, ".claude"), { recursive: true });
  const run: RunHarness = async (_executable, args) => { if (args[0] === "--version") return "a harness"; throw new Error(`unexpected ${args.join(" ")}`); };
  const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "", connections };
  try {
    const older = (await finishDelivery(options, { launch: async () => {}, waitForApp: async () => {} })).tools;
    await connectAgents({ harnesses: ["claude-code"], installed: installedToolServerCommand(older.node, older.mcp), ...connections });
    writeFileSync(f.tools.cli, "the next build");
    writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
    const refusals = ["EPERM", "EACCES", "EBUSY"];
    const hold = heldMoves(() => refusals.shift());

    assert.deepEqual(await followBuildTools({ ...options, moving: hold.moving }), { moved: ["Claude Code"], notMoved: [] });
    assert.deepEqual(hold.events, ["EPERM", "waited", "EACCES", "waited", "EBUSY", "waited", "moved into place"]);
    const record = JSON.parse(readFileSync(path.join(f.home, "delivery.json"), "utf8"));
    assert.notEqual(record.tools.dir, older.dir);
    assert.equal(path.dirname(record.tools.dir), path.join(f.home, "app-tools"));
    assert.equal(readFileSync(record.tools.cli, "utf8"), "the next build");
    const claude = JSON.parse(readFileSync(path.join(user, ".claude.json"), "utf8"));
    assert.deepEqual([claude.mcpServers.storytree.command, claude.mcpServers.storytree.args], [record.tools.node, [record.tools.mcp]]);
  } finally { f.close(); }
});

test("1.25 · On Windows, finish tries again a refused move of a damaged copy out of the way and of the whole copy into place", async () => {
  const f = fixture();
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "" };
  const effects = { launch: async () => {}, waitForApp: async () => {} };
  try {
    const first = (await finishDelivery(options, effects)).tools;
    writeFileSync(first.hook, "damaged");
    const aside = ["EPERM", "EACCES"];
    const into = ["EBUSY"];
    const hold = heldMoves((_from, to) => (/\.old-\d+$/.test(to) ? aside : into).shift());

    const again = await finishDelivery({ ...options, moving: hold.moving }, effects);
    assert.deepEqual(hold.events, ["EPERM", "waited", "EACCES", "waited", "moved aside", "EBUSY", "waited", "moved into place"]);
    assert.equal(again.tools.dir, first.dir);
    assert.equal(readFileSync(first.hook, "utf8"), "a runnable fixture");
    assert.equal(JSON.parse(readFileSync(path.join(f.home, "delivery.json"), "utf8")).tools.dir, first.dir);
    assert.deepEqual(readdirSync(path.join(f.home, "app-tools")), [path.basename(first.dir)]);
  } finally { f.close(); }
});

for (const entry of ["finish", "the installed app's start"] as const) {
  test(`1.25 · On Windows, a move refused for good fails ${entry} with Windows' refusal after a minute of short waits, leaving the delivery record as it was`, async () => {
    const f = fixture();
    const user = path.join(f.dir, "user");
    mkdirSync(user, { recursive: true });
    const run: RunHarness = async () => { throw new Error("no agent is here"); };
    const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
    const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "", connections };
    const effects = { launch: async () => {}, waitForApp: async () => {} };
    const recordFile = path.join(f.home, "delivery.json");
    try {
      await finishDelivery(options, effects);
      const record = readFileSync(recordFile, "utf8");
      writeFileSync(f.tools.cli, "the next build");
      writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
      const hold = heldMoves(() => "EPERM");
      const held = { ...options, moving: hold.moving };

      const error = await (entry === "finish" ? finishDelivery(held, effects) : followBuildTools(held)).then(() => undefined, (e: NodeJS.ErrnoException) => e);
      assert.ok(error, `${entry} must fail`);
      assert.equal(error.message, hold.held.last?.message);
      assert.equal(error.code, "EPERM");
      const waited = hold.pauses.reduce((sum, ms) => sum + ms, 0);
      assert.ok(waited >= 59_000 && waited <= 61_000, `waited ${waited} ms in all`);
      assert.ok(hold.pauses.every((ms) => ms > 0 && ms <= 1_000), `waited at most a second between tries: ${Math.max(...hold.pauses)} ms`);
      assert.equal(readFileSync(recordFile, "utf8"), record);
    } finally { f.close(); }
  });
}

for (const { platform, code } of [{ platform: "win32", code: "ENOSPC" }, { platform: "linux", code: "EPERM" }, { platform: "darwin", code: "EPERM" }] as const) {
  test(`1.25 · a move refused with ${code} on ${platform} fails at the first try with no wait, leaving the delivery record as it was`, async () => {
    const f = fixture();
    const user = path.join(f.dir, "user");
    mkdirSync(user, { recursive: true });
    const run: RunHarness = async () => { throw new Error("no agent is here"); };
    const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
    const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform, searchPath: "", connections };
    try {
      const tools = toolPaths(f.install, platform);
      if (platform !== "win32") {
        mkdirSync(tools.dir, { recursive: true });
        mkdirSync(path.dirname(tools.app), { recursive: true });
        for (const file of [tools.node, tools.mcp, tools.hook, tools.setup, tools.cli, tools.deliver, tools.app]) writeFileSync(file, "a runnable fixture");
        writePayloadManifest(tools.dir, "arm64", "24.21.0", platform);
      }
      const record = JSON.stringify({ schema: 1, installDir: path.resolve(f.install), tools });
      mkdirSync(f.home, { recursive: true });
      writeFileSync(path.join(f.home, "delivery.json"), record);
      const hold = heldMoves(() => code);

      const error = await followBuildTools({ ...options, moving: hold.moving }).then(() => undefined, (e: NodeJS.ErrnoException) => e);
      assert.ok(error, "the start must fail");
      assert.equal(error.message, hold.held.last?.message);
      assert.deepEqual(hold.events, [code]);
      assert.equal(readFileSync(path.join(f.home, "delivery.json"), "utf8"), record);
    } finally { f.close(); }
  });
}

function placedByAnother(from: string, to: string): void {
  cpSync(from, to, { recursive: true });
  writeFileSync(path.join(to, "placed-by-another"), "another process");
}

test("1.25 · On Windows, when another process puts a whole copy in place during the wait after a refused move, the installed app's start records that copy and tries no further move", async () => {
  const f = fixture();
  const user = path.join(f.dir, "user");
  mkdirSync(user, { recursive: true });
  const run: RunHarness = async () => { throw new Error("no agent is here"); };
  const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "win32" as const, searchPath: "", connections };
  try {
    const older = (await finishDelivery(options, { launch: async () => {}, waitForApp: async () => {} })).tools;
    writeFileSync(f.tools.cli, "the next build");
    writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
    let wanted = "";
    const hold = heldMoves((_from, to) => { wanted = to; return "EPERM"; });
    const pause = async (ms: number) => { await hold.moving.pause(ms); placedByAnother(f.tools.dir, wanted); };

    assert.deepEqual(await followBuildTools({ ...options, moving: { rename: hold.moving.rename, pause } }), { moved: [], notMoved: [] });
    assert.deepEqual(hold.events, ["EPERM", "waited"]);
    const record = JSON.parse(readFileSync(path.join(f.home, "delivery.json"), "utf8"));
    assert.notEqual(record.tools.dir, older.dir);
    assert.equal(record.tools.dir, wanted);
    assert.equal(readFileSync(record.tools.cli, "utf8"), "the next build");
    assert.equal(readFileSync(path.join(wanted, "placed-by-another"), "utf8"), "another process");
    assert.deepEqual(readdirSync(path.join(f.home, "app-tools")), [path.basename(wanted)]);
  } finally { f.close(); }
});

test("1.25 · a move refused with ENOTEMPTY on linux, another process having put a whole copy in place, does not fail finish, which records that copy with no wait", async () => {
  const f = fixture();
  const tools = toolPaths(f.install, "linux");
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, platform: "linux" as const, searchPath: "" };
  try {
    for (const file of [tools.node, tools.app]) writeFileSync(file, "a runnable fixture");
    writePayloadManifest(tools.dir, "arm64", "24.21.0", "linux");
    let wanted = "";
    const hold = heldMoves((from, to) => { wanted = to; placedByAnother(from, to); return "ENOTEMPTY"; });

    const finished = await finishDelivery({ ...options, moving: hold.moving }, { launch: async () => {}, waitForApp: async () => {} });
    assert.deepEqual(hold.events, ["ENOTEMPTY"]);
    assert.equal(finished.tools.dir, wanted);
    assert.equal(JSON.parse(readFileSync(path.join(f.home, "delivery.json"), "utf8")).tools.dir, wanted);
    assert.equal(readFileSync(path.join(wanted, "placed-by-another"), "utf8"), "another process");
    assert.deepEqual(readdirSync(path.join(f.home, "app-tools")), [path.basename(wanted)]);
  } finally { f.close(); }
});

test("1.4: failure to launch or reach the app never publishes a successful installation over the last usable record", async () => {
  const f = fixture();
  mkdirSync(f.home, { recursive: true });
  writeFileSync(path.join(f.home, "delivery.json"), "last usable installation");
  try {
    for (const failed of ["launch", "database"] as const) {
      await assert.rejects(finishDelivery({ installDir: f.install, home: f.home, arch: "arm64", platform: "win32", searchPath: "" }, {
        launch: async () => { if (failed === "launch") throw new Error("launch refused"); },
        waitForApp: async () => { throw new Error("database timeout"); },
      }), new RegExp(failed));
      assert.equal(readFileSync(path.join(f.home, "delivery.json"), "utf8"), "last usable installation");
      assert.equal(existsSync(path.join(f.home, "bin", "storytree.exe")), false);
    }
  } finally { f.close(); }
});

test("1.6: command conflicts of every Windows executable kind are named and left untouched", () => {
  const f = fixture();
  const external = path.join(f.dir, "Other tools");
  mkdirSync(external);
  try {
    for (const ext of ["exe", "cmd", "bat", "com", "ps1", "vbs", "js", "custom", ""]) {
      const file = path.join(external, `storytree${ext ? `.${ext}` : ""}`);
      writeFileSync(file, "another installation");
      const result = installCommand({ home: f.home, tools: f.tools, platform: "win32", searchPath: external, pathExt: ".EXE;.CMD;.BAT;.COM;.VBS;.JS;.CUSTOM" });
      assert.equal(result.status, "conflict");
      assert.equal(result.conflict, file);
      assert.equal(readFileSync(file, "utf8"), "another installation");
      assert.equal(existsSync(path.join(f.home, "bin", "storytree.exe")), false);
      rmSync(file);
    }
    const result = installCommand({ home: f.home, tools: f.tools, platform: "win32", searchPath: "" });
    assert.equal(result.status, "installed");
    assert.deepEqual(launcherRuns(result.file), { node: f.tools.node, target: f.tools.cli });
    assert.equal(result.pathEntry, path.join(f.home, "bin"));
    const nonDirectory = path.join(f.dir, "not a PATH directory");
    writeFileSync(nonDirectory, "ordinary file");
    assert.equal(installCommand({ home: f.home, tools: f.tools, platform: "win32", searchPath: nonDirectory }).status, "already installed");
  } finally { f.close(); }
});

test("1.6: finish repoints an older storytree launcher on PATH and says which one it replaced", () => {
  const f = fixture();
  const cargo = path.join(f.dir, ".cargo", "bin");
  mkdirSync(cargo, { recursive: true });
  const older = path.join(cargo, "storytree.cmd");
  writeFileSync(older, "@echo off\r\nrem storytree 0.3's command (put here by its setup check)\r\n\"node\" \"source build storytree.mjs\" %*\r\n");
  try {
    const first = installCommand({ home: f.home, tools: f.tools, platform: "win32", searchPath: cargo });
    assert.deepEqual(first.replaced, [older]);
    assert.equal(existsSync(older), false);
    assert.deepEqual(readFileSync(path.join(cargo, "storytree.exe")), readFileSync(first.file));
    assert.deepEqual(installCommand({ home: f.home, tools: f.tools, platform: "win32", searchPath: cargo }).replaced, []);
  } finally { f.close(); }
});

test("1.1: a payload cannot bless a missing entry point or a path outside its installation", () => {
  const f = fixture();
  try {
    rmSync(f.tools.setup);
    assert.throws(() => writePayloadManifest(f.tools.dir, "arm64", "24.21.0"), /storytree-setup/);
    const file = path.join(f.tools.dir, "payload.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.files["../outside"] = createHash("sha256").update("secret").digest("hex");
    writeFileSync(file, JSON.stringify(manifest));
    assert.throws(() => verifyPayload(f.install, "arm64", "win32"), /payload|outside|setup/i);
  } finally { f.close(); }
});

test("1.11: an Apple Silicon payload lives in the .app bundle, needs its node and no Windows launcher, and refuses a missing or damaged file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree mac payload "));
  const bundle = path.join(dir, "Applications", "storytree-0.3.app");
  const tools = toolPaths(bundle, "darwin");
  try {
    assert.equal(tools.dir, path.join(bundle, "Contents", "Resources", "agent-tools"));
    assert.equal(tools.app, path.join(bundle, "Contents", "MacOS", "storytree-0.3"));
    assert.equal(tools.node, path.join(tools.dir, "node"));
    mkdirSync(path.join(tools.dir, "chunks"), { recursive: true });
    mkdirSync(path.dirname(tools.app), { recursive: true });
    for (const file of [tools.mcp, tools.hook, tools.setup, tools.cli, tools.deliver, tools.app]) writeFileSync(file, "a runnable fixture");
    writeFileSync(path.join(tools.dir, "chunks", "shared.mjs"), "export const compatible = true;");
    assert.throws(() => writePayloadManifest(tools.dir, "arm64", "24.21.0", "darwin"), /Missing payload file: node$/);
    writeFileSync(tools.node, "a runnable fixture", { mode: 0o755 });
    writePayloadManifest(tools.dir, "arm64", "24.21.0", "darwin");
    assert.throws(() => writePayloadManifest(tools.dir, "arm64", "24.21.0", "win32"), /node\.exe/, "a Windows payload still needs its own runtime");
    assert.deepEqual(verifyPayload(bundle, "arm64", "darwin"), tools);
    writeFileSync(tools.node, "a damaged runtime");
    assert.throws(() => verifyPayload(bundle, "arm64", "darwin"), /Damaged payload file: node$/);
    rmSync(tools.node);
    assert.throws(() => verifyPayload(bundle, "arm64", "darwin"), /node/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("1.12: the delivery helper runs from a Mac's own payload as from Windows, and refuses an Intel Mac, another system or another Node", () => {
  assert.equal(runtimeProblem("arm64", { platform: "darwin", arch: "arm64", node: "24.21.0" }), undefined);
  assert.equal(runtimeProblem("x64", { platform: "win32", arch: "x64", node: "24.21.0" }), undefined);
  assert.match(runtimeProblem("x64", { platform: "darwin", arch: "x64", node: "24.21.0" })!, /Apple Silicon/);
  assert.match(runtimeProblem("arm64", { platform: "darwin", arch: "x64", node: "24.21.0" })!, /does not match/);
  assert.match(runtimeProblem("x64", { platform: "freebsd", arch: "x64", node: "24.21.0" })!, /does not match/);
  assert.match(runtimeProblem("arm64", { platform: "darwin", arch: "arm64", node: "22.1.0" })!, /does not match/);
});

test("1.13: the delivery helper runs from x64 Linux's own payload, and refuses an Arm Linux", () => {
  assert.equal(runtimeProblem("x64", { platform: "linux", arch: "x64", node: "24.21.0" }), undefined);
  assert.match(runtimeProblem("arm64", { platform: "linux", arch: "arm64", node: "24.21.0" })!, /x64/);
});

test("1.12: on an Apple Silicon Mac, finish opens the bundle's own executable and puts a storytree command in the home's bin", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree mac delivery "));
  const bundle = path.join(dir, "Applications", "storytree-0.3.app");
  const home = path.join(dir, ".storytree", "0.3");
  const tools = toolPaths(bundle, "darwin");
  try {
    mkdirSync(path.dirname(tools.app), { recursive: true });
    mkdirSync(tools.dir, { recursive: true });
    for (const file of [tools.node, tools.mcp, tools.hook, tools.setup, tools.cli, tools.deliver, tools.app]) writeFileSync(file, "a runnable fixture");
    writePayloadManifest(tools.dir, "arm64", "24.21.0", "darwin");
    const launched: string[] = [];
    const result = await finishDelivery({ installDir: bundle, home, arch: "arm64", platform: "darwin", searchPath: "" }, {
      launch: async (exe) => { launched.push(exe); }, waitForApp: async () => {},
    });
    assert.deepEqual(launched, [tools.app]);
    assert.equal(result.command.file, path.join(home, "bin", "storytree"));
    assert.deepEqual(launcherRuns(result.command.file), { node: result.tools.node, target: result.tools.cli });
    assert.equal(path.dirname(result.tools.dir), path.join(home, "app-tools"));
    assert.equal(JSON.parse(readFileSync(path.join(home, "delivery.json"), "utf8")).installDir, bundle);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("1.6: a fresh shell runs the installed command with spaces and preserves its exit code", () => {
  const f = fixture();
  try {
    writeFileSync(f.tools.cli, 'console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 23;');
    const installed = installCommand({ home: f.home, tools: { ...f.tools, node: process.execPath }, searchPath: "" });
    const result = spawnSync('storytree "an argument with spaces"', {
      shell: true, cwd: f.dir, env: { ...process.env, PATH: installed.pathEntry, Path: installed.pathEntry }, encoding: "utf8",
    });
    assert.equal(result.status, 23, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ["an argument with spaces"]);
  } finally { f.close(); }
});

test("1.9 on Windows, the installed command hands each word on as the caller's line spelled it: run by name from Git Bash, Windows PowerShell or a program, no word is cut at a > or &, nothing else runs and no file is written (ADR-0854)", {
  skip: process.platform !== "win32" && "platform:win32: only Windows starts a command's file through cmd.exe, which reads its words as its own syntax",
}, () => {
  const f = fixture();
  try {
    const heard = path.join(f.dir, "heard.jsonl");
    writeFileSync(f.tools.cli, 'import { appendFileSync } from "node:fs"; appendFileSync(process.env.STORYTREE_HEARD, JSON.stringify(process.argv.slice(2)) + "\\n");');
    const installed = installCommand({ home: f.home, tools: { ...f.tools, node: process.execPath }, searchPath: "" });
    const folder = path.join(f.dir, "a project");
    mkdirSync(folder);
    const env = { ...process.env, PATH: installed.pathEntry, Path: installed.pathEntry, STORYTREE_HEARD: heard };
    const hears = (caller: string, words: string[], run: () => { stdout: string; stderr: string; error?: Error }) => {
      rmSync(heard, { force: true });
      const ran = run();
      const said = `${caller}: ${ran.error?.message ?? ""}${ran.stdout}${ran.stderr}`;
      assert.deepEqual(existsSync(heard) ? readFileSync(heard, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [], [words], said);
      assert.deepEqual(readdirSync(folder), [], `${caller} wrote a file: ${said}`);
      assert.doesNotMatch(ran.stdout, /INJECTED/, `${caller} ran a second command: ${said}`);
    };
    const plain = ["a&echo", "INJECTED", "x|y", "x>y", "100%PATH%", "^caret"];
    const words = [...plain, 'he said "website -> forest -> the rest" ok', "C:\\a folder\\"];
    const bash = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
    assert.ok(existsSync(bash), `Git for Windows, which storytree needs, brings Git Bash: ${bash}`);
    const quoted = words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
    hears("Git Bash", words, () => spawnSync(bash, ["-c", `storytree ${quoted}`], { cwd: folder, env, encoding: "utf8", timeout: 30_000 }));
    hears("a program", words, () => spawnSync("storytree", words, { cwd: folder, env, encoding: "utf8", timeout: 30_000 }));
    const script = `& storytree ${plain.map((word) => `'${word.replaceAll("'", "''")}'`).join(" ")}`;
    const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    hears("Windows PowerShell", plain, () => spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { cwd: folder, env, encoding: "utf8", timeout: 60_000 }));
  } finally { f.close(); }
});

test("1.6 / 2.5: disconnect recognises the delivered launcher and removes it once no agent is connected", async () => {
  const f = fixture();
  try {
    const launcher = installCommand({ home: f.home, tools: f.tools, searchPath: "" });
    const report = await disconnectAgents({
      harnesses: ["claude-code"], installed: installedToolServerCommand(f.tools.node, f.tools.mcp), home: f.dir,
      env: { PATH: launcher.pathEntry, CLAUDE_CONFIG_DIR: path.join(f.dir, ".claude"), CODEX_HOME: path.join(f.dir, ".codex") },
    });
    assert.equal(report.command, "removed");
    assert.equal(existsSync(launcher.file), false);
  } finally { f.close(); }
});

test("delivery on a Postgres-address library waits for the app itself, not for a local database it never starts (app lifecycle 1.11)", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-delivery-remote-"));
  const app = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: "postgres://me@db.example.com:5432/postgres" } }));
    writeFileSync(path.join(home, "app.json"), JSON.stringify({ command: "app.exe", args: [], pid: app.pid }));
    const started = Date.now();
    await waitForApp(home, 5_000);
    assert.ok(Date.now() - started < 5_000);
  } finally {
    app.kill();
    rmSync(home, { recursive: true, force: true });
  }
});

test("1.5 after a Linux AppImage replaces itself, its next start puts its own agent tools beside it, at the paths the hooks already use", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree linux tools "));
  try {
    const install = path.join(dir, ".local", "share", "storytree-0.3");
    const tools = toolPaths(install, "linux");
    const build = (into: string, chunk: string) => {
      mkdirSync(path.join(into, "chunks"), { recursive: true });
      for (const file of ["node", ...["mcp", "hook", "setup", "cli", "deliver"].map((key) => path.basename(tools[key as "mcp"]))]) writeFileSync(path.join(into, file), `${chunk} ${file}`);
      writeFileSync(path.join(into, "chunks", `${chunk}.mjs`), `export const build = "${chunk}";`);
      writePayloadManifest(into, "x64", "24.21.0", "linux");
    };
    build(tools.dir, "old");
    writeFileSync(tools.app, "the replaced AppImage");
    const bundled = path.join(dir, "mount", "resources", "agent-tools");
    build(bundled, "new");

    assert.equal(refreshTools(install, bundled), true);
    assert.equal(readFileSync(tools.hook, "utf8"), "new storytree-hook.mjs");
    assert.deepEqual(readdirSync(path.join(tools.dir, "chunks")), ["new.mjs"], "no chunk of the old build is left to mix with the new");
    assert.equal(verifyPayload(install, "x64", "linux").hook, tools.hook);
    assert.deepEqual(readdirSync(path.dirname(tools.dir)), ["agent-tools"], "nothing is left beside the tools");

    assert.equal(refreshTools(install, bundled), false, "tools that match the build are left alone");
    assert.equal(refreshTools(install, path.join(dir, "no-tools")), false, "a build without tools changes nothing");
    assert.equal(readFileSync(tools.hook, "utf8"), "new storytree-hook.mjs");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("1.22 on Linux and macOS, a tool server that started before an update loads every tool from its own build until it ends, and its copy goes at the start after it ends", { skip: process.platform === "win32" && "platform:posix: Windows keeps a running copy by refusing to delete its node.exe, which 1.21 proves" }, async () => {
  const platform: NodeJS.Platform = process.platform === "darwin" ? "darwin" : "linux";
  const dir = mkdtempSync(path.join(tmpdir(), "storytree open session "));
  const install = path.join(dir, platform === "darwin" ? "storytree-0.3.app" : "storytree-0.3");
  const home = path.join(dir, ".storytree", "0.3");
  const tools = toolPaths(install, platform);
  const user = path.join(dir, "user");
  mkdirSync(path.join(user, ".claude"), { recursive: true });
  const run: RunHarness = async (_executable, args) => { if (args[0] === "--version") return "a harness"; throw new Error(`unexpected ${args.join(" ")}`); };
  const connections = { home: user, env: { PATH: "", STORYTREE_HOME: home }, run };
  const options = { installDir: install, home, arch: "x64" as const, platform, searchPath: "", connections };
  const build = (into: string, chunk: string) => {
    rmSync(into, { recursive: true, force: true });
    mkdirSync(path.join(into, "chunks"), { recursive: true });
    writeFileSync(path.join(into, "node"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
    for (const file of ["storytree-hook.mjs", "storytree-setup.mjs", "storytree.mjs", "storytree-deliver.mjs"]) writeFileSync(path.join(into, file), `${chunk} ${file}`);
    writeFileSync(path.join(into, "storytree-mcp.mjs"), `process.stdin.once("data", () => import("./chunks/${chunk}.mjs").then((m) => console.log(m.build), (e) => console.log(e.code)));\nconsole.log("ready");\n`);
    writeFileSync(path.join(into, "chunks", `${chunk}.mjs`), `export const build = "${chunk}";`);
    writePayloadManifest(into, "x64", "24.21.0", platform);
  };
  let session: ReturnType<typeof spawn> | undefined;
  try {
    build(tools.dir, "old");
    mkdirSync(path.dirname(tools.app), { recursive: true });
    writeFileSync(tools.app, "the app");
    const older = (await finishDelivery(options, { launch: async () => {}, waitForApp: async () => {} })).tools;
    await connectAgents({ harnesses: ["claude-code"], installed: installedToolServerCommand(older.node, older.mcp), ...connections });
    const claude = JSON.parse(readFileSync(path.join(user, ".claude.json"), "utf8")).mcpServers.storytree;
    session = spawn(claude.command, claude.args, { stdio: ["pipe", "pipe", "ignore"] });
    const out: string[] = [];
    const line = () => new Promise<string>((resolve) => {
      const take = () => { if (out.length > 0) resolve(out.shift()!); else session!.stdout!.once("data", (data: Buffer) => { out.push(...data.toString().trim().split("\n")); take(); }); };
      take();
    });
    assert.equal(await line(), "ready");

    if (platform === "linux") {
      const bundled = path.join(dir, "mount", "resources", "agent-tools");
      build(bundled, "new");
      refreshTools(install, bundled);
    } else build(tools.dir, "new");
    assert.deepEqual(await followBuildTools(options), { moved: ["Claude Code"], notMoved: [] });
    const current = JSON.parse(readFileSync(path.join(home, "delivery.json"), "utf8")).tools;
    assert.notEqual(current.dir, older.dir);
    assert.deepEqual(JSON.parse(readFileSync(path.join(user, ".claude.json"), "utf8")).mcpServers.storytree.args, [current.mcp], "the next session starts the new build's");

    session.stdin!.write("load your tools\n");
    assert.equal(await line(), "old", "the open session's server still loads its own build's chunk");

    const ended = new Promise((resolve) => session!.once("exit", resolve));
    session.kill();
    await ended;
    session = undefined;
    await followBuildTools(options);
    assert.deepEqual(readdirSync(path.join(home, "app-tools")), [path.basename(current.dir)], "once it ended, its copy goes");
  } finally {
    session?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("1.22 a copy is running when a running command line names a file in it, and every copy is when the process list cannot be read", () => {
  const running = runningFrom(() => ({ status: 0, stdout: "/home/u/.storytree/0.3/app-tools/aaaa/node /home/u/.storytree/0.3/app-tools/aaaa/storytree-mcp.mjs\n" }));
  assert.equal(running("/home/u/.storytree/0.3/app-tools/aaaa"), true);
  assert.equal(running("/home/u/.storytree/0.3/app-tools/aaa"), false, "a folder whose name only begins another's is not");
  assert.equal(running("/home/u/.storytree/0.3/app-tools/bbbb"), false);
  const unread = runningFrom(() => ({ status: null, stdout: undefined }));
  assert.equal(unread("/home/u/.storytree/0.3/app-tools/bbbb"), true, "so a start that cannot tell deletes nothing");
});

registerHooks({
  resolve(specifier, context, next) {
    const host = /[?&]host=(win32|posix)\b/.exec(context.parentURL ?? "")?.[1];
    if (host === undefined) return next(specifier, context);
    if (specifier === "node:path" || specifier === "path") return { url: `data:text/javascript,import p from "node:path"; export default p.${host};`, shortCircuit: true };
    const resolved = next(specifier, context);
    return resolved.url.startsWith("file:") && !resolved.url.includes("/node_modules/") ? { ...resolved, url: `${resolved.url}?host=${host}` } : resolved;
  },
});

test("1.22 · a copy is found running in a POSIX process listing whichever host's path module reads it (escape_6e7f172abe87)", async () => {
  for (const host of ["win32", "posix"] as const) {
    const { runningFrom: from } = (await import(`./payload.js?host=${host}`)) as typeof import("./payload.js");
    const running = from(() => ({ status: 0, stdout: "/home/u/.storytree/0.3/app-tools/aaaa/node /home/u/.storytree/0.3/app-tools/aaaa/storytree-mcp.mjs\n" }));
    assert.equal(running("/home/u/.storytree/0.3/app-tools/aaaa"), true, `the listed copy under a ${host} host`);
    assert.equal(running("/home/u/.storytree/0.3/app-tools/aaa"), false, `a folder whose name only begins another's is not, under a ${host} host`);
    assert.equal(running("/home/u/.storytree/0.3/app-tools/bbbb"), false, `an unlisted copy is not, under a ${host} host`);
  }
});

test("1.16: when the launched app cannot come up, the finish step keeps its output and names the cause", async () => {
  const f = fixture();
  const home = f.home;
  const standIn = (script: string) => (_exe: string, at: string) => launch(process.execPath, at, ["-e", script]);
  const fails = async (script: string, timeoutMs = 60_000, before?: () => void) => {
    const launched = await standIn(script)("", home);
    before?.();
    const error = await waitForApp(home, timeoutMs, launched).then(() => undefined, (e: Error) => e);
    assert.ok(error, "the finish step must fail");
    return error.message;
  };
  const log = path.join(home, "app-launch.log");
  const toolLog = path.join(home, "pgdata.tools.log");
  try {
    const options = { installDir: f.install, home, arch: "arm64" as const, platform: "win32" as const, searchPath: "" };
    const error = await finishDelivery(options, { launch: standIn('console.error("fuse: failed to open /dev/fuse: Permission denied"); process.exit(127)'), waitForApp })
      .then(() => undefined, (e: Error) => e);
    assert.ok(error);
    assert.match(error.message, /stopped \(exit code 127\) before its database was ready/);
    assert.match(error.message, /\/dev\/fuse/);
    assert.match(error.message, /APPIMAGE_EXTRACT_AND_RUN=1/);
    assert.ok(error.message.includes(log), "names the file that keeps the app's output");
    assert.match(readFileSync(log, "utf8"), /failed to open \/dev\/fuse/);
    assert.equal(existsSync(path.join(home, "delivery.json")), false);

    const root = await fails('console.error("[1:FATAL:electron_main_delegate.cc(294)] Running as root without --no-sandbox is not supported."); process.exit(1)');
    assert.match(root, /root/);
    assert.match(root, /ordinary user/);

    const display = await fails('console.error("Missing X server or $DISPLAY"); process.exit(1)');
    assert.match(display, /display/i);

    const initdb = await fails("process.exit(0)", 2_000, () => writeFileSync(toolLog, "initdb: error: cannot be run as root\n"));
    assert.match(initdb, /did not come up within 2 seconds/);
    assert.match(initdb, /database refuses to run as root/);
    assert.ok(initdb.includes(toolLog));

    const unknown = await fails('console.error("something nobody has seen before"); process.exit(3)');
    assert.match(unknown, /stopped \(exit code 3\)/);
    assert.match(unknown, /something nobody has seen before/);
    assert.ok(unknown.includes(log));
    assert.doesNotMatch(unknown, /refuses to run as root/);
  } finally { f.close(); }
});
