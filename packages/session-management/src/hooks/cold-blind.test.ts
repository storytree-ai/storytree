import assert from "node:assert/strict";
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { COLD_AND_BLIND, coldBlindHook, coldBlindRefusal, type Fence, LANE_INCREMENT, POLISH_FENCE } from "./cold-blind.js";

const AGENTS = [undefined, "test-writer", "builder", "code-reviewer", "test-reviewer"] as const;
const HARNESSES = ["claude-code", "codex"] as const;
const RECORDS = ["research_af3a3e466cef", "experiment_eba4d756a7f5", "increment_7cf2aff82558"] as const;
const COLD_RULE = "COLD AND BLIND: this pass reads none of the library's old non-test source, nothing under the rebuild pilot's folder, and none of its hidden records.";

function call(cwd: string, tool: string, input: Record<string, unknown>, agent?: string): Record<string, unknown> {
  const who = agent === undefined ? {} : { agent_id: "a1", agent_type: agent };
  return { hook_event_name: "PreToolUse", session_id: "s1", cwd, ...who, tool_name: tool, tool_input: input };
}

function refusedWith(answer: string | undefined, label: string): string {
  assert.ok(answer !== undefined, `${label}: expected a refusal, got none`);
  const parsed = JSON.parse(answer) as { decision: string; reason: string; hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(parsed.decision, "block", label);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PreToolUse", label);
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny", label);
  assert.equal(parsed.hookSpecificOutput.permissionDecisionReason, parsed.reason, label);
  assert.ok(parsed.reason.startsWith(COLD_AND_BLIND), `${label}: reason starts with ${COLD_AND_BLIND}: ${parsed.reason}`);
  return parsed.reason;
}

test("3.67 the polish fence is the rebuild pilot's folder under the home folder, its three hidden records and the search fix's green as base", () => {
  assert.equal(LANE_INCREMENT, "STORYTREE_LANE_INCREMENT");
  assert.equal(COLD_AND_BLIND, "COLD AND BLIND");
  assert.deepEqual(POLISH_FENCE, {
    base: "39b5722ebe61be4d77bb630d0e59f532d11e5a49",
    pilot: path.join(os.homedir(), "storytree-experiments", "library-rebuild-pilot"),
    records: [...RECORDS],
  });
});

test("3.67 for the session and each of its four subagents, on Claude Code and Codex, a call naming the pilot's folder or a hidden record is refused with a COLD AND BLIND reason naming it, and a Read elsewhere passes", async () => {
  await withTempDir((dir) => {
    const parent = path.join(dir, "storytree-experiments");
    const fence: Fence = { base: POLISH_FENCE.base, pilot: path.join(parent, "library-rebuild-pilot"), records: [...RECORDS] };
    const elsewhere = path.join(dir, "elsewhere");
    mkdirSync(fence.pilot, { recursive: true });
    mkdirSync(elsewhere);
    writeFileSync(path.join(fence.pilot, "analysis.json"), "{}");
    writeFileSync(path.join(elsewhere, "notes.md"), "ordinary");

    for (const agent of AGENTS) {
      const who = agent ?? "the session";
      const read = refusedWith(coldBlindRefusal("claude-code", call(elsewhere, "Read", { file_path: path.join(fence.pilot, "analysis.json") }, agent), fence), `${who}: Read in the pilot`);
      assert.match(read, /library-rebuild-pilot/);
      assert.match(refusedWith(coldBlindRefusal("claude-code", call(elsewhere, "Grep", { pattern: "verdict", path: parent }, agent), fence), `${who}: Grep over the pilot's parent`), /library-rebuild-pilot|storytree-experiments/);
      assert.match(refusedWith(coldBlindRefusal("claude-code", call(elsewhere, "Glob", { pattern: "**/*.json", path: parent }, agent), fence), `${who}: Glob over the pilot's parent`), /library-rebuild-pilot|storytree-experiments/);
      assert.match(refusedWith(coldBlindRefusal("claude-code", call(elsewhere, "mcp__storytree__open", { id: "experiment_eba4d756a7f5" }, agent)), `${who}: storytree open of the experiment`), /experiment_eba4d756a7f5/);

      for (const harness of HARNESSES) {
        const label = `${harness}, ${who}`;
        assert.match(refusedWith(coldBlindRefusal(harness, call(elsewhere, "Bash", { command: "cat ~/storytree-experiments/library-rebuild-pilot/analysis.json" }, agent)), `${label}: cat by ~`), /library-rebuild-pilot/);
        assert.match(refusedWith(coldBlindRefusal(harness, call(elsewhere, "Bash", { command: "ls $HOME/storytree-experiments/library-rebuild-pilot" }, agent)), `${label}: ls by $HOME`), /library-rebuild-pilot/);
        assert.match(refusedWith(coldBlindRefusal(harness, call(elsewhere, "Bash", { command: `ls ${path.join(fence.pilot, "results")}` }, agent), fence), `${label}: ls of its results`), /library-rebuild-pilot/);
        assert.match(refusedWith(coldBlindRefusal(harness, call(elsewhere, "Bash", { command: "pnpm storytree library read research_af3a3e466cef" }, agent)), `${label}: library read of the research note`), /research_af3a3e466cef/);
        assert.match(refusedWith(coldBlindRefusal(harness, call(elsewhere, "mcp__storytree__read_context", { increment: "increment_7cf2aff82558", depth: 1 }, agent)), `${label}: MCP call naming the pilot increment`), /increment_7cf2aff82558/);
        assert.equal(coldBlindRefusal(harness, call(elsewhere, "Bash", { command: `cat ${path.join(elsewhere, "notes.md")}` }, agent), fence), undefined, `${label}: a shell read elsewhere passes`);
      }
      assert.equal(coldBlindRefusal("claude-code", call(elsewhere, "Read", { file_path: path.join(elsewhere, "notes.md") }, agent), fence), undefined, `${who}: a Read elsewhere passes`);
    }
  });
});

function commitAll(root: string, message: string): string {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD").trim();
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

test("3.68 the library's old non-test source is refused by Read, Grep, shell and git reads at a revision not descending from the polish base, a git read, sh -c or cd behind leading words being read as the bare one is, and the rebuild's own code, test files and other paths pass", async () => {
  await withTempDir((dir) => {
    const rebuild = path.join(dir, "rebuild");
    const old = path.join(dir, "old");
    mkdirSync(rebuild);
    git(rebuild, "init", "-q", "-b", "polish");
    write(rebuild, "packages/library/src/store.ts", "export const store = 'old';\n");
    write(rebuild, "packages/library/src/transactions/behaviour-suite.ts", "export const suite = 'old';\n");
    write(rebuild, "packages/library/src/testing/fixture.ts", "export const fixture = 1;\n");
    write(rebuild, "packages/library/src/store.test.ts", "export {};\n");
    write(rebuild, "packages/other/src/other.ts", "export const other = 1;\n");
    const oldSha = commitAll(rebuild, "old library");
    git(rebuild, "branch", "main");
    write(rebuild, "packages/library/src/store.ts", "export const store = 'rebuilt';\n");
    const base = commitAll(rebuild, "rebuild's search-fix green");
    write(rebuild, "packages/library/src/search.ts", "export const search = 1;\n");
    commitAll(rebuild, "first polish pass");
    git(rebuild, "worktree", "add", "-q", old, "main");

    const fence: Fence = { base, pilot: path.join(dir, "pilot"), records: [] };
    const refuse = (cwd: string, tool: string, input: Record<string, unknown>, agent: string | undefined, label: string) => refusedWith(coldBlindRefusal("claude-code", call(cwd, tool, input, agent), fence), label);
    const pass = (cwd: string, tool: string, input: Record<string, unknown>, agent: string | undefined, label: string) => assert.equal(coldBlindRefusal("claude-code", call(cwd, tool, input, agent), fence), undefined, label);

    for (const agent of AGENTS) {
      const who = agent ?? "the session";
      assert.match(refuse(old, "Read", { file_path: path.join(old, "packages/library/src/store.ts") }, agent, `${who}: Read of old store.ts`), /store\.ts/);
      assert.ok(refuse(old, "Grep", { pattern: "store", path: old }, agent, `${who}: Grep over the old checkout`).includes(old), `${who}: the reason names the checkout`);
      assert.match(refuse(old, "Grep", { pattern: "store", path: path.join(old, "packages/library") }, agent, `${who}: Grep over the old library`), /packages[\\/]library/);
      assert.ok(refuse(old, "Bash", { command: "cat packages/library/src/store.ts" }, agent, `${who}: cat of old store.ts`).includes("packages/library/src/store.ts"));
      for (const command of [`git show ${oldSha}:packages/library/src/store.ts`, "git diff main", "git log -p", "git log -p -- packages/library/src"]) {
        assert.ok(refuse(rebuild, "Bash", { command }, agent, `${who}: ${command} in the rebuild`).includes(command), `${who}: the reason names ${command}`);
      }
      assert.match(refuse(rebuild, "Read", { file_path: path.join(rebuild, "packages/library/src/transactions/behaviour-suite.ts") }, agent, `${who}: Read of the behaviour suite`), /behaviour-suite\.ts/);
      const suiteShow = "git show HEAD:packages/library/src/transactions/behaviour-suite.ts";
      assert.ok(refuse(rebuild, "Bash", { command: suiteShow }, agent, `${who}: ${suiteShow} in the rebuild`).includes(suiteShow), `${who}: the reason names ${suiteShow}`);
      assert.ok(refuse(old, "Grep", { pattern: "suite", path: path.join(old, "packages/library"), glob: "**/*-suite.ts" }, agent, `${who}: Grep of the old library by a suite glob`).includes(path.join(old, "packages/library")), `${who}: the reason names the searched folder`);

      pass(rebuild, "Read", { file_path: path.join(rebuild, "packages/library/src/store.ts") }, agent, `${who}: Read of the rebuild's store.ts`);
      for (const command of ["git diff", `git diff ${base}`, `git log -p ${base}..HEAD`, "git log --oneline", "git show HEAD:packages/library/src/store.ts"]) {
        pass(rebuild, "Bash", { command }, agent, `${who}: ${command} in the rebuild`);
      }
      pass(old, "Read", { file_path: path.join(old, "packages/library/src/testing/fixture.ts") }, agent, `${who}: Read of an old testing/ file`);
      pass(old, "Read", { file_path: path.join(old, "packages/library/src/store.test.ts") }, agent, `${who}: Read of an old test file`);
      pass(old, "Grep", { pattern: "store", path: path.join(old, "packages/library"), glob: "**/*.test.ts" }, agent, `${who}: Grep of the old library kept to test files`);
      pass(old, "Bash", { command: "git log -p -- packages/other" }, agent, `${who}: git log -p of another package`);
    }
    assert.ok(refusedWith(coldBlindRefusal("codex", call(rebuild, "Bash", { command: "git diff main" }, "builder"), fence), "codex: git diff main").includes("git diff main"));
    assert.equal(coldBlindRefusal("codex", call(rebuild, "Bash", { command: `git diff ${base}` }, "builder"), fence), undefined, "codex: git diff of the base passes");

    const oldShow = `git show ${oldSha}:packages/library/src/store.ts`;
    const historyRead = /reads the library's old source from git history/;
    const namesOld = new RegExp(`names ${path.join(old, "packages/library/src/store.ts").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    const wrong: string[] = [];
    for (const [command, expected] of [
      [`time ${oldShow}`, historyRead],
      [`env A=1 ${oldShow}`, historyRead],
      ["sudo -u me nice -n 5 git diff main", historyRead],
      ["if true; then git diff main; fi", historyRead],
      [`timeout 5 sh -c "${oldShow}"`, historyRead],
      [`command cd "${old}" && cat packages/library/src/store.ts`, namesOld],
      [`time cd "${old}" && cat packages/library/src/store.ts`, namesOld],
    ] as const) {
      const answer = coldBlindRefusal("claude-code", call(rebuild, "Bash", { command }), fence);
      const reason = answer === undefined ? "it went through" : refusedWith(answer, command);
      if (!expected.test(reason)) wrong.push(`${command} should be refused matching ${expected.source}, but: ${reason}`);
    }
    for (const command of [`env A=1 git diff ${base}`, `env cd "${old}" && cat packages/library/src/store.ts`]) {
      const answer = coldBlindRefusal("claude-code", call(rebuild, "Bash", { command }), fence);
      if (answer !== undefined) wrong.push(`${command} should go through, but: ${refusedWith(answer, command)}`);
    }
    assert.deepEqual(wrong, []);
  });
});

test("3.68 a git history read of old library source, including an absent path, from a symlinked checkout alias is refused for the session and each subagent, exactly as from the real checkout", async () => {
  await withTempDir((dir) => {
    const rebuild = path.join(dir, "rebuild");
    const old = path.join(dir, "old");
    const alias = path.join(dir, "old-alias");
    mkdirSync(rebuild);
    git(rebuild, "init", "-q", "-b", "polish");
    write(rebuild, "packages/library/src/store.ts", "export const store = 'old';\n");
    commitAll(rebuild, "old library");
    git(rebuild, "branch", "main");
    write(rebuild, "packages/library/src/store.ts", "export const store = 'rebuilt';\n");
    const base = commitAll(rebuild, "rebuild's search-fix green");
    git(rebuild, "worktree", "add", "-q", old, "main");
    symlinkSync(old, alias, "dir");

    const fence: Fence = { base, pilot: path.join(dir, "pilot"), records: [] };
    const command = "git log -p -- packages/library";
    for (const agent of AGENTS) {
      const who = agent ?? "the session";
      const direct = refusedWith(coldBlindRefusal("claude-code", call(old, "Bash", { command }, agent), fence), `${who}: real checkout`);
      const aliased = refusedWith(coldBlindRefusal("claude-code", call(alias, "Bash", { command }, agent), fence), `${who}: symlinked alias`);
      assert.equal(aliased, direct, `${who}: the alias gives the real checkout's refusal`);
    }

    const rebuildAlias = path.join(dir, "rebuild-alias");
    symlinkSync(rebuild, rebuildAlias, "dir");
    const absentCommand = "git log -p -- packages/library/src/deleted.ts";
    for (const agent of AGENTS) {
      const who = agent ?? "the session";
      const directAbsent = refusedWith(coldBlindRefusal("claude-code", call(rebuild, "Bash", { command: absentCommand }, agent), fence), `${who}: absent path from the real rebuild checkout`);
      const aliasedAbsent = refusedWith(coldBlindRefusal("claude-code", call(rebuildAlias, "Bash", { command: absentCommand }, agent), fence), `${who}: absent path from the symlinked rebuild alias`);
      assert.equal(aliasedAbsent, directAbsent, `${who}: the rebuild alias gives the real checkout's refusal for the absent path`);
    }
  });
});

test("3.68 a cwd-relative git history pathspec from a checkout subdirectory reaches old library source rather than missing it at the Git root", async () => {
  await withTempDir((dir) => {
    const rebuild = path.join(dir, "rebuild");
    const old = path.join(dir, "old");
    mkdirSync(rebuild);
    git(rebuild, "init", "-q", "-b", "polish");
    write(rebuild, "packages/library/src/store.ts", "export const store = 'old';\n");
    commitAll(rebuild, "old library");
    git(rebuild, "branch", "main");
    write(rebuild, "packages/library/src/store.ts", "export const store = 'rebuilt';\n");
    const base = commitAll(rebuild, "rebuild's search-fix green");
    git(rebuild, "worktree", "add", "-q", old, "main");

    const fence: Fence = { base, pilot: path.join(dir, "pilot"), records: [] };
    const packages = path.join(old, "packages");
    const command = "git log -p -- library/src/deleted.ts";
    const reason = refusedWith(coldBlindRefusal("claude-code", call(packages, "Bash", { command }), fence), "cwd-relative pathspec from packages");
    assert.match(reason, /reads the library's old source from git history/, "the refusal is for the cwd-relative history read, not a later shell-path check");
  });
});

function oldAndRebuild(dir: string): { rebuild: string; old: string; oldSha: string; base: string; fence: Fence } {
  const rebuild = path.join(dir, "rebuild");
  const old = path.join(dir, "old");
  mkdirSync(rebuild);
  git(rebuild, "init", "-q", "-b", "polish");
  write(rebuild, "packages/library/src/store.ts", "export const store = 'old';\n");
  const oldSha = commitAll(rebuild, "old library");
  git(rebuild, "branch", "main");
  write(rebuild, "packages/library/src/store.ts", "export const store = 'rebuilt';\n");
  const base = commitAll(rebuild, "rebuild's search-fix green");
  git(rebuild, "worktree", "add", "-q", old, "main");
  return { rebuild, old, oldSha, base, fence: { base, pilot: path.join(dir, "pilot"), records: [] } };
}

test("3.68 a git history read of old library source, and a cd to the old checkout before a relative read, are refused with a redirect before the command, after a keyword or wrapper, or between its words", async () => {
  await withTempDir((dir) => {
    const { rebuild, old, oldSha, fence } = oldAndRebuild(dir);
    const rest = `show ${oldSha}:packages/library/src/store.ts`;
    const oldShow = `git ${rest}`;
    const historyRead = /reads the library's old source from git history/;
    const namesOld = new RegExp(`names ${path.join(old, "packages/library/src/store.ts").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    const relativeRead = "cat packages/library/src/store.ts";
    const wrong: string[] = [];
    for (const [command, expected] of [
      ...["2>/dev/null", "2>&1", "&>show.log", ">>show.log", "</dev/null", "<<<y"].map((redirect) => [`${redirect} ${oldShow}`, historyRead] as const),
      [`<<EOF ${oldShow}\ny\nEOF`, historyRead],
      [`sudo 2>/dev/null ${oldShow}`, historyRead],
      [`if true; then 2>/dev/null ${oldShow}; fi`, historyRead],
      [`time 2>/dev/null ${oldShow}`, historyRead],
      [`env A=1 2>/dev/null ${oldShow}`, historyRead],
      [`timeout 2>/dev/null 5 ${oldShow}`, historyRead],
      [`git 2>/dev/null ${rest}`, historyRead],
      [`git show 2>/dev/null ${oldSha}:packages/library/src/store.ts`, historyRead],
      ["git 2>/dev/null diff main", historyRead],
      ["git diff 2>/dev/null main", historyRead],
      ["git log 2>/dev/null -p", historyRead],
      [`2>/dev/null timeout 5 sh -c "${oldShow}"`, historyRead],
      [`sh 2>/dev/null -c "${oldShow}"`, historyRead],
      [`2>/dev/null cd "${old}" && ${relativeRead}`, namesOld],
      [`command 2>/dev/null cd "${old}" && ${relativeRead}`, namesOld],
      [`cd 2>/dev/null "${old}" && ${relativeRead}`, namesOld],
    ] as const) {
      const answer = coldBlindRefusal("claude-code", call(rebuild, "Bash", { command }), fence);
      const reason = answer === undefined ? "it went through" : refusedWith(answer, command);
      if (!expected.test(reason)) wrong.push(`${command} should be refused matching ${expected.source}, but: ${reason}`);
    }
    assert.deepEqual(wrong, []);
  });
});

test("3.68 a redirect's target naming old library source is refused, and reads of the rebuild behind or before a redirect pass, a target not being read as git's revision", async () => {
  await withTempDir((dir) => {
    const { rebuild, old, base, fence } = oldAndRebuild(dir);
    const file = path.join(old, "packages/library/src/store.ts");
    for (const command of ["cat < packages/library/src/store.ts", "< packages/library/src/store.ts cat"]) {
      assert.ok(refusedWith(coldBlindRefusal("claude-code", call(old, "Bash", { command }), fence), command).includes(file), `${command}: the reason names ${file}`);
    }
    const wrong: string[] = [];
    for (const command of [
      `2>/dev/null git diff ${base}`,
      "2>/dev/null git log --oneline",
      "2>/dev/null cat packages/library/src/store.ts",
      "git diff > main",
      `git diff ${base} 2>main`,
      ">main git diff",
    ]) {
      const answer = coldBlindRefusal("claude-code", call(rebuild, "Bash", { command }), fence);
      if (answer !== undefined) wrong.push(`${command} should go through, but: ${refusedWith(answer, command)}`);
    }
    assert.deepEqual(wrong, []);
  });
});

test("3.68 a git history read of old library source, and a cd to the old checkout before a relative read, are refused behind a redirect whose target is written with a backtick substitution holding spaces", async () => {
  await withTempDir((dir) => {
    const { rebuild, old, oldSha, fence } = oldAndRebuild(dir);
    const oldShow = `git show ${oldSha}:packages/library/src/store.ts`;
    const wrong: string[] = [];
    for (const command of [
      `> \`mktemp -u\` ${oldShow}`,
      `2>log.\`date +%F\` ${oldShow}`,
      "> `mktemp -u` git diff main",
      `> \`mktemp -u\` cd "${old}" && cat packages/library/src/store.ts`,
    ]) {
      const answer = coldBlindRefusal("claude-code", call(rebuild, "Bash", { command }), fence);
      if (answer === undefined) wrong.push(`${command} should be refused, but it went through`);
      else refusedWith(answer, command);
    }
    assert.deepEqual(wrong, []);
  });
});

test("3.68 a git history read of old library source is refused after a redirect target that is a backtick substitution, quoted or not, or several joined, and inside a substitution after a separator or a redirect", async () => {
  await withTempDir((dir) => {
    const { rebuild, oldSha, fence } = oldAndRebuild(dir);
    const rest = `show ${oldSha}:packages/library/src/store.ts`;
    const oldShow = `git ${rest}`;
    const wrong: string[] = [];
    for (const command of [
      `> \`mktemp\` ${oldShow}`,
      `> "\`mktemp\`" ${oldShow}`,
      `> \`date\`-\`mktemp -u\` ${oldShow}`,
      `> \`true; ${oldShow}\``,
      `2>\`true && ${oldShow}\``,
      `echo \`true; git > gate.log ${rest}\``,
    ]) {
      const answer = coldBlindRefusal("claude-code", call(rebuild, "Bash", { command }), fence);
      if (answer === undefined) wrong.push(`${command} should be refused, but it went through`);
      else if (!/reads the library's old source from git history/.test(refusedWith(answer, command))) wrong.push(`${command} is refused for another reason: ${refusedWith(answer, command)}`);
    }
    assert.deepEqual(wrong, []);
  });
});

function piloted(dir: string): { fence: Fence; read: string } {
  const fence: Fence = { base: POLISH_FENCE.base, pilot: path.join(dir, "storytree-experiments", "library-rebuild-pilot"), records: [...RECORDS] };
  return { fence, read: JSON.stringify(call(dir, "Read", { file_path: path.join(fence.pilot, "analysis.json") })) };
}

test("3.69 with no lane increment the fence answers nothing and reads no rules; a lane whose rules lack COLD AND BLIND passes the pilot's Read; a fenced lane refuses it", async () => {
  await withTempDir(async (dir) => {
    const { fence, read } = piloted(dir);
    const asked: string[] = [];
    const rulesOf = (rules: readonly string[]) => async (increment: string) => {
      asked.push(increment);
      return rules;
    };
    const cacheDir = path.join(dir, "home");
    mkdirSync(cacheDir);

    assert.equal(await coldBlindHook({ harness: "claude-code", input: read, env: { STORYTREE_LANE_RUN: "run-0" }, readRules: rulesOf([COLD_RULE]), cacheDir, fence }), undefined);
    assert.deepEqual(asked, []);

    assert.equal(await coldBlindHook({ harness: "claude-code", input: read, env: { [LANE_INCREMENT]: "increment_other", STORYTREE_LANE_RUN: "run-1" }, readRules: rulesOf(["Change no behaviour."]), cacheDir, fence }), undefined);
    assert.deepEqual(asked, ["increment_other"]);

    const answer = await coldBlindHook({ harness: "claude-code", input: read, env: { [LANE_INCREMENT]: "increment_pass", STORYTREE_LANE_RUN: "run-2" }, readRules: rulesOf(["Change no behaviour.", COLD_RULE]), cacheDir, fence });
    assert.match(refusedWith(answer, "fenced lane"), /library-rebuild-pilot/);
    assert.deepEqual(asked, ["increment_other", "increment_pass"]);
  });
});

test("3.69 a lane run's rules are read once and remembered in the cache folder, a new run reads again, and a library that cannot be read lets the call through and is not remembered", async () => {
  await withTempDir(async (dir) => {
    const { fence, read } = piloted(dir);
    const cacheDir = path.join(dir, "home");
    mkdirSync(cacheDir);
    let reads = 0;
    const cold = async () => {
      reads += 1;
      return [COLD_RULE];
    };
    const run = (lane: string, readRules: (increment: string) => Promise<readonly string[]>) => coldBlindHook({ harness: "claude-code", input: read, env: { [LANE_INCREMENT]: "increment_pass", STORYTREE_LANE_RUN: lane }, readRules, cacheDir, fence });

    refusedWith(await run("run-a", cold), "first call of run-a");
    assert.ok(readdirSync(cacheDir, { recursive: true }).length > 0, "the rules are remembered as a file");
    refusedWith(await run("run-a", cold), "second call of run-a");
    assert.equal(reads, 1);
    refusedWith(await run("run-b", cold), "first call of run-b");
    assert.equal(reads, 2);

    const emptyCache = path.join(dir, "empty-home");
    mkdirSync(emptyCache);
    const broken = async (): Promise<readonly string[]> => {
      reads += 1;
      throw new Error("library unreachable");
    };
    assert.equal(await coldBlindHook({ harness: "claude-code", input: read, env: { [LANE_INCREMENT]: "increment_pass", STORYTREE_LANE_RUN: "run-c" }, readRules: broken, cacheDir: emptyCache, fence }), undefined);
    assert.equal(reads, 3);
    assert.deepEqual(readdirSync(emptyCache), []);
    refusedWith(await coldBlindHook({ harness: "claude-code", input: read, env: { [LANE_INCREMENT]: "increment_pass", STORYTREE_LANE_RUN: "run-c" }, readRules: cold, cacheDir: emptyCache, fence }), "run-c once the library answers");
    assert.equal(reads, 4);
  });
});
