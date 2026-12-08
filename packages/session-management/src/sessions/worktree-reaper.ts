import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";

import { runGit } from "../activity/git.js";
import { due, projectTempFile, type MergeContext } from "../claims/merges.js";
import { startTeardown, teardownState } from "../claims/worktree-setup.js";
import { registeredHookScripts } from "../hooks/registered.js";
import { readSessions } from "./sessions.js";
import { changedAt, foldersInUse, gitWithin, headMovedAt, holdsUnknownContent, inside, linkedWorktrees, mainCheckout, reachableObjects, unlistedFolders, type Git, type Worktree } from "./worktree-leftovers.js";

export interface ReapWatch {
  readonly everyMs?: number;
  readonly protect?: readonly string[];
  readonly empty?: (trash: string) => void;
  readonly budgetMs?: number;
  readonly idleMs?: number;
  readonly nameOf?: (pid: number, timeoutMs: number) => string;
  readonly kill?: (pid: number) => void;
  readonly inUse?: () => readonly string[] | undefined;
}

const EVERY_MS = 60_000;
const BUDGET_MS = 3_000;
const IDLE_MS = 24 * 60 * 60_000;
const UNMERGED_IDLE_MS = 7 * IDLE_MS;
const RELEASE_MS = 2_000;
const RETRY_STOP_MS = 500;
const PROBE_MS = 200;
const TRASH = "storytree-reaped";

export async function reapWorktrees(context: MergeContext, watch: ReapWatch = {}): Promise<string[]> {
  if (!due(`${context.project}-worktrees`, watch.everyMs ?? EVERY_MS)) return [];
  const budgetMs = watch.budgetMs ?? BUDGET_MS;
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd, timeout: budgetMs }).trim();
  let trees: Worktree[];
  let checkout: string | undefined;
  let trash: string;
  let main: string;
  try {
    const listing = git(context.folder, "worktree", "list", "--porcelain");
    trees = linkedWorktrees(listing);
    checkout = mainCheckout(listing);
    trash = path.join(path.resolve(context.folder, git(context.folder, "rev-parse", "--git-common-dir")), TRASH);
    main = mainLine(context.folder, git);
  } catch {
    return [];
  }
  const protect = [context.folder, ...(watch.protect ?? defaultProtected())];
  const leftovers = checkout === undefined ? [] : unlistedFolders(path.join(checkout, ".claude", "worktrees"), trees.map((tree) => tree.folder)).filter((folder) => !protect.some((kept) => inside(folder, kept)));
  const users = await context.log.lines(context.project, { within: trees.map((tree) => tree.folder), latestBy: ["session"], omit: ["command", "files", "transcript"] });
  const sessions = users.length === 0 ? [] : await readSessions(context.log, context.project, { of: users.map((line) => line.session) });
  const inUse = (watch.inUse ?? foldersInUse)();
  const candidates = trees.filter((tree) => {
    if (tree.locked || protect.some((kept) => inside(tree.folder, kept))) return false;
    if (inUse?.some((cwd) => inside(tree.folder, cwd) && !inside(path.join(tree.folder, ".pgtest", "data"), cwd))) return false;
    const users = sessions.filter((session) => session.worktrees.some((folder) => inside(tree.folder, folder)));
    return users.length > 0 && users.every((session) => session.closeOut?.verified === true || session.archived || (inUse !== undefined && (session.state === "ended" || session.state === "gone")));
  });
  const looked = lookedAt(context.project);
  candidates.sort((a, b) => (looked[a.folder] ?? 0) - (looked[b.folder] ?? 0));
  const deadline = Date.now() + budgetMs;
  const reaped: Worktree[] = [];
  const listGit = gitWithin(budgetMs);
  const asked = originTips(context.folder, deadline);
  for (const tree of candidates) {
    if (Date.now() > deadline) break;
    looked[tree.folder] = Date.now();
    try {
      const torn = teardownState(tree.folder);
      if (torn !== "done" && git(tree.folder, "status", "--porcelain") !== "") continue;
      if (!inMain(tree.folder, main, git) && !(idleLongEnough(tree.folder, listGit) && onOrigin(tree.folder, asked, listGit))) continue;
      if (torn === "due") startTeardown(tree.folder);
      if (torn === "due" || torn === "running") continue;
      const server = await stopTestServer(tree.folder, deadline, watch.nameOf ?? processName, watch.kill ?? killProcess);
      if (server === "running") continue;
      mkdirSync(trash, { recursive: true });
      await renameReleased(tree.folder, trash, server === "stopped" ? Date.now() + RELEASE_MS : Math.min(Date.now() + RELEASE_MS, deadline));
      reaped.push(tree);
    } catch {
    }
  }
  if (checkout !== undefined) reaped.push(...(await sweepLeftovers(context, leftovers, { checkout, trash, deadline, budgetMs, idleMs: watch.idleMs ?? IDLE_MS })));
  remember(context.project, looked, trees);
  const quietly = (...args: string[]) => {
    try {
      git(context.folder, ...args);
    } catch {
    }
  };
  if (reaped.length > 0) quietly("worktree", "prune");
  for (const { branch } of reaped) if (branch !== undefined) quietly("branch", "-D", branch);
  try {
    if (existsSync(trash) && readdirSync(trash).length > 0) (watch.empty ?? emptyInBackground)(trash);
  } catch {
  }
  return reaped.map((tree) => tree.folder);
}

