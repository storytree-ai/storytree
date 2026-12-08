import type { NewLine } from "@storytree/library";
import type { PoolClient } from "pg";

import type { Earlier } from "./activity-log.js";

export const EVENT_WINDOW = "2 minutes";

function sameKey(line: NewLine): string {
  const { session, harness, source, kind, folder, ...detail } = line;
  const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
    : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, field]) => [key, sorted(field)])) : value;
  return JSON.stringify([session, harness ?? null, source, kind, folder ?? null, sorted(detail)]);
}

export async function insertMany(client: PoolClient, project: string, earlier: readonly Earlier[]): Promise<void> {
  const causes = [...new Set(earlier.flatMap(({ line }) => (line.causedBy === undefined ? [] : [line.causedBy])))];
  if (causes.length > 0) {
    const { rows } = await client.query<{ seq: string }>("SELECT seq FROM activity WHERE project = $1 AND seq = ANY($2::bigint[])", [project, causes]);
    const found = new Set(rows.map((row) => Number(row.seq)));
    const missing = causes.find((cause) => !found.has(cause));
    if (missing !== undefined) throw new Error(`the activity log refused a line: its cause, line ${missing}, is not a line of ${project}'s log`);
  }
  let run: Earlier[] = [];
  const seen = new Set<string>();
  const ways = new Map<string, Set<string>>();
  for (const entry of earlier) {
    const same = `${sameKey(entry.line)}@${Date.parse(entry.at)}`;
    const other = entry.event === undefined ? false : [...(ways.get(entry.event.key) ?? [])].some((via) => via !== entry.event!.via);
    if (seen.has(same) || other) {
      await insertRun(client, project, run);
      run = [];
      seen.clear();
      ways.clear();
    }
    run.push(entry);
    seen.add(same);
    if (entry.event !== undefined) ways.set(entry.event.key, (ways.get(entry.event.key) ?? new Set()).add(entry.event.via));
  }
  await insertRun(client, project, run);
}

async function insertRun(client: PoolClient, project: string, run: readonly Earlier[]): Promise<void> {
  if (run.length === 0) return;
  const column = (pick: (entry: Earlier) => string | null) => run.map(pick);
  const detail = (line: NewLine): string => {
    const { session: _session, harness: _harness, source: _source, kind: _kind, folder: _folder, ...rest } = line;
    return JSON.stringify(rest);
  };
  const like = (a: string) => `${a}.session = b.session AND ${a}.harness IS NOT DISTINCT FROM b.harness AND ${a}.source = b.source AND ${a}.kind = b.kind
    AND ${a}.folder IS NOT DISTINCT FROM b.folder AND ${a}.detail IN (b.detail, b.stored)`;
  const started = new Set<string>();
  const strip = run.map(({ line }) => {
    const { call, command } = line as { call?: unknown; command?: unknown };
    if (typeof call !== "string" || typeof command !== "string") return false;
    const key = JSON.stringify([line.session, call, command]);
    if (line.kind === "command-started") started.add(key);
    return line.kind === "command-run" && started.has(key);
  });
  await client.query(
    `INSERT INTO activity (project, session, harness, source, kind, folder, detail, at, event, event_via)
     SELECT $1, b.session, b.harness, b.source, b.kind, b.folder, b.stored, b.at, b.event, b.event_via
       FROM (SELECT u.*, CASE WHEN u.strip OR (u.kind = 'command-run' AND u.detail ? 'call' AND u.detail ? 'command' AND EXISTS (
                SELECT 1 FROM activity s WHERE s.project = $1 AND s.session = u.session AND s.kind = 'command-started'
                  AND s.detail->>'call' = u.detail->>'call' AND s.detail->>'command' = u.detail->>'command'))
              THEN u.detail - 'command'::text ELSE u.detail END AS stored
              FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::timestamptz[], $9::text[], $10::text[], $11::boolean[])
                WITH ORDINALITY AS u(session, harness, source, kind, folder, detail, at, event, event_via, strip, ord)) AS b
      WHERE NOT EXISTS (SELECT 1 FROM activity a WHERE a.project = $1 AND ${like("a")} AND a.at = b.at)
        AND (b.event IS NULL OR NOT EXISTS (SELECT 1 FROM activity a WHERE a.project = $1 AND a.event = b.event AND a.event_via <> b.event_via AND ${like("a")}
          AND a.at BETWEEN b.at - interval '${EVENT_WINDOW}' AND b.at + interval '${EVENT_WINDOW}'))
      ORDER BY b.ord`,
    [
      project,
      column(({ line }) => line.session),
      column(({ line }) => line.harness ?? null),
      column(({ line }) => line.source),
      column(({ line }) => line.kind),
      column(({ line }) => line.folder ?? null),
      column(({ line }) => detail(line)),
      column(({ at }) => at),
      column(({ event }) => event?.key ?? null),
      column(({ event }) => event?.via ?? null),
      strip,
    ],
  );
}
