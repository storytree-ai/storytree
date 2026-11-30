// Capability 4 · The plan
import { byCreation, type FieldsOf, type SchemaRecord } from "../records/index.js";

export type ContractProof = NonNullable<FieldsOf<"contract">["proof"]>;
export type Anchor = FieldsOf<"anchor">;
export type AnchorEdit = { [F in keyof Anchor]?: Anchor[F] | undefined };
export const ANCHOR_ID = "project-anchor";

export interface AnchorGaps {
  anchor: ("what" | "audience")[];
}

export function anchorGaps(tree: { anchor?: Anchor | undefined }): AnchorGaps {
  return { anchor: (["what", "audience"] as const).filter((half) => tree.anchor?.[half] === undefined) };
}

export interface ProjectTree {
  anchor?: Anchor;
  stories: StoryNode[];
  arcs: ArcNode[];
}

export type Guardrail = NonNullable<FieldsOf<"story">["guardrails"]>[number];
export type StoreLink = NonNullable<FieldsOf<"capability">["storeLinks"]>[number];

export interface StoryNode {
  id: string;
  title: string;
  description?: string;
  mapped?: { from: string; package: string; folders: string[] };
  folders?: string[];
  plugin?: string;
  risk?: NonNullable<FieldsOf<"story">["risk"]>;
  guardrails?: Guardrail[];
  capabilities: CapabilityNode[];
  edges?: EdgeNode[];
}

export interface EdgeNode {
  id: string;
  from: string;
  to: string;
  description?: string;
  contracts: ContractNode[];
}

export interface CapabilityNode {
  id: string;
  title: string;
  description?: string;
  dependsOn: string[];
  proposed: boolean;
  parent?: string;
  covers?: string[];
  storeLinks?: StoreLink[];
  guardrails?: Guardrail[];
  contracts: ContractNode[];
}

export interface ContractNode {
  id: string;
  title: string;
  description?: string;
  provedBy?: string[];
  proof?: ContractProof;
}

export interface ArcNode {
  id: string;
  title: string;
  description?: string;
  stories: string[];
}

type PlanRecord = SchemaRecord<"story" | "capability" | "contract" | "arc">;
type GroupedRecord = PlanRecord | SchemaRecord<"edge">;
type NodeHead = Pick<StoryNode, "id" | "title" | "description">;

export interface PlanLists {
  readonly stories: SchemaRecord<"story">[];
  readonly capabilities: SchemaRecord<"capability">[];
  readonly contracts: SchemaRecord<"contract">[];
  readonly edges: SchemaRecord<"edge">[];
  readonly arcs: SchemaRecord<"arc">[];
  readonly anchor: Anchor | undefined;
}

export function treeOf({ stories, capabilities, contracts, edges, arcs, anchor }: PlanLists): ProjectTree {
  const capabilitiesOf = childrenByParent(capabilities, (capability) => capability.fields.story);
  const contractsOf = childrenByParent(contracts, (contract) => contract.fields.capability ?? contract.fields.edge ?? "");
  const inStory = storyEdges(capabilities, edges);
  const edgesOf = childrenByParent(inStory, (edge) => capabilities.find((capability) => capability.id === edge.fields.from)!.fields.story);
  const faces = facesOf(capabilities, inStory);
  const contractNode = (contract: SchemaRecord<"contract">): ContractNode => ({
    ...nodeOf(contract),
    ...(contract.fields.provedBy === undefined ? {} : { provedBy: [...contract.fields.provedBy] }),
    ...(contract.fields.proof === undefined ? {} : { proof: { ...contract.fields.proof } }),
  });
  return {
    ...(anchor === undefined ? {} : { anchor }),
    stories: stories.sort(byCreation).map((story) => ({
      ...nodeOf(story),
      ...(story.fields.mapped === undefined ? {} : { mapped: { ...story.fields.mapped, folders: [...story.fields.mapped.folders] } }),
      ...(story.fields.folders === undefined ? {} : { folders: [...story.fields.folders] }),
      ...(story.fields.plugin === undefined ? {} : { plugin: story.fields.plugin }),
      ...(story.fields.risk === undefined ? {} : { risk: structuredClone(story.fields.risk) }),
      ...guardrailsOf(story),
      capabilities: (capabilitiesOf.get(story.id) ?? []).map((capability) => ({
        ...nodeOf(capability),
        dependsOn: faces.get(capability.id) ?? [],
        proposed: capability.fields.proposed,
        ...(capability.fields.parent === undefined ? {} : { parent: capability.fields.parent }),
        ...(capability.fields.covers === undefined ? {} : { covers: [...capability.fields.covers] }),
        ...(capability.fields.storeLinks === undefined ? {} : { storeLinks: structuredClone(capability.fields.storeLinks) }),
        ...guardrailsOf(capability),
        contracts: (contractsOf.get(capability.id) ?? []).map(contractNode),
      })),
      ...(edgesOf.has(story.id)
        ? {
            edges: edgesOf.get(story.id)!.map((edge) => ({
              id: edge.id,
              from: edge.fields.from,
              to: edge.fields.to,
              ...(edge.fields.description === undefined ? {} : { description: edge.fields.description }),
              contracts: (contractsOf.get(edge.id) ?? []).map(contractNode),
            })),
          }
        : {}),
    })),
    arcs: arcs.sort(byCreation).map((arc) => ({ ...nodeOf(arc), stories: [...(arc.fields.stories ?? [])] })),
  };
}

export function storyEdges(capabilities: readonly SchemaRecord<"capability">[], edges: readonly SchemaRecord<"edge">[]): SchemaRecord<"edge">[] {
  const stories = new Map(capabilities.map((capability) => [capability.id, capability.fields.story]));
  return edges.filter((edge) => edge.fields.from !== edge.fields.to && stories.has(edge.fields.from) && stories.get(edge.fields.from) === stories.get(edge.fields.to));
}

export function facesOf(capabilities: readonly SchemaRecord<"capability">[], edges: readonly SchemaRecord<"edge">[]): Map<string, string[]> {
  const from = childrenByParent(edges, (edge) => edge.fields.from);
  return new Map(capabilities.map((capability) => [capability.id, [...new Set([...(from.get(capability.id) ?? []).map((edge) => edge.fields.to), ...(capability.fields.dependsOn ?? [])])]]));
}

function nodeOf(record: PlanRecord): NodeHead {
  const { title, description } = record.fields;
  return { id: record.id, title, ...(description === undefined ? {} : { description }) };
}

function guardrailsOf(record: SchemaRecord<"story"> | SchemaRecord<"capability">): { guardrails?: Guardrail[] } {
  const { guardrails } = record.fields;
  return guardrails === undefined ? {} : { guardrails: guardrails.map((guardrail) => ({ ...guardrail })) };
}

function childrenByParent<R extends GroupedRecord>(children: readonly R[], parentOf: (child: R) => string): Map<string, R[]> {
  const groups = new Map<string, R[]>();
  for (const child of [...children].sort(byCreation)) {
    const parent = parentOf(child);
    const siblings = groups.get(parent);
    if (siblings === undefined) groups.set(parent, [child]);
    else siblings.push(child);
  }
  return groups;
}
