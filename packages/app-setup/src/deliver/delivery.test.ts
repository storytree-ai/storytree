import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildLauncher, LAUNCHER_PROGRAM } from "../bins/build.js";
import { launcherRuns } from "../setup/index.js";
import { connectAgents, disconnectAgents, installedToolServerCommand, type RunHarness } from "@storytree/app-setup/connect";

import { finishDelivery, followBuildTools, installCommand, toolPaths, verifyPayload, writePayloadManifest } from "./index.js";
import { launch, runtimeProblem, waitForApp } from "./delivery.js";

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
  const tools = toolPaths(install);
  mkdirSync(path.join(tools.dir, "chunks"), { recursive: true });
  for (const file of [tools.node, tools.mcp, tools.hook, tools.setup, tools.cli, tools.deliver, tools.app]) writeFileSync(file, "a runnable fixture");
  writeFileSync(path.join(tools.dir, LAUNCHER_PROGRAM), launcherProgram());
  writeFileSync(path.join(tools.dir, "chunks", "shared.mjs"), "export const compatible = true;");
  writePayloadManifest(tools.dir, "arm64", "24.21.0");
  return { dir, install, home, tools, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("1.1 · the delivered tools are found at Windows' places under the installation folder: storytree-0.3.exe, and node.exe and the scripts under resources/agent-tools", () => {
  const root = path.join(tmpdir(), "Programs", "storytree-0.3");
  const dir = path.join(root, "resources", "agent-tools");
  assert.deepEqual(toolPaths(root), {
    dir,
    app: path.join(root, "storytree-0.3.exe"),
    node: path.join(dir, "node.exe"),
    mcp: path.join(dir, "storytree-mcp.mjs"),
    hook: path.join(dir, "storytree-hook.mjs"),
    setup: path.join(dir, "storytree-setup.mjs"),
    cli: path.join(dir, "storytree.mjs"),
    deliver: path.join(dir, "storytree-deliver.mjs"),
  });
});

test("1.1 / 1.5: a delivered payload includes every imported chunk and rejects a damaged or wrong-architecture runtime", () => {
  const f = fixture();
  try {
    const runtime = path.join(f.tools.dir, "node_modules", "@huggingface", "transformers", "package.json");
    mkdirSync(path.dirname(runtime), { recursive: true });
    writeFileSync(runtime, '{"name":"@huggingface/transformers"}');
    writePayloadManifest(f.tools.dir, "arm64", "24.21.0");
    assert.equal(verifyPayload(f.install, "arm64").node, f.tools.node);
    writeFileSync(runtime, "changed without a release");
    assert.throws(() => verifyPayload(f.install, "arm64"), /Damaged payload file/);
    writeFileSync(runtime, '{"name":"@huggingface/transformers"}');
    assert.throws(() => verifyPayload(f.install, "x64"), /architecture/i);
    writeFileSync(f.tools.node, "a damaged runtime");
    assert.throws(() => verifyPayload(f.install, "arm64"), /Damaged payload file: node\.exe$/);
    rmSync(f.tools.node);
    assert.throws(() => writePayloadManifest(f.tools.dir, "arm64", "24.21.0"), /Missing payload file: node\.exe$/);
    writeFileSync(f.tools.node, "a runnable fixture");
    rmSync(path.join(f.tools.dir, "chunks", "shared.mjs"));
    assert.throws(() => verifyPayload(f.install, "arm64"), /shared.mjs/);
    writeFileSync(path.join(f.tools.dir, "chunks", "shared.mjs"), "changed without a release");
    assert.throws(() => verifyPayload(f.install, "arm64"), /shared.mjs/);
  } finally { f.close(); }
});

test("1.2 / 1.3: first delivery and a repeat always launch the app visibly, wait for its database, and preserve projects and settings", async () => {
  const f = fixture();
  const events: string[] = [];
  mkdirSync(f.home, { recursive: true });
  const old = path.join(f.dir, ".storytree", "secrets.json");
  writeFileSync(old, "0.2 must survive");
  writeFileSync(path.join(f.home, "project-choice.json"), "existing project choice");
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "" };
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
    assert.equal(first.command.file, path.join(f.home, "bin", "storytree.exe"));
    assert.equal(again.command.status, "already installed");
    assert.equal(readFileSync(path.join(f.home, "delivery.json"), "utf8"), record);
    assert.equal(readFileSync(old, "utf8"), "0.2 must survive");
    assert.equal(readFileSync(path.join(f.home, "project-choice.json"), "utf8"), "existing project choice");
    assert.equal(existsSync(path.join(f.dir, ".storytree", "project.json")), false);
  } finally { f.close(); }
});

test("1.19 on Windows, finish records the agents' tools as a copy under the home, one folder per build, which outlives the installation's", async () => {
  const f = fixture();
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "" };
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
    assert.equal(first.command.file, path.join(f.home, "bin", "storytree.exe"));
    assert.deepEqual(launcherRuns(first.command.file), { node: record.tools.node, target: record.tools.cli });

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
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "", connections };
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
    assert.deepEqual(launcherRuns(path.join(f.home, "bin", "storytree.exe")), { node: record.tools.node, target: record.tools.cli });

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
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "", connections };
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
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "", connections, ...(remove ? { remove } : {}) };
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
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "", connections };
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
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "" };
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
    const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "", connections };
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

