import type { parse } from "@babel/parser";

import type { SurveyedTest } from "@storytree/library";

import type { SourceFile } from "./language-reader.js";

type Tokens = NonNullable<ReturnType<typeof parse>["tokens"]>;

const SPACE = /\s/;
const spaceBefore = (code: string, at: number): number => {
  while (at > 0 && SPACE.test(code[at - 1]!)) at -= 1;
  return at;
};
const followsCall = (code: string, at: number): boolean => {
  const paren = spaceBefore(code, at) - 1;
  if (code[paren] !== "(") return false;
  const callee = spaceBefore(code, paren) - 1;
  return callee >= 0 && /[\w$.]/.test(code[callee]!);
};
const constantBefore = (code: string, at: number): string | undefined => {
  const equals = spaceBefore(code, at) - 1;
  if (code[equals] !== "=") return undefined;
  const end = spaceBefore(code, equals);
  let start = end;
  while (start > 0 && /[\w$]/.test(code[start - 1]!)) start -= 1;
  const keyword = spaceBefore(code, start);
  if (start === end || /\d/.test(code[start]!) || keyword === start || keyword < 5 || code.slice(keyword - 5, keyword) !== "const") return undefined;
  return keyword === 5 || !/\w/.test(code[keyword - 6]!) ? code.slice(start, end) : undefined;
};

export function calledTitles(file: SourceFile, tokens: Tokens): readonly string[] {
  let text = "";
  let kept = 0;
  for (const token of tokens) {
    if (typeof token.type === "string" || token.type.label !== "regexp") continue;
    text += file.text.slice(kept, token.start) + file.text.slice(token.start, token.end).replace(/[^\r\n]/g, " ");
    kept = token.end;
  }
  text += file.text.slice(kept);
  const strings: { at: number; quote: string; value: string }[] = [];
  const code = text.replace(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(["'`])(?:\\.|(?!\1)[^\\])*\1/g, (token: string, quote: string | undefined, at: number) => {
    if (quote !== undefined) strings.push({ at, quote, value: token.slice(1, -1) });
    return token.replace(/[^\r\n]/g, " ");
  });
  const constants = new Map<string, string>();
  for (const { at, value } of strings) {
    const name = constantBefore(code, at);
    if (name !== undefined) constants.set(name, value);
  }
  const titles: { at: number; title: string }[] = [];
  for (const { at, quote, value } of strings) {
    if (!followsCall(code, at)) continue;
    const template = quote === "`" ? /^\$\{\s*([A-Za-z_$][\w$]*)\s*\}([\s\S]*)$/.exec(value) : null;
    const prefix = template === null ? undefined : constants.get(template[1]!);
    const title = template === null ? value : prefix === undefined ? undefined : prefix + template[2];
    if (title !== undefined) titles.push({ at, title });
  }
  for (const call of code.matchAll(/[\w$.]\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
    const title = constants.get(call[1]!);
    if (title !== undefined) titles.push({ at: call.index, title });
  }
  return titles.sort((a, b) => a.at - b.at).map(({ title }) => title);
}

const TITLE_PROOF_BUDGET = 256;
const FILE_PROOF_BUDGET = 4096;

export function proofTitles(titles: readonly string[]): SurveyedTest["titles"] {
  let remaining = FILE_PROOF_BUDGET;
  return titles.flatMap(title => {
    const lead = /^(?:([a-z][a-z0-9-]*)\s+)?(\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*(?:\s+·\s+\d+\.\d+(?:[–-]\d+\.\d+)?(?:(?:\s*[,/]\s*|\s+and\s+)\d+\.\d+(?:[–-]\d+\.\d+)?)*(?=\s+·\s))*):?(?=\s|$)/.exec(title!);
    if (!lead) return [];
    const ranges: { first: string; capability: string; start: number; width: number }[] = [];
    let count = 0;
    for (const [, first, last] of lead[2]!.matchAll(/(?<!\d)(\d+\.\d+)(?:[–-](\d+\.\d+))?/g)) {
      const [capability, start] = first!.split(".");
      const [endCapability, end] = (last ?? first!).split(".");
      if (capability !== endCapability || !Number.isSafeInteger(Number(capability)) || !Number.isSafeInteger(Number(start)) || !Number.isSafeInteger(Number(end)) || Number(end) < Number(start)) return [];
      const width = Number(end) - Number(start) + 1;
      count += width;
      if (count > TITLE_PROOF_BUDGET || count > remaining) return [];
      ranges.push({ first: first!, capability: capability!, start: Number(start), width });
    }
    remaining -= count;
    const numbers = new Set<string>();
    for (const { first, capability, start, width } of ranges) {
      numbers.add(first);
      for (let offset = 1; offset < width; offset++) numbers.add(`${capability}.${start + offset}`);
    }
    return [...numbers].map(number => ({ number, title: title!, ...(lead[1] === undefined ? {} : { package: lead[1] }) }));
  });
}
