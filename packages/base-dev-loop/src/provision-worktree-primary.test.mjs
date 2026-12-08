import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { quietFor, removeTemp } from "@storytree/test-waits";

import { check, hookOutput, provision, serve } from "./provision-worktree.mjs";
import { git, linkingInstall, repoPair, run, script } from "./testing/provision-worktree-fixtures.mjs";

test("3.4 a clean primary behind origin is fetched and fast-forwarded at session start, then installed, so the tool server starts on current code", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(remote, "add", "pnpm-lock.yaml");
  await git(remote, "commit", "-m", "lockfile");
  await git(root, "fetch", "origin", "main");
  await git(root, "reset", "--hard", "origin/main");
  writeFileSync(path.join(remote, "version.txt"), "two\n");
  writeFileSync(path.join(remote, "pnpm-lock.yaml"), "lockfileVersion: '9.1'\n");
  await git(remote, "commit", "-am", "new record schema and a dependency");
  const head = await git(remote, "rev-parse", "HEAD");
  let installs = 0;
  const result = provision({ root, install: () => (installs++, { ok: true }) });
  assert.equal(hookOutput(result, root), "", "the session is told nothing: it starts current");
  assert.equal(await git(root, "rev-parse", "HEAD"), head, "the never-fetched remote commit is fetched and fast-forwarded to");
  assert.equal(readFileSync(path.join(root, "version.txt"), "utf8"), "two\n");
  assert.equal(installs, 1, "the fast-forward's new lockfile is installed");
});

test("3.4 the tool server, started beside the hook, fast-forwards a clean primary behind origin itself and starts", async (t) => {
  const { root, remote } = await repoPair(t);
  writeFileSync(path.join(remote, "version.txt"), "two\n");
  await git(remote, "commit", "-am", "new record schema");
  assert.equal(await serve({ root, start: async () => 17, log: () => {} }), 17);
  assert.equal(await git(root, "rev-parse", "HEAD"), await git(remote, "rev-parse", "HEAD"));
});

test("3.4 a held update lock makes the hook wait, then bring the primary up to date", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(remote, "commit", "--allow-empty", "-m", "new record schema");
  await git(root, "fetch", "origin", "main");
  const before = await git(root, "rev-parse", "HEAD");
  const lock = path.join(root, ".git", "storytree-fast-forward.lock");
  mkdirSync(lock);
  const hook = run(process.execPath, [script, "--hook", "--root", root]);
  let done = false;
  hook.then(() => (done = true));
  await quietFor(() => done, 400, "the hook finishing while the server's update holds the lock");
  assert.equal(await git(root, "rev-parse", "HEAD"), before, "nothing merges while the lock is held");
  rmSync(lock, { recursive: true });
  const finished = await hook;
  assert.equal(finished.stdout, "", finished.stdout);
  assert.equal(await git(root, "rev-parse", "HEAD"), await git(remote, "rev-parse", "HEAD"), finished.stderr);
});

test("3.4 an update lock left by a crashed start is taken over, so the primary is still brought up to date", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(remote, "commit", "--allow-empty", "-m", "new record schema");
  const lock = path.join(root, ".git", "storytree-fast-forward.lock");
  mkdirSync(lock);
  const crashed = new Date(Date.now() - 10 * 60_000);
  utimesSync(lock, crashed, crashed);
  assert.equal(hookOutput(provision({ root }), root), "");
  assert.equal(await git(root, "rev-parse", "HEAD"), await git(remote, "rev-parse", "HEAD"));
  assert.equal(existsSync(lock), false, "the lock is released after the update");
});

test("3.4 a clean primary whose fast-forward git refuses is left as it was and refused, saying why", async (t) => {
  const { root, remote } = await repoPair(t);
  writeFileSync(path.join(remote, "notes.txt"), "origin's\n");
  await git(remote, "add", "notes.txt");
  await git(remote, "commit", "-m", "notes");
  writeFileSync(path.join(root, "notes.txt"), "an untracked file the merge would overwrite\n");
  await git(root, "fetch", "origin", "main");
  const before = await git(root, "rev-parse", "HEAD");
  const result = provision({ root, install: () => assert.fail("updating the checkout comes first") });
  assert.match(result.message, /1 commit behind.*fast-forward failed/);
  assert.equal(await git(root, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(path.join(root, "notes.txt"), "utf8"), "an untracked file the merge would overwrite\n");
});

test("3.4 a storytree command's pre-command install never fast-forwards the primary", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(remote, "commit", "--allow-empty", "-m", "new record schema");
  await git(root, "fetch", "origin", "main");
  rmSync(path.join(root, "packages", "library", "node_modules"), { recursive: true });
  const before = await git(root, "rev-parse", "HEAD");
  check({ root, install: () => assert.fail("a behind primary is not installed") });
  assert.equal(await git(root, "rev-parse", "HEAD"), before);
});

