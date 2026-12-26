import type { Library, PendingChange } from "../../index.js";
import { justificationSaid, labelOf, recordLines, supersededLines } from "../../knowledge/index.js";
import { isNew } from "../../map/index.js";
import type { Fields } from "./inputs.js";

export type Stored = NonNullable<Awaited<ReturnType<Library["get"]>>>;

export async function withDependsOn(library: Library, record: Stored): Promise<Stored> {
  if (record.type !== "capability") return record;
  const dependsOn = (await library.dependsOn(record.id)) ?? [];
  const fields = record.fields as { dependsOn?: string[] };
  return dependsOn.length === 0 && fields.dependsOn === undefined ? record : { ...record, fields: { ...record.fields, dependsOn } } as Stored;
}

export async function decisionLinks(library: Library, record: Stored): Promise<string[]> {
  if (record.type !== "decision") return [];
  const fields = record.fields as Fields;
  const edges = (["links", "supersedes", "supersedesClauses", "narrows"] as const).flatMap((field) =>
    (Array.isArray(fields[field]) ? (fields[field] as unknown[]) : []).map((entry) => ({ field, to: field === "supersedesClauses" ? String((entry as { decision: unknown }).decision) : String(entry) })));
  const kinds = await Promise.all(edges.map(async ({ to }) => (await library.get(to))?.type));
  const lines = edges.filter((_, index) => kinds[index] === "decision").map(({ field, to }) => `  ${field} ${to}  ${justificationSaid(fields, to, "") || "(old shape: no justification)"}`);
  return lines.length === 0 ? [] : ["decision links:", ...lines];
}

export function linkingLines(linking: readonly Stored[], id: string): string[] {
  return linking.map((record) => `  ${record.id}  [${record.type}]  ${labelOf(record.fields)}${justificationSaid(record.fields, id, "  ")}`);
}

export async function linkedFromLines(library: Library, record: Stored, linking: readonly Stored[]): Promise<string[]> {
  return [...(await supersededLines(library, record)), ...(linking.length === 0 ? [] : ["Linked from:", ...linkingLines(linking, record.id)])];
}

const RECORD_ID = /^[a-z]+_[0-9a-f]{12}$/;

export function idsNamedBy(record: Stored): string[] {
  return Object.values(record.fields).flatMap((value) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && RECORD_ID.test(item)) : []));
}

export function wholeRecord(record: Stored): string {
  const { pending } = record.fields as Fields & { pending?: PendingChange[] };
  const held = record.type === "increment" && pending !== undefined && pending.length > 0 ? pendingSaid(pending) : [];
  const listed = record.type === "increment" && (((record.fields as Fields).capabilities as string[] | undefined) ?? []).length > 0;
  const lines = listed ? recordLines(record).replace(/^capabilities:/m, "capabilities (queue-time prediction):") : recordLines(record);
  const prediction = record.type === "increment" ? incrementPrediction(record.fields as Fields & { capabilities?: string[]; noneNeeded?: string }) : [];
  return [lines, ...prediction, ...held].join("\n");
}

function incrementPrediction(fields: { capabilities?: string[]; noneNeeded?: string }): string[] {
  const prediction = fields.noneNeeded !== undefined
    ? "Queue-time capability prediction: none needed"
    : (fields.capabilities ?? []).length > 0
      ? undefined
      : "Queue-time capability prediction: not checked";
  return [...(prediction === undefined ? [] : [prediction]), "The taking session claims what it actually needs, including capabilities discovered mid-work."];
}

export async function newestEntryLine(library: Library, id: string): Promise<string[]> {
  const newest = (await library.history({ id, newest: 1 })).at(-1);
  return newest === undefined ? [] : [`Newest history entry: ${newest.seq} (${newest.at}, by ${newest.actor ?? "a writer who gave no name"}); to edit it, name it as read: library edit ${id} … --project ${library.name} --read ${newest.seq}`];
}

function pendingSaid(pending: readonly PendingChange[]): string[] {
  const said = (value: unknown): string => (value === null || value === undefined ? "(none)" : typeof value === "string" ? value : JSON.stringify(value));
  return [
    `pending: ${pending.length} ${pending.length === 1 ? "change" : "changes"}, applied when its branch merges:`,
    ...pending.flatMap((change) => isNew(change) ? waitingSaid(change, pending) : [
      `  ${change.record}  [${change.type}]  read at history entry ${change.base}`,
      ...("retire" in change ? [`    retire: ${change.retire}`] : Object.entries(change.after).map(([field, value]) => `    ${field}: ${said(change.before[field])} -> ${said(value)}`)),
    ]),
  ];
}

function waitingSaid({ record, type, after }: Extract<PendingChange, { after: unknown }>, pending: readonly PendingChange[]): string[] {
  const fresh = pending.filter(isNew);
  if (type === "contract") {
    if (fresh.some((one) => one.record === after["edge"])) return [];
    return [`  ${record}  [contract]  new, on ${String(after["capability"] ?? after["edge"])}: ${String(after["title"])}`];
  }
  return [
    `  ${record}  [edge]  new link`,
    `    from: ${String(after["from"])}`,
    `    to: ${String(after["to"])}`,
    ...(after["description"] === undefined ? [] : [`    description: ${String(after["description"])}`]),
    ...fresh.filter((one) => one.after["edge"] === record).map((one) => `    contract ${one.record}: ${String(one.after["title"])}`),
  ];
}
