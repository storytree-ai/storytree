import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { connect } from "@storytree/library";

import { ciTimesReading } from "./reading.js";
import { ciTimesPool, type CiTimesDb } from "./store.js";

const NOW = new Date("2026-11-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const DAY = 24 * 60;

async function store(t: { after(fn: () => Promise<void>): void }): Promise<{ db: CiTimesDb; project: string }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const db = await ciTimesPool(storytree);
  const project = `t-${randomBytes(4).toString("hex")}`;
  t.after(async () => {
    try {
      for (const table of ["ci_run_attempts", "ci_runs", "ci_pulls", "ci_unit_times", "ci_readings", "ci_pull_scopes"]) await db.query(`DELETE FROM ${table} WHERE project = $1`, [project]);
    } finally {
      await storytree.close();
    }
  });
  return { db, project };
}

test("6.4 The CI times reading gives the last 7 days against the 7 before: median time to merge and each day's, the median passing run and the system bounding most runs, the queue's red share, and pull requests in CI and in the queue as of the last recording", async (t) => {
  const { db, project } = await store(t);
  assert.equal(await ciTimesReading(db, project, NOW), undefined, "nothing recorded reads nothing");

  const pulls: [number, number, number][] = [[1, 1 * DAY, 30], [2, 2 * DAY, 40], [3, 3 * DAY, 50], [4, 8 * DAY, 60], [5, 9 * DAY, 80]];
  for (const [pull, mergedAgo, took] of pulls) {
    await db.query("INSERT INTO ci_pulls (project, repository, pull, ready_at, merged_at) VALUES ($1, 'acme/shop', $2, $3, $4)", [project, pull, ago(mergedAgo + took), ago(mergedAgo)]);
  }
  let id = 0;
  const run = async (fields: { event: string; sha: string; pull?: number; createdAgo: number; minutes?: number; status?: string; conclusion?: string | null; bound?: string; workflow?: string }) => {
    const ended = fields.status === undefined || fields.status === "completed";
    await db.query(
      `INSERT INTO ci_runs (project, repository, run_id, attempt, workflow, event, pull, head_sha, created_at, started_at, ended_at, status, conclusion, bound)
        VALUES ($1, 'acme/shop', $2, 1, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11)`,
      [project, ++id, fields.workflow ?? "CI", fields.event, fields.pull ?? null, fields.sha, ago(fields.createdAgo),
        ended ? ago(fields.createdAgo - (fields.minutes ?? 0)) : null, fields.status ?? "completed", ended ? fields.conclusion ?? "success" : null, fields.bound ?? null]);
  };
  await run({ event: "pull_request", sha: "a", pull: 1, createdAgo: DAY, minutes: 10, bound: "win32" });
  await run({ event: "pull_request", sha: "b", pull: 2, createdAgo: 2 * DAY, minutes: 12, bound: "linux" });
  await run({ event: "pull_request", sha: "c", pull: 3, createdAgo: 3 * DAY, minutes: 20, bound: "win32" });
  await run({ event: "pull_request", sha: "c", pull: 3, createdAgo: 3 * DAY, minutes: 1, workflow: "Capability list", bound: "linux" });
  await run({ event: "pull_request", sha: "d", pull: 4, createdAgo: 4 * DAY, minutes: 12, bound: "linux" });
  await run({ event: "pull_request", sha: "d", pull: 4, createdAgo: 4 * DAY - 60, minutes: 1, workflow: "Hold release" });
  await run({ event: "merge_group", sha: "q1", createdAgo: DAY, minutes: 14, bound: "win32" });
  await run({ event: "merge_group", sha: "q2", createdAgo: DAY, minutes: 15, bound: "win32" });
  await run({ event: "merge_group", sha: "q3", createdAgo: DAY, minutes: 16, bound: "win32" });
  await run({ event: "merge_group", sha: "q4", createdAgo: DAY, minutes: 9, conclusion: "failure" });
  await run({ event: "merge_group", sha: "q5", createdAgo: DAY, minutes: 3, conclusion: "cancelled" });
  await run({ event: "merge_group", sha: "q6", createdAgo: 9 * DAY, minutes: 9, conclusion: "failure" });
  await run({ event: "pull_request", sha: "n1", pull: 7, createdAgo: 5, status: "in_progress" });
  await run({ event: "pull_request", sha: "n1", pull: 7, createdAgo: 5, status: "queued", workflow: "Capability list" });
  await run({ event: "pull_request", sha: "n2", pull: 8, createdAgo: 3, status: "in_progress" });
  await run({ event: "merge_group", sha: "n3", pull: 6, createdAgo: 4, status: "in_progress" });
  await run({ event: "pull_request", sha: "old", pull: 9, createdAgo: DAY, status: "in_progress" });
  await db.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, ago(2)]);

  const reading = await ciTimesReading(db, project, NOW);
  assert.ok(reading);
  assert.equal(reading.repository, "acme/shop");
  assert.equal(reading.readAt, ago(2).toISOString());
  assert.deepEqual({ median: reading.toMerge.median, was: reading.toMerge.was, merged: reading.toMerge.merged }, { median: 40, was: 70, merged: 3 });
  assert.equal(reading.toMerge.days.length, 14, "a day each over two weeks, oldest first");
  assert.deepEqual(reading.toMerge.days.slice(-4), [null, 50, 40, 30]);
  assert.deepEqual(reading.toMerge.days.slice(5, 7), [80, 60]);
  assert.deepEqual(reading.run, { median: 14, bound: "win32", runs: 7 }, "runs of 10, 12, 20, 12, 14, 15 and 16 minutes");
  assert.deepEqual(reading.queue, { reds: 1, runs: 4 });
  assert.deepEqual(reading.now, { inCi: 2, inQueue: 1 });
});

