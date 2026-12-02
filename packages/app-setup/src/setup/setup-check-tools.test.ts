// Capability 8 · Setup check.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { Line } from "@storytree/library";

import { withTempDir } from "@storytree/project-and-caller/testing/folders";

import { ghState, machineState, verifyHooks, type HookCommand } from "./index.js";
import { runSetupCheck } from "./index.js";
import { ANSWERED, fakeTool, HOOK, throwawayHome } from "../testing/homes.js";
import { noteOf } from "./testing/note-of.js";

test("8.11 the check says whether Claude Code or Codex is installed and signed in, naming its fix, and notes a missing git or Node without making either a fix; a tool that does not answer is never waited on", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    fakeTool(bin, "claude", { "--version": { out: "2.0.0 (Claude Code)", code: 0 }, "auth status": { code: 1 } });
    fakeTool(bin, "codex", {});
    fakeTool(bin, "node", { "--version": { out: "v20.11.0", code: 0 } });
    const check = (waitMs: number) => runSetupCheck({ folder: dir, homes: home.homes, storytreeHome: home.storytreeHome, gh: async () => "signed in" as const, machine: () => machineState({ path: bin, waitMs }) });

    const started = Date.now();
    const report = await check(10_000);
    assert.ok(Date.now() - started < 40_000, `a tool that never answers is not waited on: ${Date.now() - started}ms`);
    const line = (name: string) => report.lines.find((each) => each.check === name);
    assert.equal(line("agent-cli")?.state, "needs-attention");
    assert.match(line("agent-cli")?.message ?? "", /Claude Code is installed and not signed in/);
    assert.match(line("agent-cli")?.message ?? "", /Codex did not answer/);
    assert.match(line("agent-cli")?.fix ?? "", /claude auth login/);
    assert.deepEqual(noteOf(report.lines, "git"), { state: "note", fix: undefined });
    assert.deepEqual(noteOf(report.lines, "node"), { state: "note", fix: undefined });

    fakeTool(bin, "claude", { "--version": { out: "2.0.0 (Claude Code)", code: 0 }, "auth status": { code: 0 } }, 3);
    fakeTool(bin, "git", { "--version": { out: "git version 2.50.0", code: 0 } });
    fakeTool(bin, "node", { "--version": { out: "v24.1.0", code: 0 } });
    rmSync(path.join(bin, process.platform === "win32" ? "codex.cmd" : "codex"));
    const ready = await check(15_000);
    for (const name of ["agent-cli", "git", "node"]) {
      assert.equal(ready.lines.find((each) => each.check === name)?.state, "ok", `${name}: ${JSON.stringify(ready.lines)}`);
    }
  });
});

test("8.46 the check says whether Cursor, Pi and Antigravity CLI are installed, each alone a harness storytree watches, and never that one is signed in, since Cursor's command line reports a lapsed sign-in as logged in", async () => {
  const harnesses = [
    { harness: "cursor", folder: ".cursor", command: "cursor-agent", answers: { "--version": { out: "2026.07.09", code: 0 }, status: { out: "Logged in", code: 0 } }, name: "Cursor" },
    { harness: "pi", folder: path.join(".pi", "agent"), command: "pi", answers: { "--version": { out: "1.1.0", code: 0 } }, name: "Pi" },
    { harness: "antigravity", folder: ".gemini", command: "agy", answers: { "--version": { out: "1.3.3", code: 0 } }, name: "Antigravity CLI" },
  ] as const;
  for (const { harness, folder, command, answers, name } of harnesses) {
    await withTempDir(async (dir) => {
      const home = throwawayHome(dir);
      const agentHome = path.join(dir, folder);
      const bin = path.join(dir, "bin");
      for (const each of [agentHome, bin]) mkdirSync(each, { recursive: true });
      fakeTool(bin, command, answers);
      const check = () => runSetupCheck({
        folder: dir, hook: HOOK, homes: { ...home.homes, [harness]: agentHome }, storytreeHome: home.storytreeHome, gh: async () => "signed in" as const, calling: harness,
        machine: () => machineState({ path: bin, waitMs: 15_000, codexHome: home.homes.codex, localAppData: dir, applications: [] }),
      });

      const said = (await check()).lines.find((each) => each.check === "agent-cli");
      assert.equal(said?.state, "ok", `${name} alone is a harness storytree watches`);
      assert.match(said?.message ?? "", new RegExp(`${name} is installed`));
      assert.doesNotMatch(said?.message ?? "", new RegExp(`${name} is (installed and )?(not )?signed in`));

      rmSync(path.join(bin, process.platform === "win32" ? `${command}.cmd` : command));
      assert.match((await check()).lines.find((each) => each.check === "agent-cli")?.message ?? "", new RegExp(`${name} is not installed`));
    });
  }
});

test("8.47 an Antigravity CLI session, which sends no session start, passes the start test once any of its hook lines has arrived; a harness with a start still needs it", () => {
  const line = (kind: Line["kind"]) => ({ kind, session: "c1", harness: "antigravity", source: "hook" }) as unknown as Line;
  assert.deepEqual(verifyHooks([], "c1", "antigravity").missing, ["session start", "storytree tool call", "file edit", "command"], "nothing heard proves nothing");
  assert.deepEqual(verifyHooks([line("tool-requested")], "c1", "antigravity").missing, ["file edit", "command"], "its first line opens the session");
  assert.deepEqual(verifyHooks([line("tool-requested")], "c1", "claude-code").missing, ["session start", "file edit", "command"], "a harness with a start still needs it");
});

