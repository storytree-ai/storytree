import { statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Library } from "@storytree/library";

import type { ActivityLog } from "./activity-log.js";

export interface MergeContext {
  readonly log: ActivityLog;
  readonly project: string;
  readonly folder: string;
  readonly session: string;
  readonly harness?: string;
  readonly source: "hook" | "tool";
  readonly library?: Pick<Library, "applyPending"> | (() => Promise<Pick<Library, "applyPending">>);
}

export function projectTempFile(prefix: string, project: string, suffix: string): string {
  const name = /^[A-Za-z0-9._-]+$/.test(project) ? project : encodeURIComponent(project).replaceAll("*", "%2A");
  return path.join(tmpdir(), `${prefix}${name}${suffix}`);
}

export function due(project: string, everyMs: number): boolean {
  if (everyMs <= 0) return true;
  const stamp = projectTempFile("storytree-merges-", project, ".stamp");
  try {
    if (Date.now() - statSync(stamp).mtimeMs < everyMs) return false;
  } catch {
  }
  try {
    writeFileSync(stamp, "");
  } catch {
  }
  return true;
}