test("6.7 The CI times reading gives each CI leg's factory median apart: a pull request's own checks and the merge queue, each its passing runs' median; a leg with no passing run has none", async (t) => {
  const { db, project } = await store(t);
  let id = 0;
  const run = async (event: string, sha: string, minutes: number, conclusion = "success") => db.query(
    `INSERT INTO ci_runs (project, repository, run_id, attempt, workflow, event, pull, head_sha, created_at, started_at, ended_at, status, conclusion, bound)
      VALUES ($1, 'acme/shop', $2, 1, 'CI', $3, NULL, $4, $5, $5, $6, 'completed', $7, NULL)`, [project, ++id, event, sha, ago(DAY), ago(DAY - minutes), conclusion]);
  for (const [sha, minutes] of [["a", 10], ["b", 12], ["c", 20]] as const) await run("pull_request", sha, minutes);
  await run("pull_request", "red", 2, "failure");
  await db.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, ago(2)]);
  assert.deepEqual((await ciTimesReading(db, project, NOW))?.legs, { checks: 12, pulls: [] }, "no passing queue run: no queue median");

  for (const [sha, minutes] of [["q1", 14], ["q2", 15], ["q3", 16]] as const) await run("merge_group", sha, minutes);
  await run("merge_group", "q4", 40, "failure");
  assert.deepEqual((await ciTimesReading(db, project, NOW))?.legs, { checks: 12, queue: 15, pulls: [] });
});

