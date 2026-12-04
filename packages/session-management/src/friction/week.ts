// Capability 17 · Friction
import type { Library } from "@storytree/library";

import { frictionHome } from "./filing/capture.js";
import { frictionRecords } from "./kind.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export interface FrictionWeek {
  readonly filed: number;
  readonly recurrences: number;
}

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export async function frictionWeek(library: Pick<Library, "list" | "factoryLibrary">, now: Date): Promise<FrictionWeek> {
  const reports = await frictionRecords(frictionHome(library as Library));
  const since = now.getTime() - WEEK_MS;
  const firstDay = dayOf(now.getTime() - 6 * DAY_MS);
  const lastDay = dayOf(now.getTime());
  let filed = 0;
  let recurrences = 0;
  for (const { createdAt, fields } of reports) {
    const at = Date.parse(createdAt);
    if (at >= since && at <= now.getTime()) filed++;
    for (const { date } of fields.reinforcedBy ?? []) if (date >= firstDay && date <= lastDay) recurrences++;
  }
  return { filed, recurrences };
}
