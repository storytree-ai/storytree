import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { parseExpression } from "@babel/parser";
import { diffTests, heldBefore, helperTests } from "@storytree/base-dev-loop/repeat-new-tests";

import type { BriefProperty, BriefRed } from "./review-types.js";

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const INERT = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(["'])(?:\\.|(?!\1)[^\\])*\1|`|\/(?<=(?:^|[(,=:[!&|?{};+\-*%~^]|=>|\breturn|\btypeof|\bcase)[ \t]*\/)(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\\r\n[])+\/[a-z]*/gm;
const IN_EXPRESSION = new RegExp(`[{}]|${INERT.source}`, "gm");
const IN_TEMPLATE = /\\.|\$\{|`/g;
const CALLED = /\b(?:test|it)(?:\.only)?\s*\(\s*$/;
const ASSERTING = /\b(?:assert|expect)\b[\w.]*\s*\(/g;
const CHAINED = /^(?:\s*\??\.\s*\w+)+\s*\(/;
const NUMBERED = /^(?:[\w-]+ )?\d+\.\d+(?: · )?/;
const SAID_SECOND = /^(?:expect|assert(?:\.strict)?(?:\.ok)?)\s*\($/;
const SAID_THIRD = /^assert(?:\.strict)?\.(?:equal|strictEqual|deepEqual|deepStrictEqual|partialDeepStrictEqual|notEqual|notStrictEqual|notDeepEqual|notDeepStrictEqual|match|doesNotMatch)\s*\($/;
const SAID_AFTER_BLOCK = /^assert(?:\.strict)?\.(?:throws|rejects|doesNotThrow|doesNotReject)\s*\($/;
const SAID_FIRST = /^assert(?:\.strict)?\.fail\s*\($/;
const LETTERED = /[\p{L}\p{N}]/u;

type Title = { test: string; parts: readonly string[] };
type ReadImport = (specifier: string) => string | undefined;

export function redsOf(diff: string, root: string, change = diff, kills: ReadonlyMap<string, readonly string[]> = new Map()): BriefRed[] {
  const { added, removed, gone } = scanned(diff);
  const { tests, kept } = diffTests(root, change);
  for (const { file, line } of tests.filter((one) => !kept.includes(one))) added.get(file)?.delete(line);
  const moved = movedTests(root, gone, removed);
  const sought = [...added.keys()].flatMap((file) => testsAt(root, file).map(worded));
  const literal = new Set(sought.filter(({ parts }) => parts.length === 1).map(({ test }) => test));
  const templates = sought.filter(({ parts }) => parts.length > 1);
  const saved = savedReds(root, new Set(added.keys()), (name) => {
    return literal.has(wordsOf(name)) || templates.some((title) => names(wordsOf(name, title.parts), title));
  });
  const earlier = new Map<string, unknown>();
  const spent = new Set<string>();
  return [...added].flatMap(([file, lines]) => fileReds(root, file, lines, removed, moved, saved, kills.get(file) ?? [], earlier, spent));
}

type Gone = { blob: string; lines: Set<number>; was: string; now: string };

function scanned(diff: string): { added: Map<string, Set<number>>; removed: Set<string>; gone: Gone[] } {
  const added = new Map<string, Set<number>>();
  const removed = new Set<string>();
  const gone: Gone[] = [];
  let file: string | undefined;
  let paths: RegExpExecArray | undefined;
  let old: Gone | undefined;
  let tested = false;
  let line = 0;
  let oldLine = 0;
  for (const text of diff.split("\n")) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/.exec(text);
    if (header !== null) {
      file = TEST_FILE.test(header[2]!) ? header[2] : undefined;
      tested = TEST_FILE.test(header[1]!);
      paths = header;
      old = undefined;
      continue;
    }
    const index = /^index ([0-9a-f]+)\.\.[0-9a-f]+/.exec(text);
    if (index !== null && tested && !/^0+$/.test(index[1]!)) {
      gone.push(old = { blob: index[1]!, lines: new Set(), was: paths![1]!, now: paths![2]! });
      continue;
    }
    if (file === undefined && old === undefined) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      oldLine = Number(hunk[1]);
      line = Number(hunk[2]);
      continue;
    }
    if (text.startsWith("+++") || text.startsWith("---")) continue;
    if (text.startsWith("+")) {
      if (file !== undefined) added.set(file, (added.get(file) ?? new Set()).add(line));
      line += 1;
    } else if (text.startsWith("-")) {
      if (file !== undefined) for (const title of titlesIn(text.slice(1))) removed.add(`${file}\0${title.test}`);
      old?.lines.add(oldLine);
      oldLine += 1;
    } else if (text.startsWith(" ")) {
      line += 1;
      oldLine += 1;
    }
  }
  return { added, removed, gone };
}

type Moved = { body: string; title: string; asserts: string[]; used: boolean };

function movedTests(root: string, gone: readonly Gone[], removed: Set<string>): Moved[] {
  const moved: Moved[] = [];
  for (const { blob, lines, was, now } of gone) {
    let text: string;
    try {
      text = execFileSync("git", ["cat-file", "blob", blob], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      continue;
    }
    const readImport = beside(was, heldBefore(root, blob, was));
    for (const { line, test } of helperTests(text, readImport)) if (lines.has(line)) removed.add(`${now}\0${test}`);
    for (const { line, test, body, asserts } of titlesIn(text, readImport)) if (lines.has(line)) moved.push({ body, title: test.replace(NUMBERED, ""), asserts, used: false });
  }
  return moved;
}

function takeMoved(moved: Moved[], match: (one: Moved) => boolean): boolean {
  const one = moved.find((it) => !it.used && match(it));
  if (one === undefined) return false;
  one.used = true;
  return true;
}

function ownOf(name: string, parts: readonly string[]): string {
  return name.split(" › ").slice(-parts.join("\0").split(" › ").length).join(" › ");
}

function wordsOf(name: string, parts: readonly string[] = []): string {
  return ownOf(name, parts.length > 1 ? parts : []).replace(NUMBERED, "");
}

function worded({ test, parts }: Title): Title {
  const [first, ...rest] = parts as [string, ...string[]];
  return { test: wordsOf(test, parts), parts: [wordsOf(first, parts), ...rest] };
}

function textAt(root: string, file: string): string | undefined {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return undefined;
  }
}

function beside(file: string, read: (path: string) => string | undefined): ReadImport {
  return (specifier) => read(posix.join(posix.dirname(file), specifier));
}

function testsAt(root: string, file: string): ReturnType<typeof titlesIn> {
  const text = textAt(root, file);
  return text === undefined ? [] : titlesIn(text, beside(file, (path) => textAt(root, path)));
}

function fileReds(root: string, file: string, lines: ReadonlySet<number>, removed: ReadonlySet<string>, moved: Moved[], saved: ReturnType<typeof savedReds>, kills: readonly string[], earlier: Map<string, unknown>, spent: Set<string>): BriefRed[] {
  const now = testsAt(root, file);
  const fresh = now.filter(({ line, test }) => lines.has(line) && !removed.has(`${file}\0${test}`));
  const bodied = fresh.filter(({ body }) => !takeMoved(moved, (one) => one.body === body));
  const literals = now.filter(({ parts }) => parts.length === 1);
  const credits = (name: string, title: Title) => names(name, title) && (title.parts.length === 1 || !literals.some((is) => names(name, is)));
  const failed = [...saved.filter((row) => row.file === file).map(({ test }) => test), ...kills];
  const reds = bodied.filter(({ test, asserts }) => asserts.length === 0
    || !takeMoved(moved, (one) => one.title === test.replace(NUMBERED, "") && one.asserts.join("\0") === asserts.join("\0"))).map((one) => ({ ...one, file, red: failed.some((name) => name === null || credits(name, one)) }));
  const titles = new Set(saved.flatMap(({ file: of, test }) => of === file && test !== null && !now.some((is) => names(test, is)) ? [test] : []));
  const held = [...titles].flatMap((title) => {
    const was = heldUnder(root, saved.filter((row) => row.file === file && row.test === title).map(({ head }) => head), file, title, earlier);
    return was === undefined ? [] : [{ ...was, title }];
  });
  for (const own of [true, false]) {
    for (const was of [...held]) {
      const red = reds.find(({ red, test, body }) => !red && test.split(" · ")[0] === was.number && (!own || was.bodies.has(body)));
      if (red === undefined) continue;
      red.red = true;
      spent.add(`${file}\0${was.title}`);
      held.splice(held.indexOf(was), 1);
    }
  }
  for (const red of reds) {
    if (red.red) continue;
    const words = worded(red);
    const row = saved.find(({ file: of, test }) => test !== null && !spent.has(`${of}\0${test}`) && names(wordsOf(test, words.parts), words)
      && !cachedTests(root, of, earlier).some((is) => names(test, is))
      && heldUnder(root, saved.filter((one) => one.file === of && one.test === test).map(({ head }) => head), of, test, earlier) !== undefined);
    if (row === undefined) continue;
    red.red = true;
    spent.add(`${row.file}\0${row.test}`);
  }
  const called = new Set(reds.map(({ own }) => own));
  return reds.filter(({ line, parts }) => !called.has(line) || LETTERED.test(parts.join(""))).map(({ file, line, test, red }) => ({ file, line, test, red }));
}

function cachedTests(root: string, file: string, earlier: Map<string, unknown>): ReturnType<typeof titlesIn> {
  const key = `now\0${file}`;
  if (!earlier.has(key)) earlier.set(key, testsAt(root, file));
  return earlier.get(key) as ReturnType<typeof titlesIn>;
}

function names(saved: string, { test, parts }: Title): boolean {
  if (parts.length === 1) return saved === test || saved.endsWith(` › ${test}`);
  const [first, ...between] = parts as [string, ...string[]];
  const last = between.pop()!;
  const own = ownOf(saved, parts);
  if (!LETTERED.test(parts.join("")) || !own.startsWith(first) || !own.endsWith(last)) return false;
  let at = first.length;
  for (const part of between) {
    const found = own.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  return at <= own.length - last.length;
}

function heldUnder(root: string, heads: readonly string[], file: string, title: string, earlier: Map<string, unknown>): { number: string; bodies: Set<string> } | undefined {
  const git = (...args: string[]): string | undefined => {
    try {
      return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      return undefined;
    }
  };
  const cached = <T>(key: string, read: () => T): T => {
    if (!earlier.has(key)) earlier.set(key, read());
    return earlier.get(key) as T;
  };
  const was = heads
    .filter((head) => head !== "" && cached(`carried\0${head}`, () => git("merge-base", "--is-ancestor", head, "HEAD") !== undefined))
    .flatMap((head) => cached(`commits\0${head}\0${file}`, () => [head, ...(git("log", "--format=%H", `${head}..HEAD`, "--", file) ?? "").split("\n").filter(Boolean)]))
    .flatMap((commit) => cached(`tests\0${commit}\0${file}`, () => titlesIn(git("show", `${commit}:${file}`) ?? "", beside(file, (path) => git("show", `${commit}:${path}`)))))
    .filter((one) => names(title, one));
  if (was.length === 0) return undefined;
  return { number: was[0]!.test.split(" · ")[0]!, bodies: new Set(was.map(({ body }) => body)) };
}

type Quoted = { at: number; end: number; value: string; template: boolean };

function titlesIn(text: string, readImport: ReadImport = () => undefined): (Title & { line: number; body: string; asserts: string[]; own?: number | undefined })[] {
  const strings: Quoted[] = [];
  let code = "";
  for (let found = INERT.exec(text); found !== null; found = INERT.exec(text)) {
    const at = found.index;
    const template = found[0] === "`";
    const end = template ? templateEnd(text, at) : INERT.lastIndex;
    if (end === undefined) continue;
    INERT.lastIndex = end;
    if (template || found[1] !== undefined) strings.push({ at, end, value: text.slice(at + 1, end - 1), template });
    code += text.slice(code.length, at) + text.slice(at, end).replace(/[^\r\n]/g, " ");
  }
  code += text.slice(code.length);
  const run = (test: string, from: number, to: number) => ({ body: text.slice(from, to).replace(/\s+/g, " ").trim(), asserts: assertionsIn(text, code, test, from, to) });
  const written = strings
    .filter(({ at }) => CALLED.test(code.slice(Math.max(0, at - 40), at)))
    .flatMap(({ at, end, value, template }) => {
      const title = titleOf(value, template);
      if (title === undefined) return [];
      return [{ line: text.slice(0, at).split("\n").length, ...title, ...run(title.test, end, closeOf(code, end)) }];
    });
  const helped = helperTests(text, readImport).map(({ line, test, parts, from, to, own, bare, body }) => ({ line, test, parts, own, ...run(test, from, to), ...(bare && { body }) }));
  return [...written, ...helped].sort((a, b) => a.line - b.line);
}

function templateEnd(text: string, at: number): number | undefined {
  const open = [true];
  let from = at + 1;
  while (open.length > 0) {
    const inText = open.at(-1)!;
    const reader = inText ? IN_TEMPLATE : IN_EXPRESSION;
    reader.lastIndex = from;
    const token = reader.exec(text)?.[0];
    if (token === undefined) return undefined;
    from = reader.lastIndex;
    if (token === "}" || (token === "`" && inText)) open.pop();
    else if (token === "{" || token === "${" || token === "`") open.push(token === "`");
  }
  return from;
}

function titleOf(value: string, template: boolean): Title | undefined {
  if (template && value.includes("${")) {
    const parsed = expressionOf(`\`${value}\``);
    if (parsed?.type !== "TemplateLiteral") return undefined;
    if (parsed.expressions.length > 0) return { test: value, parts: parsed.quasis.map((quasi) => quasi.value.cooked!) };
  }
  const test = cooked(value);
  return { test, parts: [test] };
}

function expressionOf(source: string): ReturnType<typeof parseExpression> | undefined {
  try {
    return parseExpression(source, { plugins: ["typescript", "jsx"], allowAwaitOutsideFunction: true });
  } catch {
    return undefined;
  }
}

function assertionsIn(text: string, code: string, test: string, from: number, to: number): string[] {
  const calls: string[] = [];
  const cited = new RegExp(`(?:${/^[\w-]+ (?=\d+\.\d)/.exec(test)?.[0] ?? ""})?\\d+\\.\\d+`, "g");
  const start = new RegExp(ASSERTING.source, "g");
  start.lastIndex = from;
  for (let found = start.exec(code); found !== null && found.index < to; found = start.exec(code)) {
    let end = closeOf(code, found.index + found[0].length);
    for (let link = CHAINED.exec(code.slice(end + 1)); link !== null; link = CHAINED.exec(code.slice(end + 1))) end = closeOf(code, end + 1 + link[0].length);
    const said = messageOf(found[0], text.slice(found.index, closeOf(code, found.index + found[0].length) + 1), found.index);
    const call = said === undefined ? text.slice(found.index, end + 1)
      : text.slice(found.index, said.at) + text.slice(said.at, said.end).replace(cited, "#") + text.slice(said.end, end + 1);
    calls.push(call.replace(/\s+/g, " ").replace(/ ?([()[\]{},]) ?/g, "$1"));
    start.lastIndex = end + 1;
  }
  return calls;
}

function messageOf(opening: string, call: string, from: number): { at: number; end: number } | undefined {
  const parsed = expressionOf(call);
  if (parsed?.type !== "CallExpression") return undefined;
  const args = parsed.arguments;
  const said = (place: number) => {
    const one = args[place];
    return one?.type === "StringLiteral" || (one?.type === "TemplateLiteral" && one.expressions.length === 0) ? { at: from + one.start!, end: from + one.end! } : undefined;
  };
  if (SAID_FIRST.test(opening)) return args.length === 1 ? said(0) : undefined;
  if (SAID_SECOND.test(opening)) return said(1);
  if (SAID_AFTER_BLOCK.test(opening)) return said(1) ?? said(2);
  return SAID_THIRD.test(opening) ? said(2) : undefined;
}

function cooked(value: string): string {
  return value.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, escape: string) =>
    escape.length > 1 ? String.fromCodePoint(parseInt(escape.replace(/^[ux]\{?|\}$/g, ""), 16)) : COOKED[escape] ?? escape);
}

