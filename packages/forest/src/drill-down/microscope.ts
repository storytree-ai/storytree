import type { CapabilityStatus, CodeEdge, FileImport, SurveyedFile, SurveyedPart } from "@storytree/library";

export type ScopeChild = { readonly id: string; readonly title: string; readonly lines: number; readonly opens?: string; readonly word?: CapabilityStatus; readonly parked?: true };
export type ScopeGate = { readonly name: string; readonly reaches: readonly string[] };
export type ScopeLevel = {
  readonly id: string;
  readonly path: readonly string[];
  readonly titles: readonly string[];
  readonly word?: CapabilityStatus;
  readonly parked?: true;
  readonly children: readonly ScopeChild[];
  readonly roads: readonly { readonly from: string; readonly to: string }[];
  readonly gates: readonly ScopeGate[];
};
export type Microscope = { readonly story: string; readonly levels: Readonly<Record<string, ScopeLevel>> };

export type ScopeSurvey = {
  readonly files: readonly Pick<SurveyedFile, "path" | "lines" | "capability">[];
  readonly imports?: readonly FileImport[];
  readonly edges?: readonly CodeEdge[];
  readonly parts?: { readonly capabilities: Readonly<Record<string, readonly SurveyedPart[]>> };
};

export type ScopePlan = {
  readonly story: string;
  readonly title: string;
  readonly capabilities: readonly { readonly id: string; readonly title: string; readonly status: CapabilityStatus; readonly parent?: string; readonly parked?: boolean }[];
  readonly edges: readonly { readonly from: string; readonly to: string }[];
  readonly names: ReadonlyMap<string, string>;
};

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const nameOf = (folder: string): string => folder.slice(folder.lastIndexOf("/") + 1);
const filesOf = (part: SurveyedPart): string[] => [...part.files, ...part.parts.flatMap(filesOf)];
const pairs = (keys: Iterable<string>) => [...new Set(keys)].sort(byText).map((key) => { const [from, to] = key.split("\n") as [string, string]; return { from, to }; });

type Node = { readonly id: string; readonly title: string; readonly own: readonly string[]; readonly parts: readonly SurveyedPart[]; readonly all: ReadonlySet<string>; readonly capability?: ScopePlan["capabilities"][number] };
const partNode = (part: SurveyedPart): Node => ({ id: part.folder, title: nameOf(part.folder), own: part.files, parts: part.parts, all: new Set(filesOf(part)) });
const fileNode = (file: string): Node => ({ id: file, title: nameOf(file), own: [file], parts: [], all: new Set([file]) });
const ownNode = (node: Node): Node[] => (node.own.length === 0 ? [] : [{ id: node.id, title: node.title, own: node.own, parts: [], all: new Set(node.own) }]);
const opensToFiles = (node: Node): boolean => node.parts.length === 0 && node.own.length >= 2;
const childrenOf = (node: Node): Node[] => opensToFiles(node) ? [...node.own].sort(byText).map(fileNode) : [
  ...[...node.parts].sort((a, b) => byText(a.folder, b.folder)).map(partNode),
  ...ownNode(node),
];
const opens = (node: Node): boolean => opensToFiles(node) || node.parts.length + (node.own.length === 0 ? 0 : 1) >= 2;

const foldersOf = (parts: readonly SurveyedPart[]): string[] => parts.flatMap((part) => [part.folder, ...foldersOf(part.parts)]);

type Clipped = { readonly parts: SurveyedPart[]; readonly files: string[]; readonly entries: string[] };
function clip(parts: readonly SurveyedPart[], shared: ReadonlySet<string>): Clipped {
  const clipped: Clipped = { parts: [], files: [], entries: [] };
  for (const part of parts) {
    const inner = clip(part.parts, shared);
    if (shared.has(part.folder)) {
      clipped.files.push(...part.files, ...inner.files);
      if (part.entry !== undefined) clipped.entries.push(part.entry);
      clipped.parts.push(...inner.parts);
    } else clipped.parts.push({ ...part, files: [...part.files, ...inner.files], parts: inner.parts });
  }
  return clipped;
}

