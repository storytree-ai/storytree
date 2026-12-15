import type { Line } from "@storytree/library";

import type { LogQuery, LogReads } from "../activity/activity-log.js";
import { ROW } from "../activity/bounded.js";
import { ENDING_KINDS_SQL, ENDS_STANDING_ON_ID, ENDS_STANDING_ON_UNDER } from "../fold/readings.js";

const STANDING_SQL = `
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

export const STANDING_CLAIMS: LogQuery = { text: STANDING_SQL, values: [] };

export function standing(reads: LogReads): Promise<Line[]> {
  return reads.read(STANDING_CLAIMS);
}