test("6.10 The CI times reading gives each open pull request's checks estimate from its own packages: per system, its units' median times summed over the system's shards and jobs at once (never under its longest unit), on the slower system, plus setup", async (t) => {
  const { db, project } = await store(t);
  await db.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, ago(2)]);
  const unit = (run: number, at: number, platform: string, artifact: string, name: string, minutes: number, result = "pass") => db.query(
    `INSERT INTO ci_unit_times (project, run_id, head_sha, platform, arch, unit, jobs, result, ms, timed_out, at, artifact)
      VALUES ($1, $2, 'sha', $3, 'x64', $4, 2, $5, $6, false, $7, $8)`, [project, run, platform, name, result, minutes * 60_000, ago(at), artifact]);
  for (const [run, at, scale] of [[1, DAY, 1], [2, 2 * DAY, 2], [3, 3 * DAY, 0.5]] as const) {
    await unit(run, at, "linux", "test-timings-Linux-1", "packages/a", 4 * scale);
    await unit(run, at, "linux", "test-timings-Linux-1", "packages/a/src/slow.test.ts", 2 * scale);
    await unit(run, at, "linux", "test-timings-Linux-1", "packages/b", 2 * scale);
    await unit(run, at, "linux", "test-timings-Linux-1", "packages/c", 16 * scale);
    await unit(run, at, "win32", "test-timings-Windows-shard-1-1", "packages/a", 6 * scale);
    await unit(run, at, "win32", "test-timings-Windows-shard-2-1", "packages/a/src/slow.test.ts", 3 * scale);
    await unit(run, at, "win32", "test-timings-Windows-shard-1-1", "packages/b", 4 * scale);
    await unit(run, at, "win32", "test-timings-Windows-shard-2-1", "packages/c", 12 * scale);
    for (const n of [1, 2, 3, 4, 5, 6]) await unit(run, at, "win32", `test-timings-Windows-shard-${1 + (n % 2)}-1`, `packages/w${n}`, 4 * scale);
  }
  await unit(3, 3 * DAY, "linux", "test-timings-Linux-1", "packages/ab", 50, "fail");
  await unit(4, 4 * DAY, "win32", "test-timings-Windows-1", "packages/b", 4);
  await unit(9, 6 * DAY, "darwin", "test-timings-macOS-1", "packages/a", 90);
  await unit(8, 9 * DAY, "linux", "test-timings-Linux-1", "packages/b", 600);
  const scope = (pull: number, full: boolean, dirs: string[]) => db.query(
    "INSERT INTO ci_pull_scopes (project, pull, head_sha, every, dirs, read_at) VALUES ($1, $2, 'h', $3, $4, $5)", [project, pull, full, dirs, ago(2)]);
  await scope(11, false, ["packages/a"]);
  await scope(12, true, []);
  await scope(13, false, []);
  await scope(14, false, ["packages/w1", "packages/w2", "packages/w3", "packages/w4", "packages/w5", "packages/w6"]);

  const reading = await ciTimesReading(db, project, NOW);
  assert.deepEqual(reading?.legs.pulls, [
    { pull: 11, checks: 10, system: "win32", full: false, packages: ["packages/a"] },
    { pull: 12, checks: 20, system: "linux", full: true, packages: [] },
    { pull: 13, checks: 4, full: false, packages: [] },
    { pull: 14, checks: 10, system: "win32", full: false, packages: ["packages/w1", "packages/w2", "packages/w3", "packages/w4", "packages/w5", "packages/w6"] },
  ].map((one) => ({ ...one, setup: { minutes: 4, runs: 0 } })));
});

test("6.10 Each estimate's setup is learned from the week's timed runs: each run's whole time less its own tests' bound, the median of those; the fixed 4 minutes only while no run is recorded, which it says", async (t) => {
  const { db, project } = await store(t);
  await db.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, ago(2)]);
  await db.query("INSERT INTO ci_pull_scopes (project, pull, head_sha, every, dirs, read_at) VALUES ($1, 13, 'h', false, '{}', $2)", [project, ago(2)]);
  for (const [run, at, beyond] of [[1, DAY, 7], [2, 2 * DAY, 6], [3, 3 * DAY, 9]] as const) {
    await db.query(
      `INSERT INTO ci_runs (project, repository, run_id, attempt, workflow, event, head_sha, created_at, started_at, ended_at, status, conclusion, timed)
        VALUES ($1, 'acme/shop', $2, 1, 'CI', 'merge_group', $3, $4, $4, $5, 'completed', 'success', true)`,
      [project, run, `q${run}`, ago(at + 10 + beyond), ago(at)]);
    await db.query(
      `INSERT INTO ci_unit_times (project, run_id, head_sha, platform, arch, unit, jobs, result, ms, timed_out, at, artifact)
        VALUES ($1, $2, $3, 'linux', 'x64', 'packages/a', 1, 'pass', $4, false, $5, 'test-timings-Linux-1')`, [project, run, `q${run}`, 10 * 60_000, ago(at + 1)]);
  }
  assert.deepEqual((await ciTimesReading(db, project, NOW))?.legs.pulls, [{ pull: 13, checks: 7, full: false, packages: [], setup: { minutes: 7, runs: 3 } }]);
});

