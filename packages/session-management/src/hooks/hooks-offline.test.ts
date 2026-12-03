// Capability 3 · Hooks
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { type NewLine } from "@storytree/library";
import { openActivityLog } from "../activity/index.js";
import { hookFailures, hookFailuresFile } from "./failures.js";
import { queueFolder } from "./queue.js";
import { git, removeTempDir, withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, placeTestServer, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { MACHINE, recorded, type Ran, runHook, storytreeHome, projectFolder, linesOf, linesAnywhereFor, written, closedPort, useHookBuild } from "../testing/hook-world.js";

useHookBuild();

test("3.14 lines a hook writes while storytree cannot be reached wait on this machine; the next hook that reaches it uploads them first, at their own times and in order, exactly once", async () => {
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, false);
      const folder = await projectFolder(dir, project);
      const session = `${project}-queued`;
      const hookRun = async (name: string) => {
        const input = { ...JSON.parse(recorded("claude-code", name, folder)), session_id: session };
        const ran = await runHook("claude-code", JSON.stringify(input), home);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
      };
      await hookRun("session-start-startup");
      await hookRun("post-tool-use-bash");
      assert.equal(await linesAnywhereFor(session), 0, "nothing reaches the log while storytree is stopped");
      const back = new Date();

      placeTestServer(path.join(home, "pgdata"));
      await hookRun("stop");
      await hookRun("stop");
      const lines = await linesOf(project);
      assert.deepEqual(lines.map((line) => line.kind), ["session-started", "command-run", "turn-ended", "turn-ended"], "the waiting lines first, in order, once");
      assert.ok(Date.parse(lines[1]!.at) < back.getTime(), "each at the time its hook wrote it");
      assert.equal(lines[0]!.machine, MACHINE);
    });
  } finally {
    await dropTestProjects([project]);
  }
});

test("3.75 a session-start hook drops another session's queued start from a baked cloud environment, uploads its other waiting line, and records the new session's start", async () => {
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, false);
      const folder = await projectFolder(dir, project);
      const old = `${project}-baked`;
      const current = `${project}-current`;
      const hookRun = async (name: string, session: string) => {
        const input = { ...JSON.parse(recorded("claude-code", name, folder)), session_id: session, transcript_path: `/root/.claude/projects/-home-user-storytree/${session}.jsonl` };
        const ran = await runHook("claude-code", JSON.stringify(input), home);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
      };
      await hookRun("session-start-startup", old);
      await hookRun("post-tool-use-bash", old);
      assert.equal(await linesAnywhereFor(old), 0, "the old session's lines wait while storytree is stopped");

      placeTestServer(path.join(home, "pgdata"));
      await hookRun("session-start-startup", current);
      assert.deepEqual((await linesOf(project)).map((line) => [line.session, line.kind, line.transcript]), [
        [old, "command-run", `/root/.claude/projects/-home-user-storytree/${old}.jsonl`],
        [current, "session-started", `/root/.claude/projects/-home-user-storytree/${current}.jsonl`],
      ]);
    });
  } finally {
    await dropTestProjects([project]);
  }
});

test("3.25 a hook in a checkout not approved for the project its marker names writes nothing to that project's log, queues nothing that is ever uploaded, and the status line shows nothing; the approved checkout's lines still arrive (ADR-0942)", async () => {
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, false);
      const folder = await projectFolder(dir, project);
      const download = path.join(dir, "download");
      mkdirSync(download);
      writeMarker(download, JSON.stringify({ project }));
      const hookRun = async (name: string, from: string, session: string) => {
        const ran = await runHook("claude-code", JSON.stringify({ ...JSON.parse(recorded("claude-code", name, from)), session_id: session }), home);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
      };
      const [mine, theirs] = [`${project}-mine`, `${project}-theirs`];
      await hookRun("session-start-startup", download, theirs);
      await hookRun("session-start-startup", folder, mine);

      placeTestServer(path.join(home, "pgdata"));
      await hookRun("post-tool-use-bash", download, theirs);
      assert.equal(await linesAnywhereFor(theirs), 0, "the unapproved checkout writes nothing, waiting or new");
      const status = await runHook("statusline", JSON.stringify({ hook_event_name: "Status", session_id: theirs, cwd: download, workspace: { current_dir: download } }), home);
      assert.equal(status.stdout, "", "and reads nothing of the project");

      await hookRun("stop", folder, mine);
      assert.deepEqual((await linesOf(project)).map((line) => [line.session, line.kind]), [[mine, "session-started"], [mine, "turn-ended"]], "the approved checkout's waiting line and its own arrive");
      assert.equal(await linesAnywhereFor(theirs), 0, "what the unapproved checkout queued is never uploaded");
      assert.deepEqual(readdirSync(queueFolder(home)).filter((name) => name.endsWith(".jsonl")), [], "nor kept waiting");
    });
  } finally {
    await dropTestProjects([project]);
  }
});

