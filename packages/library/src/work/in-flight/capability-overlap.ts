import type { SchemaRecords } from "../../records/index.js";
import { listedSaid, type OpenListing } from "./work-in-flight-types.js";

export async function openListing(records: SchemaRecords, capabilities: readonly string[], except?: string): Promise<OpenListing[]> {
  if (capabilities.length === 0) return [];
  const open = await records.select("increment", ["title", "arc", "capabilities"], { not: { status: "closed" } });
  return open
    .filter((other) => other.id !== except)
    .map((other) => ({ increment: other.id, title: other.fields.title, arc: other.fields.arc, capabilities: capabilities.filter((id) => (other.fields.capabilities ?? []).includes(id)) }))
    .filter((other) => other.capabilities.length > 0);
}

export async function checkCapabilityOverlap(records: SchemaRecords, waits: readonly { on: string }[], capabilities: readonly string[]): Promise<void> {
  const stored = new Map((await records.select("increment", ["waits"], { not: { status: "closed" } })).map((open) => [open.id, (open.fields.waits ?? []).map(({ on }) => on)]));
  const follows = new Set(waits.map(({ on }) => on));
  for (const id of follows) for (const on of stored.get(id) ?? []) if (stored.has(on)) follows.add(on);
  const shared = (await openListing(records, capabilities)).filter((other) => !follows.has(other.increment) && !other.capabilities.every((capability) => follows.has(capability)));
  if (shared.length > 0) {
    const busy = [...new Set(shared.flatMap((other) => other.capabilities))];
    const claims = busy.map((capability) => `${capability}'s claim`).join(" and ");
    throw new RangeError(`refused: ${shared.map(listedSaid).join("; ")}: route this work to the increment it belongs to, or, if it follows one, queue it waiting on each it follows, or, if it waits only for a capability, on ${claims} (--waits-on ${busy.join(",")}, or waits_on for the tool)`);
  }
}
