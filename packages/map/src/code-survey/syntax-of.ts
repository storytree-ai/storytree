import { parse } from "@babel/parser";

import type { SourceFile } from "./language-reader.js";

type Syntax = ReturnType<typeof parse>;
type Attempt = { readonly syntax: Syntax } | { readonly failedAt: number };
type Token = { readonly type: { readonly label: string } | string; readonly start: number; readonly end: number };

const CLOSERS = ["}", ")", "]"];
const JSX_CLOSERS = ["</x>", "/>"];
const FILLERS = ["0", "}`", " class{}", " x", "{}", ":0", "=>0", " from ''", "catch{}", "while(0)", ";;", ">", "=0", "(){}", "()=>0", "?0:0"];
const MOST_FILLERS_IN_A_ROW = 3;
const OPENING_LABELS = new Set(["{", "(", "[", "${"]);
const CLOSING_LABELS = new Set(CLOSERS);
const HANGING_LABELS = new Set([",", "=", "_=", "+/-", "&&", "||", "??", "|", "&", "=>", ".", "?.", ":", "*", "**", "/", "%", "^", "==/!=/===/!=="]);

export function syntaxOf(file: SourceFile, tokens = false): Syntax | undefined {
  let text = file.text;
  let read = attempt(file.path, text, tokens);
  if ("syntax" in read) return read.syntax;
  let end = cutBefore(text, read.failedAt);
  let cutsToStep = 0;
  let stepsAfterNoGain = 1;
  while (end >= 0) {
    text = text.slice(0, end);
    read = attempt(file.path, text, tokens);
    if ("syntax" in read) return read.syntax;
    end = cutBefore(text, read.failedAt);
    if (end < 0) break;
    if (cutsToStep > 0) {
      cutsToStep--;
      continue;
    }
    const completed = completionOf(file.path, text.slice(0, end));
    const closed = completed === undefined ? end : closedCut(text, end, completed);
    if (closed === end) {
      cutsToStep = stepsAfterNoGain;
      stepsAfterNoGain *= 2;
    } else stepsAfterNoGain = 1;
    end = closed;
  }
  return undefined;
}

function attempt(path: string, text: string, tokens: boolean): Attempt {
  try {
    return { syntax: parse(text, {
      sourceType: "unambiguous", errorRecovery: true, allowUndeclaredExports: true,
      createImportExpressions: true, attachComment: false, tokens,
      plugins: ["decorators-legacy", ...(/\.[cm]?tsx?$/.test(path) ? ["typescript" as const] : []), ...(/\.[jt]sx$/.test(path) ? ["jsx" as const] : [])],
    }) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { failedAt: (error as SyntaxError & { pos?: number }).pos ?? text.length };
  }
}

function attemptEnding(path: string, text: string): Attempt {
  try {
    return attempt(path, text, true);
  } catch {
    return { failedAt: -1 };
  }
}

function cutBefore(text: string, at: number): number {
  return Math.max(text.lastIndexOf("\n", at - 1), text.lastIndexOf(";", at - 1));
}

function completionOf(path: string, broken: string): Syntax | undefined {
  const closers = /\.[jt]sx$/.test(path) ? [...CLOSERS, ...JSX_CLOSERS] : CLOSERS;
  let text = `${broken}\n`;
  let fillersInARow = 0;
  while (fillersInARow <= MOST_FILLERS_IN_A_ROW) {
    let further: string | undefined;
    for (const ending of [...closers, ...FILLERS]) {
      const longer = text + ending;
      const read = attemptEnding(path, longer);
      if ("syntax" in read) return read.syntax;
      if (read.failedAt >= longer.length) {
        further = longer;
        fillersInARow = closers.includes(ending) ? 0 : fillersInARow + 1;
        break;
      }
    }
    if (further === undefined) break;
    text = further;
  }
  return undefined;
}

function closedCut(text: string, from: number, completed: Syntax): number {
  const tokens = (completed.tokens as readonly Token[]).filter((token): token is Token & { type: { label: string } } => typeof token.type === "object");
  let open = 0;
  const openAfter = tokens.map(({ type }) => open += OPENING_LABELS.has(type.label) ? 1 : CLOSING_LABELS.has(type.label) ? -1 : 0);
  let last = tokens.length - 1;
  for (let cut = from; cut >= 0; cut = cutBefore(text, cut)) {
    while (last >= 0 && tokens[last]!.start >= cut) last--;
    if (last < 0 || (openAfter[last] === 0 && !(HANGING_LABELS.has(tokens[last]!.type.label) && tokens[last]!.end <= cut))) return cut;
  }
  return -1;
}
