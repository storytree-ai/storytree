import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { before, test } from "node:test";
import { connect } from "@storytree/library";
import { scaled, waitUntil } from "@storytree/test-waits";
import { hookFailures, hookFailuresFile } from "./failures.js";
import { hookLines } from "./hooks.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, markedProject, placeTestServer, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { openActivityLog } from "../activity/index.js";
import { uploadQueued } from "./queue.js";
import { MACHINE, recorded, type Ran, runHook, storytreeHome, projectFolder, linesOf, linesAnywhereFor, written, useHookBuild } from "../testing/hook-world.js";

useHookBuild();

const GUARDED = { STORYTREE_TEST_GUARD_MS: "60000" };

const QUICK_MS = 500;

const IDLE_NODE_START_MS = 110;

function runNode(): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, ["-e", "0"], { stdio: ["pipe", "ignore", "ignore"], shell: false });
    child.on("error", reject);
    child.on("exit", () => resolve(performance.now() - started));
    child.stdin.end();
  });
}

test("3.1 recorded Claude Code hook inputs (a start, a file edit, a shell command, an end) make four lines on that session, carrying the file path, the command and the machine's name; the first of them also records when the machine started, once (4.29)", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    for (const name of ["session-start-startup", "post-tool-use-write", "post-tool-use-bash", "session-end"]) {
      const ran = await runHook("claude-code", recorded("claude-code", name, folder), home, [], GUARDED);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
    }
    const session = "b2ef2128-23c1-4a1e-b126-4fa79b2c2a97";
    const common = { project, session, harness: "claude-code", source: "hook", folder, machine: MACHINE } as const;
    assert.deepEqual((await linesOf(project)).map(written), [
      { ...common, kind: "session-started", how: "startup" },
      { ...common, kind: "file-edited", files: ["C:\\Users\\dev\\projects\\site\\hello.txt"] },
      { ...common, kind: "command-run", command: "echo probe-command", call: "toolu_0198fGg1AbRnVBG34suBFFTy" },
      { ...common, kind: "session-ended", reason: "other" },
    ]);
    const starts = (await linesOf(project, { starts: true })).filter((line) => line.kind === "machine-started");
    assert.deepEqual(starts.map((line) => line.kind === "machine-started" && { session: line.session, machine: line.machine, before: Date.parse(line.startedAt) < Date.now() }),
      [{ session, machine: MACHINE, before: true }]);
  });
});

test("3.2 recorded Codex hook inputs make the same four lines, with the edited files read out of its patch text, a file it spells both relative and absolute under the session's folder named once", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    const drainQueued = async (): Promise<void> => {
      const log = await openActivityLog(testServerUrl());
      try {
        await uploadQueued(home, log, async () => true);
      } finally {
        await log.close();
      }
    };
    for (const name of ["session-start-startup", "post-tool-use-apply-patch", "post-tool-use-bash", "session-end"]) {
      const ran = await runHook("codex", recorded("codex", name, folder), home, [], GUARDED);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
    }
    const session = "01a0dc55-55fe-7b01-a0ea-cebc2d4a4267";
    const common = { project, session, harness: "codex", source: "hook", folder, machine: MACHINE } as const;
    await drainQueued();
    assert.deepEqual((await linesOf(project)).map(written), [
      { ...common, kind: "session-started", how: "startup", model: "gpt-6-astra" },
      { ...common, kind: "file-edited", files: ["hello.txt"] },
      { ...common, kind: "command-run", command: "echo probe-command", call: "exec-5a31d7cf-344a-4477-8f26-e0780d799779" },
      { ...common, kind: "session-ended", reason: "other" },
    ]);

    await drainQueued();
    const before = (await linesOf(project)).length;
    await runHook("codex", recorded("codex", "post-tool-use-apply-patch-move", folder), home, [], GUARDED);
    const patch = (JSON.parse(recorded("codex", "post-tool-use-apply-patch-move", folder)) as { tool_input: { command: string } }).tool_input.command;
    const shell = { ...JSON.parse(recorded("codex", "post-tool-use-bash", folder)), tool_input: { command: `apply_patch <<'EOF'\n${patch}\nEOF` } };
    await runHook("codex", JSON.stringify(shell), home, [], GUARDED);
    await drainQueued();
    assert.deepEqual((await linesOf(project)).slice(before).map(written), [
      { ...common, kind: "file-edited", files: ["hello.txt", "greeting.txt", "notes.txt"] },
      { ...common, kind: "file-edited", files: ["hello.txt", "greeting.txt", "notes.txt"] },
    ]);

    const soFar = (await linesOf(project)).length;
    const spelledTwice = `*** Begin Patch\n*** Update File: hello.txt\n*** Update File: ${path.join(folder, "hello.txt")}\n*** End Patch`;
    await runHook("codex", JSON.stringify({ ...JSON.parse(recorded("codex", "post-tool-use-apply-patch", folder)), tool_input: { command: spelledTwice } }), home, [], GUARDED);
    await drainQueued();
    assert.deepEqual((await linesOf(project)).slice(soFar).map(written), [{ ...common, kind: "file-edited", files: ["hello.txt"] }]);
  });
});

