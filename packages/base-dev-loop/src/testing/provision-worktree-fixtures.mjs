import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

export const script = fileURLToPath(new URL("../provision-worktree.mjs", import.meta.url));

export function run(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(command, args, { encoding: "utf8", windowsHide: true, ...options }, (error, stdout, stderr) => {
      resolve({
        status: error ? (typeof error.code === "number" ? error.code : 1) : 0, signal: error?.signal ?? null, stdout, stderr: stderr || (error?.message ?? ""),
      });
    });
  });
}

export function worktree(t, condition) {
  const root = mkdtempSync(path.join(tmpdir(), "provision-"));
  t.after(() => removeTemp(root));
  writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  mkdirSync(path.join(root, "packages", "library"), { recursive: true });
  writeFileSync(path.join(root, "packages", "library", "package.json"), "{}");
  if (condition === "fresh") return root;
  mkdirSync(path.join(root, "node_modules", ".pnpm"), { recursive: true });
  writeFileSync(path.join(root, "node_modules", ".modules.yaml"), "");
  const installedFrom = condition === "stale" ? "lockfileVersion: '8.0'\n" : "lockfileVersion: '9.0'\n";
  writeFileSync(path.join(root, "node_modules", ".pnpm", "lock.yaml"), installedFrom);
  if (condition !== "unlinked") mkdirSync(path.join(root, "packages", "library", "node_modules"));
  return root;
}

export function linkingInstall(calls) {
  return (root) => {
    calls.push(root);
    mkdirSync(path.join(root, "node_modules", ".pnpm"), { recursive: true });
    writeFileSync(path.join(root, "node_modules", ".modules.yaml"), "");
    writeFileSync(path.join(root, "node_modules", ".pnpm", "lock.yaml"), readFileSync(path.join(root, "pnpm-lock.yaml")));
    for (const dir of [root, ...["library", "keys"].map((name) => path.join(root, "packages", name))]) {
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
      } catch {
        continue;
      }
      mkdirSync(path.join(dir, "node_modules"), { recursive: true });
      for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
        mkdirSync(path.join(dir, "node_modules", name), { recursive: true });
      }
    }
    return { ok: true, code: 0 };
  };
}

export async function git(root, ...args) {
  const timeout = 60_000;
  const once = () => run("git", ["-c", "user.name=Provision test", "-c", "user.email=provision@example.test", "-c", "commit.gpgsign=false", ...args], {
    cwd: root, timeout,
  });
  let result = await once();
  if (result.status !== 0 && !result.signal && args[0] === "fetch") result = await once();
  const ended = result.signal ? `killed by ${result.signal}, its limit ${timeout / 1000} s` : `exit ${result.status}`;
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${ended}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  return result.stdout.trim();
}

export async function repoPair(t) {
  const remote = worktree(t, "current");
  await git(remote, "init", "--initial-branch=main");
  writeFileSync(path.join(remote, "version.txt"), "one\n");
  await git(remote, "add", "version.txt");
  await git(remote, "commit", "-m", "initial");
  const root = worktree(t, "current");
  await git(root, "init", "--initial-branch=main");
  await git(root, "config", "core.autocrlf", "false");
  await git(root, "remote", "add", "origin", remote);
  await git(root, "fetch", "origin", "main");
  await git(root, "reset", "--hard", "origin/main");
  return { root, remote };
}
