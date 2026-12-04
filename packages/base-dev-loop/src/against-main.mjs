import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const TEST_CODE = /(^|\/)(tests?|__tests__|testing|fixtures|test-changes)\/|(^|[/-])suite(-[^/.]*)?\.[^/]+$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|(^|\/)conftest\.py$|\.(test|spec)\.[^/]+$/;

function git(root, args, { buffer = false } = {}) {
  const out = execFileSync("git", args, { cwd: root, encoding: buffer ? "buffer" : "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, maxBuffer: 1 << 28 });
  return buffer ? out : out.trim();
}

function atBase(root, base, file) {
  try {
    return git(root, ["show", `${base}:${file}`], { buffer: true });
  } catch {
    return null;
  }
}

export function putProductionBack(root) {
  let base;
  try {
    base = git(root, ["merge-base", "HEAD", "origin/main"]);
  } catch {
    return { refusal: "--against-main needs origin/main to find the merge base, and this checkout has none; run git fetch origin main" };
  }
  const changed = git(root, ["diff", "--name-only", "--no-renames", base, "HEAD"]).split("\n").filter(Boolean);
  const production = changed.filter((file) => !TEST_CODE.test(file));
  const dirty = new Set(
    execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8", windowsHide: true })
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => line.slice(3).split(" -> "))
      .map((file) => file.replace(/^"|"$/g, "")),
  );
  const uncommitted = production.filter((file) => dirty.has(file));
  if (uncommitted.length > 0) {
    return { refusal: `--against-main would overwrite uncommitted changes to ${uncommitted.join(", ")}; commit or stash them first` };
  }
  const short = base.slice(0, 9);
  if (production.length === 0) {
    return { base, restore: () => {}, line: `--against-main: the branch changes no production file since ${short}, so the run is as is` };
  }
  const kept = production.map((file) => {
    const at = path.join(root, file);
    return existsSync(at) ? { file, content: readFileSync(at), mode: statSync(at).mode } : { file, content: null };
  });
  const restore = () => {
    for (const { file, content, mode } of kept) {
      const at = path.join(root, file);
      if (content === null) {
        rmSync(at, { force: true });
        continue;
      }
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, content);
      chmodSync(at, mode);
    }
  };
  try {
    for (const file of production) {
      const at = path.join(root, file);
      const content = atBase(root, base, file);
      if (content === null) {
        rmSync(at, { force: true });
        continue;
      }
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, content);
    }
  } catch (error) {
    restore();
    throw error;
  }
  return { base, restore, line: `--against-main: put back ${production.join(", ")} as ${short} has them` };
}
