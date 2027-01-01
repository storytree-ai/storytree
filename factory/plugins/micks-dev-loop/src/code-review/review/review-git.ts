import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, posix, resolve as resolvePath } from "node:path";

import { movedBase } from "@storytree/base-dev-loop/repeat-new-tests";
import type { PluginPlan, PluginPlanHeld } from "@storytree/library";
import { pluginPlan, pluginPlanHeld } from "@storytree/plugin-loader/factory";

import { diffSince, foreignTo, type Git, type Mark } from "./loop.js";
import { diffFiles } from "./review-returns.js";
import type { Base, PluginReader, WorktreeChange } from "./review-types.js";

export function branchDiff(cwd: string, base = branchBase(cwd)?.ref): string {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let from = "HEAD";
  try {
    if (base !== undefined) from = git("merge-base", base, "HEAD").trim();
  } catch {
  }
  return git("diff", movedBase(cwd, from));
}

export function checkoutOf(folder: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  } catch {
    return folder;
  }
}

export function branchFiles(cwd: string): string[] {
  return [...branchDiff(cwd).matchAll(/^\+\+\+ b\/(.+?)\t?$/gm)].map((one) => one[1]!);
}

export function worktreeChange(cwd: string): WorktreeChange {
  const git: Git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const fallback = branchBase(cwd);
  const base = heldBase(git, fallback) ?? fallback;
  let mark: Mark | undefined;
  try {
    const head = git("rev-parse", "HEAD").trim();
    let from = head;
    try {
      if (base !== undefined) from = git("merge-base", base.ref, "HEAD").trim();
    } catch {
    }
    mark = { head, from };
  } catch {
  }
  const parted = mark;
  if (mark !== undefined) mark = { ...mark, from: movedBase(cwd, mark.from) };
  const up = git("rev-parse", "--show-cdup").trim();
  return {
    diff: branchDiff(cwd, base?.ref),
    ...(base === undefined ? {} : { base }),
    ...(mark === undefined ? {} : { mark }),
    root: up === "" ? cwd : resolvePath(cwd, up),
    since: (earlier) => diffSince(git, earlier, (commit) => git("diff", movedBase(cwd, commit))),
    foreign: (earlier) => foreignTo(git, parted, earlier),
  };
}

export function capabilityNumberOf(title: string): string | undefined {
  return /^(\d+) · /.exec(title)?.[1];
}