const cycleSeed = (db: CiTimesDb, project: string) => {
  let id = 0;
  return {
    pull: (pull: number, mergedAgo: number) => db.query("INSERT INTO ci_pulls (project, repository, pull, ready_at, merged_at) VALUES ($1, 'acme/shop', $2, $3, $4)", [project, pull, ago(mergedAgo + 60), ago(mergedAgo)]),
    run: async (event: string, pull: number | null, createdAgo: number, attempts: (string | null)[], trigger: { sha?: string; workflow?: string } = {}) => {
      const run = ++id;
      await db.query(
        `INSERT INTO ci_runs (project, repository, run_id, attempt, workflow, event, pull, head_sha, created_at, started_at, ended_at, status, conclusion)
          VALUES ($1, 'acme/shop', $2, $3, $8, $4, $5, $6, $7, $7, $7, 'completed', 'success')`,
        [project, run, attempts.length, event, pull, trigger.sha ?? `sha${run}`, ago(createdAgo), trigger.workflow ?? "CI"]);
      for (const [index, conclusion] of attempts.entries()) {
        await db.query(
          "INSERT INTO ci_run_attempts (project, run_id, attempt, status, conclusion, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
          [project, run, index + 1, conclusion === null ? "in_progress" : "completed", conclusion, ago(createdAgo)]);
      }
    },
    reading: () => db.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, ago(2)]),
  };
};

test("6.19 · the CI times reading gives the mean per pull request merged in the last 7 days of the cycles its triggers took (each trigger's highest attempt), and of those that failed, a pull request with no run counting as none", async (t) => {
  const { db, project } = await store(t);
  const seed = cycleSeed(db, project);
  await seed.pull(1, DAY);
  await seed.pull(2, 2 * DAY);
  await seed.pull(3, 3 * DAY);
  await seed.pull(4, 8 * DAY);
  await seed.reading();

  await seed.run("pull_request", 1, DAY + 90, ["failure", "startup_failure", "success"]);
  await seed.run("merge_group", 1, DAY + 30, ["success"]);
  await seed.run("pull_request", 2, 2 * DAY + 90, ["timed_out", "success"]);
  await seed.run("pull_request", 2, 2 * DAY + 60, ["cancelled"]);
  await seed.run("merge_group", 2, 2 * DAY + 30, [null]);
  await seed.run("merge_group", 2, 2 * DAY + 20, ["success"]);
  await seed.run("pull_request", 4, 8 * DAY + 30, ["failure", "failure", "failure"]);
  await seed.run("pull_request", 5, 3 * DAY, ["failure"]);
  await seed.run("push", 1, DAY + 30, ["failure"]);
  await seed.run("pull_request", null, DAY + 30, ["failure"]);

  assert.deepEqual((await ciTimesReading(db, project, NOW))?.cycles, { runs: 3, failed: 1 }, "pull 1 took 4 runs and 2 failed, pull 2 took 5 and 1, pull 3 none: 9 and 3 over 3 pull requests");
});

const WORKFLOWS = ["CI", "Capability list", "CodeQL"];

test("6.19 · a clean pull request whose three workflows ran at the pull request and in the merge queue reads 2 cycles and none failed, each push and each queue entry being one cycle however many workflows it set off", async (t) => {
  const { db, project } = await store(t);
  const seed = cycleSeed(db, project);
  await seed.pull(1, DAY);
  await seed.pull(2, 2 * DAY);
  await seed.reading();

  for (const workflow of WORKFLOWS) {
    await seed.run("pull_request", 1, DAY + 60, ["success"], { sha: "p1", workflow });
    await seed.run("merge_group", 1, DAY + 30, ["success"], { sha: "m1", workflow });
    await seed.run("pull_request", 2, 2 * DAY + 90, ["success"], { sha: "p2a", workflow });
    await seed.run("pull_request", 2, 2 * DAY + 60, ["success"], { sha: "p2b", workflow });
    await seed.run("merge_group", 2, 2 * DAY + 30, ["success"], { sha: "m2", workflow });
  }

  assert.deepEqual((await ciTimesReading(db, project, NOW))?.cycles, { runs: 2.5, failed: 0 }, "pull 1 took 2 triggers and pull 2 took 3, 18 workflow runs between them");
});

test("6.19 · a re-run of one workflow in a trigger adds one cycle, the other workflows' first attempts being the same cycle", async (t) => {
  const { db, project } = await store(t);
  const seed = cycleSeed(db, project);
  await seed.pull(1, DAY);
  await seed.reading();

  await seed.run("pull_request", 1, DAY + 60, ["success"], { sha: "p1", workflow: "CI" });
  await seed.run("pull_request", 1, DAY + 60, ["success", "success"], { sha: "p1", workflow: "Capability list" });
  await seed.run("pull_request", 1, DAY + 60, ["success"], { sha: "p1", workflow: "CodeQL" });
  for (const workflow of WORKFLOWS) await seed.run("merge_group", 1, DAY + 30, ["success"], { sha: "m1", workflow });

  assert.deepEqual((await ciTimesReading(db, project, NOW))?.cycles, { runs: 3, failed: 0 });
});

