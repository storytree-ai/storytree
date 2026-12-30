import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import * as provisionWorktree from "./provision-worktree.mjs";
import { check, hookOutput, provision, serve } from "./provision-worktree.mjs";
import { git, linkingInstall, run, script, worktree } from "./testing/provision-worktree-fixtures.mjs";

test("3.1 a worktree that is installed and current is left alone", (t) => {
  const root = worktree(t, "current");
  let calls = 0;
  const result = provision({ root, install: () => (calls++, { ok: true }) });
  assert.equal(calls, 0);
  assert.equal(result.ok, true);
  assert.equal(hookOutput(result, root), "", "a healthy session is told nothing");
});

test("3.7 a worktree gets the push check as the pre-push hook its repository's worktrees share, and a pre-push hook someone else installed is left as it was", (t) => {
  const root = worktree(t, "current");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "start");
  const hook = path.resolve(root, git("rev-parse", "--git-path", "hooks"), "pre-push");
  const lines = [];
  assert.equal(provision({ root, install: () => ({ ok: true }), log: (line) => lines.push(line) }).ok, true);
  const text = readFileSync(hook, "utf8");
  assert.ok(text.indexOf("/packages/repo-checks/src/door/push-check.mjs") !== -1, "the hook runs the pushing checkout's push check, in the repository checks' package");
  assert.ok(lines.some((line) => line.includes("push check installed")), lines.join("\n"));
  const installed = readFileSync(hook, "utf8");
  const said = lines.length;
  provision({ root, install: () => ({ ok: true }), log: (line) => lines.push(line) });
  assert.equal(lines.length, said, "a current hook is left alone, and nothing is said");
  assert.equal(readFileSync(hook, "utf8"), installed);
  const linked = `${root}-linked`;
  t.after(() => removeTemp(linked));
  git("worktree", "add", "-q", linked);
  const shared = path.resolve(linked, execFileSync("git", ["rev-parse", "--git-path", "hooks"], { cwd: linked, encoding: "utf8" }).trim(), "pre-push");
  assert.equal(realpathSync.native(shared), realpathSync.native(hook), "a linked worktree runs the same hook");
  writeFileSync(hook, "#!/bin/sh\necho someone else's\n");
  provision({ root, install: () => ({ ok: true }), log: (line) => lines.push(line) });
  assert.equal(readFileSync(hook, "utf8"), "#!/bin/sh\necho someone else's\n");
  assert.ok(lines.at(-1)?.includes("someone else's"), lines.join("\n"));
  assert.ok(existsSync(hook));
});

