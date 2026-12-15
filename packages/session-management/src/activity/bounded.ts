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

export const ROW = "seq, project, at, session, harness, source, kind, folder";
const COLUMN_FIELDS = new Set(["session", "harness", "source", "kind", "folder"]);
export const ABOUT_OTHERS = ["merged", "branch-state", "main-state", "session-archived", "session-unarchived", "session-described", "machine-started", "hook-times", "usage-measured", "turn-failed", "ci-rerun", "queue-red", "lane-failed", "lane-reoffered", "pool-looked", "manager-reported", "cloud-lane-started"];
export const PLACING_ONLY = ["command", "files", "transcript", "task"];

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
