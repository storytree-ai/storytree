import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { connect } from "@storytree/library";
import { setLibrary } from "@storytree/project-and-caller";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, placeTestServer, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { openActivityLog } from "../activity/index.js";
import { learn } from "../activity/learned-limits.js";
import { claim } from "../claims/index.js";
import { projectFolder, runHook, storytreeHome, useHookBuild } from "../testing/hook-world.js";
import * as deadlines from "./deadlines.js";
import * as gate from "./edit-gate.js";
import { OBSERVE_STEP } from "./shell-edits.js";
import { SHELL_GUARD } from "./shell-guard.js";

useHookBuild();

const REMOTE = ["postgres", "wss://storytree_library@127.0.0.1:9/postgres"];
const DIRECT = ["postgres", "postgres://storytree_library@mint:5432/postgres"];
const OTHERS = ["codex", "cursor", "antigravity", "pi", "my-own-agent"];

test("3.94 · over a wss:// library Claude Code's edit gate has 30 s to answer, from the first edit on a new machine and whatever was learned", async () => {
  await withTempDir((home) => {
    setLibrary(REMOTE, home);
    assert.equal(gate.editGateLimit("claude-code", home), 30_000, "a new machine");
    assert.equal(gate.REMOTE_EDIT_GATE_MS, 30_000);
    for (let i = 0; i < 3; i++) learn(home, gate.EDIT_GATE_STEP, 150);
    assert.equal(gate.editGateLimit("claude-code", home), 30_000, "after quick checks");
    for (let i = 0; i < 10; i++) learn(home, gate.EDIT_GATE_STEP, 8_000);
    assert.equal(gate.editGateLimit("claude-code", home), 30_000, "after slow checks");
  });
});

test("3.94 · any other harness over a wss:// library, and every harness over a postgres:// or local one, has the learned limit of 2.25 to answer", async () => {
  await withTempDir((dir) => {
    const cases = [
      { setting: REMOTE, harnesses: OTHERS },
      { setting: DIRECT, harnesses: ["claude-code", ...OTHERS] },
      { setting: ["local"], harnesses: ["claude-code", ...OTHERS] },
    ];
    for (const [at, { setting, harnesses }] of cases.entries()) {
      const home = path.join(dir, `home-${at}`);
      setLibrary(setting, home);
      for (const harness of harnesses) assert.equal(gate.editGateLimit(harness, home), 3_000, `${harness} over ${setting.at(-1)}, a new machine`);
      for (let i = 0; i < 3; i++) learn(home, gate.EDIT_GATE_STEP, 2_000);
      for (const harness of harnesses) assert.equal(gate.editGateLimit(harness, home), 6_000, `${harness} over ${setting.at(-1)}, learned`);
    }
  });
});

test("3.94 · over a wss:// library the process running Claude Code's edit gate has 40 s, above the 30 s to answer and inside Claude Code's 60 s; the shell guard, other harnesses and other libraries keep 9 s", () => {
  const floor = OBSERVE_STEP.floorMs;
  for (const observed of [floor, 60_000]) assert.equal(deadlines.hookDeadline([gate.EDIT_GATE], observed, true, "claude-code"), 40_000);
  assert.equal(deadlines.REMOTE_GUARDED_DEADLINE_MS, 40_000);
  assert.ok(gate.REMOTE_EDIT_GATE_MS < deadlines.REMOTE_GUARDED_DEADLINE_MS && deadlines.REMOTE_GUARDED_DEADLINE_MS < 60_000);
  assert.equal(deadlines.hookDeadline([SHELL_GUARD], floor, true, "claude-code"), 9_000, "the shell guard");
  assert.equal(deadlines.hookDeadline([gate.EDIT_GATE], floor, false, "claude-code"), 9_000, "not a wss:// library");
  for (const harness of OTHERS) assert.equal(deadlines.hookDeadline([gate.EDIT_GATE], floor, true, harness), 9_000, harness);
});

