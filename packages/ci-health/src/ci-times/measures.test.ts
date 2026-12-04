// Capability 6 · CI times
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import { CI_TIME_MEASURE_READERS } from "./measures.js";
import { ciTimesPool } from "./store.js";

const COMMITTED = new Date("2025-03-10T12:00:00Z");
const before = (minutes: number) => new Date(COMMITTED.getTime() - minutes * 60_000);
const DAY = 24 * 60;

interface Sampler {
  readonly measure: string;
  readonly version: number;
  sample(at: { folder: string; commit: string; tree: unknown; project: string; server: Storytree }): Promise<{ value: number; runs: number; spread: number } | undefined>;
}

function committedAt(t: TestContext, when: string): { folder: string; commit: string } {
  const folder = mkdtempSync(path.join(tmpdir(), "ci-time-measure-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(folder, "README.md"), "fixture\n");
  git("add", "-A");
  git("-c", "user.name=CI time test", "-c", "user.email=ci-time@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "one commit");
  return { folder, commit: git("rev-parse", "HEAD") };
}

const readerFor = (measure: string): Sampler => {
  const found = (CI_TIME_MEASURE_READERS as unknown as readonly Sampler[]).find((one) => one.measure === measure);
  assert.ok(found !== undefined, `CI_TIME_MEASURE_READERS holds a reader for ${measure}`);
  return found;
};

test("6.11 · CI_TIME_MEASURE_READERS holds a reader for measure_b2d362bd15aa at a positive whole version, declared under storytree.measures, whose sample reads the project's CI times through the server and answers the median minutes of the passing pull-request and merge-queue heads created in the 7 days before the commit's committed time, each timed by its longest run, with runs their count and spread the longest less the shortest; a project with none there, or none kept, answers undefined", async (t) => {
  const reader = readerFor("measure_b2d362bd15aa");
  assert.ok(Number.isInteger(reader.version) && reader.version > 0, `version ${reader.version} is a positive whole number`);
  assert.equal(typeof reader.sample, "function");

  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { exports: Record<string, string>; storytree: { measures?: { from: string; export: string }[] } };
  assert.deepEqual(manifest.storytree.measures, [{ from: "./measures", export: "CI_TIME_MEASURE_READERS" }]);
  assert.equal(manifest.exports["./measures"], "./src/ci-times/measures.ts");

  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  const db = await ciTimesPool(server);
  const project = `t-${randomBytes(4).toString("hex")}`;
  const neighbour = `t-${randomBytes(4).toString("hex")}`;
  const empty = `t-${randomBytes(4).toString("hex")}`;
  const outside = `t-${randomBytes(4).toString("hex")}`;
  t.after(async () => {
    try {
      for (const one of [project, neighbour, outside]) await db.query("DELETE FROM ci_runs WHERE project = $1", [one]);
    } finally {
      await server.close();
    }
  });

  let id = 0;
  const run = async (fields: { project?: string; event: string; sha: string; createdBefore: number; minutes: number; status?: string; conclusion?: string; workflow?: string }) => {
    const ended = (fields.status ?? "completed") === "completed";
    await db.query(
      `INSERT INTO ci_runs (project, repository, run_id, attempt, workflow, event, pull, head_sha, created_at, started_at, ended_at, status, conclusion)
        VALUES ($1, 'acme/shop', $2, 1, $3, $4, NULL, $5, $6, $6, $7, $8, $9)`,
      [fields.project ?? project, ++id, fields.workflow ?? "CI", fields.event, fields.sha, before(fields.createdBefore),
        ended ? before(fields.createdBefore - fields.minutes) : null, fields.status ?? "completed", ended ? fields.conclusion ?? "success" : null],
    );
  };
  await run({ event: "pull_request", sha: "a", createdBefore: DAY, minutes: 10 });
  await run({ event: "pull_request", sha: "b", createdBefore: 2 * DAY, minutes: 12 });
  await run({ event: "pull_request", sha: "b", createdBefore: 2 * DAY, minutes: 3, workflow: "Capability list", conclusion: "skipped" });
  await run({ event: "merge_group", sha: "q1", createdBefore: 3 * DAY, minutes: 20 });
  await run({ event: "merge_group", sha: "q2", createdBefore: 4 * DAY, minutes: 15 });
  await run({ event: "pull_request", sha: "edge", createdBefore: 7 * DAY - 60, minutes: 30 });
  await run({ event: "merge_group", sha: "red", createdBefore: DAY, minutes: 9, conclusion: "failure" });
  await run({ event: "pull_request", sha: "half", createdBefore: DAY, minutes: 5 });
  await run({ event: "pull_request", sha: "half", createdBefore: DAY, minutes: 2, workflow: "Capability list", conclusion: "failure" });
  await run({ event: "pull_request", sha: "going", createdBefore: DAY, minutes: 40 });
  await run({ event: "pull_request", sha: "going", createdBefore: DAY, minutes: 0, workflow: "Capability list", status: "in_progress" });
  await run({ event: "pull_request", sha: "after", createdBefore: -60, minutes: 2 });
  await run({ event: "pull_request", sha: "old", createdBefore: 7 * DAY + 60, minutes: 1 });
  await run({ project: outside, event: "pull_request", sha: "early", createdBefore: 8 * DAY, minutes: 6 });
  await run({ project: outside, event: "merge_group", sha: "late", createdBefore: -DAY, minutes: 7 });
  await run({ project: neighbour, event: "pull_request", sha: "theirs", createdBefore: DAY, minutes: 1 });

  const { folder, commit } = committedAt(t, COMMITTED.toISOString());
  const tree = { arcs: [], stories: [] };
  assert.deepEqual(await reader.sample({ folder, commit, tree, project, server }), { value: 15, runs: 5, spread: 20 },
    "passing heads of 10, 12 (its longest run), 20, 15 and 30 minutes: not the red, the half-red, the unfinished, the one after the commit, the one over 7 days before, nor another project's");
  assert.equal(await reader.sample({ folder, commit, tree, project: empty, server }), undefined, "no CI times kept for the project: no reading");
  assert.equal(await reader.sample({ folder, commit, tree, project: outside, server }), undefined, "runs only outside the 7 days before the commit: no reading");
});

interface QueueRun { head: string; before: number; workflow?: string; conclusion?: string; event?: string }

async function pullWorld(t: TestContext) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  const db = await ciTimesPool(server);
  const projects: string[] = [];
  const fresh = () => {
    const name = `t-${randomBytes(4).toString("hex")}`;
    projects.push(name);
    return name;
  };
  t.after(async () => {
    try {
      for (const one of projects) {
        await db.query("DELETE FROM ci_runs WHERE project = $1", [one]);
        await db.query("DELETE FROM ci_pulls WHERE project = $1", [one]);
      }
    } finally {
      await server.close();
    }
  });
  let id = 0;
  const pull = async (project: string, number: number, spec: { mergedAgo: number; ready: number; runs?: QueueRun[] }) => {
    const merged = before(spec.mergedAgo);
    await db.query("INSERT INTO ci_pulls (project, repository, pull, ready_at, merged_at) VALUES ($1, 'acme/shop', $2, $3, $4)",
      [project, number, new Date(merged.getTime() - spec.ready * 60_000), merged]);
    for (const one of spec.runs ?? []) {
      const created = new Date(merged.getTime() - one.before * 60_000);
      await db.query(
        `INSERT INTO ci_runs (project, repository, run_id, attempt, workflow, event, pull, head_sha, created_at, started_at, ended_at, status, conclusion)
          VALUES ($1, 'acme/shop', $2, 1, $3, $4, $5, $6, $7, $7, $8, 'completed', $9)`,
        [project, ++id, one.workflow ?? "CI", one.event ?? "merge_group", number, one.head, created, new Date(created.getTime() + 60_000), one.conclusion ?? "success"]);
    }
  };
  const { folder, commit } = committedAt(t, COMMITTED.toISOString());
  const sample = (reader: Sampler, project: string) => reader.sample({ folder, commit, tree: { arcs: [], stories: [] }, project, server });
  return { fresh, pull, sample };
}

type PullWorld = Awaited<ReturnType<typeof pullWorld>>;

const OUTSIDE = [{ mergedAgo: 0 }, { mergedAgo: -60 }, { mergedAgo: 7 * DAY + 1 }];

async function seedWeek(w: PullWorld, project: string, durations: readonly number[], neighbour: string) {
  for (const [i, ready] of durations.entries()) await w.pull(project, i + 1, { mergedAgo: i === 5 ? 7 * DAY : 100 + i * 700, ready });
  for (const [i, outside] of OUTSIDE.entries()) await w.pull(project, 90 + i, { ...outside, ready: i === 2 ? 1 : 500 });
  await w.pull(neighbour, 1, { mergedAgo: DAY, ready: 1000 });
}

test("6.13 · the ready-to-merged reader answers, for the project's pulls merged in [committed less 7 days, committed), the median minutes from ready to merged, runs their count and spread the nearest-rank p90 less the median; none merged in the week, or none kept, answers undefined", async (t) => {
  const reader = readerFor("measure_206679a370c3");
  assert.equal(reader.version, 1);
  const w = await pullWorld(t);
  const [project, neighbour, empty, outside] = [w.fresh(), w.fresh(), w.fresh(), w.fresh()];
  await seedWeek(w, project, [60, 20, 110, 40, 90, 10, 80, 30, 100, 50, 70], neighbour);
  for (const [i, spec] of OUTSIDE.entries()) await w.pull(outside, i + 1, { ...spec, ready: 20 });

  assert.deepEqual(await w.sample(reader, project), { value: 60, runs: 11, spread: 40 },
    "eleven pulls of 10 to 110 minutes, one merged exactly 7 days before: median 60, p90 the 10th smallest (100); not the pulls merged at the commit, after it, 7 days and a minute before it, nor another project's");
  assert.equal(await w.sample(reader, empty), undefined, "no CI times kept: no reading");
  assert.equal(await w.sample(reader, outside), undefined, "no pull merged in the week: no reading");
});

async function seedQueued(w: PullWorld, project: string, neighbour: string, unqueued: string) {
  const queue = [14, 4, 22, 8, 18, 2, 12, 20, 6, 16, 10];
  const checks = [21, 33, 9, 3, 27, 15, 30, 12, 24, 6, 18];
  for (const [i, q] of queue.entries()) {
    const runs: QueueRun[] = [{ head: `q${i}`, before: q, conclusion: i % 2 === 0 ? "failure" : "success" }];
    if (i % 3 === 0) runs.push({ head: `r${i}`, before: Math.floor(q / 2) });
    if (i % 3 === 1) runs.push({ head: `q${i}`, before: q, workflow: "Capability list" });
    await w.pull(project, i + 1, { mergedAgo: i === 5 ? 7 * DAY : 100 + i * 700, ready: q + checks[i]!, runs });
  }
  const far = { head: "far", before: 500 };
  await w.pull(project, 21, { mergedAgo: 0, ready: 1000, runs: [far] });
  await w.pull(project, 22, { mergedAgo: 7 * DAY + 1, ready: 1000, runs: [far] });
  await w.pull(project, 23, { mergedAgo: -60, ready: 1000, runs: [far] });
  await w.pull(project, 24, { mergedAgo: DAY, ready: 1000 });
  await w.pull(project, 25, { mergedAgo: DAY, ready: 1000, runs: [{ ...far, event: "pull_request" }] });
  await w.pull(project, 26, { mergedAgo: DAY, ready: 1000, runs: [{ head: "late", before: -5 }] });
  await w.pull(neighbour, 3, { mergedAgo: DAY, ready: 1000, runs: [{ head: "theirs", before: 600 }] });
  await w.pull(unqueued, 1, { mergedAgo: DAY, ready: 30 });
  await w.pull(unqueued, 2, { mergedAgo: DAY, ready: 30, runs: [{ head: "pr", before: 10, event: "pull_request" }] });
  await w.pull(unqueued, 3, { mergedAgo: DAY, ready: 30, runs: [{ head: "late", before: -5 }] });
}

test("6.14 · the merge-queue-time reader answers, for the project's pulls merged in [committed less 7 days, committed) with a merge_group run created before the merge, the median minutes from the earliest such run to merged, runs their count and spread the nearest-rank p90 less the median; none merged, or none queued, answers undefined", async (t) => {
  const reader = readerFor("measure_fea643500659");
  assert.equal(reader.version, 1);
  const w = await pullWorld(t);
  const [project, neighbour, empty, outside, unqueued] = [w.fresh(), w.fresh(), w.fresh(), w.fresh(), w.fresh()];
  await seedQueued(w, project, neighbour, unqueued);
  for (const [i, spec] of OUTSIDE.entries()) await w.pull(outside, i + 1, { ...spec, ready: 20, runs: [{ head: "x", before: 5 }] });

  assert.deepEqual(await w.sample(reader, project), { value: 12, runs: 11, spread: 8 },
    "eleven pulls queued 2 to 22 minutes before merging, by their earliest run whatever its conclusion: median 12, p90 the 10th smallest (20); not a pull with no queue run, a pull_request run, a run after the merge, another project's pull, nor one merged outside the week");
  assert.equal(await w.sample(reader, empty), undefined, "no CI times kept: no reading");
  assert.equal(await w.sample(reader, outside), undefined, "no pull merged in the week: no reading");
  assert.equal(await w.sample(reader, unqueued), undefined, "merged pulls with no queue run before the merge: no reading");
});

test("6.15 · the checks-before-the-queue reader answers, for the same pulls as 6.14, the median minutes from ready to the earliest merge_group run, runs their count and spread the nearest-rank p90 less the median; none merged, or none queued, answers undefined", async (t) => {
  const reader = readerFor("measure_2b42cb30ccc4");
  assert.equal(reader.version, 1);
  const w = await pullWorld(t);
  const [project, neighbour, empty, outside, unqueued] = [w.fresh(), w.fresh(), w.fresh(), w.fresh(), w.fresh()];
  await seedQueued(w, project, neighbour, unqueued);
  for (const [i, spec] of OUTSIDE.entries()) await w.pull(outside, i + 1, { ...spec, ready: 20, runs: [{ head: "x", before: 5 }] });

  assert.deepEqual(await w.sample(reader, project), { value: 18, runs: 11, spread: 12 },
    "eleven pulls whose earliest queue run came 3 to 33 minutes after ready: median 18, p90 the 10th smallest (30); not a pull with no queue run, a pull_request run, a run after the merge, another project's pull, nor one merged outside the week");
  assert.equal(await w.sample(reader, empty), undefined, "no CI times kept: no reading");
  assert.equal(await w.sample(reader, outside), undefined, "no pull merged in the week: no reading");
  assert.equal(await w.sample(reader, unqueued), undefined, "merged pulls with no queue run before the merge: no reading");
});

test("6.16 · the queue-attempts reader answers, for the project's pulls merged in [committed less 7 days, committed) with a merge_group run created before the merge, the mean count of distinct merge_group heads, runs their count and spread the most less the fewest; none merged, or none queued, answers undefined", async (t) => {
  const reader = readerFor("measure_3c72d617c007");
  assert.equal(reader.version, 1);
  const w = await pullWorld(t);
  const [project, neighbour, empty, outside, unqueued] = [w.fresh(), w.fresh(), w.fresh(), w.fresh(), w.fresh()];
  const heads = (count: number, prefix: string): QueueRun[] => Array.from({ length: count }, (_, i) => ({ head: `${prefix}${i}`, before: 50 - i }));
  await w.pull(project, 1, { mergedAgo: DAY, ready: 30, runs: [
    { head: "h1", before: 40 }, { head: "h1", before: 40, workflow: "Capability list" }, { head: "h1", before: 39, workflow: "Lint" },
    { head: "pr", before: 100, event: "pull_request" }, { head: "late", before: -10 },
  ] });
  await w.pull(project, 2, { mergedAgo: 2 * DAY, ready: 30, runs: heads(1, "b") });
  await w.pull(project, 3, { mergedAgo: 3 * DAY, ready: 30, runs: heads(1, "c") });
  await w.pull(project, 4, { mergedAgo: 4 * DAY, ready: 30, runs: [...heads(2, "d"), ...heads(2, "d").map((one) => ({ ...one, workflow: "Capability list" }))] });
  await w.pull(project, 5, { mergedAgo: 7 * DAY, ready: 30, runs: heads(5, "e") });
  await w.pull(project, 21, { mergedAgo: 0, ready: 30, runs: heads(20, "f") });
  await w.pull(project, 22, { mergedAgo: 7 * DAY + 1, ready: 30, runs: heads(30, "g") });
  await w.pull(project, 23, { mergedAgo: DAY, ready: 30 });
  await w.pull(project, 24, { mergedAgo: DAY, ready: 30, runs: [{ head: "late", before: -5 }] });
  await w.pull(neighbour, 4, { mergedAgo: DAY, ready: 30, runs: heads(3, "t") });
  for (const [i, spec] of OUTSIDE.entries()) await w.pull(outside, i + 1, { ...spec, ready: 20, runs: heads(2, "x") });
  await w.pull(unqueued, 1, { mergedAgo: DAY, ready: 30 });
  await w.pull(unqueued, 2, { mergedAgo: DAY, ready: 30, runs: [{ head: "late", before: -5 }] });

  assert.deepEqual(await w.sample(reader, project), { value: 2, runs: 5, spread: 4 },
    "five pulls of 1, 1, 1, 2 and 5 distinct heads (workflows on one head are one attempt; the one merged exactly 7 days before counts): mean 2, spread 4; not a pull_request run, a head created after the merge, a pull with no queue run, another project's heads, nor a pull merged outside the week");
  assert.equal(await w.sample(reader, empty), undefined, "no CI times kept: no reading");
  assert.equal(await w.sample(reader, outside), undefined, "no pull merged in the week: no reading");
  assert.equal(await w.sample(reader, unqueued), undefined, "merged pulls with no queue run before the merge: no reading");
});
