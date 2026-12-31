import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { changedFiles, inWorkspace } from "@storytree/base-dev-loop/test-scope";
import { functionsOf, kindOf, sizeOf } from "@storytree/code-measures";
import { connect, useStoryKinds } from "@storytree/library";
import { pinKinds } from "@storytree/map/kinds";
import { locateLibrary, withConnectTimeout } from "@storytree/project-and-caller";

import { appHome } from "../../../../apps/desktop/src/home.ts";

useStoryKinds(pinKinds);

export const LIMITS = { function: 80, file: 600 };
export const EXCEPTIONS_RECORD = "guardrail_1ed26ae185d5";
const TEST_LISTS = new Set(["describe", "describe.skip", "describe.only"]);

const ADVICE = `: decompose it (refactoring a piece grown past its limit is authorised, ADR-1419 D1) or justify it on the library's exceptions list ${EXCEPTIONS_RECORD}; "it was already this long" is no justification`;

export function parseExceptions(text) {
  const entries = [];
  for (const line of text.split("\n")) {
    const found = /^- ([^:#\s]+)(?:#(.+?))?: (.+)$/.exec(line.trim());
    if (found) entries.push({ path: found[1], name: found[2], justification: found[3].trim() });
  }
  return entries;
}

export function measured(file, text) {
  const source = { path: file, text };
  const kind = kindOf(source);
  if (kind === "out") return undefined;
  const size = sizeOf([source]);
  return { lines: kind === "test" ? size.testLines : size.sourceLines, functions: functionsOf(source).filter((fn) => !TEST_LISTS.has(fn.callee)) };
}

function readTree(root, file) {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return undefined;
  }
}

function pastNote(count, limit) {
  return count > limit ? ", past it" : "";
}

export function lengthReport(root, paths) {
  const lines = [];
  for (const given of paths) {
    const absolute = path.resolve(root, given);
    const named = path.relative(root, absolute).split(path.sep).join("/");
    const text = readTree(root, named);
    const head = text === undefined ? undefined : measured(named, text);
    if (head === undefined) {
      lines.push(`${named}: not measured (${text === undefined ? "no such file" : "not a file the code measures"})`);
      continue;
    }
    lines.push(`${named}: ${head.lines} counted lines against ${LIMITS.file}${pastNote(head.lines, LIMITS.file)}`);
    for (const fn of head.functions) {
      lines.push(`  ${fn.name} (line ${fn.line}): ${fn.length} lines against ${LIMITS.function}${pastNote(fn.length, LIMITS.function)}`);
    }
  }
  return lines;
}

function byName(functions) {
  const seen = new Map();
  return functions.map((fn) => {
    const nth = seen.get(fn.name) ?? 0;
    seen.set(fn.name, nth + 1);
    return { ...fn, nth };
  });
}

function pieceWarnings(file, head, before, entries) {
  const warnings = [];
  const listed = (name) => entries.some((entry) => entry.path === file && entry.name === name);
  const grew = (length, limit, old) => length > limit && (old === undefined || length > old);
  if (grew(head.lines, LIMITS.file, before?.lines) && !listed(undefined)) {
    warnings.push(`${file} is ${head.lines} lines, past the ${LIMITS.file}-line limit for a file${ADVICE}`);
  }
  const old = byName(before?.functions ?? []);
  for (const fn of byName(head.functions)) {
    const pair = old.find((one) => one.name === fn.name && one.nth === fn.nth);
    if (grew(fn.length, LIMITS.function, pair?.length) && !listed(fn.name)) {
      warnings.push(`${file}:${fn.line} ${fn.name} is ${fn.length} lines, past the ${LIMITS.function}-line limit for a function${ADVICE}`);
    }
  }
  return warnings;
}

function staleWarning(root, entry) {
  const named = entry.name === undefined ? entry.path : `${entry.path}#${entry.name}`;
  const stale = (why) => `exceptions list entry ${named} is stale (${why}): drop it from ${EXCEPTIONS_RECORD}`;
  const text = readTree(root, entry.path);
  const head = text === undefined ? undefined : measured(entry.path, text);
  if (head === undefined) return stale("its file is gone");
  if (entry.name === undefined) return head.lines > LIMITS.file ? undefined : stale(`${head.lines} lines, at or under ${LIMITS.file}`);
  const lengths = head.functions.filter((fn) => fn.name === entry.name).map((fn) => fn.length);
  if (lengths.length === 0) return stale("its function is gone");
  const longest = Math.max(...lengths);
  return longest > LIMITS.function ? undefined : stale(`${longest} lines, at or under ${LIMITS.function}`);
}

function gitBase(root) {
  const mergeBase = execFileSync("git", ["merge-base", "origin/main", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  return (file) => {
    try {
      return execFileSync("git", ["show", `${mergeBase}:${file}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return undefined;
    }
  };
}

async function libraryExceptions() {
  const home = path.dirname(appHome().pgdata);
  const where = locateLibrary({ home, dataDir: appHome().pgdata });
  if (!where.found) return { unread: where.message };
  let storytree;
  let library;
  try {
    storytree = await connect(withConnectTimeout(where.connect, 10000));
    if (!(await storytree.listProjects()).includes("storytree")) return { unread: "the library has no project storytree" };
    library = await storytree.openProject("storytree");
    const record = await library.get(EXCEPTIONS_RECORD);
    if (record === null) return { unread: `no record ${EXCEPTIONS_RECORD} in project storytree` };
    return { entries: parseExceptions(String(record.fields.rule ?? "")) };
  } catch (error) {
    return { unread: error.message };
  } finally {
    await library?.close();
    await storytree?.close();
  }
}

export async function lengthWarnings(root, { changed, base, exceptions = libraryExceptions } = {}) {
  if (changed === undefined || base === undefined) {
    try {
      changed ??= changedFiles(root);
      base ??= gitBase(root);
    } catch (error) {
      const detail = String(error.stderr ?? error.message).trim().split("\n")[0];
      return [`the change against origin/main could not be read (${detail}), so no length was checked`];
    }
  }
  const list = await exceptions();
  const entries = list.entries ?? [];
  const warnings = list.unread === undefined ? [] : [`could not read the exceptions list ${EXCEPTIONS_RECORD} (${list.unread}), so every piece is warned on as if none were listed`];
  for (const file of changed.filter(inWorkspace)) {
    const text = readTree(root, file);
    const head = text === undefined ? undefined : measured(file, text);
    if (head === undefined) continue;
    const old = base(file);
    warnings.push(...pieceWarnings(file, head, old === undefined ? undefined : measured(file, old), entries));
  }
  for (const entry of entries) {
    const stale = staleWarning(root, entry);
    if (stale !== undefined) warnings.push(stale);
  }
  return warnings;
}
