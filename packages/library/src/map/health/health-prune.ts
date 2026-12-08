import type { Pool } from "pg";

export interface HealthPruneCall {
  readonly keep: readonly string[];
  readonly apply: boolean;
  readonly now?: Date;
}

export interface HealthPruned {
  readonly rows: number;
  readonly bytes: number;
}

export interface HealthPruneMethods {
  pruneHealthRepeats(call: HealthPruneCall): Promise<HealthPruned>;
}

const REASON = "prune repeated health rows older than 24 hours: same state, tests and source as the record's previous row (contract 5.41)";

const REPEATS = `
  WITH marked AS (
    SELECT seq, record_id, action, at, pg_column_size(record_event.*) AS size,
           (record->'fields'->>'state', record->'fields'->'tests', record->'fields'->>'source') IS NOT DISTINCT FROM
           LAG((record->'fields'->>'state', record->'fields'->'tests', record->'fields'->>'source')) OVER (PARTITION BY record_id ORDER BY seq) AS repeat,
           LAG(seq) OVER (PARTITION BY record_id ORDER BY seq) AS before
      FROM record_event
     WHERE type = 'health'
  )
  SELECT seq, size FROM marked
   WHERE repeat AND before IS NOT NULL AND action <> 'created'
     AND at < $1::timestamptz - interval '24 hours'
     AND regexp_replace(record_id, '_[^_]+$', '') <> ALL($2::text[])`;

interface Totals {
  rows: string;
  bytes: string | null;
}

const totals = ({ rows, bytes }: Totals): HealthPruned => ({ rows: Number(rows), bytes: Number(bytes ?? 0) });

export function healthPruneMethods(pool: Pool): HealthPruneMethods {
  return {
    async pruneHealthRepeats({ keep, apply, now }) {
      const at = now ?? new Date();
      const owners = keep.map((contract) => `health_${contract}`);
      const params = [at, owners];
      if (!apply) {
        const { rows } = await pool.query<Totals>(`SELECT count(*) AS rows, sum(size) AS bytes FROM (${REPEATS}) picked`, params);
        return totals(rows[0]!);
      }
      const client = await pool.connect();
      let dropped: Error | undefined;
      const onError = (error: Error): void => {
        dropped = error;
      };
      client.on("error", onError);
      try {
        await client.query("BEGIN");
        await client.query("SELECT record_event_repair($1)", [REASON]);
        const { rows } = await client.query<Totals>(
          `WITH picked AS (${REPEATS}), gone AS (DELETE FROM record_event WHERE seq IN (SELECT seq FROM picked) RETURNING 1)
           SELECT (SELECT count(*) FROM gone) AS rows, (SELECT sum(size) FROM picked) AS bytes`,
          params,
        );
        await client.query("COMMIT");
        return totals(rows[0]!);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw dropped ?? error;
      } finally {
        client.off("error", onError);
        client.release(dropped);
      }
    },
  };
}
