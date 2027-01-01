import { byCreation, type SchemaRecords } from "../../records/index.js";
import { heldOnOpen } from "../questions/owner-questions.js";
import { noteWaits } from "./waits.js";
import type { ParkedOn } from "./work-in-flight-types.js";
import { arcState } from "./work-snapshot.js";

export async function routedCapabilities(records: SchemaRecords): Promise<Set<string>> {
  return new Set([
    ...(await records.list("increment")).filter(({ fields }) => fields.status !== "closed").flatMap(({ fields }) => fields.capabilities ?? []),
    ...(await records.list("question")).filter(({ fields }) => fields.lifecycle === "settled").flatMap(({ fields }) => fields.unbuilt ?? []),
  ]);
}

export async function parkedCapabilities(records: SchemaRecords, at: Date): Promise<Map<string, ParkedOn[]>> {
  const [arcs, increments, questions] = await Promise.all([
    records.select("arc", ["title", "waits", "parked", "parkedUntil"]),
    records.select("increment", ["arc", "status", "waits", "waitsFor", "heldOn", "outcome", "capabilities"]),
    records.select("question", ["arc", "lifecycle"]),
  ]);
  const of = <T extends { fields: { arc: string } }>(records: readonly T[], arc: string): T[] => records.filter((record) => record.fields.arc === arc);
  const parked = new Map(arcs.filter((arc) => arcState(arc, of(increments, arc.id).sort(byCreation), of(questions, arc.id), at) === "parked").map((arc) => [arc.id, arc.fields.title]));
  const named = new Map<string, { arcs: ParkedOn[]; asks: boolean }>();
  for (const increment of [...increments].sort(byCreation)) {
    if (increment.fields.status === "closed") continue;
    const title = parked.get(increment.fields.arc);
    const asks = title === undefined || noteWaits(increment.fields.waitsFor, at).some(({ releaser, holds }) => holds && releaser === "owner") || heldOnOpen(increment, questions).length > 0;
    for (const capability of increment.fields.capabilities ?? []) {
      const seen = named.get(capability) ?? { arcs: [], asks: false };
      if (title !== undefined && !seen.arcs.some(({ arc }) => arc === increment.fields.arc)) seen.arcs.push({ arc: increment.fields.arc, title });
      named.set(capability, { arcs: seen.arcs, asks: seen.asks || asks });
    }
  }
  return new Map([...named].flatMap(([capability, { arcs, asks }]) => (asks ? [] : [[capability, arcs] as const])));
}
