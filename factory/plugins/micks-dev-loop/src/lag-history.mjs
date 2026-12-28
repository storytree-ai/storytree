import { longestFramesOf } from "./lag-readings.mjs";

export const PROJECT = "storytree";
export const LAG_DATABASE = "storytree-lag";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS lag_runs (
    seq        bigserial PRIMARY KEY,
    project    text NOT NULL,
    purpose    text NOT NULL CHECK (purpose IN ('measure', 'confirm', 'bisect', 'rebaseline')),
    head       text NOT NULL,
    against    text,
    actions    jsonb,
    state      text NOT NULL CHECK (state IN ('running', 'done', 'not-run')),
    reason     text,
    rows       jsonb,
    started_at timestamptz NOT NULL DEFAULT now(),
    ended_at   timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS lag_runs_project_idx ON lag_runs (project, seq)`,
  `ALTER TABLE lag_runs ALTER COLUMN head DROP NOT NULL`,
  `ALTER TABLE lag_runs DROP CONSTRAINT IF EXISTS lag_runs_purpose_check`,
  `ALTER TABLE lag_runs ADD CONSTRAINT lag_runs_purpose_check CHECK (purpose IN ('measure', 'confirm', 'bisect', 'rebaseline', 'tick'))`,
  `ALTER TABLE lag_runs ADD COLUMN IF NOT EXISTS longest_frames jsonb`,
];

export async function openHistory(storytree, project = PROJECT) {
  const pool = await storytree.ownDatabase(LAG_DATABASE, { tables: SCHEMA, declaredIn: [import.meta.url] });
  const json = (value) => (value === null || value === undefined ? null : JSON.stringify(value));
  return {
    async read() {
      const { rows } = await pool.query("SELECT * FROM lag_runs WHERE project = $1 ORDER BY seq", [project]);
      return rows.map((row) => ({ seq: Number(row.seq), purpose: row.purpose, head: row.head, against: row.against, actions: row.actions, state: row.state, reason: row.reason ?? undefined, rows: row.rows ?? undefined, longestFrames: row.longest_frames ?? undefined, started: row.started_at?.toISOString(), ended: row.ended_at?.toISOString() }));
    },
    async start({ purpose, head, against, actions }) {
      const { rows } = await pool.query("INSERT INTO lag_runs (project, purpose, head, against, actions, state) VALUES ($1, $2, $3, $4, $5, 'running') RETURNING seq", [project, purpose, head, against, json(actions)]);
      return Number(rows[0].seq);
    },
    async finish(seq, { state, reason, rows, judged }) {
      await pool.query("UPDATE lag_runs SET state = $2, reason = $3, rows = $4, longest_frames = $6, ended_at = now() WHERE project = $1 AND seq = $5", [project, state, reason ?? null, json(rows), seq, state === "done" && judged !== undefined ? json(longestFramesOf(judged)) : null]);
    },
    async rebaseline({ action, head, reason }) {
      await pool.query("INSERT INTO lag_runs (project, purpose, head, actions, state, reason, ended_at) VALUES ($1, 'rebaseline', $2, $3, 'done', $4, now())", [project, head, json([action]), reason]);
    },
    async failed(reason, at = new Date()) {
      const { rows } = await pool.query("SELECT seq, purpose, state, reason FROM lag_runs WHERE project = $1 ORDER BY seq DESC LIMIT 1", [project]);
      const [latest] = rows;
      if (latest?.purpose === "tick" && latest.state === "not-run" && latest.reason === reason) {
        await pool.query("UPDATE lag_runs SET ended_at = $3 WHERE project = $1 AND seq = $2", [project, latest.seq, at]);
      } else {
        await pool.query("INSERT INTO lag_runs (project, purpose, state, reason, started_at, ended_at) VALUES ($1, 'tick', 'not-run', $2, $3, $3)", [project, reason, at]);
      }
    },
    async abandon() {
      await pool.query("UPDATE lag_runs SET state = 'not-run', reason = 'the runner stopped before it finished', ended_at = now() WHERE project = $1 AND state = 'running'", [project]);
    },
    async forget() {
      await pool.query("DELETE FROM lag_runs WHERE project = $1", [project]);
    },
  };
}

export async function lastWindow(history) {
  const run = (await history.read()).findLast((one) => one.state !== "running" && one.purpose !== "rebaseline");
  return run === undefined ? undefined : { state: run.state, reason: run.reason, ended: run.ended };
}
