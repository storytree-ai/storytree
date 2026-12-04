// Capability 5 · Claims
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "@storytree/project-and-caller/testing/folders";
import { claim, makeWorkspace, readClaims } from "./index.js";
import * as workspace from "./workspace.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";
import { WORDS, withWorld, worktrees, branches } from "../testing/workspace-world.js";

type FactoryAnswer = { ok: boolean; refused?: string; why?: string; folder?: string; branch?: string; base?: string };
const makeFactoryWorktree = (workspace as unknown as { makeFactoryWorktree: (...args: unknown[]) => Promise<FactoryAnswer> }).makeFactoryWorktree;

const inside = (folder: string) => existsSync(path.join(folder, ".claude")) ? readdirSync(path.join(folder, ".claude"), { recursive: true }) : [];

const verbNamed = (name: string) => WORKSPACE_FAMILIES[0]!.verbs.find((one) => one.command !== undefined && "name" in one.command && one.command.name === name)!;

function pushAhead(dir: string, origin: string, name: string, file: string): string {
  const clone = path.join(dir, name);
  git(dir, "clone", "--", origin, clone);
  writeFileSync(path.join(clone, file), `${file}\n`);
  git(clone, "add", ".");
  git(clone, "commit", "-m", file);
  git(clone, "push", "origin", "main");
  return git(clone, "rev-parse", "HEAD").trim();
}

function factoryClone(dir: string): { factory: string; origin: string } {
  const origin = path.join(dir, "factory-origin.git");
  const seed = path.join(dir, "factory-seed");
  const factory = path.join(dir, "factory");
  git(dir, "init", "--bare", "-b", "main", origin);
  mkdirSync(seed);
  git(seed, "init", "-b", "main");
  writeFileSync(path.join(seed, "FACTORY.md"), "factory\n");
  git(seed, "add", ".");
  git(seed, "commit", "-m", "first");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "origin", "main");
  git(dir, "clone", "--", origin, factory);
  return { factory, origin };
}

test("5.86 from inside a linked worktree, makeWorkspace with newWorktree makes a second worktree under the repository's .claude/worktrees from freshly fetched origin main on its own claude/ branch, claims the work there, keeps every claim held on the first branch, and still refuses held or already-yours work", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Email form", story: story.id })).id;
    const first = await park("email form");
    const second = await park("password reset");
    const third = await park("welcome page");
    const firstMade = await makeWorkspace(as("A"), first, "building the email form");
    assert.ok(firstMade.ok && firstMade.status === "ready", JSON.stringify(firstMade));
    const capabilityHere = await makeWorkspace(as("A", firstMade.folder), form, "building the form");
    assert.ok(capabilityHere.ok, JSON.stringify(capabilityHere));
    const heldOnFirst = (await readClaims(log, project)).filter((one) => one.branch === firstMade.branch);
    assert.equal(heldOnFirst.length, 2, "the increment and the capability are held on the first branch");
    const ahead = pushAhead(dir, path.join(dir, "origin.git"), "pusher", "AHEAD.md");

    const made = await makeWorkspace(as("A", firstMade.folder), second, "building the reset", {}, { newWorktree: true } as never);

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.equal(path.dirname(made.folder), path.join(site, ".claude", "worktrees"), "beside the first, not inside it");
    assert.notEqual(path.resolve(made.folder), path.resolve(firstMade.folder));
    assert.equal(git(made.folder, "rev-parse", "HEAD").trim(), ahead, "cut from origin's main as just fetched");
    assert.equal(git(made.folder, "rev-parse", "--abbrev-ref", "HEAD").trim(), made.branch);
    assert.match(made.branch, /^claude\//);
    assert.notEqual(made.branch, firstMade.branch);
    assert.ok(worktrees(site).includes(path.resolve(made.folder)), "git knows it as a worktree");
    const claims = await readClaims(log, project);
    assert.deepEqual(claims.filter((one) => one.branch === firstMade.branch), heldOnFirst, "every claim on the first branch is kept as it was");
    assert.deepEqual(claims.filter((one) => one.branch === made.branch).map(({ increment, session }) => ({ increment, session })), [{ increment: second, session: "A" }], "the new work is claimed on the new branch");

    const [before, branchesBefore] = [worktrees(site), branches(site)];
    assert.equal((await claim({ ...as("B"), branch: "codex/welcome" }, third, "wiring the welcome page")).ok, true);
    const held = await makeWorkspace(as("A", firstMade.folder), third, "again", {}, { newWorktree: true } as never);
    assert.ok(!held.ok && held.refused === "held" && held.holder.session === "B", JSON.stringify(held));
    const yours = await makeWorkspace(as("A", firstMade.folder), first, "again", {}, { newWorktree: true } as never);
    assert.ok(!yours.ok && yours.refused === "yours", JSON.stringify(yours));
    assert.deepEqual(worktrees(site), before, "no further worktree is made");
    assert.deepEqual(branches(site), branchesBefore, "no further branch is cut");

    const without = await makeWorkspace(as("A", firstMade.folder), await park("sign-in page"), "no switch");
    assert.ok(!without.ok && without.refused === "no-workspace", `without the switch the 5.19 refusal stands: ${JSON.stringify(without)}`);
  });
});

