import type { Line, LineKind } from "@storytree/library";
import { leaveAfterMs } from "@storytree/project-and-caller";

import type { ActivityLog, LogReads } from "../activity/activity-log.js";
import { ABOUT_OTHERS, PLACING_ONLY, ROW } from "../activity/bounded.js";
import { standing } from "../claims/standing.js";
import { holdersOf, LONGEST_COMMAND_MS } from "../fold/readings.js";

const MACHINE_STARTS = `SELECT DISTINCT ON (detail->>'machine') seq FROM activity WHERE project = $1 AND kind = 'machine-started'
    ORDER BY detail->>'machine', (detail->>'startedAt')::timestamptz DESC, seq DESC`;

export const FOLD_LINES = `
WITH own AS (
  SELECT seq, session, at, kind, folder, harness, source, detail->>'branch' AS branch, detail->>'machine' AS machine,
    detail->>'how' AS how, detail->>'call' AS call
  FROM activity WHERE project = $1 AND session = ANY($2::text[])
), unfinished AS (
  SELECT s.seq, s.session FROM own s
  WHERE s.kind = 'command-started' AND s.at >= $3::timestamptz
    AND NOT EXISTS (SELECT 1 FROM own r WHERE r.kind = 'command-run' AND r.session = s.session AND r.call = s.call)
), placed AS (
  SELECT min(seq) AS seq FROM own GROUP BY session, folder, branch, machine, harness, source, kind = ANY($4::text[])
  UNION
  SELECT max(seq) FROM own GROUP BY session, folder, branch, machine, harness, source, kind = ANY($4::text[])
), picked AS (
  SELECT seq, false AS whole FROM placed
  UNION ALL
  SELECT r.seq, false FROM own s JOIN own r ON r.kind = 'command-run' AND r.session = s.session AND r.call = s.call
  WHERE s.kind = 'command-started' AND s.seq IN (SELECT seq FROM placed)
  UNION ALL
  SELECT seq, true FROM (
    SELECT DISTINCT ON (session, kind, kind = 'session-started' AND how = 'compact') seq FROM own
    WHERE kind IN ('prompt-submitted', 'turn-ended', 'session-ended', 'session-started', 'closed-out', 'session-named', 'claimed')
    ORDER BY session, kind, kind = 'session-started' AND how = 'compact', seq DESC) AS latest
  UNION ALL
  SELECT seq, true FROM (
    SELECT DISTINCT ON (session) seq FROM own WHERE kind = 'session-started' AND folder IS NOT NULL ORDER BY session, seq) AS first_start
  UNION ALL
  SELECT seq, true FROM unfinished
  UNION ALL
  SELECT o.seq, true FROM own o JOIN (SELECT session, min(seq) AS first FROM unfinished GROUP BY session) u ON u.session = o.session AND o.seq > u.first
  WHERE o.kind IN ('turn-ended', 'session-started', 'session-ended')
  UNION ALL
  SELECT seq, true FROM (
    SELECT DISTINCT ON (coalesce(detail->>'of', detail->>'branch')) seq FROM activity
    WHERE project = $1 AND kind IN ('branch-state', 'merged')
      AND coalesce(detail->>'of', detail->>'branch') IN (SELECT branch FROM own WHERE kind <> ALL($4::text[]) AND branch IS NOT NULL)
    ORDER BY coalesce(detail->>'of', detail->>'branch'), seq DESC) AS branches
  UNION ALL
  SELECT seq, true FROM (
    SELECT DISTINCT ON (kind = 'session-described', detail->>'of') seq FROM activity
    WHERE project = $1 AND kind IN ('session-archived', 'session-unarchived', 'session-described') AND detail->>'of' = ANY($2::text[])
    ORDER BY kind = 'session-described', detail->>'of', seq DESC) AS apps
  UNION ALL
  SELECT seq, true FROM (${MACHINE_STARTS}) AS starts
)
SELECT a.${ROW.split(", ").join(", a.")},
  CASE WHEN p.whole THEN a.detail
       WHEN a.kind = 'file-edited' THEN (a.detail - $5::text[]) || '{"files": []}'::jsonb
       ELSE a.detail - $5::text[] END AS detail
FROM (SELECT seq, bool_or(whole) AS whole FROM picked GROUP BY seq) p JOIN activity a ON a.seq = p.seq
ORDER BY a.seq`;

export const STATE_LINES = `
WITH own AS (
  SELECT seq, session, at, kind, detail->>'how' AS how, detail->>'call' AS call FROM activity
  WHERE project = $1 AND kind <> ALL($4::text[])
    AND session IN (SELECT session FROM activity WHERE project = $1 AND at >= $2::timestamptz AND kind <> ALL($4::text[]))
), unfinished AS (
  SELECT s.seq, s.session FROM own s
  WHERE s.kind = 'command-started' AND s.at >= $3::timestamptz
    AND NOT EXISTS (SELECT 1 FROM own r WHERE r.kind = 'command-run' AND r.session = s.session AND r.call = s.call)
), last_lines AS (
  SELECT DISTINCT ON (session) seq, session, kind, call FROM own ORDER BY session, seq DESC
), picked AS (
  SELECT seq, false AS whole FROM last_lines
  UNION ALL
  SELECT r.seq, false FROM last_lines s JOIN own r ON r.kind = 'command-run' AND r.session = s.session AND r.call = s.call
  WHERE s.kind = 'command-started'
  UNION ALL
  SELECT seq, false FROM (
    SELECT DISTINCT ON (session, kind, kind = 'session-started' AND how = 'compact') seq FROM own
    WHERE kind IN ('prompt-submitted', 'turn-ended', 'session-ended', 'session-started')
    ORDER BY session, kind, kind = 'session-started' AND how = 'compact', seq DESC) AS latest
  UNION ALL
  SELECT seq, true FROM unfinished
  UNION ALL
  SELECT o.seq, false FROM own o JOIN (SELECT session, min(seq) AS first FROM unfinished GROUP BY session) u ON u.session = o.session AND o.seq > u.first
  WHERE o.kind IN ('turn-ended', 'session-started', 'session-ended')
  UNION ALL
  SELECT seq, true FROM (${MACHINE_STARTS}) AS starts
)
SELECT a.${ROW.split(", ").join(", a.")},
  CASE WHEN p.whole THEN a.detail
       WHEN a.kind = 'file-edited' THEN (a.detail - $5::text[]) || '{"files": []}'::jsonb
       ELSE a.detail - $5::text[] END AS detail
FROM (SELECT seq, bool_or(whole) AS whole FROM picked GROUP BY seq) p JOIN activity a ON a.seq = p.seq
ORDER BY a.seq`;

