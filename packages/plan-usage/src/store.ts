import type { Storytree } from "@storytree/library";

export const PLAN_USAGE_DATABASE = "storytree-plan-usage";

export const PLAN_USAGE_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS plan_usage (
    engine      text NOT NULL,
    machine     text NOT NULL,
    percent     double precision NOT NULL,
    resets_at   timestamptz NOT NULL,
    source      text NOT NULL,
    session     text,
    seen_at     timestamptz NOT NULL,
    PRIMARY KEY (engine, machine)
  )`,
  "ALTER TABLE plan_usage ADD COLUMN IF NOT EXISTS usage_window text NOT NULL DEFAULT 'week'",
  "ALTER TABLE plan_usage ALTER COLUMN usage_window DROP DEFAULT",
  "ALTER TABLE plan_usage DROP CONSTRAINT IF EXISTS plan_usage_pkey",
  "ALTER TABLE plan_usage ADD PRIMARY KEY (engine, usage_window, machine)",
];

export type PlanUsageWindow = "week" | "month" | "five-hours";

export interface PlanUsageReading {
  readonly engine: "claude" | "kimi";
  readonly window: PlanUsageWindow;
  readonly percent: number;
  readonly resetsAt: string;
  readonly source: string;
  readonly machine: string;
  readonly session?: string;
  readonly seenAt: string;
}

export interface PlanUsageDb {
  query<R extends object = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

export function planUsageStore(server: Pick<Storytree, "ownDatabase">): Promise<PlanUsageDb> {
  return server.ownDatabase(PLAN_USAGE_DATABASE, { tables: PLAN_USAGE_SCHEMA, declaredIn: [import.meta.url] });
}

export async function recordReading(db: PlanUsageDb, reading: PlanUsageReading): Promise<void> {
  await db.query(
    `INSERT INTO plan_usage (engine, usage_window, machine, percent, resets_at, source, session, seen_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (engine, usage_window, machine) DO UPDATE SET percent = $4, resets_at = $5, source = $6, session = $7, seen_at = $8`,
    [reading.engine, reading.window, reading.machine, reading.percent, new Date(reading.resetsAt), reading.source, reading.session ?? null, new Date(reading.seenAt)],
  );
}

export async function liveReadings(db: PlanUsageDb, now = new Date()): Promise<PlanUsageReading[]> {
  const { rows } = await db.query<{ engine: PlanUsageReading["engine"]; usage_window: PlanUsageWindow; machine: string; percent: number; resets_at: Date; source: string; session: string | null; seen_at: Date }>(
    `SELECT DISTINCT ON (engine, usage_window) engine, usage_window, machine, percent, resets_at, source, session, seen_at FROM plan_usage
      ORDER BY engine, usage_window, seen_at DESC, machine`,
  );
  return rows
    .filter((row) => row.resets_at.getTime() > now.getTime())
    .map((row) => ({
      engine: row.engine,
      window: row.usage_window,
      percent: row.percent,
      resetsAt: row.resets_at.toISOString(),
      source: row.source,
      machine: row.machine,
      ...(row.session === null ? {} : { session: row.session }),
      seenAt: row.seen_at.toISOString(),
    }));
}