for (const harness of ["claude-code", "codex"] as const) test(`3.22 ${harness} shell writes survive offline hooks, without attributing existing dirt or read-only commands`, { timeout: scaled(150_000) }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, false);
    const session = `shell-${project}`;
    const file = "packages/sign-up/src/email.ts";
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), "export const email = 1;\n");
    writeFileSync(path.join(folder, "packages/sign-up/package.json"), '{"name":"sign-up"}');
    writeFileSync(path.join(folder, "packages/sign-up/src/email.test.ts"), 'import { email } from "./email.js";\ntest("1.1 email", () => email);\n');
    writeFileSync(path.join(folder, ".gitignore"), "ignored.txt\n");
    writeFileSync(path.join(folder, ".gitattributes"), "*.ts text\n");
    git(folder, "init", "-b", "shell-test");
    git(folder, "config", "core.autocrlf", "false");
    git(folder, "add", ".");
    git(folder, "commit", "-m", "baseline");
    writeFileSync(path.join(folder, "existing.txt"), "pre-existing dirt");
    writeFileSync(path.join(folder, file), "export const email = 0;\r\n");
    const input = (event: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: session, cwd: folder, hook_event_name: event, ...extra });
    const gaveUp = () => hookFailures(home, session).filter(({ stage }) => stage === "observe").length;
    const fire = async (event: string, extra: Record<string, unknown> = {}, run = 1): Promise<void> => {
      const before = gaveUp();
      const ran = await runHook(harness, input(event, extra), home, [], GUARDED);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" });
      if (gaveUp() > before && run < 5) await fire(event, extra, run + 1);
    };
    let call = 0;
    const command = async (script: string, fails = false) => {
      const detail = { tool_name: harness === "claude-code" ? "PowerShell" : "Bash", tool_input: { command: `node -e ${JSON.stringify(script)}` }, tool_use_id: `shell-${++call}` };
      await fire("PreToolUse", detail);
      const run = () => execFileSync(process.execPath, ["-e", script], { cwd: folder, stdio: "ignore" });
      if (fails) assert.throws(run); else run();
      await fire(fails && harness === "claude-code" ? "PostToolUseFailure" : "PostToolUse", detail);
    };
    const write = (name: string, content: string) => `require('node:fs').writeFileSync(${JSON.stringify(name)}, ${JSON.stringify(content)});`;
    const expected: string[][] = [];
    await fire("SessionStart", { source: "startup" });
    await command("0");
    await command(write(file, "export const email = 2;\n")); expected.push([file]);
    await command(write(file, "export const email = 3;\r\n")); expected.push([file]);
    await command("0");
    git(folder, "add", ".");
    git(folder, "commit", "-m", "edited");
    await command("0");
    await command(`require('node:fs').unlinkSync(${JSON.stringify(file)});`); expected.push([file]);
    await command(write(file, "export const email = 3;\n")); expected.push([file]);
    const added = "new ü file.txt";
    await command(write(added, "new") + write("ignored.txt", "ignored")); expected.push([added]);
    await command(`require('node:fs').renameSync(${JSON.stringify(added)}, 'moved.txt');`); expected.push(["moved.txt", added].sort());
    await command("require('node:fs').unlinkSync('moved.txt');"); expected.push(["moved.txt"]);
    await command(write(file, "export const email = 4;\n") + "process.exit(1);", true); expected.push([file]);
    writeFileSync(path.join(folder, file), "export const email = 5;\n");
    await fire("PostToolUse", harness === "codex"
      ? { tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n*** End Patch` } }
      : { tool_name: "Write", tool_input: { file_path: file } });
    expected.push([file]);
    await command("0");
    await command(write(file, "export const email = 6;\n") + "const {execFileSync:g}=require('node:child_process');g('git',['add','.']);g('git',['-c','user.name=test','-c','user.email=test@storytree.invalid','commit','-m','write and commit']);"); expected.push([file]);

    placeTestServer(path.join(home, "pgdata"));
    await command("0");
    const edits = (await linesOf(project)).filter((line) => line.kind === "file-edited");
    const traced = existsSync(hookFailuresFile(home)) ? readFileSync(hookFailuresFile(home), "utf8") : "no hook failures traced";
    assert.deepEqual(edits.map((line) => line.files.map((name) => path.relative(folder, path.resolve(folder, name)).split(path.sep).join("/")).sort()), expected, traced);
    assert.ok(edits.every((line) => line.session === session && line.folder === folder && line.branch === "shell-test"));

    await dropTestProjects([project]);
  });
});

test("22.1 with storytree stopped, with garbage input, or outside a storytree project, the command exits cleanly in under half a second and writes nothing", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const outside = path.join(dir, "not-a-project");
    mkdirSync(outside);
    const stopped = storytreeHome(path.join(dir, "stopped"), false);
    const running = storytreeHome(path.join(dir, "running"), true);
    const session = `session-${project}`;
    const start = (cwd: string): string => JSON.stringify({ ...JSON.parse(recorded("claude-code", "session-start-startup", cwd)), session_id: session });

    const cases: [string, string, string][] = [
      ["storytree stopped", start(folder), stopped],
      ["garbage input", "{ this is not a hook's input", running],
      ["an empty input", "", running],
      ["input of the wrong shape", JSON.stringify({ hook_event_name: 42, cwd: [folder] }), running],
      ["outside a storytree project", start(outside), running],
    ];
    for (const [what, input, home] of cases) {
      const pairs: { ran: Ran; bare: number }[] = [];
      for (let run = 0; run < 5; run++) pairs.push({ ran: await runHook("claude-code", input, home), bare: await runNode() });
      for (const { ran } of pairs) assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, what);
      const added = ({ ran, bare }: { ran: Ran; bare: number }): number =>
        bare <= IDLE_NODE_START_MS ? ran.ms : ((ran.ms - bare) * IDLE_NODE_START_MS) / bare;
      const best = pairs.reduce((a, b) => (added(b) < added(a) ? b : a));
      assert.ok(
        added(best) < QUICK_MS,
        `${what}: at best exited in ${best.ran.ms.toFixed(0)} ms where a bare Node took ${best.bare.toFixed(0)} ms (${pairs.map((pair) => `${pair.ran.ms.toFixed(0)}/${pair.bare.toFixed(0)}`).join(", ")})`,
      );
    }
    assert.deepEqual(await linesOf(project), [], "nothing written for the project");
    assert.equal(await linesAnywhereFor(session), 0, "nothing written anywhere for the session");
  });
});

test("3.77 a session started in a project whose shell then runs a command from a folder outside it has that command recorded in the project, under the project's folder", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const outside = path.join(dir, "elsewhere");
    mkdirSync(outside);
    const home = storytreeHome(dir, true);
    const session = "b2ef2128-23c1-4a1e-b126-4fa79b2c2a97";
    const started = await runHook("claude-code", recorded("claude-code", "session-start-startup", folder), home, [], GUARDED);
    assert.deepEqual({ code: started.code, stdout: started.stdout, stderr: started.stderr }, { code: 0, stdout: "", stderr: "" }, "session start");
    const ran = await runHook("claude-code", recorded("claude-code", "post-tool-use-bash", outside), home, [], GUARDED);
    assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, "command from outside");
    const common = { project, session, harness: "claude-code", source: "hook", folder, machine: MACHINE } as const;
    assert.deepEqual((await linesOf(project)).map(written), [
      { ...common, kind: "session-started", how: "startup" },
      { ...common, kind: "command-run", command: "echo probe-command", call: "toolu_0198fGg1AbRnVBG34suBFFTy" },
    ]);
  });
});

const START_FROM_OUTSIDE = (folder: string, outside: string, session: string): [string, string] => [
  JSON.stringify({ ...JSON.parse(recorded("claude-code", "session-start-startup", folder)), session_id: session }),
  JSON.stringify({ ...JSON.parse(recorded("claude-code", "post-tool-use-bash", outside)), session_id: session }),
];

test("3.77 a session id that is not a plain file name (a path out of the folder, a slash, a leading dot) is not remembered, so its command from outside the project writes nothing and nothing is made beside the remembered folders", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const outside = path.join(dir, "elsewhere");
    mkdirSync(outside);
    const home = storytreeHome(dir, true);
    const sessions = [`../escape-${project}`, `a/${project}`, `.hidden-${project}`];
    for (const session of sessions) {
      const [start, command] = START_FROM_OUTSIDE(folder, outside, session);
      let afterStart = 0;
      for (const [what, input] of [["session start", start], ["command from outside", command]] as const) {
        const ran = await runHook("claude-code", input, home, [], GUARDED);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, `${session}: ${what}`);
        if (what === "session start") afterStart = await linesAnywhereFor(session, ["hook-times"]);
      }
      assert.equal(await linesAnywhereFor(session, ["hook-times"]), afterStart, `${session}: nothing more written anywhere`);
    }
    assert.deepEqual((await linesOf(project)).map((line) => [line.session, line.kind]), sessions.map((session) => [session, "session-started"]));
    assert.equal(existsSync(path.join(home, `escape-${project}`)), false, "nothing written outside session-folders");
    assert.equal(existsSync(path.join(home, "session-folders", "a")), false, "no folder made for a slash in the id");
    assert.equal(existsSync(path.join(home, "session-folders", `.hidden-${project}`)), false, "no dot file made for a leading dot");
  });
});

test("22.1 a session whose remembered folder is empty, only blank, or unreadable writes nothing for its command from outside the project, and traces no failure", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const outside = path.join(dir, "elsewhere");
    mkdirSync(outside);
    const home = storytreeHome(dir, true);
    const spoilt: [string, (file: string) => void][] = [
      ["empty", (file) => writeFileSync(file, "")],
      ["blank", (file) => writeFileSync(file, " \n")],
      ["unreadable", (file) => { rmSync(file); mkdirSync(file); }],
    ];
    for (const [what, spoil] of spoilt) {
      const session = `remembered-${what}-${project}`;
      const [start, command] = START_FROM_OUTSIDE(folder, outside, session);
      await runHook("claude-code", start, home, [], GUARDED);
      const afterStart = await linesAnywhereFor(session, ["hook-times"]);
      spoil(path.join(home, "session-folders", session));
      const ran = await runHook("claude-code", command, home, [], GUARDED);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, what);
      assert.equal(await linesAnywhereFor(session, ["hook-times"]), afterStart, `${what}: nothing more written anywhere`);
      assert.deepEqual(hookFailures(home, session), [], `${what}: no failure traced`);
    }
    assert.deepEqual((await linesOf(project)).map((line) => [line.session, line.kind]),
      spoilt.map(([what]) => [`remembered-${what}-${project}`, "session-started"]));
  });
});

test("a folder set up for a project that was then deleted writes no lines under its name: not while it is gone, nor into a new project of that name set up since (app setup 3.6)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, true);
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    const storytree = await connect({ url: testServerUrl() });
    try {
      await markedProject(storytree, folder, project, home);
      await storytree.dropProject(project);
      const start = recorded("claude-code", "session-start-startup", folder);
      assert.equal((await runHook("claude-code", start, home)).code, 0);
      assert.deepEqual(await linesOf(project), [], "nothing written while it is gone");
      await (await storytree.openProject(project)).close();
      assert.equal((await runHook("claude-code", start, home)).code, 0);
      assert.deepEqual(await linesOf(project), [], "nothing written into the new project");
    } finally {
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("22.2 it runs on Windows without a Unix shell, and it never prints anything the agent would see, even when storytree cannot be reached", async () => {
  const project = uniqueProjectName();
  const silent = createServer(() => {});
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  try {
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      const home = path.join(dir, "unanswering-home");
      mkdirSync(home);
      const { port } = silent.address() as AddressInfo;
      writeFileSync(path.join(home, "pgdata.owner.json"), JSON.stringify({ pid: process.pid, token: "t", port, startedAt: new Date().toISOString() }));
      for (const harness of ["claude-code", "codex", "a harness it does not know"]) {
        const ran = await runHook(harness, recorded("claude-code", "post-tool-use-bash", folder), home);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, harness);
      }
    });
  } finally {
    silent.close();
  }
});

test("3.5 recorded inputs for starting a subagent, for a storytree tool call inside it and for one by the orchestrator make three lines: the subagent's id, type and task, and who asked for each call, by the call's id, for Claude Code and Codex alike", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    for (const [harness, started] of [
      ["claude-code", "post-tool-use-agent"],
      ["codex", "post-tool-use-spawn-agent"],
    ] as const) {
      for (const name of [started, "pre-tool-use-storytree-subagent", "pre-tool-use-storytree"]) {
        const ran = await runHook(harness, recorded(harness, name, folder), home, [], GUARDED);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, `${harness} ${name}`);
      }
    }
    const claude = { project, session: "cf0453e9-0036-435f-9ea6-2a11f2ea0946", harness: "claude-code", source: "hook", folder, machine: MACHINE } as const;
    const codex = { project, session: "01a0dd1c-74c7-77d1-8248-f5e13dbe46c4", harness: "codex", source: "hook", folder, machine: MACHINE } as const;
    const codexSubagent = "01a0dd1c-afd2-7062-8f09-8152ad44d7ff";
    assert.deepEqual((await linesOf(project)).map(written), [
      { ...claude, kind: "subagent-started", subagent: "a5b107a7efcabea1e", type: "probe-reader", task: "probe read alpha" },
      { ...claude, kind: "tool-requested", tool: "open", call: "toolu_01DAqeuVgkJN85ZEoYpcEjyk", agent: { subagent: "a5b107a7efcabea1e", type: "probe-reader" } },
      { ...claude, kind: "tool-requested", tool: "open", call: "toolu_018cKhhRDozwv48NrNJx8p4z", agent: "orchestrator" },
      {
        ...codex,
        kind: "subagent-started",
        subagent: codexSubagent,
        type: "explorer",
        task: "Call the MCP tool open (on the MCP server storytree) with id decision_2f6c1e0a9b3d, then reply done.",
      },
      { ...codex, kind: "tool-requested", tool: "open", call: "exec-1ec1f51c-a4ca-4717-970e-c9e495cc6693", agent: { subagent: codexSubagent, type: "explorer" } },
      { ...codex, kind: "tool-requested", tool: "open", call: "exec-a6165a7e-7f86-4ca3-a6d6-ae4a68433045", agent: "orchestrator" },
    ]);
  });
});

test("3.55 Claude Code's SubagentStop records the subagent's end under its parent session, by the id its started line carries, so a finished subagent is known to be finished", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    for (const name of ["post-tool-use-agent", "subagent-stop"]) {
      const ran = await runHook("claude-code", recorded("claude-code", name, folder), home, [], GUARDED);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
    }
    const claude = { project, session: "cf0453e9-0036-435f-9ea6-2a11f2ea0946", harness: "claude-code", source: "hook", folder, machine: MACHINE } as const;
    assert.deepEqual((await linesOf(project)).map(written), [
      { ...claude, kind: "subagent-started", subagent: "a5b107a7efcabea1e", type: "probe-reader", task: "probe read alpha" },
      { ...claude, kind: "subagent-ended", subagent: "a5b107a7efcabea1e" },
    ]);
  });
});

test("3.6 where Claude Code's limit on a command is raised (BASH_MAX_TIMEOUT_MS, in the environment its hooks share), the command's started line records it, so the command counts as running until then", () => {
  const input = JSON.parse(recorded("claude-code", "pre-tool-use-bash", "/work/site")) as unknown;
  const before = process.env.BASH_MAX_TIMEOUT_MS;
  try {
    delete process.env.BASH_MAX_TIMEOUT_MS;
    assert.equal((hookLines("claude-code", input)?.lines[0] as { limitMs?: number } | undefined)?.limitMs, undefined, "Claude Code's default limit is the reading's own");
    process.env.BASH_MAX_TIMEOUT_MS = "1800000";
    assert.equal((hookLines("claude-code", input)?.lines[0] as { limitMs?: number } | undefined)?.limitMs, 1_800_000);
  } finally {
    if (before === undefined) delete process.env.BASH_MAX_TIMEOUT_MS;
    else process.env.BASH_MAX_TIMEOUT_MS = before;
  }
});

test("3.6 recorded inputs from before a shell command, after one that failed, and at the end of a turn make three lines: the command started, and finished, under the call's id, and the turn ended; for Codex, which waits for its hooks, the hook hands its line to one in the background", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    for (const name of ["pre-tool-use-bash", "post-tool-use-failure-bash", "stop"]) {
      const ran = await runHook("claude-code", recorded("claude-code", name, folder), home, [], GUARDED);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
    }
    const claude = { project, session: "b4f8eff5-05ab-4ef2-b070-78375e2a5deb", harness: "claude-code", source: "hook", folder, machine: MACHINE } as const;
    const command = "echo probe-start\nexit 3";
    assert.deepEqual((await linesOf(project)).map(written), [
      { ...claude, kind: "command-started", command, call: "toolu_01Kjexd4yP2myMhXEATFdm25" },
      { ...claude, kind: "command-run", command, call: "toolu_01Kjexd4yP2myMhXEATFdm25" },
      { ...claude, kind: "turn-ended", background: 0 },
    ]);

    const powerShell = { ...claude, session: "5d0c1f7e-6a2b-4c55-9f0e-0c9d3b1e7a42" } as const;
    for (const name of ["pre-tool-use-bash", "post-tool-use-failure-bash", "post-tool-use-bash"]) {
      const input = { ...JSON.parse(recorded("claude-code", name, folder)), session_id: powerShell.session, tool_name: "PowerShell" };
      const ran = await runHook("claude-code", JSON.stringify(input), home, [], GUARDED);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, `PowerShell ${name}`);
    }
    assert.deepEqual((await linesOf(project)).filter((line) => line.session === powerShell.session).map(written), [
      { ...powerShell, kind: "command-started", command, call: "toolu_01Kjexd4yP2myMhXEATFdm25" },
      { ...powerShell, kind: "command-run", command, call: "toolu_01Kjexd4yP2myMhXEATFdm25" },
      { ...powerShell, kind: "command-run", command: "echo probe-command", call: "toolu_0198fGg1AbRnVBG34suBFFTy" },
    ]);

    const codex = { project, session: "01a0de40-cd2f-73e1-92c7-8ee8ff58135b", harness: "codex", source: "hook", folder, machine: MACHINE } as const;
    for (const name of ["pre-tool-use-bash", "stop"]) {
      const ran = await runHook("codex", recorded("codex", name, folder), home, ["--background"]);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
      await waitUntil(async () => (await linesOf(project)).filter((line) => line.session === codex.session).length >= (name === "stop" ? 2 : 1), 5_000, `codex's ${name} line from the background`);
    }
    assert.deepEqual((await linesOf(project)).filter((line) => line.session === codex.session).map(written), [
      { ...codex, kind: "command-started", command: "echo probe-start", call: "exec-ba34158e-632e-4dbc-86d0-a2419ae85e68" },
      { ...codex, kind: "turn-ended" },
    ]);
  });
});
