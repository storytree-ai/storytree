import { parse } from "@babel/parser";

import type { SourceFile } from "./language-reader.js";

type Syntax = ReturnType<typeof parse>;
type Attempt = { readonly syntax: Syntax } | { readonly failedAt: number };
type Completion = { readonly syntax?: Syntax; readonly parses: number };
type Shortcut = { readonly cut: number; readonly passed: number };
type Token = { readonly type: { readonly label: string } | string; readonly start: number; readonly end: number };

const CLOSERS = ["}", ")", "]"];
const JSX_CLOSERS = ["</x>", "/>"];
const FILLERS = ["0", "}`", " class x{}", " x", "{}", ":0", "=>0", " from ''", "catch{}", "while(0)", ";;", ">", "=0", "(){}", "()=>0", "?0:0"];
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
  let pause = 1;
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
    const { syntax, parses } = completionOf(file.path, text.slice(0, end));
    const { cut, passed } = syntax === undefined ? { cut: end, passed: 0 } : closedCut(text, end, syntax);
    if (passed < parses) {
      cutsToStep = pause;
      pause *= 2;
    }
    end = cut;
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

function completionOf(path: string, broken: string): Completion {
  const closers = /\.[jt]sx$/.test(path) ? [...CLOSERS, ...JSX_CLOSERS] : CLOSERS;
  let text = `${broken}\n`;
  let fillersInARow = 0;
  let parses = 0;
  while (fillersInARow <= MOST_FILLERS_IN_A_ROW) {
    let further: string | undefined;
    for (const ending of [...closers, ...FILLERS]) {
      const longer = text + ending;
      const read = attemptEnding(path, longer);
      parses++;
      if ("syntax" in read) return { syntax: read.syntax, parses };
      if (read.failedAt >= longer.length) {
        further = longer;
        fillersInARow = closers.includes(ending) ? 0 : fillersInARow + 1;
        break;
      }
    }
    if (further === undefined) break;
    text = further;
  }
  return { parses };
}

function closedCut(text: string, from: number, completed: Syntax): Shortcut {
  const tokens = (completed.tokens as readonly Token[]).filter((token): token is Token & { type: { label: string } } => typeof token.type === "object");
  let open = 0;
  const openAfter = tokens.map(({ type }) => open += OPENING_LABELS.has(type.label) ? 1 : CLOSING_LABELS.has(type.label) ? -1 : 0);
  let last = tokens.length - 1;
  let passed = 0;
  for (let cut = from; cut >= 0; cut = cutBefore(text, cut)) {
    while (last >= 0 && tokens[last]!.start >= cut) last--;
    if (last < 0 || (openAfter[last] === 0 && !(HANGING_LABELS.has(tokens[last]!.type.label) && tokens[last]!.end <= cut))) return { cut, passed };
    passed++;
  }
  return { cut: -1, passed };
}
