import assert from "node:assert/strict";
import { test } from "node:test";

import { scorecardOf } from "./scorecard.js";
import { at, edges, flat, SOURCE, source } from "./testing/tree-score-fixtures.js";
import { planTreeOf, proposedTreeOf, type ProposedNode, type Tree } from "./tree.js";
import * as treeStructure from "./tree-structure.js";
import { treeStructureOf, type Import, type TreeStructure } from "./tree-structure.js";

interface Inversion {
  readonly parent: string | null;
  readonly from: string;
  readonly to: string;
  readonly fanIn: { readonly from: number; readonly to: number };
  readonly imports: readonly { readonly from: string; readonly to: string; readonly types: readonly string[] }[];
  readonly planned: boolean | null;
  readonly reexports: readonly string[];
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
    planned: null,
    reexports: [],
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
    planned: null,
    reexports: [],
  }], "D is imported by C and two other stories, the first through two files; C by D alone");
});

const HUB = "capability_00000000000a";
const HUB_INNER = "capability_00000000000b";
const LEAF = "capability_00000000000c";
const LEAF_INNER = "capability_00000000000d";
const LEAF_DEEP = "capability_00000000000e";
const REST = "capability_00000000000f";

const LOOPED_CAPABILITIES = [
  { id: HUB, title: "1 · Hub" },
  { id: HUB_INNER, title: "2 · Hub inner", parent: HUB },
  { id: LEAF, title: "3 · Leaf" },
  { id: LEAF_INNER, title: "4 · Leaf inner", parent: LEAF },
  { id: LEAF_DEEP, title: "6 · Leaf deep", parent: LEAF_INNER },
  { id: REST, title: "5 · Rest" },
];

const LOOPED_FILES = [{ path: at("hub.ts"), capability: HUB }, { path: at("leaf.ts"), capability: LEAF }, { path: at("rest.ts"), capability: REST }];

const LOOPED = edges([["hub.ts", "leaf.ts"], ["leaf.ts", "hub.ts"], ["rest.ts", "hub.ts"]]);

const plannedPlan = (dependsOn: Readonly<Record<string, readonly string[]>>): Tree =>
  planTreeOf(LOOPED_CAPABILITIES.map((capability) => ({ ...capability, dependsOn: dependsOn[capability.id] ?? [] })), LOOPED_FILES);

test("5.20 · an inverted edge of the plan's tree is planned when its first end, or a capability nested under it at any depth, depends on its second end or one nested under it; it is not when no dependency is declared, the only one runs the other way, or it reaches the second end through a third", () => {
  const cases: readonly (readonly [string, Readonly<Record<string, readonly string[]>>, boolean])[] = [
    ["none declared", {}, false],
    ["the end itself", { [HUB]: [LEAF] }, true],
    ["nested under both ends", { [HUB_INNER]: [LEAF_DEEP] }, true],
    ["the other way", { [LEAF]: [HUB], [LEAF_INNER]: [HUB_INNER] }, false],
    ["through a third", { [HUB]: [REST], [REST]: [LEAF] }, false],
  ];
  assert.deepEqual(
    cases.map(([name, dependsOn]) => [name, treeStructureOf(plannedPlan(dependsOn), LOOPED).inversions.map(({ from, to, planned }) => [from, to, planned])]),
    cases.map(([name, , planned]) => [name, [[HUB, LEAF, planned]]]),
  );
});

test("5.20 · a proposed node stands for the capability whose id it carries and those whose numbers it names, a node nested under an end counting for that end, and the plan cannot say when either end stands for none, whatever files it holds", () => {
  const plan = plannedPlan({ [HUB]: [LEAF] });
  const hub = [at("hub.ts")];
  const leaf = [at("leaf.ts")];
  const byId = { id: LEAF, title: "Leaf", files: leaf };
  const cases: readonly (readonly [string, readonly ProposedNode[], boolean | null])[] = [
    ["first by id, second by number", [{ id: HUB, title: "Hub", files: hub }, { id: "y", title: "Y", capabilities: [3] }], true],
    ["first by number, second by id", [{ id: "x", title: "X", capabilities: [1] }, byId], true],
    ["a number that depends on nothing", [{ id: "x", title: "X", capabilities: [2], files: hub }, byId], false],
    ["nested under the first end", [{ id: "x", title: "X", capabilities: [2] }, { id: "x1", title: "X one", parent: "x", capabilities: [1] }, byId], true],
    ["groups naming none, each holding one that does", [{ id: "x", title: "X" }, { id: "x1", title: "X one", parent: "x", capabilities: [1] }, { id: "y", title: "Y" }, { id: "y1", title: "Y one", parent: "y", capabilities: [3] }], true],
    ["a group whose whole subtree stands for none", [{ id: "x", title: "X" }, { id: "x1", title: "X one", parent: "x", files: hub }, byId], null],
    ["first stands for none", [{ id: "x", title: "X", files: hub }, byId], null],
    ["second stands for none", [{ id: HUB, title: "Hub", files: hub }, { id: "y", title: "Y", files: leaf }], null],
  ];
  assert.deepEqual(
    cases.map(([name, nodes]) => [name, treeStructureOf(proposedTreeOf({ nodes: [...nodes, { id: "rest", title: "Rest", files: [at("rest.ts")] }] }, plan), LOOPED).inversions.map(({ planned }) => planned)]),
    cases.map(([name, , planned]) => [name, [planned]]),
  );
});

