import { UNPLACED_KEYS, type Node } from "./syntax.js";

export const wordsOf = (text: string): string[] => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z]+/g) ?? [];

export function shapeOf(node: Node): { shape: string; leaves: string[] } {
  const leaves: string[] = [];
  const walk = (one: unknown): unknown => {
    if (Array.isArray(one)) return one.map(walk);
    if (one === null || typeof one !== "object") return one;
    const at = one as Record<string, unknown>;
    const leaf = at["type"] === "Identifier" ? at["name"] : at["type"] === "StringLiteral" ? at["value"] : at["type"] === "RegExpLiteral" ? at["pattern"] : at["type"] === "TemplateElement" ? (at["value"] as { cooked?: unknown }).cooked : undefined;
    if (typeof leaf === "string") {
      leaves.push(leaf);
      return { type: at["type"] };
    }
    return Object.fromEntries(Object.entries(at).filter(([key]) => !UNPLACED_KEYS.has(key)).map(([key, value]) => [key, walk(value)]));
  };
  return { shape: JSON.stringify(walk(node)), leaves };
}

export function rewordedWords(was: { readonly leaves: readonly string[] }, now: { readonly leaves: readonly string[] }): { lost: string[]; added: string[] } {
  const lost = new Set<string>();
  const added = new Set<string>();
  was.leaves.forEach((leaf, at) => {
    const before = wordsOf(leaf);
    const after = wordsOf(now.leaves[at] ?? "");
    for (const word of before) if (!after.includes(word)) lost.add(word);
    for (const word of after) if (!before.includes(word)) added.add(word);
  });
  return { lost: [...lost], added: [...added] };
}
