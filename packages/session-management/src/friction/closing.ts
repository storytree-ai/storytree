// Capability 17 · Friction
import type { ClosedIncrement, FieldsOf, StoryPart } from "@storytree/library";

import { frictionKinds } from "./kind.js";

const stampOf = (increment: string, pr: string | undefined): string => {
  if (pr === undefined) return increment;
  return /^\d+$/.test(pr) ? `#${pr}` : pr;
};

async function onIncrementClosed({ increment, close, previous, records, options }: ClosedIncrement): Promise<void> {
  const remedies = increment.fields.remedies ?? [];
  if (remedies.length === 0) return;
  const landedBefore = previous?.disposition === "landed";
  if (close.disposition === "landed" && landedBefore) return;
  const stamp = stampOf(increment.id, close.pr);
  const elsewhere = close.disposition === "landed" ? new Set<string>() : new Set(
    (await records.select("increment", ["remedies"], { not: { status: "closed" } }))
      .filter(({ id }) => id !== increment.id)
      .flatMap(({ fields }) => fields.remedies ?? []),
  );
  const write = { ...options, reason: `increment ${increment.id} closed ${close.disposition} (ADR-1016 D2)` };
  const undoing = landedBefore ? stampOf(increment.id, previous?.pr) : undefined;
  for (const id of remedies) {
    const report = await records.get(id);
    if (report === null || report.type !== "friction") continue;
    const { state, route, dischargedBy } = report.fields as FieldsOf<"friction">;
    if (close.disposition === "landed") {
      if (state !== "resolved") await records.edit(id, { state: "resolved", dischargedBy: stamp }, write);
      continue;
    }
    const owed = undoing === undefined ? state === "routed" : state === "resolved" && dischargedBy === undoing;
    if (!owed) continue;
    const reopen = elsewhere.has(id) && route !== undefined
      ? { state: "routed" as const, dischargedBy: undefined }
      : { state: "open" as const, route: undefined, routeReason: undefined, dischargedBy: undefined };
    await records.edit(id, reopen, write);
  }
}

export const frictionParts: readonly StoryPart[] = [...frictionKinds, { remedies: "friction", onIncrementClosed }];
