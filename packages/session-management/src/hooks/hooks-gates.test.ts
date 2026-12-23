import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { connect } from "@storytree/library";
import { ACTIVITY_DATABASE, openActivityLog } from "../activity/index.js";
import { machineOf, recordImport } from "@storytree/project-and-caller";
import { claim } from "../claims/index.js";
import { EDIT_GATE } from "./edit-gate.js";
import { SHELL_GUARD } from "./shell-guard.js";
import { hookFailures, type HookFailure } from "./failures.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { recorded, type Ran, runHook, storytreeHome, projectFolder, linesOf, addedContext, prompted, useHookBuild } from "../testing/hook-world.js";
import { inNestedFactory } from "./testing/nested-factory.js";

useHookBuild();

test("3.26 the hook before a file-edit tool, run as setup registers it, refuses a Claude Code edit and a Codex patch to a capability another live session holds, with the reason the agent reads, and says nothing for a file that declares no capability (ADR-0949 D3)", async () => {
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
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const increment = (await library.addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      assert.equal((await claim({ log, library, project, session: "holder", harness: "codex" }, increment, "driving the email form")).ok, true);
      const src = path.join(folder, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(src, "form.ts"), "/**\n * Capability 1 · Email form\n */\n");
      writeFileSync(path.join(src, "notes.ts"), "export const notes = 1;\n");
      const before = (tool: string, toolInput: Record<string, unknown>) => JSON.stringify({ session_id: "editor", cwd: folder, hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput });
      const refusalIn = (ran: Ran) => {
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string }; decision?: string });
      };
      const guarded = { STORYTREE_TEST_GUARD_MS: "60000" };

      const edited = refusalIn(await runHook("claude-code", before("Edit", { file_path: path.join(src, "form.ts"), old_string: "1", new_string: "2" }), home, [EDIT_GATE], guarded));
      assert.equal(edited?.hookSpecificOutput?.permissionDecision, "deny");
      assert.match(edited?.hookSpecificOutput?.permissionDecisionReason ?? "", /refused before it happened.*"1 · Email form".*Codex session holder holds it/);
      const patch = "*** Begin Patch\n*** Add File: packages/visitor-can-sign-up/src/more.ts\n+/**\n+ * Capability 1 · Email form\n+ */\n*** End Patch\n";
      assert.equal(refusalIn(await runHook("codex", before("apply_patch", { command: patch }), home, [EDIT_GATE], guarded))?.decision, "block", "an added file is read from the patch");
      assert.equal(refusalIn(await runHook("claude-code", before("Write", { file_path: path.join(src, "notes.ts"), content: "export const notes = 2;\n" }), home, [EDIT_GATE], guarded)), undefined);
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.26 the hook before a file-edit tool refuses a Claude Code edit to a capability.json only for a capability held by an entry the edit changes, old or new value, never for one held only by an entry it leaves as it was", async () => {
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
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const held = async (session: string, capability: string) => {
        const increment = (await library.addIncrement({ arc: arc.id, title: `held ${session}`, objective: "held", body: "held", capabilities: [capability] })).id;
        assert.equal((await claim({ log, library, project, session, harness: "codex" }, increment, "driving")).ok, true);
      };
      const src = path.join(folder, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      const json = path.join(src, "capability.json");
      const declared = '{"exceptions":{"form.ts":"1 · Email form","reset.ts":"2 · Password reset"}}';
      writeFileSync(json, declared);
      const edit = async (oldString: string, newString: string) => {
        const ran = await runHook("claude-code", JSON.stringify({ session_id: "editor", cwd: folder, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: json, old_string: oldString, new_string: newString } }), home, [EDIT_GATE], { STORYTREE_TEST_GUARD_MS: "60000" });
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } });
      };

      await held("holds-reset", reset);
      assert.equal(await edit('"form.ts":"1 · Email form"', '"form.ts":"3 · Sign-in"'), undefined, "the reset capability is named only by an entry the edit leaves as it was");

      await held("holds-sign-in", signIn);
      const refused = await edit('"form.ts":"1 · Email form"', '"form.ts":"3 · Sign-in"');
      assert.equal(refused?.hookSpecificOutput?.permissionDecision, "deny");
      assert.match(refused?.hookSpecificOutput?.permissionDecisionReason ?? "", /refused before it happened.*"3 · Sign-in".*Codex session holds-sign-in holds it/);

      await held("holds-form", form);
      const oldValue = await edit('"form.ts":"1 · Email form"', '"form.ts":"3 · Sign-in"');
      const said = oldValue?.hookSpecificOutput?.permissionDecisionReason ?? "";
      assert.match(said, /"1 · Email form".*session holds-form/, "the value the edit replaced is held too");
      assert.match(said, /"3 · Sign-in".*session holds-sign-in/);
      assert.doesNotMatch(said, /holds-reset/, "the unchanged entry's capability is not named");
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.26 the hook before a file-edit tool places a Claude Code capability.json edit by the text the edit leaves: a MultiEdit's replacements apply in order, replace_all changes every match, and an old_string matching nothing changes no entry", async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
      for (const title of ["1 · Email form", "3 · Email list", "11 · Reports"]) await capability(title);
      const [exportsId, mail, signIn] = [await capability("13 · Reports"), await capability("4 · Mail"), await capability("5 · Sign-in")];
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const held = async (session: string, held: string) => {
        const increment = (await library.addIncrement({ arc: arc.id, title: `held ${session}`, objective: "held", body: "held", capabilities: [held] })).id;
        assert.equal((await claim({ log, library, project, session, harness: "codex" }, increment, "driving")).ok, true);
      };
      const src = path.join(folder, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      const json = path.join(src, "capability.json");
      const run = async (tool: string, toolInput: Record<string, unknown>, declared: string) => {
        writeFileSync(json, declared);
        const ran = await runHook("claude-code", JSON.stringify({ session_id: "editor", cwd: folder, hook_event_name: "PreToolUse", tool_name: tool, tool_input: { file_path: json, ...toolInput } }), home, [EDIT_GATE], { STORYTREE_TEST_GUARD_MS: "60000" });
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } });
      };
      const said = (answer: Awaited<ReturnType<typeof run>>) => answer?.hookSpecificOutput?.permissionDecisionReason ?? "";
      const single = '{"exceptions":{"form.ts":"1 · Email form"}}';

      await held("holds-mail", mail);
      assert.equal(await run("Edit", { old_string: '"other.ts":"1 · Email form"', new_string: '"other.ts":"4 · Mail"' }, single), undefined, "an old_string matching nothing changes no entry");

      await held("holds-sign-in", signIn);
      const chained = await run("MultiEdit", { edits: [{ old_string: '"form.ts":"1 · Email form"', new_string: '"form.ts":"5 · Sign-in"' }, { old_string: '"form.ts":"5 · Sign-in"', new_string: '"form.ts":"4 · Mail"' }] }, single);
      assert.equal(chained?.hookSpecificOutput?.permissionDecision, "deny", "the second replacement applies to the first one's result");
      assert.match(said(chained), /"4 · Mail".*session holds-mail holds it/);
      assert.doesNotMatch(said(chained), /Sign-in|holds-sign-in/, "the value the first replacement set and the second replaced is no owner");

      await held("holds-reports", exportsId);
      const both = '{"exceptions":{"form.ts":"1 · Email form","report.ts":"11 · Reports"}}';
      assert.equal(await run("Edit", { old_string: "1 · ", new_string: "3 · " }, both), undefined, "without replace_all only the first match changes");
      const all = await run("Edit", { old_string: "1 · ", new_string: "3 · ", replace_all: true }, both);
      assert.equal(all?.hookSpecificOutput?.permissionDecision, "deny", "with replace_all every match changes");
      assert.match(said(all), /"13 · Reports".*session holds-reports holds it/);
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.89 · with a settings file holding an entry that cannot be read, the hook before a file-edit tool refuses an edit to a capability held by a session quiet for 29 minutes, with the refusal a sound file gives, lets through one held by a session quiet for 31 minutes though idle-after reads 1s there, and records one hook failure naming the file", async () => {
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
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const activity = await storytree.ownDatabase(ACTIVITY_DATABASE);
      const heldAndQuiet = async (session: string, capability: string, minutes: number) => {
        const increment = (await library.addIncrement({ arc: arc.id, title: `held ${session}`, objective: "held", body: "held", capabilities: [capability] })).id;
        assert.equal((await claim({ log, library, project, session, harness: "codex" }, increment, "driving")).ok, true);
        await activity.query("UPDATE activity SET at = at - $3 * interval '1 minute' WHERE project = $1 AND session = $2", [project, session, minutes]);
      };
      const src = path.join(folder, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(src, "form.ts"), "/**\n * Capability 1 · Email form\n */\n");
      writeFileSync(path.join(src, "reset.ts"), "/**\n * Capability 2 · Password reset\n */\n");
      await heldAndQuiet("holder", form, 29);
      await heldAndQuiet("quiet", reset, 31);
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

      writeFileSync(settings, JSON.stringify({ "idle-after": "1s", factory: 7 }));
      const damaged = await edit("damaged", "form.ts");
      assert.deepEqual(damaged, sound, `the refusal of a sound file; recorded failures: ${JSON.stringify(hookFailures(home, "damaged"))}`);
      const failures = hookFailures(home, "damaged").map(({ error }) => error.message);
      assert.equal(failures.length, 1, failures.join("\n"));
      assert.ok(failures[0]!.includes(settings), failures[0]);
      assert.equal(await edit("later", "reset.ts"), undefined, "a holder quiet past the default 30 minutes holds nothing");
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.90 · when the settings file is not valid JSON, or its library entry cannot be read, the hook before a file-edit tool, for Claude Code and Codex, makes no decision on the edit and tells the agent its claims were not checked, naming the file and what is wrong, and records one hook failure; outside a storytree project it says nothing", async () => {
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
      }
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("3.34 after Claude Code runs an edit to imported code that the gate had it ask the user about, the hook after the edit records the user's yes, so the increment's next edit there is not asked again; a harness that cannot ask is refused, naming the command the user types at their own terminal (ADR-1015, contract 5.41)", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const viewer = path.join(dir, "viewer");
    mkdirSync(path.join(viewer, "app", "stats"), { recursive: true });
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const machine = machineOf(home);
      await recordImport(storytree, { project, machine: machine.id, machineName: machine.name, folder: viewer, repository: "https://github.com/someone/viewer.git" });
      const library = await storytree.openProject(project);
      const { added: [mapped] } = await library.mapStories("https://github.com/someone/viewer.git", [{ package: ".", title: "viewer", folders: ["."] }]);
      const stats = (await library.addCapability({ title: "Stats page", story: mapped!.id, covers: ["app/stats"] })).id;
      const arc = await library.createArc({ title: "Stats", intent: "A stats page", endState: "Stats shown", stories: [mapped!.id] });
      const increment = (await library.addIncrement({ arc: arc.id, title: "stats page", objective: "stats page", body: "stats page", capabilities: [stats] })).id;
      assert.equal((await claim({ log, library, project, session: "editor", harness: "claude-code" }, increment, "the stats page")).ok, true);
      const write = (event: string, file: string) => JSON.stringify({ session_id: "editor", cwd: folder, hook_event_name: event, tool_name: "Write", tool_input: { file_path: path.join(viewer, "app", "stats", file), content: "export {};\n" } });
      const patch = JSON.stringify({ session_id: "editor", cwd: folder, hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n*** Add File: ${path.join(viewer, "app", "stats", "more.tsx")}\n+export {};\n*** End Patch\n` } });
      const answer = (ran: Ran) => (ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { decision?: string; reason?: string; hookSpecificOutput?: { permissionDecision?: string } }));

      const guarded = { STORYTREE_TEST_GUARD_MS: "60000" };
      assert.equal(answer(await runHook("claude-code", write("PreToolUse", "page.tsx"), home, [EDIT_GATE], guarded))?.hookSpecificOutput?.permissionDecision, "ask");
      const refused = answer(await runHook("codex", patch, home, [EDIT_GATE], guarded));
      assert.equal(refused?.decision, "block", "a harness that cannot ask is refused");
      assert.ok(refused?.reason?.includes(`storytree workspace allow ${increment}`), "naming the command the user types to say yes");
      assert.equal(answer(await runHook("claude-code", write("PreToolUse", "chart.tsx"), home, [EDIT_GATE], guarded))?.hookSpecificOutput?.permissionDecision, "ask", "asking alone records no yes");
      const seamed = { ...guarded, STORYTREE_TEST_CODE: "\\.(py|ts|tsx)$" };
      assert.equal(answer(await runHook("claude-code", write("PreToolUse", "README.md"), home, [EDIT_GATE], seamed)), undefined, "given the code seam, a README under the listed capability is not asked");
      await runHook("claude-code", write("PostToolUse", "README.md"), home, [], seamed);
      assert.deepEqual(await log.lines(project, { kinds: ["user-allowed"] }), [], "so the hook after it records no yes the user never gave");
      await runHook("claude-code", write("PostToolUse", "page.tsx"), home, [], guarded);
      assert.equal(answer(await runHook("claude-code", write("PreToolUse", "chart.tsx"), home, [EDIT_GATE], guarded)), undefined, "the increment's next edit goes through unasked");
      assert.equal(answer(await runHook("codex", patch, home, [EDIT_GATE], guarded)), undefined, "the yes is on the increment, whichever harness edits for it");
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.37 a user who replies with the allow command on its own line of their own message says yes in the conversation: the prompt hook records it on the increment for that session and tells the agent, so its next edit to imported code goes through; the command only mentioned in a sentence records nothing, and a harness that cannot ask names replying with it (ADR-1015, contract 5.42)", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const viewer = path.join(dir, "viewer");
    mkdirSync(path.join(viewer, "app", "stats"), { recursive: true });
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const machine = machineOf(home);
      await recordImport(storytree, { project, machine: machine.id, machineName: machine.name, folder: viewer, repository: "https://github.com/someone/viewer.git" });
      const library = await storytree.openProject(project);
      const { added: [mapped] } = await library.mapStories("https://github.com/someone/viewer.git", [{ package: ".", title: "viewer", folders: ["."] }]);
      const stats = (await library.addCapability({ title: "Stats page", story: mapped!.id, covers: ["app/stats"] })).id;
      const arc = await library.createArc({ title: "Stats", intent: "A stats page", endState: "Stats shown", stories: [mapped!.id] });
      const increment = (await library.addIncrement({ arc: arc.id, title: "stats page", objective: "stats page", body: "stats page", capabilities: [stats] })).id;
      assert.equal((await claim({ log, library, project, session: "editor", harness: "codex" }, increment, "the stats page")).ok, true);
      const patch = JSON.stringify({ session_id: "editor", cwd: folder, hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n*** Add File: ${path.join(viewer, "app", "stats", "more.tsx")}\n+export {};\n*** End Patch\n` } });
      const gate = async () => {
        const ran = await runHook("codex", patch, home, [EDIT_GATE], { STORYTREE_TEST_GUARD_MS: "60000" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { decision?: string; reason?: string });
      };

      const refused = await gate();
      assert.equal(refused?.decision, "block");
      assert.match(refused?.reason ?? "", new RegExp(`own message.*storytree workspace allow ${increment}|storytree workspace allow ${increment}.*own message`, "s"), "the refusal names replying with the command");

      const mentioned = await runHook("codex", prompted("codex", folder, `What does storytree workspace allow ${increment} do?`, "editor"), home, [], { STORYTREE_TEST_GUARD_MS: "60000" });
      assert.equal(addedContext(mentioned)?.includes(increment) ?? false, false, "a sentence that mentions the command says nothing of a yes");
      assert.equal((await gate())?.decision, "block", "and records none");

      const said = await runHook("codex", prompted("codex", folder, `yes, change it\n  pnpm storytree workspace allow ${increment}  \n`, "editor"), home, [], { STORYTREE_TEST_GUARD_MS: "60000" });
      assert.deepEqual({ code: said.code, stderr: said.stderr }, { code: 0, stderr: "" });
      assert.ok(addedContext(said)?.includes(increment), "the agent is told the user's yes is recorded");
      assert.equal(await gate(), undefined, "the session's next edit there goes through");
      const yes = (await log.lines(project, { kinds: ["user-allowed"] })).map((line) => line.kind === "user-allowed" && [line.session, line.source, line.how, line.increment]);
      assert.deepEqual(yes, [["editor", "hook", "said", increment]]);
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.35 a shell command that changes or deletes files in an imported folder without the user's yes is told to the agent at once, by the hook after it that the harness waits for (Claude Code, also after a failed command, and Codex), and recorded as an edit there; a command that changes nothing there, or only what the user's yes covers, says nothing; past the guard's time, a slow machine's, every change there is told (ADR-1015)", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const viewer = path.join(dir, "viewer");
    mkdirSync(path.join(viewer, "app", "stats"), { recursive: true });
    writeFileSync(path.join(viewer, "app", "page.tsx"), "export default 1;\n");
    writeFileSync(path.join(viewer, "README.md"), "# viewer\n");
    git(viewer, "init", "-q");
    git(viewer, "add", ".");
    git(viewer, "commit", "-q", "-m", "viewer");
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const machine = machineOf(home);
      await recordImport(storytree, { project, machine: machine.id, machineName: machine.name, folder: viewer, repository: "https://github.com/someone/viewer.git" });
      const library = await storytree.openProject(project);
      const { added: [mapped] } = await library.mapStories("https://github.com/someone/viewer.git", [{ package: ".", title: "viewer", folders: ["."] }]);
      const stats = (await library.addCapability({ title: "Stats page", story: mapped!.id, covers: ["app/stats"] })).id;
      const arc = await library.createArc({ title: "Stats", intent: "A stats page", endState: "Stats shown", stories: [mapped!.id] });
      const increment = (await library.addIncrement({ arc: arc.id, title: "stats page", objective: "stats page", body: "stats page", capabilities: [stats] })).id;
      assert.equal((await claim({ log, library, project, session: "shell", harness: "claude-code" }, increment, "the stats page")).ok, true);
      const as = (harness: "claude-code" | "codex", name: string) => JSON.stringify({ ...JSON.parse(recorded(harness, name, folder)) as object, session_id: "shell" });
      const told = (ran: Ran) => {
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } }).hookSpecificOutput;
      };
      const guarded = { STORYTREE_TEST_GUARD_MS: "60000" };
      const guard = (harness: "claude-code" | "codex", name: string, guardMs = 60000) => runHook(harness, as(harness, name), home, [SHELL_GUARD], { STORYTREE_TEST_GUARD_MS: String(guardMs) });

      const gaveUp = (stages: readonly HookFailure["stage"][]) => hookFailures(home, "shell").filter(({ stage }) => stages.includes(stage)).length;
      const whole = async (step: () => Promise<Ran>, stages: readonly HookFailure["stage"][] = ["observe", "write", "hook"], run = 1): Promise<Ran> => { const before = gaveUp(stages); const ran = await step(); return gaveUp(stages) > before && run < 5 ? whole(step, stages, run + 1) : ran; };
      let tries = 0;

      await whole(() => runHook("claude-code", as("claude-code", "session-start-startup"), home, [], guarded));
      assert.equal(told(await whole(() => guard("claude-code", "post-tool-use-bash"), ["observe"])), undefined, "nothing changed there");

      const after = told(await whole(async () => {
        writeFileSync(path.join(viewer, "app", "page.tsx"), `export default ${(tries += 1) + 1};\n`);
        rmSync(path.join(viewer, "README.md"), { force: true });
        return guard("claude-code", "post-tool-use-failure-bash");
      }));
      assert.equal(after?.hookEventName, "PostToolUseFailure");
      assert.match(after?.additionalContext ?? "", /README\.md.*app\/page\.tsx/s);
      assert.ok(after?.additionalContext?.includes(viewer), "naming the imported folder");
      assert.match(after?.additionalContext ?? "", /ask the user/, "and asking the user, never restoring on its own: they may have changed it themselves");
      assert.equal(told(await whole(() => guard("claude-code", "post-tool-use-bash"), ["observe"])), undefined, "told once");
      await whole(() => runHook("claude-code", as("claude-code", "user-prompt-submit"), home, [], guarded));
      const edits = (await linesOf(project)).filter((line) => line.kind === "file-edited" && line.folder === viewer);
      assert.deepEqual(edits.map((line) => line.kind === "file-edited" && line.files), [["README.md", "app/page.tsx"]], "recorded where the user sees it");

      const write = JSON.stringify({ session_id: "shell", cwd: folder, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: path.join(viewer, "app", "stats", "page.tsx"), content: "export {};\n" } });
      writeFileSync(path.join(viewer, "app", "stats", "page.tsx"), "export {};\n");
      const yeses = async () => (await log.lines(project, { kinds: ["user-allowed"] })).length;
      await runHook("claude-code", write, home, [], { STORYTREE_TEST_GUARD_MS: "1" });
      assert.equal(await yeses(), 0, "unrecorded in time, no yes");
      await whole(() => runHook("claude-code", write, home, [], guarded));
      assert.equal(await yeses(), 1, "the yes is recorded");
      assert.equal(told(await whole(async () => {
        writeFileSync(path.join(viewer, "app", "stats", "chart.tsx"), `export const tries = ${tries += 1};\n`);
        return guard("claude-code", "post-tool-use-bash");
      })), undefined, "what the yes covers");
      writeFileSync(path.join(viewer, "app", "stats", "table.tsx"), "export {};\n");
      assert.match(told(await whole(() => guard("claude-code", "post-tool-use-bash", 1), ["observe"]))?.additionalContext ?? "", /table\.tsx/, "unjudged in time, even what the yes covers is told");

      const codex = told(await whole(async () => {
        writeFileSync(path.join(viewer, "package.json"), `{"tries":${tries += 1}}\n`);
        return guard("codex", "post-tool-use-bash");
      }));
      assert.equal(codex?.hookEventName, "PostToolUse");
      assert.match(codex?.additionalContext ?? "", /package\.json/);
      assert.doesNotMatch(codex?.additionalContext ?? "", /chart\.tsx/);
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.35 given the code seam, a shell command whose changes in an imported folder are only files in no language the code survey knows (README.md, package.json) says nothing, and one changing code there too tells only its code files; every change is still recorded as an edit there (ADR-1392)", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const viewer = path.join(dir, "viewer");
    mkdirSync(path.join(viewer, "app"), { recursive: true });
    mkdirSync(path.join(viewer, "docs"), { recursive: true });
    writeFileSync(path.join(viewer, "app", "page.tsx"), "export default 1;\n");
    writeFileSync(path.join(viewer, "README.md"), "# viewer\n");
    git(viewer, "init", "-q");
    git(viewer, "add", ".");
    git(viewer, "commit", "-q", "-m", "viewer");
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const machine = machineOf(home);
      await recordImport(storytree, { project, machine: machine.id, machineName: machine.name, folder: viewer, repository: "https://github.com/someone/viewer.git" });
      const library = await storytree.openProject(project);
      const { added: [mapped] } = await library.mapStories("https://github.com/someone/viewer.git", [{ package: ".", title: "viewer", folders: ["."] }]);
      await library.addCapability({ title: "Whole viewer", story: mapped!.id, covers: ["."] });
      const as = (name: string) => JSON.stringify({ ...JSON.parse(recorded("claude-code", name, folder)) as object, session_id: "shell" });
      const told = (ran: Ran) => {
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput;
      };
      const guarded = { STORYTREE_TEST_GUARD_MS: "60000" };
      const gaveUp = () => hookFailures(home, "shell").filter(({ stage }) => stage === "observe").length;
      const observed = async (run: () => Promise<Ran>): Promise<Ran> => { const before = gaveUp(); const ran = await run(); return gaveUp() > before ? observed(run) : ran; };
      const guard = () => observed(() => runHook("claude-code", as("post-tool-use-bash"), home, [SHELL_GUARD], { ...guarded, STORYTREE_TEST_CODE: "\\.(py|ts|tsx)$" }));

      await observed(() => runHook("claude-code", as("session-start-startup"), home, [], guarded));
      writeFileSync(path.join(viewer, "README.md"), "# viewer, changed\n");
      writeFileSync(path.join(viewer, "package.json"), "{}\n");
      assert.equal(told(await guard()), undefined, "a README and a package.json alone say nothing");

      writeFileSync(path.join(viewer, "app", "page.tsx"), "export default 2;\n");
      writeFileSync(path.join(viewer, "docs", "x.md"), "# x\n");
      const code = told(await guard());
      assert.match(code?.additionalContext ?? "", /Your last shell command changed app\/page\.tsx in /, "the code file is told, alone");
      assert.doesNotMatch(code?.additionalContext ?? "", /docs\/x\.md/, "not the doc changed beside it");

      await runHook("claude-code", as("user-prompt-submit"), home, [], guarded);
      const edits = (await linesOf(project)).filter((line) => line.kind === "file-edited" && line.folder === viewer);
      assert.deepEqual(edits.map((line) => line.kind === "file-edited" && line.files), [["README.md", "package.json"], ["app/page.tsx", "docs/x.md"]], "every change is recorded where the user sees it");
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.36 a shell command that changes files in a capability its session's increment does not list, or that another live session holds, is told to the agent at once by the hook after it that the harness waits for, as the hook before an edit tool would refuse it; a change to a listed capability, or none, says nothing; a command that returns such a file to the branch's base content, as a git checkout undoing the trespass does, says nothing; past the guard's time, a slow machine's, the worktree's changes say nothing, as an edit the gate could not judge goes ahead (ADR-0949 D3)", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const src = path.join(folder, "packages", "visitor-can-sign-up", "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "form.ts"), "/**\n * Capability 1 · Email form\n */\n");
    writeFileSync(path.join(src, "thanks.ts"), "/**\n * Capability 2 · Thanks page\n */\n");
    writeFileSync(path.join(src, "footer.ts"), "/**\n * Capability 3 · Footer\n */\n");
    git(folder, "init", "-q");
    git(folder, "add", ".");
    git(folder, "commit", "-q", "-m", "site");
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const form = (await library.addCapability({ title: "1 · Email form", story: story.id })).id;
      const thanks = (await library.addCapability({ title: "2 · Thanks page", story: story.id })).id;
      await library.addCapability({ title: "3 · Footer", story: story.id });
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const held = (await library.addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      const mine = (await library.addIncrement({ arc: arc.id, title: "thanks page", objective: "thanks page", body: "thanks page", capabilities: [thanks] })).id;
      assert.equal((await claim({ log, library, project, session: "holder", harness: "codex" }, held, "driving the email form")).ok, true);
      assert.equal((await claim({ log, library, project, session: "shell", harness: "claude-code" }, mine, "driving the thanks page")).ok, true);
      const as = (harness: "claude-code" | "codex", name: string) => JSON.stringify({ ...JSON.parse(recorded(harness, name, folder)) as object, session_id: "shell" });
      const told = (ran: Ran) => {
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } }).hookSpecificOutput;
      };
      const guard = (harness: "claude-code" | "codex", name: string, guardMs = 60000) => runHook(harness, as(harness, name), home, [SHELL_GUARD], { STORYTREE_TEST_GUARD_MS: String(guardMs) });

      const gaveUp = (stages: readonly HookFailure["stage"][]) => hookFailures(home, "shell").filter(({ stage }) => stages.includes(stage)).length;
      const whole = async (step: () => Promise<Ran>, stages: readonly HookFailure["stage"][] = ["observe", "write", "hook"], run = 1): Promise<Ran> => { const before = gaveUp(stages); const ran = await step(); return gaveUp(stages) > before && run < 5 ? whole(step, stages, run + 1) : ran; };
      const changing = (name: string, header: string, harness: "claude-code" | "codex", event: string, guardMs?: number) => whole(async () => {
        writeFileSync(path.join(src, name), `/**\n * ${header}\n */\nexport const tries = ${(tries += 1)};\n`);
        return guard(harness, event, guardMs);
      }, guardMs === undefined ? undefined : ["observe"]);
      let tries = 0;

      await whole(() => runHook("claude-code", as("claude-code", "session-start-startup"), home, [], { STORYTREE_TEST_GUARD_MS: "60000" }));
      assert.equal(told(await whole(() => guard("claude-code", "post-tool-use-bash"), ["observe"])), undefined, "nothing changed");
      assert.equal(told(await changing("thanks.ts", "Capability 2 · Thanks page", "claude-code", "post-tool-use-bash")), undefined, "the increment lists it");

      const unlisted = told(await changing("footer.ts", "Capability 3 · Footer", "claude-code", "post-tool-use-failure-bash"));
      assert.equal(unlisted?.hookEventName, "PostToolUseFailure");
      assert.match(unlisted?.additionalContext ?? "", /footer\.ts.*"3 · Footer".*does not name/s);
      assert.match(unlisted?.additionalContext ?? "", /storytree workspace claim/, "naming the way through");
      assert.equal(told(await whole(() => guard("claude-code", "post-tool-use-bash"), ["observe"])), undefined, "told once");
      assert.equal(told(await changing("footer.ts", "Capability 3 · Footer", "claude-code", "post-tool-use-bash", 1)), undefined, "unjudged in time, the worktree's changes go ahead untold");

      const heldBy = told(await changing("form.ts", "Capability 1 · Email form", "codex", "post-tool-use-bash"));
      assert.equal(heldBy?.hookEventName, "PostToolUse");
      assert.match(heldBy?.additionalContext ?? "", /form\.ts.*"1 · Email form".*session holder holds it/s);
      assert.match(heldBy?.additionalContext ?? "", /Back off/);
      git(folder, "checkout", "--", "packages/visitor-can-sign-up/src/form.ts");
      assert.equal(told(await whole(() => guard("claude-code", "post-tool-use-bash"), ["observe"])), undefined, "the held file restored to the branch's base is no trespass");
    } finally {
      await log.close();
      await storytree.close();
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
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const held = (await library.addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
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

test("5.80 · the hook before a file-edit tool, with the session's folder inside a git worktree of the factory standing in the session's .claude/worktrees folder, refuses an edit there to a capability the session's increment does not list, with the reason it gives from the session's own folder, the edit's path absolute or relative to the folder it was given in", { timeout: 150_000 }, async () => {
  await inNestedFactory(async ({ home, folder, nested, tools, mine, env }) => {
    const gate = async (harness: "claude-code" | "codex", cwd: string, tool: string, input: Record<string, unknown>) => {
      const ran = await runHook(harness, JSON.stringify({ session_id: "shell", cwd, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input }), home, [EDIT_GATE], env);
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
      return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
    };
    const inner = path.join(nested, "plugins", "voice");
    const edit = { file_path: path.join(inner, "src", "tools.ts"), old_string: " */\n", new_string: " */\nexport {};\n" };

    const inside = await gate("claude-code", inner, "Edit", edit);
    assert.equal(inside?.permissionDecision, "deny", "an edit with the session's folder inside the factory worktree is refused");
    assert.ok(inside.permissionDecisionReason?.includes(`Your edit to plugins/voice/src/tools.ts was refused before it happened: it is in "2 · The read tools" (${tools}), which the capabilities list of your increment ${mine} does not name`), inside.permissionDecisionReason);
    const outside = await gate("claude-code", folder, "Edit", edit);
    assert.equal(outside?.permissionDecisionReason, inside.permissionDecisionReason, "the same reason with the session's own folder");
    const relative = await gate("codex", inner, "apply_patch", { command: "*** Begin Patch\n*** Update File: src/tools.ts\n@@\n+export {};\n*** End Patch\n" });
    assert.equal(relative?.permissionDecisionReason, inside.permissionDecisionReason, "a relative path is read from the folder it was given in");
  });
});

test("3.36 · a shell command that changes a plugin file in a git worktree of the user's factory standing in the session's .claude/worktrees folder is told to the agent, unlisted or held, run from the session's folder or from inside that worktree; a listed capability, an edit tool's change there made from either folder, a file returned to the branch's base and another session's worktree of the project say nothing", { timeout: 150_000 }, async () => {
  await inNestedFactory(async ({ home, folder, nested, otherLane, tools, mine, env }) => {
    const as = (harness: "claude-code" | "codex", name: string, at = folder) => JSON.stringify({ ...JSON.parse(recorded(harness, name, at)) as object, session_id: "shell" });
    const told = (ran: Ran) => {
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
      return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } }).hookSpecificOutput;
    };
    const guard = (harness: "claude-code" | "codex", name: string, at = folder) => runHook(harness, as(harness, name, at), home, [SHELL_GUARD], env);
    const gaveUp = (stages: readonly HookFailure["stage"][]) => hookFailures(home, "shell").filter(({ stage }) => stages.includes(stage)).length;
    const whole = async (step: () => Promise<Ran>, stages: readonly HookFailure["stage"][] = ["observe", "write", "hook"], run = 1): Promise<Ran> => { const before = gaveUp(stages); const ran = await step(); return gaveUp(stages) > before && run < 5 ? whole(step, stages, run + 1) : ran; };
    let tries = 0;
    const change = (file: string, header: string) => writeFileSync(file, `/**\n * ${header}\n */\nexport const tries = ${(tries += 1)};\n`);
    const changing = (name: string, header: string, harness: "claude-code" | "codex", event: string, at = folder) => whole(async () => {
      change(path.join(nested, "plugins", "voice", "src", name), header);
      return guard(harness, event, at);
    });
    const unchanged = async () => told(await whole(() => guard("claude-code", "post-tool-use-bash"), ["observe"]));

    await whole(() => runHook("claude-code", as("claude-code", "session-start-startup"), home, [], env));
    assert.equal(await unchanged(), undefined, "nothing changed");
    assert.equal(told(await changing("speak.ts", "Capability 3 · Speaking", "claude-code", "post-tool-use-bash")), undefined, "the increment lists it");

    const unlisted = told(await changing("tools.ts", "Capability 2 · The read tools", "claude-code", "post-tool-use-failure-bash"));
    assert.equal(unlisted?.hookEventName, "PostToolUseFailure", "an unlisted capability's file changed in the factory worktree is told");
    assert.ok(unlisted?.additionalContext?.includes(`Your last shell command changed plugins/voice/src/tools.ts, which an edit tool would have been refused: it is in "2 · The read tools" (${tools}), which the capabilities list of your increment ${mine} does not name`), unlisted?.additionalContext);
    assert.equal(await unchanged(), undefined, "told once");

    const heldBy = told(await changing("listen.ts", "Capability 1 · Listening", "codex", "post-tool-use-bash"));
    assert.equal(heldBy?.hookEventName, "PostToolUse");
    assert.match(heldBy?.additionalContext ?? "", /plugins\/voice\/src\/listen\.ts.*"1 · Listening".*session holder holds it/s);
    assert.match(heldBy?.additionalContext ?? "", /Back off/);
    git(nested, "checkout", "--", "plugins/voice/src/listen.ts");
    assert.equal(await unchanged(), undefined, "the held file restored to its branch's base is no trespass");

    const edited = path.join(nested, "plugins", "voice", "src", "tools.ts");
    change(edited, "Capability 2 · The read tools");
    const write = JSON.stringify({ session_id: "shell", cwd: folder, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: edited, content: "export {};\n" } });
    await whole(() => runHook("claude-code", write, home, [], env));
    assert.equal(await unchanged(), undefined, "an edit tool's change there is not told as the shell's");

    change(edited, "Capability 2 · The read tools");
    await whole(() => runHook("claude-code", JSON.stringify({ ...JSON.parse(write) as object, cwd: path.join(nested, "plugins", "voice") }), home, [], env));
    assert.equal(await unchanged(), undefined, "nor one made with the session's folder inside the factory worktree");

    change(path.join(otherLane, "packages", "talk-to-storytree-by-voice", "src", "tools.ts"), "Capability 2 · The read tools");
    assert.equal(await unchanged(), undefined, "another worktree of the project's repository standing there is another session's");

    const inside = told(await changing("tools.ts", "Capability 2 · The read tools", "claude-code", "post-tool-use-failure-bash", path.join(nested, "plugins", "voice")));
    assert.equal(inside?.additionalContext, unlisted?.additionalContext, "a command run from inside the factory worktree gets the same answer");
  });
});