test("3.23 a hook whose writing throws, or that cannot reach storytree, leaves one local trace of why (harness, event, session, tool call, error), still silent and exiting cleanly; a healthy hook leaves none (regression: the laptop's storytree tool calls went unrecorded for seven minutes with no evidence why, 2026-10-06)", async () => {
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project, path.join(dir, "healthy", "storytree-home"));
      const call = (session: string) => JSON.stringify({ ...JSON.parse(recorded("claude-code", "pre-tool-use-storytree", folder)), session_id: session });
      const traced = (home: string, session: string) => hookFailures(home, session).map(({ harness, event, session, toolUseId, stage, error }) => ({ harness, event, session, toolUseId, stage, class: error.class }));
      const silent = (ran: Ran, what: string) => assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, what);

      const healthy = storytreeHome(path.join(dir, "healthy"), true);
      silent(await runHook("claude-code", call(`${project}-healthy`), healthy), "healthy");
      assert.equal((await linesOf(project)).length, 1, "the healthy hook's line is written");
      assert.equal(existsSync(hookFailuresFile(healthy)), false, "a healthy hook leaves no trace");

      const blocked = storytreeHome(path.join(dir, "blocked"), false);
      writeFileSync(queueFolder(blocked), "not a folder");
      silent(await runHook("claude-code", call(`${project}-blocked`), blocked), "blocked");
      assert.deepEqual(traced(blocked, `${project}-blocked`), [
        { harness: "claude-code", event: "PreToolUse", session: `${project}-blocked`, toolUseId: "toolu_018cKhhRDozwv48NrNJx8p4z", stage: "write", class: "Error EEXIST" },
      ]);

      const unreachable = storytreeHome(path.join(dir, "unreachable"), true);
      placeTestServer(path.join(unreachable, "pgdata"), { port: await closedPort() });
      silent(await runHook("claude-code", call(`${project}-unreachable`), unreachable), "unreachable");
      assert.deepEqual(traced(unreachable, `${project}-unreachable`).map(({ stage, session }) => ({ stage, session })), [{ stage: "reach", session: `${project}-unreachable` }]);
      assert.equal(readdirSync(queueFolder(unreachable)).length, 1, "the line waits for the next hook");
      assert.deepEqual(hookFailures(unreachable, "another-session"), [], "another session's trace is its own");
    });
  } finally {
    await dropTestProjects([project]);
  }
});

test("3.13 each hook streams its session's new transcript records, and each subagent's under its parent, into the shared log, secrets scrubbed, from where the last hook left off and never twice (ADR-0749 D3, D4)", async () => {
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project);
      const session = `${project}-streamed`;
      const transcript = path.join(dir, "claude", `${session}.jsonl`);
      mkdirSync(path.join(dir, "claude", session, "subagents"), { recursive: true });
      const key = `sk-${"ant-api03-"}${"x".repeat(40)}`;
      const first = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content: `ANTHROPIC_API_KEY=${key}` }] } });
      const second = JSON.stringify({ type: "assistant", requestId: "r2", message: { model: "claude-opus-5-5", usage: { input_tokens: 5 } } });
      const child = JSON.stringify({ type: "assistant", isSidechain: true, message: { content: "reading" } });
      writeFileSync(transcript, `${first}\n${second.slice(0, 10)}`);
      writeFileSync(path.join(dir, "claude", session, "subagents", "agent-a1b2.jsonl"), `${child}\n`);
      const hookRun = async () => {
        const input = { ...JSON.parse(recorded("claude-code", "post-tool-use-bash", folder)), session_id: session, transcript_path: transcript };
        const ran = await runHook("claude-code", JSON.stringify(input), home);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" });
      };
      await hookRun();
      const scrubbed = first.replace(key, "[scrubbed: API key]");
      assert.equal(await log.transcripts.text(project, session), scrubbed, "only whole records, the key stored as its marker");
      assert.equal(await log.transcripts.text(project, session, "a1b2"), child, "a subagent's transcript is stored under its parent session, by its id");

      writeFileSync(transcript, `${first}\n${second}\n`);
      await hookRun();
      await hookRun();
      assert.equal(await log.transcripts.text(project, session), `${scrubbed}\n${second}`, "the next hook ships only what is new, once");
    });
  } finally {
    await log.close();
    await dropTestProjects([project]);
  }
});

test("3.15 recorded prompt inputs make a prompt line on their session, for Claude Code and Codex alike, and a Claude Code turn that ends with background tasks still running writes its end line with how many (ADR-0754 D5)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    for (const harness of ["claude-code", "codex"] as const) {
      const ran = await runHook(harness, recorded(harness, "user-prompt-submit", folder), home);
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" }, harness);
    }
    const stop = { ...JSON.parse(recorded("claude-code", "stop", folder)), background_tasks: [{ id: "b1", type: "shell" }] };
    await runHook("claude-code", JSON.stringify(stop), home);
    const common = { project, source: "hook", folder, machine: MACHINE } as const;
    assert.deepEqual((await linesOf(project)).map(written), [
      { ...common, session: "f0451558-ef9c-4014-b2cd-1edeb2de7682", harness: "claude-code", kind: "prompt-submitted" },
      { ...common, session: "01a0de50-e5be-7731-8e02-d411fd8845fe", harness: "codex", kind: "prompt-submitted" },
      { ...common, session: "b4f8eff5-05ab-4ef2-b070-78375e2a5deb", harness: "claude-code", kind: "turn-ended", background: 1 },
    ]);
  });
});

