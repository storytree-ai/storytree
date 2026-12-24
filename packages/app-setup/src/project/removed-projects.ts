import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { renameIntoPlaceSync } from "@storytree/file-replacement";

const REMOVED_FILE = "removed-projects.json";

export interface HiddenProject {
  readonly name: string;
  readonly identity?: string;
  readonly folder?: string;
}

export function removedProjects(home: string): HiddenProject[] {
  try {
    const { removed, identities, folders } = JSON.parse(readFileSync(path.join(home, REMOVED_FILE), "utf8")) as { removed?: unknown; identities?: unknown; folders?: unknown };
    const record = (value: unknown) => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});
    const known = record(identities), at = record(folders);
    if (!Array.isArray(removed)) return [];
    return removed
      .filter((name): name is string => typeof name === "string")
      .map((name) => ({
        name,
        ...(typeof known[name] === "string" ? { identity: known[name] } : {}),
        ...(typeof at[name] === "string" ? { folder: at[name] } : {}),
      }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function recordRemovedProjects(home: string, removed: readonly HiddenProject[]): void {
  mkdirSync(home, { recursive: true });
  const file = path.join(home, REMOVED_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  const identities = Object.fromEntries(removed.flatMap((each) => (each.identity === undefined ? [] : [[each.name, each.identity]])));
  const folders = Object.fromEntries(removed.flatMap((each) => (each.folder === undefined ? [] : [[each.name, each.folder]])));
  writeFileSync(temp, `${JSON.stringify({ removed: [...new Set(removed.map((each) => each.name))].sort(), identities, folders }, null, 2)}\n`);
  renameIntoPlaceSync(temp, file);
}

export function keepOnThisComputer(project: string, home: string): void {
  const removed = removedProjects(home);
  if (removed.some((each) => each.name === project)) recordRemovedProjects(home, removed.filter((each) => each.name !== project));
}
