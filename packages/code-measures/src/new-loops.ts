import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { packageFolders, packageOf } from "@storytree/map/package-of";

import { blobs } from "./read.js";
import { plannedTreeOf } from "./scorecard.js";
import { importsOf, siblingEdgesIn, treeStructureOf, type Import, type SiblingEdge } from "./tree-structure.js";
import type { Tree } from "./tree.js";

export interface StorySide {
  readonly tree: Tree;
  readonly imports: readonly Import[];
}

export type CutEdge = Omit<SiblingEdge, "parent">;

export interface NewLoop {
  readonly members: readonly string[];
  readonly parent: string | null;
  readonly cut: readonly CutEdge[];
}

interface Named {
  readonly id: string;
  readonly title: string;
}

export interface NewLoopsReading {
  readonly read: readonly Named[];
  readonly loops: readonly (NewLoop & { readonly story: Named; readonly titles: Readonly<Record<string, string>> })[];
}

type Plan = Parameters<typeof plannedTreeOf>[0]["plan"];
type PlanStory = Plan["stories"][number];

interface Touched {
  readonly was: PlanStory | undefined;
  readonly now: PlanStory;
}

const run = promisify(execFile);
const SURVEYED = /(?:\.(?:[cm]?[jt]sx?|py)|(?:^|\/)(?:capability\.json|package\.json|survey-coverage\.json|pyproject\.toml))$/;
const NO_SIDE: StorySide = { tree: { nodes: [], ownerOf: {}, unplaced: [] }, imports: [] };

const edgeKey = ({ from, to }: CutEdge): string => `${from}\u0000${to}`;

function cutOf(loop: readonly SiblingEdge[], standing: ReadonlySet<string>): CutEdge[] {
  const added = loop.filter((edge) => !standing.has(edgeKey(edge)));
  const unrecorded = (edges: readonly SiblingEdge[]) => edges.filter(({ planned }) => planned !== true);
  const chosen = [unrecorded(added), unrecorded(loop.filter((edge) => standing.has(edgeKey(edge))))].find((edges) => edges.length > 0) ?? added;
  return chosen.map(({ from, to, planned, imports }) => ({ from, to, planned, imports }));
}

export function newLoopsOf(before: StorySide, after: StorySide): NewLoop[] {
  const were = treeStructureOf(before.tree, before.imports).cycles;
  const standing = new Set(siblingEdgesIn(before.tree, before.imports).map(edgeKey));
  const edges = siblingEdgesIn(after.tree, after.imports);
  return treeStructureOf(after.tree, after.imports).cycles
    .filter(({ members }) => !were.some((was) => members.every((member) => was.members.includes(member))))
    .map(({ members, parent }) => ({ members, parent, cut: cutOf(edges.filter(({ from, to }) => members.includes(from) && members.includes(to)), standing) }));
}

async function git(folder: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<string[]> {
  const { stdout } = await run("git", [...args], { cwd: folder, encoding: "utf8", maxBuffer: 1 << 30, windowsHide: true, ...(env === undefined ? {} : { env }) });
  return stdout.split("\0").filter(Boolean);
}

const foldersOf = (story: PlanStory): string[] => [...packageFolders(story), ...(packageOf(story) === "app" ? ["apps/desktop"] : [])];

const capabilityTreeOf = (story: PlanStory | undefined): string => JSON.stringify((story?.capabilities ?? [])
  .map(({ id, title, parent, dependsOn }) => [id, title, parent ?? null, [...dependsOn].sort()] as const)
  .sort(([a], [b]) => a.localeCompare(b)));

async function touchedStories(folder: string, base: string, before: Plan, after: Plan): Promise<Touched[]> {
  const changed = (await Promise.all([
    git(folder, ["diff", "--name-only", "--no-renames", "-z", base]),
    git(folder, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ])).flat();
  return after.stories.filter((story) => story.mapped === undefined).flatMap((now) => {
    const was = before.stories.find(({ id }) => id === now.id);
    const folders = [...foldersOf(now), ...(was === undefined ? [] : foldersOf(was))];
    const edited = changed.some((file) => folders.some((one) => file.startsWith(`${one}/`)));
    return edited || capabilityTreeOf(was) !== capabilityTreeOf(now) ? [{ was, now }] : [];
  });
}

async function writeBase(folder: string, base: string, folders: readonly string[], into: string): Promise<void> {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  await git(into, ["init", "-q"], own);
  if (folders.length === 0) return;
  const files = (await git(folder, ["ls-tree", "-r", "-z", "--full-tree", base, "--", ...folders])).flatMap((entry) => {
    const tab = entry.indexOf("\t");
    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    const file = entry.slice(tab + 1);
    return type === "blob" && mode !== "120000" && SURVEYED.test(file) ? [{ oid: oid!, file }] : [];
  });
  const texts = await blobs(folder, [...new Set(files.map(({ oid }) => oid))]);
  await Promise.all(files.map(async ({ oid, file }) => {
    const full = path.resolve(into, file);
    if (!full.startsWith(path.resolve(into) + path.sep)) throw new Error(`The base commit's file ${file} is outside its repository.`);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, texts.get(oid) ?? "");
  }));
}

async function sidesAt(folder: string, plan: Plan): Promise<Map<string, StorySide>> {
  const { codeSurveyReader } = await import("@storytree/map/code-survey");
  const survey = await codeSurveyReader({ checkout: "current" }).read(folder, plan);
  return new Map(await Promise.all(plan.stories.map(async (story) => {
    const { planned } = plannedTreeOf({ folder, plan, survey, units: [] }, story);
    const files = await Promise.all([...Object.keys(planned.ownerOf), ...planned.unplaced].map(async (file) => ({ path: file, text: await readFile(path.join(folder, file), "utf8").catch(() => "") })));
    return [story.id, { tree: planned, imports: importsOf(files) }] as const;
  })));
}

export async function newLoopsAt({ folder, base, before, after }: { readonly folder: string; readonly base: string; readonly before: Plan; readonly after: Plan }): Promise<NewLoopsReading> {
  const touched = await touchedStories(folder, base, before, after);
  if (touched.length === 0) return { read: [], loops: [] };
  const were = touched.flatMap(({ was }) => (was === undefined ? [] : [was]));
  const held = await mkdtemp(path.join(tmpdir(), "new-loops-base-"));
  try {
    await writeBase(folder, base, were.flatMap(foldersOf), held);
    const [then, now] = await Promise.all([
      sidesAt(held, { ...before, stories: were }),
      sidesAt(folder, { ...after, stories: touched.map((one) => one.now) }),
    ]);
    const loops = touched.flatMap(({ now: { id, title, capabilities } }) => newLoopsOf(then.get(id) ?? NO_SIDE, now.get(id)!)
      .map((loop) => ({ ...loop, story: { id, title }, titles: Object.fromEntries(capabilities.map((one) => [one.id, one.title])) })));
    return { read: touched.map(({ now: { id, title } }) => ({ id, title })), loops };
  } finally {
    await rm(held, { recursive: true, force: true, maxRetries: 5 });
  }
}
