import { argsOf, escapeRegExp, mask, type Span } from "./scan.js";

const LOCK_WORDS = new Set(["lock", "locked", "mutex"]);

interface Fn {
  readonly start: number;
  readonly names: readonly string[];
  readonly body: Span;
}

export function nonExcludingLocks(text: string): number[] {
  const code = mask(text);
  const kept = mask(text, "comments in place");
  const all = functions(code);
  const lines = all
    .filter((fn) => lockNamed(kept, fn.start) && runsCaller(code, fn, all))
    .map((fn) => text.slice(0, fn.start).split("\n").length);
  return [...new Set(lines)].sort((a, b) => a - b);
}

function functions(code: string): Fn[] {
  const found: Fn[] = [];
  const startOf = (open: number) => /(?<![\w$.])async\s*$/.exec(code.slice(0, open))?.index ?? open;
  for (const arrow of code.matchAll(/=>/g)) {
    let last = arrow.index - 1;
    while (last >= 0 && /\s/.test(code[last]!)) last--;
    let open = last;
    let names: string[];
    if (code[last] === ")") {
      let depth = 0;
      for (; open >= 0; open--) {
        if (")]}".includes(code[open]!)) depth++;
        else if ("([{".includes(code[open]!) && --depth === 0) break;
      }
      if (open < 0) continue;
      names = parameterNames(code, open);
    } else {
      while (open >= 0 && /[\w$]/.test(code[open]!)) open--;
      open++;
      if (open > last) continue;
      names = [code.slice(open, last + 1)];
    }
    let from = arrow.index + 2;
    while (/\s/.test(code[from] ?? "")) from++;
    const end = code[from] === "{" ? argsOf(code, from)?.end : expressionEnd(code, from);
    if (end !== undefined) found.push({ start: startOf(open), names, body: [from, end] });
  }
  for (const head of code.matchAll(/(?<![\w$.])function\b\s*(?:\*\s*)?(?:[\w$]+\s*)?\(/g)) {
    const open = head.index + head[0].length - 1;
    const params = argsOf(code, open);
    const brace = params === null ? null : /^\s*(?::[^;{}]*)?\{/.exec(code.slice(params.end));
    if (params === null || brace === null) continue;
    const from = params.end + brace[0].length - 1;
    const body = argsOf(code, from);
    if (body !== null) found.push({ start: startOf(head.index), names: parameterNames(code, open), body: [from, body.end] });
  }
  return found;
}

function parameterNames(code: string, open: number): string[] {
  return (argsOf(code, open)?.args ?? []).flatMap(([from, to]) => /^\s*([\w$]+)/.exec(code.slice(from, to))?.[1] ?? []);
}

function expressionEnd(code: string, from: number): number {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const c = code[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (c === ";" || c === "," || c === "\n") && code.slice(from, i).trim() !== "") return i;
  }
  return code.length;
}

function lockNamed(kept: string, start: number): boolean {
  const key = /(?:(?<![\w$])([\w$]+)|(["'])([^"'\n]*)\2)\s*(?::|(?<![=!<>])=(?![=>]))\s*$/.exec(kept.slice(Math.max(0, start - 200), start));
  const name = key?.[1] ?? key?.[3];
  return name !== undefined && name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).some((word) => LOCK_WORDS.has(word.toLowerCase()));
}

function runsCaller(code: string, fn: Fn, all: readonly Fn[]): boolean {
  if (fn.names.length === 0) return false;
  const [from, to] = fn.body;
  let body = code.slice(from, to);
  for (const nested of all) {
    const bodyTo = nested.body[1];
    if (nested === fn || nested.start < from || bodyTo > to) continue;
    body = body.slice(0, nested.start - from) + " ".repeat(bodyTo - nested.start) + body.slice(bodyTo - from);
  }
  const first = body.search(new RegExp(`(?<![\\w$.])(?:${fn.names.map(escapeRegExp).join("|")})\\s*\\(`));
  if (first === -1) return false;
  const awaited = [...body.matchAll(/(?<![\w$.])await\b/g)].some((wait) => expressionEnd(body, wait.index + wait[0].length) <= first);
  const chained = [...body.matchAll(/\.\s*then\s*\(/g)].some((then) => (argsOf(body, then.index + then[0].length - 1)?.end ?? Infinity) <= first);
  return !awaited && !chained;
}
