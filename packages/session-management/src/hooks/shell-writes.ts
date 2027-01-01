import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { commandAt } from "./leading-words.js";

export type Word = { word: string; live: { at: number; name: string | undefined; length: number; bare: boolean; cut?: boolean }[]; target?: boolean };
export type Operator = { op: string; body?: string; quoted?: boolean; closed?: boolean; at?: number };
export type Mode = "whole" | "inside" | "bare";
type Token = Word | Operator;
type Known = Map<string, string | null>;

const OPS = ["&>>", "<<<", "<<-", ">>", ">|", ">&", "&>", "<<", "<>", "<&", "||", "|&", "&&", ";;", "|", "&", ";", "<", ">", "(", ")"];
const WRITES = new Set([">", ">>", ">|", "&>", "&>>", ">&"]);
export const REDIRECTS = new Set([...WRITES, "<", "<<", "<<-", "<<<", "<>", "<&"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=/;
const SETTERS = /^(read|for|select|unset|mapfile|readarray|getopts|-v)$/;
const SOURCES = /^(source|\.|eval)$/;
const SOURCED = ".";
const REFERENCE = /^\$(?:(\w+)|\{(\w+)(##\*\/)?\})/;
const QUIETED = /(?<=[^\\][ \t])2>[ \t]*\/dev\/null[ \t]*$/;

export const ticks = ({ word, live }: Word): number[] => live.filter(({ at, bare }) => bare && word[at] === "`").map(({ at }) => at);

type Heredoc = { end: string; operator: Operator };

function bodies(command: string, from: number, pending: readonly Heredoc[]): number {
  let i = from;
  for (const { end: last, operator } of pending) {
    const body: string[] = [];
    while (i < command.length) {
      const stop = command.indexOf("\n", i) < 0 ? command.length : command.indexOf("\n", i);
      const line = command.slice(i, stop);
      i = stop + 1;
      const read = operator.op === "<<-" ? line.replace(/^\t+/, "") : line;
      if (read === last) {
        operator.closed = true;
        break;
      }
      body.push(read);
    }
    operator.body = body.join("\n");
  }
  return i;
}

function substitutionEnd(command: string, at: number): number | undefined {
  if (command[at] === "`") {
    const close = /(?<!\\)`/.exec(command.slice(at + 1));
    return close === null ? undefined : at + close.index + 2;
  }
  if (!command.startsWith("$(", at)) return undefined;
  const last = tokens(command.slice(at + 2), "inside").at(-1);
  return last !== undefined && "op" in last && last.at !== undefined ? at + last.at + 3 : undefined;
}

export function substitutionText(text: string, at: number, stop?: number): string {
  const tick = text[at] === "`";
  const inside = text.slice(at + (tick ? 1 : 2), stop === undefined ? undefined : stop - 1);
  return tick ? inside.replace(/\\([`$\\])/g, "$1") : inside;
}

export function substitutions(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\\") {
      i += 1;
      continue;
    }
    const stop = substitutionEnd(text, i);
    if (stop === undefined) continue;
    found.push(substitutionText(text, i, stop));
    i = stop - 1;
  }
  return found;
}

function opaque(text: string): string {
  let masked = "";
  for (let i = 0; i < text.length; i += 1) {
    const stop = substitutionEnd(text, i);
    masked += stop === undefined ? text[i] : "$(…)";
    if (stop !== undefined) i = stop - 1;
  }
  return masked;
}

function referenceAt(command: string, i: number, at: number, bare: boolean): Word["live"][number] {
  const [matched = "", plain, braced, cut] = REFERENCE.exec(command.slice(i)) ?? [];
  return { at, name: plain ?? braced, length: matched.length, bare, ...(cut === undefined ? {} : { cut: true }) };
}

function doubleQuoted(command: string, from: number, offset: number, whole: boolean, live: Word["live"]): { text: string; after: number; whole: boolean } {
  let text = "";
  let i = from;
  while (i < command.length && command[i] !== '"') {
    if (command[i] === "\\" && '"\\$`'.includes(command[i + 1] ?? "")) i += 1;
    else if ("$`".includes(command[i]!)) {
      const reference = referenceAt(command, i, offset + text.length, false);
      live.push(reference);
      if (whole && (command[i] === "`" || command.startsWith("$(", i))) {
        const stop = substitutionEnd(command, i);
        whole = stop !== undefined;
        if (stop !== undefined) {
          reference.length = stop - i;
          text += command.slice(i, stop);
          i = stop;
          continue;
        }
      }
    }
    text += command[i] ?? "";
    i += 1;
  }
  return { text, after: i + 1, whole };
}

export function tokens(command: string, mode?: Mode): Token[] {
  const found: Token[] = [];
  const pending: Heredoc[] = [];
  let word: string | undefined;
  let live: Word["live"] = [];
  let quoted = false;
  let heredoc: Operator | undefined;
  let depth = 0;
  let whole = mode !== undefined;
  const end = () => {
    if (word === undefined) return;
    found.push({ word, live });
    live = [];
    if (heredoc !== undefined) pending.push({ end: word, operator: Object.assign(heredoc, { quoted }) });
    word = undefined;
    quoted = false;
    heredoc = undefined;
  };
  let i = 0;
  while (i < command.length) {
    const c = command[i]!;
    if (c === "\\") {
      if (command[i + 1] !== "\n") word = (word ?? "") + (command[i + 1] ?? "");
      quoted = true;
      i += 2;
    } else if (c === "'") {
      const close = command.indexOf("'", i + 1);
      const stop = close < 0 ? command.length : close;
      word = (word ?? "") + command.slice(i + 1, stop);
      quoted = true;
      i = stop + 1;
    } else if (c === '"') {
      const read = doubleQuoted(command, i + 1, (word ?? "").length, whole, live);
      word = (word ?? "") + read.text;
      quoted = true;
      i = read.after;
      whole = read.whole;
    } else if (c === " " || c === "\t" || c === "\r") {
      end();
      i += 1;
    } else if (c === "\n") {
      end();
      found.push({ op: "\n" });
      i += 1;
      i = bodies(command, i, pending.splice(0));
    } else if (c === "#" && word === undefined) {
      while (i < command.length && command[i] !== "\n") i += 1;
    } else if ("|&;<>()".includes(c)) {
      if ((c === "<" || c === ">") && !quoted && word !== undefined && /^\d+$/.test(word)) word = undefined;
      else end();
      const op = OPS.find((candidate) => command.startsWith(candidate, i))!;
      const operator: Operator = { op };
      found.push(operator);
      if (op === "<<" || op === "<<-") heredoc = operator;
      if (mode === "inside" && op === "(") depth += 1;
      if (mode === "inside" && op === ")" && (depth -= 1) < 0) {
        operator.at = i;
        break;
      }
      i += op.length;
    } else {
      const stop = mode === "bare" ? substitutionEnd(command, i) : undefined;
      if (c === "$" || c === "`") live.push({ ...referenceAt(command, i, (word ?? "").length, true), ...(stop === undefined ? {} : { length: stop - i }) });
      const next = stop ?? i + 1;
      word = (word ?? "") + command.slice(i, next);
      i = next;
    }
  }
  end();
  return found;
}

function expanded({ word, live }: Word, known: Known, keepInName = false): string | undefined {
  let text = "";
  let done = 0;
  let kept: number | undefined;
  for (const { at, name, length, bare, cut } of live) {
    const substituted = name === undefined && length > 0;
    const value = substituted ? "$(…)" : known.get(name ?? "");
    if (bare && typeof value === "string" && /[\s*?[]/.test(value)) return undefined;
    if (substituted || cut || typeof value !== "string") {
      if (!keepInName || (!substituted && name === undefined)) return undefined;
      kept ??= text.length + at - done;
    }
    const shown = cut ? `\${${name}}` : value;
    if (typeof shown !== "string") continue;
    text += word.slice(done, at) + shown;
    done = at + length;
  }
  text += word.slice(done);
  return kept !== undefined && text.includes("/", kept) ? undefined : text;
}

function made(inner: string, known: Known, folder: string): string | undefined {
  const [name, ...args] = tokens(inner.replace(QUIETED, "")).map((token) => ("word" in token ? expanded(token, known) : undefined));
  if (name !== "mktemp" || known.has("TMPDIR")) return undefined;
  let under: string | undefined;
  const templates: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-p" && args[i + 1]) under = args[++i];
    else if (arg === undefined || (arg.startsWith("-") && arg !== "-d")) return undefined;
    else if (arg !== "-d") templates.push(arg);
  }
  if (templates.length > 1) return undefined;
  return path.resolve(folder, under ?? (templates.length === 0 ? os.tmpdir() : "."), templates[0] ?? "tmp.XXXXXXXXXX");
}

function valueOf(assignment: Word, from: number, known: Known, folder: string): string | undefined {
  const { word, live } = assignment;
  const [first, ...later] = live;
  if (first?.at !== from || first.name !== undefined || first.length === 0 || !word.startsWith("$(", from)) return expanded(assignment, known)?.slice(from);
  const end = from + first.length;
  const stem = made(word.slice(from + 2, end - 1), known, folder);
  const rest = expanded({ word: word.slice(end), live: later.map((each) => ({ ...each, at: each.at - end })) }, known);
  return stem === undefined || rest === undefined ? undefined : stem + rest;
}

function assign(argv: readonly Word[], known: Known, folder: string): void {
  const own = argv[0]?.word === "do" ? argv.slice(1) : argv;
  const counts = (own[0]?.word === "export" ? own.slice(1) : own).every(({ word }) => ASSIGNMENT.test(word));
  const sets = argv.some(({ word }) => SETTERS.test(word));
  for (const each of argv) {
    const [prefix = "", name, append] = ASSIGNMENT.exec(each.word) ?? [];
    if (name === undefined) {
      if (sets && /^[A-Za-z_]\w*$/.test(each.word)) known.set(each.word, null);
      continue;
    }
    const value = counts && !append ? valueOf(each, prefix.length, known, folder) : undefined;
    known.set(name, value === undefined || (known.has(name) && known.get(name) !== value) ? null : value);
  }
}

function unsettle(outside: Known, inside: Known): void {
  for (const [name, value] of inside) if (outside.get(name) !== value) outside.set(name, null);
}

function operands(args: readonly string[], valued: readonly string[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") return [...found, ...args.slice(i + 1)];
    if (valued.includes(arg)) i += 1;
    else if (!arg.startsWith("-") || arg === "-") found.push(arg);
  }
  return found;
}

function inPlace(args: readonly string[], scripts: readonly string[]): string[] {
  if (!args.some((arg) => /^-[^-]*i/.test(arg) || arg.startsWith("--in-place"))) return [];
  const files = operands(args, scripts);
  return args.some((arg) => scripts.includes(arg) || arg.startsWith("--expression") || arg.startsWith("--file")) ? files : files.slice(1);
}

function copied(args: readonly string[], folder: string, valued: readonly string[]): string[] {
  if (args.includes("-d")) return [];
  const named = args.find((arg) => arg.startsWith("--target-directory="))?.slice("--target-directory=".length) ?? (args.includes("-t") ? args[args.indexOf("-t") + 1] : undefined);
  const files = operands(args, [...valued, "-t"]);
  const into = named ?? files.at(-1);
  if (into === undefined || (named === undefined && files.length < 2)) return [];
  const sources = named === undefined ? files.slice(0, -1) : files;
  const folderTarget = named !== undefined || into.endsWith("/") || statSync(path.resolve(folder, into), { throwIfNoEntry: false })?.isDirectory() === true;
  return folderTarget ? sources.map((source) => path.join(into, path.basename(opaque(source)))) : [into];
}

const SCRIPTS: [RegExp, string[], RegExp][] = [
  [/^node$/, ["-e", "--eval", "-p", "--print"], /\b(writeFile|appendFile|createWriteStream|copyFile|cp|rename|truncate)(Sync)?\s*\(/],
  [/^python(\d+(\.\d+)*)?$/, ["-c"], /\bopen\s*\([^)]*,\s*(mode\s*=\s*)?['"][^'"]*[wax+]|\.write_(text|bytes)\s*\(|\bshutil\.(copy\w*|move)\s*\(|\bos\.(rename|replace)\s*\(/],
  [/^ruby$/, ["-e"], /\b(File|IO)\.(write|binwrite|rename)\b|\bFile\.open[ (][^)]*,\s*['"][^'"]*[wa+]|\bFileUtils\./],
  [/^perl$/, ["-e"], /\bopen[ (][^;]*['"](\+?>|>>|\+<)|\brename\s*\(/],
];

function oneLiner(name: string, args: readonly string[]): boolean {
  const [, flags, writes] = SCRIPTS.find(([pattern]) => pattern.test(name)) ?? [];
  if (flags === undefined || writes === undefined) return false;
  return args.some((arg, i) => flags.includes(arg) && writes.test(args[i + 1] ?? ""));
}

export function script(args: readonly string[]): string | undefined {
  const flag = args.findIndex((arg) => /^-[A-Za-z]+$/.test(arg) && arg.includes("c"));
  return flag < 0 ? undefined : args.slice(flag + 1).find((arg) => !arg.startsWith("-"));
}

function unsetIn({ live }: Word, known: Known, had: ReadonlySet<string>): string[] {
  return live.flatMap(({ name }) => (name === undefined || known.has(name) || had.has(name) || had.has(SOURCED) ? [] : [name]));
}

function landing(folder: string, target: string, unset: readonly string[], moved: readonly string[]): Write {
  return { file: path.resolve(folder, target), unset: path.isAbsolute(target) ? [...unset] : [...moved, ...unset] };
}

function written(argv: readonly string[], landed: readonly string[], unset: readonly string[][], folder: string, moved: readonly string[], had: ReadonlySet<string>): NamedWrites {
  const none = { files: [], interpreters: [] };
  const [first, ...args] = argv;
  if (first === undefined) return none;
  const name = path.basename(first);
  const places = new Map(argv.map((word, i) => [word, i]));
  const files = (found: string[]) => ({
    files: found.map((file) => {
      const i = places.get(file);
      return i === undefined ? landing(folder, file, unset.flat(), moved) : landing(folder, landed[i]!, unset[i]!, moved);
    }),
    interpreters: [],
  });
  if (oneLiner(name, args)) return { files: [], interpreters: [name] };
  if ((name === "sh" || name === "bash") && script(args) !== undefined) return namedWrites(script(args)!, folder, moved, new Map(), had);
  if (name === "tee") return files(operands(args, []));
  if (name === "touch") return files(operands(args, ["-d", "-r", "-t"]));
  if (name === "sed") return files(inPlace(args, ["-e", "-f"]));
  if (name === "perl") return files(inPlace(args, ["-e", "-E"]));
  if (name === "cp" || name === "mv") return files(copied(args, folder, ["-S"]));
  if (name === "install") return files(copied(args, folder, ["-m", "-o", "-g", "-S"]));
  return none;
}

export type ShellWrites = { files: string[]; interpreters: string[] };
export type Write = { file: string; unset: string[] };
export type NamedWrites = { files: Write[]; interpreters: string[] };

export function shellWrites(command: string, folder: string): ShellWrites {
  const { files, interpreters } = namedWrites(command, folder);
  return { files: files.map(({ file }) => file), interpreters };
}

export function namedWrites(command: string, folder: string, from: readonly string[] = [], given: Known = new Map(), earlier: ReadonlySet<string> = new Set()): NamedWrites {
  const found: NamedWrites = { files: [], interpreters: [] };
  const outer: { here: string; moved: readonly string[]; known: Known; had: ReadonlySet<string> }[] = [];
  let here = folder;
  let moved = from;
  let known = given;
  let had = earlier;
  let argv: Word[] = [];
  const all = [...tokens(command, "bare"), { op: ";" }];
  const readWithin = ({ word, live }: Word) => {
    for (const { at, name, length, bare } of live) {
      if (!bare || name !== undefined || length === 0) continue;
      const inner = new Map(known);
      const { files, interpreters } = namedWrites(substitutionText(word, at, at + length), here, moved, inner, had);
      unsettle(known, inner);
      found.files.push(...files);
      found.interpreters.push(...interpreters);
    }
  };
  for (let i = 0; i < all.length; i += 1) {
    const token = all[i]!;
    if ("word" in token) {
      readWithin(token);
      argv.push(token);
    } else if (REDIRECTS.has(token.op)) {
      const next = all[i + 1];
      if (next === undefined || !("word" in next)) continue;
      readWithin(next);
      const target = expanded(next, known, true) ?? next.word;
      i += 1;
      if (WRITES.has(token.op) && !(token.op === ">&" && /^(\d+|-)$/.test(target)) && !target.startsWith("/dev/")) found.files.push(landing(here, target, unsetIn(next, known, had), moved));
    } else {
      const last = argv.at(-1);
      if (token.op === "(" && last?.word.endsWith("=")) last.live.push({ at: last.word.length, name: undefined, length: 0, bare: true });
      const words = argv.map((each) => expanded(each, known) ?? each.word);
      const landed = argv.map((each) => expanded(each, known, true) ?? each.word);
      const unset = argv.map((each) => unsetIn(each, known, had));
      const { at, external } = commandAt(words);
      const run = words.slice(at);
      const prefixed = argv.slice(0, at).flatMap(({ word }) => ASSIGNMENT.exec(word)?.[1] ?? []);
      const { files, interpreters } = written(run, landed.slice(at), unset.slice(at), here, moved, new Set([...had, ...known.keys(), ...prefixed]));
      found.files.push(...files);
      found.interpreters.push(...interpreters);
      assign(argv, known, here);
      if (SOURCES.test(run[0] ?? "")) {
        for (const name of known.keys()) known.set(name, null);
        had = new Set([...had, SOURCED]);
      }
      const into = !external && (run[0] === "cd" || run[0] === "pushd") ? operands(run.slice(1), [])[0] : undefined;
      if (into !== undefined && into !== "-") ({ file: here, unset: moved } = landing(here, into, unset[words.indexOf(into, at)]!, moved));
      if (token.op === "(") outer.push({ here, moved, known: new Map(known), had });
      if (token.op === ")") {
        const inner = known;
        ({ here, moved, known, had } = outer.pop() ?? { here, moved, known, had });
        unsettle(known, inner);
      }
      argv = [];
    }
  }
  for (const [name, value] of known) given.set(name, value);
  return found;
}
