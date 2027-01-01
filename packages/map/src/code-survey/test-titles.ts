import type { parse } from "@babel/parser";

import type { SurveyedTest } from "@storytree/library";

import type { SourceFile } from "./language-reader.js";

type Tokens = NonNullable<ReturnType<typeof parse>["tokens"]>;

const QUOTED = /(["'`])(?:\\.|(?!\1)[^\\])*/y;
const WORD_OR_SIGN = /[\w$]+|\S/g;

const blank = (text: string): string => text.replace(/[^\r\n]/g, " ");
const withoutCommentsAndStrings = (text: string) => {
  const strings: { at: number; quote: string; value: string }[] = [];
  const opening = /\/\/[^\r\n]*|\/\*|["'`]/g;
  const lastClose = text.lastIndexOf("*/");
  const unclosedUpTo: Record<string, number> = {};
  let code = "";
  let copied = 0;
  for (let found = opening.exec(text); found !== null; found = opening.exec(text)) {
    const [token] = found;
    const at = found.index;
    let end = opening.lastIndex;
    if (token === "/*") {
      if (end > lastClose) continue;
      end = text.indexOf("*/", end) + 2;
    } else if (!token.startsWith("/")) {
      if (at < (unclosedUpTo[token] ?? 0)) continue;
      QUOTED.lastIndex = at;
      QUOTED.test(text);
      const close = QUOTED.lastIndex;
      if (text[close] !== token) {
        unclosedUpTo[token] = close;
        continue;
      }
      end = close + 1;
      strings.push({ at, quote: token, value: text.slice(at + 1, close) });
    }
    code += text.slice(copied, at) + blank(text.slice(at, end));
    copied = opening.lastIndex = end;
  }
  return { code: code + text.slice(copied), strings };
};

export function calledTitles(file: SourceFile, tokens: Tokens): readonly string[] {
  let text = "";
  let kept = 0;
  for (const token of tokens) {
    if (typeof token.type === "string" || token.type.label !== "regexp") continue;
    text += file.text.slice(kept, token.start) + blank(file.text.slice(token.start, token.end));
    kept = token.end;
  }
  text += file.text.slice(kept);
  const { code, strings } = withoutCommentsAndStrings(text);
  const constants = new Map<string, string>();
  const called: typeof strings = [];
  let before = ["", "", ""];
  let read = 0;
  for (const string of strings) {
    before = before.concat(code.slice(read, string.at).match(WORD_OR_SIGN) ?? []).slice(-3);
    read = string.at;
    const [keyword, name, sign] = before as [string, string, string];
    if (sign === "=" && /^[A-Za-z_$]/.test(name) && (keyword === "const" || keyword.endsWith("$const"))) constants.set(name, string.value);
    if (sign === "(" && /^[\w$.]/.test(name)) called.push(string);
  }
  const titles: { at: number; title: string }[] = [];
  for (const { at, quote, value } of called) {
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
