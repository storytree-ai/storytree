import { argsOf, escapeRegExp, mask, topLevel, type Span } from "./scan.js";

const KINDED = /^(?:platform:[a-z0-9]+|(?!platform:)[a-z][a-z0-9-]*:)/;

export function unkindedSkips(text: string): { line: number; test?: string }[] {
  const code = mask(text);
  const lineAt = (at: number) => text.slice(0, at).split("\n").length;
  const tests: { start: number; end: number; name?: string }[] = [];
  const found: { at: number; test?: string }[] = [];
  for (const head of code.matchAll(/(?<![\w$])(\.)?(test|it|describe|suite)(?:\.(skip|todo|only))?\s*\(/g)) {
    if (head[1] !== undefined && head[2] !== "test") continue;
    const at = head.index;
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call === null) continue;
    const name = call.args[0] === undefined ? undefined : nameOf(text, call.args[0]);
    tests.push({ start: at, end: call.end, ...(name === undefined ? {} : { name }) });
    const missing = head[3] === "skip" || head[3] === "todo"
      || call.args.some((arg) => optionsOf(code, arg).some((value) => reasonOf(text, code, value) === "trip"));
    if (missing) found.push({ at, ...(name === undefined ? {} : { test: name }) });
  }
  for (const head of code.matchAll(/(?<![\w$.])(?:t|ctx|context)\.(?:skip|todo)\s*\(/g)) {
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call === null || (call.args.length > 0 && reasonOf(text, code, call.args[0]!) !== "trip")) continue;
    const around = tests.filter(({ start, end }) => start < head.index && head.index < end).sort((a, b) => b.start - a.start)[0];
    found.push({ at: head.index, ...(around?.name === undefined ? {} : { test: around.name }) });
  }
  return found.sort((a, b) => a.at - b.at).map(({ at, test }) => ({ line: lineAt(at), ...(test === undefined ? {} : { test }) }));
}

function nameOf(text: string, [from, to]: Span): string {
  const raw = text.slice(from, to).trim();
  return /^(["'`])[\s\S]*\1$/.test(raw) ? raw.slice(1, -1) : raw;
}

function optionsOf(code: string, [from, to]: Span): Span[] {
  const open = code.indexOf("{", from);
  if (open === -1 || open >= to || code.slice(from, open).trim() !== "") return [];
  const props = argsOf(code, open);
  if (props === null) return [];
  return props.args.flatMap(([start, end]) => {
    const key = /^\s*(?:skip|todo)\s*:/.exec(code.slice(start, end));
    return key === null ? [] : [[start + key[0].length, end] as const];
  });
}

function reasonOf(text: string, code: string, [from, to]: Span, reading: ReadonlySet<string> = new Set()): "trip" | "kept" {
  const parts = topLevel(code, from, to);
  if (parts.ternary !== undefined) return [parts.ternary.then, parts.ternary.otherwise].some((branch) => reasonOf(text, code, branch, reading) === "trip") ? "trip" : "kept";
  const [start, end] = parts.last;
  const raw = text.slice(start, end).trim();
  if (raw === "true") return "trip";
  if (/^[A-Za-z_$][\w$]*$/.test(raw)) {
    const value = reading.has(raw) ? null : constValue(code, raw);
    return value === null ? "kept" : reasonOf(text, code, value, new Set([...reading, raw]));
  }
  const literal = /^(["'`])([\s\S]*)\1$/.exec(raw);
  if (literal === null || literal[2] === "") return "kept";
  const head = literal[1] === "`" ? literal[2]!.split("${")[0]! : literal[2]!;
  if (KINDED.test(head)) return "kept";
  const interpolated = head.length < literal[2]!.length;
  return interpolated && /^(?:[a-z][a-z0-9-]*(?::[a-z0-9]*)?)?$/.test(head) ? "kept" : "trip";
}

function constValue(code: string, name: string): Span | null {
  const declared = [...code.matchAll(new RegExp(`(?<![\\w$.])(?:(const)|let|var|function\\*?)\\s+${escapeRegExp(name)}(?![\\w$])(\\s*(?::[^=;\\n]+)?=(?!=))?`, "g"))];
  const only = declared.length === 1 ? declared[0]! : undefined;
  if (only === undefined || only[1] === undefined || only[2] === undefined) return null;
  const start = only.index + only[0].length;
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const c = code[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return [start, i];
      depth--;
    } else if (depth === 0 && (c === ";" || c === "\n")) return [start, i];
  }
  return [start, code.length];
}
