import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse } from "@babel/parser";
import { dependenciesOf, specifiersOf, type SourceFile, type SurveyPackage } from "@storytree/map";
import type { Storytree } from "@storytree/library";

import { inTransaction, ledgerDatabase, writeReview, type HitRow } from "../ledger/ledger.js";
import { briefText, outsideCheckouts, packageOf, reportedOf, type Brief, type Reviews, type Taken } from "../review/review.js";
import { folderOf, PackageGraph, readPackages } from "./packages.js";
import { heapCeilingMb, runSlots, TEST_HEAP_MB } from "./memory.js";
import { SlotWait, slotWaitText } from "./slot-wait.js";
import { creditedLimit, loadedByCache, ownFirst, restPasses, secondPass, withLoaded, type Later } from "./second-pass.js";
import { judgeEachEdited, keepNamedWhole, movedInto, passingIn, STANDS_WHOLE } from "./edited.js";
import { creditedOutcome, namePattern, probedIn, probeOf, probeRun, programOf, resultsIn, watchStop, type Planting, type ProbeReading, type ProbeTargets, type Unbroken } from "./probe.js";
import { readCommandGraph, selectDownstream, testsNaming, type Reach } from "./reach.js";
import { alive, TestPostgres } from "./test-postgres.js";
import { OUT_OF_TIME, survivedSomeTests } from "./not-run.js";

export type { Reach } from "./reach.js";
export { TestPostgres };

export const BREAK_CAP = 15;

const GENERIC_BASELINE = 5;

const LEARNED_BREAKS = fileURLToPath(new URL("../../../learned-breaks.json", import.meta.url));

const ESCAPE_ID = /^escape_[0-9a-f]{12}$/;

export const TEST_CAP = 20;

export const MUTATION_SURVIVOR = "mutation-survivor";

export const MUTATION_WEAKENING = "mutation-weakening";

const COPY_FOLDER = "st-mutation-copy-";

export const BRIEF_BUDGET_MS = 9 * 60_000;

export * from "./not-run.js";

export interface AridLine {
  readonly file: string;
  readonly source: string;
}

export interface Break {
  readonly file: string;
  readonly line: number;
  readonly source: string;
  readonly what: string;
  readonly at: number;
  readonly length: number;
  readonly replacement: string;
  readonly pattern?: string;
}

export interface LearnedKind {
  readonly pattern: string;
  readonly what: string;
  readonly find: string;
  readonly replace: string;
}

export function learnedKinds(file = LEARNED_BREAKS): LearnedKind[] {
  let entries: unknown;
  try {
    entries = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry: Partial<Record<keyof LearnedKind, unknown>> | null) => {
    if (entry === null || typeof entry !== "object") return [];
    const { pattern, what, find, replace } = entry;
    return typeof pattern === "string" && ESCAPE_ID.test(pattern) && typeof what === "string" && typeof find === "string" && typeof replace === "string" ? [{ pattern, what, find, replace }] : [];
  });
}

export interface Survivor {
  readonly file: string;
  readonly line: number;
  readonly source: string;
  readonly what: string;
  readonly pattern?: string;
  readonly damage: number;
  readonly untried?: true;
}

export interface MutationWeakening {
  readonly file: string;
  readonly line: number;
  readonly source: string;
  readonly what: string;
  readonly titles: readonly string[];
}

export interface EditedTest {
  readonly test: string;
  readonly at: number;
  readonly planted: number;
  readonly caught: number;
  readonly weakened: readonly MutationWeakening[];
  readonly notRun: number;
  readonly why?: string;
}

export type MutationReport =
  | {
    readonly ran: true;
    readonly planted: number;
    readonly caught: number;
    readonly survivors: readonly Survivor[];
    readonly notRun: readonly { readonly file: string; readonly line: number; readonly why: string }[];
    readonly leftOut?: readonly { readonly file: string; readonly tests: readonly string[] }[];
    readonly leftOutEvidence?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    readonly candidates: number;
    readonly edited?: readonly EditedTest[];
    readonly ms: number;
    readonly waitedMs?: number;
  }
  | { readonly ran: false; readonly reason: string };

