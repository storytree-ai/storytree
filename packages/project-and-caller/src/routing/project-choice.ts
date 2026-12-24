import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { renameIntoPlaceSync } from "@storytree/file-replacement";

export function readProjectChoice(file: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && "current" in value
      && typeof value.current === "string") return value.current;
  } catch {}
  return undefined;
}

export function projectOnShow(projects: readonly string[], choice: string | undefined): string | undefined {
  return choice !== undefined && projects.includes(choice) ? choice : projects[0];
}

export function recordProjectChoice(file: string, project: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ current: project })}\n`, { encoding: "utf8", flag: "wx", flush: true });
    renameIntoPlaceSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