test("3.13 · a worktree gets the commit check as the pre-commit hook its repository's worktrees share, leaving someone else's pre-commit hook as it was", (t) => {
  assert.equal(typeof provisionWorktree.installCommitHook, "function", "provision-worktree.mjs exports installCommitHook");
  const root = worktree(t, "current");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("commit", "-q", "--allow-empty", "-m", "start");
  const hook = path.resolve(root, git("rev-parse", "--git-path", "hooks"), "pre-commit");
  assert.equal(provision({ root, install: () => ({ ok: true }) }).ok, true);
  assert.ok(existsSync(hook), "provisioning installs the pre-commit hook");
  assert.match(readFileSync(hook, "utf8"), /# storytree commit check/);

  mkdirSync(path.join(root, "docs", "design", "x"), { recursive: true });
  writeFileSync(path.join(root, "docs", "design", "x", "tree.png"), "bytes");
  git("add", "docs/design/x/tree.png");
  const refused = spawnSync("git", ["commit", "-q", "-m", "evidence"], { cwd: root, encoding: "utf8" });
  assert.notEqual(refused.status, 0, "the installed hook refuses a commit staging evidence media");
  assert.match(refused.stderr, /evidence bucket/, refused.stderr);
  assert.equal(git("rev-list", "--count", "HEAD"), "1", "nothing was committed");
  git("rm", "-q", "--cached", "docs/design/x/tree.png");
  mkdirSync(path.join(root, "docs", "design", "x", "inputs"), { recursive: true });
  writeFileSync(path.join(root, "docs", "design", "x", "inputs", "frame.png"), "bytes");
  git("add", "docs/design/x/inputs/frame.png");
  const passed = spawnSync("git", ["commit", "-q", "-m", "input"], { cwd: root, encoding: "utf8" });
  assert.equal(passed.status, 0, passed.stderr);

  const linked = `${root}-linked`;
  t.after(() => removeTemp(linked));
  git("worktree", "add", "-q", linked);
  const shared = path.resolve(linked, execFileSync("git", ["rev-parse", "--git-path", "hooks"], { cwd: linked, encoding: "utf8" }).trim(), "pre-commit");
  assert.equal(realpathSync.native(shared), realpathSync.native(hook), "a linked worktree runs the same hook");

  rmSync(hook);
  const fallback = path.join(root, "elsewhere", "evidence-check.mjs");
  const installed = provisionWorktree.installCommitHook({ root, fallback });
  assert.match(installed, /installed/);
  const text = readFileSync(hook, "utf8");
  assert.ok(text.includes("/packages/repo-checks/src/door/evidence-check.mjs"), "the hook runs the committing checkout's evidence check");
  assert.ok(text.includes(fallback.replaceAll("\\", "/")), "and falls back to the path it was given");
  assert.match(text, /--staged/);

  writeFileSync(hook, "#!/bin/sh\necho someone else's\n");
  const left = provisionWorktree.installCommitHook({ root, fallback });
  assert.match(left, /someone else's/);
  assert.equal(readFileSync(hook, "utf8"), "#!/bin/sh\necho someone else's\n");
});

test("3.2 a fresh, a stale and an unlinked worktree each get installed", (t) => {
  for (const condition of ["fresh", "stale", "unlinked"]) {
    const root = worktree(t, condition);
    const ran = [];
    const result = provision({ root, install: (where) => (ran.push(where), { ok: true }) });
    assert.deepEqual(ran, [root], `${condition}: one install, in the worktree`);
    assert.equal(result.ok, true, condition);
    assert.equal(result.condition, condition);
    assert.equal(hookOutput(result, root), "", `${condition}: a successful install is silent`);
  }
});

test("3.3 a failed install is retried once, and if it still fails the agent is told which condition and where to run pnpm install", (t) => {
  for (const condition of ["fresh", "stale", "unlinked"]) {
    const root = worktree(t, condition);
    let calls = 0;
    const result = provision({ root, install: () => (calls++, { ok: false, code: 1 }) });
    assert.equal(calls, 2, `${condition}: tried twice`);
    assert.equal(result.ok, false);
    const context = JSON.parse(hookOutput(result, root)).hookSpecificOutput;
    assert.equal(context.hookEventName, "SessionStart");
    assert.ok(context.additionalContext.includes(root), "it names the worktree");
    assert.match(context.additionalContext, /pnpm install/);
    assert.match(context.additionalContext, new RegExp(condition, "i"), `it names the condition: ${condition}`);
  }

  const root = worktree(t, "fresh");
  let calls = 0;
  const result = provision({ root, install: () => ({ ok: ++calls === 2, code: 1 }) });
  assert.equal(result.ok, true);
});

test("3.1 as a session-start hook it exits 0 and says nothing on a healthy worktree", async (t) => {
  const root = worktree(t, "current");
  const hook = await run(process.execPath, [script, "--hook", "--root", root]);
  assert.equal(hook.status, 0, hook.stderr);
  assert.equal(hook.stdout, "");
});

function electronPackage(root, { fails = false } = {}) {
  const dir = path.join(root, "node_modules", ".pnpm", "electron@44.4.5", "node_modules", "electron");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "electron", version: "44.4.5" }));
  writeFileSync(
    path.join(dir, "install.js"),
    `const fs = require("node:fs"), path = require("node:path");
fs.appendFileSync(path.join(__dirname, "runs"), "x");
${fails ? 'console.error("download failed"); process.exit(1);' : ""}
fs.mkdirSync(path.join(__dirname, "dist"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "dist", "electron"), "");
fs.writeFileSync(path.join(__dirname, "path.txt"), "electron");
`,
  );
  return dir;
}

const runsOf = (dir) => {
  try {
    return readFileSync(path.join(dir, "runs"), "utf8").length;
  } catch {
    return 0;
  }
};