const CODE = /\.[cm]?[jt]sx?$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_SUPPORT = /(?:^|\/)testing\//;
const DECLARATION = /\.d\.[cm]?ts$/;
const NUMBERED_TEST = /\b(?:test|it|describe)\s*\(\s*["'`](?:([a-z][a-z0-9-]*)\s+)?(\d+)\.\d+\b/g;
const COVERAGE_MAP = "survey-coverage.json";
const SKIPPED = new Set(["node_modules", "dist", "out", "evidence"]);

export function mutable(file: string): boolean {
  return CODE.test(file) && !TEST.test(file) && !TEST_SUPPORT.test(file) && !DECLARATION.test(file) && !file.startsWith("docs/")
    && !file.split("/").slice(0, -1).some((folder) => SKIPPED.has(folder));
}

export function addedLines(diff: string): Map<string, number[]> {
  const added = new Map<string, number[]>();
  let file: string | undefined;
  let line = 0;
  for (const text of diff.split("\n")) {
    if (text.startsWith("+++ ")) {
      const named = text.slice(4).trim();
      file = named === "/dev/null" ? undefined : named.replace(/^b\//, "");
      continue;
    }
    if (text.startsWith("--- ") || text.startsWith("diff --git")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
      continue;
    }
    if (file === undefined || line === 0) continue;
    if (text.startsWith("+")) {
      added.set(file, [...(added.get(file) ?? []), line]);
      line++;
    } else if (text.startsWith(" ")) {
      line++;
    }
  }
  return added;
}

export function deletedLines(diffs: readonly string[]): Map<string, number> {
  const deleted = new Map<string, number>();
  for (const diff of diffs) {
    let inHunk = false;
    for (const text of diff.split("\n")) {
      if (text.startsWith("diff --git")) inHunk = false;
      else if (text.startsWith("@@ ")) inHunk = true;
      else if (inHunk && text.startsWith("-")) deleted.set(text.slice(1).trim(), (deleted.get(text.slice(1).trim()) ?? 0) + 1);
    }
  }
  return deleted;
}

export function movedFromBase(root: string, base: string | undefined, diff: string): Map<string, number> {
  const moved = new Map<string, number>();
  const added = new Map<string, string[]>();
  let file: string | undefined;
  let fresh = false;
  let inHunk = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git")) [file, fresh, inHunk] = [undefined, false, false];
    else if (!inHunk && text.startsWith("--- ")) fresh = text.slice(4).trim() === "/dev/null";
    else if (!inHunk && text.startsWith("+++ ")) file = fresh ? text.slice(4).trim().replace(/^b\//, "") : undefined;
    else if (text.startsWith("@@ ")) inHunk = true;
    else if (inHunk && file !== undefined && text.startsWith("+")) added.set(file, [...(added.get(file) ?? []), text.slice(1).trim()]);
  }
  if (added.size === 0) return moved;
  const git = (args: string[], input?: string) => execFileSync("git", args, { cwd: root, input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  let from = "HEAD";
  let tree: string[];
  try {
    if (base !== undefined) from = git(["merge-base", base, "HEAD"]).toString("utf8").trim();
    tree = git(["ls-tree", "-r", "--name-only", "-z", from]).toString("utf8").split("\0").filter((one) => one !== "");
  } catch {
    return moved;
  }
  const named = (one: string) => one.slice(one.lastIndexOf("/") + 1);
  const wanted = new Set([...added.keys()].map(named));
  const candidates = tree.filter((one) => wanted.has(named(one)));
  if (candidates.length === 0) return moved;
  const out = git(["cat-file", "--batch"], candidates.map((one) => `${from}:${one}\n`).join(""));
  const texts = new Map<string, string[]>();
  let at = 0;
  for (const one of candidates) {
    const end = out.indexOf(10, at);
    const size = Number(/ blob (\d+)$/.exec(out.subarray(at, end).toString("utf8"))?.[1] ?? -1);
    at = end + 1;
    if (size < 0) continue;
    texts.set(one, out.subarray(at, at + size).toString("utf8").replace(/\n$/, "").split("\n").map((line) => line.trim()));
    at += size + 1;
  }
  for (const [file, lines] of added) {
    let best: { shared: number; lines: string[] } | undefined;
    for (const [one, text] of texts) {
      if (named(one) !== named(file)) continue;
      const left = new Map<string, number>();
      for (const line of text) left.set(line, (left.get(line) ?? 0) + 1);
      const shared = lines.filter((line) => (left.get(line) ?? 0) > 0 && left.set(line, left.get(line)! - 1) !== undefined).length;
      if (best === undefined || shared > best.shared) best = { shared, lines: text };
    }
    if (best === undefined || best.shared === 0 || best.shared * 2 < lines.length) continue;
    for (const line of best.lines) moved.set(line, (moved.get(line) ?? 0) + 1);
  }
  return moved;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };

const FLIP: Readonly<Record<string, string>> = {
  "===": "!==", "!==": "===", "==": "!=", "!=": "==",
  "<": ">=", ">=": "<", ">": "<=", "<=": ">",
  "+": "-", "-": "+", "&&": "||", "||": "&&", "??": "&&",
};

const LOGGING = /^(?:console\.\w+|process\.(?:stdout|stderr)\.write|(?:[\w$]+\.)*(?:log|logger|debug|info|warn|trace)(?:\.\w+)?)$/;
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;
const TS_EXPRESSIONS = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"]);
const TYPE_KEYS = new Set(["typeAnnotation", "typeParameters", "typeArguments", "returnType", "superTypeParameters", "implements", "loc", "extra", "comments", "leadingComments", "trailingComments", "innerComments"]);

export function fileBreaks(file: string, text: string, lines: readonly number[], arid: readonly AridLine[] = [], learned: readonly LearnedKind[] = []): Break[] {
  const parsed = (source: string): Node | undefined => {
    try {
      return parse(source, {
        sourceType: "unambiguous", errorRecovery: false,
        plugins: /\.[cm]?tsx?$/.test(file) ? (file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"]) : ["jsx"],
      }).program as unknown as Node;
    } catch {
      return undefined;
    }
  };
  const program = parsed(text);
  if (program === undefined) return [];
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const lineOf = (offset: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const sourceOf = (line: number): string => text.slice(starts[line - 1], starts[line] ?? text.length).trim();
  const dry: [number, number][] = [];
  const found: Break[] = [];
  const removals: Break[] = [];
  const add = (at: number, length: number, replacement: string, what: string, into = found): void => {
    const line = lineOf(at);
    into.push({ file, line, source: sourceOf(line), what, at, length, replacement });
  };
  const visit = (node: Node): void => {
    if (TS_EXPRESSIONS.has(node.type)) {
      visit(node["expression"] as Node);
      return;
    }
    if (node.type.startsWith("TS")) return;
    if (node.type === "CallExpression" && LOGGING.test(text.slice((node["callee"] as Node).start, (node["callee"] as Node).end))) dry.push([node.start, node.end]);
    if (node.type === "VariableDeclarator" && (node["id"] as Node).type === "Identifier" && CONSTANT.test((node["id"] as unknown as { name: string }).name) && node["init"] != null) dry.push([node.start, node.end]);
    if (node.type === "BinaryExpression" || node.type === "LogicalExpression") {
      const operator = node["operator"] as string;
      const left = node["left"] as Node;
      const right = node["right"] as Node;
      const words = (side: Node): boolean => side.type === "StringLiteral" || side.type === "TemplateLiteral";
      const flipped = FLIP[operator];
      if (flipped !== undefined && !((operator === "+" || operator === "-") && (words(left) || words(right)))) {
        const at = text.indexOf(operator, left.end);
        if (at !== -1 && at < right.start) add(at, operator.length, flipped, `\`${operator}\` to \`${flipped}\``);
      }
    }
    if (node.type === "BooleanLiteral") add(node.start, node.end - node.start, String(!node["value"]), `\`${String(node["value"])}\` to \`${String(!node["value"])}\``);
    if (node.type === "UnaryExpression" && node["operator"] === "!") add(node.start, 1, "", "`!` dropped");
    if (node.type === "BlockStatement" && (node["body"] as Node[]).length > 0) add(node.start, node.end - node.start, "{}", "block emptied", removals);
    if (node.type === "ExpressionStatement") {
      const expression = node["expression"] as Node;
      const call = expression.type === "AwaitExpression" ? expression["argument"] as Node : expression;
      const callee = call["callee"] as Node | undefined;
      if ((call.type === "CallExpression" || call.type === "OptionalCallExpression") && callee !== undefined && callee.type !== "Super") {
        const named = text.slice(callee.start, callee.end);
        if (!LOGGING.test(named)) add(node.start, node.end - node.start, ";", named.length <= 40 && !named.includes("\n") ? `call to \`${named}\` dropped` : "call dropped", removals);
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (TYPE_KEYS.has(key)) continue;
      for (const one of Array.isArray(child) ? child : [child]) {
        if (one !== null && typeof one === "object" && typeof (one as Node).type === "string" && typeof (one as Node).start === "number") visit(one as Node);
      }
    }
  };
  visit(program);
  const wanted = new Set(lines);
  const aridHere = new Set(arid.filter((entry) => entry.file === file).map((entry) => entry.source));
  const taken = new Set<number>();
  const fits = (one: Break): boolean => wanted.has(one.line) && !aridHere.has(one.source) && !dry.some(([start, end]) => one.at >= start && one.at < end);
  const first = (some: readonly Break[]): Break[] => some
    .filter(fits)
    .sort((a, b) => a.at - b.at)
    .filter((one) => !taken.has(one.line) && taken.add(one.line) !== undefined);
  const kinds = learned.filter((kind) => ESCAPE_ID.test(kind.pattern));
  const learnedHere = kinds.length === 0 ? [] : [...wanted].sort((a, b) => a - b).flatMap((line) => {
    if (line < 1 || line > starts.length) return [];
    const start = starts[line - 1]!;
    const own = text.slice(start, starts[line] === undefined ? text.length : starts[line]! - 1);
    for (const kind of kinds) {
      let find: RegExp;
      try {
        find = new RegExp(kind.find);
      } catch {
        continue;
      }
      const match = find.exec(own);
      if (match === null) continue;
      const changed = own.replace(find, kind.replace);
      if (changed === own) continue;
      const replacement = changed.slice(match.index, changed.length - (own.length - match.index - match[0].length));
      const one: Break = { file, line, source: sourceOf(line), what: kind.what, at: start + match.index, length: match[0].length, replacement, pattern: kind.pattern };
      if (!fits(one) || parsed(text.slice(0, one.at) + replacement + text.slice(one.at + one.length)) === undefined) continue;
      taken.add(line);
      return [one];
    }
    return [];
  });
  return [...learnedHere, ...first(found), ...first(removals)].sort((a, b) => a.at - b.at);
}

export function spread<T>(breaks: readonly T[], cap = BREAK_CAP): T[] {
  if (breaks.length <= cap) return [...breaks];
  return Array.from({ length: cap }, (_, index) => breaks[Math.floor((index * breaks.length) / cap)]!);
}

export function changeBreaks(root: string, diff: string, arid: readonly AridLine[] = [], cap = BREAK_CAP, moved: ReadonlyMap<string, number> = deletedLines([diff]), learned: readonly LearnedKind[] = []): { breaks: Break[]; candidates: number } {
  const left = new Map(moved);
  const all = [...addedLines(diff)].sort(([a], [b]) => a.localeCompare(b)).flatMap(([file, lines]) => {
    if (!mutable(file) || !existsSync(path.join(root, file))) return [];
    const text = readFileSync(path.join(root, file), "utf8");
    const rows = text.split("\n");
    const written = lines.filter((line) => {
      const source = (rows[line - 1] ?? "").trim();
      const count = left.get(source) ?? 0;
      if (count === 0) return true;
      left.set(source, count - 1);
      return false;
    });
    return fileBreaks(file, text, written, arid, learned);
  });
  const fromLearned = all.filter((one) => one.pattern !== undefined);
  const generic = all.filter((one) => one.pattern === undefined);
  const genericRoom = Math.min(generic.length, Math.max(Math.min(GENERIC_BASELINE, cap), cap - fromLearned.length));
  const chosen = new Set([...spread(fromLearned, cap - genericRoom), ...spread(generic, genericRoom)]);
  return { breaks: all.filter((one) => chosen.has(one)), candidates: all.length };
}

export function oldTestName(test: string): string {
  return test.replace(/(\.(?:test|spec)\.[cm]?[jt]sx?)$/, ".mutation-old$1");
}

export function editedTests(diff: string): Map<string, number> {
  const edited = new Map<string, number>();
  let from: string | undefined;
  let file: string | undefined;
  let line = 0;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git")) [from, file, line] = [undefined, undefined, 0];
    else if (line === 0 && text.startsWith("--- ")) from = text.slice(4).trim().replace(/^a\//, "");
    else if (line === 0 && text.startsWith("+++ ")) {
      const to = text.slice(4).trim().replace(/^b\//, "");
      file = to === from && TEST.test(to) && !to.startsWith("docs/") && !to.split("/").slice(0, -1).some((folder) => SKIPPED.has(folder)) ? to : undefined;
    } else if (file !== undefined) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      if (hunk !== null) line = Number(hunk[1]);
      else if (line > 0 && (text.startsWith("+") || text.startsWith("-"))) {
        if (!edited.has(file)) edited.set(file, Math.max(1, line));
        if (text.startsWith("+")) line++;
      } else if (line > 0 && text.startsWith(" ")) line++;
    }
  }
  return edited;
}

function addedTests(diff: string): string[] {
  const added: string[] = [];
  let fresh = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git")) fresh = false;
    else if (text.startsWith("--- ")) fresh = text.slice(4).trim() === "/dev/null";
    else if (fresh && text.startsWith("+++ ")) {
      const file = text.slice(4).trim().replace(/^b\//, "");
      if (TEST.test(file) && !file.startsWith("docs/") && !file.split("/").slice(0, -1).some((folder) => SKIPPED.has(folder))) added.push(file);
      fresh = false;
    }
  }
  return added;
}

function textAt(root: string, commit: string, file: string): string | undefined {
  try {
    return execFileSync("git", ["show", `${commit}:./${file}`], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  } catch {
    return undefined;
  }
}

const UNSEEN_LOAD = /(?<![\w$])(?:spawn|spawnSync|execFile|execFileSync|execSync|fork)\s*\(|(?<![.\w$])exec\s*\(|\bimport\s*\(\s*(?!["'][^"'`]*["']\s*[,)])/;

export function unitOf(file: string): string | undefined {
  return folderOf(file) ?? /^(?:infra|plugins)\/[^/]+(?=\/)/.exec(file.replace(/\\/g, "/"))?.[0];
}

const ROOT_UNIT = "";

export function readReach(root: string, folders: readonly string[]): Reach {
  const packages: SurveyPackage[] = readPackages(root).map(({ folder, name }) => {
    let exports: Record<string, string> = {};
    try {
      const json = JSON.parse(readFileSync(path.join(root, folder, "package.json"), "utf8")) as { exports?: unknown };
      const raw = typeof json.exports === "string" ? { ".": json.exports } : json.exports;
      if (typeof raw === "object" && raw !== null) exports = Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    } catch {
    }
    return { root: `${folder}/`, name, exports };
  });
  const files: SourceFile[] = folders.flatMap((folder) => codeUnder(root, folder)).map((file) => ({ path: file, text: readFileSync(path.join(root, file), "utf8") }));
  const paths = new Set(files.map((file) => file.path));
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const dependents = new Map<string, Set<string>>();
  const imports = new Map<string, Set<string>>();
  const commands = readCommandGraph(files.filter((file) => mutable(file.path)), files.filter((file) => TEST.test(file.path)));
  const exported = (specifier: string): { root: string; to: string | undefined } | undefined => {
    const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]!;
    const pkg = byName.get(name);
    if (pkg === undefined) return undefined;
    const target = pkg.exports[specifier === name ? "." : `.${specifier.slice(name.length)}`];
    return { root: pkg.root, to: target === undefined ? undefined : located(path.posix.normalize(pkg.root + target), paths) };
  };
  for (const file of files) {
    const targets = [...dependenciesOf(file, paths, packages)];
    for (const specifier of specifiersOf(file)) {
      const found = exported(specifier);
      if (found?.to !== undefined && !file.path.startsWith(found.root)) targets.push(found.to);
    }
    targets.push(...bundledBy(file, paths));
    targets.push(...reportedBy(file, exported));
    targets.push(...urledBy(file, paths));
    targets.push(...(commands.reaching.get(file.path) ?? []));
    for (const to of targets) {
      dependents.set(to, (dependents.get(to) ?? new Set()).add(file.path));
      imports.set(file.path, (imports.get(file.path) ?? new Set()).add(to));
    }
  }
  const maps = new Map<string, Record<string, Record<string, number>>>();
  const mapOf = (folder: string): Record<string, Record<string, number>> => {
    let map = maps.get(folder);
    if (map === undefined) {
      try {
        map = JSON.parse(readFileSync(path.join(root, folder, COVERAGE_MAP), "utf8")) as Record<string, Record<string, number>>;
      } catch {
        map = {};
      }
      maps.set(folder, map);
    }
    return map;
  };
  const mapped = (file: string): string | undefined => folderOf(file) ?? (folders.includes(ROOT_UNIT) && unitOf(file) === undefined ? ROOT_UNIT : undefined);
  const numbersOf = new Map(files.filter((file) => TEST.test(file.path)).map((file) => {
    const story = path.posix.basename(mapped(file.path) ?? "");
    return [file.path, new Set([...file.text.matchAll(NUMBERED_TEST)].filter(([, prefix]) => prefix === undefined || prefix === story).map(([, , number]) => number!))];
  }));
  const measured = (file: string): string[] => {
    const folder = mapped(file);
    if (folder === undefined) return [];
    const credit = mapOf(folder)[folder === ROOT_UNIT ? file : file.slice(folder.length + 1)] ?? {};
    const numbers = Object.keys(credit).sort((a, b) => credit[b]! - credit[a]!);
    return numbers.flatMap((number) => [...numbersOf].filter(([test, carried]) => mapped(test) === folder && carried.has(number)).map(([test]) => test));
  };
  const closure = (file: string, edges = dependents): string[] => {
    const seen = new Set([file]);
    const order: string[] = [];
    for (let queue = [file]; queue.length > 0;) {
      const next: string[] = [];
      for (const one of queue) for (const user of edges.get(one) ?? []) if (!seen.has(user)) {
        seen.add(user);
        order.push(user);
        next.push(user);
      }
      queue = next;
    }
    return order;
  };
  const tests = (file: string, cap = TEST_CAP): string[] => {
    const reached = closure(file).filter((one) => TEST.test(one));
    const own = [...new Set([...reached.filter((one) => unitOf(one) === unitOf(file)), ...measured(file)])];
    return own.length > 0 ? own : reached.slice(0, cap);
  };
  const texts = new Map(files.map((file) => [file.path, file.text]));
  const downstream = (file: string, cap = TEST_CAP) => selectDownstream(
    [...new Set([file, ...closure(file).filter((one) => unitOf(one) === unitOf(file))].flatMap((one) => [...(commands.dependents.get(one) ?? [])]))].filter((one) => unitOf(one) !== unitOf(file)),
    closure(file).filter((one) => TEST.test(one) && unitOf(one) !== unitOf(file)),
    cap,
  );
  return {
    tests,
    candidates: (file) => {
      const named = new Set(tests(file));
      const segments = file.split("/");
      const naming = (test: string): boolean => {
        const text = texts.get(test) ?? "";
        return text.includes(file) || segments.every((segment) => ["\"", "'", "`"].some((quote) => text.includes(`${quote}${segment}${quote}`)));
      };
      return [...texts.keys()].filter((test) => TEST.test(test) && !named.has(test) && (unitOf(test) === unitOf(file) || (unitOf(file) === undefined && naming(test))))
        .filter((test) => [test, ...closure(test, imports)].some((one) => UNSEEN_LOAD.test(texts.get(one) ?? ""))).sort();
    },
    downstream: (file, cap) => downstream(file, cap).selected,
    downstreamFallback: (file, cap) => downstream(file, cap).fallback,
    damage: (file) => closure(file).filter((one) => !TEST.test(one) && !TEST_SUPPORT.test(one)).length,
    sources: (test) => closure(test, imports).filter((one) => mutable(one) && unitOf(one) === unitOf(test)),
  };
}

function bundledBy(file: SourceFile, paths: ReadonlySet<string>): string[] {
  const stdin = /\bstdin\s*:/.test(file.text);
  if (!file.text.includes("entryPoints") && !stdin) return [];
  const program = programOf(file.path, file.text);
  if (program === undefined) return [];
  const found = new Set<string>();
  const bases = [path.posix.dirname(file.path), ""];
  const visit = (value: unknown, entry: boolean): void => {
    if (Array.isArray(value)) { value.forEach((one) => visit(one, entry)); return; }
    if (value === null || typeof value !== "object" || !("type" in value)) return;
    const node = value as { type: string; value?: unknown; key?: { name?: string; value?: unknown } };
    if (entry && node.type === "StringLiteral" && typeof node.value === "string" && CODE.test(node.value)) {
      const to = bases.map((base) => located(path.posix.normalize(path.posix.join(base, node.value as string)), paths)).find((one) => one !== undefined);
      if (to !== undefined && to !== file.path) found.add(to);
    }
    const opens = node.type === "ObjectProperty" && (node.key?.name === "entryPoints" || node.key?.value === "entryPoints");
    const writes = stdin && node.type === "TemplateLiteral";
    for (const [key, child] of Object.entries(value)) if (key !== "loc" && key !== "leadingComments" && key !== "trailingComments") visit(child, entry || (opens && key === "value") || (writes && key === "expressions"));
  };
  visit(program, false);
  return [...found];
}

function reportedBy(file: SourceFile, exported: (specifier: string) => { to: string | undefined } | undefined): string[] {
  const found = new Set<string>();
  for (const [, spec] of file.text.matchAll(/--test-reporter(?:=|["'`]\s*,\s*["'`])([^"'`\s,]+)/g)) {
    const to = exported(spec!)?.to;
    if (to !== undefined && to !== file.path) found.add(to);
  }
  return [...found];
}

function urledBy(file: SourceFile, paths: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const [, , spec] of file.text.matchAll(/new URL\(\s*(["'`])([^"'`$:]+)\1\s*,\s*import\.meta\.url\s*\)/g)) {
    if (spec!.startsWith("/") || !CODE.test(spec!)) continue;
    const to = located(path.posix.normalize(path.posix.join(path.posix.dirname(file.path), spec!)), paths);
    if (to !== undefined) found.add(to);
  }
  return [...found];
}

function located(target: string, paths: ReadonlySet<string>): string | undefined {
  const stem = target.replace(/\.[cm]?jsx?$/, "");
  return [target, `${stem}.ts`, `${stem}.tsx`, `${stem}.js`, `${stem}.mjs`, `${target}/index.ts`].find((candidate) => paths.has(candidate));
}

function codeUnder(root: string, folder: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    if (folder === ROOT_UNIT && dir !== ROOT_UNIT && (existsSync(path.join(root, dir, "package.json")) || existsSync(path.join(root, dir, ".git")))) return;
    let entries;
    try {
      entries = readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const at = dir === ROOT_UNIT ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory() && !SKIPPED.has(entry.name) && !entry.name.startsWith(".")) walk(at);
      else if (entry.isFile() && CODE.test(entry.name) && !DECLARATION.test(entry.name)) found.push(at);
    }
  };
  walk(folder);
  return found;
}

export type TestRun = (root: string, tests: readonly string[], limitMs: number, env?: NodeJS.ProcessEnv, options?: { probe?: ProbeTargets; names?: readonly string[]; stop?: readonly string[]; heapMb?: number; slots?: number; waited?: (ms: number) => void }) => Promise<{ passed: boolean; ms: number; timedOut?: boolean; stopped?: true; passing?: string[]; failing?: string[]; messages?: Record<string, string>; tops?: Record<string, string>; reading?: Record<string, ProbeReading>; output?: string }>;

function runEvidence(result: Awaited<ReturnType<TestRun>>): { evidence?: string } {
  const evidence = result.output ?? (result.timedOut === true ? `timed out after ${result.ms} ms` : undefined);
  return evidence === undefined ? {} : { evidence };
}

export function testName(file: string, line: number | undefined, column: number | undefined, title: string): string {
  return `${file.split(path.sep).join("/")}:${line}:${column} ${title}`;
}

const PASS_REPORTER = `export default async function* (source) {
  const waiting = new Map();
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const file = data.entryFile ?? data.file ?? "";
    const one = [file, data.line, data.column, data.name, type === "test:pass", data.details?.error?.cause?.message ?? data.details?.error?.message];
    if (data.nesting > 0) {
      waiting.set(file, [...(waiting.get(file) ?? []), one]);
      continue;
    }
    for (const below of [...(waiting.get(file) ?? []), one]) yield JSON.stringify([...below, data.name]) + "\\n";
    waiting.delete(file);
  }
  for (const rest of waiting.values()) for (const one of rest) yield JSON.stringify(one) + "\\n";
}
`;

export const runTests: TestRun = async (root, tests, limitMs, given = process.env, options = {}) => {
  const { acquireHeavyLock } = await import(new URL("../../heavy-lock.mjs", import.meta.url).href);
  const { laneFreeEnv } = await import("@storytree/base-dev-loop/unit-run");
  const env = { ...given };
  const asked = Date.now();
  let release: (() => void) | undefined;
  try {
    release = await acquireHeavyLock({ root, what: "a mutation test run", scope: "files", env }).finally(() => options.waited?.(Date.now() - asked));
    return await runTestsUnlocked(root, tests, limitMs, laneFreeEnv(env), options);
  } finally {
    release?.();
  }
};

const runTestsUnlocked: TestRun = (root, tests, limitMs, given = process.env, options = {}) => new Promise((resolve) => {
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const temp = mkdtempSync(path.join(tmpdir(), "st-mutation-"));
  const started = Date.now();
  const { NODE_TEST_CONTEXT: _parent, ...env } = given;
  env["STORYTREE_EMBEDDER"] = "off";
  const reporter = path.join(temp, "st-mutation-reporter.mjs");
  const results = path.join(temp, "st-mutation-passing.jsonl");
  writeFileSync(reporter, PASS_REPORTER);
  const probing = probeRun(root, temp, options.probe, env);
  const named = (options.names ?? []).map((name) => `--test-name-pattern=${namePattern(name)}`);
  env["NODE_OPTIONS"] = `${env["NODE_OPTIONS"] ?? ""} --max-old-space-size=${TEST_HEAP_MB}`.trimStart();
  const heap = options.heapMb === undefined ? [] : [`--max-old-space-size=${options.heapMb}`];
  const child = spawn(process.execPath, [...heap, "--import", tsx, ...probing.args, `--test-concurrency=${options.slots ?? runSlots()}`, "--test", ...named, `--test-reporter=${pathToFileURL(reporter).href}`, `--test-reporter-destination=${results}`, "--test-reporter=spec", "--test-reporter-destination=stdout", ...tests], {
    cwd: root, env: { ...env, TMPDIR: temp, TMP: temp, TEMP: temp }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  const capture = (before: string, chunk: Buffer): string => (before + chunk.toString("utf8")).slice(-16_000);
  child.stdout?.on("data", (chunk: Buffer) => { stdout = capture(stdout, chunk); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr = capture(stderr, chunk); });
  const kill = (): void => {
    try {
      if (process.platform !== "win32" && child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
    }
  };
  const real = (where: string): string => existsSync(where) ? realpathSync(where) : where;
  const realRoot = real(root);
  const relative = (file: string): string => file === "" ? "" : path.relative(realRoot, real(file.startsWith("file:") ? fileURLToPath(file) : file));
  let timedOut = false;
  let stopped = false;
  const end = (): void => {
    if (child.pid !== undefined) killBelow(child.pid);
    kill();
  };
  const deadline = setTimeout(() => {
    timedOut = true;
    end();
  }, limitMs);
  const name = (file: string, line: number | undefined, column: number | undefined, title: string): string => testName(relative(file), line, column, title);
  const watching = watchStop(results, options.stop ?? [], name, () => {
    stopped = true;
    end();
  });
  child.once("close", (code) => {
    clearTimeout(deadline);
    clearInterval(watching);
    kill();
    const { passing, failing, messages, tops } = resultsIn(existsSync(results) ? readFileSync(results, "utf8").split("\n").filter(Boolean) : [], name);
    const probed = probing.reading(relative);
    const runnerOutput = [stdout.trim(), stderr.trim()].filter((one) => one !== "").join("\n");
    const output = [timedOut ? `timed out after ${limitMs} ms` : "", runnerOutput].filter((one) => one !== "").join("\n");
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
    resolve({ passed: code === 0 && !timedOut, ms: Date.now() - started, ...(timedOut ? { timedOut } : {}), ...(stopped ? { stopped: true as const } : {}), passing, failing, messages, tops, ...(output === "" ? {} : { output }), ...probed });
  });
});

function killBelow(pid: number): void {
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore", timeout: 10_000, windowsHide: true });
      return;
    }
    const children = new Map<number, number[]>();
    for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 10_000 }).split("\n")) {
      const [one, parent] = line.trim().split(/\s+/).map(Number);
      if (!one || parent === undefined) continue;
      children.set(parent, [...(children.get(parent) ?? []), one]);
    }
    const below: number[] = [];
    const walk = (parent: number): void => {
      for (const one of children.get(parent) ?? []) {
        below.push(one);
        walk(one);
      }
    };
    walk(pid);
    for (const one of below) {
      try {
        process.kill(one, "SIGKILL");
      } catch {
      }
    }
  } catch {
  }
}

function loadedFiles(coverage: string, real: string, changed: Iterable<string>): Set<string> {
  const found = new Set<string>();
  const texts = [...changed].map((file) => [file, readFileSync(path.join(real, file), "utf8")] as const);
  for (const name of readdirSync(coverage).filter((one) => one.endsWith(".json"))) {
    try {
      const { result: scripts, "source-map-cache": cache } = JSON.parse(readFileSync(path.join(coverage, name), "utf8")) as { result?: { url?: string }[]; "source-map-cache"?: Record<string, { data?: { sources?: string[]; sourcesContent?: (string | null)[] } }> };
      for (const { url } of scripts ?? []) {
        const data = url === undefined ? undefined : (cache?.[url] ?? (url.startsWith("file:") ? cache?.[pathToFileURL(fileURLToPath(url)).href] : undefined))?.data;
        for (const [file, text] of texts) if (data?.sourcesContent?.includes(text)) found.add(file);
        for (const at of [url, ...(data?.sources ?? [])]) {
          if (!at?.startsWith("file:")) continue;
          const relative = path.relative(real, fileURLToPath(at));
          if (!relative.startsWith("..") && !path.isAbsolute(relative)) found.add(relative.split(path.sep).join("/"));
        }
      }
    } catch {
      continue;
    }
  }
  return found;
}

function defaultReach(root: string, breaks: readonly Break[], editing: readonly (readonly [string, number])[]): Reach {
  const packages = readPackages(root);
  const graph = new PackageGraph(packages);
  const files = [...breaks.map((one) => one.file), ...editing.map(([test]) => test)];
  const own = [...new Set(files.map((file) => unitOf(file)).filter((folder): folder is string => folder !== undefined))];
  const rooted = packages.length === 0 && files.some((file) => unitOf(file) === undefined);
  const naming = files.filter((file) => unitOf(file) === undefined).flatMap((file) => testsNaming(root, file));
  return readReach(root, [...new Set([...own, ...naming, ...(rooted ? [ROOT_UNIT] : []), ...graph.downstream(own)])]);
}

function judgingOf(root: string, diff: string, editing: readonly (readonly [string, number])[], reach: Reach, arid: readonly AridLine[], cap = BREAK_CAP, from?: string) {
  const share = Math.max(1, Math.floor(cap / Math.max(1, editing.length)));
  const added = new Map(addedTests(diff).filter((file) => existsSync(path.join(root, file))).map((file) => [file, readFileSync(path.join(root, file), "utf8")] as const));
  return editing.map(([test, at]) => {
    const all = (reach.sources?.(test) ?? []).flatMap((file) => {
      const text = readFileSync(path.join(root, file), "utf8");
      return fileBreaks(file, text, Array.from({ length: text.split("\n").length }, (_, index) => index + 1), arid);
    });
    const old = from === undefined ? undefined : textAt(root, from, test);
    const moved = old === undefined ? [] : movedInto(test, old, readFileSync(path.join(root, test), "utf8"), added);
    return { test, at, old, moved, breaks: spread(all, share) };
  });
}

export async function mutationReport(root: string, diff: string, arid: readonly AridLine[] = [], options: { run?: TestRun; reach?: Reach; cap?: number; budgetMs?: number; deadline?: number; now?: () => number; scratch?: string; moved?: ReadonlyMap<string, number>; from?: string; learned?: readonly LearnedKind[]; learnedFrom?: string; env?: NodeJS.ProcessEnv; machine?: { memoryBytes: number; cores: number }; slotWait?: SlotWait } = {}): Promise<MutationReport> {
  const scratch = options.scratch ?? tmpdir();
  TestPostgres.sweep(scratch);
  sweepCopies(scratch);
  const now = options.now ?? Date.now;
  const started = now();
  const slotWait = options.slotWait ?? new SlotWait();
  const waitedBefore = slotWait.total;
  const run = slotWait.timing(options.run ?? runTests);
  const { breaks, candidates } = changeBreaks(root, diff, arid, options.cap, options.moved, options.learned);
  const editing = [...editedTests(diff)].filter(([test]) => existsSync(path.join(root, test))).sort(([a], [b]) => a.localeCompare(b));
  if (breaks.length === 0 && editing.length === 0) return { ran: true, planted: 0, caught: 0, survivors: [], notRun: [], candidates, ms: now() - started };
  const reach = options.reach ?? defaultReach(root, breaks, editing);
  const judging = judgingOf(root, diff, editing, reach, arid, options.cap, options.from);
  const survivors: Survivor[] = [];
  const notRun: { file: string; line: number; why: string }[] = [];
  const leftOut: { file: string; tests: string[] }[] = [];
  const leftOutEvidence: Record<string, Record<string, string>> = {};
  const edited: EditedTest[] = [];
  let caught = 0;
  const byFile = new Map<string, Break[]>();
  for (const one of breaks) byFile.set(one.file, [...(byFile.get(one.file) ?? []), one]);
  const budget = options.budgetMs ?? BRIEF_BUDGET_MS;
  const left = (): number => options.deadline === undefined ? budget - (now() - started) + slotWait.total - waitedBefore : options.deadline + slotWait.total - now();
  const unbroken = new Map<string, Unbroken>();
  const topOf = new Map<string, string>();
  const timings = new Map<string, number | undefined>();
  const probe = probeOf(root, byFile);
  const counts = (test: string): boolean => {
    const known = unbroken.get(test)!;
    return known.passed || (known.passing?.length ?? 0) > 0;
  };
  const unit = (file: string): string => unitOf(file) ?? file.split("/")[0]!;
  const copied = new Set([...byFile.keys()].flatMap((file) => [file, ...reach.tests(file), ...(reach.candidates?.(file) ?? []), ...reach.downstream(file), ...(reach.downstreamFallback?.(file) ?? [])])
    .concat(judging.flatMap(({ test, moved, breaks: some }) => [test, ...moved, ...some.map((one) => one.file)])).map(unit));
  const copy = copyCheckout(root, copied, scratch);
  const postgres = new TestPostgres(true, scratch);
  const scene = { root, copy, run, left, env: async () => ({ ...(await postgres.env()), ...options.env }), ...(options.machine === undefined ? {} : { machine: options.machine }) };
  const measure = async (test: string, env: NodeJS.ProcessEnv): Promise<Set<string>> => {
    const coverage = mkdtempSync(path.join(scratch, "st-mutation-coverage-"));
    const found = new Set<string>();
    try {
      const result = await run(copy, [test], left(), { ...env, NODE_V8_COVERAGE: coverage });
      if (!result.timedOut || left() > 0) unbroken.set(test, { passed: result.passed, ms: result.ms, passing: passingIn(test, result.passing), ...runEvidence(result) });
      for (const one of loadedFiles(coverage, realpathSync(copy), byFile.keys())) found.add(one);
    } finally {
      try {
        rmSync(coverage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {}
    }
    return found;
  };
  const later: Later[] = [];
  const importing = new Set<string>();
  const loadedBy = loadedByCache(left, async (test) => measure(test, { ...(await postgres.env()), ...options.env }));
  const changedTests = new Set([...editedTests(diff).keys(), ...addedTests(diff)]);
  try {
    for (const [file, planted] of byFile) {
      const damage = reach.damage(file);
      const imported = reach.tests(file);
      if (imported.length > 0) importing.add(file);
      const tests = imported.length > 0 ? imported : await loadedBy(file, reach.candidates?.(file) ?? []);
      if (tests.length === 0) {
        survivors.push(...planted.map(({ line, source, what, pattern }) => ({ file, line, source, what, ...(pattern === undefined ? {} : { pattern }), damage, untried: true as const })));
        continue;
      }
      const env = { ...(await postgres.env()), ...options.env };
      const passingOf = async (some: readonly string[]): Promise<string[] | undefined> => {
        const unknown = some.filter((test) => !unbroken.has(test));
        if (unknown.length > 0 && left() > 0) {
          const whole = await run(copy, unknown, left(), env, { probe });
          if (whole.passed) for (const test of unknown) unbroken.set(test, { passed: true, ms: whole.ms / unknown.length, passing: passingIn(test, whole.passing), ...runEvidence(whole), ...probedIn(test, whole, topOf) });
          else for (const test of keepNamedWhole(unbroken, unknown, whole, topOf)) {
            if (left() <= 0) break;
            const alone = await run(copy, [test], left(), env, { probe });
            if (!alone.timedOut || left() > 0) unbroken.set(test, { passed: alone.passed, ms: alone.ms, passing: passingIn(test, alone.passing), ...runEvidence(alone), ...probedIn(test, alone, topOf) });
          }
        }
        return some.every((test) => unbroken.has(test)) ? some.filter(counts) : undefined;
      };
      const original = readFileSync(path.join(root, file), "utf8");
      const planting: Planting = { unbroken, topOf, left, run: (some, limitMs, given) => {
        const ceiling = heapCeilingMb(some.map((test) => unbroken.get(test)?.reading?.heap));
        return run(copy, some, limitMs, env, { ...given, ...(ceiling === undefined ? {} : { heapMb: ceiling, slots: runSlots(ceiling, options.machine?.memoryBytes, options.machine?.cores) }) });
      } };
      const tried = async (one: Break, judge: (key: string) => Promise<"caught" | "survived" | "out">): Promise<"caught" | "survived" | "out"> => {
        if (left() <= 0) return "out";
        try {
          plantedText = original.slice(0, one.at) + one.replacement + original.slice(one.at + one.length);
          writeFileSync(path.join(copy, file), plantedText);
          return await judge(`${file}:${one.line}`);
        } finally {
          plantedText = undefined;
          writeFileSync(path.join(copy, file), original);
        }
      };
      const [first, rest] = ownFirst(tests, changedTests);
      const passing = await passingOf(first);
      if (passing === undefined) {
        notRun.push(...planted.map(({ line }) => ({ file, line, why: OUT_OF_TIME })));
        continue;
      }
      let plantedText: string | undefined;
      const limitOf = creditedLimit({ copy, file, original, planting, timings, planted: () => plantedText });
      const missed: Break[] = passing.length === 0 ? [...planted] : [];
      if (passing.length > 0) for (const one of planted) {
        const outcome = await tried(one, (key) => creditedOutcome(planting, key, passing, limitOf));
        if (outcome === "out") notRun.push({ file, line: one.line, why: OUT_OF_TIME });
        else if (outcome === "survived") missed.push(one);
        else caught++;
      }
      later.push({ file, damage, tests: first, passing, missed, tried, passingOf, planting, rest, limitOf });
    }
    later.splice(0, later.length, ...await withLoaded(later, importing, reach.candidates, loadedBy));
    caught += await restPasses(later, notRun);
    for (const entry of later) {
      const result = await secondPass(entry, { reach, unbroken, counts });
      caught += result.caught;
      notRun.push(...result.notRun);
      survivors.push(...result.survivors);
      if (result.leftOut !== undefined) leftOut.push(result.leftOut);
      if (result.leftOutEvidence !== undefined) leftOutEvidence[entry.file] = result.leftOutEvidence;
    }
    edited.push(...await judgeEachEdited(scene, options.from, judging));
  } finally {
    await postgres.stop();
    rmSync(copy, { recursive: true, force: true });
  }
  survivors.sort((a, b) => b.damage - a.damage || a.file.localeCompare(b.file) || a.line - b.line);
  return { ran: true, planted: breaks.length, caught, survivors, notRun, ...(leftOut.length === 0 ? {} : { leftOut }), ...(Object.keys(leftOutEvidence).length === 0 ? {} : { leftOutEvidence }), candidates, ...(edited.length === 0 ? {} : { edited }), ms: now() - started, ...slotWait.since(waitedBefore) };
}

export async function storyMutation(root: string, packages: readonly string[], options: { cap: number; budgetMs: number; run?: TestRun; scratch?: string }): Promise<{ planted: number; caught: number; judged: number; ms: number }> {
  const git = (args: string[], input?: string) => execFileSync("git", args, { cwd: root, encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const empty = git(["hash-object", "-t", "tree", "--stdin"], "").trim();
  const diff = git(["diff", "--no-color", empty, "HEAD", "--", ...packages]);
  const report = await mutationReport(root, diff, [], { ...(options.run === undefined ? {} : { run: options.run }), ...(options.scratch === undefined ? {} : { scratch: options.scratch }), reach: readReach(root, packages), cap: options.cap, budgetMs: options.budgetMs, moved: new Map() });
  if (!report.ran) return { planted: 0, caught: 0, judged: 0, ms: 0 };
  return { planted: report.planted, caught: report.caught, judged: report.caught + report.survivors.length, ms: report.ms };
}

export function copyCheckout(root: string, copied: ReadonlySet<string>, scratch: string): string {
  const real = realpathSync(root);
  const copy = mkdtempSync(path.join(scratch, `${COPY_FOLDER}${process.pid}-`));
  const link = (target: string, to: string, at = target): void => {
    if (statSync(target).isDirectory()) symlinkSync(at, to, "junction");
    else copyFileSync(target, to);
  };
  const relinked = (from: string, to: string): void => {
    let target: string;
    try {
      target = realpathSync(from);
    } catch {
      return;
    }
    const relative = path.relative(real, target);
    link(target, to, relative.startsWith("..") || path.isAbsolute(relative) ? target : path.join(copy, relative));
  };
  const relink = (folder: string): void => {
    const modules = path.join(real, folder, "node_modules");
    if (!existsSync(modules)) return;
    mkdirSync(path.join(copy, folder, "node_modules"));
    for (const name of readdirSync(modules)) {
      const from = path.join(modules, name);
      const to = path.join(copy, folder, "node_modules", name);
      if (name.startsWith("@")) {
        mkdirSync(to);
        for (const scoped of readdirSync(from)) relinked(path.join(from, scoped), path.join(to, scoped));
      } else relinked(from, to);
    }
  };
  const mirror = (folder: string): void => {
    for (const entry of readdirSync(path.join(real, folder), { withFileTypes: true })) {
      const relative = folder === "" ? entry.name : `${folder}/${entry.name}`;
      const from = path.join(real, relative);
      const to = path.join(copy, relative);
      if (relative === ".git") continue;
      if (copied.has(relative)) {
        cpSync(from, to, { recursive: true, filter: (source) => source !== path.join(from, "node_modules") });
        if (entry.isDirectory()) relink(relative);
      } else if ([...copied].some((one) => one.startsWith(`${relative}/`))) {
        mkdirSync(to);
        mirror(relative);
      } else if (existsSync(from)) link(from, to);
    }
  };
  mirror("");
  repositoryOf(real, copy);
  return copy;
}

function repositoryOf(real: string, copy: string): void {
  const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  let objects: string, head: string;
  try {
    objects = path.resolve(real, git(real, "rev-parse", "--git-path", "objects"));
    head = git(real, "rev-parse", "HEAD");
  } catch {
    return;
  }
  git(copy, "init", "-q");
  writeFileSync(path.join(copy, ".git", "objects", "info", "alternates"), `${objects}\n`);
  writeFileSync(path.join(copy, ".git", "HEAD"), `${head}\n`);
}

export function sweepCopies(scratch: string): void {
  let names: string[];
  try {
    names = readdirSync(scratch);
  } catch {
    return;
  }
  for (const name of names) {
    const owner = Number(new RegExp(`^${COPY_FOLDER}(\\d+)-`).exec(name)?.[1]);
    if (Number.isInteger(owner) && owner > 0 && !alive(owner)) rmSync(path.join(scratch, name), { recursive: true, force: true });
  }
}

export function mutationText(report: MutationReport, folder?: string): string {
  const name = folder === undefined ? "Mutation report" : `Mutation report on the checkout ${folder}`;
  if (!report.ran) return `${name}: not run (${report.reason}). Nothing of it is recorded, and nothing waits on it.`;
  const edited = report.edited ?? [];
  if (report.planted === 0 && edited.length === 0) return `${name}: the change adds no line a break fits outside arid code, so none was planted.`;
  const weakenings = edited.flatMap(({ weakened }) => weakened).length;
  const survived = report.notRun.filter(({ why }) => survivedSomeTests(why)).length;
  return [
    report.planted === 0 ? `${name}: the change adds no line a break fits outside arid code; the test file${edited.length === 1 ? " it edits is" : "s it edits are"} judged old against new below.` : `${name}: ${report.planted} break${report.planted === 1 ? "" : "s"} planted on the change's lines${report.candidates > report.planted ? ` (spread from ${report.candidates})` : ""}, ${report.caught} caught by a test, ${report.survivors.length} survived${report.notRun.length === 0 ? "" : `, ${report.notRun.length} not run${survived === 0 ? "" : ` (${survived} of them survived the tests that ran)`}`}, in ${Math.round(report.ms / 1000)} s.`,
    ...(report.waitedMs === undefined ? [] : [`The report ${slotWaitText(report.waitedMs)}.`]),
    ...(report.survivors.length === 0 ? [] : [
      "Each survivor is recorded as a hit with this review, for the implementer to answer: add or fix a test that notices it, or reject it with a reason, which puts its line on the arid list. Not yours to judge; most damaging first:",
      ...report.survivors.map((one) => `  ${one.file}:${one.line}  ${one.what}${learnedFrom(one)}${one.untried ? ", untried: no test reaches the file" : ""}  (${one.damage} file${one.damage === 1 ? "" : "s"} depend on it)\n    ${one.source}`),
    ]),
    ...report.notRun.map((one) => `  not run  ${one.file}:${one.line}: ${one.why}`),
    ...(report.leftOut ?? []).flatMap(({ file, tests }) => [
      `  left out  ${file}: ${tests.join(", ")} ${tests.length === 1 ? "fails" : "fail"} with nothing broken, so ${tests.length === 1 ? "it" : "they"} judged none of the file's breaks`,
      ...tests.flatMap((test) => {
        const evidence = report.leftOutEvidence?.[file]?.[test];
        return evidence === undefined ? [] : [`      ${test}:\n${evidence}`];
      }),
    ]),
    ...(weakenings === 0 ? [] : ["Each weakening is a break an edited test's version before the change caught and its new version misses. It is recorded as a hit on the test file, for the implementer to answer: restore the check the edit dropped, or reject it with a reason."]),
    ...edited.flatMap((one) => [
      one.planted === 0 || one.notRun === one.planted && one.why !== undefined
        ? `  edited test  ${one.test}: ${one.why === STANDS_WHOLE ? "judged with no run" : "not judged"}: ${one.why}`
        : `  edited test  ${one.test}: ${one.planted} break${one.planted === 1 ? "" : "s"} planted on the source it reaches, each run against its version before the change and its new one: the old caught ${one.caught}, the new missed ${one.weakened.length} of those${one.notRun === 0 ? "" : `, ${one.notRun} not run (${one.why})`}`,
      ...one.weakened.map((weak) => `    weakened  ${weak.file}:${weak.line}  ${weak.what}, caught by its old ${weak.titles.map((title) => `"${title}"`).join(", ")}, missed by the new\n      ${weak.source}`),
    ]),
  ].join("\n");
}

function weakeningFound(test: string, one: MutationWeakening, folder?: string): string {
  return `weakened test${folder === undefined ? "" : ` in the checkout ${folder}`}: the edited ${test} misses ${one.what} at ${one.file}:${one.line} (\`${one.source}\`), which its version before the change caught (${one.titles.map((title) => `"${title}"`).join(", ")}); restore the check the edit dropped, or reject it with a reason`;
}

function learnedFrom(one: Survivor): string {
  return one.pattern === undefined ? "" : ` (a learned break answering ${one.pattern})`;
}

function survivorFound(one: Survivor, folder?: string): string {
  return `mutation survivor${folder === undefined ? "" : ` in the checkout ${folder}`}: ${one.what}${learnedFrom(one)} on \`${one.source}\` ${one.untried ? "is reached by no test" : "was noticed by no test reaching the file"} (${one.damage} file${one.damage === 1 ? "" : "s"} depend on it); add or fix a test that notices it, and see it red against the break with \`quality kill <hit> <test file>\`, given this hit's number, or reject it to put the line on the arid list`;
}

type Pool = Awaited<ReturnType<typeof ledgerDatabase>>;

export async function aridList(server: Pick<Storytree, "ownDatabase">, project: string): Promise<AridLine[]> {
  const pool: Pool = await ledgerDatabase(server);
  const { rows } = await pool.query<{ file: string; source: string }>("SELECT file, source FROM quality_arid WHERE project = $1 ORDER BY file, source", [project]);
  return rows;
}

export async function reportForBrief(server: Pick<Storytree, "ownDatabase">, project: string, change: string, iteration: number, root: string, diff: string, options: Parameters<typeof mutationReport>[3] = {}): Promise<MutationReport> {
  const report = await runReport(server, project, root, diff, options);
  await keepReport(server, project, change, iteration, report);
  return report;
}

export type KeptReport = MutationReport & { readonly outside?: readonly OutsideReport[] };

export interface OutsideReport {
  readonly folder: string;
  readonly report: MutationReport;
}

async function runReport(server: Pick<Storytree, "ownDatabase">, project: string, root: string, diff: string, options: Parameters<typeof mutationReport>[3]): Promise<MutationReport> {
  const slotWait = options?.slotWait ?? new SlotWait();
  const waitedBefore = slotWait.total;
  try {
    return await mutationReport(root, diff, await aridList(server, project), { ...options, slotWait, learned: options?.learned ?? learnedKinds(options?.learnedFrom) });
  } catch (error) {
    return { ran: false, reason: slotWait.reason(error as Error, waitedBefore) };
  }
}

async function keepReport(server: Pick<Storytree, "ownDatabase">, project: string, change: string, iteration: number, report: KeptReport): Promise<void> {
  const pool: Pool = await ledgerDatabase(server);
  await pool.query(
    `INSERT INTO quality_mutations (project, change, iteration, report) VALUES ($1, $2, $3, $4)
     ON CONFLICT (project, change, iteration) DO UPDATE SET report = EXCLUDED.report, at = now()`,
    [project, change, iteration, JSON.stringify(report)],
  );
}

export async function recordSurvivors(server: Pick<Storytree, "ownDatabase">, project: string, change: string, iteration: number): Promise<HitRow[]> {
  const pool: Pool = await ledgerDatabase(server);
  const review = `${change}#${iteration}`;
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ report: KeptReport; recorded: boolean }>(
      "SELECT report, recorded FROM quality_mutations WHERE project = $1 AND change = $2 AND iteration = $3 FOR UPDATE",
      [project, change, iteration],
    );
    const kept = rows[0];
    if (kept === undefined || kept.recorded) return [];
    const survivors = [
      ...(kept.report.ran ? kept.report.survivors.map((one) => ({ one, folder: undefined })) : []),
      ...(kept.report.outside ?? []).flatMap(({ folder, report }) => (report.ran ? report.survivors.map((one) => ({ one, folder })) : [])),
    ];
    const weakenings = [
      ...(kept.report.ran ? (kept.report.edited ?? []).map((one) => ({ one, folder: undefined })) : []),
      ...(kept.report.outside ?? []).flatMap(({ folder, report }) => (report.ran ? (report.edited ?? []).map((one) => ({ one, folder })) : [])),
    ].flatMap(({ one, folder }) => one.weakened.map((weak) => ({ package: packageOf(one.test), file: one.test, line: one.at, found: weakeningFound(one.test, weak, folder) })));
    const ran = [
      { check: MUTATION_SURVIVOR, foundBy: "mutation" as const, hits: survivors.map(({ one, folder }) => ({ package: packageOf(one.file), file: one.file, line: one.line, found: survivorFound(one, folder), source: one.source })) },
      { check: MUTATION_WEAKENING, foundBy: "mutation" as const, hits: weakenings },
    ].filter(({ hits }) => hits.length > 0);
    const packages = [...new Set(ran.flatMap(({ hits }) => hits.map((hit) => hit.package)))].sort();
    const hits = packages.length === 0 ? [] : await writeReview(client, { project, review, change, packages, ran });
    await client.query("UPDATE quality_mutations SET recorded = true WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, iteration]);
    return hits;
  });
}

export async function briefWithReport(server: Pick<Storytree, "ownDatabase">, issued: Brief, root: string | undefined, options: Parameters<typeof mutationReport>[3] = {}): Promise<{ text: string; mutation?: MutationReport; outside?: readonly OutsideReport[] }> {
  const brief = reportedOf(issued);
  const checkouts = outsideCheckouts(brief);
  if ((root === undefined && checkouts.length === 0) || issued.slice === "code") return { text: briefText(issued) };
  const moved = { moved: deletedLines([brief.diff, ...checkouts.map(({ diff }) => diff)]), ...options };
  const mutation = root === undefined ? undefined : await runReport(server, brief.project, root, brief.diff, { ...(brief.mark === undefined ? {} : { from: brief.mark.from }), ...moved });
  const outside: OutsideReport[] = [];
  const storytree = root !== undefined && manifestName(root) === "storytree";
  for (const { folder, diff, mark } of checkouts) {
    const fromBase = root === undefined ? new Map<string, number>() : movedFromBase(root, brief.base?.ref, diff);
    const pooled = new Map(moved.moved);
    for (const [line, count] of fromBase) pooled.set(line, (pooled.get(line) ?? 0) + count);
    outside.push({ folder, report: await runReport(server, brief.project, folder, diff, { moved: pooled, ...(mark === undefined ? {} : { from: mark.from }), ...(storytree && folder === brief.factory?.folder ? { env: { STORYTREE_CHECKOUT: root } } : {}), ...options }) });
  }
  await keepReport(server, brief.project, brief.change, brief.iteration, {
    ...(mutation ?? { ran: false, reason: "the change's own diff was given by hand, with no worktree to run it in" }),
    ...(outside.length === 0 ? {} : { outside }),
  });
  const shown = (report: MutationReport): boolean => !(report.ran && report.planted === 0 && (report.edited ?? []).length === 0);
  const reports = [
    ...(mutation !== undefined && shown(mutation) ? [mutationText(mutation)] : []),
    ...outside.filter(({ report }) => shown(report)).map(({ folder, report }) => mutationText(report, folder)),
  ];
  const kills = await (await import("./kill.js")).killListing(server, brief.project, brief.change);
  return { text: [briefText(issued), ...reports, ...(kills === undefined ? [] : [kills])].join("\n\n"), ...(mutation === undefined ? {} : { mutation }), ...(outside.length === 0 ? {} : { outside }) };
}

function manifestName(root: string): unknown {
  try {
    return (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { name?: unknown }).name;
  } catch {
    return undefined;
  }
}

export async function takenWithSurvivors(server: Pick<Storytree, "ownDatabase">, reviews: Reviews, project: string, change: string, taken: Taken): Promise<Taken> {
  const iteration = Number(taken.review.slice(taken.review.lastIndexOf("#") + 1));
  const survivors = await recordSurvivors(server, project, change, iteration);
  if (survivors.length === 0) return taken;
  return { ...taken, hits: [...taken.hits, ...survivors], standing: await reviews.standing(project, change) };
}