test("3.54 a Claude Code turn that ends in print mode (`claude -p`) says its process ends with it; an interactive session's, or an SDK host's that may run more turns, does not", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    const stop = JSON.parse(recorded("claude-code", "stop", folder));
    for (const entrypoint of ["sdk-cli", "cli", "sdk-ts"]) {
      const ran = await runHook("claude-code", JSON.stringify({ ...stop, session_id: entrypoint }), home, [], { CLAUDE_CODE_ENTRYPOINT: entrypoint });
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" }, entrypoint);
    }
    assert.deepEqual((await linesOf(project)).map((line) => ({ session: line.session, kind: line.kind, exits: (line as { exits?: boolean }).exits })), [
      { session: "sdk-cli", kind: "turn-ended", exits: true },
      { session: "cli", kind: "turn-ended", exits: undefined },
      { session: "sdk-ts", kind: "turn-ended", exits: undefined },
    ]);
  });
});

test("3.16 every line a hook writes records the git branch its folder is on, beside the folder; a folder on no branch records none (ADR-0754 D4)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "ignore" });
    git("init", "-q", "-b", "claude/fix-login");
    for (const name of ["session-start-startup", "post-tool-use-bash"]) await runHook("claude-code", recorded("claude-code", name, folder), home);
    await removeTempDir(path.join(folder, ".git"));
    await runHook("claude-code", recorded("claude-code", "session-end", folder), home);
    assert.deepEqual((await linesOf(project)).filter((line) => line.kind !== "branch-state").map((line) => [line.kind, line.branch]), [
      ["session-started", "claude/fix-login"],
      ["command-run", "claude/fix-login"],
      ["session-ended", undefined],
    ]);
  });
});

test("4.22 a hook run from a subfolder of a worktree records the worktree's root as its folder, so a session lists each worktree once (regression, 2026-10-02: package subfolders listed as worktrees)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    execFileSync("git", ["init", "-q", "-b", "claude/fix-login"], { cwd: folder, stdio: "ignore" });
    const inPackage = path.join(folder, "packages", "forest");
    mkdirSync(inPackage, { recursive: true });
    const ran = [
      await runHook("claude-code", recorded("claude-code", "session-start-startup", folder), home),
      await runHook("claude-code", recorded("claude-code", "post-tool-use-bash", inPackage), home),
    ];
    const waiting = (existsSync(queueFolder(home)) ? readdirSync(queueFolder(home), { withFileTypes: true }) : []).filter((entry) => entry.name.endsWith(".jsonl"))
      .flatMap((entry) => readFileSync(path.join(queueFolder(home), entry.name), "utf8").trim().split("\n").map((text) => (JSON.parse(text) as { line: NewLine }).line));
    assert.deepEqual([...(await linesOf(project)), ...waiting].filter((line) => line.kind !== "branch-state").map((line) => [line.kind, line.folder]).sort(), [
      ["command-run", folder],
      ["session-started", folder],
    ], `the hooks took ${ran.map(({ ms }) => `${Math.round(ms)} ms`).join(" and ")}; ${existsSync(hookFailuresFile(home)) ? readFileSync(hookFailuresFile(home), "utf8") : "no hook failures traced"}`);
  });
});

test("4.33 a hook run from a subfolder of a project with no git repository records the folder holding the project's marker, so the sessions list shows the project once (regression, 2026-10-11: each subfolder listed as its own folder)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    const inPackage = path.join(folder, "packages", "x");
    mkdirSync(inPackage, { recursive: true });
    const ran = await runHook("claude-code", recorded("claude-code", "post-tool-use-bash", inPackage), home);
    const waiting = (existsSync(queueFolder(home)) ? readdirSync(queueFolder(home), { withFileTypes: true }) : []).filter((entry) => entry.name.endsWith(".jsonl"))
      .flatMap((entry) => readFileSync(path.join(queueFolder(home), entry.name), "utf8").trim().split("\n").map((text) => (JSON.parse(text) as { line: NewLine }).line));
    assert.deepEqual([...(await linesOf(project)), ...waiting].filter((line) => line.kind !== "branch-state").map((line) => [line.kind, line.folder]), [["command-run", folder]],
      `the hook took ${Math.round(ran.ms)} ms; ${existsSync(hookFailuresFile(home)) ? readFileSync(hookFailuresFile(home), "utf8") : "no hook failures traced"}`);
  });
});
