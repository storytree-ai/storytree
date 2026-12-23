import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";

import { nestedFactoryCheckouts, sessionFolder } from "./factory-checkout.js";

test("3.36 · a checkout that is itself the factory's, its folder or a git worktree of it, is not taken to stand for a factory worktree in its .claude/worktrees folder: a folder inside that worktree is read as itself and the checkout has no nested one to compare, unlike a project's checkout with the same layout", async () => {
  await withTempDir(async (dir) => {
    const repository = (name: string) => {
      const folder = path.join(dir, name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, ".gitignore"), ".claude/worktrees/\n");
      git(folder, "init", "-q");
      git(folder, "add", ".");
      git(folder, "commit", "-q", "-m", name);
      return folder;
    };
    const factory = repository("factory");
    const project = repository("project");
    const lane = path.join(dir, "factory-lane");
    git(factory, "worktree", "add", "-q", "--detach", lane, "HEAD");
    const nestedIn = (checkout: string, name: string) => {
      const worktree = path.join(checkout, ".claude", "worktrees", name);
      git(factory, "worktree", "add", "-q", "--detach", worktree, "HEAD");
      const inner = path.join(worktree, "plugins");
      mkdirSync(inner, { recursive: true });
      return { worktree, inner };
    };
    const seen = (checkout: string, inner: string) => ({ folder: sessionFolder(inner, factory), nested: nestedFactoryCheckouts(checkout, factory) });

    const inProject = nestedIn(project, "in-project");
    assert.deepEqual(seen(project, inProject.inner), { folder: project, nested: [inProject.worktree] }, "a project's checkout stands for the worktree");
    const inFactory = nestedIn(factory, "in-factory");
    assert.deepEqual(seen(factory, inFactory.inner), { folder: inFactory.inner, nested: [] }, "the factory is the project");
    const inLane = nestedIn(lane, "in-lane");
    assert.deepEqual(seen(lane, inLane.inner), { folder: inLane.inner, nested: [] }, "a factory worktree is the checkout");
  });
});
