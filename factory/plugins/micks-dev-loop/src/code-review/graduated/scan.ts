export type Span = readonly [start: number, end: number];

export function mask(text: string, only?: "comments" | "comments in place"): string {
  const out = text.split("");
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = only === "comments" ? "" : "_";
  };
  const blankLiteral = (from: number, to: number) => {
    if (only === undefined) blank(from, to);
  };
  while (i < text.length) {
    const c = text[i]!;
    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      const to = end === -1 ? text.length : end;
      blank(i, to);
      i = to;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const to = end === -1 ? text.length : end + 2;
      blank(i, to);
      i = to;
    } else if (c === "/" && regexMayStart(text, out, i)) {
      let k = i + 1;
      let inClass = false;
      while (k < text.length && text[k] !== "\n" && (inClass || text[k] !== "/")) {
        if (text[k] === "[") inClass = true;
        else if (text[k] === "]") inClass = false;
        k += text[k] === "\\" ? 2 : 1;
      }
      if (text[k] !== "/") {
        i++;
        continue;
      }
      blankLiteral(i + 1, k);
      i = k + 1;
    } else if (c === '"' || c === "'" || c === "`") {
      let k = i + 1;
      while (k < text.length && text[k] !== c) k += text[k] === "\\" ? 2 : 1;
      blankLiteral(i + 1, Math.min(k, text.length));
      i = k + 1;
    } else i++;
  }
  return out.join("");
}

export function regexMayStart(text: string, out: readonly string[], at: number): boolean {
  let k = at - 1;
  while (k >= 0 && (/\s/.test(text[k]!) || out[k] !== text[k])) k--;
  if (k < 0 || !/[\w$)\]"'`]/.test(text[k]!)) return true;
  let from = k;
  while (from > 0 && /[\w$]/.test(text[from - 1]!)) from--;
  return /^(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(text.slice(from, k + 1));
}

export function argsOf(code: string, open: number): { args: Span[]; end: number } | null {
  const args: Span[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < code.length; i++) {
    const c = code[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) {
        if (code.slice(start, i).trim() !== "") args.push([start, i]);
        return { args, end: i + 1 };
      }
      depth--;
    } else if (c === "," && depth === 0) {
      args.push([start, i]);
      start = i + 1;
    }
  }
  return null;
}

export function topLevel(code: string, from: number, to: number): { ternary?: { then: Span; otherwise: Span }; last: Span } {
  let depth = 0;
  let last = from;
  for (let i = from; i < to; i++) {
    const c = code[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && c === "?" && code[i + 1] !== "." && code[i + 1] !== "?" && code[i - 1] !== "?") {
      let nested = 0;
      let inner = 0;
      for (let k = i + 1; k < to; k++) {
        const d = code[k]!;
        if (d === "(" || d === "[" || d === "{") inner++;
        else if (d === ")" || d === "]" || d === "}") inner--;
        else if (inner === 0 && d === "?" && code[k + 1] !== "." && code[k + 1] !== "?" && code[k - 1] !== "?") nested++;
        else if (inner === 0 && d === ":") {
          if (nested === 0) return { ternary: { then: [i + 1, k], otherwise: [k + 1, to] }, last: [from, to] };
          nested--;
        }
      }
      return { last: [from, to] };
    } else if (depth === 0 && (code.startsWith("&&", i) || code.startsWith("||", i) || code.startsWith("??", i))) {
      last = i + 2;
      i++;
    }
  }
  return { last: [last, to] };
}

export function loopEnd(code: string, from: number): number {
  let i = from;
  const skip = () => {
    while (i < code.length && /\s/.test(code[i]!)) i++;
  };
  skip();
  if (code.startsWith("await", i)) {
    i += "await".length;
    skip();
  }
  if (code[i] === "(") {
    const header = argsOf(code, i);
    if (header === null) return code.length;
    i = header.end;
    skip();
  }
  if (code[i] === "{") return argsOf(code, i)?.end ?? code.length;
  let depth = 0;
  for (; i < code.length; i++) {
    const c = code[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (c === ";" || c === "\n")) return i;
  }
  return code.length;
}

export const DEFINED = /(?<![\w$.])(?:function\s*(?:\*\s*)?([\w$]+)|(?:const|let|var)\s+([\w$]+)\s*=(?=\s*(?:async\b|function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)))/g;

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function codeOf(text: string): string {
  return mask(text, "comments").trim();
}

export function codeKey(text: string): string {
  const kept = codeOf(text);
  const code = mask(kept);
  let key = "";
  for (let i = 0; i < kept.length; i++) if (!/\s/.test(code[i]!)) key += kept[i];
  return key;
}
