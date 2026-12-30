import { VerbRefusal } from "@storytree/library/verbs";

import { movedBy, type Refactor } from "./tree-refactor.js";

export interface TreeNode {
  readonly id: string;
  readonly title: string;
  readonly parent?: string;
  readonly entry?: string;
}

export interface Tree {
  readonly nodes: readonly TreeNode[];
  readonly ownerOf: Readonly<Record<string, string>>;
  readonly unplaced: readonly string[];
  readonly planned?: {
    readonly capabilitiesOf: Readonly<Record<string, readonly string[]>>;
    readonly dependsOn: Readonly<Record<string, readonly string[]>>;
  };
}

export interface ProposedNode {
  readonly id: string;
  readonly title: string;
  readonly parent?: string;
  readonly entry?: string;
  readonly files?: readonly string[];
  readonly capabilities?: readonly number[];
  readonly contracts?: readonly string[];
}

const numberOf = (title: string): number | undefined => {
  const found = /^\s*(\d+)\s*·/.exec(title);
  return found === null ? undefined : Number(found[1]);
};

const nodeOf = ({ id, title, parent, entry }: TreeNode): TreeNode => ({ id, title, ...(parent === undefined ? {} : { parent }), ...(entry === undefined ? {} : { entry }) });

export function planTreeOf(capabilities: readonly (TreeNode & { readonly dependsOn?: readonly string[] })[], files: readonly { path: string; capability?: string }[]): Tree {
  const ownerOf: Record<string, string> = {};
  const unplaced: string[] = [];
  for (const { path, capability } of files) {
    if (capability === undefined) unplaced.push(path);
    else ownerOf[path] = capability;
  }
  const planned = {
    capabilitiesOf: Object.fromEntries(capabilities.map(({ id }) => [id, [id]])),
    dependsOn: Object.fromEntries(capabilities.map(({ id, dependsOn = [] }) => [id, dependsOn])),
  };
  return { nodes: capabilities.map(nodeOf), ownerOf, unplaced, planned };
}

export function proposedTreeOf(proposal: { readonly nodes: readonly ProposedNode[] } & Refactor, planned: Tree): Tree {
  const moves = proposal.moves ?? [];
  const known = new Set([...Object.keys(planned.ownerOf), ...planned.unplaced]);
  const targets = new Set<string>();
  for (const { from, to } of moves) {
    if (!known.has(from)) throw new VerbRefusal(`The proposed tree moves ${from}, which is no file of the story: move a story file.`);
    if (known.has(to)) throw new VerbRefusal(`The proposed tree moves ${from} onto ${to}, which is already a file of the story: move it to a path no story file has.`);
    if (targets.has(to)) throw new VerbRefusal(`The proposed tree moves ${from} onto ${to}, which an earlier move already names: move each file to its own path.`);
    targets.add(to);
  }
  const moved = movedBy(moves);
  const plan: Tree = { nodes: planned.nodes, ownerOf: Object.fromEntries(Object.entries(planned.ownerOf).map(([path, capability]) => [moved(path), capability])), unplaced: planned.unplaced.map(moved) };
  const splits = proposal.splits ?? [];
  const gone = new Set(splits.filter(({ file, into }) => !Object.hasOwn(into, file)).map(({ file }) => file));
  const byNumber = new Map<number, string[]>();
  for (const [path, capability] of Object.entries(plan.ownerOf)) {
    const node = plan.nodes.find(({ id }) => id === capability);
    const number = node === undefined ? undefined : numberOf(node.title);
    if (number !== undefined) byNumber.set(number, [...(byNumber.get(number) ?? []), path]);
  }
  const ownerOf: Record<string, string> = {};
  for (const node of proposal.nodes) {
    const taken = new Set([...(node.files ?? []), ...(node.capabilities ?? []).flatMap((number) => byNumber.get(number) ?? [])].filter((path) => !gone.has(path)));
    for (const path of taken) {
      const was = ownerOf[path];
      if (was !== undefined) throw new VerbRefusal(`The proposed tree gives ${path} to two nodes, ${was} and ${node.id}: give each file to one node.`);
      ownerOf[path] = node.id;
    }
  }
  const storyFiles = new Set([...Object.keys(plan.ownerOf), ...plan.unplaced, ...splits.flatMap(({ into }) => Object.keys(into)), ...(proposal.retargets ?? []).flatMap(({ to }) => (to === undefined ? [] : [to]))]);
  const standsFor = ({ id, capabilities = [] }: ProposedNode): string[] => planned.nodes
    .filter((capability) => {
      const number = numberOf(capability.title);
      return capability.id === id || (number !== undefined && capabilities.includes(number));
    })
    .map((capability) => capability.id);
  const stood = { capabilitiesOf: Object.fromEntries(proposal.nodes.map((node) => [node.id, standsFor(node)])), dependsOn: planned.planned?.dependsOn ?? {} };
  return { nodes: proposal.nodes.map(nodeOf), ownerOf, unplaced: [...storyFiles].filter((path) => !gone.has(path) && ownerOf[path] === undefined), planned: stood };
}