test("5.21 · a file of re-exports holds only imports and exports that declare nothing, with at least one export", () => {
  const files = [
    source("from.ts", ['export { a } from "./a.js";']),
    source("star.ts", ['export * from "./a.js";', 'export * as more from "./b.js";', 'export type { T } from "./t.js";']),
    source("passed.ts", ['import { a } from "./a.js";', "export { a };"]),
    source("imports-only.ts", ['import { a } from "./a.js";', 'import "./b.js";']),
    source("empty.ts", []),
    source("const.ts", ['export { a } from "./a.js";', "export const b = 1;"]),
    source("function.ts", ['export * from "./a.js";', "export function b() {}"]),
    source("type.ts", ['export * from "./a.js";', "export interface T { readonly t: number }"]),
    source("default.ts", ['export * from "./a.js";', "export default function go() {}"]),
    source("local.ts", ['export * from "./a.js";', "const b = 1;"]),
    source("call.ts", ['export * from "./a.js";', 'console.log("loaded");']),
  ];
  const read = (treeStructure as { reexportsOf?: (given: typeof files) => Set<string> }).reexportsOf?.(files);
  assert.deepEqual([...(read ?? [])].sort(), [at("from.ts"), at("passed.ts"), at("star.ts")]);
});

test("5.21 · an inverted edge whose edge back comes only from files of re-exports, nested ones included, names them in path order; one with an ordinary file among them, or with no edge straight back, names none", () => {
  const tree: Tree = {
    nodes: [{ id: "H", title: "Hub" }, { id: "P", title: "Part" }, { id: "P1", title: "Part one", parent: "P" }, { id: "R", title: "Rest" }],
    ownerOf: Object.fromEntries(([["hub.ts", "H"], ["more.ts", "H"], ["p/z.ts", "P"], ["p/plain.ts", "P"], ["p/a/index.ts", "P1"], ["rest.ts", "R"]] as const).map(([file, id]) => [at(file), id])),
    unplaced: [],
  };
  const forth = [["hub.ts", "p/z.ts"], ["rest.ts", "hub.ts"]] as const;
  const named = (pairs: readonly (readonly [string, string])[], reexports: readonly string[]) =>
    treeStructureOf(tree, edges(pairs), undefined, [{ story: "story_other", to: at("hub.ts") }], new Map(), new Set(reexports.map(at)))
      .inversions.map(({ from, to, reexports: found }) => [from, to, found]);
  assert.deepEqual(named([...forth, ["p/z.ts", "hub.ts"], ["p/a/index.ts", "more.ts"]], ["p/z.ts", "p/a/index.ts"]), [["H", "P", [at("p/a/index.ts"), at("p/z.ts")]]], "both files back are re-exports");
  assert.deepEqual(named([...forth, ["p/z.ts", "hub.ts"], ["p/plain.ts", "more.ts"]], ["p/z.ts"]), [["H", "P", []]], "an ordinary file is among them");
  assert.deepEqual(named([...forth, ["p/plain.ts", "hub.ts"]], ["hub.ts", "rest.ts"]), [["H", "P", []]], "the re-export files are on the other side");
  assert.deepEqual(named([...forth, ["p/z.ts", "rest.ts"]], ["p/z.ts", "rest.ts", "hub.ts"]), [["H", "P", []]], "Hub to Part to Rest to Hub has no edge straight from Part back to Hub");
});

const REFACTORED = flat({ H: ["hub.ts"], P: ["p/index.ts", "p/moved.ts", "p/one.ts", "p/two.ts", "p/plain.ts", "p/other.ts", "p/new.ts"], R: ["rest.ts"] });
const link = (from: string, to: string, used: readonly string[] = []): Import => ({ from: at(from), to: at(to), used, types: [] });
const namedAfter = (back: readonly Import[], exports: Readonly<Record<string, readonly string[]>>, reexports: readonly string[], refactor: NonNullable<Parameters<typeof scorecardOf>[0]["refactor"]>) =>
  scorecardOf({
    tree: REFACTORED,
    units: [],
    imports: [link("hub.ts", "p/other.ts"), link("rest.ts", "hub.ts"), ...back],
    exports: new Map(Object.entries(exports).map(([file, held]) => [at(file), held])),
    reexports: new Set(reexports.map(at)),
    outside: [{ story: "story_other", to: at("hub.ts") }],
    refactor,
  }).readings.inversions.map(({ from, to, reexports: found }) => [from, to, found]);