type Edge = { readonly from: string; readonly to: string; readonly files: CodeEdge["files"] };
type Scope = {
  readonly plan: ScopePlan;
  readonly story: string;
  readonly survey: ScopeSurvey | undefined;
  readonly sum: (files: Iterable<string>) => number;
  readonly title: (id: string) => string;
  readonly edges: readonly Edge[];
  readonly storyOf: ReadonlyMap<string, string>;
  readonly mine: ReadonlySet<string>;
  readonly neighbour: (capability: string) => string;
  readonly parentOf: ReadonlyMap<string, string>;
  readonly above: (id: string) => string[];
  readonly top: (id: string) => string;
  readonly kin: (id: string) => ReadonlySet<string>;
  readonly familyOf: (id: string) => ReadonlySet<string>;
  readonly ownFiles: ReadonlyMap<string, string[]>;
  readonly familyFiles: (id: string) => Set<string>;
};

function collectEdges(story: string, survey: ScopeSurvey | undefined, surveys: Readonly<Record<string, ScopeSurvey>>): { edges: Edge[]; storyOf: Map<string, string> } {
  const edges: Edge[] = [];
  const storyOf = new Map<string, string>();
  for (const edge of survey?.edges ?? []) if (edge.from !== undefined && edge.to !== undefined && edge.from !== edge.to) {
    edges.push({ from: edge.from, to: edge.to, files: edge.files });
    if (edge.story !== story) storyOf.set(edge.to, edge.story);
  }
  for (const [other, theirs] of Object.entries(surveys)) if (other !== story) for (const edge of theirs.edges ?? []) {
    if (edge.story !== story || edge.from === undefined || edge.to === undefined) continue;
    edges.push({ from: edge.from, to: edge.to, files: edge.files });
    storyOf.set(edge.from, other);
  }
  return { edges, storyOf };
}

function hierarchyOf(plan: ScopePlan, mine: ReadonlySet<string>) {
  const parentOf = new Map(plan.capabilities.flatMap(({ id, parent }) => (parent !== undefined && parent !== id && mine.has(parent) ? [[id, parent] as const] : [])));
  const above = (id: string): string[] => {
    const chain: string[] = [];
    for (let up = parentOf.get(id); up !== undefined && !chain.includes(up) && up !== id; up = parentOf.get(up)) chain.unshift(up);
    return chain;
  };
  const top = (id: string): string => above(id)[0] ?? id;
  const kin = (id: string): ReadonlySet<string> => new Set(plan.capabilities.map((other) => other.id).filter((other) => other === id || above(other).includes(id)));
  const familyOf = (id: string): ReadonlySet<string> => new Set(plan.capabilities.map((other) => other.id).filter((other) => top(other) === top(id)));
  return { parentOf, above, top, kin, familyOf };
}

function scopeOf(plan: ScopePlan, surveys: Readonly<Record<string, ScopeSurvey>>): Scope {
  const { story } = plan;
  const survey = surveys[story];
  const lines = new Map((survey?.files ?? []).map((file) => [file.path, file.lines]));
  const sum = (files: Iterable<string>) => Math.max(1, [...files].reduce((total, file) => total + (lines.get(file) ?? 0), 0));
  const title = (id: string) => plan.names.get(id) ?? id;
  const { edges, storyOf } = collectEdges(story, survey, surveys);
  const mine = new Set(plan.capabilities.map(({ id }) => id));
  const neighbour = (capability: string): string => {
    const other = storyOf.get(capability);
    return other === undefined || other === story ? title(capability) : title(other);
  };
  const { parentOf, above, top, kin, familyOf } = hierarchyOf(plan, mine);
  const ownFiles = new Map(plan.capabilities.map(({ id }) => [id, (survey?.files ?? []).filter((file) => file.capability === id).map((file) => file.path)]));
  const familyFiles = (id: string): Set<string> => new Set([...kin(id)].flatMap((member) => ownFiles.get(member) ?? []));
  return { plan, story, survey, sum, title, edges, storyOf, mine, neighbour, parentOf, above, top, kin, familyOf, ownFiles, familyFiles };
}