test("3.4 a primary whose fetch fails names the gap at session start and refuses to serve until updated", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(remote, "commit", "--allow-empty", "-m", "new record schema");
  await git(root, "fetch", "origin", "main");
  await git(root, "remote", "set-url", "origin", path.join(root, "no-such-remote"));
  const before = await git(root, "rev-parse", "HEAD");
  const hook = await run(process.execPath, [script, "--hook", "--root", root]);
  assert.equal(hook.status, 0, "a warning must leave the session able to repair its checkout");
  assert.notEqual(hook.stdout, "", "the session is told about its stale checkout");
  const warning = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
  assert.ok(warning.includes(root));
  assert.match(warning, /1 commit behind.*origin\/main/);
  assert.match(warning, /fetching origin failed/i);
  assert.match(warning, /git pull --ff-only origin main && pnpm install/);
  assert.match(warning, /restart/i);
  const messages = [];
  const code = await serve({ root, start: () => assert.fail("a stale server must not start"), log: (message) => messages.push(message) });
  assert.equal(code, 1);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /1 commit behind/);
  assert.equal(await git(root, "rev-parse", "HEAD"), before, "a failed fetch never moves the checkout");

  await git(root, "merge", "--ff-only", "origin/main");
  assert.equal(hookOutput(provision({ root }), root), "", "an updated primary is silent");
  assert.equal(await serve({ root, start: async () => 17 }), 17, "the updated server can start");
});

test("3.4 a primary behind origin with local edits keeps them and is refused, saying why", async (t) => {
  const { root, remote } = await repoPair(t);
  writeFileSync(path.join(root, "version.txt"), "local edits\n");
  await git(remote, "commit", "--allow-empty", "-m", "new record schema");
  const before = await git(root, "rev-parse", "HEAD");
  const result = provision({ root, install: () => assert.fail("updating the checkout comes first") });
  assert.equal(result.ok, false);
  const warning = JSON.parse(hookOutput(result, root)).hookSpecificOutput.additionalContext;
  assert.match(warning, /1 commit behind/);
  assert.match(warning, /local edits, so it was not brought up to date/);
  assert.equal(await git(root, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(path.join(root, "version.txt"), "utf8"), "local edits\n");
});

test("3.4 a diverged primary keeps its edits and names local commits to reconcile", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(root, "commit", "--allow-empty", "-m", "local work");
  await git(remote, "commit", "--allow-empty", "-m", "new record schema");
  const before = await git(root, "rev-parse", "HEAD");
  const result = provision({ root, install: () => assert.fail("updating the checkout comes first") });
  assert.equal(result.ok, false);
  const warning = JSON.parse(hookOutput(result, root)).hookSpecificOutput.additionalContext;
  assert.match(warning, /1 commit behind/);
  assert.match(warning, /1 local commit/);
  assert.match(warning, /reconcile/i);
  assert.equal(await git(root, "rev-parse", "HEAD"), before);
});

test("3.4 a feature branch or linked worktree can serve while the primary is behind", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(remote, "commit", "--allow-empty", "-m", "new record schema");
  await git(root, "fetch", "origin", "main");
  await git(root, "switch", "-c", "feature");
  assert.equal(hookOutput(provision({ root }), root), "");
  assert.equal(await serve({ root, start: async () => 19 }), 19);

  const linked = path.join(root, "linked");
  await git(root, "worktree", "add", linked, "main");
  assert.equal(await serve({ root: linked, waitMs: 0, start: async () => 23 }), 23, "even a linked worktree on main is left alone");
});

async function submodule(t) {
  const { remote } = await repoPair(t);
  await git(remote, "add", "pnpm-lock.yaml", "packages");
  await git(remote, "commit", "-m", "the workspace");
  const outer = mkdtempSync(path.join(tmpdir(), "provision-outer-"));
  t.after(() => removeTemp(outer));
  await git(outer, "init", "--initial-branch=main");
  await git(outer, "-c", "protocol.file.allow=always", "submodule", "add", "-b", "main", remote, "storytree");
  await git(remote, "commit", "--allow-empty", "-m", "past the pin");
  return { root: path.join(outer, "storytree"), outer };
}

test("3.11 a storytree checkout that is another repository's submodule is never installed, updated or given the push check, and a storytree command there is refused in one line", async (t) => {
  const { root, outer } = await submodule(t);
  const pinned = await git(root, "rev-parse", "HEAD");
  const hooks = path.resolve(root, await git(root, "rev-parse", "--git-path", "hooks"), "pre-push");
  let installs = 0;
  const install = linkingInstall([]);
  const counted = (where) => (installs++, install(where));
  const result = provision({ root, install: counted });
  assert.equal(hookOutput(result, root), "", "the session start says nothing");
  const lines = [];
  assert.equal(check({ root, install: counted, log: (line) => lines.push(line) }), 1);
  assert.equal(installs, 0, "neither the session start nor the storytree command installs it");
  assert.equal(existsSync(path.join(root, "node_modules")), false);
  assert.equal(await serve({ root, waitMs: 0, start: async () => 29, log: () => {} }), 29, "the tool server starts without updating it");
  assert.equal(await git(root, "rev-parse", "HEAD"), pinned, "the pinned commit is not fast-forwarded");
  assert.equal(existsSync(hooks), false, "no push check is installed in it");
  const refusal = lines.at(-1);
  assert.ok(refusal.includes(root) && refusal.includes(path.basename(outer)), `it names the checkout and the repository holding it: ${refusal}`);
  assert.match(refusal, /submodule/);
  assert.equal(refusal.split("\n").length, 1);
});