test("5.86 the workspace command with --new-worktree names the new folder, tells the session to call EnterWorktree with that path, and says the first worktree takes no edits until it is entered again", async () => {
  await withWorld(async ({ site, park, as }) => {
    const first = await park("email form");
    const second = await park("password reset");
    const firstMade = await makeWorkspace(as("A"), first, "building the email form");
    assert.ok(firstMade.ok && firstMade.status === "ready", JSON.stringify(firstMade));
    const before = worktrees(site);

    const answer = await WORKSPACE_FAMILIES[0]!.bare!.act({ work: second, reason: "building the reset", "despite-open-pulls": false, "despite-local-branches": false, "new-worktree": true } as never, as("A", firstMade.folder), WORDS);

    const added = worktrees(site).filter((one) => !before.includes(one));
    assert.equal(added.length, 1, "one worktree is made");
    assert.ok(answer.text.includes(`EnterWorktree with path ${JSON.stringify(added[0])}`), answer.text);
    assert.match(answer.text, /first worktree[^\n]*no edits[^\n]*entered again/i, answer.text);
  });
});

test("5.87 makeFactoryWorktree from a linked worktree whose session holds the increment adds a worktree of the factory clone inside the entered worktree's .claude/worktrees, on claude/<increment stem>-<hex>, at the factory's freshly fetched origin main, with a storytree symlink to the main checkout, and answers folder, branch and base", async () => {
  await withWorld(async ({ dir, log, project, site, park, as }) => {
    const increment = await park("email form");
    const made = await makeWorkspace(as("A"), increment, "building the email form");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    const { factory, origin } = factoryClone(dir);
    const ahead = pushAhead(dir, origin, "factory-pusher", "AHEAD.md");
    const [storytreeWorktrees, storytreeBranches, claimsBefore] = [worktrees(site), branches(site), await readClaims(log, project)];

    const answer = await makeFactoryWorktree(as("A", made.folder), increment, { factory });

    assert.ok(answer.ok === true, JSON.stringify(answer));
    const folder = answer.folder!;
    const branch = answer.branch!;
    assert.equal(path.dirname(folder), path.join(made.folder, ".claude", "worktrees"));
    const stem = increment.replace("_", "-");
    assert.match(branch, new RegExp(`^claude/${stem}-[0-9a-f]{6}$`));
    assert.equal(path.basename(folder), `factory-${branch.slice("claude/".length)}`);
    assert.equal(answer.base, "origin/main");
    assert.equal(git(folder, "rev-parse", "HEAD").trim(), ahead, "cut from the factory's origin main as just fetched");
    assert.equal(git(folder, "rev-parse", "--abbrev-ref", "HEAD").trim(), branch);
    assert.ok(existsSync(path.join(folder, "AHEAD.md")));
    assert.ok(worktrees(factory).includes(path.resolve(folder)), "the factory's git knows it");
    assert.ok(lstatSync(path.join(folder, "storytree")).isSymbolicLink(), "storytree is a symlink");
    assert.equal(realpathSync(path.join(folder, "storytree")), realpathSync(site), "pointing to the storytree main checkout");
    assert.deepEqual(worktrees(site), storytreeWorktrees, "the storytree repository gains no worktree");
    assert.deepEqual(branches(site), storytreeBranches, "nor a branch");
    assert.deepEqual(await readClaims(log, project), claimsBefore, "no claim changes");
    const common = git(made.folder, "rev-parse", "--path-format=absolute", "--git-common-dir").trim();
    writeFileSync(path.join(common, "info", "exclude"), ".claude/worktrees/\n");
    assert.equal(git(made.folder, "status", "--porcelain").includes("factory-"), false, "the entered worktree's git ignores it");
  });
});