test("6.19 · a trigger with one red workflow among three counts one failed cycle, and two red in the same attempt still count one", async (t) => {
  const { db, project } = await store(t);
  const seed = cycleSeed(db, project);
  await seed.pull(1, DAY);
  await seed.pull(2, 2 * DAY);
  await seed.reading();

  await seed.run("pull_request", 1, DAY + 60, ["success"], { sha: "p1", workflow: "CI" });
  await seed.run("pull_request", 1, DAY + 60, ["failure"], { sha: "p1", workflow: "Capability list" });
  await seed.run("pull_request", 1, DAY + 60, ["success"], { sha: "p1", workflow: "CodeQL" });
  for (const workflow of WORKFLOWS) await seed.run("merge_group", 1, DAY + 30, ["success"], { sha: "m1", workflow });
  await seed.run("pull_request", 2, 2 * DAY + 60, ["timed_out"], { sha: "p2", workflow: "CI" });
  await seed.run("pull_request", 2, 2 * DAY + 60, ["startup_failure"], { sha: "p2", workflow: "Capability list" });
  await seed.run("pull_request", 2, 2 * DAY + 60, ["success"], { sha: "p2", workflow: "CodeQL" });
  for (const workflow of WORKFLOWS) await seed.run("merge_group", 2, 2 * DAY + 30, ["success"], { sha: "m2", workflow });

  assert.deepEqual((await ciTimesReading(db, project, NOW))?.cycles, { runs: 2, failed: 1 }, "each pull request took 2 cycles and 1 of them failed");
});

test("6.19 · cycle n of a trigger failed when any workflow's attempt n failed: a red first attempt of one workflow and a red second of another are two failed cycles, and a workflow with fewer attempts does not hide the later ones", async (t) => {
  const { db, project } = await store(t);
  const seed = cycleSeed(db, project);
  await seed.pull(1, DAY);
  await seed.pull(2, 2 * DAY);
  await seed.reading();

  await seed.run("pull_request", 1, DAY + 60, ["failure", "success"], { sha: "p1", workflow: "CI" });
  await seed.run("pull_request", 1, DAY + 60, ["success", "failure"], { sha: "p1", workflow: "CodeQL" });
  await seed.run("pull_request", 2, 2 * DAY + 60, ["success"], { sha: "p2", workflow: "CI" });
  await seed.run("pull_request", 2, 2 * DAY + 60, ["success", "success", "failure"], { sha: "p2", workflow: "CodeQL" });

  assert.deepEqual((await ciTimesReading(db, project, NOW))?.cycles, { runs: 2.5, failed: 1.5 }, "pull 1: 2 cycles, 2 failed; pull 2: 3 cycles, 1 failed");
});

test("6.19 · a run created at or after its pull request merged is not a cycle of it, and a pull request merged exactly 7 days ago counts while one merged exactly now does not", async (t) => {
  const { db, project } = await store(t);
  const seed = cycleSeed(db, project);
  await seed.pull(1, DAY);
  await seed.pull(2, 7 * DAY);
  await seed.pull(3, 0);
  await seed.reading();

  await seed.run("pull_request", 1, DAY + 1, ["success"]);
  await seed.run("merge_group", 1, DAY, ["failure"]);
  await seed.run("merge_group", 1, DAY - 1, ["failure"]);
  await seed.run("pull_request", 2, 7 * DAY + 1, ["failure", "success"]);
  await seed.run("pull_request", 3, 5, ["failure", "failure", "failure"]);

  assert.deepEqual((await ciTimesReading(db, project, NOW))?.cycles, { runs: 1.5, failed: 0.5 });
});

test("6.19 · with no pull request merged in the last 7 days the CI times reading gives no cycles, whatever else was recorded", async (t) => {
  const { db, project } = await store(t);
  const seed = cycleSeed(db, project);
  await seed.reading();
  await seed.pull(1, 8 * DAY);
  await seed.run("pull_request", 1, 8 * DAY + 30, ["failure"]);
  await seed.run("pull_request", 2, DAY, ["failure"]);

  const reading = await ciTimesReading(db, project, NOW);
  assert.ok(reading);
  assert.equal(reading.cycles, undefined);
});