test("8.27 with neither Claude Code nor Codex ready, the agent-cli line's fix gives storytree's stdio server entry, in the mcpServers JSON shape, for any other harness with an MCP client to add by hand", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const missing = async () => ({ claude: "missing", codex: "missing", git: "present", node: { state: "ok", version: "v24.1.0" }, waitMs: 5_000 }) as const;
    const report = await runSetupCheck({ folder: dir, hook: HOOK, homes: home.homes, storytreeHome: home.storytreeHome, gh: async () => "signed in" as const, machine: missing });
    const line = report.lines.find((each) => each.check === "agent-cli");
    assert.equal(line?.state, "needs-attention");
    const entry = /^[^{]*(\{[\s\S]*\})/.exec(line?.fix ?? "")?.[1];
    assert.ok(entry !== undefined, `an entry in the fix: ${line?.fix}`);
    assert.deepEqual(JSON.parse(entry), { mcpServers: { storytree: { type: "stdio", command: HOOK.node, args: [path.join(tmpdir(), "storytree", "dist", "storytree-mcp.mjs")] } } });
    assert.match(line?.fix ?? "", /Claude Code/, "installing a watched harness stays offered");
  });
});

test("8.11 a tool that exits while something it started still holds its output is not waited on (regression: gh auth status's tzutil, 2026-09-28)", { timeout: 30_000 }, async () => {
  await withTempDir(async (dir) => {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    if (process.platform === "win32") {
      writeFileSync(path.join(bin, "gh.cmd"), `@echo off\r\nstart "" /b "%SystemRoot%\\System32\\PING.EXE" -n 20 127.0.0.1\r\nexit /b 0\r\n`);
    } else {
      writeFileSync(path.join(bin, "gh"), "#!/bin/sh\n/bin/sleep 20 &\nexit 0\n");
      chmodSync(path.join(bin, "gh"), 0o755);
    }

    const started = Date.now();
    assert.equal(await ghState({ path: bin, waitMs: 10_000 }), "signed in");
    assert.ok(Date.now() - started < 10_000, `answered when gh exited, not at the deadline: ${Date.now() - started}ms`);
  });
});

test("8.11 a tool that answered while the check was busy reading synchronously is read as answering, not as missing its wait (regression: the owner's laptop, 2026-10-31)", { timeout: 30_000 }, async () => {
  await withTempDir(async (dir) => {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    fakeTool(bin, "claude", { "--version": { out: "2.0.0 (Claude Code)", code: 0 }, "auth status": { code: 1 } });
    fakeTool(bin, "git", { "--version": { out: "git version 2.50.0", code: 0 } });

    const reading = machineState({ path: bin, waitMs: 3_000 });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6_000);
    const machine = await reading;
    assert.deepEqual({ claude: machine.claude, git: machine.git }, { claude: "signed out", git: "present" });
  });
});

test("8.13 the check says whether storytree can read which sessions the Claude desktop app and Codex keep and have archived; where it cannot, it says sessions here leave the list after the leave-after time instead, and never makes that a fix (ADR-0754 D4)", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const options = { ...ANSWERED, folder: dir, homes: home.homes, storytreeHome: home.storytreeHome, gh: async () => "signed in" as const };
    const absent = await runSetupCheck({ ...options, appPlaces: { claudeSessions: path.join(dir, "no-claude"), codexState: path.join(dir, "no-codex", "state_5.sqlite") } });
    const line = absent.lines.find((each) => each.check === "archives");
    assert.deepEqual({ state: line?.state, fix: line?.fix }, { state: "note", fix: undefined });
    assert.match(line?.message ?? "", /leave-after/);

    const sessions = path.join(dir, "Claude", "claude-code-sessions", "account", "org");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(path.join(sessions, "local_1.json"), JSON.stringify({ cliSessionId: "one", isArchived: true }));
    const read = await runSetupCheck({ ...options, appPlaces: { claudeSessions: path.dirname(path.dirname(sessions)), codexState: path.join(dir, "no-codex", "state_5.sqlite") } });
    const readLine = read.lines.find((each) => each.check === "archives");
    assert.equal(readLine?.state, "ok");
    assert.match(readLine?.message ?? "", /Claude desktop app.*1 session/);
  });
});

test("8.18 the check says when the hooks run an older release than the latest, since the app updates them only while it runs, and says nothing is wrong when they run the latest (regression: the laptop's hooks ran v0.3.309 with v0.3.333 out, 2026-09-30)", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const tools = path.join(dir, "Programs", "storytree-0.3", "resources", "agent-tools");
    mkdirSync(tools, { recursive: true });
    const hook: HookCommand = { node: process.execPath, script: path.join(tools, "storytree-hook.mjs") };
    writeFileSync(hook.script, "");
    const hooksLine = async (running: string) => {
      writeFileSync(path.join(tools, "release.json"), JSON.stringify({ version: running, commit: "abc1234" }));
      const report = await runSetupCheck({ ...ANSWERED, latestRelease: async () => "0.3.333", folder: dir, hook, homes: home.homes, storytreeHome: home.storytreeHome, openWaitMs: 0, calling: "claude-code" });
      return report.lines.find((line) => line.check === "hooks-release");
    };

    const behind = await hooksLine("0.3.309");
    assert.equal(behind?.state, "needs-attention");
    assert.match(behind?.message ?? "", /0\.3\.309.*0\.3\.333/);
    assert.match(behind?.fix ?? "", /open the storytree app/i);
    assert.equal((await hooksLine("0.3.333"))?.state, "ok");
  });
});
