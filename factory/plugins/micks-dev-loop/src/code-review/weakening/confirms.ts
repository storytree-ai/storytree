import type { LostComparisons } from "./undefined-sides.js";

export type Confirms = "kept" | "replayed";

export function confirmedNote(confirms: Confirms | undefined): string {
  if (confirms === undefined) return "";
  return `  [confirmed: ${confirms === "kept" ? "the assertion is made word for word as often as before" : "origin/main's version passes on the change's code"}]`;
}

export function keptConfirmer(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>, countAssertions: (file: string, text: string) => ReadonlyMap<string, number>): (gone: readonly string[]) => { confirms?: "kept" } {
  const totals = (texts: Readonly<Record<string, string>>): Map<string, number> => {
    const sum = new Map<string, number>();
    for (const [file, text] of Object.entries(texts)) for (const [one, times] of countAssertions(file, text)) sum.set(one, (sum.get(one) ?? 0) + times);
    return sum;
  };
  let held: { before: Map<string, number>; after: Map<string, number> } | undefined;
  return (gone) => {
    if (gone.length === 0) return {};
    held ??= { before: totals(before), after: totals(after) };
    const { before: was, after: is } = held;
    return gone.every((text) => (is.get(text) ?? 0) >= (was.get(text) ?? 0)) ? { confirms: "kept" } : {};
  };
}

export function withReplayed<T extends { readonly kind: string; readonly file: string; readonly confirms?: Confirms }>(weakenings: readonly T[], passed: ReadonlySet<string>, lost: ReadonlyMap<T, LostComparisons>, met: ReadonlyMap<string, ReadonlySet<number>>): T[] {
  const emptied = (one: T): boolean => {
    const held = lost.get(one);
    return held !== undefined && held.at.some((at) => met.get(held.file)?.has(at) === true);
  };
  return weakenings.map((one) => (one.kind === "fails-on-change" || one.confirms !== undefined || !passed.has(one.file) || emptied(one) ? one : { ...one, confirms: "replayed" as const }));
}
