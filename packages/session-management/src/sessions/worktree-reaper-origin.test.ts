import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";

import { openActivityLog } from "../activity/index.js";
import { reapWorktrees } from "./index.js";

const DAY_MS = 24 * 60 * 60_000;

function secondsAgo(days: number): number {
  return Math.floor((Date.now() - days * DAY_MS) / 1000);
}

function headReflog(folder: string): string {
  return path.resolve(folder, git(folder, "rev-parse", "--git-path", "logs/HEAD").trim());
}

function dateReflog(folder: string, days: number, newestDays = days): void {
  const log = headReflog(folder);
  const entries = readFileSync(log, "utf8").trimEnd().split("\n");
  const dated = entries.map((entry, at) => entry.replace(/> \d+ /, `> ${secondsAgo(at === entries.length - 1 ? newestDays : days)} `));
  writeFileSync(log, `${dated.join("\n")}\n`);
}

function ageFile(file: string, days: number): void {
  const then = new Date(Date.now() - days * DAY_MS);
  utimesSync(file, then, then);
}

function ageHeadFile(folder: string, days: number): void {
  ageFile(path.resolve(folder, git(folder, "rev-parse", "--git-path", "HEAD").trim()), days);
}

function commitDated(folder: string, message: string, days: number): void {
  execFileSync("git", ["-c", "user.name=storytree test", "-c", "user.email=test@storytree.invalid", "commit", "-q", "--allow-empty", "-m", message], {
    cwd: folder,
    env: { ...process.env, GIT_COMMITTER_DATE: `${secondsAgo(days)} +0000` },
    stdio: "ignore",
  });
}

function withOrigin(dir: string): { repo: string; origin: string } {
  const repo = path.join(dir, "site");
  const origin = path.join(dir, "origin.git");
  git(dir, "init", "-q", "-b", "main", repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  return { repo, origin };
}

function unmergedTree(repo: string, name: string, push: boolean, committedDaysAgo = 0): string {
  const folder = path.join(repo, ".claude", "worktrees", name);
  git(repo, "worktree", "add", "-q", "-b", `claude/${name}`, folder, "main");
  commitDated(folder, `work on ${name}`, committedDaysAgo);
  if (push) git(folder, "push", "-q", "origin", `HEAD:refs/heads/claude/${name}`);
  return folder;
}

async function closedOut(log: Awaited<ReturnType<typeof openActivityLog>>, project: string, repo: string, folder: string): Promise<void> {
  const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
  const name = path.basename(folder);
  const branch = `claude/${name}`;
  await log.append(project, { ...here, session: `s-${name}`, folder: path.join(folder, "packages"), branch, kind: "file-edited", files: ["x.ts"] });
  await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: branch, open: false, how: "not-ahead" });
  await log.append(project, { ...here, session: `s-${name}`, folder, branch, kind: "closed-out", safe: true, why: "done", running: 0 });
}

const REAP_WATCH = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };

