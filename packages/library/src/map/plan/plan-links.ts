import type { z } from "zod";

import { SchemaError, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";

import { facesOf, storyEdges } from "./plan-tree.js";
import type { pendingChange } from "./schema.js";

export type PendingPlanChange = z.infer<typeof pendingChange>;

export function isNew(change: PendingPlanChange): change is Extract<PendingPlanChange, { after: unknown }> & { base: 0 } {
  return change.base === 0 && "after" in change;
}

export function setsList(change: PendingPlanChange): change is Extract<PendingPlanChange, { after: unknown }> {
  return "after" in change && Object.hasOwn(change.after, "dependsOn");
}

export function landedLinks(change: Extract<PendingPlanChange, { after: unknown }>, live: readonly string[]): string[] {
  const listed = (change.after["dependsOn"] as string[] | null | undefined) ?? [];
  const linked = change.before["linked"] as string[] | undefined;
  if (linked === undefined) return [...listed];
  const shown = new Set([...linked, ...((change.before["dependsOn"] as string[] | null | undefined) ?? [])]);
  return [...listed.filter((to) => live.includes(to) || !shown.has(to)), ...live.filter((to) => !listed.includes(to) && !shown.has(to))];
}

export async function linksOf(records: SchemaRecords, id: string, pending: readonly PendingPlanChange[]): Promise<string[]> {
  const held = new Set(pending.flatMap((change) => ("retire" in change || isNew(change) ? [change.record] : [])));
  const [capabilities, edges] = await Promise.all([records.list("capability"), records.list("edge")]);
  return storyEdges(capabilities, edges).filter((edge) => edge.fields.from === id && !held.has(edge.id)).map((edge) => edge.fields.to);
}

export interface Relinked {
  readonly id: string;
  readonly story: string;
  readonly face: readonly string[];
  readonly listed: readonly string[];
}
export interface RelinkPlan {
  readonly id: string;
  readonly add: string[];
  readonly retire: string[];
  readonly cross: string[];
  readonly listed: readonly string[];
}

export async function capabilitiesOf(records: SchemaRecords, story: string, pending: readonly PendingPlanChange[] = []): Promise<SchemaRecord<"capability">[]> {
  const retired = new Set(pending.flatMap((change) => ("retire" in change ? [change.record] : [])));
  const after = new Map(pending.flatMap((change) => ("after" in change ? [[change.record, change.after] as const] : [])));
  return (await records.list("capability"))
    .filter((capability) => !retired.has(capability.id))
    .map((capability) => {
      const fields = after.get(capability.id);
      return fields === undefined ? capability : { ...capability, fields: { ...capability.fields, ...fields } as typeof capability.fields };
    })
    .filter((capability) => capability.fields.story === story);
}

export async function contractsOf(records: SchemaRecords, capability: string): Promise<SchemaRecord<"contract">[]> {
  return (await records.list("contract")).filter((contract) => contract.fields.capability === capability);
}

export async function faces(records: SchemaRecords, pending: readonly PendingPlanChange[] = []): Promise<Map<string, string[]>> {
  const [capabilities, edges] = await Promise.all([records.list("capability"), records.list("edge")]);
  const retired = new Set(pending.flatMap((change) => ("retire" in change ? [change.record] : [])));
  const waiting = pending.filter(isNew).filter((change) => change.type === "edge").map((change) => ({ id: change.record, fields: change.after }) as unknown as SchemaRecord<"edge">);
  const known = facesOf(capabilities, storyEdges(capabilities, [...edges.filter((edge) => !retired.has(edge.id)), ...waiting]));
  for (const change of pending) {
    if (change.type === "capability" && setsList(change)) known.set(change.record, landedLinks(change, known.get(change.record) ?? []));
  }
  return known;
}

export async function faceOf(records: SchemaRecords, id: string): Promise<string[]> {
  return (await faces(records)).get(id) ?? [];
}

export function withFace(record: SchemaRecord<"capability">, face: string[]): SchemaRecord<"capability"> {
  if (face.length === 0 && record.fields.dependsOn === undefined) return record;
  return { ...record, fields: { ...record.fields, dependsOn: face } };
}

export async function split(records: SchemaRecords, story: string, dependsOn: readonly string[]): Promise<{ same: string[]; cross: string[] }> {
  const stories = new Map((await records.list("capability")).map((capability) => [capability.id, capability.fields.story]));
  const unique = [...new Set(dependsOn)];
  return { same: unique.filter((to) => stories.get(to) === story), cross: unique.filter((to) => stories.get(to) !== story) };
}

async function linked(records: SchemaRecords): Promise<Relinked[]> {
  const [capabilities, edges] = await Promise.all([records.list("capability"), records.list("edge")]);
  const known = facesOf(capabilities, storyEdges(capabilities, edges));
  return capabilities.map(({ id, fields }) => ({ id, story: fields.story, face: known.get(id) ?? [], listed: fields.dependsOn ?? [] }));
}

export async function linksNow(records: SchemaRecords, id: string): Promise<Pick<Relinked, "face" | "listed">> {
  return (await linked(records)).find((capability) => capability.id === id) ?? { face: [], listed: [] };
}

export async function dependentsOf(records: SchemaRecords, id: string): Promise<Relinked[]> {
  return (await linked(records)).filter((capability) => capability.id !== id && capability.face.includes(id));
}

export function relisted(listed: readonly string[], cross: readonly string[]): { remove: { dependsOn: string[] }; add: { dependsOn: string[] } } | undefined {
  const remove = listed.filter((to) => !cross.includes(to));
  const add = cross.filter((to) => !listed.includes(to));
  return remove.length === 0 && add.length === 0 ? undefined : { remove: { dependsOn: remove }, add: { dependsOn: add } };
}

export async function relink(records: SchemaRecords, capability: Relinked, moved: Relinked): Promise<RelinkPlan> {
  const stories = new Map((await records.list("capability")).map((other) => [other.id, other.fields.story]));
  stories.set(moved.id, moved.story);
  const unique = [...new Set(capability.face)];
  const same = unique.filter((to) => stories.get(to) === capability.story);
  const edges = (await records.list("edge")).filter((edge) => edge.fields.from === capability.id);
  const retire = edges.filter((edge) => !same.includes(edge.fields.to));
  const contracts = await records.list("contract");
  for (const edge of retire) {
    const held = contracts.filter((contract) => contract.fields.edge === edge.id);
    if (held.length > 0) {
      throw new SchemaError("capability", [{ field: "dependsOn", problem: `the edge ${edge.id} from ${capability.id} to ${edge.fields.to} holds contracts (${held.map((contract) => contract.id).join(", ")}): move or retire them first` }]);
    }
  }
  const add = same.filter((to) => !edges.some((edge) => edge.fields.to === to));
  return { id: capability.id, add, retire: retire.map((edge) => edge.id), cross: unique.filter((to) => !same.includes(to)), listed: capability.listed };
}

export async function applyRelink(records: SchemaRecords, plan: RelinkPlan, options?: WriteOptions): Promise<void> {
  for (const edge of plan.retire) await records.retire(edge, "its capability no longer depends on that one inside its story", options);
  for (const to of plan.add) await records.create("edge", { from: plan.id, to }, options);
  const lists = relisted(plan.listed, plan.cross);
  if (lists === undefined) return;
  const stored = (await records.get(plan.id)) as SchemaRecord<"capability"> | null;
  if (stored === null) return;
  const held = stored.fields.dependsOn ?? [];
  if (lists.remove.dependsOn.some((to) => held.includes(to)) || lists.add.dependsOn.some((to) => !held.includes(to))) await records.edit(plan.id, {}, { ...options, ...lists });
}
