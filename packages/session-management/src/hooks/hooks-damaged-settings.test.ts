import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { connect } from "@storytree/library";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { ACTIVITY_DATABASE, openActivityLog } from "../activity/index.js";
import { claim } from "../claims/index.js";
import { projectFolder, recorded, runHook, storytreeHome, useHookBuild } from "../testing/hook-world.js";
import { EDIT_GATE } from "./edit-gate.js";
import { hookFailures } from "./failures.js";
import { SHELL_GUARD } from "./shell-guard.js";

useHookBuild();

test("3.89 · with a settings file holding a damaged value of any entry but library, the hook before a file-edit tool refuses an edit to a capability another session holds, with the refusal a sound file gives, and records one hook failure naming the file; with idle-after reading 1s there it still refuses one held by a session quiet for 20 minutes and lets through one held by a session quiet for 31 minutes", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const form = (await library.addCapability({ title: "1 · Email form", story: story.id })).id;
      const reset = (await library.addCapability({ title: "2 · Password reset", story: story.id })).id;
      const signIn = (await library.addCapability({ title: "3 · Sign-in", story: story.id })).id;
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const activity = await storytree.ownDatabase(ACTIVITY_DATABASE);
      const held = async (session: string, capability: string) => {
        const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: `held ${session}`, objective: "held", body: "held", capabilities: [capability] })).id;
        assert.equal((await claim({ log, library, project, session, harness: "codex" }, increment, "driving")).ok, true);
      };
      const heldAndQuiet = async (session: string, capability: string, minutes: number) => {
        await held(session, capability);
        await activity.query("UPDATE activity SET at = at - $3 * interval '1 minute' WHERE project = $1 AND session = $2", [project, session, minutes]);
      };
      const src = path.join(folder, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(src, "form.ts"), "/**\n * Capability 1 · Email form\n */\n");
      writeFileSync(path.join(src, "reset.ts"), "/**\n * Capability 2 · Password reset\n */\n");
      writeFileSync(path.join(src, "sign-in.ts"), "/**\n * Capability 3 · Sign-in\n */\n");
      await held("holder", form);
      const settings = path.join(home, "settings.json");
      const edit = async (session: string, file: string) => {
        const input = JSON.stringify({ session_id: session, cwd: folder, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: path.join(src, file), old_string: "Capability", new_string: "Capability" } });
        const ran = await runHook("claude-code", input, home, [EDIT_GATE], { STORYTREE_TEST_GUARD_MS: "60000" });
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } });
      };

      const sound = await edit("sound", "form.ts");
      assert.equal(sound?.hookSpecificOutput?.permissionDecision, "deny");
      assert.match(sound?.hookSpecificOutput?.permissionDecisionReason ?? "", /refused before it happened.*"1 · Email form".*Codex session holder holds it/);

      const entries = [
        "surfaces", "experiment", "modules-off", "parts-off", "factory", "factory-switched", "stand-ins", "stand-ins-switched", "stand-ins-history", "setup-approvals",
        "services-on", "system-off", "system-on", "context-guidance", "idle-after", "leave-after", "health-memory", "health-load", "health-disk", "no-such-setting",
      ];
      const wrong: string[] = [];
      for (const entry of entries) {
        writeFileSync(settings, JSON.stringify({ "idle-after": "1s", [entry]: "lots" }));
        const answer = await edit(`damaged-${entry}`, "form.ts");
        if (!isDeepStrictEqual(answer, sound)) wrong.push(`${entry}: not refused as with a sound file, answered ${JSON.stringify(answer)}`);
        const failures = hookFailures(home, `damaged-${entry}`).map(({ error }) => error.message);
        if (failures.length !== 1 || !failures[0]!.includes(settings)) wrong.push(`${entry}: recorded ${JSON.stringify(failures)}`);
      }
      assert.deepEqual(wrong, []);
      writeFileSync(settings, JSON.stringify({ "idle-after": "1s", factory: "lots" }));
      await heldAndQuiet("twenty", reset, 20);
      const within = await edit("within", "reset.ts");
      assert.match(within?.hookSpecificOutput?.permissionDecisionReason ?? "", /refused before it happened.*"2 · Password reset".*Codex session twenty holds it/, "a holder quiet within the default 30 minutes still holds");
      await heldAndQuiet("thirty-one", signIn, 31);
      assert.equal(await edit("past", "sign-in.ts"), undefined, "a holder quiet past the default 30 minutes holds nothing");
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.90 · when the settings file is not valid JSON, or its library entry cannot be read, the hook before a file-edit tool, for Claude Code and Codex, makes no decision on the edit and tells the agent its claims were not checked, naming the file and what is wrong, and records one hook failure; for Cursor it says nothing and records the failure; outside a storytree project it says nothing", async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const outside = path.join(dir, "elsewhere");
    mkdirSync(outside, { recursive: true });
    try {
      const settings = path.join(home, "settings.json");
      const edits = {
        "claude-code": (cwd: string) => ({ tool_name: "Write", tool_input: { file_path: path.join(cwd, "notes.ts"), content: "export {};\n" } }),
        codex: () => ({ tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Add File: notes.ts\n+export {};\n*** End Patch\n" } }),
      };
      const damages = [
        { named: "not-json", text: '{"library":', wrong: "Unexpected end of JSON input" },
        { named: "library-entry", text: '{"library":7}', wrong: "library is `local`, or `postgres <address>`" },
      ];
      for (const { named, text, wrong } of damages) {
        writeFileSync(settings, text);
        for (const harness of ["claude-code", "codex"] as const) {
          const session = `${named}-${harness}`;
          const edit = async (cwd: string) => {
            const ran = await runHook(harness, JSON.stringify({ session_id: session, cwd, hook_event_name: "PreToolUse", ...edits[harness](cwd) }), home, [EDIT_GATE], { STORYTREE_TEST_GUARD_MS: "60000" });
            assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
            return ran.stdout;
          };

          assert.equal(await edit(outside), "", `${session}: outside a project`);
          const before = hookFailures(home, session).length;
          const said = await edit(folder);
          assert.notEqual(said, "", `${session}: the agent is told nothing`);
          const answer = JSON.parse(said) as { hookSpecificOutput?: { additionalContext?: string } };
          const { additionalContext = "", ...rest } = answer.hookSpecificOutput ?? {};
          assert.deepEqual({ ...answer, hookSpecificOutput: rest }, { hookSpecificOutput: { hookEventName: "PreToolUse" } }, `${session}: no decision on the edit`);
          assert.match(additionalContext, /claims? (were|was) not checked/i, session);
          assert.ok(additionalContext.includes(settings), `${session} names the file: ${additionalContext}`);
          assert.ok(additionalContext.includes(wrong), `${session} says what is wrong: ${additionalContext}`);
          const failures = hookFailures(home, session).slice(before).map(({ error }) => error.message);
          assert.equal(failures.length, 1, `${session}: ${failures.join("\n")}`);
          assert.ok(failures[0]!.includes(settings), failures[0]);
        }
        const session = `${named}-cursor`;
        const input = JSON.stringify({ session_id: session, cwd: folder, hook_event_name: "preToolUse", tool_name: "Write", tool_input: { file_path: path.join(folder, "notes.ts"), content: "export {};\n" } });
        const ran = await runHook("cursor", input, home, [EDIT_GATE], { STORYTREE_TEST_GUARD_MS: "60000" });
        assert.deepEqual({ code: ran.code, stderr: ran.stderr, stdout: ran.stdout }, { code: 0, stderr: "", stdout: "" }, session);
        const failures = hookFailures(home, session).map(({ error }) => error.message);
        assert.equal(failures.length, 1, `${session}: ${failures.join("\n")}`);
        assert.ok(failures[0]!.includes(settings), failures[0]);
      }
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("3.36 · with a settings file whose factory entry is damaged, so the factory setting cannot be read, the check after a shell command still tells of a changed file in a capability another live session holds", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const src = path.join(folder, "packages", "visitor-can-sign-up", "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "form.ts"), "/**\n * Capability 1 · Email form\n */\n");
    git(folder, "init", "-q");
    git(folder, "add", ".");
    git(folder, "commit", "-q", "-m", "site");
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const form = (await library.addCapability({ title: "1 · Email form", story: story.id })).id;
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const held = (await workRecords(library).addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      assert.equal((await claim({ log, library, project, session: "holder", harness: "codex" }, held, "driving the email form")).ok, true);
      writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory: 7 }));
      const run = async (name: string, flags: readonly string[]) => {
        const input = JSON.stringify({ ...JSON.parse(recorded("claude-code", name, folder)) as object, session_id: "shell" });
        const ran = await runHook("claude-code", input, home, flags, { STORYTREE_TEST_GUARD_MS: "60000" });
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout;
      };

      await run("session-start-startup", []);
      writeFileSync(path.join(src, "form.ts"), "/**\n * Capability 1 · Email form\n */\nexport {};\n");
      const after = await run("post-tool-use-bash", [SHELL_GUARD]);
      assert.match(after, /form\.ts.*1 · Email form.*session holder holds it/, `nothing told of the held file; recorded failures: ${JSON.stringify(hookFailures(home, "shell"))}`);
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});
