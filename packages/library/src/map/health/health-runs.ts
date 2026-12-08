import type { Pool } from "pg";

import type { HealthSource, HealthState } from "./health-record.js";

export interface HealthRunVerdict {
  readonly contract: string;
  readonly state: HealthState;
  readonly note?: string;
}

export interface NewHealthRun {
  readonly commit: string;
  readonly by: string;
  readonly source?: HealthSource;
  readonly run?: string;
  readonly verdicts: readonly HealthRunVerdict[];
}

export interface HealthRun extends NewHealthRun {
  readonly at: string;
}

export interface HealthRunMethods {
  recordHealthRun(run: NewHealthRun): Promise<HealthRun>;
  healthRuns(contracts: readonly string[]): Promise<HealthRun[]>;
}

interface HealthRunRow {
  commit: string;
  at: Date;
  by: string;
  source: HealthSource | null;
  run: string | null;
  verdicts: HealthRunVerdict[];
}

const compact = ({ contract, state, note }: HealthRunVerdict): HealthRunVerdict => ({ contract, state, ...(note === undefined ? {} : { note }) });

function runOf({ commit, at, by, source, run, verdicts }: HealthRunRow): HealthRun {
  return { commit, at: new Date(at).toISOString(), by, ...(source === null ? {} : { source }), ...(run === null ? {} : { run }), verdicts };
}

export function healthRunMethods(pool: Pool): HealthRunMethods {
  return {
    async recordHealthRun({ commit, by, source, run, verdicts }) {
      const kept = verdicts.map(compact);
      const at = new Date();
      await pool.query("INSERT INTO health_run (commit, at, by, source, run, verdicts) VALUES ($1, $2, $3, $4, $5, $6::jsonb)", [commit, at, by, source ?? null, run ?? null, JSON.stringify(kept)]);
      return { commit, at: at.toISOString(), by, ...(source === undefined ? {} : { source }), ...(run === undefined ? {} : { run }), verdicts: kept };
    },
    async healthRuns(contracts) {
      if (contracts.length === 0) return [];
      const { rows } = await pool.query<HealthRunRow>(
        `SELECT r.commit, r.at, r.by, r.source, r.run, v.verdicts
           FROM health_run r
           CROSS JOIN LATERAL (
             SELECT jsonb_agg(e.verdict ORDER BY e.position) AS verdicts
               FROM jsonb_array_elements(r.verdicts) WITH ORDINALITY AS e(verdict, position)
              WHERE e.verdict->>'contract' = ANY($1::text[])
           ) v
          WHERE v.verdicts IS NOT NULL
          ORDER BY r.seq`,
        [[...contracts]],
      );
      return rows.map(runOf);
    },
  };
}
