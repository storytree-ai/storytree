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
  `CREATE TABLE IF NOT EXISTS plan_usage_history (
    engine        text NOT NULL,
    usage_window  text NOT NULL,
    machine       text NOT NULL,
    hour          timestamptz NOT NULL,
    percent       double precision NOT NULL,
    resets_at     timestamptz NOT NULL,
    source        text NOT NULL,
    session       text,
    seen_at       timestamptz NOT NULL,
    PRIMARY KEY (engine, usage_window, machine, hour)
  )`,
];

const HOUR_MS = 3_600_000;

interface ReadingRow {
  engine: PlanUsageReading["engine"];
  usage_window: PlanUsageWindow;
  machine: string;
  percent: number;
  resets_at: Date;
  source: string;
  session: string | null;
  seen_at: Date;
}

const toReading = (row: ReadingRow): PlanUsageReading => ({
  engine: row.engine,
  window: row.usage_window,
  percent: row.percent,
  resetsAt: row.resets_at.toISOString(),
  source: row.source,
  machine: row.machine,
  ...(row.session === null ? {} : { session: row.session }),
  seenAt: row.seen_at.toISOString(),
});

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
  const resetsAt = new Date(reading.resetsAt);
  const seenAt = new Date(reading.seenAt);
  const hour = new Date(Math.floor(seenAt.getTime() / HOUR_MS) * HOUR_MS);
  const values = [reading.engine, reading.window, reading.machine, reading.percent, resetsAt, reading.source, reading.session ?? null, seenAt];
  await db.query(
    `INSERT INTO plan_usage (engine, usage_window, machine, percent, resets_at, source, session, seen_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (engine, usage_window, machine) DO UPDATE SET percent = $4, resets_at = $5, source = $6, session = $7, seen_at = $8`,
    values,
  );
  await db.query(
    `INSERT INTO plan_usage_history (engine, usage_window, machine, percent, resets_at, source, session, seen_at, hour) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (engine, usage_window, machine, hour) DO UPDATE SET percent = $4, resets_at = $5, source = $6, session = $7, seen_at = $8
      WHERE plan_usage_history.seen_at <= $8`,
    [...values, hour],
  );
}

export async function liveReadings(db: PlanUsageDb, now = new Date()): Promise<PlanUsageReading[]> {
  const { rows } = await db.query<ReadingRow>(
    `SELECT DISTINCT ON (engine, usage_window) engine, usage_window, machine, percent, resets_at, source, session, seen_at FROM plan_usage
      ORDER BY engine, usage_window, seen_at DESC, machine`,
  );
  return rows.filter((row) => row.resets_at.getTime() > now.getTime()).map(toReading);
}

export interface ReadingHistoryFilter {
  readonly engine?: PlanUsageReading["engine"];
  readonly window?: PlanUsageWindow;
  readonly since?: Date;
}

export async function readingHistory(db: PlanUsageDb, filter: ReadingHistoryFilter = {}): Promise<PlanUsageReading[]> {
  const { rows } = await db.query<ReadingRow>(
    `SELECT engine, usage_window, machine, percent, resets_at, source, session, seen_at FROM plan_usage_history
      WHERE ($1::text IS NULL OR engine = $1) AND ($2::text IS NULL OR usage_window = $2) AND ($3::timestamptz IS NULL OR seen_at >= $3)
      ORDER BY seen_at, machine`,
    [filter.engine ?? null, filter.window ?? null, filter.since ?? null],
  );
  return rows.map(toReading);
}
