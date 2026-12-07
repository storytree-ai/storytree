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
WITH keepers AS (
  SELECT min(seq) AS seq FROM activity WHERE ${BRANCHED} GROUP BY detail->>'branch'
  UNION
  SELECT max(seq) FROM activity WHERE ${BRANCHED} GROUP BY detail->>'branch'
  UNION
  SELECT max(seq) FROM activity WHERE ${BRANCHED} AND folder IS NOT NULL GROUP BY detail->>'branch', detail->>'machine'
), candidates AS (
  SELECT seq, session, kind, detail->>'call' AS call FROM activity
  WHERE project = $1 AND kind = ANY($2::text[]) AND at < $4::timestamptz AND session <> ALL($3::text[]) AND seq NOT IN (SELECT seq FROM keepers)
), doomed AS (
  SELECT c.seq FROM candidates c
  WHERE NOT (c.kind = 'command-started' AND EXISTS (
    SELECT 1 FROM activity r WHERE r.project = $1 AND r.kind = 'command-run' AND r.session = c.session AND r.detail->>'call' = c.call
      AND r.seq NOT IN (SELECT seq FROM candidates)))
), sized AS (
  SELECT a.seq, a.kind, pg_column_size(a.*) AS bytes FROM activity a WHERE a.seq IN (SELECT seq FROM doomed)
), gone AS (
  DELETE FROM activity WHERE $5::boolean AND seq IN (SELECT seq FROM sized) RETURNING seq
)
SELECT kind, count(*) AS rows, sum(bytes) AS bytes FROM sized GROUP BY kind ORDER BY kind`;

export async function pruneHistory(client: PoolClient, project: string, before: string, apply: boolean, kept: readonly string[]): Promise<Pruned> {
  const { rows } = await client.query<{ kind: string; rows: string; bytes: string }>(PRUNE, [project, HISTORY_KINDS, [...kept], before, apply]);
  const kinds = rows.map((row) => ({ kind: row.kind, rows: Number(row.rows), bytes: Number(row.bytes) }));
  return { before, applied: apply, rows: kinds.reduce((sum, one) => sum + one.rows, 0), bytes: kinds.reduce((sum, one) => sum + one.bytes, 0), kinds };
}
