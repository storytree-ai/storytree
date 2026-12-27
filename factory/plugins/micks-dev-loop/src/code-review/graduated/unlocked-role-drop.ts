import { argsOf, DEFINED, loopEnd, mask, type Span } from "./scan.js";

const LOCKS = /\bLOCK\s+TABLE\b|\block_timeout\b/i;

export function unlockedRoleDrops(text: string): number[] {
  const code = mask(text);
  const kept = mask(text, "comments in place");
  const lineAt = (at: number) => text.slice(0, at).split("\n").length;
  const guards = lockingFunctions(code, kept).add("changeSharedTables");
  const guarded: Span[] = [];
  const queries: Span[] = [];
  for (const head of code.matchAll(/\.\s*query\s*\(/g)) {
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call !== null) queries.push([head.index + head[0].length - 1, call.end]);
  }
  for (const head of code.matchAll(/(?<![\w$])([\w$]+)\s*\(/g)) {
    if (!guards.has(head[1]!)) continue;
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call !== null) guarded.push([head.index + head[0].length - 1, call.end]);
  }
  const lines: number[] = [];
  for (const drop of kept.matchAll(/\bDROP\s+OWNED\s+BY\b/gi)) {
    const within = ([from, to]: Span) => from < drop.index && drop.index < to;
    if (code[drop.index] !== "_" || !queries.some(within) || guarded.some(within) || LOCKS.test(blockBefore(code, kept, drop.index))) continue;
    lines.push(lineAt(drop.index));
  }
  return [...new Set(lines)];
}

function lockingFunctions(code: string, kept: string): Set<string> {
  const names = new Set<string>();
  for (const head of code.matchAll(DEFINED)) {
    const from = head.index + head[0].length;
    if (LOCKS.test(kept.slice(from, loopEnd(code, from)))) names.add(head[1] ?? head[2]!);
  }
  return names;
}

function blockBefore(code: string, kept: string, at: number): string {
  const opens: number[] = [];
  for (let i = 0; i < at; i++) {
    if (code[i] === "{") opens.push(i);
    else if (code[i] === "}") opens.pop();
  }
  let out = "";
  let depth = 0;
  for (let i = (opens[opens.length - 1] ?? -1) + 1; i < at; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}") depth--;
    else if (depth === 0) out += kept[i];
  }
  return out;
}
