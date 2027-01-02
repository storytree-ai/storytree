import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { movedBase } from "@storytree/base-dev-loop/repeat-new-tests";
import { asImported, handWrittenWaits, timerNames, waitCalls, type TimerNames, type WaitHelper } from "./hand-written-wait.js";
import { codeKey, codeOf, mask } from "./scan.js";
import { nonExcludingLocks } from "./non-excluding-lock.js";
import { selfEqualAssertions } from "./self-equal-assertion.js";
import { relativeImports, unboundedBrowserLaunches, type ImportedModule } from "./unbounded-browser-file.js";
import { testTitles, unnumberedTitles } from "./unnumbered-test-title.js";
import { unkindedSkips } from "./unkinded-skip.js";
import { unlistenedPgClients } from "./unlistened-pg-client.js";
import { unlockedRoleDrops } from "./unlocked-role-drop.js";

export { handWrittenWaits, nonExcludingLocks, selfEqualAssertions, unboundedBrowserLaunches, unkindedSkips, unlistenedPgClients, unlockedRoleDrops, unnumberedTitles };
export type { WaitHelper };

export const GRADUATED_CHECKS = ["self-equal-assertion", "unkinded-skip", "hand-written-wait", "unnumbered-test-title", "unlocked-role-drop", "unlistened-pg-client", "unbounded-browser-file", "non-excluding-lock"] as const;

export type GraduatedCheck = (typeof GRADUATED_CHECKS)[number];

export interface Trip {
  readonly check: GraduatedCheck;
  readonly file: string;
  readonly line: number;
  readonly test?: string;
  readonly helper?: WaitHelper;
}

export type GraduatedReport = { readonly ran: true; readonly trips: readonly Trip[] } | { readonly ran: false; readonly reason: string };

const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__)\/|\.test\.[cm]?[jt]sx?$/;
const RUN_TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TESTING_SCRIPT = /^(?:(?!src\/)[^/]+\/)*testing\//;
const TESTING_FOLDER = /(?:^|\/)testing\//;
const BARE_CALL = /(?<![\w$.])[\w$]+(?:\s*\.\s*(?:wait|yield))?\s*\(/;

const git = (root: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], timeout: 15_000, windowsHide: true });

export function graduatedChecks(root: string, from = "origin/main"): GraduatedReport {
  let base: string;
  try {
    base = git(root, "merge-base", from, "HEAD").trim();
  } catch {
    return { ran: false, reason: `${from} is not in this checkout (or shares no history with it), so there is no change to check.` };
  }
  try {
    base = movedBase(root, base);
  } catch (error) {
    return { ran: false, reason: (error as Error).message };
  }
  const changed = git(root, "diff", "--name-only", "--no-renames", base).split("\n").filter((file) => SOURCE.test(file)).sort();
  const before = new Set(changed.filter((file) => TEST_FILE.test(file)).flatMap((file) => [...titlesAt(root, base, file)]));
  const { added, removedRows, removedCode } = addedLines(root, base);
  const namesOf = removedNames(root, base);
  let unmatched: Map<string, number> | undefined;
  let unmatchedRows: Map<string, number> | undefined;
  const isAdded = (file: string, line: number) => added.get(file)?.some(([from, to]) => from <= line && line < to) ?? true;
  const trips = changed.filter((file) => existsSync(path.join(root, file))).flatMap((file): Trip[] => {
    const text = readFileSync(path.join(root, file), "utf8");
    const numbered = TEST_FILE.test(file) && inStoryPackage(root, file);
    const rows = text.split("\n");
    const removalsOnly = !RUN_TEST_FILE.test(file) && !TESTING_SCRIPT.test(file);
    const movedCode = (counts: Map<string, number>, row: string) => {
      const key = codeKey(row);
      const count = counts.get(key) ?? 0;
      if (count === 0) return false;
      counts.set(key, count - 1);
      return true;
    };
    const moved = (line: number, onlyYields: boolean) => {
      const calls = waitCalls(rows[line - 1] ?? "", timerNames(text)).filter((call) => !removalsOnly || call?.startsWith("rm") !== false);
      if (calls.length === 0) return onlyYields && movedCode((unmatchedRows ??= counted(removedRows.map((row) => codeKey(asImported(row.code, namesOf(row)))))), asImported(rows[line - 1] ?? "", timerNames(text)));
      const left = new Map((unmatched ??= counted(removedRows.flatMap((row) => waitCalls(row.code, namesOf(row)).filter((call) => call !== null)))));
      for (const call of calls) {
        const count = call === null ? 0 : (left.get(call) ?? 0);
        if (call === null || count === 0) return false;
        left.set(call, count - 1);
      }
      for (const [call, count] of left) unmatched.set(call, count);
      return true;
    };
    const decided = new Map<number, boolean>();
    const exempt = (line: number, onlyYields: boolean) => decided.get(line) ?? decided.set(line, isAdded(file, line) && moved(line, onlyYields)).get(line)!;
    return [
      ...selfEqualAssertions(text).map((line) => ({ check: "self-equal-assertion" as const, file, line })),
      ...(TEST_FILE.test(file) ? unkindedSkips(text).map(({ line, test }) => ({ check: "unkinded-skip" as const, file, line, ...(test === undefined ? {} : { test }) })) : []),
      ...(RUN_TEST_FILE.test(file) || TESTING_FOLDER.test(file) ? handWrittenWaits(text, removalsOnly).filter(({ line, onlyYields, answers }) => isAdded(file, line) && answers.some((at) => !exempt(at, onlyYields))).map(({ line, helper }) => ({ check: "hand-written-wait" as const, file, line, helper })) : []),
      ...(numbered ? unnumberedTitles(text, before).map(({ line, test }) => ({ check: "unnumbered-test-title" as const, file, line, test })) : []),
      ...(TEST_FILE.test(file) ? unlockedRoleDrops(text).map((line) => ({ check: "unlocked-role-drop" as const, file, line })) : []),
      ...unlistenedPgClients(text).filter((line) => isAdded(file, line) && !movedCode(removedCode, rows[line - 1] ?? "")).map((line) => ({ check: "unlistened-pg-client" as const, file, line })),
      ...(RUN_TEST_FILE.test(file) ? unboundedBrowserLaunches(text, importedTexts(root, file, text)).map((line) => ({ check: "unbounded-browser-file" as const, file, line })) : []),
      ...nonExcludingLocks(text).map((line) => ({ check: "non-excluding-lock" as const, file, line })),
    ];
  });
  return { ran: true, trips };
}

