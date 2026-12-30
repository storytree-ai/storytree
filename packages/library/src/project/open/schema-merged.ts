import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type SchemaMerged = { readonly merged: true } | { readonly merged: false; readonly why: string };

export type SchemaMergedOptions = { readonly env?: NodeJS.ProcessEnv; readonly timeoutMs?: number };

const mergedOnce = new Map<string, SchemaMerged>();
export function schemaMergedOnce(file: string): SchemaMerged {
  let standing = mergedOnce.get(file);
  if (standing === undefined) mergedOnce.set(file, (standing = schemaMerged(file)));
  return standing;
}

const timedOut = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "ETIMEDOUT";

export function schemaMerged(schemaFile: string, { env = process.env, timeoutMs = 2_000 }: SchemaMergedOptions = {}): SchemaMerged {
  try {
    return readSchemaMerged(schemaFile, env, timeoutMs);
  } catch (error) {
    if (!timedOut(error)) throw error;
    return { merged: false, why: `git did not answer within ${timeoutMs / 1000} seconds in its checkout` };
  }
}

function readSchemaMerged(schemaFile: string, env: NodeJS.ProcessEnv, timeoutMs: number): SchemaMerged {
  if (!existsSync(schemaFile)) return { merged: true };
  const git = (...args: string[]): string => execFileSync("git", ["-C", path.dirname(schemaFile), ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, windowsHide: true, env,
  }).trim();
  const file = path.basename(schemaFile);
  try {
    git("rev-parse", "--show-toplevel");
  } catch (error) {
    if (timedOut(error)) throw error;
    return { merged: true };
  }
  try {
    git("check-ignore", "--quiet", "--no-index", "--", file);
    return { merged: true };
  } catch (error) {
    if (timedOut(error)) throw error;
  }
  try {
    git("ls-files", "--error-unmatch", "--", file);
  } catch (error) {
    if (timedOut(error)) throw error;
    return { merged: false, why: `${file} is not committed in its checkout` };
  }
  if (git("status", "--porcelain", "--", file) !== "") return { merged: false, why: `${file} has uncommitted changes` };
  let main: string;
  try {
    main = git("rev-parse", "--verify", "--quiet", "origin/main^{commit}");
  } catch (error) {
    if (timedOut(error)) throw error;
    return { merged: false, why: "origin/main cannot be read in its checkout" };
  }
  const last = git("rev-list", "-1", "HEAD", "--", file);
  if (last === "") return { merged: false, why: `${file} has no commit on this branch` };
  try {
    git("merge-base", "--is-ancestor", last, main);
    return { merged: true };
  } catch (error) {
    if (timedOut(error)) throw error;
    return { merged: false, why: `${file}'s last change (${last.slice(0, 12)}) is not on origin/main` };
  }
}
