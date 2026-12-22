import assert from "node:assert/strict";
import { test } from "node:test";
import { VerbRefusal } from "@storytree/library/verbs";

import { planTreeOf, proposedTreeOf, type Tree } from "./tree.js";
import { importsOf, treeStructureOf, type Import, type TreeStructure } from "./tree-structure.js";
import { scorecardOf, type Scorecard } from "./scorecard.js";
import { at, CAPABILITIES, FILES, SOURCE, edges, flat, shape, source } from "./testing/tree-score-fixtures.js";

test("5.14 · top-level nodes whose title, after its number, holds a technical-layer word as a whole word in any case are flagged with the word; a nested node or a word inside another word is not", () => {
  const tree: Tree = {
    nodes: [
      { id: "schemas", title: "1 · Schemas" },
      { id: "belt", title: "Utility belt" },
      { id: "ground", title: "Common ground" },
      { id: "helpers", title: "helpers" },
      { id: "misc", title: "MISC" },
      { id: "typewriter", title: "Typewriter" },
      { id: "domain", title: "Domain" },
      { id: "constants", title: "Constants", parent: "domain" },
      { id: "nested-util", title: "Util", parent: "domain" },
    ],
    ownerOf: {},
    unplaced: [],
  };
  const { technicalNames } = treeStructureOf(tree, []) as TreeStructure & { technicalNames?: readonly { id: string; word: string }[] };
  assert.deepEqual([...(technicalNames ?? [])].sort((a, b) => a.id.localeCompare(b.id)), [
    { id: "belt", word: "utility" },
    { id: "ground", word: "common" },
    { id: "helpers", word: "helpers" },
    { id: "misc", word: "misc" },
    { id: "schemas", word: "schemas" },
  ]);
});

test("5.15 · a proposed tree's split file leaves the tree unless it is one of its parts, owned by no node even through its capability, and each part and each retarget's new file is a story file, named unplaced when no node takes it", () => {
  const plan = planTreeOf(CAPABILITIES, FILES);
  const proposed = proposedTreeOf({
    nodes: [
      { id: "reading", title: "Reading", capabilities: [1] },
      { id: "writing", title: "Writing", capabilities: [2], files: [at("write/text.ts"), at("orphan.ts")] },
      { id: "drafting", title: "Drafting", capabilities: [3] },
    ],
    splits: [
      { file: at("write.ts"), into: { [at("write/text.ts")]: ["write"], [at("write/files.ts")]: ["save"] } },
      { file: at("read.ts"), into: { [at("read.ts")]: ["read"], [at("read/peek.ts")]: ["peek"] } },
    ],
    retargets: [{ file: at("drafts/draft.ts"), from: at("write/files.ts"), to: at("drafts/store.ts") }],
  }, plan);
  assert.deepEqual(shape(proposed), {
    nodes: [
      ["drafting", "Drafting", null],
      ["reading", "Reading", null],
      ["writing", "Writing", null],
    ],
    ownerOf: {
      [at("read.ts")]: "reading",
      [at("write/text.ts")]: "writing",
      [at("orphan.ts")]: "writing",
      [at("drafts/draft.ts")]: "drafting",
      [at("drafts/index.ts")]: "drafting",
    },
    unplaced: [at("drafts/store.ts"), at("read/peek.ts"), at("write/files.ts")],
  });
});

const SPLIT_TREE: Tree = {
  nodes: [
    { id: "P", title: "Pages" },
    { id: "Q", title: "Queues" },
    { id: "R", title: "Readers" },
    { id: "T", title: "Types" },
    { id: "Y", title: "Logs" },
  ],
  ownerOf: Object.fromEntries(([
    ["p.ts", "P"], ["pages/types.ts", "P"], ["q.ts", "Q"], ["queues/types.ts", "Q"], ["r.ts", "R"], ["types.ts", "T"], ["y.ts", "Y"],
  ] as [string, string][]).map(([file, id]) => [at(file), id])),
  unplaced: [],
};

const SPLIT_IMPORTS: Import[] = [
  { from: at("p.ts"), to: at("types.ts"), used: ["Page", "makePage"], types: ["Page"] },
  { from: at("q.ts"), to: at("types.ts"), used: ["Mark", "Queue"], types: ["Mark", "Queue"] },
  { from: at("r.ts"), to: at("types.ts"), used: ["Page"], types: ["Page"] },
  { from: at("types.ts"), to: at("y.ts"), used: ["log"], types: [] },
];

