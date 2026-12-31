import type { Line } from "@storytree/library";

import { CLAIM_INDEX, CLAIM_LINES_SQL, CLAIMED_ID_SQL, type LogQuery, type LogReads } from "../activity/activity-log.js";
import { ROW } from "../activity/bounded.js";
import { ENDING_KINDS_SQL, ENDS_STANDING_ON_ID, ENDS_STANDING_ON_UNDER } from "../fold/readings.js";

const CLAIM_LINES = `activity WHERE project = $1 AND ${CLAIM_LINES_SQL}`;

const INDEX_SERVES_SQL = `(
  SELECT EXISTS (SELECT 1 FROM pg_index WHERE indrelid = 'activity'::regclass AND indexrelid = to_regclass('${CLAIM_INDEX}') AND indisvalid)
    AND NOT (row_security_active('activity') AND EXISTS (
      SELECT 1 FROM pg_policy WHERE polrelid = 'activity'::regclass AND pg_get_expr(polqual, polrelid) <> 'true'
        AND EXISTS (SELECT 1 FROM unnest(polroles) r WHERE r = 0 OR pg_has_role(r, 'USAGE')))))`;

const newestOn = (which: string): string =>
  `SELECT kind, ${CLAIMED_ID_SQL} AS id FROM ${CLAIM_LINES} AND ${which} ORDER BY ${CLAIMED_ID_SQL} DESC, seq DESC LIMIT 1`;

const endingsAfterClaim = (id: string): string =>
  `(SELECT kind, session, detail->>'holder' AS holder FROM ${CLAIM_LINES} AND ${CLAIMED_ID_SQL} = ${id} AND seq > l.seq OFFSET 0) e`;

const BY_INDEX_SQL = `
WITH RECURSIVE newest AS (
  (${newestOn(`${CLAIMED_ID_SQL} IS NOT NULL`)})
  UNION ALL
  SELECT n.* FROM newest p CROSS JOIN LATERAL (${newestOn(`${CLAIMED_ID_SQL} < p.id`)}) n
), latest AS MATERIALIZED (
  SELECT n.id, c.* FROM newest n CROSS JOIN LATERAL (
    SELECT max(seq) AS seq, min(seq) AS since, (array_agg(session ORDER BY seq DESC))[1] AS session, (array_agg(under ORDER BY seq DESC))[1] AS under
    FROM (SELECT seq, session, detail->>'under' AS under FROM ${CLAIM_LINES} AND kind = 'claimed' AND ${CLAIMED_ID_SQL} = n.id ORDER BY ${CLAIMED_ID_SQL} DESC, seq DESC LIMIT 2) two
  ) c
  WHERE n.kind <> 'closed' AND c.seq IS NOT NULL
), standing AS MATERIALIZED (
  SELECT l.id, l.since FROM latest l
  WHERE NOT EXISTS (SELECT 1 FROM ${endingsAfterClaim("l.id")} WHERE ${ENDS_STANDING_ON_ID})
    AND NOT EXISTS (SELECT 1 FROM ${endingsAfterClaim("l.under")} WHERE ${ENDS_STANDING_ON_UNDER})
)
SELECT ${ROW}, detail FROM standing s CROSS JOIN LATERAL (SELECT * FROM ${CLAIM_LINES} AND ${CLAIMED_ID_SQL} = s.id AND seq >= s.since OFFSET 0) a`;

const ONE_PASS_SQL = `
WITH latest AS (
  SELECT DISTINCT ON (${CLAIMED_ID_SQL}) seq, session, ${CLAIMED_ID_SQL} AS id, detail->>'under' AS under
  FROM activity WHERE project = $1 AND kind = 'claimed'
  ORDER BY ${CLAIMED_ID_SQL}, seq DESC
), endings AS (
  SELECT seq, kind, session, detail->>'holder' AS holder, ${CLAIMED_ID_SQL} AS id
  FROM activity WHERE project = $1 AND kind IN (${ENDING_KINDS_SQL})
), standing AS (
  SELECT l.id, l.session FROM latest l
  WHERE NOT EXISTS (SELECT 1 FROM endings e WHERE e.id = l.id AND e.seq > l.seq AND ${ENDS_STANDING_ON_ID})
    AND NOT EXISTS (SELECT 1 FROM endings e WHERE e.id = l.under AND e.seq > l.seq AND ${ENDS_STANDING_ON_UNDER})
)
SELECT ${ROW}, detail FROM ${CLAIM_LINES} AND ${CLAIMED_ID_SQL} IN (SELECT id FROM standing)`;

const STANDING_SQL = `
SELECT * FROM (${BY_INDEX_SQL}) q WHERE ${INDEX_SERVES_SQL}
UNION ALL
SELECT * FROM (${ONE_PASS_SQL}) q WHERE NOT ${INDEX_SERVES_SQL}
ORDER BY seq`;

export const STANDING_CLAIMS: LogQuery = { text: STANDING_SQL, values: [] };

export function standing(reads: LogReads): Promise<Line[]> {
  return reads.read(STANDING_CLAIMS);
}
