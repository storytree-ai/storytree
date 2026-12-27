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

export function normal(text: string): string {
  return text.replace(/\s+/g, " ").replace(/([([{]) /g, "$1").replace(/ ([)\]}])/g, "$1").replace(/, ?([)\]}])/g, "$1").trim();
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
