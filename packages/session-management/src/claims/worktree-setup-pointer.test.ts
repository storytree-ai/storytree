import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { teardownState } from "./worktree-setup.js";

const MARK = "storytree-setup.json";
const DUE = JSON.stringify({ teardown: ["echo bye"] });

function worktreeWith(dir: string, name: string, dotGit: string | ((gitDir: string) => string)): { worktree: string; gitDir: string } {
  const worktree = path.join(dir, name);
  const gitDir = path.join(dir, `${name}-gits`, "worktree");
  mkdirSync(worktree, { recursive: true });
  mkdirSync(gitDir, { recursive: true });
  writeFileSync(path.join(worktree, ".git"), typeof dotGit === "string" ? dotGit : dotGit(gitDir));
  return { worktree, gitDir };
}

test("5.100 · a worktree's teardown marker is found in the git folder its .git file points at, however the pointer is spaced after the colon (several spaces, none) or written relative to the .git file's folder", async () => {
  await withTempDir((dir) => {
    const spaced = worktreeWith(dir, "spaced", (gitDir) => `gitdir:   ${gitDir}\n`);
    writeFileSync(path.join(spaced.gitDir, MARK), DUE);
    assert.equal(teardownState(spaced.worktree), "due", "several spaces after the colon");

    const relative = worktreeWith(dir, "relative", `gitdir: ../relative-gits/worktree\n`);
    writeFileSync(path.join(relative.gitDir, MARK), DUE);
    assert.equal(teardownState(relative.worktree), "due", "a relative pointer is read from the .git file's folder");

    const tight = worktreeWith(dir, "tight", (gitDir) => `gitdir:${gitDir}\n`);
    writeFileSync(path.join(tight.gitDir, MARK), DUE);
    assert.equal(teardownState(tight.worktree), "due", "no space after the colon");
  });
});

test("5.100 · a worktree whose .git file has nothing after the colon has no teardown marker: the worktree's own folder is not read as its git folder", async () => {
  await withTempDir((dir) => {
    const blank = worktreeWith(dir, "blank", "gitdir:   \n");
    writeFileSync(path.join(blank.worktree, MARK), DUE);
    assert.equal(teardownState(blank.worktree), "none");
  });
});