test("3.5 an installed worktree whose Electron has no binary gets it from Electron's installer, once", (t) => {
  const root = worktree(t, "current");
  const electron = electronPackage(root);
  let installs = 0;
  const result = provision({ root, install: () => (installs++, { ok: true }) });
  assert.equal(result.ok, true);
  assert.equal(installs, 0, "the worktree is current: no pnpm install");
  assert.equal(runsOf(electron), 1, "Electron's install.js ran");
  assert.equal(readFileSync(path.join(electron, "path.txt"), "utf8"), "electron");
  assert.equal(hookOutput(result, root), "", "a fetched binary is silent");

  provision({ root });
  assert.equal(runsOf(electron), 1, "a binary already there is left alone");
});

test("3.5 a failed Electron fetch is named in the log but never fails the session", (t) => {
  const root = worktree(t, "current");
  const electron = electronPackage(root, { fails: true });
  const lines = [];
  const result = provision({ root, log: (line) => lines.push(line) });
  assert.equal(runsOf(electron), 1);
  assert.equal(result.ok, true);
  assert.equal(hookOutput(result, root), "");
  assert.ok(lines.some((line) => line.includes(electron) && /electron/i.test(line)), lines.join("\n"));
});

function addKeysDependency(root) {
  mkdirSync(path.join(root, "packages", "keys"));
  writeFileSync(path.join(root, "packages", "keys", "package.json"), JSON.stringify({ name: "@storytree/keys" }));
  const library = { name: "@storytree/library", dependencies: { "@storytree/keys": "workspace:*" } };
  writeFileSync(path.join(root, "packages", "library", "package.json"), JSON.stringify(library));
}

test("3.17 · a worktree whose package under factory/plugins/ lacks a dependency its package.json names is installed, as for one under packages/", (t) => {
  const root = worktree(t, "current");
  for (const [folder, manifest] of [["packages/keys", { name: "@storytree/keys" }], ["factory/plugins/voice", { name: "@storytree/voice", dependencies: { "@storytree/keys": "workspace:*" } }]]) {
    mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(path.join(root, folder, "package.json"), JSON.stringify(manifest));
  }
  const lines = [];
  assert.equal(check({ root, install: () => ({ ok: true, code: 0 }), log: (line) => lines.push(line) }), 1, lines.join("\n"));
  assert.match(lines.at(-1) ?? "", /@storytree\/voice → @storytree\/keys/);

  const ran = [];
  const install = (where) => {
    ran.push(where);
    mkdirSync(path.join(where, "factory", "plugins", "voice", "node_modules", "@storytree", "keys"), { recursive: true });
    return { ok: true, code: 0 };
  };
  assert.equal(check({ root, install }), 0);
  assert.deepEqual(ran, [root]);
  provision({ root, install });
  assert.deepEqual(ran, [root], "once linked, nothing is installed again");
});

test("3.2 before a storytree command, an uninstalled worktree is installed and the command runs", async (t) => {
  for (const condition of ["fresh", "unlinked"]) {
    const root = worktree(t, condition);
    const ran = [];
    assert.equal(check({ root, install: linkingInstall(ran) }), 0, condition);
    assert.deepEqual(ran, [root], `${condition}: one install, in the worktree`);
  }
  const current = await run(process.execPath, [script, "--check", "--root", worktree(t, "current")]);
  assert.equal(current.status, 0);
  assert.equal(current.stdout + current.stderr, "", "an installed worktree runs the command with nothing said");
});

test("3.3 before a storytree command, a worktree its install cannot fix is refused in one line with the command that installs it", (t) => {
  for (const condition of ["fresh", "unlinked"]) {
    const root = worktree(t, condition);
    const lines = [];
    assert.equal(check({ root, install: () => ({ ok: false, code: 1 }), log: (line) => lines.push(line) }), 1, condition);
    const refusal = lines.at(-1);
    assert.ok(refusal.includes(root), `${condition}: it names the worktree`);
    assert.match(refusal, /node packages\/base-dev-loop\/src\/provision-worktree\.mjs/, `${condition}: it names the fix`);
    assert.equal(refusal.split("\n").length, 1, `${condition}: in one line`);
  }
  const root = worktree(t, "current");
  addKeysDependency(root);
  const lines = [];
  assert.equal(check({ root, install: () => ({ ok: true, code: 0 }), log: (line) => lines.push(line) }), 1);
  assert.ok(lines.at(-1).includes("@storytree/keys"), "it names the package the install lacks");
});

