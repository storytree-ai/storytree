import type { Pool } from "pg";


export interface Started {
  readonly head?: string | undefined;
  readonly hook?: { readonly ok: boolean; readonly error?: string | undefined } | undefined;
  readonly library?: { readonly reachable: boolean; readonly error?: string | undefined } | undefined;
}

export interface Beat {
  readonly at: string;
  readonly ended?: string;
  readonly lane?: true;
  readonly started?: Started;
}

export const BEATS_SCHEMA_FILE = import.meta.url;

export const BEATS_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS session_beats (
    project  text NOT NULL,
    session  text NOT NULL,
    beat_at  timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,
    PRIMARY KEY (project, session)
  )`,
  `ALTER TABLE session_beats ADD COLUMN IF NOT EXISTS lane boolean NOT NULL DEFAULT false`,
  `ALTER TABLE session_beats ADD COLUMN IF NOT EXISTS increment text`,
  `ALTER TABLE session_beats ADD COLUMN IF NOT EXISTS started jsonb`,
];

export interface IncrementBeat extends Beat {
  readonly session: string;
}

export interface SessionBeats {
  beat(project: string, session: string, options?: { ended?: boolean; lane?: boolean; increment?: string; started?: Started }): Promise<void>;
  of(project: string, sessions: readonly string[]): Promise<Map<string, Beat>>;
  ofIncrements(project: string, increments: readonly string[]): Promise<Map<string, IncrementBeat>>;
}

interface Queries {
  query<R extends object>(text: string, values: unknown[]): Promise<{ rows: R[] }>;
}

export class PgSessionBeats implements SessionBeats {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async beat(project: string, session: string, options: { ended?: boolean; lane?: boolean; increment?: string; started?: Started } = {}): Promise<void> {
    await this.#pool.query(
      `INSERT INTO session_beats (project, session, ended_at, lane, increment, started) VALUES ($1, $2, CASE WHEN $3 THEN now() END, $4, $5, $6::jsonb)
        ON CONFLICT (project, session) DO UPDATE SET beat_at = now(), ended_at = EXCLUDED.ended_at, lane = EXCLUDED.lane,
          increment = COALESCE(EXCLUDED.increment, session_beats.increment),
          started = COALESCE(session_beats.started, EXCLUDED.started)`,
      [project, session, options.ended === true, options.lane === true, options.increment ?? null, options.started === undefined ? null : JSON.stringify(options.started)],
    );
  }

  of(project: string, sessions: readonly string[]): Promise<Map<string, Beat>> {
    return beatsOf(this.#pool, project, sessions);
  }

  async ofIncrements(project: string, increments: readonly string[]): Promise<Map<string, IncrementBeat>> {
    if (increments.length === 0) return new Map();
    const { rows } = await this.#pool.query<{ increment: string; session: string; beat_at: Date; ended_at: Date | null; lane: boolean; started: Started | null }>(
      `SELECT DISTINCT ON (increment) increment, session, beat_at, ended_at, lane, started FROM session_beats
        WHERE project = $1 AND increment = ANY($2::text[]) ORDER BY increment, beat_at DESC`,
      [project, increments],
    );
    return new Map(rows.map((row) => [row.increment, {
      session: row.session,
      at: row.beat_at.toISOString(),
      ...(row.ended_at === null ? {} : { ended: row.ended_at.toISOString() }),
      ...(row.lane ? { lane: true as const } : {}),
      ...(row.started === null ? {} : { started: row.started }),
    }]));
  }
}

export async function beatsOf(db: Queries, project: string, sessions: readonly string[]): Promise<Map<string, Beat>> {
  if (sessions.length === 0) return new Map();
  const { rows } = await db.query<{ session: string; beat_at: Date; ended_at: Date | null; lane: boolean; started: Started | null }>(
    "SELECT session, beat_at, ended_at, lane, started FROM session_beats WHERE project = $1 AND session = ANY($2::text[])",
    [project, sessions],
  );
  return new Map(rows.map((row) => [row.session, {
    at: row.beat_at.toISOString(),
    ...(row.ended_at === null ? {} : { ended: row.ended_at.toISOString() }),
    ...(row.lane ? { lane: true as const } : {}),
    ...(row.started === null ? {} : { started: row.started }),
  }]));
}
