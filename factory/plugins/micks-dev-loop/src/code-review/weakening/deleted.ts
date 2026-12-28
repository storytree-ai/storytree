import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { namesIn, parseProgram } from "./syntax.js";

const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_PATHSPECS = ["*.js", "*.jsx", "*.mjs", "*.cjs", "*.ts", "*.tsx", "*.mts", "*.cts"];

export function isSource(file: string): boolean {
  return SOURCE.test(file) && !TEST_FILE.test(file) && !file.split("/").includes("node_modules");
}

function filesHolding(root: string, names: readonly string[]): string[] {
  const files = new Set<string>();
  const grep = (patterns: readonly string[], word: boolean): void => {
    if (patterns.length === 0) return;
    try {
      const out = execFileSync("git", ["grep", "-l", "--untracked", "--exclude-standard", "-F", ...(word ? ["-w"] : []), "-f", "-", "--", ...SOURCE_PATHSPECS], {
        cwd: root, encoding: "utf8", input: patterns.join("\n"), maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
      });
      for (const file of out.split("\n")) if (file !== "" && isSource(file)) files.add(file);
    } catch {
      return;
    }
  };
  grep(names.filter((name) => /^[\w$]+$/.test(name)), true);
  grep(names.filter((name) => !/^[\w$]+$/.test(name)), false);
  return [...files];
}

export function deletedNames(root: string, base: string, edited: readonly string[]): ReadonlySet<string> {
  const candidates = new Set<string>();
  for (const file of edited.filter(isSource)) {
    let text: string;
    try {
      text = execFileSync("git", ["show", `${base}:${file}`], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      continue;
    }
    const parsed = parseProgram(file, text);
    if (parsed !== undefined) namesIn(parsed.program, candidates);
  }
  for (const name of candidates) if (name === "" || name.includes("\n")) candidates.delete(name);
  const remaining = new Set(candidates);
  if (remaining.size === 0) return remaining;
  for (const file of filesHolding(root, [...remaining])) {
    let text: string;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    const parsed = parseProgram(file, text);
    if (parsed === undefined) continue;
    for (const name of namesIn(parsed.program)) remaining.delete(name);
    if (remaining.size === 0) break;
  }
  return remaining;
}
