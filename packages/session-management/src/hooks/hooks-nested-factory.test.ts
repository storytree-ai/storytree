import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { connect } from "@storytree/library";
import { machineOf, recordImport } from "@storytree/project-and-caller";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { runGit, type Git } from "../activity/git.js";
import type { DeclaredCapabilities } from "../claims/edit-gate.js";
import { declaredInTests } from "../testing/declared.js";
import { projectFolder, recorded, runHook, storytreeHome, useHookBuild } from "../testing/hook-world.js";
import { inNestedFactory, type NestedFactory } from "./testing/nested-factory.js";
import type { HookFailure } from "./failures.js";
import { hookLines } from "./hooks.js";
import { SHELL_GUARD, shellGuard, watchWorktree } from "./shell-guard.js";

useHookBuild();

async function inThisProcess({ project, factory, home, folder }: NestedFactory) {
  const failures: { stage: HookFailure["stage"]; message: string }[] = [];
  const failed = (stage: HookFailure["stage"], error: unknown) => void failures.push({ stage, message: (error as Error).message });
  const event = (name: string) => {
    const input = { ...JSON.parse(recorded("claude-code", name, folder)) as object, session_id: "shell" };
    return { input, made: hookLines("claude-code", input)! };
  };
  const forFactory = async <T>(work: () => T | Promise<T>): Promise<T> => {
    const before = process.env.STORYTREE_FACTORY;
    process.env.STORYTREE_FACTORY = factory;
    try {
      return await work();
    } finally {
      if (before === undefined) delete process.env.STORYTREE_FACTORY;
      else process.env.STORYTREE_FACTORY = before;
    }
  };
  const watch = (git?: Git) => forFactory(() => watchWorktree(home, home, project, folder, event("session-start-startup").made.lines[0]!, failed, git));
  const afterCommand = (declared: DeclaredCapabilities, git?: Git) => forFactory(async () => {
    const { input, made } = event("post-tool-use-bash");
    const answer = await shellGuard("claude-code", input, made, { dataDir: path.join(home, "pgdata") }, home, home, failed, declared, 60000, git);
    return answer === undefined ? "" : (JSON.parse(answer) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
  });
  return { failures, watch, afterCommand };
}

const OWN_TOOLS = "packages/talk-to-storytree-by-voice/src/tools.ts";

function changeTools(file: string): void {
  writeFileSync(file, "/**\n * Capability 2 · The read tools\n */\nexport const changed = 1;\n");
}

test("3.36 · a failure while judging the nested factory worktree's changed files is recorded as a hook failure and leaves the refusal of the session's own changed file told", { timeout: 150_000 }, async () => {
  await inNestedFactory(async (world) => {
    const { folder, nested, tools, mine } = world;
    const { failures, watch, afterCommand } = await inThisProcess(world);
    await watch();
    changeTools(path.join(folder, OWN_TOOLS));
    changeTools(path.join(nested, "plugins", "voice", "src", "tools.ts"));

    const told = await afterCommand(async (checkout, ...rest) => {
      if (path.basename(checkout) === path.basename(nested)) throw new Error("the nested worktree cannot be judged");
      return declaredInTests(checkout, ...rest);
    });
    assert.ok(told.includes(`Your last shell command changed ${OWN_TOOLS}, which an edit tool would have been refused: it is in "2 · The read tools" (${tools}), which the capabilities list of your increment ${mine} does not name`), told);
    assert.ok(!told.includes("plugins/voice/"), told);
    assert.deepEqual(failures, [{ stage: "hook", message: "the nested worktree cannot be judged" }]);
  });
});

async function inSlowNestedGit(t: TestContext, world: NestedFactory, spends: readonly number[]) {
  const { factory, folder, nested } = world;
  const worktrees = [nested, ...[2, 3].map((n) => path.join(path.dirname(nested), `factory-increment-voice-${n}`))];
  for (const worktree of worktrees.slice(1)) git(factory, "worktree", "add", "-q", "-b", path.basename(worktree), worktree, "HEAD");
  const names = worktrees.map((worktree) => path.basename(worktree));
  const { failures, watch, afterCommand } = await inThisProcess(world);
  const measured = async <T>(step: (git: Git) => Promise<T>) => {
    const ran: string[] = [];
    const slowed = new Set<string>();
    failures.length = 0;
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const result = await step((args, options) => {
      const name = path.basename(options.cwd);
      ran.push(name);
      if (names.includes(name) && !slowed.has(name)) {
        t.mock.timers.tick(spends[slowed.size]!);
        slowed.add(name);
      }
      return runGit(args, options);
    }).finally(() => t.mock.timers.reset());
    const own = path.basename(folder);
    const ownFirst = ran.includes(own) && ran.lastIndexOf(own) < ran.findIndex((name) => names.includes(name));
    return { result, seen: { ownFirst, nestedStarted: slowed.size, skipped: failures.map(({ stage }) => stage) } };
  };

  const started = await measured((slow) => watch(slow));
  await watch();
  changeTools(path.join(folder, OWN_TOOLS));
  for (const worktree of worktrees) changeTools(path.join(worktree, "plugins", "voice", "src", "tools.ts"));
  const after = await measured((slow) => afterCommand(declaredInTests, slow));
  return { started, after };
}

test("3.36 · with several factory worktrees nested in the session's .claude/worktrees folder and Git slow in them, the session's start and the check after a command handle the session's own worktree first, start no further nested one once the time they share is spent, record each one skipped as an observe failure, and tell the own worktree's and the started one's changes", { timeout: 150_000 }, async (t) => {
  await inNestedFactory(async (world) => {
    const { started, after } = await inSlowNestedGit(t, world, [2_100, 2_100, 2_100]);

    const expected = { ownFirst: true, nestedStarted: 1, skipped: ["observe", "observe"] };
    assert.deepEqual({ atStart: started.seen, afterCommand: after.seen }, { atStart: expected, afterCommand: expected });
    assert.ok(after.result.includes(`changed ${OWN_TOOLS}, which`), after.result);
    assert.ok(after.result.includes("changed plugins/voice/src/tools.ts, which"), after.result);
  });
});

test("3.36 · with several factory worktrees nested in the session's .claude/worktrees folder whose Git calls together spend under the 2 s they share, the session's start and the check after a command read every one, record none skipped, and tell the own worktree's changed file and the file changed in the nested ones", { timeout: 150_000 }, async (t) => {
  await inNestedFactory(async (world) => {
    const { started, after } = await inSlowNestedGit(t, world, [999, 999, 0]);

    const expected = { ownFirst: true, nestedStarted: 3, skipped: [] };
    assert.deepEqual({ atStart: started.seen, afterCommand: after.seen }, { atStart: expected, afterCommand: expected });
    assert.ok(after.result.includes(`changed ${OWN_TOOLS}, which`), after.result);
    assert.ok(after.result.includes("changed plugins/voice/src/tools.ts, which"), after.result);
  });
});

test("3.35 · with a settings file whose factory entry is damaged, so the factory setting cannot be read, the check after a shell command still tells a change in an imported folder", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const viewer = path.join(dir, "viewer");
    mkdirSync(viewer, { recursive: true });
    writeFileSync(path.join(viewer, "page.ts"), "export default 1;\n");
    git(viewer, "init", "-q");
    git(viewer, "add", ".");
    git(viewer, "commit", "-q", "-m", "viewer");
    const storytree = await connect({ url: testServerUrl() });
    try {
      const machine = machineOf(home);
      await recordImport(storytree, { project, machine: machine.id, machineName: machine.name, folder: viewer });
      writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory: 7 }));
      const run = async (name: string, flags: readonly string[]) => {
        const input = JSON.stringify({ ...JSON.parse(recorded("claude-code", name, folder)) as object, session_id: "shell" });
        const ran = await runHook("claude-code", input, home, flags, { STORYTREE_TEST_GUARD_MS: "60000" });
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout;
      };

      await run("session-start-startup", []);
      writeFileSync(path.join(viewer, "page.ts"), "export default 2;\n");
      const after = await run("post-tool-use-bash", [SHELL_GUARD]);
      assert.ok(after.includes(`Your last shell command changed page.ts in ${JSON.stringify(viewer).slice(1, -1)}: the user's original project`), after === "" ? "nothing was told" : after);
    } finally {
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});
