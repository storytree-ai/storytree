import { posix } from "node:path";

import { contractHealth } from "@storytree/contract-health";
import type { Library } from "@storytree/library";
import { isCodeFile, packagesOf, placeFiles } from "@storytree/map/code-survey";

import type { planChanges } from "./review-git.js";
import { diffSections, ORDINARY, reachOfFile } from "./review-reach.js";
import { diffFiles } from "./review-returns.js";
import type { Brief } from "./review-types.js";

const ENTRY = String.raw`\d+\.\d+(?:[–-]\d+\.\d+)?`;
const JOIN = String.raw`(?:\s*[,/]\s*|\s+and\s+| · )`;
const PREFIXED = new RegExp(String.raw`(?<![\w-])([a-z0-9-]+) (${ENTRY}(?:${JOIN}${ENTRY})*)(?!\.?\d)`, "g");
const ENDS = /(?<!\d)(\d+\.\d+)(?:[–-](\d+\.\d+))?/g;
const FILE_HEADER = /^(?:---|\+\+\+) (?:[ab]\/|\/dev\/null)/;

type Stories = Awaited<ReturnType<Library["projectTree"]>>["stories"];
type Entry = { first: string; last: string };

function changedLines(diff: string, stories: Stories, packages: ReadonlySet<string>) {
  return [...diffSections(diff)].flatMap(([file, section]) => {
    const holders = holdersOf(file, stories);
    return section.split("\n")
      .filter((line) => /^[+-]/.test(line) && !FILE_HEADER.test(line))
      .map((line) => {
        const text = line.slice(1);
        const prefixed: { name: string; entries: Entry[] }[] = [];
        const bare = text.replace(PREFIXED, (whole, name: string, numbers: string) => {
          if (!packages.has(name)) return whole;
          prefixed.push({ name, entries: [...numbers.matchAll(ENDS)].map(([, first, last]) => ({ first: first!, last: last ?? first! })) });
          return name;
        });
        return { holders, text, bare, prefixed };
      });
  });
}

function holdersOf(file: string, stories: Stories): ReadonlySet<string> {
  const depths = stories.map((story) => ({ id: story.id, depth: Math.max(-1, ...foldersOf(story).filter((folder) => file.startsWith(folder)).map((folder) => folder.length)) }));
  const deepest = Math.max(0, ...depths.map(({ depth }) => depth));
  return new Set(depths.filter(({ depth }) => depth === deepest).map(({ id }) => id));
}

function foldersOf(story: Stories[number]): string[] {
  if (story.mapped !== undefined) return story.mapped.folders.map((folder) => posix.join(folder, "/").replace(/^\.\/$/, ""));
  if (story.plugin !== undefined) return [`plugins/${story.plugin}/`, `factory/plugins/${story.plugin}/`];
  return packagesOf(story).flatMap((name) => [`packages/${name}/`, ...(name === "app" ? ["apps/desktop/"] : [])]);
}

function covers({ first, last }: Entry, number: string): boolean {
  if (number === first || number === last) return true;
  const [capability, at] = number.split(".");
  const [from, start] = first.split(".");
  const [to, end] = last.split(".");
  return from === capability && to === capability && Number(start) < Number(at) && Number(at) < Number(end);
}

export function numberNamed(number: string): RegExp {
  return new RegExp(`(?<![\\d.])${number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\.?\\d)`);
}

export function touchedContracts(diffs: readonly string[], contracts: Brief["contracts"], stories: Stories, edits: ReturnType<typeof planChanges>, planned: ReadonlyMap<string, string>): string[] {
  const homes = new Map(stories.flatMap((story) => story.capabilities.map(({ id }) => [id, story] as const)));
  const packages = new Set(stories.flatMap((story) => packagesOf(story)));
  const lines = diffs.flatMap((diff) => changedLines(diff, stories, packages));
  return contracts.filter((contract) => {
    if (contract.pending || planned.has(contract.id) || edits.some(({ plugin, titles }) => plugin === contract.plugin && titles.includes(contract.title))) return true;
    const story = homes.get(contract.capability ?? "");
    const own = (holders: ReadonlySet<string>) => story === undefined || holders.has(story.id);
    const number = /^(\d+\.\d+) · /.exec(contract.title)?.[1];
    if (number === undefined) return lines.some(({ holders, text }) => own(holders) && (text.includes(contract.title) || text.includes(contract.id)));
    const named = numberNamed(number);
    if (story === undefined) return lines.some(({ text }) => named.test(text));
    return lines.some(({ holders, bare, prefixed }) => (own(holders) && named.test(bare)) || prefixed.some(({ name, entries }) => packagesOf(story).includes(name) && entries.some((entry) => covers(entry, number))));
  }).map(({ id }) => id);
}

export interface ReadDiff {
  readonly diff: string;
  readonly root: string | undefined;
}

export async function diffCrossesNoCapability(library: Library, diffs: readonly ReadDiff[]): Promise<boolean> {
  if (diffs.some(({ root }) => root === undefined || root === "")) return false;
  const tree = await contractHealth(library).projectTree();
  let changed = false;
  for (const { diff, root } of diffs) {
    const files = diffFiles(diff);
    if (files.length === 0) continue;
    changed = true;
    const places = await placeFiles(root!, files, tree);
    if (places.some((place) => place.capability !== undefined)) return false;
  }
  return changed;
}

export async function touchedCapabilities(library: Library, diffs: readonly ReadDiff[], named: ReadonlyMap<string, string>): Promise<Map<string, number>> {
  const { isTestCode } = await import("@storytree/session-management");
  const touched = new Map<string, number>();
  const reach = (id: string, level: number) => touched.set(id, Math.max(level, touched.get(id) ?? level));
  const tree = await contractHealth(library).projectTree();
  for (const { diff, root } of diffs) {
    const files = diffFiles(diff).filter((file) => isCodeFile(file) && !isTestCode(file));
    if (files.length === 0) continue;
    if (root === undefined || root === "") {
      for (const id of named.keys()) reach(id, ORDINARY);
      continue;
    }
    const sections = diffSections(diff);
    for (const place of await placeFiles(root, files, tree)) {
      const level = reachOfFile(root, place.file, sections.get(place.file));
      if (place.capability !== undefined) {
        if (named.has(place.capability)) reach(place.capability, level);
      } else if (place.story !== undefined) {
        for (const [id, story] of named) if (story === place.story.id) reach(id, level);
      }
    }
  }
  return touched;
}