export function planChanges({ diff, root, mark }: Pick<WorktreeChange, "diff" | "root" | "mark">): { plugin: string; numbers: string[]; titles: string[] }[] {
  if (root === undefined || mark === undefined) return [];
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const stated = (contract: PluginPlan["capabilities"][number]["contracts"][number]) => JSON.stringify([contract.title, contract.description]);
  const contractsOf = (plan: Pick<PluginPlan, "capabilities">) => new Map(plan.capabilities.map(({ title, contracts }) => [capabilityNumberOf(title), JSON.stringify(contracts.map(stated).sort())]));
  return [...new Set(diffFiles(diff).flatMap((file) => /^((?:factory\/)?plugins\/[^/]+)\//.exec(file)?.[1] ?? []))].flatMap((at) => {
    const plugin = posix.basename(at);
    const factory = join(root, posix.dirname(posix.dirname(at)));
    try {
      const file = pluginPlanHeld(factory, plugin)?.file;
      if (file === undefined) return [];
      const path = `${at}/${file.replaceAll("\\", "/")}`;
      const parted: Pick<PluginPlan, "capabilities"> = git("ls-tree", mark.from, "--", path) === "" ? { capabilities: [] } : JSON.parse(git("show", `${mark.from}:${path}`));
      const current = pluginPlan(factory, plugin)!;
      const before = contractsOf(parted);
      const now = contractsOf(current);
      const numbers = [...new Set([...before.keys(), ...now.keys()])].filter((number) => number !== undefined).filter((number) => before.get(number) !== now.get(number));
      const was = new Set(parted.capabilities.flatMap(({ contracts }) => contracts.map(stated)));
      const titles = current.capabilities.flatMap(({ contracts }) => contracts).filter((contract) => !was.has(stated(contract))).map(({ title }) => title);
      return [{ plugin, numbers, titles }];
    } catch {
      return [];
    }
  });
}

export function heldRef(cwd: string): string | undefined {
  const git: Git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  return heldBase(git, branchBase(cwd))?.ref;
}

function heldBase(git: Git, fallback: Base | undefined): Base | undefined {
  if (fallback === undefined) return undefined;
  try {
    const ahead = git("rev-list", "--topo-order", "--parents", "HEAD", "--not", fallback.ref).split("\n").filter((line) => line !== "").map((line) => line.split(" "));
    const order = new Map(ahead.map(([commit], at) => [commit!, at]));
    const roots = ahead.filter(([, ...parents]) => parents.every((parent) => !order.has(parent))).map(([commit]) => commit!);
    if (roots.length === 0) return undefined;
    const own = (() => { try { return git("symbolic-ref", "--quiet", "--short", "HEAD").trim(); } catch { return undefined; } })();
    const ownId = own === undefined ? undefined : incrementOfBranch(own);
    const head = git("rev-parse", "HEAD").trim();
    const upstream = pushedUpstream(git, own);
    const made = madeOn(git, own);
    const refs = git("for-each-ref", "--format=%(refname)", ...roots.map((root) => `--contains=${root}`), "refs/remotes/origin").split("\n")
      .filter((ref) => ref !== "" && ref !== "refs/remotes/origin/HEAD")
      .map((ref) => ref.replace(/^refs\/remotes\//, ""))
      .filter((ref) => ref !== fallback.ref && ref !== `origin/${own}` && ref !== upstream && (ownId === undefined || incrementOfBranch(ref) !== ownId));
    const parted = git("merge-base", fallback.ref, "HEAD").trim();
    let nearest: { ref: string; at: number } | undefined;
    for (const ref of refs) {
      const meeting = git("merge-base", ref, "HEAD").trim();
      if (meeting === head || made.has(meeting)) continue;
      const at = order.get(meeting);
      if (at !== undefined && holds(git, meeting, parted) && (nearest === undefined || at < nearest.at)) nearest = { ref, at };
    }
    return nearest === undefined ? undefined : { ref: nearest.ref };
  } catch {
    return undefined;
  }
}

function madeOn(git: Git, own: string | undefined): Set<string> {
  if (own === undefined) return new Set();
  try {
    const log = git("reflog", "show", "--format=%H %gs", `refs/heads/${own}`).split("\n").filter((line) => line !== "").map((line) => ({ line, commit: line.split(" ")[0]! }));
    return new Set(log.flatMap(({ line, commit }, at) => {
      if (/^\S+ (am: |commit\b|cherry-pick: (?!fast-forward$)|revert: |(merge|pull)\b.*: Merge made by )/.test(line)) return [commit];
      const onto = /^\S+ (?:rebase|pull)\b.*\(finish\): .* onto (\S+)$/.exec(line)?.[1];
      if (onto === undefined) return [];
      return git("rev-list", commit, "--not", onto, ...log.slice(at + 1, at + 2).map((older) => older.commit)).split("\n").filter((made) => made !== "");
    }));
  } catch {
    return new Set();
  }
}

function pushedUpstream(git: Git, own: string | undefined): string | undefined {
  try {
    const upstream = git("rev-parse", "--abbrev-ref", "@{upstream}").trim();
    const started = git("reflog", "show", "--format=%H", `refs/heads/${own}`).split("\n").filter((line) => line !== "").at(-1);
    const firstOwn = git("rev-list", "--reverse", `${started}..HEAD`).split("\n").find((line) => line !== "");
    if (firstOwn === undefined) return undefined;
    git("merge-base", "--is-ancestor", firstOwn, upstream);
    return upstream;
  } catch {
    return undefined;
  }
}

function holds(git: Git, meeting: string, parted: string): boolean {
  try {
    git("merge-base", "--is-ancestor", parted, meeting);
    return true;
  } catch {
    return false;
  }
}

export function changeFolder(cwd: string, branch: string | undefined, increment?: string): string {
  const git = (...args: string[]): string => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      return "";
    }
  };
  if (branch === undefined) {
    if (increment === undefined) return cwd;
    const id = increment.replace(/^increment_/, "").toLowerCase();
    if (incrementOfBranch(git("symbolic-ref", "--quiet", "--short", "HEAD").trim()) === id) return cwd;
    const folders: string[] = [];
    for (const entry of git("worktree", "list", "--porcelain").split(/\n\n+/)) {
      const lines = entry.split("\n");
      const at = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
      const carried = lines.find((line) => line.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
      if (at !== undefined && carried !== undefined && incrementOfBranch(carried) === id) folders.push(at);
    }
    if (folders.length > 1) throw new Error(`Several worktrees of ${cwd}'s repository are on branches carrying ${increment}'s id (${folders.join(", ")}): run the brief from the increment's worktree, or give its diff.`);
    return folders[0] ?? cwd;
  }
  const current = git("symbolic-ref", "--quiet", "--short", "HEAD").trim();
  if (current === branch) return cwd;
  const named = incrementOfBranch(branch) ?? increment?.replace(/^increment_/, "").toLowerCase();
  if (named !== undefined && incrementOfBranch(current) === named) return cwd;
  for (const entry of git("worktree", "list", "--porcelain").split(/\n\n+/)) {
    const lines = entry.split("\n");
    const folder = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (folder !== undefined && lines.includes(`branch refs/heads/${branch}`)) return folder;
  }
  throw new Error(`The increment's change is on branch ${branch}, and no worktree of ${cwd}'s repository is on it: run the brief from the increment's worktree, or give its diff.`);
}

export function factoryPlugins(factory: string, increment: string, also: readonly string[] = [], drill?: boolean): PluginReader {
  const id = increment.replace(/^increment_/, "");
  let found: { folder: string; change?: WorktreeChange } | { unread: string } | { crossed: string } | undefined;
  const folder = (): typeof found => {
    const git = (...args: string[]): string | undefined => {
      try {
        return execFileSync("git", args, { cwd: factory, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      } catch {
        return undefined;
      }
    };
    const list = git("worktree", "list", "--porcelain");
    if (list === undefined) return { unread: `the factory folder ${factory} is no git repository` };
    const store = commonDir(factory);
    const named = also.find((other) => store !== undefined && commonDir(other) === store);
    if (named !== undefined) return { folder: named };
    if (drill === true) return { crossed: `the drill was given no checkout of the factory repo at ${factory}, so it reads none of its code` };
    const current = git("symbolic-ref", "--quiet", "--short", "HEAD")?.trim();
    if (current !== undefined && incrementOfBranch(current) === id) return { folder: factory };
    for (const entry of list.split(/\n\n+/)) {
      const lines = entry.split("\n");
      const at = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
      const branch = lines.find((line) => line.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
      if (at !== undefined && branch !== undefined && incrementOfBranch(branch) === id) return { folder: at };
    }
    const branch = git("for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes")?.split("\n").find((ref) => incrementOfBranch(ref) === id);
    if (branch !== undefined) return { unread: `no worktree of the factory repo at ${factory} is on a branch carrying ${increment}'s id, though ${branch} carries it` };
    return { crossed: `no worktree or branch of the factory repo at ${factory} carries ${increment}'s id, so the change edits none of its code` };
  };
  return (plugin) => {
    found ??= folder();
    if ("unread" in found! || "crossed" in found!) return found;
    const read = found!;
    read.change ??= worktreeChange(read.folder);
    return { folder: read.folder, change: read.change, ...pluginPlans(read.folder, plugin) };
  };
}

export function pluginPlans(factory: string, plugin: string): { plan?: PluginPlan; held?: PluginPlanHeld } {
  let plan: PluginPlan | undefined;
  let held: PluginPlanHeld | undefined;
  try {
    plan = pluginPlan(factory, plugin);
    held = pluginPlanHeld(factory, plugin);
  } catch {
  }
  return { ...(plan === undefined ? {} : { plan }), ...(held === undefined ? {} : { held }) };
}

export function factoryHalf(factory: string, increment: string, own: readonly string[]): string | undefined {
  const id = increment.replace(/^increment_/, "").toLowerCase();
  const git = (...args: string[]): string | undefined => {
    try {
      return execFileSync("git", args, { cwd: factory, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      return undefined;
    }
  };
  const list = git("worktree", "list", "--porcelain");
  if (list === undefined) return undefined;
  const store = commonDir(factory);
  if (own.some((folder) => commonDir(folder) === store)) return undefined;
  for (const entry of list.split(/\n\n+/)) {
    const lines = entry.split("\n");
    const at = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    const branch = lines.find((line) => line.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
    if (at !== undefined && branch !== undefined && incrementOfBranch(branch) === id) return at;
  }
  const branch = git("for-each-ref", "--format=%(refname:short)", "refs/heads")?.split("\n").find((ref) => incrementOfBranch(ref) === id);
  if (branch !== undefined) throw new Error(`The factory repo at ${factory} has branch ${branch}, carrying ${increment}'s id, and no worktree is on it: add a worktree on it, or name the factory checkout with --also.`);
  return undefined;
}

export function carriedStore(cwd: string, increment: string): string | undefined {
  try {
    const branch = execFileSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
    return incrementOfBranch(branch) === increment.replace(/^increment_/, "").toLowerCase() ? commonDir(cwd) : undefined;
  } catch {
    return undefined;
  }
}

function commonDir(cwd: string): string | undefined {
  try {
    const dir = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
    return realpathSync.native(resolvePath(cwd, dir));
  } catch {
    return undefined;
  }
}

function incrementOfBranch(branch: string): string | undefined {
  const named = /(?:^|[/_-])increment[-_]([0-9a-f]{12})(?![0-9a-f])/i.exec(branch);
  return named === null ? undefined : named[1]!.toLowerCase();
}

export function branchBase(cwd: string): Base | undefined {
  const git = (...args: string[]): string | undefined => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const exists = (ref: string) => git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`) !== undefined;
  const named = git("symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD");
  const remote = named !== undefined && exists(named) ? named : exists("refs/remotes/origin/main") ? "origin/main" : undefined;
  if (remote !== undefined) {
    const branch = remote.replace(/^origin\//, "");
    try {
      execFileSync("git", ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { cwd, stdio: "ignore", timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true });
    } catch {
    }
    return { ref: remote };
  }
  const local = [git("config", "--get", "init.defaultBranch"), "main", "master"].find((branch) => branch !== undefined && exists(`refs/heads/${branch}`));
  return local === undefined ? undefined : { ref: local, local: true };
}
