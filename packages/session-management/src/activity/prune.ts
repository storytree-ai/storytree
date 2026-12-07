import type { PoolClient } from "pg";

export interface Pruned {
  readonly before: string;
  readonly applied: boolean;
  readonly rows: number;
  readonly bytes: number;
  readonly kinds: readonly { readonly kind: string; readonly rows: number; readonly bytes: number }[];
}

const HISTORY_KINDS = ["command-started", "command-run", "door-answered", "usage-measured", "file-edited", "hook-times", "tool-requested", "tool-called", "subagent-started", "subagent-ended", "note-read", "outside-text-read"];

const BRANCHED = "project = $1 AND detail ? 'branch' AND kind <> 'merged' AND detail->>'branch' NOT IN ('main', 'master')";

const PRUNE = `
WITH kept AS MATERIALIZED (
  SELECT DISTINCT unnest($3::text[]) AS session
), keepers AS MATERIALIZED (
  SELECT min(seq) AS seq FROM activity WHERE ${BRANCHED} GROUP BY detail->>'branch'
  UNION
  SELECT max(seq) FROM activity WHERE ${BRANCHED} GROUP BY detail->>'branch'
  UNION
  SELECT max(seq) FROM activity WHERE ${BRANCHED} AND folder IS NOT NULL GROUP BY detail->>'branch', detail->>'machine'
), candidates AS MATERIALIZED (
  SELECT a.seq, a.session, a.kind, a.detail->>'call' AS call FROM activity a
  WHERE a.project = $1 AND a.kind = ANY($2::text[]) AND a.at < $4::timestamptz AND NOT EXISTS (SELECT 1 FROM kept s WHERE s.session = a.session)
    AND NOT EXISTS (SELECT 1 FROM keepers k WHERE k.seq = a.seq)
), started_kept AS (
  SELECT DISTINCT c.seq FROM candidates c
  JOIN activity r ON r.project = $1 AND r.kind = 'command-run' AND r.session = c.session AND r.detail->>'call' = c.call
  LEFT JOIN candidates c2 ON c2.seq = r.seq
  WHERE c.kind = 'command-started' AND c2.seq IS NULL
), sized AS MATERIALIZED (
  SELECT a.seq, a.kind, pg_column_size(a.*) AS bytes FROM candidates c
  JOIN activity a ON a.seq = c.seq
  LEFT JOIN started_kept s ON s.seq = c.seq
  WHERE s.seq IS NULL
), gone AS (
  DELETE FROM activity d USING sized z WHERE $5::boolean AND d.seq = z.seq RETURNING d.seq
)
SELECT kind, count(*) AS rows, sum(bytes) AS bytes FROM sized GROUP BY kind ORDER BY kind`;

export async function pruneHistory(client: PoolClient, project: string, before: string, apply: boolean, kept: readonly string[]): Promise<Pruned> {
  const { rows } = await client.query<{ kind: string; rows: string; bytes: string }>(PRUNE, [project, HISTORY_KINDS, [...kept], before, apply]);
  const kinds = rows.map((row) => ({ kind: row.kind, rows: Number(row.rows), bytes: Number(row.bytes) }));
  return { before, applied: apply, rows: kinds.reduce((sum, one) => sum + one.rows, 0), bytes: kinds.reduce((sum, one) => sum + one.bytes, 0), kinds };
}