test("5.21 · a proposed tree's moves, splits and retargets keep a file of re-exports one unless a split moves any name into it from an ordinary file or a retarget brings it one it did not already export from one", () => {
  assert.deepEqual(namedAfter([link("p/old.ts", "hub.ts")], {}, ["p/old.ts"], { moves: [{ from: at("p/old.ts"), to: at("p/moved.ts") }] }), [["H", "P", [at("p/moved.ts")]]], "moved");
  assert.deepEqual(
    namedAfter([link("p/index.ts", "hub.ts")], { "p/index.ts": ["alpha", "beta"] }, ["p/index.ts"], { splits: [{ file: at("p/index.ts"), into: { [at("p/one.ts")]: ["alpha"], [at("p/two.ts")]: ["beta"] } }] }),
    [["H", "P", [at("p/one.ts"), at("p/two.ts")]]],
    "both parts of a split re-export file",
  );
  assert.deepEqual(
    namedAfter([link("p/plain.ts", "hub.ts"), link("p/index.ts", "hub.ts")], { "p/plain.ts": ["gamma"] }, ["p/index.ts"], { splits: [{ file: at("p/plain.ts"), into: { [at("p/index.ts")]: ["gamma"] } }] }),
    [["H", "P", []]],
    "an ordinary file split into a re-export file",
  );
  assert.deepEqual(
    namedAfter([link("p/index.ts", "hub.ts"), link("rest.ts", "p/plain.ts", ["gamma"])], { "p/plain.ts": ["gamma"] }, ["p/index.ts"], { retargets: [{ file: at("rest.ts"), from: at("p/plain.ts"), to: at("p/index.ts") }] }),
    [["H", "P", []]],
    "a name retargeted from an ordinary file",
  );
  assert.deepEqual(
    namedAfter([link("p/index.ts", "hub.ts"), link("rest.ts", "p/two.ts", ["beta"])], { "p/two.ts": ["beta"] }, ["p/index.ts", "p/two.ts"], { retargets: [{ file: at("rest.ts"), from: at("p/two.ts"), to: at("p/index.ts") }] }),
    [["H", "P", [at("p/index.ts")]]],
    "a name retargeted from another re-export file",
  );
  assert.deepEqual(
    namedAfter([link("p/plain.ts", "hub.ts"), link("p/index.ts", "p/plain.ts", ["gamma"])], { "p/plain.ts": ["gamma"], "p/index.ts": ["gamma"] }, ["p/index.ts"], { splits: [{ file: at("p/plain.ts"), into: { [at("p/index.ts")]: ["gamma"] } }] }),
    [["H", "P", []]],
    "an ordinary file split into the re-export file that already exports the name",
  );
  assert.deepEqual(
    namedAfter([link("p/index.ts", "hub.ts"), link("rest.ts", "p/plain.ts", ["gamma"])], { "p/plain.ts": ["gamma"], "p/index.ts": ["gamma"] }, ["p/index.ts"], { retargets: [{ file: at("rest.ts"), from: at("p/plain.ts"), to: at("p/index.ts") }] }),
    [["H", "P", [at("p/index.ts")]]],
    "a name retargeted to a re-export file that already exports it",
  );
});

test("5.21 · a proposed tree's new file first given names from an ordinary file does not become a file of re-exports when a later split or retarget brings it names from one", () => {
  const ordinaryFirst = { file: at("p/plain.ts"), into: { [at("p/new.ts")]: ["gamma"] } };
  assert.deepEqual(
    namedAfter([link("p/plain.ts", "hub.ts"), link("p/index.ts", "hub.ts")], { "p/plain.ts": ["gamma"], "p/index.ts": ["alpha"] }, ["p/index.ts"], { splits: [ordinaryFirst, { file: at("p/index.ts"), into: { [at("p/new.ts")]: ["alpha"] } }] }),
    [["H", "P", []]],
    "a new file given an ordinary file's name, then a re-export file's by a split",
  );
  assert.deepEqual(
    namedAfter([link("p/plain.ts", "hub.ts"), link("rest.ts", "p/two.ts", ["beta"])], { "p/plain.ts": ["gamma"], "p/two.ts": ["beta"] }, ["p/two.ts"], { splits: [ordinaryFirst], retargets: [{ file: at("rest.ts"), from: at("p/two.ts"), to: at("p/new.ts") }] }),
    [["H", "P", []]],
    "a new file given an ordinary file's name, then a re-export file's by a retarget",
  );
});
