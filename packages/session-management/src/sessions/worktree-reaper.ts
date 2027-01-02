import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";

import { runGit } from "../activity/git.js";
import { due, projectTempFile, type MergeContext } from "../activity/index.js";
import { startTeardown, teardownState } from "../claims/worktree-setup.js";
import { readSessions } from "./sessions.js";
import { changedAt, foldersInUse, gitWithin, headMovedAt, holdsUnknownContent, inside, linkedWorktrees, mainCheckout, reachableObjects, unlistedFolders, type Git, type Worktree } from "./worktree-leftovers.js";

export interface ProcessFacts {
  readonly name: string;
  readonly startedAt: number;
  readonly command: string;
}

interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface ReapWatch {
  readonly everyMs?: number;
  readonly protect?: readonly string[];
  readonly empty?: (trash: string) => void;
  readonly budgetMs?: number;
  readonly idleMs?: number;
  readonly processOf?: (pid: number, timeoutMs: number) => ProcessFacts;
  readonly kill?: (pid: number) => void;
  readonly inUse?: () => readonly string[] | undefined;
  readonly clock?: Clock;
}

const EVERY_MS = 60_000;
const BUDGET_MS = 3_000;
const IDLE_MS = 24 * 60 * 60_000;
const UNMERGED_IDLE_MS = 7 * IDLE_MS;
const RELEASE_MS = 2_000;
const RETRY_STOP_MS = 500;
const PROBE_MS = 200;
const TRASH = "storytree-reaped";
const REAL_TIME: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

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
  const clock = watch.clock ?? REAL_TIME;
  const deadline = clock.now() + budgetMs;
  const reaped: Worktree[] = [];
  const listGit = gitWithin(budgetMs);
  const asked = originTips(context.folder, deadline, clock);
  for (const tree of candidates) {
    if (clock.now() > deadline) break;
    looked[tree.folder] = Date.now();
    try {
      const torn = teardownState(tree.folder);
      if (torn !== "done" && git(tree.folder, "status", "--porcelain") !== "") continue;
      if (!inMain(tree.folder, main, git) && !(idleLongEnough(tree.folder, listGit) && onOrigin(tree.folder, asked, listGit))) continue;
      if (torn === "due") startTeardown(tree.folder);
      if (torn === "due" || torn === "running") continue;
      const server = await stopTestServer(tree.folder, deadline, clock, watch.processOf ?? processFacts, watch.kill ?? killProcess);
      if (server === "running") continue;
      mkdirSync(trash, { recursive: true });
      await renameReleased(tree.folder, trash, server === "stopped" ? clock.now() + RELEASE_MS : Math.min(clock.now() + RELEASE_MS, deadline), clock);
      reaped.push(tree);
    } catch {
    }
  }
  if (checkout !== undefined) reaped.push(...(await sweepLeftovers(context, leftovers, { checkout, trash, deadline, clock, budgetMs, idleMs: watch.idleMs ?? IDLE_MS })));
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

