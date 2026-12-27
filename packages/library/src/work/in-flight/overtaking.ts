import type { Pool } from "pg";

import { checkReference, SchemaError, type SchemaRecord, type SchemaRecords } from "../../records/index.js";
import type { Overtake } from "./work-in-flight-types.js";

export interface Overtaking {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly extent: Overtake["extent"];
  readonly noLongerHolds: string;
}

export interface OvertakingMethods {
  overtakenBy(ids: readonly string[]): Promise<ReadonlyMap<string, readonly Overtaking[]>>;
}

export function mergedOvertakes(stored: readonly Overtake[] | undefined, given: readonly Overtake[]): Overtake[] {
  const replaced = new Set(given.map(({ increment }) => increment));
  return [...(stored ?? []).filter(({ increment }) => !replaced.has(increment)), ...given];
}

export async function checkOvertakes(records: SchemaRecords, overtakes: readonly Overtake[] | undefined, self?: string): Promise<void> {
  for (const { increment } of overtakes ?? []) {
    if (increment === self) {
      throw new SchemaError("increment", [{ field: "overtakes", problem: `field "overtakes" names ${increment}, this increment itself: an increment overtakes only earlier ones` }]);
    }
    await checkReference(records, "overtakes", increment, "increment");
  }
}

export async function overtakingAtClose(records: SchemaRecords, { id, fields }: SchemaRecord<"increment">, given: readonly Overtake[] | undefined): Promise<{ overtakes?: Overtake[] }> {
  if (given === undefined) return {};
  await checkOvertakes(records, given, id);
  const overtakes = mergedOvertakes(fields.overtakes, given);
  records.check("increment", { ...fields, overtakes });
  return { overtakes };
}

export function overtakenSaid({ id, title, date, extent, noLongerHolds }: Overtaking): string {
  return `Overtaken ${extent === "whole" ? "whole" : "in part"} by ${id} "${title}", landed ${date}: ${noLongerHolds}`;
}

export function overtakingMethods(pool: Pick<Pool, "query">): OvertakingMethods {
  return {
    async overtakenBy(ids) {
      const found = new Map<string, Overtaking[]>();
      if (ids.length === 0) return found;
      const { rows } = await pool.query<Overtaking & { older: string }>(
        `SELECT entry->>'increment' AS older, newer.id, newer.fields->>'title' AS title, newer.fields->'outcome'->>'date' AS date,
                entry->>'extent' AS extent, entry->>'noLongerHolds' AS "noLongerHolds"
           FROM record AS newer CROSS JOIN LATERAL jsonb_array_elements(newer.fields->'overtakes') AS entry
          WHERE newer.type = 'increment' AND newer.fields->>'status' = 'closed' AND newer.fields->'outcome'->>'disposition' = 'landed'
            AND entry->>'increment' = ANY($1::text[])
          ORDER BY newer.fields->'outcome'->>'date', newer.created_at, newer.id`,
        [ids],
      );
      for (const { older, ...overtaking } of rows) found.set(older, [...(found.get(older) ?? []), overtaking]);
      return found;
    },
  };
}
