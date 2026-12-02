// Capability 3 · Hooks
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const TEST_PATH = /(^|\/)(tests?|__tests__)\/|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|(^|\/)conftest\.py$|\.(test|spec)\.[^/]+$/;

const TEST_CODE = /(^|\/)(tests?|__tests__|testing|fixtures|test-changes)\/|(^|[/-])suite(-[^/.]*)?\.[^/]+$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|(^|\/)conftest\.py$|\.(test|spec)\.[^/]+$/;

function within(file: string, folder: string | undefined): string {
  const relative = folder === undefined ? file : path.relative(folder, file);
  const inside = folder !== undefined && relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  return (inside ? relative : file).replaceAll("\\", "/");
}

export function isTestFile(file: string, folder: string): boolean {
  return TEST_PATH.test(within(file, folder));
}

export function isTestCode(file: string, folder?: string): boolean {
  return TEST_CODE.test(within(file, folder));
}

export function testCodeIn(file: string, folder: string): boolean | undefined {
  const at = real(path.resolve(folder, file));
  const checkout = checkoutsOf(folder)
    .filter((root) => holds(root, at))
    .reduce<string | undefined>((best, root) => (best === undefined || root.length > best.length ? root : best), undefined);
  return checkout === undefined ? undefined : isTestCode(at, checkout);
}

function holds(root: string, at: string): boolean {
  const relative = path.relative(root, at);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function checkoutsOf(folder: string): string[] {
  const start = path.resolve(folder);
  const root = rootOf(start);
  if (root === undefined) return [real(start)];
  const common = commonDir(path.join(root, ".git"));
  const others = common === undefined ? [] : [...(path.basename(common) === ".git" ? [path.dirname(common)] : []), ...linked(common)];
  return [root, ...others].map(real);
}

function rootOf(start: string): string | undefined {
  for (let at = start; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".git"))) return at;
    if (path.dirname(at) === at) return undefined;
  }
}

function commonDir(dotGit: string): string | undefined {
  try {
    if (!statSync(dotGit).isFile()) return dotGit;
    const pointer = /^gitdir:\s*(\S.*)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
    if (pointer === undefined) return undefined;
    const gitDir = path.resolve(path.dirname(dotGit), pointer);
    const common = path.join(gitDir, "commondir");
    return existsSync(common) ? path.resolve(gitDir, readFileSync(common, "utf8").trim()) : gitDir;
  } catch {
    return undefined;
  }
}

function linked(common: string): string[] {
  try {
    return readdirSync(path.join(common, "worktrees")).flatMap((name) => {
      try {
        const dotGit = readFileSync(path.join(common, "worktrees", name, "gitdir"), "utf8").trim();
        return dotGit === "" ? [] : [path.dirname(path.resolve(common, "worktrees", name, dotGit))];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function real(at: string): string {
  for (let existing = at; ; existing = path.dirname(existing)) {
    if (existsSync(existing)) {
      try {
        return path.join(realpathSync.native(existing), path.relative(existing, at));
      } catch {
        return at;
      }
    }
    if (path.dirname(existing) === existing) return at;
  }
}