function importedTexts(root: string, file: string, text: string): ImportedModule[] {
  return relativeImports(text).flatMap((spec) => {
    const found = path.join(root, path.posix.join(path.posix.dirname(file), spec.replace(/\.js$/, ".ts")));
    return existsSync(found) ? [{ spec, text: readFileSync(found, "utf8") }] : [];
  });
}

interface RemovedRow {
  readonly file: string | undefined;
  readonly code: string;
}

function removedNames(root: string, base: string): (row: RemovedRow) => TimerNames {
  const read = new Map<string, TimerNames>();
  return ({ file, code }) => {
    if (file === undefined || !SOURCE.test(file) || !BARE_CALL.test(mask(code))) return new Map();
    return read.get(file) ?? read.set(file, timerNames(textAt(root, base, file))).get(file)!;
  };
}

function counted(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

function addedLines(root: string, base: string): { added: Map<string, [number, number][]>; removedRows: RemovedRow[]; removedCode: Map<string, number> } {
  const added = new Map<string, [number, number][]>();
  const removedRows: RemovedRow[] = [];
  const removedCode = new Map<string, number>();
  let file: string | undefined;
  let oldFile: string | undefined;
  let header = false;
  let line = 0;
  let removed: string[] = [];
  const flush = () => {
    for (const code of removed) {
      const key = codeKey(code);
      removedCode.set(key, (removedCode.get(key) ?? 0) + 1);
      removedRows.push({ file: oldFile, code });
    }
  };
  for (const row of git(root, "-c", "core.quotePath=false", "diff", "-U0", "-M", "--no-color", "--no-ext-diff", base).split("\n")) {
    if (row.startsWith("diff --git ")) {
      flush();
      removed = [];
      header = true;
      file = undefined;
      oldFile = undefined;
    } else if (header && row.startsWith("--- a/")) {
      oldFile = row.slice("--- a/".length);
    } else if (header && row.startsWith("rename to ")) {
      file = row.slice("rename to ".length);
      added.set(file, []);
    } else if (header && row.startsWith("+++ ")) {
      file = row.startsWith("+++ b/") ? row.slice("+++ b/".length) : undefined;
      if (file !== undefined) added.set(file, []);
    } else if (row.startsWith("@@")) {
      flush();
      header = false;
      removed = [];
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      line = hunk === null ? 0 : Number(hunk[1]);
    } else if (!header && row.startsWith("-")) {
      removed.push(codeOf(row.slice(1)));
    } else if (!header && row.startsWith("+") && file !== undefined) {
      const same = removed.indexOf(codeOf(row.slice(1)));
      if (same === -1) added.get(file)!.push([line, line + 1]);
      else removed.splice(same, 1);
      line++;
    }
  }
  flush();
  return { added, removedRows, removedCode };
}

function inStoryPackage(root: string, file: string): boolean {
  for (let dir = path.posix.dirname(file); dir !== "." && dir !== "/"; dir = path.posix.dirname(dir)) {
    if (existsSync(path.join(root, dir, "package.json"))) return true;
  }
  return false;
}

function textAt(root: string, base: string, file: string): string {
  try {
    return git(root, "show", `${base}:${file}`);
  } catch {
    return "";
  }
}

function titlesAt(root: string, base: string, file: string): Set<string> {
  return new Set(testTitles(textAt(root, base, file)).map(({ title }) => title));
}