function capabilityNodesOf(scope: Scope): Map<string, Node> {
  const { plan, survey, kin, familyOf, ownFiles, familyFiles } = scope;
  return new Map(plan.capabilities.map(({ id, title: name }): [string, Node] => {
    const raw = survey?.parts?.capabilities[id] ?? [];
    const shared = new Set([...familyOf(id)].filter((other) => other !== id).flatMap((other) => foldersOf(survey?.parts?.capabilities[other] ?? [])));
    const clipped = clip(raw, shared);
    const inParts = new Set(raw.flatMap(filesOf));
    const parent = kin(id).size > 1;
    const own = [...ownFiles.get(id)!.filter((file) => !inParts.has(file)), ...clipped.files].filter((file) => !(parent && clipped.entries.includes(file)));
    return [id, { id, title: name, own, parts: clipped.parts, all: new Set(parent ? familyFiles(id) : ownFiles.get(id)) }];
  }));
}

function storyLevelOf(scope: Scope): ScopeLevel {
  const { plan, story, title, edges, storyOf, mine, top, sum, familyFiles } = scope;
  const storyGates = new Map<string, Set<string>>();
  for (const { from, to } of edges) {
    const [inner, outer] = mine.has(from) && !mine.has(to) ? [from, to] : mine.has(to) && !mine.has(from) ? [to, from] : [undefined, undefined];
    if (inner === undefined || outer === undefined) continue;
    const name = title(storyOf.get(outer) ?? outer);
    storyGates.set(name, (storyGates.get(name) ?? new Set()).add(top(inner)));
  }
  const tops = plan.capabilities.filter(({ id }) => top(id) === id);
  return {
    id: story,
    path: [story],
    titles: [plan.title],
    children: tops.map(({ id, title: name, status, parked }) => ({ id, title: name, lines: sum(familyFiles(id)), opens: id, word: status, ...(parked === true ? { parked: true as const } : {}) })),
    roads: pairs([...plan.edges, ...edges].filter(({ from, to }) => mine.has(from) && mine.has(to) && top(from) !== top(to)).map(({ from, to }) => `${top(from)}\n${top(to)}`)),
    gates: gatesFrom(storyGates),
  };
}

type Walk = {
  readonly scope: Scope;
  readonly capability: ScopePlan["capabilities"][number];
  readonly family: ReadonlySet<string>;
  readonly named: readonly string[];
  readonly capabilityChildren: readonly Node[];
  readonly fileCapability: ReadonlyMap<string, string>;
  readonly levels: Record<string, ScopeLevel>;
};

const levelOf = (walk: Walk, node: Node): string => node.capability !== undefined || node.id === walk.capability.id ? node.id : `${walk.capability.id}:${node.id}`;

function childrenAt(walk: Walk, at: Node, ancestors: readonly Node[]): Node[] {
  return ancestors.length === 0 && walk.capabilityChildren.length > 0 ? [...walk.capabilityChildren, ...ownNode({ ...at, own: [...at.own, ...at.parts.flatMap(filesOf)], parts: [] })] : childrenOf(at);
}

function roadsAmong(scope: Scope, childOf: ReadonlyMap<string, string>): string[] {
  const roads: string[] = [];
  for (const { from, to } of scope.survey?.imports ?? []) {
    const [a, b] = [childOf.get(from), childOf.get(to)];
    if (a !== undefined && b !== undefined && a !== b) roads.push(`${a}\n${b}`);
  }
  return roads;
}

function gatesAt(walk: Walk, at: Node, ancestors: readonly Node[], childOf: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const { scope, capability, family, fileCapability } = walk;
  const { survey, plan, edges, neighbour } = scope;
  const gates = new Map<string, Set<string>>();
  const reach = (name: string, file: string | undefined) => {
    const child = file === undefined ? undefined : childOf.get(file);
    if (child !== undefined) gates.set(name, (gates.get(name) ?? new Set()).add(child));
  };
  const beside = (file: string): string | undefined => {
    const up = [...ancestors].reverse().find((node) => node.all.has(file));
    return up === undefined ? undefined : childrenOf(up).find((child) => child.all.has(file))?.title;
  };
  if (ancestors.length > 0) for (const { from, to } of survey?.imports ?? []) {
    if (at.all.has(from) === at.all.has(to)) continue;
    const [inside, outside] = at.all.has(from) ? [from, to] : [to, from];
    const name = fileCapability.get(outside) === capability.id ? beside(outside) : undefined;
    if (name !== undefined) reach(name, inside);
  }
  for (const edge of edges) {
    if (family.has(edge.from) && !family.has(edge.to)) for (const file of edge.files) reach(neighbour(edge.to), file.from);
    if (family.has(edge.to) && !family.has(edge.from)) for (const file of edge.files) reach(neighbour(edge.from), file.to);
  }
  if (ancestors.length === 0) for (const { from, to } of plan.edges) {
    const other = family.has(from) && !family.has(to) ? to : family.has(to) && !family.has(from) ? from : undefined;
    if (other !== undefined && !gates.has(neighbour(other))) gates.set(neighbour(other), new Set());
  }
  return gates;
}

