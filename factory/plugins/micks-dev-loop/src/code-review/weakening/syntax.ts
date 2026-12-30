import { parse } from "@babel/parser";

export interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly loc: { readonly start: { readonly line: number } };
  readonly [key: string]: unknown;
}

export const SKIPPED_KEYS = new Set(["loc", "extra", "comments", "leadingComments", "trailingComments", "innerComments", "typeAnnotation", "typeParameters", "typeArguments", "returnType"]);

export const UNPLACED_KEYS = new Set([...SKIPPED_KEYS, "start", "end", "range", "comments"]);

export function parseProgram(file: string, text: string): { program: Node; errors: number } | undefined {
  try {
    const parsed = parse(text, {
      sourceType: "unambiguous", errorRecovery: true,
      plugins: /\.[cm]?tsx?$/.test(file) ? (file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"]) : ["jsx"],
    });
    return { program: parsed.program as unknown as Node, errors: parsed.errors?.length ?? 0 };
  } catch {
    return undefined;
  }
}

export interface Swap {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const KEPT = new Set(["StringLiteral", "DirectiveLiteral", "TemplateElement", "RegExpLiteral"]);

const oneLine = (written: string): string => written.replace(/\\(\r\n?|\n|[\s\S])|\r\n?|\n/g, (whole, escaped: string | undefined) => escaped === undefined ? "\\n" : /^[\r\n]/.test(escaped) ? "" : whole);

function literalsIn(node: unknown, text: string, into: Swap[] = []): Swap[] {
  if (node === null || typeof node !== "object") return into;
  const at = node as Node;
  if (KEPT.has(at.type)) into.push({ start: at.start, end: at.end, text: oneLine(text.slice(at.start, at.end)) });
  else for (const value of Object.values(node)) literalsIn(value, text, into);
  return into;
}

const collapsed = (code: string): string => code.replace(/\s+/g, " ").replace(/([([{]) /g, "$1").replace(/ ([)\]}])/g, "$1").replace(/, ?([)\]}])/g, "$1").trim();

export function sourceOf(node: Node, text: string, swaps: readonly Swap[] = []): string {
  const literals = literalsIn(node, text).filter((one) => !swaps.some(({ start, end }) => one.start >= start && one.end <= end));
  const kept = [...literals, ...swaps].sort((a, b) => a.start - b.start);
  const between = [node.start, ...kept.map(({ end }) => end)].map((from, at) => text.slice(from, kept[at]?.start ?? node.end));
  return collapsed(between.join("\0")).split("\0").map((code, at) => code + (kept[at]?.text ?? "")).join("");
}

export function namesIn(node: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(node)) {
    for (const one of node) namesIn(one, into);
    return into;
  }
  if (node === null || typeof node !== "object") return into;
  const at = node as Record<string, unknown>;
  if (at["type"] === "Identifier" && typeof at["name"] === "string") into.add(at["name"]);
  else if (at["type"] === "StringLiteral" && typeof at["value"] === "string") into.add(at["value"]);
  else if (at["type"] === "TemplateElement" && typeof (at["value"] as { cooked?: unknown } | undefined)?.cooked === "string") into.add((at["value"] as { cooked: string }).cooked);
  for (const [key, value] of Object.entries(at)) if (!SKIPPED_KEYS.has(key)) namesIn(value, into);
  return into;
}
