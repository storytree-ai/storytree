interface Tree {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface Lost<T> {
  readonly entry: T;
  readonly file: string;
  readonly from: string;
  readonly text: string;
}

export function countTexts(program: unknown, skipped: ReadonlySet<string>, textOf: (call: Tree) => string | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const one of node) visit(one);
      return;
    }
    if (node === null || typeof node !== "object" || typeof (node as Tree).type !== "string") return;
    const at = node as Tree;
    const text = at.type === "CallExpression" ? textOf(at) : undefined;
    if (text !== undefined) counts.set(text, (counts.get(text) ?? 0) + 1);
    for (const [key, value] of Object.entries(at)) if (!skipped.has(key)) visit(value);
  };
  visit(program);
  return counts;
}

export function unmoved<T>(lost: readonly Lost<T>[], before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>, count: (file: string, text: string) => ReadonlyMap<string, number>, rename: (file: string, text: string) => string = (_file, text) => text): T[] {
  const memo = (texts: Readonly<Record<string, string>>, renamed: boolean): ((file: string) => ReadonlyMap<string, number>) => {
    const seen = new Map<string, ReadonlyMap<string, number>>();
    return (file) => {
      if (!seen.has(file)) {
        const counts = count(file, texts[file] ?? "");
        if (!renamed) seen.set(file, counts);
        else {
          const through = new Map<string, number>();
          for (const [text, times] of counts) through.set(rename(file, text), (through.get(rename(file, text)) ?? 0) + times);
          seen.set(file, through);
        }
      }
      return seen.get(file)!;
    };
  };
  const heldBefore = memo(before, true);
  const heldAfter = memo(after, false);
  const keyOf = ({ file, text }: Lost<T>): string => `${file}\n${text}`;
  const lostAs = lost.map((one) => ({ ...one, text: rename(one.file, one.text) }));
  const leaving = new Map<string, number>();
  for (const one of lostAs) if (one.from === one.file) leaving.set(keyOf(one), (leaving.get(keyOf(one)) ?? 0) + 1);
  const room = new Map<string, number>();
  return lostAs.filter((one) => {
    const key = keyOf(one);
    if (!room.has(key)) room.set(key, Math.max(0, (heldAfter(one.file).get(one.text) ?? 0) - ((heldBefore(one.file).get(one.text) ?? 0) - (leaving.get(key) ?? 0))));
    const left = room.get(key)!;
    room.set(key, left - 1);
    return left <= 0;
  }).map(({ entry }) => entry);
}