function levelAt(walk: Walk, at: Node, ancestors: readonly Node[], children: readonly Node[], roads: readonly string[], gates: ReadonlyMap<string, ReadonlySet<string>>): ScopeLevel {
  const { scope, capability, named } = walk;
  const { plan, story, sum } = scope;
  return {
    id: levelOf(walk, at),
    path: [story, ...named, ...ancestors.map((node) => levelOf(walk, node)), levelOf(walk, at)],
    titles: [plan.title, ...named.map((id) => plan.capabilities.find((other) => other.id === id)!.title), ...ancestors.map(({ title: name }) => name), at.title],
    word: capability.status,
    ...(capability.parked === true ? { parked: true as const } : {}),
    children: children.map((child) => ({
      id: child.id,
      title: child.title,
      lines: sum(child.all),
      ...(child.capability !== undefined ? { opens: child.id, word: child.capability.status } : child.id !== at.id && opens(child) ? { opens: levelOf(walk, child) } : {}),
      ...(child.capability?.parked === true ? { parked: true as const } : {}),
    })),
    roads: pairs(roads),
    gates: gatesFrom(gates),
  };
}

function visit(walk: Walk, at: Node, ancestors: readonly Node[]): void {
  const children = childrenAt(walk, at, ancestors);
  const childOf = new Map<string, string>();
  for (const child of children) for (const file of child.all) childOf.set(file, child.id);
  const roads = roadsAmong(walk.scope, childOf);
  const gates = gatesAt(walk, at, ancestors, childOf);
  walk.levels[levelOf(walk, at)] = levelAt(walk, at, ancestors, children, roads, gates);
  for (const child of children) if (child.capability === undefined && child.id !== at.id && opens(child)) visit(walk, child, [...ancestors, at]);
}

function walkCapability(scope: Scope, capability: ScopePlan["capabilities"][number], nodes: ReadonlyMap<string, Node>, fileCapability: ReadonlyMap<string, string>, levels: Record<string, ScopeLevel>): void {
  const capabilityChildren = scope.plan.capabilities.filter(({ id }) => scope.parentOf.get(id) === capability.id).map((child): Node => ({ id: child.id, title: child.title, own: [], parts: [], all: scope.familyFiles(child.id), capability: child }));
  const walk: Walk = { scope, capability, family: scope.kin(capability.id), named: scope.above(capability.id), capabilityChildren, fileCapability, levels };
  visit(walk, nodes.get(capability.id)!, []);
}

export function microscope(plan: ScopePlan, surveys: Readonly<Record<string, ScopeSurvey>>): Microscope {
  const scope = scopeOf(plan, surveys);
  const levels: Record<string, ScopeLevel> = {};
  const nodes = capabilityNodesOf(scope);
  levels[scope.story] = storyLevelOf(scope);
  const fileCapability = new Map((scope.survey?.files ?? []).flatMap((file) => (file.capability === undefined ? [] : [[file.path, file.capability] as const])));
  for (const capability of plan.capabilities) walkCapability(scope, capability, nodes, fileCapability, levels);
  return { story: scope.story, levels };
}

function gatesFrom(gates: ReadonlyMap<string, ReadonlySet<string>>): ScopeGate[] {
  return [...gates].map(([name, reaches]) => ({ name, reaches: [...reaches].sort(byText) })).sort((a, b) => byText(a.name, b.name));
}
