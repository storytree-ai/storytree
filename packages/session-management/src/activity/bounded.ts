import { ENDING_KINDS_SQL, ENDS_STANDING_ON_ID, ENDS_STANDING_ON_UNDER } from "../claims/endings.js";
import type { LineKind } from "@storytree/library";

export interface LineFilter {
  readonly kinds?: readonly LineKind[];
  readonly sessions?: readonly string[];
  readonly after?: number;
  readonly since?: string;
  readonly until?: string;
  readonly where?: Readonly<Record<string, string | readonly string[] | null>>;
  readonly has?: readonly string[];
  readonly within?: readonly string[];
  readonly latestBy?: readonly string[];
  readonly newest?: number;
  readonly oldest?: number;
  readonly omit?: readonly string[];
}

const ROW = "seq, project, at, session, harness, source, kind, folder";
const COLUMN_FIELDS = new Set(["session", "harness", "source", "kind", "folder"]);
const ABOUT_OTHERS = ["merged", "branch-state", "main-state", "session-archived", "session-unarchived", "session-described", "machine-started", "hook-times", "usage-measured", "turn-failed", "ci-rerun", "queue-red", "lane-failed", "lane-reoffered", "pool-looked", "manager-reported"];
const PLACING_ONLY = ["command", "files", "transcript", "task"];

export function withCommand(a: string): string {
  return `CASE WHEN ${a}.kind = 'command-run' AND NOT (${a}.detail ? 'command') AND ${a}.detail ? 'call'
    THEN ${a}.detail || coalesce((SELECT jsonb_build_object('command', s.detail->'command') FROM activity s
      WHERE s.project = ${a}.project AND s.session = ${a}.session AND s.kind = 'command-started' AND s.detail->>'call' = ${a}.detail->>'call' AND s.detail ? 'command'
      ORDER BY s.seq DESC LIMIT 1), '{}'::jsonb)
    ELSE ${a}.detail END`;
}

const FOLDER_KEY = "lower(replace(a.folder, '\\', '/'))";

function field(name: string): string {
  if (COLUMN_FIELDS.has(name)) return name;
  if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(name)) throw new RangeError(`not a field a line carries: ${JSON.stringify(name)}`);
  return `detail->>'${name}'`;
}

export function selectLines(project: string, filter: LineFilter): { text: string; values: unknown[] } {
  const values: unknown[] = [project];
  const param = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const where = ["project = $1"];
  if (filter.kinds !== undefined) where.push(`kind = ANY(${param([...filter.kinds])}::text[])`);
  if (filter.sessions !== undefined) where.push(`session = ANY(${param([...filter.sessions])}::text[])`);
  if (filter.after !== undefined) where.push(`seq > ${param(filter.after)}`);
  if (filter.since !== undefined) where.push(`at >= ${param(filter.since)}::timestamptz`);
  if (filter.until !== undefined) where.push(`at <= ${param(filter.until)}::timestamptz`);
  for (const [name, value] of Object.entries(filter.where ?? {})) {
    if (value === null) where.push(`${field(name)} IS NULL`);
    else if (typeof value === "string") where.push(`${field(name)} = ${param(value)}`);
    else where.push(`${field(name)} = ANY(${param([...value])}::text[])`);
  }
  for (const name of filter.has ?? []) where.push(`${field(name)} IS NOT NULL`);
  if (filter.within !== undefined) {
    const folders = param(filter.within.map((folder) => folder.replaceAll("\\", "/").replace(/(?<!\/)\/+$/, "").toLowerCase()));
    where.push(`seq IN (SELECT a.seq FROM unnest(${folders}::text[]) AS w(folder) JOIN activity a
      ON a.project = $1 AND ${FOLDER_KEY} ~>=~ w.folder AND ${FOLDER_KEY} ~<~ (w.folder || '0')
      WHERE ${FOLDER_KEY} = w.folder OR left(${FOLDER_KEY}, length(w.folder) + 1) = w.folder || '/')`);
  }
  const latest = filter.latestBy === undefined || filter.latestBy.length === 0 ? undefined : filter.latestBy.map(field).join(", ");
  const picked = latest === undefined
    ? `SELECT * FROM activity WHERE ${where.join(" AND ")}`
    : `SELECT DISTINCT ON (${latest}) * FROM activity WHERE ${where.join(" AND ")} ORDER BY ${latest}, seq DESC`;
  const whole = filter.omit?.includes("command") === true ? "picked.detail" : withCommand("picked");
  const detail = filter.omit === undefined || filter.omit.length === 0 ? `${whole} AS detail` : `${whole} - ${param([...filter.omit])}::text[] AS detail`;
  const order = filter.newest !== undefined ? `ORDER BY seq DESC LIMIT ${param(filter.newest)}`
    : filter.oldest !== undefined ? `ORDER BY seq LIMIT ${param(filter.oldest)}`
    : "ORDER BY seq";
  return { text: `SELECT ${ROW}, ${detail} FROM (${picked}) AS picked ${order}`, values };
}

