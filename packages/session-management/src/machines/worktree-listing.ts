import { statSync } from "node:fs";
import path from "node:path";

import { runGit } from "../activity/git.js";
import { gitWithin, headMovedAt, inside, linkedWorktrees, mainCheckout } from "../sessions/worktree-leftovers.js";

const DAY_MS = 24 * 60 * 60_000;
const IDLE_DAYS = 7;
const TIMEOUT_MS = 10_000;

export interface KeptWorktree {
  readonly folder: string;
  readonly branch: string;
  readonly unpushed: number;
  readonly uncommitted: number;
  readonly idleDays: number;
}

export function keptWorktrees(folder: string, now = Date.now()): KeptWorktree[] {
  const git = gitWithin(TIMEOUT_MS);
  let listing: string;
  try {
    listing = git(folder, ["worktree", "list", "--porcelain"]);
  } catch {
    return [];
  }
  const checkout = mainCheckout(listing);
  if (checkout === undefined) return [];
  const root = path.join(checkout, ".claude", "worktrees");
  return linkedWorktrees(listing).flatMap((tree) => {
    if (!inside(root, tree.folder) || tree.folder === path.resolve(root)) return [];
    try {
      const changed = uncommittedFiles(tree.folder);
      const idleSince = Math.max(headMovedAt(tree.folder, git), ...changed.map((file) => modifiedAt(path.join(tree.folder, file))));
      const idleDays = Math.floor((now - idleSince) / DAY_MS);
      if (idleDays < IDLE_DAYS) return [];
      const unpushed = Number(git(tree.folder, ["rev-list", "--count", "HEAD", "--not", "--remotes=origin"]));
      if (unpushed === 0 && changed.length === 0) return [];
      return [{ folder: tree.folder, branch: tree.branch === undefined ? "(detached)" : tree.branch, unpushed, uncommitted: changed.length, idleDays }];
    } catch {
      return [];
    }
  });
}

export function worktreesSaid(kept: readonly KeptWorktree[]): string {
  if (kept.length === 0) return "";
  const lines = kept.map((tree) => `  ${tree.folder}  ${tree.branch}  ${tree.unpushed} unpushed  ${tree.uncommitted} uncommitted  idle ${tree.idleDays} days`);
  return [`${kept.length} worktree${kept.length === 1 ? "" : "s"} idle ${IDLE_DAYS} days with unpushed commits or uncommitted files (kept, not removed):`, ...lines].join("\n");
}

function uncommittedFiles(folder: string): string[] {
  const entries = runGit(["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: folder, timeout: TIMEOUT_MS, maxBuffer: 1 << 26 }).split("\0").filter((entry) => entry !== "");
  const files: string[] = [];
  for (let at = 0; at < entries.length; at++) {
    const entry = entries[at] as string;
    files.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") at++;
  }
  return files;
}

function modifiedAt(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}
