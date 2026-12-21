import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { SHELL_GUARD } from "./shell-guard.js";
import { recorded, runHook, storytreeHome, useHookBuild } from "../testing/hook-world.js";

useHookBuild();

type Said = { permissionDecision?: string; permissionDecisionReason?: string } | undefined;

function repository(dir: string, name: string, skills: readonly string[]): string {
  const root = path.join(dir, name);
  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet");
  writeMarker(root, `${JSON.stringify({ project: uniqueProjectName() })}\n`);
  for (const skill of skills) {
    mkdirSync(path.join(root, ".claude", "skills", skill), { recursive: true });
    writeFileSync(path.join(root, ".claude", "skills", skill, "SKILL.md"), `---\nname: ${skill}\n---\n\n# ${skill}\n`);
  }
  return root;
}

function shell(home: string) {
  return async (harness: "claude-code" | "codex", command: string, folder: string, session: string, tool = "Bash"): Promise<Said> => {
    const input = JSON.parse(recorded(harness, "pre-tool-use-bash", folder)) as { tool_input: Record<string, unknown> };
    const ran = await runHook(harness, JSON.stringify({ ...input, session_id: session, tool_name: tool, tool_input: { ...input.tool_input, command } }), home, [SHELL_GUARD], { STORYTREE_TEST_GUARD_MS: "60000" });
    assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
    return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: Said }).hookSpecificOutput;
  };
}

test("3.85 · the first hand-over of a pull request in a session, on Bash or PowerShell and on either harness, is refused naming the merge-ceremony and pre-merge-librarian-pass skills and telling the agent to hold the pull request and run the hand-over again; the same session's next hand-over of it passes, while another pull request or another session is refused", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, false);
    const folder = repository(dir, "site", ["merge-ceremony", "pre-merge-librarian-pass"]);
    const run = shell(home);
    const handover = (pr: number, flags = "") => `node ${path.join(folder, "packages", "base-dev-loop", "src", "watch.mjs")} handover ${pr} increment_77e5de8ec136${flags}`;

    const first = await run("claude-code", handover(101), folder, "session-a");
    assert.equal(first?.permissionDecision, "deny", "the first hand-over is refused");
    const reason = first?.permissionDecisionReason ?? "";
    assert.match(reason, /merge-ceremony/);
    assert.match(reason, /pre-merge-librarian-pass/);
    assert.match(reason, /`merge-ceremony` and `pre-merge-librarian-pass` skills now/, "two skills named: the plural");
    assert.match(reason, /draft/);
    assert.match(reason, /hold/);
    assert.match(reason, /again/i);
    assert.equal(await run("claude-code", handover(101), folder, "session-a"), undefined, "the same session's next hand-over of the same pull request passes");
    assert.equal(await run("claude-code", handover(101, " --keep-open"), folder, "session-a"), undefined, "--keep-open is the same hand-over");

    assert.equal((await run("claude-code", handover(102), folder, "session-a"))?.permissionDecision, "deny", "another pull request is refused again");
    assert.equal((await run("claude-code", handover(101), folder, "session-b"))?.permissionDecision, "deny", "another session is refused again");

    const powershell = await run("claude-code", `node "${path.join(folder, "packages", "base-dev-loop", "src", "watch.mjs")}" handover 103 increment_77e5de8ec136 --keep-open`, folder, "session-c", "PowerShell");
    assert.equal(powershell?.permissionDecision, "deny", "a quoted path, on PowerShell");
    assert.match(powershell?.permissionDecisionReason ?? "", /merge-ceremony/);
    assert.equal(await run("claude-code", `node "${path.join(folder, "packages", "base-dev-loop", "src", "watch.mjs")}" handover 103 increment_77e5de8ec136`, folder, "session-c", "PowerShell"), undefined);

    const codex = await run("codex", handover(104), folder, "session-d");
    assert.equal(codex?.permissionDecision, "deny", "Codex's Bash too");
    assert.match(codex?.permissionDecisionReason ?? "", /pre-merge-librarian-pass/);
    assert.equal(await run("codex", handover(104), folder, "session-d"), undefined);

    for (const command of ["gh pr create --title 'Hooks' --body 'x'", "gh pr create --draft --fill", `node ${path.join(folder, "packages", "base-dev-loop", "src", "watch.mjs")} status 105`])
      assert.equal(await run("claude-code", command, folder, "session-e"), undefined, `${command} goes ahead`);
  });
});

test("3.85 · the hand-over's refusal names only the skills the repository of the command's folder has, from a folder inside it, and with neither present the hand-over is not refused", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, false);
    const run = shell(home);
    const command = "node /elsewhere/packages/base-dev-loop/src/watch.mjs handover 201 increment_77e5de8ec136";

    const one = repository(dir, "one", ["merge-ceremony"]);
    mkdirSync(path.join(one, "packages", "inner"), { recursive: true });
    const said = await run("claude-code", command, path.join(one, "packages", "inner"), "session-a");
    assert.equal(said?.permissionDecision, "deny", "found from a folder inside the repository");
    assert.match(said?.permissionDecisionReason ?? "", /merge-ceremony/);
    assert.match(said?.permissionDecisionReason ?? "", /the `merge-ceremony` skill now/, "one skill named: the singular");
    assert.doesNotMatch(said?.permissionDecisionReason ?? "", /pre-merge-librarian-pass/, "a skill the repository lacks is not named");

    const other = repository(dir, "other", ["pre-merge-librarian-pass"]);
    const named = await run("claude-code", command, other, "session-a");
    assert.match(named?.permissionDecisionReason ?? "", /pre-merge-librarian-pass/);
    assert.doesNotMatch(named?.permissionDecisionReason ?? "", /merge-ceremony/);

    const bare = repository(dir, "bare", []);
    assert.equal(await run("claude-code", command, bare, "session-a"), undefined, "neither skill: no refusal");
    assert.equal(await run("claude-code", command, bare, "session-a"), undefined, "nor on the next");
  });
});