for (const condition of ["current", "stale"]) {
  test(`3.2 before a storytree command, a ${condition} worktree missing a package's workspace link is reinstalled and the command runs`, (t) => {
    const root = worktree(t, condition);
    addKeysDependency(root);
    const ran = [];
    assert.equal(check({ root, install: linkingInstall(ran) }), 0);
    assert.deepEqual(ran, [root], "one install, in the worktree");
    let calls = 0;
    provision({ root, install: () => (calls++, { ok: true }) });
    assert.equal(calls, 0, "the next session-start hook finds nothing to do");
  });
}

test("3.2 missing root workspace links are reinstalled even after a package's missing link is repaired", async (t) => {
  const root = worktree(t, "current");
  writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: "storytree", devDependencies: { "@storytree/library": "workspace:*" },
  }));
  addKeysDependency(root);
  mkdirSync(path.join(root, "packages", "library", "node_modules", "@storytree", "keys"), { recursive: true });

  const lines = [];
  assert.equal(check({ root, install: () => ({ ok: true }), log: (line) => lines.push(line) }), 1, "an install that links nothing leaves it refused");
  assert.match(lines.at(-1), /storytree → @storytree\/library/);

  let calls = 0;
  const result = provision({ root, install: (where) => {
    assert.equal(where, root);
    calls++;
    mkdirSync(path.join(root, "node_modules", "@storytree", "library"), { recursive: true });
    return { ok: true };
  } });
  assert.equal(calls, 1, "the session-start hook reinstalls the missing root link");
  assert.equal(result.condition, "behind");
  assert.equal(hookOutput(result, root), "");
  const repaired = await run(process.execPath, [script, "--check", "--root", root]);
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.equal(repaired.stdout + repaired.stderr, "");
});

test("the tool server starts in a fresh worktree once the session-start install has finished", async (t) => {
  const root = worktree(t, "fresh");
  let started = 0;
  const serving = serve({ root, start: () => (started++, Promise.resolve(0)), pollMs: 5 });
  await quietFor(() => started > 0, 50, "the tool server starting before the install");
  mkdirSync(path.join(root, "node_modules", ".pnpm"), { recursive: true });
  writeFileSync(path.join(root, "node_modules", ".pnpm", "lock.yaml"), "lockfileVersion: '9.0'\n");
  mkdirSync(path.join(root, "packages", "library", "node_modules"));
  writeFileSync(path.join(root, "node_modules", ".modules.yaml"), "");
  assert.equal(await serving, 0);
  assert.equal(started, 1);
});

const slashed = (text) => text.replaceAll("\\", "/");
const naming = (pid) => new RegExp(`\\b${pid}\\b`);
const lockIn = (gitDir) => path.join(gitDir, "storytree-install.lock");
const leftIn = (gitDir) => readdirSync(gitDir).filter((name) => name.startsWith("storytree-install"));
const textOf = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const holderOf = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).pid : "no lock");

async function gitWorktree(t, condition) {
  const root = worktree(t, condition);
  await git(root, "init", "--initial-branch=work");
  const gitDir = await git(root, "rev-parse", "--absolute-git-dir");
  return { root, gitDir, lockFile: lockIn(gitDir) };
}

