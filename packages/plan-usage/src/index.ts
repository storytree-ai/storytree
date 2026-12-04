import { hostname } from "node:os";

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
];

export interface PlanUsageReading {
  readonly engine: "claude" | "kimi";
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

const CLAUDE_SOURCE = "Claude Code status line";

const objectIn = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

export async function recordClaudeStatusLine(db: PlanUsageDb, input: unknown, { machine = hostname(), now = new Date() }: { machine?: string; now?: Date } = {}): Promise<boolean> {
  const week = objectIn(objectIn(input, "rate_limits"), "seven_day");
  const percent = objectIn(week, "used_percentage");
  const resets = objectIn(week, "resets_at");
  if (typeof percent !== "number" || !(percent >= 0 && percent <= 100)) return false;
  if (typeof resets !== "number" || !Number.isFinite(resets) || resets <= 0) return false;
  const session = objectIn(input, "session_id");
  await db.query(
    `INSERT INTO plan_usage (engine, machine, percent, resets_at, source, session, seen_at) VALUES ('claude', $1, $2, $3, $4, $5, $6)
      ON CONFLICT (engine, machine) DO UPDATE SET percent = $2, resets_at = $3, source = $4, session = $5, seen_at = $6`,
    [machine, percent, new Date(resets * 1000), CLAUDE_SOURCE, typeof session === "string" && session !== "" ? session : null, now],
  );
  return true;
}

export async function liveReadings(db: PlanUsageDb, now = new Date()): Promise<PlanUsageReading[]> {
  const { rows } = await db.query<{ engine: PlanUsageReading["engine"]; machine: string; percent: number; resets_at: Date; source: string; session: string | null; seen_at: Date }>(
    `SELECT DISTINCT ON (engine) engine, machine, percent, resets_at, source, session, seen_at FROM plan_usage
      ORDER BY engine, seen_at DESC, machine`,
  );
  return rows
    .filter((row) => row.resets_at.getTime() > now.getTime())
    .map((row) => ({
      engine: row.engine,
      percent: row.percent,
      resetsAt: row.resets_at.toISOString(),
      source: row.source,
      machine: row.machine,
      ...(row.session === null ? {} : { session: row.session }),
      seenAt: row.seen_at.toISOString(),
    }));
}