test("1.25 · a move refused with anything but EPERM, EACCES or EBUSY fails at the first try with no wait, leaving the delivery record as it was", async () => {
  const f = fixture();
  const user = path.join(f.dir, "user");
  mkdirSync(user, { recursive: true });
  const run: RunHarness = async () => { throw new Error("no agent is here"); };
  const connections = { home: user, env: { PATH: "", STORYTREE_HOME: f.home }, run };
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "", connections };
  try {
    const record = JSON.stringify({ schema: 1, installDir: path.resolve(f.install), tools: f.tools });
    mkdirSync(f.home, { recursive: true });
    writeFileSync(path.join(f.home, "delivery.json"), record);
    const hold = heldMoves(() => "ENOSPC");

    const error = await followBuildTools({ ...options, moving: hold.moving }).then(() => undefined, (e: NodeJS.ErrnoException) => e);
    assert.ok(error, "the start must fail");
    assert.equal(error.message, hold.held.last?.message);
    assert.deepEqual(hold.events, ["ENOSPC"]);
    assert.equal(readFileSync(path.join(f.home, "delivery.json"), "utf8"), record);
  } finally { f.close(); }
});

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
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "", connections };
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

test("1.25 · a move refused with ENOTEMPTY, another process having put a whole copy in place, does not fail finish, which records that copy with no wait", async () => {
  const f = fixture();
  const options = { installDir: f.install, home: f.home, arch: "arm64" as const, searchPath: "" };
  try {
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
      await assert.rejects(finishDelivery({ installDir: f.install, home: f.home, arch: "arm64", searchPath: "" }, {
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

test("1.1 · the delivery helper runs from a Windows payload of the computer's own architecture on Node 24, and refuses any other system, architecture or Node", () => {
  assert.equal(runtimeProblem("x64", { platform: "win32", arch: "x64", node: "24.21.0" }), undefined);
  assert.equal(runtimeProblem("arm64", { platform: "win32", arch: "arm64", node: "24.21.0" }), undefined);
  const refusal = "The bundled Node runtime does not match this installation";
  for (const [arch, runtime] of [
    ["arm64", { platform: "darwin", arch: "arm64", node: "24.21.0" }],
    ["x64", { platform: "darwin", arch: "x64", node: "24.21.0" }],
    ["x64", { platform: "linux", arch: "x64", node: "24.21.0" }],
    ["x64", { platform: "freebsd", arch: "x64", node: "24.21.0" }],
    ["arm64", { platform: "win32", arch: "x64", node: "24.21.0" }],
    ["x64", { platform: "win32", arch: "x64", node: "22.1.0" }],
  ] as const) {
    assert.equal(runtimeProblem(arch, runtime), refusal, `${arch} on ${runtime.platform} ${runtime.arch}, Node ${runtime.node}`);
  }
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

test("1.16 · when the launched app cannot come up, the finish step keeps its output and says how the app stopped, its last five lines and the file that keeps them, naming no cause of its own", async () => {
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
  const early = (code: number) => `The app stopped (exit code ${code}) before its database was ready.`;
  try {
    const fuse = await fails('console.error("fuse: failed to open /dev/fuse: Permission denied"); process.exit(127)');
    assert.equal(fuse, `${early(127)} Its last output:\nfuse: failed to open /dev/fuse: Permission denied\nIts output is in ${log}.`);
    assert.equal(readFileSync(log, "utf8"), "fuse: failed to open /dev/fuse: Permission denied\n");

    const long = await fails('for (let i = 1; i <= 7; i++) console.error(`line ${i}`); process.exit(3)');
    assert.equal(long, `${early(3)} Its last output:\nline 3\nline 4\nline 5\nline 6\nline 7\nIts output is in ${log}.`);

    const silent = await fails("process.exit(3)");
    assert.equal(silent, `${early(3)} It printed nothing. Its output is in ${log}.`);

    const initdb = await fails("process.exit(0)", 2_000, () => writeFileSync(toolLog, "initdb: error: cannot be run as root\n"));
    assert.equal(initdb, `The app did not come up within 2 seconds. Its last output:\ninitdb: error: cannot be run as root\nIts output is in ${log} and its database's in ${toolLog}.`);

    const options = { installDir: f.install, home, arch: "arm64" as const, searchPath: "" };
    const error = await finishDelivery(options, { launch: standIn('console.error("Missing X server or $DISPLAY"); process.exit(1)'), waitForApp })
      .then(() => undefined, (e: Error) => e);
    assert.ok(error);
    assert.equal(error.message, `${early(1)} Its last output:\nMissing X server or $DISPLAY\nIts output is in ${log}.`);
    assert.equal(existsSync(path.join(home, "delivery.json")), false);
  } finally { f.close(); }
});