const SPLIT_EXPORTS = new Map<string, readonly string[]>([
  [at("p.ts"), []], [at("q.ts"), []], [at("r.ts"), []],
  [at("types.ts"), ["Page", "makePage", "Queue", "Mark"]],
  [at("y.ts"), ["log", "other"]],
]);

const boundariesOf = (card: Scorecard) => card.readings.boundaries.map(({ from, to, types }) => [`${from}→${to}`, [...types]]);

test("5.15 · a split file's importers land on each part holding names they use, with the types among them, every part carries the file's own imports, and the file exports only the names a part gives it", () => {
  const card = scorecardOf({
    tree: SPLIT_TREE,
    units: [],
    imports: SPLIT_IMPORTS,
    exports: SPLIT_EXPORTS,
    refactor: { splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page", "makePage"], [at("queues/types.ts")]: ["Queue"], [at("types.ts")]: ["Mark"] } }] },
  });
  assert.deepEqual(boundariesOf(card), [
    ["P→Y", []],
    ["Q→T", ["Mark"]],
    ["Q→Y", []],
    ["R→P", ["Page"]],
    ["T→Y", []],
  ]);
  assert.deepEqual(card.readings.reuse, [
    { consumer: "P", dependency: "Y", used: 1, exported: 2, share: 1 / 2 },
    { consumer: "Q", dependency: "T", used: 1, exported: 1, share: 1 },
    { consumer: "Q", dependency: "Y", used: 1, exported: 2, share: 1 / 2 },
    { consumer: "R", dependency: "P", used: 1, exported: 2, share: 1 / 2 },
    { consumer: "T", dependency: "Y", used: 1, exported: 2, share: 1 / 2 },
  ], "Types now exports Mark alone; Pages' part exports Page and makePage");
});

test("5.15 · imports neither into nor out of a split file are read as they were", () => {
  const card = scorecardOf({
    tree: SPLIT_TREE,
    units: [],
    imports: [...SPLIT_IMPORTS, { from: at("r.ts"), to: at("y.ts"), used: ["other"], types: [] }],
    exports: SPLIT_EXPORTS,
    refactor: { splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page", "makePage"], [at("queues/types.ts")]: ["Queue", "Mark"] } }] },
  });
  assert.deepEqual(boundariesOf(card), [
    ["P→Y", []],
    ["Q→Y", []],
    ["R→P", ["Page"]],
    ["R→Y", []],
  ]);
});

test("5.15 · with no exports given, a split file's exported names are read from the imports into it, so a split leaving one in no part is still refused", () => {
  const files = [
    source("types.ts", ["export interface Page { readonly page: number }", "export interface Queue { readonly queue: number }", "export const makePage = 1;"]),
    source("r.ts", ['import type { Page } from "./types.js";', "export const r: Page | undefined = undefined;"]),
  ];
  assert.throws(
    () => scorecardOf({
      tree: SPLIT_TREE,
      units: [],
      imports: importsOf(files),
      refactor: { splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page"], [at("queues/types.ts")]: ["Queue"] } }] },
    }),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, not ${String(error)}`);
      assert.match(error.message, /packages\/p\/src\/types\.ts/);
      assert.match(error.message, /\bmakePage\b/);
      return true;
    },
  );
});

test("5.15 · a split leaving one of the file's exported names in no part is refused, naming the file and each name left out", () => {
  assert.throws(
    () => scorecardOf({
      tree: SPLIT_TREE,
      units: [],
      imports: SPLIT_IMPORTS,
      exports: SPLIT_EXPORTS,
      refactor: { splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page"], [at("queues/types.ts")]: ["Queue"] } }] },
    }),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, not ${String(error)}`);
      assert.match(error.message, /packages\/p\/src\/types\.ts/);
      assert.match(error.message, /\bmakePage\b/);
      assert.match(error.message, /\bMark\b/);
      return true;
    },
  );
});

const CYCLE_TREE = flat({ A: ["a.ts"], B: ["b.ts"], C: ["c.ts"], D: ["d.ts"] });

const CYCLE_IMPORTS: Import[] = [
  { from: at("a.ts"), to: at("b.ts"), used: ["Bee", "beta"], types: ["Bee"] },
  { from: at("b.ts"), to: at("a.ts"), used: ["alpha"], types: [] },
  { from: at("d.ts"), to: at("a.ts"), used: ["alpha"], types: [] },
];

const CYCLE_EXPORTS = new Map<string, readonly string[]>([
  [at("a.ts"), ["alpha"]], [at("b.ts"), ["Bee", "beta"]], [at("c.ts"), ["gamma"]], [at("d.ts"), []],
]);

test("5.15 · a retarget moves an import's names, all or those named, with their types, to a new file that then exports them, or drops them with no new file; a cycle it breaks is gone", () => {
  const before = scorecardOf({ tree: CYCLE_TREE, units: [], imports: CYCLE_IMPORTS, exports: CYCLE_EXPORTS });
  assert.equal(before.readings.cycleGate, "fail");
  const card = scorecardOf({
    tree: CYCLE_TREE,
    units: [],
    imports: CYCLE_IMPORTS,
    exports: CYCLE_EXPORTS,
    refactor: {
      retargets: [
        { file: at("b.ts"), from: at("a.ts"), to: at("c.ts") },
        { file: at("a.ts"), from: at("b.ts"), to: at("c.ts"), names: ["Bee"] },
        { file: at("d.ts"), from: at("a.ts") },
      ],
    },
  });
  assert.deepEqual(boundariesOf(card), [
    ["A→B", []],
    ["A→C", ["Bee"]],
    ["B→C", []],
  ]);
  assert.deepEqual(card.readings.cycles, []);
  assert.equal(card.readings.cycleGate, "pass");
  assert.deepEqual(card.readings.reuse, [
    { consumer: "A", dependency: "B", used: 1, exported: 2, share: 1 / 2 },
    { consumer: "A", dependency: "C", used: 1, exported: 3, share: 1 / 3 },
    { consumer: "B", dependency: "C", used: 1, exported: 3, share: 1 / 3 },
  ], "c.ts exports gamma, alpha and Bee; b.ts keeps both its names");
});

test("5.15 · retargets apply after the splits, one after another, so a retarget may move an import of a part, or one an earlier retarget made", () => {
  const card = scorecardOf({
    tree: SPLIT_TREE,
    units: [],
    imports: SPLIT_IMPORTS,
    exports: SPLIT_EXPORTS,
    refactor: {
      splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page", "makePage"], [at("queues/types.ts")]: ["Queue", "Mark"] } }],
      retargets: [
        { file: at("r.ts"), from: at("pages/types.ts"), to: at("queues/types.ts") },
        { file: at("r.ts"), from: at("queues/types.ts"), to: at("y.ts") },
      ],
    },
  });
  assert.deepEqual(boundariesOf(card), [
    ["P→Y", []],
    ["Q→Y", []],
    ["R→Y", ["Page"]],
  ]);
});

test("5.15 · a retarget of an import that does not exist is refused, naming the importing file and the file it names", () => {
  assert.throws(
    () => scorecardOf({ tree: CYCLE_TREE, units: [], imports: CYCLE_IMPORTS, exports: CYCLE_EXPORTS, refactor: { retargets: [{ file: at("c.ts"), from: at("a.ts"), to: at("d.ts") }] } }),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, not ${String(error)}`);
      assert.match(error.message, /packages\/p\/src\/c\.ts/);
      assert.match(error.message, /packages\/p\/src\/a\.ts/);
      return true;
    },
  );
});

interface Inversion {
  readonly parent: string | null;
  readonly from: string;
  readonly to: string;
  readonly fanIn: { readonly from: number; readonly to: number };
  readonly imports: readonly { readonly from: string; readonly to: string; readonly types: readonly string[] }[];
}

type Outside = readonly { readonly story: string; readonly to: string }[];

const inversionsOf = (tree: Tree, imports: readonly Import[], outside?: Outside): Inversion[] | undefined => {
  const read = (treeStructureOf as (tree: Tree, imports: readonly Import[], exports?: undefined, outside?: Outside) => TreeStructure & { inversions?: readonly Inversion[] })(tree, imports, undefined, outside).inversions;
  return read === undefined ? undefined : [...read]
    .map((one) => ({ ...one, imports: [...one.imports].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)) }))
    .sort((a, b) => String(a.parent).localeCompare(String(b.parent)) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
};

const UNDER: Tree = {
  nodes: [
    { id: "P", title: "Pages" },
    { id: "A", title: "Alpha", parent: "P" },
    { id: "B", title: "Beta", parent: "P" },
    { id: "B1", title: "Beta one", parent: "B" },
    { id: "B2", title: "Beta two", parent: "B" },
    { id: "Q", title: "Queues" },
    { id: "R", title: "Rest" },
  ],
  ownerOf: Object.fromEntries(([["p.ts", "P"], ["a.ts", "A"], ["a2.ts", "A"], ["b.ts", "B"], ["b1.ts", "B1"], ["b2.ts", "B2"], ["q.ts", "Q"], ["r.ts", "R"]] as [string, string][]).map(([file, id]) => [`${SOURCE}/${file}`, id])),
  unplaced: [],
};

test("5.16 · an import edge between siblings in a sibling cycle, from the more widely imported to the less, is named under its parent with both fan-ins and the node-to-node imports beneath it with their types; its reverse edge is not; a fan-in counts the distinct other nodes owning a file importing into its subtree, its parent included, not files and not nodes inside it", () => {
  const imports: Import[] = [
    ...edges([["a.ts", "b.ts"], ["a2.ts", "b.ts"], ["b2.ts", "a.ts"], ["b.ts", "b1.ts"], ["q.ts", "b1.ts"], ["r.ts", "b.ts"], ["p.ts", "b.ts"]]),
    { from: `${SOURCE}/b1.ts`, to: `${SOURCE}/a.ts`, types: ["Page"] },
  ];
  assert.deepEqual(inversionsOf(UNDER, imports), [{
    parent: "P",
    from: "B",
    to: "A",
    fanIn: { from: 4, to: 2 },
    imports: [
      { from: "B1", to: "A", types: ["Page"] },
      { from: "B2", to: "A", types: [] },
    ],
  }], "Beta is imported by Alpha, Queues, Rest and Pages (its parent's own file), not by its own Beta one; Alpha by Beta one and Beta two; only Beta → Alpha is named");
});

test("5.16 · an edge between siblings outside any cycle, or in a cycle between siblings imported equally widely, is not named", () => {
  const tree = flat({ X: ["x.ts"], Y: ["y.ts"], Z: ["z.ts"], W: ["w.ts"], C: ["c.ts"], D: ["d.ts", "d2.ts"] });
  const imports = edges([["x.ts", "y.ts"], ["z.ts", "x.ts"], ["w.ts", "x.ts"], ["c.ts", "d.ts"], ["d.ts", "c.ts"]]);
  assert.deepEqual(inversionsOf(tree, imports), [], "X (fan-in 2) → Y (fan-in 1) is in no cycle; C and D each have fan-in 1");
});

test("5.16 · a node's fan-in counts each other story whose files import into it once, so an equal cycle becomes an inversion once other stories import one end", () => {
  const tree = flat({ X: ["x.ts"], Y: ["y.ts"], Z: ["z.ts"], W: ["w.ts"], C: ["c.ts"], D: ["d.ts", "d2.ts"] });
  const imports = edges([["x.ts", "y.ts"], ["z.ts", "x.ts"], ["w.ts", "x.ts"], ["c.ts", "d.ts"], ["d.ts", "c.ts"]]);
  const outside = [
    { story: "story_one", to: `${SOURCE}/d.ts` },
    { story: "story_one", to: `${SOURCE}/d2.ts` },
    { story: "story_two", to: `${SOURCE}/d2.ts` },
  ];
  assert.deepEqual(inversionsOf(tree, imports, outside), [{
    parent: null,
    from: "D",
    to: "C",
    fanIn: { from: 3, to: 1 },
    imports: [{ from: "D", to: "C", types: [] }],
  }], "D is imported by C and two other stories, the first through two files; C by D alone");
});

interface DeepModules {
  readonly nodes: readonly { readonly id: string; readonly entry: string | null; readonly exported: number; readonly entryLines: number; readonly behindLines: number }[];
  readonly summary: { readonly nodes: number; readonly withEntry: number; readonly exported: number; readonly entryLines: number; readonly behindLines: number };
}

type Lines = ReadonlyMap<string, number>;

const deepModulesOf = (input: Parameters<typeof scorecardOf>[0] & { lines?: Lines }): DeepModules | undefined =>
  ((scorecardOf as (input: Parameters<typeof scorecardOf>[0] & { lines?: Lines }) => Scorecard)(input).readings as Scorecard["readings"] & { deepModules?: DeepModules }).deepModules;

const DEEP_MODULES_TREE: Tree = {
  nodes: [
    { id: "S", title: "Store" },
    { id: "K", title: "Keys", parent: "S" },
    { id: "V", title: "Values", parent: "S", entry: at("v/api.ts") },
    { id: "N", title: "Names", parent: "S" },
  ],
  ownerOf: Object.fromEntries(([
    ["s.ts", "S"], ["k/index.ts", "K"], ["k/keys.ts", "K"], ["k/deep/index.ts", "K"], ["v/api.ts", "V"], ["v/impl.ts", "V"], ["v/index.ts", "V"], ["n/plain.ts", "N"],
  ] as [string, string][]).map(([file, id]) => [at(file), id])),
  unplaced: [at("u.ts")],
};

const DEEP_MODULES_LINES: Lines = new Map(([
  ["s.ts", 30], ["k/index.ts", 4], ["k/keys.ts", 120], ["k/deep/index.ts", 7], ["v/api.ts", 9], ["v/impl.ts", 210], ["v/index.ts", 3], ["n/plain.ts", 45], ["u.ts", 500],
] as [string, number][]).map(([file, lines]) => [at(file), lines]));

const DEEP_MODULES_EXPORTS = new Map<string, readonly string[]>(([
  ["s.ts", ["store"]], ["k/index.ts", ["key", "other"]], ["k/keys.ts", ["key", "other"]], ["k/deep/index.ts", ["deep"]],
  ["v/api.ts", ["make", "Value", "version", "label"]], ["v/impl.ts", ["make", "Value", "secret", "default"]], ["v/index.ts", ["version"]], ["n/plain.ts", ["plain"]], ["u.ts", ["loose"]],
] as [string, string[]][]).map(([file, names]) => [at(file), names]));

test("5.17 · every node, imported or not, reads its entry (a proposed node's entry, else its outermost index file of its own, never one a nested node covers: one no other index file of its own imports, the shallowest first, then by name; else none), that entry's exported names and code lines, and the code lines of every other file under it, its nested nodes' files included", () => {
  const read = deepModulesOf({ tree: DEEP_MODULES_TREE, units: [], imports: [], exports: DEEP_MODULES_EXPORTS, lines: DEEP_MODULES_LINES });
  assert.ok(read !== undefined, "a deep modules reading");
  assert.deepEqual(read.nodes, [
    { id: "S", entry: null, exported: 0, entryLines: 0, behindLines: 428 },
    { id: "K", entry: at("k/index.ts"), exported: 2, entryLines: 4, behindLines: 127 },
    { id: "V", entry: at("v/api.ts"), exported: 4, entryLines: 9, behindLines: 213 },
    { id: "N", entry: null, exported: 0, entryLines: 0, behindLines: 45 },
  ], "Store owns no index file and reads none though nested nodes have them, every file of its children behind it: 30 + 4 + 120 + 7 + 9 + 210 + 3 + 45; Keys reads its shallowest, k/index.ts over the deeper k/deep/index.ts; Values' declared api.ts wins over its index.ts; Names has no index and reads none");
});

test("5.17 · a node with no declared entry reads as its entry the index file no other index file of its own imports, though a shallower or earlier-named one exists", () => {
  const tree: Tree = {
    nodes: [
      { id: "D", title: "Deep" },
      { id: "N", title: "Named" },
    ],
    ownerOf: Object.fromEntries(([
      ["d/index.ts", "D"], ["d/inner/index.ts", "D"], ["d/own.ts", "D"], ["n/a/index.ts", "N"], ["n/b/index.ts", "N"],
    ] as [string, string][]).map(([file, id]) => [at(file), id])),
    unplaced: [],
  };
  const lines: Lines = new Map(([["d/index.ts", 5], ["d/inner/index.ts", 3], ["d/own.ts", 40], ["n/a/index.ts", 6], ["n/b/index.ts", 2]] as [string, number][]).map(([file, count]) => [at(file), count]));
  const exports = new Map<string, readonly string[]>(([
    ["d/index.ts", ["base"]], ["d/inner/index.ts", ["base", "extra"]], ["n/a/index.ts", ["first"]], ["n/b/index.ts", ["first", "second"]],
  ] as [string, string[]][]).map(([file, names]) => [at(file), names]));
  const read = deepModulesOf({ tree, units: [], imports: edges([["d/inner/index.ts", "d/index.ts"], ["n/b/index.ts", "n/a/index.ts"]]), exports, lines });
  assert.ok(read !== undefined, "a deep modules reading");
  assert.deepEqual(read.nodes, [
    { id: "D", entry: at("d/inner/index.ts"), exported: 2, entryLines: 3, behindLines: 45 },
    { id: "N", entry: at("n/b/index.ts"), exported: 2, entryLines: 2, behindLines: 6 },
  ], "d/inner/index.ts re-exports the shallower d/index.ts and n/b/index.ts the earlier n/a/index.ts, so each is its node's entry, the other files of the node behind it");
});

test("5.17 · a parent node with no declared entry reads its own index file, not an earlier-named one a nested node covers at the same depth, and keeps it when a nested node's index imports it", () => {
  const tree: Tree = {
    nodes: [
      { id: "R", title: "Rules" },
      { id: "P", title: "Plugin", parent: "R" },
      { id: "H", title: "Hooks" },
      { id: "G", title: "Guard", parent: "H" },
    ],
    ownerOf: Object.fromEntries(([
      ["lint/index.ts", "R"], ["eslint-rules/index.ts", "P"], ["h/index.ts", "H"], ["h/deep/index.ts", "H"], ["h/guard/index.ts", "G"],
    ] as [string, string][]).map(([file, id]) => [at(file), id])),
    unplaced: [],
  };
  const lines: Lines = new Map(([["lint/index.ts", 71], ["eslint-rules/index.ts", 12], ["h/index.ts", 8], ["h/deep/index.ts", 30], ["h/guard/index.ts", 4]] as [string, number][]).map(([file, count]) => [at(file), count]));
  const exports = new Map<string, readonly string[]>(([
    ["lint/index.ts", ["run", "check"]], ["eslint-rules/index.ts", ["plugin"]], ["h/index.ts", ["hook"]], ["h/deep/index.ts", ["deep"]], ["h/guard/index.ts", ["guard", "hook"]],
  ] as [string, string[]][]).map(([file, names]) => [at(file), names]));
  const read = deepModulesOf({ tree, units: [], imports: edges([["h/guard/index.ts", "h/index.ts"]]), exports, lines });
  assert.ok(read !== undefined, "a deep modules reading");
  assert.deepEqual(read.nodes, [
    { id: "R", entry: at("lint/index.ts"), exported: 2, entryLines: 71, behindLines: 12 },
    { id: "P", entry: at("eslint-rules/index.ts"), exported: 1, entryLines: 12, behindLines: 0 },
    { id: "H", entry: at("h/index.ts"), exported: 1, entryLines: 8, behindLines: 34 },
    { id: "G", entry: at("h/guard/index.ts"), exported: 2, entryLines: 4, behindLines: 0 },
  ], "Rules keeps lint/index.ts over its nested Plugin's eslint-rules/index.ts; Hooks keeps h/index.ts though its nested Guard's index imports it");
});

test("5.17 · the tree's summary counts the nodes with an entry, and each distinct entry file's exported names and code lines once, against the code lines of every placed file that is no node's entry, unplaced files left out", () => {
  const read = deepModulesOf({ tree: DEEP_MODULES_TREE, units: [], imports: [], exports: DEEP_MODULES_EXPORTS, lines: DEEP_MODULES_LINES });
  assert.ok(read !== undefined, "a deep modules reading");
  assert.deepEqual(read.summary, { nodes: 4, withEntry: 2, exported: 6, entryLines: 13, behindLines: 415 }, "Store reads none; Keys' k/index.ts and Values' v/api.ts: 2 + 4 names, 4 + 9 lines; behind them s.ts, keys.ts, deep/index.ts, impl.ts, v/index.ts and plain.ts, 30 + 120 + 7 + 210 + 3 + 45, not the unplaced u.ts's 500");
  const tree = { ...DEEP_MODULES_TREE, nodes: DEEP_MODULES_TREE.nodes.map((node) => (node.id === "S" ? { ...node, entry: at("k/index.ts") } : node)) };
  const shared = deepModulesOf({ tree, units: [], imports: [], exports: DEEP_MODULES_EXPORTS, lines: DEEP_MODULES_LINES });
  assert.ok(shared !== undefined, "a deep modules reading");
  assert.deepEqual(shared.summary, { nodes: 4, withEntry: 3, exported: 6, entryLines: 13, behindLines: 415 }, "Store, declaring the index its nested Keys covers, shares it with Keys, counted once");
});

test("5.17 · a proposed split's new part, a file with no lines given, reads no lines as an entry or behind one, while its exported names are the names the split gives it, and the split file, gone from the tree, counts nowhere", () => {
  const tree: Tree = {
    nodes: [
      { id: "U", title: "Users" },
      { id: "P", title: "Pages", entry: at("pages/types.ts") },
      { id: "Q", title: "Queues" },
    ],
    ownerOf: { [at("use.ts")]: "U", [at("pages/types.ts")]: "P", [at("queues/types.ts")]: "Q" },
    unplaced: [],
  };
  const read = deepModulesOf({
    tree,
    units: [],
    imports: [{ from: at("use.ts"), to: at("types.ts"), used: ["Page", "Queue"], types: ["Page", "Queue"] }],
    exports: new Map([[at("use.ts"), []], [at("types.ts"), ["Page", "makePage", "Queue"]]]),
    refactor: { splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page", "makePage"], [at("queues/types.ts")]: ["Queue"] } }] },
    lines: new Map([[at("use.ts"), 20], [at("types.ts"), 80]]),
  });
  assert.ok(read !== undefined, "a deep modules reading");
  assert.deepEqual(read, {
    nodes: [
      { id: "U", entry: null, exported: 0, entryLines: 0, behindLines: 20 },
      { id: "P", entry: at("pages/types.ts"), exported: 2, entryLines: 0, behindLines: 0 },
      { id: "Q", entry: null, exported: 0, entryLines: 0, behindLines: 0 },
    ],
    summary: { nodes: 3, withEntry: 1, exported: 2, entryLines: 0, behindLines: 20 },
  });
});

test("5.19 · a proposed tree's moved file is owned at its new path by the node listing that path or naming its capability's number, the old path is in no node and not unplaced, and a moved file no node takes is unplaced at its new path", () => {
  const plan = planTreeOf(CAPABILITIES, FILES);
  const proposed = proposedTreeOf({
    nodes: [
      { id: "reading", title: "Reading", capabilities: [1] },
      { id: "writing", title: "Writing", files: [at("door/write.ts")] },
      { id: "drafting", title: "Drafting", capabilities: [3] },
    ],
    moves: [
      { from: at("read.ts"), to: at("door/read.ts") },
      { from: at("write.ts"), to: at("door/write.ts") },
      { from: at("orphan.ts"), to: at("door/orphan.ts") },
    ],
  }, plan);
  assert.deepEqual(shape(proposed), {
    nodes: [
      ["drafting", "Drafting", null],
      ["reading", "Reading", null],
      ["writing", "Writing", null],
    ],
    ownerOf: {
      [at("door/read.ts")]: "reading",
      [at("door/write.ts")]: "writing",
      [at("drafts/draft.ts")]: "drafting",
      [at("drafts/index.ts")]: "drafting",
    },
    unplaced: [at("door/orphan.ts")],
  });
});

const MOVE_TREE: Tree = {
  nodes: [
    { id: "A", title: "Alpha" },
    { id: "B", title: "Beta", entry: at("door/b.ts") },
    { id: "C", title: "Gamma" },
  ],
  ownerOf: { [at("a.ts")]: "A", [at("door/b.ts")]: "B", [at("c.ts")]: "C" },
  unplaced: [],
};

const MOVE_IMPORTS: Import[] = [
  { from: at("a.ts"), to: at("b.ts"), used: ["Bee", "beta"], types: ["Bee"] },
  { from: at("b.ts"), to: at("c.ts"), used: ["gamma"], types: [] },
];

const MOVE_EXPORTS = new Map<string, readonly string[]>([
  [at("a.ts"), []], [at("b.ts"), ["Bee", "beta"]], [at("c.ts"), ["gamma", "other"]],
]);

test("5.19 · a moved file's imports, exported names and code lines are read from its old path and placed at its new one, so imports into and out of it name the new path's node", () => {
  const card = scorecardOf({
    tree: MOVE_TREE,
    units: [],
    imports: MOVE_IMPORTS,
    exports: MOVE_EXPORTS,
    lines: new Map([[at("a.ts"), 3], [at("b.ts"), 40], [at("c.ts"), 5]]),
    refactor: { moves: [{ from: at("b.ts"), to: at("door/b.ts") }] },
  });
  assert.deepEqual(boundariesOf(card), [
    ["A→B", ["Bee"]],
    ["B→C", []],
  ]);
  assert.deepEqual(card.readings.reuse, [
    { consumer: "A", dependency: "B", used: 2, exported: 2, share: 1 },
    { consumer: "B", dependency: "C", used: 1, exported: 2, share: 1 / 2 },
  ]);
  assert.deepEqual((card.readings as Scorecard["readings"] & { deepModules: { nodes: unknown } }).deepModules.nodes, [
    { id: "A", entry: null, exported: 0, entryLines: 0, behindLines: 3 },
    { id: "B", entry: at("door/b.ts"), exported: 2, entryLines: 40, behindLines: 0 },
    { id: "C", entry: null, exported: 0, entryLines: 0, behindLines: 5 },
  ], "b.ts's two names and forty lines are read at door/b.ts");
});

test("5.19 · a split or a retarget may name a moved file by its new path", () => {
  const tree: Tree = {
    nodes: [
      { id: "A", title: "Alpha" },
      { id: "B", title: "Beta" },
      { id: "C", title: "Gamma" },
      { id: "D", title: "Delta" },
    ],
    ownerOf: { [at("a.ts")]: "A", [at("door/b.ts")]: "B", [at("door/beta.ts")]: "D", [at("c.ts")]: "C" },
    unplaced: [],
  };
  const card = scorecardOf({
    tree,
    units: [],
    imports: MOVE_IMPORTS,
    exports: MOVE_EXPORTS,
    refactor: {
      moves: [{ from: at("b.ts"), to: at("door/b.ts") }],
      splits: [{ file: at("door/b.ts"), into: { [at("door/b.ts")]: ["Bee"], [at("door/beta.ts")]: ["beta"] } }],
      retargets: [{ file: at("a.ts"), from: at("door/beta.ts"), to: at("c.ts") }],
    },
  });
  assert.deepEqual(boundariesOf(card).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), [
    ["A→B", ["Bee"]],
    ["A→C", []],
    ["B→C", []],
    ["D→C", []],
  ]);
});

test("5.19 · a move from a path that is no story file is refused, naming the path", () => {
  assert.throws(
    () => proposedTreeOf({ nodes: [{ id: "reading", title: "Reading", capabilities: [1] }], moves: [{ from: at("missing.ts"), to: at("door/missing.ts") }] }, planTreeOf(CAPABILITIES, FILES)),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, not ${String(error)}`);
      assert.match(error.message, /packages\/p\/src\/missing\.ts/);
      return true;
    },
  );
});

