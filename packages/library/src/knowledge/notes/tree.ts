import { couldBeId, inProject, type RecordType, type SchemaRecord } from "../../records/index.js";
import { VerbRefusal } from "../../verbs/verb.js";
import { RANK_LIMIT, type Findable, type Knowledge, type NarrowingDecision } from "./knowledge.js";
import { rankedSearch } from "./ranked.js";

const STOP_WORDS: ReadonlySet<string> = new Set("the a an and or of to in on for is are be by with at as it its this that what which who how when why does do did can may must from into not no any all one".split(" "));
const RECORD_ID = /^[a-z][a-z.]*_[0-9a-f]{12}$/;
const EVERY_RANKED = Number.MAX_SAFE_INTEGER;
const UNPLACED = "";
const STORY_ITSELF = "";

export interface TreeLibrary extends Pick<Knowledge, "rankAll"> {
  readonly name: string;
  get(id: string): Promise<SchemaRecord | null>;
  list<K extends RecordType>(kind: K): Promise<SchemaRecord<K>[]>;
}

export interface TreeHit {
  readonly note: Findable;
  readonly score?: number;
  readonly narrowedBy?: readonly NarrowingDecision[];
  readonly hits: number;
  readonly story?: string;
  readonly capability?: string;
  readonly alsoOn?: readonly TreeNode[];
}

interface Place {
  readonly story: string;
  readonly capability?: string;
}

export interface TreeCounts {
  readonly shown: number;
  readonly hits: number;
  readonly more: number;
}

export interface TreeNode {
  readonly id: string;
  readonly title: string;
}

export interface TreeBranch extends TreeCounts {
  readonly capability?: TreeNode;
  readonly records: readonly TreeHit[];
}

export interface TreeStory extends TreeCounts {
  readonly story: TreeNode;
  readonly branches: readonly TreeBranch[];
}

export interface TreeSearch {
  readonly by: "meaning" | "words";
  readonly why?: string;
  readonly shown: readonly TreeHit[];
  readonly order: readonly (TreeStory | TreeBranch)[];
}

export interface TreeOptions {
  readonly limit?: number;
  readonly history?: boolean;
  readonly kinds?: readonly string[];
  readonly under?: string;
}

export function wordsOf(query: string): string[] {
  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return [...new Set(words.filter((word) => word.length >= 3 && !STOP_WORDS.has(word)))];
}

function textOf(note: Findable): string {
  return Object.values(note.fields as Record<string, unknown>)
    .filter((value): value is string => typeof value === "string" && !RECORD_ID.test(value))
    .join("\n");
}

function countIn(text: string, patterns: readonly RegExp[]): { hits: number; held: number } {
  const lower = text.toLowerCase();
  let hits = 0;
  let held = 0;
  for (const pattern of patterns) {
    const found = lower.match(pattern)?.length ?? 0;
    hits += found;
    if (found > 0) held += 1;
  }
  return { hits, held };
}

function titleOf(record: SchemaRecord<"story" | "capability">): string {
  return (record.fields as { title: string }).title;
}

