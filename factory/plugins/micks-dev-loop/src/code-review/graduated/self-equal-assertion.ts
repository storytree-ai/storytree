import { argsOf, mask, type Span } from "./scan.js";

export function selfEqualAssertions(text: string): number[] {
  const code = mask(text);
  const lines: number[] = [];
  const lineAt = (at: number) => text.slice(0, at).split("\n").length;
  for (const head of code.matchAll(/\bassert(?:\.strict)?\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\s*\(/g)) {
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call !== null && call.args.length >= 2 && same(text, code, call.args[0]!, call.args[1]!)) lines.push(lineAt(head.index));
  }
  for (const head of code.matchAll(/\bexpect\s*\(/g)) {
    const subject = argsOf(code, head.index + head[0].length - 1);
    if (subject === null || subject.args.length !== 1) continue;
    const matcher = /^\s*\.(?:toBe|toEqual|toStrictEqual)\s*\(/.exec(code.slice(subject.end));
    if (matcher === null) continue;
    const expected = argsOf(code, subject.end + matcher[0].length - 1);
    if (expected !== null && expected.args.length === 1 && same(text, code, subject.args[0]!, expected.args[0]!)) lines.push(lineAt(head.index));
  }
  return [...new Set(lines)].sort((a, b) => a - b);
}

function same(text: string, code: string, a: Span, b: Span): boolean {
  const squeeze = ([from, to]: Span) => {
    let out = "";
    for (let i = from; i < to; i++) if (!/\s/.test(code[i]!)) out += text[i];
    return out;
  };
  const left = squeeze(a);
  return left !== "" && left === squeeze(b);
}
