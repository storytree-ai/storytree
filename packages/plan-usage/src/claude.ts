import { hostname } from "node:os";

import { recordReading, type PlanUsageDb } from "./store.js";

const CLAUDE_SOURCE = "Claude Code status line";

const objectIn = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

export async function recordClaudeStatusLine(db: PlanUsageDb, input: unknown, { machine = hostname(), now = new Date() }: { machine?: string; now?: Date } = {}): Promise<boolean> {
  const week = objectIn(objectIn(input, "rate_limits"), "seven_day");
  const percent = objectIn(week, "used_percentage");
  const resets = objectIn(week, "resets_at");
  if (typeof percent !== "number" || !(percent >= 0 && percent <= 100)) return false;
  if (typeof resets !== "number" || !(resets > 0) || Number.isNaN(new Date(resets * 1000).getTime())) return false;
  const session = objectIn(input, "session_id");
  await recordReading(db, {
    engine: "claude",
    window: "week",
    percent,
    resetsAt: new Date(resets * 1000).toISOString(),
    source: CLAUDE_SOURCE,
    machine,
    ...(typeof session === "string" && session !== "" ? { session } : {}),
    seenAt: now.toISOString(),
  });
  return true;
}