async function together(t, { failing = "" } = {}) {
  const { root, gitDir, lockFile } = await gitWorktree(t, "fresh");
  const report = mkdtempSync(path.join(tmpdir(), "provision-report-"));
  t.after(() => removeTemp(report));
  const child = fileURLToPath(new URL("./testing/provision-worktree-child.mjs", import.meta.url));
  const runs = [];
  const start = (name) => runs.push(run(process.execPath, ["--import", import.meta.resolve("tsx"), child, root, report, name], { timeout: 90_000 }));
  const installs = () => textOf(path.join(report, "installs")).split("\n").filter(Boolean).map((line) => line.split(" "));
  const installers = () => installs().map(([name]) => name);
  const ended = (name) => existsSync(path.join(report, `${name}.result`));
  const said = () => textOf(path.join(report, "second.log"));
  let first, namedWhileWaiting, held;
  try {
    start("first");
    await waitUntil(() => installs().length > 0, 30_000, "the first provision to be installing");
    first = Number(installs()[0][1]);
    start("second");
    namedWhileWaiting = () => said().split("\n").filter((line) => naming(first).test(line));
    await waitUntil(() => namedWhileWaiting().length > 0 || installers().includes("second") || ended("second"), 30_000, "the second provision to say it waits");
    assert.deepEqual(installers(), ["first"], `the second does not install while the first is installing\n${said()}`);
    await quietFor(() => installers().length > 1 || ended("second"), 300, "the second provision going on while the first still installs");
    held = holderOf(lockFile);
  } finally {
    writeFileSync(path.join(report, "go.part"), failing);
    renameSync(path.join(report, "go.part"), path.join(report, "go"));
    await Promise.all(runs);
  }
  const results = [];
  for (const [index, name] of ["first", "second"].entries()) {
    assert.ok(ended(name), `the ${name} provision finished: ${(await runs[index]).stderr}`);
    results.push(JSON.parse(readFileSync(path.join(report, `${name}.result`), "utf8")));
  }
  assert.equal(held, first, "while it installs, the lock names the first provision's process");
  return { gitDir, installers: installers(), results, waiting: namedWhileWaiting(), said: said() };
}

test("3.19 · two provisions started together in one fresh worktree install it once: the second says once that it waits, naming the first's pid, both succeed and no lock is left", async (t) => {
  const { gitDir, installers, results, waiting, said } = await together(t);
  assert.deepEqual(installers, ["first"], "one install in total");
  assert.deepEqual(results.map(({ ok, code }) => ({ ok, code })), [{ ok: true, code: 0 }, { ok: true, code: 0 }], said);
  assert.equal(waiting.length, 1, `the waiter says it once\n${said}`);
  assert.match(waiting[0], /wait/i);
  assert.deepEqual(leftIn(gitDir), [], "no lock is left behind");
});

test("3.19 · when the first's install fails, its lock is held through the retry and then released, and the provision waiting for it installs the worktree itself", async (t) => {
  const { gitDir, installers, results, said } = await together(t, { failing: "first" });
  assert.deepEqual(installers, ["first", "first", "second"], said);
  assert.deepEqual(results.map(({ ok, code }) => ({ ok, code })), [{ ok: false, code: 1 }, { ok: true, code: 0 }], said);
  assert.deepEqual(leftIn(gitDir), [], "no lock is left behind");
});

test("3.19 · an install that throws releases its lock, and the next provision installs", async (t) => {
  const { root, gitDir, lockFile } = await gitWorktree(t, "fresh");
  const lock = { waitMs: 500, pollMs: 10 };
  let held;
  const throwing = () => {
    held = holderOf(lockFile);
    throw new Error("the install blew up");
  };
  assert.throws(() => provision({ root, install: throwing, lock }), /the install blew up/);
  assert.equal(held, process.pid, "the install ran holding the lock");
  assert.deepEqual(leftIn(gitDir), [], "the lock is released");
  const ran = [];
  const next = provision({ root, install: linkingInstall(ran), lock });
  assert.equal(next.ok, true, next.message);
  assert.deepEqual(ran, [root]);
});

test("3.19 · a lock whose process has ended is taken over at once, though just made, and released after the install", async (t) => {
  const { root, gitDir, lockFile } = await gitWorktree(t, "fresh");
  const gone = spawnSync(process.execPath, ["-e", ""], { windowsHide: true }).pid;
  writeFileSync(lockFile, JSON.stringify({ pid: gone }));
  const ran = [];
  const result = provision({ root, install: linkingInstall(ran), lock: { waitMs: 500, pollMs: 10 } });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(ran, [root]);
  assert.deepEqual(leftIn(gitDir), [], "the dead holder's lock is gone");
});

