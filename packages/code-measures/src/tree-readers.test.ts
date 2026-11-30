// Capability 2 · Measure records paired with their readers
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import type { SourceText } from "./index.js";
import { measureReadersOf } from "./pair.js";
import { scorecardOf, type Scorecard } from "./scorecard.js";
import { planTreeOf, proposedTreeOf } from "./tree.js";
import { exportsOf, importsOf } from "./tree-structure.js";

const CODE_MEASURES = "story_ed509b2d94fc";
const REPOSITORY = path.resolve(import.meta.dirname, "../../..");

const TREE_MEASURES = {
  siblingLoops: "measure_95b08bc74a9e",
  invertedEdges: "measure_6988ced57cee",
  entryShare: "measure_048f67f6e8f6",
  meanMeetDepth: "measure_70e1595e839b",
  technicalNames: "measure_a216d14fe632",
  unplacedFiles: "measure_3445136672c9",
  coChangeInside: "measure_024ca17b9ba2",
  entryLineShare: "measure_b28c95d60a90",
} as const;

const TREE_IDS = new Set<string>(Object.values(TREE_MEASURES));
const RETIRED = ["measure_3d6922f6a75e", "measure_382535f300e6"] as const;

const SOURCE = "packages/p/src";
const at = (file: string) => `${SOURCE}/${file}`;
const source = (file: string, lines: readonly string[]): SourceText => ({ path: at(file), text: `${lines.join("\n")}\n` });

const FILES = [
  source("sh/index.ts", ["export const bit = 1;", "export const b2 = 2;", "export const b3 = 3;", "export const b4 = 4;", "export const b5 = 5;"]),
  source("p1/index.ts", ['import { two } from "../p2/two.js";', "export const front = two;"]),
  source("p1/more.ts", ['import { bit } from "../sh/index.js";', "export const m1 = bit;", "export const m2 = 2;", "export const m3 = 3;", "export const m4 = 4;"]),
  source("p2/two.ts", ['import { m1 } from "../p1/more.js";', "export const two = m1;"]),
];
const LOOSE = ["loose/a.ts", "loose/b.ts", "loose/c.ts"].map(at);

const TREE = proposedTreeOf({
  nodes: [
    { id: "SH", title: "1 · Shared bits", files: [at("sh/index.ts")] },
    { id: "U", title: "Utils" },
    { id: "P", title: "2 · Pages" },
    { id: "P1", title: "First page", parent: "P", files: [at("p1/index.ts"), at("p1/more.ts")] },
    { id: "P2", title: "Second page", parent: "P", files: [at("p2/two.ts")] },
  ],
}, planTreeOf([], [...FILES.map(({ path: file }) => ({ path: file })), ...LOOSE.map((file) => ({ path: file }))]));

const UNITS = [
  ...Array.from({ length: 3 }, () => ({ files: [at("p1/index.ts"), at("p2/two.ts")] })),
  { files: [at("p1/more.ts"), at("sh/index.ts")] },
];

const LINES = new Map([[at("sh/index.ts"), 3], [at("p1/index.ts"), 12], [at("p1/more.ts"), 340], [at("p2/two.ts"), 58]]);

const SHAPED: Scorecard = scorecardOf({ tree: TREE, units: UNITS, imports: importsOf(FILES), exports: exportsOf(FILES), lines: LINES, outside: [{ story: "story_other", to: at("p2/two.ts") }] });
const UNWIRED: Scorecard = scorecardOf({ tree: TREE, units: UNITS, imports: [] });

interface CarriedTreeReader {
  readonly package: string;
  readonly story: string | undefined;
  readonly measure: string;
  readonly version: number;
  readonly read?: unknown;
  readonly sample?: unknown;
  readonly tree?: (card: Scorecard) => number | null;
}

async function treeReaders(): Promise<CarriedTreeReader[]> {
  const readers = (await measureReadersOf(REPOSITORY)) as unknown as CarriedTreeReader[];
  return readers.filter(({ package: pkg, measure }) => pkg === "packages/code-measures" && (TREE_IDS.has(measure) || (RETIRED as readonly string[]).includes(measure)));
}

test("2.6 · code measures' package declares one reader at version 1 on its story for each of the eight tree measures, each with a tree read and no plain read or sample, and measureReadersOf carries the tree read, and no package declares a reader for Split candidates or Tree TurboMQ", async () => {
  const declared = await treeReaders();
  const retired = ((await measureReadersOf(REPOSITORY)) as unknown as CarriedTreeReader[]).filter(({ measure }) => (RETIRED as readonly string[]).includes(measure));
  assert.deepEqual(retired.map(({ package: pkg, measure }) => [pkg, measure]), [], "Split candidates and Tree TurboMQ were retired with their readings");
  assert.equal(TREE_IDS.size, 8);
  assert.deepEqual(
    declared.map(({ story, measure, version, read, sample, tree }) => ({ story, measure, version, read: typeof read, sample: typeof sample, tree: typeof tree })).sort((a, b) => a.measure.localeCompare(b.measure)),
    [...TREE_IDS].sort().map((measure) => ({ story: CODE_MEASURES, measure, version: 1, read: "undefined", sample: "undefined", tree: "function" })),
  );
});

test("2.6 · each tree reader, through measureReadersOf, reads its one value from a story's scorecard: loops, inverted edges, technical names and unplaced files by count, the entry share, the import-weighted mean meet depth, the grouping's co-change inside share, and entry lines over entry plus behind lines; none for the entry share and meet depth with no import and for the entry line share with no code line", async () => {
  const readers = await treeReaders();
  const read = (card: Scorecard) => Object.fromEntries(readers.map((reader) => [reader.measure, reader.tree?.(card)]));

  assert.deepEqual(read(SHAPED), {
    [TREE_MEASURES.siblingLoops]: 1,
    [TREE_MEASURES.invertedEdges]: 1,
    [TREE_MEASURES.entryShare]: 1 / 3,
    [TREE_MEASURES.meanMeetDepth]: 2 / 3,
    [TREE_MEASURES.technicalNames]: 2,
    [TREE_MEASURES.unplacedFiles]: 3,
    [TREE_MEASURES.coChangeInside]: 3 / 4,
    [TREE_MEASURES.entryLineShare]: 15 / 413,
  }, "First and Second page loop under Pages, Second page's edge inverted by the other story's importer; one of three sibling imports lands on an entry; one import meets at depth 0 and two at depth 1; Shared bits and Utils are technical; three loose files; Pages holds 3 of 4 co-changes; entry lines 3 + 12 against 340 + 58 behind");

  assert.deepEqual(read(UNWIRED), {
    [TREE_MEASURES.siblingLoops]: 0,
    [TREE_MEASURES.invertedEdges]: 0,
    [TREE_MEASURES.entryShare]: null,
    [TREE_MEASURES.meanMeetDepth]: null,
    [TREE_MEASURES.technicalNames]: 2,
    [TREE_MEASURES.unplacedFiles]: 3,
    [TREE_MEASURES.coChangeInside]: 3 / 4,
    [TREE_MEASURES.entryLineShare]: null,
  }, "no import and no code line: the entry share, the meet depth and the entry line share read none, never zero; the counts read 0");
});
