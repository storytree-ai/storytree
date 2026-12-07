import { functionsOf } from "./complexity.js";
import { codeLinesOf, kindOf, linesOf, sourcesOf, type SourceText } from "./source.js";

export const TOP_FILES = 10;

export interface ChurnRevision {
  readonly before?: SourceText;
  readonly after?: SourceText;
}

export interface ChurnCommit {
  readonly changes: readonly ChurnRevision[];
}

export interface ChurnFile {
  readonly path: string;
  readonly churn: number;
  readonly complexity: number;
  readonly score: number;
}

export interface ChurnReading {
  readonly added: number;
  readonly deleted: number;
  readonly relative: number;
  readonly top: readonly ChurnFile[];
}

interface PendingChange {
  readonly beforePath: string | undefined;
  readonly afterPath: string | undefined;
  readonly before: Map<string, number> | undefined;
  readonly after: Map<string, number> | undefined;
}

function counted(file: SourceText | undefined): Map<string, number> | undefined {
  if (file === undefined || kindOf(file) !== "source") return undefined;
  const lines = new Map<string, number>();
  for (const line of codeLinesOf(file)) lines.set(line, (lines.get(line) ?? 0) + 1);
  return lines;
}

function remaining(lines: Map<string, number>, line: string, count: number): void {
  if (count === 0) lines.delete(line);
  else lines.set(line, count);
}

function cancelWithin(before: Map<string, number>, after: Map<string, number>): void {
  for (const [line, count] of before) {
    const other = after.get(line) ?? 0;
    const matched = Math.min(count, other);
    remaining(before, line, count - matched);
    remaining(after, line, other - matched);
  }
}

function cancelAcross(changes: readonly PendingChange[]): void {
  const after = new Map<string, number>();
  for (const change of changes) {
    for (const [line, count] of change.after ?? []) after.set(line, (after.get(line) ?? 0) + count);
  }
  const cancelled = new Map<string, number>();
  for (const change of changes) {
    for (const [line, count] of change.before ?? []) {
      const available = after.get(line) ?? 0;
      const matched = Math.min(count, available);
      remaining(change.before!, line, count - matched);
      remaining(after, line, available - matched);
      cancelled.set(line, (cancelled.get(line) ?? 0) + matched);
    }
  }
  for (const change of changes) {
    for (const [line, count] of change.after ?? []) {
      const matched = Math.min(count, cancelled.get(line) ?? 0);
      remaining(change.after!, line, count - matched);
      remaining(cancelled, line, (cancelled.get(line) ?? 0) - matched);
    }
  }
}

export function churnOf(history: readonly ChurnCommit[], files: readonly SourceText[]): ChurnReading {
  const sources = sourcesOf(files);
  const measured = new Set(sources.map((file) => file.path));
  const now = new Map<string, string>();
  const churned = new Map<string, number>();
  let added = 0;
  let deleted = 0;
  for (const commit of history) {
    for (const change of commit.changes) {
      if (change.before !== undefined && change.after !== undefined && change.before.path !== change.after.path) {
        now.set(change.before.path, now.get(change.after.path) ?? change.after.path);
      }
    }
    const relevant = commit.changes.some((change) => {
      const path = change.after?.path ?? change.before?.path;
      const current = path === undefined ? undefined : now.get(path) ?? path;
      return current !== undefined && measured.has(current);
    });
    if (!relevant) continue;
    const changes: PendingChange[] = commit.changes.map((change) => (
      { beforePath: change.before?.path, afterPath: change.after?.path, before: counted(change.before), after: counted(change.after) }
    ));
    for (const change of changes) {
      if (change.before !== undefined && change.after !== undefined) cancelWithin(change.before, change.after);
    }
    cancelAcross(changes);
    for (const change of changes) {
      const path = change.afterPath ?? change.beforePath;
      const current = path === undefined ? undefined : now.get(path) ?? path;
      if (current === undefined || !measured.has(current)) continue;
      let churn = 0;
      for (const count of change.before?.values() ?? []) {
        deleted += count;
        churn += count;
      }
      for (const count of change.after?.values() ?? []) {
        added += count;
        churn += count;
      }
      if (churn > 0) churned.set(current, (churned.get(current) ?? 0) + churn);
    }
  }
  const lines = sources.reduce((total, file) => total + linesOf(file), 0);
  const top = sources
    .filter((file) => (churned.get(file.path) ?? 0) > 0)
    .map((file): ChurnFile => {
      const churn = churned.get(file.path)!;
      const complexity = functionsOf(file).reduce((total, fn) => total + fn.complexity, 0);
      return { path: file.path, churn, complexity, score: churn * complexity };
    })
    .sort((a, b) => b.score - a.score || b.churn - a.churn || (a.path < b.path ? -1 : 1))
    .slice(0, TOP_FILES);
  return { added, deleted, relative: lines === 0 ? 0 : (added + deleted) / lines, top };
}
