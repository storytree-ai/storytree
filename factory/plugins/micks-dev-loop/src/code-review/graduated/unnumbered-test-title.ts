import { argsOf, mask } from "./scan.js";

export function testTitles(text: string): { at: number; title: string; literal: boolean }[] {
  const code = mask(text);
  const found: { at: number; title: string; literal: boolean }[] = [];
  for (const head of code.matchAll(/(?<![\w$.])(?:test|it)(?:\.(?:skip|todo|only))?\s*\(/g)) {
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call === null || call.args[0] === undefined) continue;
    const [from, to] = call.args[0];
    const raw = text.slice(from, to).trim();
    const literal = /^(["'`])[\s\S]*\1$/.test(raw);
    found.push({ at: head.index, title: literal ? raw.slice(1, -1) : raw, literal });
  }
  return found;
}

const NUMBERED = /^(?:[@a-z][\w@./-]*(?:\s+[a-z][\w-]*){0,2}\s+)?\d+\.\d+(?![\w.])/;

export function unnumberedTitles(text: string, before: ReadonlySet<string> = new Set()): { line: number; test: string }[] {
  const lineAt = (at: number) => text.slice(0, at).split("\n").length;
  return testTitles(text).filter(({ title, literal }) => {
    if (!literal || before.has(title) || NUMBERED.test(title)) return false;
    const head = title.split("${")[0]!;
    return head.length === title.length || !["", "0", ".0", "0.0"].some((rest) => NUMBERED.test(head + rest));
  }).map(({ at, title }) => ({ line: lineAt(at), test: title }));
}