function originTips(folder: string, deadline: number, clock: Clock): () => readonly string[] {
  let tips: readonly string[] | undefined;
  let failure: unknown;
  return () => {
    if (failure !== undefined) throw failure;
    if (tips === undefined) {
      try {
        const git = gitWithin(Math.max(1, deadline - clock.now()));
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

async function sweepLeftovers(context: MergeContext, folders: readonly string[], pass: { checkout: string; trash: string; deadline: number; clock: Clock; budgetMs: number; idleMs: number }): Promise<Worktree[]> {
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
    if (pass.clock.now() > pass.deadline) break;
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

async function renameReleased(folder: string, trash: string, until: number, clock: Clock): Promise<void> {
  for (;;) {
    try {
      renameSync(folder, path.join(trash, `${path.basename(folder)}-${Date.now()}`));
      return;
    } catch (error) {
      if (clock.now() > until) throw error;
      await clock.sleep(50);
    }
  }
}

async function stopTestServer(folder: string, deadline: number, clock: Clock, processOf: (pid: number, timeoutMs: number) => ProcessFacts, kill: (pid: number) => void): Promise<"none" | "stopped" | "running"> {
  let lines: string[];
  try {
    lines = readFileSync(path.join(folder, ".pgtest", "data", "postmaster.pid"), "utf8").split(/\r?\n/);
  } catch {
    return "none";
  }
  const pid = Number(lines[0]);
  const port = Number(lines[3]);
  let signalled = false;
  let tried = 0;
  while (isAlive(pid)) {
    if (clock.now() > deadline) return "running";
    if (Date.now() - tried >= RETRY_STOP_MS) {
      const own = isOwnPostmaster(pid, lines, deadline, clock, processOf);
      if (own === false) break;
      if (own === true) {
        signalled = true;
        try {
          kill(pid);
        } catch {
        }
        tried = Date.now();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!signalled) return "none";
  while (Number.isInteger(port) && port > 0 && !(await refuses(port, Math.min(PROBE_MS, Math.max(1, deadline - clock.now()))))) {
    if (clock.now() > deadline) return "running";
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

const START_EARLY_MS = 60_000;
const START_LATE_MS = 2_000;

function isOwnPostmaster(pid: number, lines: readonly string[], deadline: number, clock: Clock, processOf: (pid: number, timeoutMs: number) => ProcessFacts): boolean | "unknown" {
  if (!isAlive(pid)) return false;
  const dataDir = lines[1];
  const startedSec = Number(lines[2]);
  if (dataDir === undefined || dataDir === "" || lines[2] === undefined || lines[2].trim() === "" || !Number.isFinite(startedSec)) return false;
  let facts: ProcessFacts;
  try {
    facts = processOf(pid, Math.max(1, deadline - clock.now()));
  } catch {
    return isAlive(pid) ? "unknown" : false;
  }
  if (!/postgres/i.test(facts.name)) return false;
  if (facts.startedAt < startedSec * 1000 - START_EARLY_MS || facts.startedAt > startedSec * 1000 + START_LATE_MS) return false;
  const fold = (text: string) => {
    const slashed = text.replaceAll("\\", "/");
    return process.platform === "win32" ? slashed.toLowerCase() : slashed;
  };
  const named = new RegExp(`(?<![^\\s"'=])${fold(dataDir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![^\\s"'])`);
  return named.test(fold(facts.command));
}

function processFacts(pid: number, timeoutMs: number): ProcessFacts {
  if (process.platform === "linux") {
    const name = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
    const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    const booted = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
    if (!Number.isFinite(ticks) || !Number.isFinite(booted)) throw new Error(`no start time for ${pid}`);
    return { name, command, startedAt: (booted + ticks / 100) * 1000 };
  }
  const run = (command: string, args: string[]) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: timeoutMs, windowsHide: true });
  if (process.platform === "win32") {
    const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; $p.Name; $p.CreationDate.ToUniversalTime().ToString('o'); $p.CommandLine`;
    const [name = "", created = "", command = ""] = run("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]).split(/\r?\n/);
    const startedAt = Date.parse(created);
    if (name.trim() === "" || Number.isNaN(startedAt)) throw new Error(`no facts for ${pid}`);
    return { name: name.trim(), startedAt, command: command.trim() };
  }
  const row = /^\s*(?:(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+))\s+(\S.*)$/.exec(run("ps", ["-p", String(pid), "-o", "etime=", "-o", "args="]).split(/\r?\n/)[0] ?? "");
  if (row === null) throw new Error(`no facts for ${pid}`);
  const [, days, hours, minutes, seconds, command = ""] = row;
  const elapsed = ((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds);
  return { name: path.basename(command.split(" ")[0] ?? ""), startedAt: Date.now() - elapsed * 1000, command };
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
  return process.argv[1] === undefined ? [] : [process.argv[1]];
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
