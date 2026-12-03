import type { SourceText } from "../index.js";
import type { Import } from "../tree-structure.js";
import type { Tree } from "../tree.js";

export const READING = "capability_000000000001";
export const WRITING = "capability_000000000002";
export const DRAFTS = "capability_000000000003";
export const ARCHIVE = "capability_000000000004";

export const CAPABILITIES = [
  { id: READING, title: "1 · Reading" },
  { id: WRITING, title: "2 · Writing" },
  { id: DRAFTS, title: "3 · Drafts", parent: WRITING },
  { id: ARCHIVE, title: "4 · Archive" },
];

export const SOURCE = "packages/p/src";
export const FILES = [
  { path: `${SOURCE}/read.ts`, capability: READING },
  { path: `${SOURCE}/write.ts`, capability: WRITING },
  { path: `${SOURCE}/drafts/draft.ts`, capability: DRAFTS },
  { path: `${SOURCE}/drafts/index.ts`, capability: DRAFTS },
  { path: `${SOURCE}/orphan.ts` },
];

export const shape = (tree: Tree) => ({
  nodes: [...tree.nodes].map(({ id, title, parent }) => [id, title, parent ?? null]).sort(([a], [b]) => String(a).localeCompare(String(b))),
  ownerOf: { ...tree.ownerOf },
  unplaced: [...tree.unplaced].sort(),
});


export const flat = (owned: Record<string, readonly string[]>): Tree => ({
  nodes: Object.keys(owned).map((id) => ({ id, title: id })),
  ownerOf: Object.fromEntries(Object.entries(owned).flatMap(([id, files]) => files.map((file) => [`${SOURCE}/${file}`, id]))),
  unplaced: [],
});

export const edges = (pairs: readonly (readonly [string, string])[]): Import[] => pairs.map(([from, to]) => ({ from: `${SOURCE}/${from}`, to: `${SOURCE}/${to}` }));

export const source = (file: string, lines: readonly string[]): SourceText => ({ path: `${SOURCE}/${file}`, text: `${lines.join("\n")}\n` });


export const at = (file: string): string => `${SOURCE}/${file}`;