export const SESSIONS_IN_VIEW = `
WITH branch_states AS (
  SELECT DISTINCT ON (coalesce(detail->>'of', detail->>'branch')) coalesce(detail->>'of', detail->>'branch') AS branch, at, kind, detail->>'open' AS open
  FROM activity WHERE project = $1 AND kind IN ('branch-state', 'merged')
  ORDER BY coalesce(detail->>'of', detail->>'branch'), seq DESC
), pairs AS (
  SELECT DISTINCT session, detail->>'branch' AS branch FROM activity
  WHERE project = $1 AND kind <> ALL($3::text[]) AND detail ? 'branch' AND detail->>'branch' NOT IN ('main', 'master')
), closes AS (
  SELECT DISTINCT ON (session) session, seq, detail->>'safe' AS safe, detail->>'running' AS running
  FROM activity WHERE project = $1 AND kind = 'closed-out' ORDER BY session, seq DESC
), records AS (
  SELECT DISTINCT ON (detail->>'of') detail->>'of' AS session, kind FROM activity
  WHERE project = $1 AND kind IN ('session-archived', 'session-unarchived') ORDER BY detail->>'of', seq DESC
)
SELECT session FROM activity WHERE project = $1 AND at >= $2::timestamptz AND kind <> ALL($3::text[])
UNION
SELECT p.session FROM pairs p LEFT JOIN branch_states b ON b.branch = p.branch
WHERE b.branch IS NULL OR (b.kind = 'branch-state' AND b.open = 'true') OR b.at >= $2::timestamptz
UNION
SELECT c.session FROM closes c
WHERE NOT EXISTS (SELECT 1 FROM activity r WHERE r.project = $1 AND r.session = c.session AND r.seq > c.seq
    AND (r.kind IN ('claimed', 'prompt-submitted') OR (r.kind = 'session-started' AND r.detail->>'how' IS DISTINCT FROM 'compact')))
  AND (c.safe IS DISTINCT FROM 'true' OR c.running IS DISTINCT FROM '0'
    OR EXISTS (SELECT 1 FROM activity t WHERE t.project = $1 AND t.session = c.session AND t.seq > c.seq AND t.kind = 'turn-ended' AND (t.detail->>'background')::int > 0))
UNION
SELECT session FROM records WHERE kind = 'session-unarchived'`;

export function foldLines(reads: LogReads, sessions: readonly string[], commandsSince: string): Promise<Line[]> {
  if (sessions.length === 0) return Promise.resolve([]);
  return reads.read({ text: FOLD_LINES, values: [[...sessions], commandsSince, ABOUT_OTHERS, PLACING_ONLY] });
}

export function stateLines(reads: LogReads, activeSince: string, commandsSince: string): Promise<Line[]> {
  return reads.read({ text: STATE_LINES, values: [activeSince, commandsSince, ABOUT_OTHERS, PLACING_ONLY] });
}

export function sessionsInView(reads: LogReads, since: string): Promise<string[]> {
  return reads.readSessions({ text: SESSIONS_IN_VIEW, values: [since, ABOUT_OTHERS] });
}

export function sessionLines(reads: LogReads, sessions: readonly string[], { now = new Date() }: { now?: Date } = {}): Promise<Line[]> {
  return foldLines(reads, sessions, new Date(now.getTime() - LONGEST_COMMAND_MS - 60_000).toISOString());
}

export function keptSessions(before: string): (reads: LogReads) => Promise<string[]> {
  return async (reads) => {
    const views = await sessionsInView(reads, before);
    const holders = holdersOf(await standing(reads));
    return [...new Set([...views, ...holders])];
  };
}

export interface StartOptions {
  readonly kinds: readonly LineKind[];
  readonly now?: Date;
  readonly leaveMs?: number;
}

export interface LinesStart {
  lines: Line[];
  sessions: Line[];
  claims: Line[];
  cursor: number;
}

export async function start(log: Pick<ActivityLog, "reading" | "lines" | "cursor">, project: string, { kinds, now = new Date(), leaveMs = leaveAfterMs() }: StartOptions): Promise<LinesStart> {
  const reads = log.reading(project);
  const cursor = await log.cursor(project);
  const upTo = (lines: readonly Line[]) => lines.filter((line) => line.seq <= cursor);
  const [lines, claims] = await Promise.all([log.lines(project, { kinds }), standing(reads)]);
  const inView = await sessionsInView(reads, new Date(now.getTime() - Math.max(leaveMs, LONGEST_COMMAND_MS)).toISOString());
  const sessions = await sessionLines(reads, [...new Set([...inView, ...holdersOf(claims)])], { now });
  return { lines: upTo(lines), sessions: upTo(sessions), claims: upTo(claims), cursor };
}