export async function treeSearch(library: TreeLibrary, query: string, options: TreeOptions): Promise<TreeSearch> {
  const [storyList, capabilityList] = await Promise.all([library.list("story"), library.list("capability")]);
  const stories = new Map(storyList.map((story) => [story.id, story]));
  const capabilities = new Map(capabilityList.map((capability) => [capability.id, capability]));
  const { under } = options;
  if (under !== undefined && !stories.has(under) && !capabilities.has(under)) {
    const live = couldBeId(under) ? await library.get(under) : null;
    throw new VerbRefusal(`under takes a story or capability id; ${under} is neither${live === null ? inProject(library.name) : ""}`, { misuse: true });
  }
  const ranked = await rankedSearch(library, query, { limit: EVERY_RANKED, ...(options.history === undefined ? {} : { history: options.history }), ...(options.kinds === undefined ? {} : { kinds: options.kinds }) });

  const onCapability = (id: string): Place[] => {
    const story = capabilities.get(id)?.fields.story;
    return story !== undefined && stories.has(story) ? [{ story, capability: id }] : [];
  };
  const placement = (note: Findable): Place[] => {
    if (note.type === "story") return [{ story: note.id }];
    if (note.type === "capability") return onCapability(note.id);
    if (note.type === "contract") return note.fields.capability === undefined ? [] : onCapability(note.fields.capability);
    if (note.type !== "decision") return [];
    return [...new Set(note.fields.frontCoverOf)].flatMap((covered) => {
      if (capabilities.has(covered)) return onCapability(covered);
      return stories.has(covered) ? [{ story: covered }] : [];
    });
  };
  const nodeOf = (record: SchemaRecord<"story" | "capability">): TreeNode => ({ id: record.id, title: titleOf(record) });
  const nodeAt = ({ story, capability }: Place): TreeNode => nodeOf(capability === undefined ? stories.get(story)! : capabilities.get(capability)!);

  const scoped = ranked.hits.flatMap((hit) => {
    const places = placement(hit.note);
    const at = places.find((place) => under === undefined || place.story === under || place.capability === under);
    if (at === undefined && under !== undefined) return [];
    const others = places.filter((place) => place !== at);
    return [{ ...hit, ...at, ...(others.length === 0 ? {} : { alsoOn: others.map(nodeAt) }) }];
  });

  const words = wordsOf(query);
  const need = Math.min(2, words.length);
  const counted = new Map<string, { hits: number; held: number }>();
  const patterns = words.map((word) => new RegExp(`\\b${word}\\b`, "g"));
  for (const hit of scoped) counted.set(hit.note.id, countIn(textOf(hit.note), patterns));
  const hitsOf = (id: string): number => counted.get(id)?.hits ?? 0;

  const shown: TreeHit[] = scoped.slice(0, options.limit ?? RANK_LIMIT).map((hit) => ({ ...hit, hits: hitsOf(hit.note.id) }));
  const shownIds = new Set(shown.map((hit) => hit.note.id));
  const moreIn = (belongs: (hit: (typeof scoped)[number]) => boolean): number =>
    need === 0 ? 0 : scoped.filter((hit) => belongs(hit) && !shownIds.has(hit.note.id) && (counted.get(hit.note.id)?.held ?? 0) >= need).length;
  const countsOf = (records: readonly TreeHit[], belongs: (hit: (typeof scoped)[number]) => boolean): TreeCounts => ({
    shown: records.length,
    hits: records.reduce((sum, hit) => sum + hit.hits, 0),
    more: moreIn(belongs),
  });

  const byStory = new Map<string, TreeHit[]>();
  const unplacedRecords: TreeHit[] = [];
  for (const hit of shown) {
    if (hit.story === undefined) unplacedRecords.push(hit);
    else byStory.set(hit.story, [...(byStory.get(hit.story) ?? []), hit]);
  }

  const storyTrees = new Map<string, TreeStory>();
  for (const [id, records] of byStory) {
    const inBranches = new Map<string, TreeHit[]>();
    for (const hit of records) inBranches.set(hit.capability ?? STORY_ITSELF, [...(inBranches.get(hit.capability ?? STORY_ITSELF) ?? []), hit]);
    const treeBranches = [...inBranches].map(([capability, branchRecords]): TreeBranch => ({
      ...(capability === STORY_ITSELF ? {} : { capability: nodeOf(capabilities.get(capability)!) }),
      records: branchRecords,
      ...countsOf(branchRecords, (hit) => hit.story === id && (hit.capability ?? STORY_ITSELF) === capability),
    }));
    storyTrees.set(id, { story: nodeOf(stories.get(id)!), branches: treeBranches, ...countsOf(records, (hit) => hit.story === id) });
  }
  const unplaced: TreeBranch | undefined = unplacedRecords.length === 0 ? undefined : { records: unplacedRecords, ...countsOf(unplacedRecords, (hit) => hit.story === undefined) };

  const order: (TreeStory | TreeBranch)[] = [];
  const seen = new Set<string>();
  for (const hit of shown) {
    const key = hit.story ?? UNPLACED;
    if (seen.has(key)) continue;
    seen.add(key);
    order.push(hit.story === undefined ? unplaced! : storyTrees.get(hit.story)!);
  }

  return { by: ranked.by, ...(ranked.why === undefined ? {} : { why: ranked.why }), shown, order };
}

const said = ({ shown, hits, more }: TreeCounts): string => `${shown} shown, ${hits} hits, +${more} more`;
const alsoSaid = ({ alsoOn }: TreeHit): string => (alsoOn === undefined ? "" : `  also on ${alsoOn.map(({ title, id }) => `${title} ${id}`).join(", ")}`);

export function treeLines(tree: TreeSearch, form: "drawn" | "free", recordLine: (hit: TreeHit) => string): string[] {
  const lines: string[] = [];
  const records = (branch: TreeBranch, indent: string): void => {
    for (const hit of branch.records) lines.push(`${indent}${recordLine(hit)}  hits ${hit.hits}${alsoSaid(hit)}`);
  };
  for (const entry of tree.order) {
    if (!("story" in entry)) {
      lines.push(form === "drawn" ? `on no story or capability  (${said(entry)})` : `on no story or capability (${said(entry)})`);
      records(entry, form === "drawn" ? "      " : "");
      continue;
    }
    const { story } = entry;
    if (form === "drawn") lines.push(`${story.title}  ${story.id}  (${said(entry)})`);
    for (const branch of entry.branches) {
      if (form === "drawn") {
        lines.push(branch.capability === undefined ? `  on the story itself  (${said(branch)})` : `  ${branch.capability.title}  ${branch.capability.id}  (${said(branch)})`);
      } else if (branch.capability === undefined) {
        lines.push(`${story.title} ${story.id}, on the story itself (story: ${said(entry)}; on the story itself: ${said(branch)})`);
      } else {
        lines.push(`${story.title} ${story.id} > ${branch.capability.title} ${branch.capability.id} (story: ${said(entry)}; capability: ${said(branch)})`);
      }
      records(branch, form === "drawn" ? "      " : "");
    }
  }
  return lines;
}
