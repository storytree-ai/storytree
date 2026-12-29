import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { connect, type Library } from "@storytree/library";
import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { type ClaimContext } from "../claims/index.js";
import type { DoorWords } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

export const WORDS: DoorWords = { door: "command", say: (step) => step.command === undefined ? step.tool! : `storytree ${step.command}` };

export interface World {
  dir: string;
  log: ActivityLog;
  library: Library;
  project: string;
  site: string;
  fresh: string;
  park(title: string): Promise<string>;
  as(session: "A" | "B", folder?: string): ClaimContext & { folder: string };
}

export async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const origin = path.join(dir, "origin.git");
    const seed = path.join(dir, "seed");
    const site = path.join(dir, "site");
    for (let attempt = 0; ; attempt += 1) {
      try {
        git(dir, "init", "--bare", "-b", "main", origin);
        break;
      } catch (error) {
        const failed = error as { status?: number; stdout?: string; stderr?: string };
        if (process.platform !== "win32" || attempt === 2 || failed.status !== 1 || failed.stdout !== "" || failed.stderr !== "") throw error;
        rmSync(origin, { recursive: true, force: true });
      }
    }
    mkdirSync(seed);
    git(seed, "init", "-b", "main");
    writeFileSync(path.join(seed, "README.md"), "site\n");
    git(seed, "add", ".");
    git(seed, "commit", "-m", "first");
    git(seed, "remote", "add", "origin", origin);
    git(seed, "push", "origin", "main");
    git(dir, "clone", "--", origin, site);
    writeFileSync(path.join(seed, "NEWS.md"), "after the clone\n");
    git(seed, "add", ".");
    git(seed, "commit", "-m", "second");
    git(seed, "push", "origin", "main");
    const fresh = git(seed, "rev-parse", "HEAD").trim();

    const home = process.env.STORYTREE_HOME;
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const library = await storytree.openProject(project);
      const arc = await workRecords(library).createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" });
      const harnessOf = { A: "claude-code", B: "codex" } as const;
      process.env.STORYTREE_HOME = path.join(dir, "default-settings");
      await body({
        dir,
        log,
        library,
        project,
        site,
        fresh,
        park: async (title) => (await workRecords(library).addIncrement({ arc: arc.id, title, objective: `Build ${title}`, body: `${title}, red then green` })).id,
        as: (session, folder = site) => ({ log, library, project, session, harness: harnessOf[session], folder }),
      });
    } finally {
      if (home === undefined) delete process.env.STORYTREE_HOME;
      else process.env.STORYTREE_HOME = home;
      try {
        await log.close();
        await storytree.close();
      } finally {
        await dropTestProjects([project]);
      }
    }
  });
}

export function worktrees(folder: string): string[] {
  return git(folder, "worktree", "list", "--porcelain")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => path.resolve(line.slice("worktree ".length)));
}

export function branches(folder: string): string[] {
  return git(folder, "branch", "--format=%(refname:short)").split(/\r?\n/).filter((line) => line !== "");
}

export async function statusOf(library: Library, increment: string): Promise<string | undefined> {
  const { arcs } = await library.projectTree();
  for (const arc of arcs) {
    const found = (await workRecords(library).arcView(arc.id))?.increments.find((one) => one.id === increment);
    if (found !== undefined) return found.fields.status;
  }
  return undefined;
}