test("3.94 · over a wss:// library Claude Code's edit gate still refuses on an answer that comes just inside 30 s, and with no answer by 30 s lets the edit go ahead", async (t) => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const libraryHome = storytreeHome(dir, true);
    const remoteHome = path.join(dir, "cloud-home");
    const folder = await projectFolder(dir, project, remoteHome);
    setLibrary(REMOTE, remoteHome);
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const form = (await library.addCapability({ title: "1 · Email form", story: story.id })).id;
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      assert.equal((await claim({ log, library, project, session: "holder", harness: "codex" }, increment, "driving the email form")).ok, true);
      const edit = { hook_event_name: "PreToolUse", session_id: "editor", cwd: folder, tool_name: "Write", tool_input: { file_path: path.join(folder, "packages", "visitor-can-sign-up", "src", "form.ts"), content: "" } };
      const failures: unknown[] = [];
      const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
      const checking = () => {
        let asked!: () => void;
        let release!: () => void;
        const reached = new Promise<void>((resolve) => (asked = resolve));
        const held = new Promise<void>((resolve) => (release = resolve));
        const state = { settled: false };
        const answer = gate.editGate("claude-code", edit, async (_checkout, files) => {
          asked();
          await held;
          return new Map(files.map((file) => [file, form]));
        }, { home: libraryHome }, remoteHome, (_stage, error) => failures.push(error));
        void answer.then(() => (state.settled = true));
        return { reached, release, answer, state };
      };

      t.mock.timers.enable({ apis: ["setTimeout"] });
      try {
        const inTime = checking();
        await Promise.race([inTime.reached, inTime.answer.then((answer) => assert.fail(`the check ended before it asked: ${answer} ${String(failures[0])}`))]);
        t.mock.timers.tick(29_999);
        await flush();
        assert.equal(inTime.state.settled, false, "the answer is still waited for just inside 30 s");
        inTime.release();
        const refused = JSON.parse((await inTime.answer) ?? "{}") as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
        assert.equal(refused.hookSpecificOutput?.permissionDecision, "deny", `refused: ${JSON.stringify(refused)} ${String(failures[0])}`);
        assert.match(refused.hookSpecificOutput?.permissionDecisionReason ?? "", /"1 · Email form".*holder holds it/);

        const never = checking();
        await never.reached;
        t.mock.timers.tick(30_000);
        await flush();
        assert.equal(never.state.settled, true, "at 30 s the edit is not waited on any longer");
        assert.equal(await never.answer, undefined, "the edit goes ahead");
        never.release();
        assert.deepEqual(failures, []);
      } finally {
        t.mock.timers.reset();
      }
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.94 · over a wss:// library the writes that record the user's yes, after an edit and from a prompt, still give up at the learned limit, 3 s on a new machine and 6 s after 2 s checks", async (t) => {
  await withTempDir(async (dir) => {
    const sockets = new Set<Socket>();
    const silent = createServer((socket) => sockets.add(socket.on("error", () => undefined)));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const libraryHome = path.join(dir, "library-home");
    const remoteHome = path.join(dir, "cloud-home");
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    mkdirSync(libraryHome);
    writeMarker(folder, `${JSON.stringify({ project: uniqueProjectName() })}\n`);
    placeTestServer(path.join(libraryHome, "pgdata"), { port: (silent.address() as AddressInfo).port });
    setLibrary(REMOTE, remoteHome);
    assert.equal(gate.editGateLimit("claude-code", remoteHome), 30_000, "the cloud case: the check before the edit has 30 s here");
    const failures: unknown[] = [];
    const failed = (_stage: unknown, error: unknown) => void failures.push(error);
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    const edited = { hook_event_name: "PostToolUse", session_id: "editor", cwd: folder, tool_name: "Write", tool_input: { file_path: path.join(folder, "a.ts"), content: "" } };
    const writes = {
      "the write after an edit": () => gate.recordYesAfterEdit("claude-code", edited, { home: libraryHome }, remoteHome, failed),
      "the write from a prompt": () => gate.yesSaid("claude-code", { session: "editor", folder, prompt: "storytree workspace allow increment_0123456789ab" }, { home: libraryHome }, remoteHome, failed),
    };

    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      for (const { checks, limit } of [{ checks: 0, limit: 3_000 }, { checks: 3, limit: 6_000 }]) {
        for (let i = 0; i < checks; i++) learn(remoteHome, gate.EDIT_GATE_STEP, 2_000);
        for (const [name, write] of Object.entries(writes)) {
          const reached = once(silent, "connection");
          const state = { settled: false };
          const answer = write();
          void answer.then(() => (state.settled = true));
          await Promise.race([reached, answer.then(() => assert.fail(`${name} ended before it reached the library: ${String(failures[0])}`))]);
          t.mock.timers.tick(limit - 1);
          await flush();
          assert.equal(state.settled, false, `${name} is still waited for just inside ${limit} ms`);
          t.mock.timers.tick(1);
          await flush();
          assert.equal(state.settled, true, `${name} gives up at ${limit} ms`);
          assert.equal(await answer, undefined, name);
          assert.deepEqual(failures, [], name);
        }
      }
    } finally {
      t.mock.timers.reset();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });
});

test("3.94 · the hook command over a wss:// library gives Claude Code's edit gate a 40 s process and 30 s to answer, and Codex's a 9 s process and 3 s", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, false);
    const folder = await projectFolder(dir, project);
    setLibrary(REMOTE, home);
    const recorder = path.join(dir, "record-timers.mjs");
    writeFileSync(recorder, 'import { appendFileSync } from "node:fs";\nconst real = globalThis.setTimeout;\nglobalThis.setTimeout = (callback, ms, ...rest) => {\n  appendFileSync(process.env.ARMED_TIMERS, `${ms}\\n`);\n  return real(callback, ms, ...rest);\n};\n');
    const armed = async (harness: string, tool_name: string, tool_input: Record<string, unknown>) => {
      const timers = path.join(dir, `timers-${harness}`);
      const input = JSON.stringify({ session_id: "editor", cwd: folder, hook_event_name: "PreToolUse", tool_name, tool_input });
      const ran = await runHook(harness, input, home, [gate.EDIT_GATE], { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(recorder).href}`, ARMED_TIMERS: timers });
      assert.equal(ran.code, 0, ran.stderr);
      return readFileSync(timers, "utf8").split("\n").map(Number);
    };

    const claude = await armed("claude-code", "Write", { file_path: path.join(folder, "a.ts"), content: "" });
    assert.ok(claude.includes(40_000), `Claude Code's process is given 40 s: ${claude.join(", ")}`);
    assert.ok(claude.includes(30_000), `Claude Code's check is given 30 s: ${claude.join(", ")}`);
    const codex = await armed("codex", "apply_patch", { command: "*** Begin Patch\n*** Add File: a.ts\n+export const a = 1;\n*** End Patch\n" });
    assert.ok(codex.includes(9_000) && codex.includes(3_000), `Codex keeps 9 s and 3 s: ${codex.join(", ")}`);
    assert.ok(!codex.includes(40_000) && !codex.includes(30_000), `Codex is given no cloud limit: ${codex.join(", ")}`);
  });
  await dropTestProjects([project]);
});
