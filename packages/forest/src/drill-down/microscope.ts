// Capability 4 · Drill-down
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

export function microscope(plan: ScopePlan, surveys: Readonly<Record<string, ScopeSurvey>>): Microscope {
  const { story } = plan;
  const survey = surveys[story];
  const lines = new Map((survey?.files ?? []).map((file) => [file.path, file.lines]));
  const sum = (files: Iterable<string>) => Math.max(1, [...files].reduce((total, file) => total + (lines.get(file) ?? 0), 0));
  const levels: Record<string, ScopeLevel> = {};
  const title = (id: string) => plan.names.get(id) ?? id;

  const edges: { from: string; to: string; files: CodeEdge["files"] }[] = [];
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
  const mine = new Set(plan.capabilities.map(({ id }) => id));
  const neighbour = (capability: string): string => {
    const other = storyOf.get(capability);
    return other === undefined || other === story ? title(capability) : title(other);
  };

  const parentOf = new Map(plan.capabilities.flatMap(({ id, parent }) => (parent !== undefined && parent !== id && mine.has(parent) ? [[id, parent] as const] : [])));
  const above = (id: string): string[] => {
    const chain: string[] = [];
    for (let up = parentOf.get(id); up !== undefined && !chain.includes(up) && up !== id; up = parentOf.get(up)) chain.unshift(up);
    return chain;
  };
  const top = (id: string): string => above(id)[0] ?? id;
  const kin = (id: string): ReadonlySet<string> => new Set(plan.capabilities.map((other) => other.id).filter((other) => other === id || above(other).includes(id)));
  const familyOf = (id: string): ReadonlySet<string> => new Set(plan.capabilities.map((other) => other.id).filter((other) => top(other) === top(id)));
  const ownFiles = new Map(plan.capabilities.map(({ id }) => [id, (survey?.files ?? []).filter((file) => file.capability === id).map((file) => file.path)]));
  const familyFiles = (id: string): Set<string> => new Set([...kin(id)].flatMap((member) => ownFiles.get(member) ?? []));

  const capabilityNodes = new Map(plan.capabilities.map(({ id, title: name }): [string, Node] => {
    const raw = survey?.parts?.capabilities[id] ?? [];
    const shared = new Set([...familyOf(id)].filter((other) => other !== id).flatMap((other) => foldersOf(survey?.parts?.capabilities[other] ?? [])));
    const clipped = clip(raw, shared);
    const inParts = new Set(raw.flatMap(filesOf));
    const parent = kin(id).size > 1;
    const own = [...ownFiles.get(id)!.filter((file) => !inParts.has(file)), ...clipped.files].filter((file) => !(parent && clipped.entries.includes(file)));
    return [id, { id, title: name, own, parts: clipped.parts, all: new Set(parent ? familyFiles(id) : ownFiles.get(id)) }];
  }));
  const storyGates = new Map<string, Set<string>>();
  for (const { from, to } of edges) {
    const [inner, outer] = mine.has(from) && !mine.has(to) ? [from, to] : mine.has(to) && !mine.has(from) ? [to, from] : [undefined, undefined];
    if (inner === undefined || outer === undefined) continue;
    const name = title(storyOf.get(outer) ?? outer);
    storyGates.set(name, (storyGates.get(name) ?? new Set()).add(top(inner)));
  }
  const tops = plan.capabilities.filter(({ id }) => top(id) === id);
  levels[story] = {
    id: story,
    path: [story],
    titles: [plan.title],
    children: tops.map(({ id, title: name, status, parked }) => ({ id, title: name, lines: sum(familyFiles(id)), opens: id, word: status, ...(parked === true ? { parked: true as const } : {}) })),
    roads: pairs([...plan.edges, ...edges].filter(({ from, to }) => mine.has(from) && mine.has(to) && top(from) !== top(to)).map(({ from, to }) => `${top(from)}\n${top(to)}`)),
    gates: gatesFrom(storyGates),
  };

  const fileCapability = new Map((survey?.files ?? []).flatMap((file) => (file.capability === undefined ? [] : [[file.path, file.capability] as const])));
  for (const capability of plan.capabilities) {
    const family = kin(capability.id);
    const named = above(capability.id);
    const capabilityChildren = plan.capabilities.filter(({ id }) => parentOf.get(id) === capability.id).map((child): Node => ({ id: child.id, title: child.title, own: [], parts: [], all: familyFiles(child.id), capability: child }));
    const levelOf = (node: Node) => node.capability !== undefined || node.id === capability.id ? node.id : `${capability.id}:${node.id}`;
    const visit = (at: Node, ancestors: readonly Node[]): void => {
      const children = ancestors.length === 0 && capabilityChildren.length > 0 ? [...capabilityChildren, ...at.parts.map(partNode), ...ownNode(at)] : childrenOf(at);
      const childOf = new Map<string, string>();
      for (const child of children) for (const file of child.all) childOf.set(file, child.id);
      const roads: string[] = [];
      for (const { from, to } of survey?.imports ?? []) {
        const [a, b] = [childOf.get(from), childOf.get(to)];
        if (a !== undefined && b !== undefined && a !== b) roads.push(`${a}\n${b}`);
      }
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
      levels[levelOf(at)] = {
        id: levelOf(at),
        path: [story, ...named, ...ancestors.map(levelOf), levelOf(at)],
        titles: [plan.title, ...named.map((id) => plan.capabilities.find((other) => other.id === id)!.title), ...ancestors.map(({ title: name }) => name), at.title],
        word: capability.status,
        ...(capability.parked === true ? { parked: true as const } : {}),
        children: children.map((child) => ({
          id: child.id,
          title: child.title,
          lines: sum(child.all),
          ...(child.capability !== undefined ? { opens: child.id, word: child.capability.status } : child.id !== at.id && opens(child) ? { opens: levelOf(child) } : {}),
          ...(child.capability?.parked === true ? { parked: true as const } : {}),
        })),
        roads: pairs(roads),
        gates: gatesFrom(gates),
      };
      for (const child of children) if (child.capability === undefined && child.id !== at.id && opens(child)) visit(child, [...ancestors, at]);
    };
    visit(capabilityNodes.get(capability.id)!, []);
  }
  return { story, levels };
}

function gatesFrom(gates: ReadonlyMap<string, ReadonlySet<string>>): ScopeGate[] {
  return [...gates].map(([name, reaches]) => ({ name, reaches: [...reaches].sort(byText) })).sort((a, b) => byText(a.name, b.name));
}