test("5.87 makeFactoryWorktree is refused, making no worktree or branch in the factory clone, when the session does not hold the increment, from the main checkout, or when the factory folder has no origin", async () => {
  await withWorld(async ({ dir, log, project, site, park, as }) => {
    const increment = await park("email form");
    const other = await park("password reset");
    const unheld = await park("welcome page");
    const made = await makeWorkspace(as("A"), increment, "building the email form");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    const { factory } = factoryClone(dir);
    const alone = path.join(dir, "alone");
    mkdirSync(alone);
    git(alone, "init", "-b", "main");
    writeFileSync(path.join(alone, "README.md"), "alone\n");
    git(alone, "add", ".");
    git(alone, "commit", "-m", "first");
    assert.equal((await claim({ ...as("A"), folder: site, branch: "main" }, other, "from the main checkout")).ok, true);
    const [factoryWorktrees, factoryBranches, folders] = [worktrees(factory), branches(factory), inside(made.folder)];
    const claimsBefore = await readClaims(log, project);

    const cases = [
      ["another session holds it", await makeFactoryWorktree(as("B", made.folder), increment, { factory }), new RegExp(increment)],
      ["nobody holds it", await makeFactoryWorktree(as("A", made.folder), unheld, { factory }), new RegExp(unheld)],
      ["the main checkout", await makeFactoryWorktree(as("A", site), other, { factory }), /worktree/],
      ["no origin", await makeFactoryWorktree(as("A", made.folder), increment, { factory: alone }), /origin/],
    ] as const;
    for (const [what, refused, why] of cases) {
      assert.ok(!refused.ok && refused.refused === "no-workspace", `${what}: ${JSON.stringify(refused)}`);
      assert.match(refused.why ?? "", why, what);
    }

    assert.deepEqual(worktrees(factory), factoryWorktrees, "no factory worktree was made");
    assert.deepEqual(branches(factory), factoryBranches, "no factory branch was made");
    assert.deepEqual(branches(alone), ["main"]);
    assert.deepEqual(inside(made.folder), folders, "no folder was made under the entered worktree");
    assert.deepEqual(await readClaims(log, project), claimsBefore, "no claim changed");
  });
});

test("5.87 the workspace factory command makes the increment's factory worktree in the factory folder the settings name, and answers its folder and branch", async () => {
  await withWorld(async ({ dir, park, as }) => {
    const increment = await park("email form");
    const made = await makeWorkspace(as("A"), increment, "building the email form");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    const { factory } = factoryClone(dir);
    const previous = process.env.STORYTREE_FACTORY;
    process.env.STORYTREE_FACTORY = factory;
    try {
      const answer = await verbNamed("factory").act({ work: increment, reason: "building the factory side" } as never, as("A", made.folder), WORDS);

      const folders = readdirSync(path.join(made.folder, ".claude", "worktrees")).filter((name) => name.startsWith("factory-"));
      assert.equal(folders.length, 1, answer.text);
      const folder = path.join(made.folder, ".claude", "worktrees", folders[0]!);
      const branch = git(folder, "rev-parse", "--abbrev-ref", "HEAD").trim();
      assert.ok(worktrees(factory).includes(path.resolve(folder)));
      assert.ok(answer.text.includes(folder), answer.text);
      assert.ok(answer.text.includes(branch), answer.text);
    } finally {
      if (previous === undefined) delete process.env.STORYTREE_FACTORY;
      else process.env.STORYTREE_FACTORY = previous;
    }
  });
});