function inMain(folder: string, main: string, git: (cwd: string, ...args: string[]) => string): boolean {
  try {
    git(folder, "merge-base", "--is-ancestor", "HEAD", main);
    return true;
  } catch {
    return false;
  }
}

function idleLongEnough(folder: string, git: Git): boolean {
  return Date.now() - headMovedAt(folder, git) >= UNMERGED_IDLE_MS;
}

function originTips(folder: string, deadline: number): () => readonly string[] {
  let tips: readonly string[] | undefined;
  let failure: unknown;
  return () => {
    if (failure !== undefined) throw failure;
    if (tips === undefined) {
      try {
        const git = gitWithin(Math.max(1, deadline - Date.now()));
        const lines = git(folder, ["ls-remote", "--heads", "origin"]).split(/\r?\n/);
        const shas = [...new Set(lines.map((line) => line.split("\t")[0] ?? "").filter((sha) => /^[0-9a-f]{40,64}$/.test(sha)))];
        const checked = shas.length === 0 ? [] : git(folder, ["cat-file", "--batch-check"], shas.join("\n") + "\n").split(/\r?\n/);
        tips = shas.filter((_, index) => / commit /.test(checked[index] ?? ""));
      } catch (error) {
        failure = error;
        throw error;
      }
    }
    return tips;
  };
}

function onOrigin(folder: string, tips: () => readonly string[], git: Git): boolean {
  if (git(folder, ["rev-list", "--count", "HEAD", "--not", "--remotes=origin"]) !== "0") return false;
  const known = tips();
  if (known.length === 0) return false;
  return git(folder, ["rev-list", "--count", "HEAD", "--not", ...known]) === "0";
}

async function sweepLeftovers(context: MergeContext, folders: readonly string[], pass: { checkout: string; trash: string; deadline: number; budgetMs: number; idleMs: number }): Promise<Worktree[]> {
  if (folders.length === 0) return [];
  const inUse = foldersInUse();
  if (inUse === undefined) return [];
  const since = Date.now() - pass.idleMs;
  const idle = folders.filter((folder) => !inUse.some((cwd) => inside(folder, cwd)) && changedAt(folder) < since);
  if (idle.length === 0) return [];
  const written = await context.log.lines(context.project, { within: idle, since: new Date(since).toISOString(), latestBy: ["folder"], omit: ["command", "files", "transcript"] });
  const git = gitWithin(pass.budgetMs);
  let gitDir: string;
  try {
    gitDir = path.resolve(pass.checkout, git(pass.checkout, ["rev-parse", "--git-common-dir"]));
  } catch {
    return [];
  }
  let objects: Set<string> | undefined;
  const reachable = () => (objects ??= reachableObjects(pass.checkout, git));
  const swept: Worktree[] = [];
  for (const folder of idle) {
    if (Date.now() > pass.deadline) break;
    if (written.some((line) => line.folder !== undefined && inside(folder, line.folder))) continue;
    try {
      if (holdsUnknownContent(folder, pass.checkout, gitDir, git, reachable)) continue;
      mkdirSync(pass.trash, { recursive: true });
      renameSync(folder, path.join(pass.trash, `${path.basename(folder)}-${Date.now()}`));
      swept.push({ folder: path.resolve(folder), locked: false });
    } catch {
    }
  }
  return swept;
}