export const STANDING_CLAIMS = `
WITH latest AS (
  SELECT DISTINCT ON (coalesce(detail->>'increment', detail->>'capability')) seq, session, coalesce(detail->>'increment', detail->>'capability') AS id, detail->>'under' AS under
  FROM activity WHERE project = $1 AND kind = 'claimed'
  ORDER BY coalesce(detail->>'increment', detail->>'capability'), seq DESC
), endings AS (
  SELECT seq, kind, session, detail->>'holder' AS holder, coalesce(detail->>'increment', detail->>'capability') AS id
  FROM activity WHERE project = $1 AND kind IN (${ENDING_KINDS_SQL})
), standing AS (
  SELECT l.id, l.session FROM latest l
  WHERE NOT EXISTS (SELECT 1 FROM endings e WHERE e.id = l.id AND e.seq > l.seq AND ${ENDS_STANDING_ON_ID})
    AND NOT EXISTS (SELECT 1 FROM endings e WHERE e.id = l.under AND e.seq > l.seq AND ${ENDS_STANDING_ON_UNDER})
)
SELECT ${ROW}, detail FROM activity
WHERE project = $1 AND kind IN ('claimed', ${ENDING_KINDS_SQL}) AND coalesce(detail->>'increment', detail->>'capability') IN (SELECT id FROM standing)
ORDER BY seq`;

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

export function foldValues(project: string, sessions: readonly string[], commandsSince: string): unknown[] {
  return [project, [...sessions], commandsSince, ABOUT_OTHERS, PLACING_ONLY];
}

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

export function stateValues(project: string, activeSince: string, commandsSince: string): unknown[] {
  return [project, activeSince, commandsSince, ABOUT_OTHERS, PLACING_ONLY];
}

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

export function inViewValues(project: string, since: string): unknown[] {
  return [project, since, ABOUT_OTHERS];
}

export const BRANCH_FACTS = `
WITH worked AS (
  SELECT detail->>'branch' AS branch, min(seq) AS first_seq, (array_agg(at ORDER BY seq))[1] AS first_at, (array_agg(at ORDER BY seq DESC))[1] AS last_at,
    (array_agg(folder ORDER BY seq DESC) FILTER (WHERE detail->>'machine' = $2::text AND folder IS NOT NULL))[1] AS worked_in
  FROM activity
  WHERE project = $1 AND detail ? 'branch' AND kind <> 'merged' AND detail->>'branch' NOT IN ('main', 'master')
  GROUP BY detail->>'branch'
), states AS (
  SELECT DISTINCT ON (detail->>'of') seq, detail->>'of' AS branch FROM activity WHERE project = $1 AND kind = 'branch-state'
  ORDER BY detail->>'of', seq DESC
)
SELECT w.branch, w.first_at, w.last_at, w.worked_in, a.${ROW.split(", ").join(", a.")}, a.detail
FROM worked w LEFT JOIN states s ON s.branch = w.branch LEFT JOIN activity a ON a.seq = s.seq
WHERE s.seq IS NULL OR a.detail->>'open' = 'true' OR w.last_at > a.at
  OR (a.detail->>'how' = 'deleted' AND w.worked_in IS NOT NULL AND a.detail ? 'machine' AND a.detail->>'machine' IS DISTINCT FROM $2::text)
ORDER BY w.first_seq`;

export const SESSION_COUNT = "SELECT count(DISTINCT session) AS count FROM activity WHERE project = $1 AND kind <> ALL($2::text[])";

export function countValues(project: string): unknown[] {
  return [project, ABOUT_OTHERS];
}

const DOOR_WINDOW = "SELECT seq, session, at, detail FROM activity WHERE project = $1 AND kind = 'door-answered' AND at >= $2::timestamptz";

export const DOOR_COUNTS = `
WITH w AS (${DOOR_WINDOW})
SELECT count(DISTINCT session) AS sessions, min(at) AS first,
  coalesce((SELECT json_object_agg(verb, calls) FROM (SELECT detail->>'verb' AS verb, count(*) AS calls FROM w GROUP BY 1) AS v), '{}') AS calls
FROM w`;

export const DOOR_STEPS = `
WITH w AS (
  SELECT seq, session, detail->>'door' = 'command' AS command,
    detail->>'door' = 'command' AND detail->>'outcome' = 'unknown' AND detail ? 'word' AS refusal,
    detail ? 'pointedFrom' AS pointed
  FROM (${DOOR_WINDOW}) AS window_lines
), after_any AS (
  SELECT seq, refusal OR pointed AS step, lag(refusal) OVER (PARTITION BY session ORDER BY seq) AS follows FROM w
), after_command AS (
  SELECT seq, lag(pointed) OVER (PARTITION BY session ORDER BY seq) AS follows FROM w WHERE command
)
SELECT ${ROW}, detail FROM activity
WHERE project = $1 AND seq IN (SELECT seq FROM after_any WHERE step OR follows UNION SELECT seq FROM after_command WHERE follows)
ORDER BY seq`;