test("5.19 · a move to a path that is already a story file is refused, naming the path", () => {
  assert.throws(
    () => proposedTreeOf({ nodes: [{ id: "reading", title: "Reading", capabilities: [1] }], moves: [{ from: at("read.ts"), to: at("write.ts") }] }, planTreeOf(CAPABILITIES, FILES)),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, not ${String(error)}`);
      assert.match(error.message, /packages\/p\/src\/write\.ts/);
      return true;
    },
  );
});

test("5.19 · two moves of two story files to one new path are refused, naming that path", () => {
  assert.throws(
    () => proposedTreeOf({ nodes: [{ id: "reading", title: "Reading", capabilities: [1] }], moves: [{ from: at("read.ts"), to: at("door/x.ts") }, { from: at("write.ts"), to: at("door/x.ts") }] }, planTreeOf(CAPABILITIES, FILES)),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, not ${String(error)}`);
      assert.match(error.message, /packages\/p\/src\/door\/x\.ts/);
      return true;
    },
  );
});

test("5.19 · a moved file's merges, named by its old path in the co-change units, count for the node owning it at its new path", () => {
  const together = { files: [at("a.ts"), at("b.ts")] };
  const card = scorecardOf({
    tree: MOVE_TREE,
    units: [...Array.from({ length: 5 }, () => together), ...Array.from({ length: 5 }, () => ({ files: [at("c.ts")] }))],
    imports: [],
    refactor: { moves: [{ from: at("b.ts"), to: at("door/b.ts") }] },
  });
  assert.deepEqual(card.readings.pairs.map(({ a, b, support, lift }) => [[a, b].sort(), support, lift]), [[["A", "B"], 5, 2]], "Alpha and Beta changed together in five of ten merges: lift 5·10/(5·5)");
});