function assertGaveUp(result, lines, lockFile) {
  assert.equal(result.ok, false);
  assert.equal(result.code, 1);
  assert.match(result.message, naming(process.pid), "it names the holder's pid");
  assert.ok(slashed(result.message).includes(slashed(lockFile)), `it names the lock file ${lockFile}: ${result.message}`);
  assert.ok(lines.some((line) => line.includes(result.message)), `the message is logged: ${lines.join("\n")}`);
}

test("3.19 · a live holder is never overtaken, however old its lock: at the wait's limit a linked worktree's waiter gives up without installing, naming the pid and the lock file in its own git folder", async (t) => {
  const { root: primary } = await gitWorktree(t, "fresh");
  await git(primary, "add", "-A");
  await git(primary, "commit", "-q", "-m", "start");
  const root = `${primary}-linked`;
  t.after(() => removeTemp(root));
  await git(primary, "worktree", "add", "-q", root);
  const lockFile = lockIn(await git(root, "rev-parse", "--absolute-git-dir"));
  const theirs = JSON.stringify({ pid: process.pid });
  writeFileSync(lockFile, theirs);
  const longAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  utimesSync(lockFile, longAgo, longAgo);
  const ran = [];
  const lines = [];
  const result = provision({ root, install: linkingInstall(ran), log: (line) => lines.push(line), lock: { waitMs: 200, pollMs: 10 } });
  assert.deepEqual(ran, [], "nothing is installed under a live holder");
  assertGaveUp(result, lines, lockFile);
  assert.equal(textOf(lockFile), theirs, "the holder's lock is left as it was");
});

function noteLock(electron, lockFile) {
  appendFileSync(
    path.join(electron, "install.js"),
    `if (fs.existsSync(${JSON.stringify(lockFile)})) fs.copyFileSync(${JSON.stringify(lockFile)}, path.join(__dirname, "lock-seen"));\n`,
  );
  return electron;
}

test("3.19 · Electron's binary is fetched only under the same lock, waiting for a live holder, while an installed worktree with nothing missing ignores a held lock", async (t) => {
  const { root, gitDir, lockFile } = await gitWorktree(t, "current");
  const electron = noteLock(electronPackage(root), lockFile);
  const theirs = JSON.stringify({ pid: process.pid });
  const lock = { waitMs: 200, pollMs: 10 };
  let installs = 0;
  const lines = [];
  const attempt = () => provision({ root, install: () => (installs++, { ok: true }), log: (line) => lines.push(line), lock });

  writeFileSync(lockFile, theirs);
  const refused = attempt();
  assert.equal(runsOf(electron), 0, "Electron's installer does not run under another's lock");
  assertGaveUp(refused, lines, lockFile);
  assert.equal(textOf(lockFile), theirs);

  rmSync(lockFile);
  assert.equal(attempt().ok, true);
  assert.equal(runsOf(electron), 1);
  assert.equal(holderOf(path.join(electron, "lock-seen")), process.pid, "the fetch ran holding the lock");
  assert.deepEqual(leftIn(gitDir), []);

  writeFileSync(lockFile, theirs);
  lines.length = 0;
  const healthy = attempt();
  assert.equal(healthy.ok, true, healthy.message);
  assert.equal(installs, 0);
  assert.equal(runsOf(electron), 1);
  assert.equal(textOf(lockFile), theirs);
  assert.ok(!lines.some((line) => naming(process.pid).test(line)), `nothing is waited for: ${lines.join("\n")}`);
});

test("3.19 · a fresh worktree's Electron fetch runs under the same lock as its install", async (t) => {
  const { root, gitDir, lockFile } = await gitWorktree(t, "fresh");
  let electron;
  const install = (where) => {
    linkingInstall([])(where);
    electron = noteLock(electronPackage(where), lockFile);
    return { ok: true, code: 0 };
  };
  assert.equal(provision({ root, install, lock: { waitMs: 500, pollMs: 10 } }).ok, true);
  assert.equal(runsOf(electron), 1);
  assert.equal(holderOf(path.join(electron, "lock-seen")), process.pid, "the fetch ran holding the lock");
  assert.deepEqual(leftIn(gitDir), []);
});