async function renameReleased(folder: string, trash: string, until: number): Promise<void> {
  for (;;) {
    try {
      renameSync(folder, path.join(trash, `${path.basename(folder)}-${Date.now()}`));
      return;
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function stopTestServer(folder: string, deadline: number, nameOf: (pid: number, timeoutMs: number) => string, kill: (pid: number) => void): Promise<"none" | "stopped" | "running"> {
  let pid: number;
  let port: number;
  try {
    const lines = readFileSync(path.join(folder, ".pgtest", "data", "postmaster.pid"), "utf8").split(/\r?\n/);
    pid = Number(lines[0]);
    port = Number(lines[3]);
  } catch {
    return "none";
  }
  let postgres = isPostgres(pid, deadline, nameOf);
  while (postgres === "unknown") {
    if (Date.now() > deadline) return "running";
    await new Promise((resolve) => setTimeout(resolve, 50));
    postgres = isPostgres(pid, deadline, nameOf);
  }
  if (!postgres) return "none";
  let tried = 0;
  while (isAlive(pid)) {
    if (Date.now() > deadline) return "running";
    if (Date.now() - tried >= RETRY_STOP_MS) {
      try {
        kill(pid);
      } catch {
      }
      tried = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  while (Number.isInteger(port) && port > 0 && !(await refuses(port, Math.min(PROBE_MS, Math.max(1, deadline - Date.now()))))) {
    if (Date.now() > deadline) return "running";
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return "stopped";
}

function refuses(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (refused: boolean) => {
      socket.destroy();
      resolve(refused);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(false));
    socket.once("error", (error: NodeJS.ErrnoException) => done(error.code === "ECONNREFUSED"));
  });
}

function killProcess(pid: number): void {
  if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore", timeout: 3_000, windowsHide: true });
  else process.kill(pid, "SIGQUIT");
}

function isPostgres(pid: number, deadline: number, nameOf: (pid: number, timeoutMs: number) => string): boolean | "unknown" {
  if (!isAlive(pid)) return false;
  try {
    return /postgres/i.test(nameOf(pid, Math.max(1, deadline - Date.now())));
  } catch {
    return isAlive(pid) ? "unknown" : false;
  }
}

function processName(pid: number, timeoutMs: number): string {
  if (process.platform === "linux") return readFileSync(`/proc/${pid}/comm`, "utf8");
  const run = (command: string, args: string[]) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: timeoutMs, windowsHide: true });
  if (process.platform === "win32") return run("tasklist", ["/fi", `PID eq ${pid}`, "/fo", "csv", "/nh"]);
  return run("ps", ["-p", String(pid), "-o", "comm="]);
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function mainLine(cwd: string, git: (cwd: string, ...args: string[]) => string): string {
  for (const line of ["origin/HEAD", "origin/main"]) {
    try {
      return git(cwd, "rev-parse", "--abbrev-ref", line);
    } catch {
    }
  }
  return "main";
}

function defaultProtected(): string[] {
  return [...registeredHookScripts(), ...(process.argv[1] === undefined ? [] : [process.argv[1]])];
}

function lookedAt(project: string): Record<string, number> {
  try {
    const stored = JSON.parse(readFileSync(lookedFile(project), "utf8")) as unknown;
    return typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function remember(project: string, looked: Record<string, number>, trees: readonly Worktree[]): void {
  try {
    writeFileSync(lookedFile(project), JSON.stringify(Object.fromEntries(trees.flatMap((tree) => (looked[tree.folder] === undefined ? [] : [[tree.folder, looked[tree.folder]]])))));
  } catch {
  }
}

function lookedFile(project: string): string {
  return projectTempFile("storytree-worktrees-", project, ".json");
}

export const EMPTY_TRASH = "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 3 })";

function emptyInBackground(trash: string): void {
  const child = spawn(process.execPath, ["-e", EMPTY_TRASH, trash], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}