const COOKED: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

function closeOf(code: string, from: number): number {
  let depth = 1;
  for (let at = from; at < code.length; at += 1) {
    const char = code[at];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if ((char === ")" || char === "]" || char === "}") && --depth === 0) return at;
  }
  return code.length;
}

function savedReds(root: string, files: ReadonlySet<string>, sought: (name: string) => boolean): { head: string; file: string; test: string | null }[] {
  const git = (...args: string[]): string | undefined => {
    try {
      return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
    } catch {
      return undefined;
    }
  };
  const local = redRows(join(root, ".pgtest", "red-runs.jsonl"), files, sought);
  const common = files.size === 0 ? undefined : git("rev-parse", "--path-format=absolute", "--git-common-dir");
  if (common === undefined) return local;
  const carried = new Map<string, boolean>();
  const shared = redRows(join(common, "storytree", "red-runs.jsonl"), files, sought).filter(({ head }) => {
    if (head === "") return false;
    if (!carried.has(head)) carried.set(head, git("merge-base", "--is-ancestor", head, "HEAD") !== undefined);
    return carried.get(head);
  });
  return [...local, ...shared];
}

export function propertiesOf(diff: string, root: string): BriefProperty[] {
  const files = new Set([...diff.matchAll(/^diff --git a\/\S+ b\/(\S+)$/gm)].map((header) => header[1]!).filter((file) => TEST_FILE.test(file)));
  let text: string;
  try {
    text = files.size === 0 ? "" : readFileSync(join(root, ".pgtest", "property-runs.jsonl"), "utf8");
  } catch {
    return [];
  }
  const carried = new Map<string, boolean>();
  const isCarried = (head: string) => {
    if (!carried.has(head)) {
      try {
        execFileSync("git", ["merge-base", "--is-ancestor", head, "HEAD"], { cwd: root, stdio: "ignore", windowsHide: true });
        carried.set(head, true);
      } catch {
        carried.set(head, false);
      }
    }
    return carried.get(head)!;
  };
  const latest = new Map<string, { at: string; check: BriefProperty }>();
  for (const one of text.split("\n")) {
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(one) as Record<string, unknown>;
    } catch {
      continue;
    }
    const { at, head, file, test, contract, why, tier, result, seed, path } = row;
    if (typeof at !== "string" || typeof head !== "string" || head === "" || typeof file !== "string" || !files.has(file) || typeof test !== "string"
      || typeof contract !== "string" || typeof why !== "string" || tier !== "quick" || typeof result !== "string") continue;
    const key = `${file}\0${test}`;
    if ((latest.get(key)?.at ?? "") > at || !isCarried(head)) continue;
    latest.set(key, { at, check: {
      file, test, contract, why, result,
      ...(result === "fail" && typeof seed === "number" ? { seed } : {}), ...(result === "fail" && typeof path === "string" ? { path } : {}),
    } });
  }
  return [...latest.values()].map(({ check }) => check);
}

function redRows(path: string, files: ReadonlySet<string>, sought: (name: string) => boolean): { head: string; file: string; test: string | null }[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((one) => {
    try {
      const row = JSON.parse(one) as { head?: unknown; file?: unknown; test?: unknown };
      return typeof row.file === "string" && (row.test === null || typeof row.test === "string") && (files.has(row.file) || (row.test !== null && sought(row.test)))
        ? [{ head: typeof row.head === "string" ? row.head : "", file: row.file, test: row.test }]
        : [];
    } catch {
      return [];
    }
  });
}
