import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";

import { openActivityLog } from "../activity/index.js";
import { projectFolder, recorded, runHook, storytreeHome, useHookBuild } from "../testing/hook-world.js";
import { UPKEEP } from "./index.js";

useHookBuild();

test("4.18 the look a hook's upkeep takes keeps a merged, closed-out worktree that holds a hook script a harness's settings register, and reaps an otherwise identical one that holds none", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      const repo = await projectFolder(dir, project, home);
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(path.join(repo, "a.txt"), "a\n");
      git(repo, "add", "a.txt");
      git(repo, "commit", "-q", "-m", "first");
      const trees = path.join(repo, ".claude", "worktrees");
      const [registered, plain] = ["registered", "plain"].map((name) => {
        git(repo, "worktree", "add", "-q", "-b", `claude/${name}`, path.join(trees, name), "main");
        return path.join(trees, name);
      }) as [string, string];

      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      for (const [session, folder] of [["s-registered", registered], ["s-plain", plain]] as const) {
        const branch = `claude/${path.basename(folder)}`;
        await log.append(project, { ...here, session, folder: path.join(folder, "packages"), branch, kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: branch, open: false, how: "not-ahead" });
        await log.append(project, { ...here, session, folder, branch, kind: "closed-out", safe: true, why: "merged", running: 0 });
      }

      const config = path.join(dir, "claude-config");
      const empty = path.join(dir, "empty");
      mkdirSync(config);
      mkdirSync(empty);
      const script = path.join(registered, "packages", "session-management", "dist", "storytree-hook.mjs");
      writeFileSync(path.join(config, "settings.json"), JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: "command", command: `node ${script} claude-code` }] }] } }));
      const env = { CLAUDE_CONFIG_DIR: config, CODEX_HOME: empty, PI_CODING_AGENT_DIR: empty, HOME: empty, USERPROFILE: empty };

      const ran = await runHook("claude-code", recorded("claude-code", "post-tool-use-bash", repo), home, [UPKEEP], env);
      assert.equal(ran.code, 0, ran.stderr);

      assert.equal(existsSync(plain), false, "a merged, closed-out worktree holding no registered hook script is reaped");
      assert.equal(existsSync(registered), true, "one holding a registered hook script stays");
      const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
      assert.equal(branches.includes("claude/plain"), false, "the reaped one's branch goes with it");
      assert.equal(branches.includes("claude/registered"), true);
    });
  } finally {
    await log.close();
    await dropTestProjects([project]);
  }
});