function observer(log: Awaited<ReturnType<typeof openActivityLog>>, project: string, repo: string) {
  return { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
}

test("4.18 after git gc, a clean worktree idle 8 days, or 100 days with its HEAD reflog emptied, whose every commit is on a non-main origin branch is removed with its branch and nothing is pushed; one with a commit on no origin branch, one whose HEAD moved 1 day ago though its reflog file is 8 days old, one with no HEAD reflog and one holding an untracked file stay, the last with nothing committed in it", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const { repo, origin } = withOrigin(dir);
      const idle = unmergedTree(repo, "idle", true);
      const unpushed = unmergedTree(repo, "unpushed", true);
      git(unpushed, "commit", "-q", "--allow-empty", "-m", "second, never pushed");
      const fresh = unmergedTree(repo, "fresh", true);
      const scratch = unmergedTree(repo, "scratch", true);
      writeFileSync(path.join(scratch, "scratch.txt"), "not committed\n");
      const headOfScratch = git(scratch, "rev-parse", "HEAD");
      const emptied = unmergedTree(repo, "emptied", true, 100);
      const unlogged = unmergedTree(repo, "unlogged", true, 100);
      for (const folder of [idle, unpushed, scratch]) dateReflog(folder, 8);
      dateReflog(fresh, 8, 1);
      dateReflog(emptied, 100);
      for (const folder of [emptied, unlogged]) ageHeadFile(folder, 100);
      git(repo, "-c", "gc.reflogExpire=90.days", "-c", "gc.reflogExpireUnreachable=30.days", "gc", "-q");
      assert.equal(readFileSync(headReflog(emptied), "utf8"), "", "git gc emptied the 100-day-old reflog");
      ageFile(headReflog(fresh), 8);
      rmSync(headReflog(unlogged));
      for (const folder of [idle, unpushed, fresh, scratch, emptied, unlogged]) await closedOut(log, project, repo, folder);
      const refsOnOrigin = git(origin, "for-each-ref");

      const reaped = await reapWorktrees(observer(log, project, repo), REAP_WATCH);

      assert.deepEqual([...reaped].sort(), [emptied, idle]);
      assert.equal(existsSync(idle), false, "the idle pushed worktree is deleted");
      assert.equal(git(repo, "branch", "--list", "--format=%(refname:short)", "claude/idle").trim(), "", "its branch is deleted");
      for (const kept of [unpushed, fresh, scratch, unlogged]) assert.equal(existsSync(kept), true, `${kept} stays`);
      assert.equal(git(repo, "branch", "--list", "--format=%(refname:short)", "claude/unpushed").trim(), "claude/unpushed");
      assert.equal(git(origin, "for-each-ref"), refsOnOrigin, "nothing is pushed to origin");
      assert.equal(git(scratch, "rev-parse", "HEAD"), headOfScratch, "nothing is committed in the untracked one");
      assert.equal(git(scratch, "status", "--porcelain"), "?? scratch.txt\n");
    });
  } finally {
    await log.close();
  }
});

test("4.18 an idle unmerged worktree whose branch origin no longer has stays though a stale origin/<branch> tracking ref says it does, while one origin still has is removed", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const { repo, origin } = withOrigin(dir);
      const live = unmergedTree(repo, "live", true);
      const stale = unmergedTree(repo, "stale", true);
      git(origin, "update-ref", "-d", "refs/heads/claude/stale");
      assert.equal(git(origin, "branch", "--list", "claude/stale").trim(), "", "origin has dropped the branch");
      git(repo, "rev-parse", "--verify", "refs/remotes/origin/claude/stale");
      for (const folder of [live, stale]) {
        dateReflog(folder, 8);
        await closedOut(log, project, repo, folder);
      }

      const reaped = await reapWorktrees(observer(log, project, repo), REAP_WATCH);

      assert.deepEqual(reaped, [live]);
      assert.equal(existsSync(stale), true, "the stale-tracked worktree stays");
      assert.equal(git(repo, "branch", "--list", "--format=%(refname:short)", "claude/stale").trim(), "claude/stale");
    });
  } finally {
    await log.close();
  }
});

test("4.18 an idle unmerged worktree whose commits are on origin stays when origin cannot be asked", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const { repo } = withOrigin(dir);
      const idle = unmergedTree(repo, "idle", true);
      dateReflog(idle, 8);
      await closedOut(log, project, repo, idle);
      git(repo, "remote", "set-url", "origin", path.join(dir, "nowhere.git"));

      const reaped = await reapWorktrees(observer(log, project, repo), REAP_WATCH);

      assert.deepEqual(reaped, []);
      assert.equal(existsSync(idle), true);
      assert.equal(git(repo, "branch", "--list", "--format=%(refname:short)", "claude/idle").trim(), "claude/idle");
    });
  } finally {
    await log.close();
  }
});
