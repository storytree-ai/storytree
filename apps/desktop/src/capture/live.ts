import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { renameIntoPlace } from "@storytree/file-replacement";
import { pageReads } from "@storytree/app";
import { PAGE_READS_CHANNELS } from "@storytree/app/surfaces";
import { readCodeSurvey } from "@storytree/forest/code-survey";
import type { Change, Changes, Storytree } from "@storytree/library";
import { openActivityLog, type ActivityLog } from "@storytree/session-management";

import type { StorytreeBridge } from "../bridge.js";
import { appHome } from "../home.js";

export interface LiveLibrary {
  storytree: Storytree;
  project?: string;
  lines?: number;
  layoutsFile?: string;
}

const LINES = 5_000;

export interface LiveAnswers {
  answers: Partial<StorytreeBridge>;
  layouts: Record<string, string>;
  keep(storage: Readonly<Record<string, string>>): Promise<void>;
  close(): Promise<void>;
}

const KEPT = ["storytree.territories.", "storytree.roads."];

export function liveLayoutsFile(project: string): string {
  return path.join(appHome().dir, "captures", "layouts", `${project}.json`);
}

async function readLayouts(file: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return {}; }
}

export async function liveAnswers({ storytree, project, lines = LINES, layoutsFile }: LiveLibrary): Promise<LiveAnswers> {
  const projects = await storytree.listProjects();
  if (project !== undefined && !projects.includes(project)) throw new Error(`the live library has no project called ${JSON.stringify(project)}: it has ${projects.join(", ")}`);
  let current = project ?? projects[0];
  const reads = pageReads({ storytree });
  let log: Promise<ActivityLog> | undefined;
  const routed = Object.fromEntries(Object.keys(PAGE_READS_CHANNELS).map(method =>
    [method, (...args: unknown[]) => (reads as unknown as Record<string, (...args: unknown[]) => unknown>)[method]!(...args)]));
  const answers: Partial<StorytreeBridge> = {
    ...routed,
    listProjects: async () => projects,
    projectSelection: async () => ({ projects, current }),
    chooseProject: async name => ({ projects, current: current = name }),
    linesSince: async (name, cursor) => {
      if (cursor !== 0) return reads.linesSince(name, cursor);
      const newest = await (log ??= openActivityLog(storytree)).then(opened => opened.lines(name as string, { newest: lines }));
      return reads.linesSince(name, Math.max(0, (newest[0]?.seq ?? 1) - 1));
    },
    changesSince: async (name, cursor, filter) => folded(await reads.changesSince(name, cursor, filter)),
    codeSurvey: async name => {
      const folder = await reads.projectFolder(name);
      return folder === undefined ? {} : readCodeSurvey(folder, await reads.projectTree(name), await reads.projectImports(name));
    },
  };
  const file = layoutsFile ?? liveLayoutsFile(current!);
  const layouts = await readLayouts(file);
  return {
    answers,
    layouts,
    keep: async storage => {
      const settled = Object.fromEntries(Object.entries(storage).filter(([key]) => KEPT.some(prefix => key.startsWith(prefix))));
      const whole = { ...await readLayouts(file), ...settled };
      const scratch = `${file}.${process.pid}.tmp`;
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(scratch, JSON.stringify(whole, null, 2) + "\n");
      await renameIntoPlace(scratch, file);
    },
    close: async () => {
      await reads.close();
      await log?.then(opened => opened.close(), () => {});
    },
  };
}

function folded({ changes, cursor }: Changes): Changes {
  const kept = new Map<string, Change>();
  for (const change of changes) kept.set(`${change.recordId} ${change.action === "created" ? "created" : "since"}`, change);
  return { changes: [...kept.values()].sort((a, b) => a.seq - b.seq), cursor };
}
