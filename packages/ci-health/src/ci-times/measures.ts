import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { Storytree } from "@storytree/library";

import { headsOf, median, minutes, p90, passedLongest, span, type RunRow } from "./reading.js";
import { ciTimesPool } from "./store.js";

const run = promisify(execFile);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type MeasureAt = { folder: string; commit: string; tree: unknown; project: string; server: Pick<Storytree, "ownDatabase"> };
type Sample = { value: number; runs: number; spread: number };

export interface CiTimeMeasureReader {
  readonly measure: string;
  readonly version: number;
  sample(at: MeasureAt): Promise<Sample | undefined>;
}

async function committedAt({ folder, commit }: MeasureAt): Promise<Date> {
  return new Date((await run("git", ["show", "-s", "--format=%cI", commit], { cwd: folder })).stdout.trim());
}

interface MergedPull {
  readonly ready: Date;
  readonly merged: Date;
  readonly queued: Date | undefined;
  readonly attempts: number;
}

async function pullsMergedInWeek(at: MeasureAt): Promise<MergedPull[]> {
  const committed = await committedAt(at);
  const db = await ciTimesPool(at.server);
  const { rows } = await db.query<{ ready_at: Date; merged_at: Date; queued_at: Date | null; attempts: number }>(
    `SELECT p.ready_at, p.merged_at, MIN(r.created_at) AS queued_at, COUNT(DISTINCT r.head_sha)::int AS attempts
       FROM ci_pulls p
       LEFT JOIN ci_runs r ON r.project = p.project AND r.pull = p.pull AND r.event = 'merge_group' AND r.created_at < p.merged_at
      WHERE p.project = $1 AND p.merged_at >= $2 AND p.merged_at < $3
      GROUP BY p.project, p.pull, p.ready_at, p.merged_at`,
    [at.project, new Date(committed.getTime() - WEEK_MS), committed],
  );
  return rows.map((row) => ({ ready: row.ready_at, merged: row.merged_at, queued: row.queued_at ?? undefined, attempts: row.attempts }));
}

function medianWithTail(values: readonly number[]): Sample | undefined {
  const value = median(values);
  if (value === undefined) return undefined;
  return { value, runs: values.length, spread: p90(values)! - value };
}

function pullReader(measure: string, read: (pull: MergedPull & { queued: Date }) => number | undefined, summarise: (values: readonly number[]) => Sample | undefined): CiTimeMeasureReader {
  return {
    measure,
    version: 1,
    async sample(at) {
      const values: number[] = [];
      for (const pull of await pullsMergedInWeek(at)) {
        const one = pull.queued === undefined ? undefined : read({ ...pull, queued: pull.queued });
        if (one !== undefined) values.push(one);
      }
      return summarise(values);
    },
  };
}

function meanWithRange(values: readonly number[]): Sample | undefined {
  if (values.length === 0) return undefined;
  return { value: values.reduce((sum, one) => sum + one, 0) / values.length, runs: values.length, spread: Math.max(...values) - Math.min(...values) };
}

export const CI_TIME_MEASURE_READERS: readonly CiTimeMeasureReader[] = [
  {
    measure: "measure_b2d362bd15aa",
    version: 1,
    async sample({ folder, commit, tree, project, server }) {
      const committed = await committedAt({ folder, commit, tree, project, server });
      const db = await ciTimesPool(server);
      const { rows } = await db.query<RunRow>(
        `SELECT event, pull, head_sha, created_at, started_at, ended_at, status, conclusion, bound FROM ci_runs
          WHERE project = $1 AND event IN ('pull_request', 'merge_group') AND created_at >= $2 AND created_at < $3`,
        [project, new Date(committed.getTime() - WEEK_MS), committed],
      );
      const timed = headsOf(rows).map(passedLongest).filter((one) => one !== undefined).map((one) => minutes(span(one)));
      const value = median(timed);
      if (value === undefined) return undefined;
      return { value, runs: timed.length, spread: Math.max(...timed) - Math.min(...timed) };
    },
  },
  {
    measure: "measure_206679a370c3",
    version: 1,
    async sample(at) {
      return medianWithTail((await pullsMergedInWeek(at)).map(({ ready, merged }) => minutes(merged.getTime() - ready.getTime())));
    },
  },
  pullReader("measure_fea643500659", ({ queued, merged }) => minutes(merged.getTime() - queued.getTime()), medianWithTail),
  pullReader("measure_2b42cb30ccc4", ({ queued, ready }) => minutes(queued.getTime() - ready.getTime()), medianWithTail),
  pullReader("measure_3c72d617c007", ({ attempts }) => attempts, meanWithRange),
];
