import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { findProject, locateLibrary, storytreeHome } from "@storytree/project-and-caller";

import { worktreeRoot } from "../activity/branch.js";
import { runGit } from "../activity/git.js";
import { withDeadline } from "./deadlines.js";
import { refusalAnswer } from "./edit-gate.js";
import { commandAt } from "./leading-words.js";
import { REDIRECTS, script, ticks, tokens, type Mode, type Operator, type Word } from "./shell-writes.js";
import { isTestCode } from "./test-paths.js";

export const LANE_INCREMENT = "STORYTREE_LANE_INCREMENT";
export const COLD_AND_BLIND = "COLD AND BLIND";

export type Fence = { readonly base: string; readonly pilot: string; readonly records: readonly string[] };

export const POLISH_FENCE: Fence = {
  base: "39b5722ebe61be4d77bb630d0e59f532d11e5a49",
  pilot: path.join(os.homedir(), "storytree-experiments", "library-rebuild-pilot"),
  records: ["research_af3a3e466cef", "experiment_eba4d756a7f5", "increment_7cf2aff82558"],
};

const PILOT_NAME = "library-rebuild-pilot";
const LIBRARY_SOURCE = "packages/library/src";
const ALWAYS_OLD = "packages/library/src/transactions/behaviour-suite.ts";
const REBUILD_BRANCH = "claude/rebuild-polish";
const READS = new Set(["Read", "NotebookRead"]);
const SEARCHES = new Set(["Grep", "Glob"]);
const HISTORY = new Set(["show", "log", "whatchanged", "format-patch", "diff", "difftool", "blame", "annotate", "grep", "cat-file", "archive", "restore", "checkout"]);
const LOGS = new Set(["log", "whatchanged", "format-patch"]);
const PATCH = /^(-p|-u|--patch|-U\d*|--unified(=.*)?|-L.*|--word-diff.*)$/;
const VALUED: Record<string, readonly string[]> = {
  log: ["-n", "--max-count", "--skip", "--author", "--committer", "--grep", "--since", "--until", "--after", "--before"],
  whatchanged: ["-n", "--max-count"],
  "format-patch": ["-o", "--output-directory", "-n", "--start-number", "--subject-prefix"],
  blame: ["-L", "-S", "--contents"],
  annotate: ["-L", "-S", "--contents"],
  grep: ["-e", "-f", "-A", "-B", "-C", "-m", "--max-depth"],
  archive: ["-o", "--output", "--format", "--prefix", "--remote"],
  checkout: ["-b", "-B"],
};
const GIT_VALUED = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

const WHY = "This lane's increment carries the COLD AND BLIND rule: it is cold to the library's old non-test source and blind to the rebuild pilot's folder and hidden records, so what it builds is judged on the rebuild alone.";
const INSTEAD = `Read the rebuild's own code instead: a checkout of ${REBUILD_BRANCH}, or any revision descending from the polish base; the library's test files stay readable.`;

const home = os.homedir();

