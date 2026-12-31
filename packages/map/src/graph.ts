import type { SurveyedTest } from "@storytree/library";

import { packageOf, packagesOf } from "./code-survey/code-survey.js";
import { packageFolder } from "./code-survey/package-of.js";
import type { ProjectSurvey } from "./code-survey/read-survey.js";
import type { AnnotatedTree, NodeHealth } from "./code-survey/plan-health.js";

export type SnapshotOrigin = "base" | "target" | "both";
export type ChangeLabel = "added" | "modified" | "deleted" | "renamed-from" | "renamed-to" | "untracked";
export type NodeKind = "story" | "capability" | "contract" | "file" | "test";
export type MapHealth = "healthy" | "failing" | "untested";
export interface MapNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly title: string;
  readonly health: MapHealth | "mapped";
  readonly loop?: readonly string[];
  readonly story: string;
  readonly number?: string;
  readonly path?: string;
  readonly testTitles?: SurveyedTest["titles"];
  readonly elsewhere?: readonly { readonly path: string; readonly title: string; readonly prefix: string }[];
  readonly snapshot?: SnapshotOrigin;
  readonly changes?: readonly ChangeLabel[];
  readonly unresolved?: string;
  readonly onEdge?: { readonly id: string; readonly from: string; readonly to: string; readonly fromTitle: string; readonly toTitle: string };
}
export interface MapEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "belongs-to" | "depends-on" | "implements" | "imports" | "on-edge" | "tests";
  readonly provenance: "declared" | "inferred";
  readonly snapshot?: SnapshotOrigin;
}
export interface ProjectGraph {
  readonly nodes: readonly MapNode[];
  readonly edges: readonly MapEdge[];
  readonly healthSource: "verified" | "reported";
}