function expandHome(text: string): string {
  return text.replace(/(^|[\s='"(:])~(?=\/|$|\s)/g, `$1${home}`).replace(/\$\{HOME\}|\$HOME\b/g, home);
}

function inside(child: string, folder: string): boolean {
  const relative = path.relative(folder, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function realPath(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return file;
  }
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(strings);
  return [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function about(tool: string, given: Record<string, unknown>, cwd: string): string {
  const command = text(given.command);
  if (command !== undefined) return `the command \`${command}\``;
  if (READS.has(tool)) return `the read of ${path.resolve(cwd, text(given.file_path) ?? text(given.notebook_path) ?? "")}`;
  if (SEARCHES.has(tool)) return `the search of ${searched(given, cwd)}`;
  return `the call to ${tool}`;
}

function searched(given: Record<string, unknown>, cwd: string): string {
  return path.resolve(cwd, expandHome(text(given.path) ?? "."));
}

function blindReason(tool: string, given: Record<string, unknown>, cwd: string, fence: Fence): string | undefined {
  const what = about(tool, given, cwd);
  for (const each of strings(given)) {
    const record = fence.records.find((id) => each.includes(id));
    if (record !== undefined) return `${COLD_AND_BLIND}: ${what} names ${record}, one of the rebuild pilot's hidden records. ${WHY} ${INSTEAD}`;
    if (each.includes(PILOT_NAME) || expandHome(each).includes(fence.pilot)) return `${COLD_AND_BLIND}: ${what} names the rebuild pilot's folder, ${fence.pilot}, which holds its results and hidden material. ${WHY} ${INSTEAD}`;
  }
  if (SEARCHES.has(tool) && inside(fence.pilot, searched(given, cwd))) return `${COLD_AND_BLIND}: ${what} holds the rebuild pilot's folder, ${fence.pilot}, which holds its results and hidden material. ${WHY} ${INSTEAD}`;
  return undefined;
}

class History {
  readonly #fence: Fence;
  readonly #descends = new Map<string, boolean>();
  readonly #tops = new Map<string, string | undefined>();

  constructor(fence: Fence) {
    this.#fence = fence;
  }

  #git(folder: string, args: readonly string[]): string | undefined {
    try {
      return runGit(args, { cwd: folder, timeout: 3_000 });
    } catch {
      return undefined;
    }
  }

  descends(folder: string, rev: string): boolean {
    const key = `${folder}\0${rev}`;
    if (!this.#descends.has(key)) this.#descends.set(key, this.#git(folder, ["merge-base", "--is-ancestor", this.#fence.base, rev]) !== undefined);
    return this.#descends.get(key)!;
  }

  top(folder: string): string | undefined {
    if (!this.#tops.has(folder)) {
      const top = this.#git(folder, ["rev-parse", "--show-toplevel"])?.trim();
      this.#tops.set(folder, top === undefined ? undefined : realPath(top));
    }
    return this.#tops.get(folder);
  }

  isCommit(folder: string, word: string): boolean {
    return this.#git(folder, ["rev-parse", "--verify", "-q", `${word}^{commit}`]) !== undefined;
  }

  isObject(folder: string, word: string): boolean {
    return this.#git(folder, ["rev-parse", "--verify", "-q", `${word}^{object}`]) !== undefined;
  }
}

function sourceSpot(file: string): { root: string; rel: string } | undefined {
  const normal = path.resolve(file).replaceAll("\\", "/");
  const found = /^(.*?)\/packages\/library\/src(?=\/|$)/.exec(normal);
  if (found === null) return undefined;
  return { root: found[1] === "" ? "/" : found[1]!, rel: path.posix.relative(found[1] === "" ? "/" : found[1]!, normal) };
}

function isTest(rel: string): boolean {
  return isTestCode(rel) || isTestCode(`${rel}/`);
}

function oldSource(file: string, history: History): string | undefined {
  const spot = sourceSpot(file);
  if (spot === undefined) return undefined;
  if (spot.rel === ALWAYS_OLD || (inside(path.join(spot.root, ALWAYS_OLD), file) && existsSync(path.join(spot.root, ALWAYS_OLD)))) return path.resolve(file);
  if (isTest(spot.rel)) return undefined;
  return history.descends(spot.root, "HEAD") ? undefined : path.resolve(file);
}

function childFolders(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(folder, entry.name));
  } catch {
    return [];
  }
}

function oldHeld(folder: string, history: History): string | undefined {
  if (sourceSpot(folder) !== undefined) return oldSource(folder, history);
  const roots = [worktreeRoot(folder), ...childFolders(folder)].filter((root): root is string => root !== undefined);
  for (const root of roots) {
    const source = path.join(root, LIBRARY_SOURCE);
    if (!inside(source, folder) || !existsSync(source)) continue;
    if (!history.descends(root, "HEAD") || existsSync(path.join(root, ALWAYS_OLD))) return source;
  }
  return undefined;
}

export type SimpleCommand = { argv: string[]; words: Word[]; folder: string; before: Operator[]; target?: boolean };

export type ScriptOf = (name: string, args: readonly string[]) => string | undefined;

const shellScript: ScriptOf = (name, args) => (name === "sh" || name === "bash" ? script(args) : undefined);

export function simpleCommands(command: string, cwd: string, scriptOf: ScriptOf = shellScript, mode?: Mode): SimpleCommand[] {
  const found: SimpleCommand[] = [];
  const outer: string[] = [];
  let here = cwd;
  let words: Word[] = [];
  let targets: SimpleCommand[] = [];
  let redirects: Operator[] = [];
  let ticked = false;
  let spaced = false;
  let before: Operator[] = [];
  for (const token of [...tokens(command, mode), { op: ";" }]) {
    if ("word" in token) {
      const turns = ticks(token).length % 2 === 1;
      if (spaced || (redirects.length > 0 && !(turns && ticked))) targets.push({ argv: [token.word], words: [token], folder: here, before: redirects, target: redirects.length > 0 });
      else {
        words.push({ ...token, target: redirects.length > 0 });
        before.push(...redirects);
      }
      if (turns) ticked = !ticked;
      spaced = ticked && (spaced || (turns && redirects.length > 0));
      redirects = [];
      continue;
    }
    if (REDIRECTS.has(token.op)) {
      redirects.push(token);
      continue;
    }
    if (words.length > 0) {
      const argv = words.map(({ word }) => word);
      found.push({ argv, words, folder: here, before });
      before = [];
      const { at, external } = commandAt(argv);
      const name = path.basename(argv[at] ?? "");
      const nested = scriptOf(name, argv.slice(at + 1));
      const inner = nested === undefined ? [] : simpleCommands(nested, here, scriptOf, mode);
      if (inner.length > 0) {
        inner[0]!.before.unshift({ op: "(" });
        found.push(...inner);
        before = [{ op: ")" }];
      }
      const into = !external && (name === "cd" || name === "pushd") ? argv.slice(at + 1).find((word) => !word.startsWith("-")) : undefined;
      if (into !== undefined) here = path.resolve(here, expandHome(into));
    }
    for (const target of targets) {
      target.before.unshift(...before);
      found.push(target);
      before = [];
    }
    before.push(...redirects, token);
    if (token.op === "(") outer.push(here);
    if (token.op === ")") here = outer.pop() ?? here;
    words = [];
    targets = [];
    redirects = [];
    spaced = false;
  }
  return found;
}

type Revision = { rev: string; lower: boolean };

function gitWords(sub: string, args: readonly string[]): { words: string[]; paths: string[]; source?: string } {
  const dash = args.indexOf("--");
  const before = dash < 0 ? args : args.slice(0, dash);
  const paths = dash < 0 ? [] : args.slice(dash + 1);
  const valued = VALUED[sub] ?? [];
  const words: string[] = [];
  let source: string | undefined;
  for (let i = 0; i < before.length; i += 1) {
    const arg = before[i]!;
    if (sub === "restore" && (arg === "-s" || arg === "--source")) source = before[++i];
    else if (sub === "restore" && arg.startsWith("--source=")) source = arg.slice("--source=".length);
    else if (valued.includes(arg)) i += 1;
    else if (!arg.startsWith("-")) words.push(arg);
  }
  if (sub === "grep" && !before.some((arg) => arg === "-e" || arg === "-f" || arg.startsWith("--regexp"))) words.shift();
  if (sub === "cat-file" && ["blob", "tree", "commit", "tag"].includes(words[0] ?? "")) words.shift();
  return { words, paths, ...(source === undefined ? {} : { source }) };
}

function reaches(spec: string, folder: string, fromRoot: boolean, history: History): boolean {
  const root = history.top(folder);
  if (root === undefined) return true;
  const base = realPath(fromRoot && !/^\.\.?(\/|$)/.test(spec) ? root : folder);
  const absolute = realPath(path.resolve(base, spec));
  const rel = path.relative(root, absolute).replaceAll("\\", "/");
  if (/[*?[]/.test(spec) || spec.startsWith(":(")) return !isTest(rel);
  if (rel === "" || rel === LIBRARY_SOURCE || LIBRARY_SOURCE.startsWith(`${rel}/`)) return true;
  return rel.startsWith(`${LIBRARY_SOURCE}/`) && (rel === ALWAYS_OLD || !isTest(rel));
}

function gitReads(argv: readonly string[], folder: string, history: History): boolean {
  let i = commandAt(argv).at;
  if (path.basename(argv[i] ?? "") !== "git") return false;
  let here = folder;
  for (i += 1; i < argv.length && argv[i]!.startsWith("-"); i += 1) {
    if (argv[i] === "-C") here = path.resolve(here, expandHome(argv[i + 1] ?? "."));
    if (GIT_VALUED.has(argv[i]!)) i += 1;
  }
  const sub = argv[i];
  if (sub === undefined || !HISTORY.has(sub)) return false;
  const args = argv.slice(i + 1);
  if (sub === "log" && !args.some((arg) => PATCH.test(arg))) return false;
  if (sub === "checkout" && !args.includes("--")) return false;
  const { words, paths, source } = gitWords(sub, args);
  if (sub === "restore" && source === undefined) return false;
  const revisions: Revision[] = source === undefined ? [] : [{ rev: source, lower: false }];
  const pathspecs = paths.map((spec) => ({ spec, fromRoot: false }));
  let unknown = false;
  for (const [n, word] of words.entries()) {
    const colon = word.indexOf(":");
    if (sub === "restore" || (sub === "archive" && n > 0) || (sub === "checkout" && n > 0)) pathspecs.push({ spec: word, fromRoot: false });
    else if (colon >= 0 && !word.startsWith(":(")) {
      revisions.push({ rev: colon === 0 ? "HEAD" : word.slice(0, colon), lower: false });
      pathspecs.push({ spec: word.slice(colon + 1).replace(/^\//, ""), fromRoot: true });
    } else if (word.startsWith("^")) revisions.push({ rev: word.slice(1), lower: true });
    else if (word.includes("..")) {
      const [from, to] = word.split(/\.{2,3}/);
      revisions.push({ rev: from || "HEAD", lower: !word.includes("...") }, { rev: to || "HEAD", lower: false });
    } else if (history.isCommit(here, word)) revisions.push({ rev: word, lower: sub === "format-patch" && words.length === 1 });
    else if (history.isObject(here, word)) unknown = true;
    else if (existsSync(path.resolve(here, word))) pathspecs.push({ spec: word, fromRoot: false });
  }
  const fenced = LOGS.has(sub)
    ? !revisions.some(({ rev, lower }) => lower && history.descends(here, rev))
    : unknown || (revisions.length === 0 ? [{ rev: "HEAD" }] : revisions).some(({ rev }) => !history.descends(here, rev));
  return fenced && (pathspecs.length === 0 || pathspecs.some(({ spec, fromRoot }) => reaches(spec, here, fromRoot, history)));
}

function pieces(word: string): string[] {
  return [word, ...word.split(/[\s'"=:;|&<>(),]+/)].filter((piece) => piece !== "" && !piece.startsWith("-"));
}

function shellReason(command: string, cwd: string, fence: Fence, history: History): string | undefined {
  const what = `the command \`${command}\``;
  for (const { argv, folder } of simpleCommands(command, cwd)) {
    if (gitReads(argv, folder, history)) return `${COLD_AND_BLIND}: ${what} reads the library's old source from git history, at a revision that does not descend from the polish base ${fence.base}. ${WHY} ${INSTEAD}`;
    for (const piece of argv.flatMap(pieces)) {
      const old = oldSource(path.resolve(folder, expandHome(piece)), history);
      if (old !== undefined) return `${COLD_AND_BLIND}: ${what} names ${old}, the library's old non-test source. ${WHY} ${INSTEAD}`;
    }
  }
  return undefined;
}

function coldReason(tool: string, given: Record<string, unknown>, cwd: string, fence: Fence): string | undefined {
  const history = new History(fence);
  const command = text(given.command);
  if (command !== undefined) return shellReason(command, cwd, fence, history);
  const file = text(given.file_path) ?? text(given.notebook_path);
  if (READS.has(tool) && file !== undefined) {
    const old = oldSource(path.resolve(cwd, expandHome(file)), history);
    return old === undefined ? undefined : `${COLD_AND_BLIND}: the read of ${old} reaches the library's old non-test source, in a checkout that does not descend from the polish base ${fence.base}. ${WHY} ${INSTEAD}`;
  }
  if (tool === "Grep" && !(typeof given.glob === "string" && isTestCode(given.glob) && !/suite/.test(given.glob))) {
    const folder = searched(given, cwd);
    const old = oldHeld(folder, history);
    return old === undefined ? undefined : `${COLD_AND_BLIND}: the search of ${folder} reaches ${old}, the library's old non-test source, in a checkout that does not descend from the polish base ${fence.base}. ${WHY} ${INSTEAD}`;
  }
  return undefined;
}

export function coldBlindRefusal(harness: string, input: unknown, fence: Fence = POLISH_FENCE): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const { tool_name: tool, tool_input: toolInput, cwd } = input as Record<string, unknown>;
  if (typeof tool !== "string" || typeof toolInput !== "object" || toolInput === null) return undefined;
  const given = toolInput as Record<string, unknown>;
  const folder = text(cwd) ?? process.cwd();
  const reason = blindReason(tool, given, folder, fence) ?? coldReason(tool, given, folder, fence);
  return reason === undefined ? undefined : refusalAnswer(harness, reason);
}

export type ColdBlindHook = {
  readonly harness: string;
  readonly input: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readRules: (increment: string) => Promise<readonly string[]>;
  readonly cacheDir: string;
  readonly library?: string;
  readonly fence?: Fence;
};

async function laneRules(increment: string, run: string, readRules: ColdBlindHook["readRules"], cacheDir: string, library: string | undefined): Promise<readonly string[] | undefined> {
  const from = library === undefined ? "" : `--${createHash("sha256").update(library).digest("hex").slice(0, 16)}`;
  const file = path.join(cacheDir, `${run}--${increment}${from}.json`.replace(/[^\w.-]/g, "_"));
  try {
    return JSON.parse(readFileSync(file, "utf8")) as string[];
  } catch {
    let rules: readonly string[];
    try {
      rules = await readRules(increment);
    } catch {
      return undefined;
    }
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(file, JSON.stringify(rules));
    return rules;
  }
}

export async function coldBlindHook({ harness, input, env, readRules, cacheDir, library, fence = POLISH_FENCE }: ColdBlindHook): Promise<string | undefined> {
  const increment = env[LANE_INCREMENT];
  if (increment === undefined || increment === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return undefined;
  }
  const rules = await laneRules(increment, env.STORYTREE_LANE_RUN ?? "", readRules, cacheDir, library);
  if (rules === undefined || !rules.some((rule) => rule.includes(COLD_AND_BLIND))) return undefined;
  return coldBlindRefusal(harness, parsed, fence);
}

export function coldBlindCache(): string {
  return path.join(storytreeHome(), "cold-blind");
}

export function libraryIdentity(folder: string = process.cwd()): string {
  const where = locateLibrary();
  const found = findProject(folder);
  return JSON.stringify([where.found ? (where.connect.address ?? where.connect.url) : where.message, found.project ?? "storytree", found.project === undefined ? null : (found.identity ?? null)]);
}

export async function libraryRules(increment: string, folder: string = process.cwd()): Promise<readonly string[]> {
  const [{ findProject, locateLibrary, openNamedProject }, { connect }] = await Promise.all([import("@storytree/project-and-caller"), import("@storytree/library")]);
  const where = locateLibrary();
  if (!where.found) throw new Error(where.message);
  const found = findProject(folder);
  const storytree = await connect(withDeadline(where.connect, 4_000, 4_000));
  try {
    const library = await openNamedProject(storytree, found.project ?? "storytree", found.project === undefined ? undefined : found.identity);
    try {
      const fields = (await library.get(increment))?.fields as { rules?: unknown; arc?: unknown } | undefined;
      const arc = typeof fields?.arc === "string" ? ((await library.get(fields.arc))?.fields as { rules?: unknown } | undefined) : undefined;
      return [fields?.rules, arc?.rules].filter((rule): rule is string => typeof rule === "string");
    } finally {
      await library.close();
    }
  } finally {
    await storytree.close();
  }
}