export function normalizePath(value: string): string {
  const parts: string[] = [];
  for (const part of value.replaceAll("\\", "/").split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function healthOf(health: NodeHealth | undefined, source: "verified" | "reported"): MapHealth {
  const state = health?.[source].state;
  return state === "passing" ? "healthy" : state === "failing" ? "failing" : "untested";
}

export function elsewhereSaid(test: NonNullable<MapNode["elsewhere"]>[number]): string {
  return `not credited: test ${JSON.stringify(test.title)} in ${test.path} sits in another story's package, which credits its own story's contracts (ADR-0649): move it to this story's package or prefix its title with ${test.prefix}`;
}

type Sink = {
  readonly nodes: Map<string, MapNode>;
  readonly edges: Map<string, MapEdge>;
  readonly add: (node: MapNode) => void;
  readonly edge: (from: string, to: string, kind: MapEdge["kind"], provenance: MapEdge["provenance"]) => void;
};

type Promises = ReadonlyMap<string, AnnotatedTree["stories"][number]["capabilities"][number]["contracts"][number]>;

function newSink(): Sink {
  const nodes = new Map<string, MapNode>();
  const edges = new Map<string, MapEdge>();
  const add = (node: MapNode): void => { nodes.set(node.id, node); };
  const edge = (from: string, to: string, kind: MapEdge["kind"], provenance: MapEdge["provenance"]): void => {
    const value = { from, to, kind, provenance };
    edges.set(JSON.stringify(value), value);
  };
  return { nodes, edges, add, edge };
}

function promisesByPackageOf(tree: AnnotatedTree): Map<string, Promises> {
  return new Map(tree.stories.filter(story => story.mapped === undefined).flatMap(story => {
    const promises = new Map(story.capabilities.flatMap(cap => cap.contracts.flatMap(contract => {
      const number = /^\s*(\d+\.\d+)\b/.exec(contract.title)?.[1];
      return number === undefined ? [] : [[number, contract] as const];
    })));
    return packagesOf(story).map(name => [name, promises] as const);
  }));
}

function planCapabilities(story: AnnotatedTree["stories"][number], sink: Sink, healthSource: "verified" | "reported"): void {
  for (const cap of story.capabilities) {
    const number = /^\s*(\d+)\s*·/.exec(cap.title)?.[1];
    sink.add({ id: cap.id, kind: "capability", title: cap.title, story: story.id, health: healthOf(cap.health, healthSource), ...(number === undefined ? {} : { number }) });
    sink.edge(cap.id, story.id, "belongs-to", "declared");
    for (const dependency of cap.dependsOn) sink.edge(cap.id, dependency, "depends-on", "declared");
    for (const contract of cap.contracts) {
      const contractNumber = /^\s*(\d+\.\d+)\b/.exec(contract.title)?.[1];
      sink.add({ id: contract.id, kind: "contract", title: contract.title, story: story.id, health: healthOf(contract.health, healthSource), ...(contractNumber === undefined ? {} : { number: contractNumber }) });
      sink.edge(contract.id, cap.id, "belongs-to", "declared");
    }
  }
}

function planEdgeContracts(story: AnnotatedTree["stories"][number], sink: Sink, healthSource: "verified" | "reported"): void {
  const capTitle = new Map(story.capabilities.map(cap => [cap.id, cap.title]));
  for (const link of story.edges ?? []) {
    for (const contract of link.contracts) {
      const number = /^\s*(\d+\.\d+)\b/.exec(contract.title)?.[1];
      sink.add({ id: contract.id, kind: "contract", title: contract.title, story: story.id, health: healthOf(contract.health, healthSource), onEdge: { id: link.id, from: link.from, to: link.to, fromTitle: capTitle.get(link.from) ?? link.from, toTitle: capTitle.get(link.to) ?? link.to }, ...(number === undefined ? {} : { number }) });
      sink.edge(contract.id, link.from, "on-edge", "declared");
      sink.edge(contract.id, link.to, "on-edge", "declared");
    }
  }
}

function planStories(tree: AnnotatedTree, survey: ProjectSurvey, sink: Sink, healthSource: "verified" | "reported"): void {
  const titleOf = new Map(tree.stories.map(story => [story.id, story.title]));
  for (const story of tree.stories) {
    const loop = survey[story.id]?.mapped?.loop?.map(id => titleOf.get(id) ?? id);
    sink.add({ id: story.id, kind: "story", title: story.title, story: story.id, health: story.mapped === undefined ? healthOf(story.health, healthSource) : "mapped", ...(loop === undefined ? {} : { loop }) });
    planCapabilities(story, sink, healthSource);
    planEdgeContracts(story, sink, healthSource);
  }
}

type StoryRead = NonNullable<ProjectSurvey[string]>;

function mappedStoryNodes(story: AnnotatedTree["stories"][number], read: StoryRead, sink: Sink): void {
  for (const file of read.files) {
    const id = `file:${`${read.mapped!.folder.replaceAll("\\", "/").replace(/\/$/, "")}/${file.path}`}`;
    sink.add({ id, kind: "file", title: file.path, path: file.path, story: story.id, health: "mapped" });
    sink.edge(id, story.id, "belongs-to", "inferred");
    if (file.capability !== undefined) sink.edge(id, file.capability, "implements", "declared");
  }
  for (const dependency of read.dependsOn ?? []) sink.edge(story.id, dependency, "depends-on", "inferred");
}

type Located = { readonly pathname: (file: string) => string; readonly fileId: (file: string) => string };

function ownFileNodes(story: AnnotatedTree["stories"][number], read: StoryRead, sink: Sink, healthSource: "verified" | "reported", at: Located): void {
  const caps = new Map(story.capabilities.map(cap => [cap.id, cap]));
  for (const file of read.files) {
    const cap = file.capability === undefined ? undefined : caps.get(file.capability);
    sink.add({ id: at.fileId(file.path), kind: "file", title: at.pathname(file.path), path: at.pathname(file.path), story: story.id, health: healthOf(cap?.health, healthSource) });
    sink.edge(at.fileId(file.path), story.id, "belongs-to", "inferred");
    if (cap) {
      sink.edge(at.fileId(file.path), cap.id, "implements", "inferred");
      for (const contract of cap.contracts) sink.edge(at.fileId(file.path), contract.id, "implements", "inferred");
    }
  }
}

function ownTestNodes(story: AnnotatedTree["stories"][number], read: StoryRead, sink: Sink, healthSource: "verified" | "reported", at: Located, context: { readonly ownPackage: string; readonly promisesByPackage: ReadonlyMap<string, Promises> }): void {
  for (const file of read.tests ?? []) {
    const contracts = file.titles.flatMap(title => { const contract = context.promisesByPackage.get(title.package ?? context.ownPackage)?.get(title.number); return contract ? [contract] : []; });
    const states = contracts.map(contract => healthOf(contract.health, healthSource));
    const health = states.includes("failing") ? "failing" : states.length > 0 && states.every(state => state === "healthy") ? "healthy" : "untested";
    sink.add({ id: at.fileId(file.path), kind: "test", title: at.pathname(file.path), path: at.pathname(file.path), story: story.id, health, testTitles: file.titles });
    sink.edge(at.fileId(file.path), story.id, "belongs-to", "inferred");
    for (const contract of contracts) sink.edge(at.fileId(file.path), contract.id, "tests", "inferred");
    for (const imported of file.imports) {
      sink.edge(at.fileId(imported.from), at.fileId(imported.to), "imports", "inferred");
      for (const contract of contracts) sink.edge(at.fileId(imported.to), contract.id, "implements", "inferred");
    }
  }
}

function ownStoryNodes(story: AnnotatedTree["stories"][number], read: StoryRead, sink: Sink, healthSource: "verified" | "reported", promisesByPackage: ReadonlyMap<string, Promises>): void {
  const ownPackage = packageOf(story);
  const folder = packageFolder(story);
  const pathname = (file: string): string => normalizePath(`${folder}/${file}`);
  const fileId = (file: string): string => `${read.tests?.some(test => test.path === file) ? "test" : "file"}:${pathname(file)}`;
  const at = { pathname, fileId };
  ownFileNodes(story, read, sink, healthSource, at);
  ownTestNodes(story, read, sink, healthSource, at, { ownPackage, promisesByPackage });
  for (const imported of read.imports) sink.edge(fileId(imported.from), fileId(imported.to), "imports", "inferred");
  for (const dependency of read.dependsOn ?? []) sink.edge(story.id, dependency, "depends-on", "inferred");
}

function surveyedStories(tree: AnnotatedTree, survey: ProjectSurvey, sink: Sink, healthSource: "verified" | "reported"): void {
  const promisesByPackage = promisesByPackageOf(tree);
  for (const story of tree.stories) {
    const read = survey[story.id];
    if (!read) continue;
    if (read.mapped !== undefined) mappedStoryNodes(story, read, sink);
    else ownStoryNodes(story, read, sink, healthSource, promisesByPackage);
  }
}

function noteElsewhere(tree: AnnotatedTree, survey: ProjectSurvey, sink: Sink): void {
  const { nodes, edges } = sink;
  const proven = new Set([...edges.values()].filter(edge => edge.kind === "tests").map(edge => edge.to));
  for (const story of tree.stories) {
    const read = survey[story.id];
    if (story.mapped !== undefined || !read?.tests) continue;
    for (const home of tree.stories.filter(other => other.id !== story.id && other.mapped === undefined && read.dependsOn?.includes(other.id))) {
      for (const contract of home.capabilities.flatMap(cap => cap.contracts)) {
        const node = nodes.get(contract.id);
        if (node?.number === undefined || proven.has(contract.id)) continue;
        const found = read.tests.flatMap(file => file.titles.filter(title => title.package === undefined && title.number === node.number)
          .map(title => ({ path: normalizePath(`${packageFolder(story)}/${file.path}`), title: title.title, prefix: packageOf(home) })));
        if (found.length > 0) nodes.set(contract.id, { ...node, elsewhere: [...node.elsewhere ?? [], ...found] });
      }
    }
  }
}

export function buildGraph(tree: AnnotatedTree, survey: ProjectSurvey): ProjectGraph {
  const sink = newSink();
  const healthSource = tree.unverified ? "reported" : "verified";
  planStories(tree, survey, sink, healthSource);
  surveyedStories(tree, survey, sink, healthSource);
  noteElsewhere(tree, survey, sink);
  const { nodes, edges } = sink;
  return { nodes: [...nodes.values()], edges: [...edges.values()].filter(edge => nodes.has(edge.from) && nodes.has(edge.to)), healthSource };
}
