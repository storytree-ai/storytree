import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { escapeKinds } from "@storytree/ci-harvest/kinds";
import { connect, useStoryKinds, type Library, type Storytree } from "@storytree/library";
import { createTestRole, dropTestRoles, testRoleUrl, testServerUrl, uniqueProjectName, withTestClient, withTestClientAs } from "@storytree/library/testing/pg";
import { mounted, type DoorWords, type Verb, type VerbContext, type VerbInputs } from "@storytree/library/verbs";
import { forgetProjectActivity, openActivityLog } from "@storytree/session-management";
import { changeSharedTables } from "@storytree/session-management/testing/shared-tables";
import { removeTemp } from "@storytree/test-waits";

import { MEASURE_READINGS_DATABASE, measureReadingsPool, writeReadings, type MeasureReadingRow, type MeasureReadingsDb } from "./index.js";
import { measureKinds } from "./kind.js";
import { CODE_MEASURES_FAMILIES } from "./verbs.js";

useStoryKinds([...escapeKinds, ...measureKinds]);

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const WINDOW = { from: "2026-11-01", to: "2026-11-14" };

const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}T12:00:00.000Z`;
const commit = (label: string) => label.padEnd(40, "0");

function cloudSessionGrants(cloud: string, project: string): string {
  return readFileSync(new URL("../../library-host/src/cloud-session-measure-readings-grants.sql", import.meta.url), "utf8")
    .replaceAll(':"cloud_role"', `"${cloud}"`)
    .replaceAll(":'cloud_role'", `'${cloud}'`)
    .replaceAll(":'cloud_project'", `'${project}'`);
}

const eachTable = (...changes: string[]) => ["measure_readings", "measure_recordings"].flatMap((table) => changes.map((change) => `ALTER TABLE ${table} ${change}`)).join("; ");

const runGrants = (cloud: string, project: string) => changeSharedTables(MEASURE_READINGS_DATABASE, (client) => client.query(cloudSessionGrants(cloud, project)));

async function cloudRights(cloud: string) {
  return withTestClient(async (client) => {
    const schema = await client.query("SELECT has_schema_privilege($1, 'public', 'USAGE') AS uses, has_schema_privilege($1, 'public', 'CREATE') AS may_create", [cloud]);
    const database = await client.query("SELECT a.privilege_type AS privilege FROM pg_database d, aclexplode(d.datacl) a, pg_roles r WHERE d.datname = current_database() AND r.oid = a.grantee AND r.rolname = $1 ORDER BY 1", [cloud]);
    const tables = await client.query(
      `SELECT c.relname AS table, p.privilege
         FROM pg_class c, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p(privilege)
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND has_table_privilege($1, c.oid, p.privilege)
        ORDER BY 1, 2`,
      [cloud],
    );
    const policies = await client.query("SELECT tablename, policyname, permissive, cmd, qual, with_check, roles::text[] AS roles FROM pg_policies WHERE $1 = ANY (roles) ORDER BY tablename, policyname", [cloud]);
    return { schema: schema.rows[0], database: database.rows, tables: tables.rows, policies: policies.rows as { tablename: string; policyname: string }[] };
  }, MEASURE_READINGS_DATABASE);
}

const READ_ONLY = ["measure_readings", "measure_recordings", "storytree_setup"].map((table) => ({ table, privilege: "SELECT" }));

function reading(project: string, story: string, measure: string, n: number, value: number): MeasureReadingRow {
  return { project, story, measure, version: 1, value, unit: "lines", commit: commit(`c${n}`), committed: day(n), machine: "mint", runs: 1, spread: null, readAt: "2026-11-18T06:00:00.000Z" };
}

const recordReading = (db: MeasureReadingsDb, project: string, label: string) =>
  db.query("INSERT INTO measure_recordings (project, machine, commit, recorded_at) VALUES ($1, 'mint', $2, $3)", [project, commit(label), "2026-11-18T06:00:00.000Z"]);

async function readingsSeen(db: MeasureReadingsDb, projects?: readonly string[]) {
  const { rows } = await db.query<{ project: string; story: string; measure: string; commit: string; value: number }>(
    `SELECT project, story, measure, commit, value FROM measure_readings ${projects === undefined ? "" : "WHERE project = ANY ($1)"} ORDER BY project, commit`,
    projects === undefined ? [] : [projects],
  );
  return rows;
}

async function recordingsSeen(db: MeasureReadingsDb, projects?: readonly string[]) {
  const { rows } = await db.query<{ project: string; machine: string; commit: string }>(
    `SELECT project, machine, commit FROM measure_recordings ${projects === undefined ? "" : "WHERE project = ANY ($1)"} ORDER BY project, commit`,
    projects === undefined ? [] : [projects],
  );
  return rows;
}

interface World {
  readonly project: string;
  readonly other: string;
  readonly cloud: string;
  readonly story: string;
  readonly measure: string;
  readonly owner: MeasureReadingsDb;
  readonly inCloud: Storytree;
  readonly cloudDb: () => Promise<MeasureReadingsDb>;
  readonly context: VerbContext;
}

async function withCloudAccount(body: (world: World) => Promise<void>): Promise<void> {
  const [project, other] = [uniqueProjectName(), uniqueProjectName()];
  const cloud = `${project}-cloud`;
  const folder = await mkdtemp(path.join(tmpdir(), "code-measures-cloud-"));
  const onBox = await connect({ url: testServerUrl() });
  let library: Library | undefined;
  let inCloud: Storytree | undefined;
  let log: Awaited<ReturnType<typeof openActivityLog>> | undefined;
  try {
    library = await onBox.openProject(project);
    log = await openActivityLog(onBox);
    const owner = await measureReadingsPool(onBox);
    await createTestRole(cloud, { createdb: false });
    await changeSharedTables(MEASURE_READINGS_DATABASE, (client) => client.query(eachTable("NO FORCE ROW LEVEL SECURITY", "DISABLE ROW LEVEL SECURITY")));
    const story = (await library.addStory({ title: "Alpha tools" })).id;
    const measure = (await library.writeKnowledge("measure", { title: "Source lines", description: "Source lines, for the cloud session test", story, base: true, reads: "source lines", unit: "lines", better: "lower", howRead: "from the story's measures", machine: "mint", runs: 1, version: 1 } as never)).id;
    await writeReadings(owner, [
      reading(project, story, measure, 2, 12_040),
      reading(project, story, measure, 3, 12_110),
      reading(project, story, measure, 4, 12_400),
      reading(other, story, measure, 5, 999),
    ]);
    await recordReading(owner, project, "c4");
    await recordReading(owner, other, "c5");
    await runGrants(cloud, project);
    const server = await connect({ url: testRoleUrl(cloud) });
    inCloud = server;
    const context = { folder, project, session: "cloud-lane", library, server, log } as unknown as VerbContext;
    await body({ project, other, cloud, story, measure, owner, inCloud: server, cloudDb: () => measureReadingsPool(server), context });
  } finally {
    await Promise.allSettled([inCloud?.close(), log?.close()]);
    await changeSharedTables(MEASURE_READINGS_DATABASE, async (client) => {
      const made = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [cloud]);
      if (made.rows.length > 0) await client.query(`DROP OWNED BY "${cloud}"`);
      await client.query("DELETE FROM measure_readings WHERE project = ANY ($1)", [[project, other]]);
      await client.query("DELETE FROM measure_recordings WHERE project = ANY ($1)", [[project, other]]);
      await client.query(eachTable("NO FORCE ROW LEVEL SECURITY"));
    });
    await forgetProjectActivity(onBox, project);
    await library?.close();
    await onBox.dropProject(project);
    await onBox.close();
    await dropTestRoles([cloud]);
    await removeTemp(folder);
  }
}

function storyVerb(): Verb<VerbInputs, VerbContext> {
  const family = CODE_MEASURES_FAMILIES.find((one) => one.name === "code-measures");
  const verb = family?.verbs.find((one) => mounted(one.command) && one.command.name === "story") as Verb<VerbInputs, VerbContext> | undefined;
  assert.ok(verb !== undefined, "the code-measures family has a story verb");
  return verb;
}

interface StoryReport {
  readonly stories: readonly { id: string; measures: readonly { measure: string; latest?: number; readings: readonly { commit: string; committed: string; value: number }[] }[] }[];
}

test("3.10 · the cloud sessions' account, under cloud-session-measure-readings-grants.sql as written, reads its project's stored readings through storytree code-measures story", async () => {
  await withCloudAccount(async ({ story, measure, context }) => {
    const verb = storyVerb();
    const raw = JSON.parse((await verb.act({ json: true, raw: true, ...WINDOW }, context, WORDS)).text) as StoryReport;
    assert.deepEqual(raw.stories.map(({ id }) => id), [story]);
    assert.deepEqual(
      raw.stories[0]?.measures.map((one) => [one.measure, one.latest, one.readings.map((held) => [held.commit, held.committed, held.value])]),
      [[measure, 12_400, [[commit("c2"), day(2), 12_040], [commit("c3"), day(3), 12_110], [commit("c4"), day(4), 12_400]]]],
    );
    const rawText = (await verb.act({ json: false, raw: true, ...WINDOW }, context, WORDS)).text;
    assert.match(rawText, /2026-11-02 12,?040[\s\S]*2026-11-03 12,?110[\s\S]*2026-11-04 12,?400/);
    const summary = (await verb.act({ json: false, ...WINDOW }, context, WORDS)).text;
    assert.match(summary, /latest 12,400 on 2026-11-04/);
    assert.match(summary, /3 readings held/);
  });
});

test("3.10 · row-level security shows the cloud sessions' account only its project's readings and recordings, while the owner reads and records as before", async () => {
  await withCloudAccount(async ({ project, other, story, measure, owner, cloudDb, context }) => {
    const db = await cloudDb();
    const own = [[2, 12_040], [3, 12_110], [4, 12_400]].map(([n, value]) => ({ project, story, measure, commit: commit(`c${n}`), value }));
    assert.deepEqual(await readingsSeen(db), own);
    assert.deepEqual(await recordingsSeen(db), [{ project, machine: "mint", commit: commit("c4") }]);
    assert.deepEqual(await readingsSeen(db, [other]), []);
    assert.deepEqual(await recordingsSeen(db, [other]), []);
    const elsewhere = JSON.parse((await storyVerb().act({ json: true, raw: true, ...WINDOW }, { ...context, project: other }, WORDS)).text) as StoryReport;
    assert.deepEqual(elsewhere.stories[0]?.measures.map((one) => [one.measure, one.readings]), [[measure, []]]);

    await writeReadings(owner, [reading(other, story, measure, 6, 1_000)]);
    await recordReading(owner, other, "c6");
    assert.deepEqual(
      (await readingsSeen(owner, [project, other])).map((row) => [row.project, row.value]).sort(),
      [[other, 1_000], [other, 999], [project, 12_040], [project, 12_110], [project, 12_400]].sort(),
    );
    assert.deepEqual(
      (await recordingsSeen(owner, [project, other])).map((row) => [row.project, row.commit]).sort(),
      [[other, commit("c5")], [other, commit("c6")], [project, commit("c4")]].sort(),
    );
  });
});

test("3.10 · the cloud sessions' account is refused adding, changing or removing a reading or a recording, and any change to the tables", async () => {
  await withCloudAccount(async ({ project, other, cloud, story, measure, owner, cloudDb }) => {
    const readings = await readingsSeen(owner, [project, other]);
    const recordings = await recordingsSeen(owner, [project, other]);
    const db = await cloudDb();
    const { policies } = await cloudRights(cloud);
    assert.deepEqual([...new Set(policies.map((policy) => policy.tablename))], ["measure_readings", "measure_recordings"]);

    await assert.rejects(writeReadings(db, [reading(project, story, measure, 7, 1)]), /permission denied/);
    await assert.rejects(writeReadings(db, [reading(project, story, measure, 2, 1)]), /permission denied/);
    await assert.rejects(recordReading(db, project, "c7"), /permission denied/);

    const refused = (statement: string) => withTestClientAs(cloud, async (client) => {
      await client.query("BEGIN");
      try {
        await client.query(statement);
      } finally {
        await client.query("ROLLBACK");
      }
    }, MEASURE_READINGS_DATABASE);
    for (const change of [
      `INSERT INTO measure_readings (project, story, measure, version, commit, machine, value, unit, committed, runs, read_at) VALUES ('${other}', 's', 'm', 1, 'c', 'mint', 1, 'lines', now(), 1, now())`,
      "UPDATE measure_readings SET value = 0",
      "DELETE FROM measure_readings",
      "TRUNCATE measure_readings",
      `INSERT INTO measure_recordings (project, machine, commit, recorded_at) VALUES ('${other}', 'mint', 'c', now())`,
      "UPDATE measure_recordings SET recorded_at = now()",
      "DELETE FROM measure_recordings",
      "TRUNCATE measure_recordings",
      "INSERT INTO storytree_setup (digest) VALUES ('cloud')",
      "UPDATE storytree_setup SET at = now()",
      "DELETE FROM storytree_setup",
      "TRUNCATE storytree_setup",
      "CREATE TABLE cloud_own (n int)",
      "ALTER TABLE measure_readings ADD COLUMN cloud_own integer",
      "ALTER TABLE measure_recordings ADD COLUMN cloud_own integer",
      "ALTER TABLE measure_readings DISABLE ROW LEVEL SECURITY",
      "ALTER TABLE measure_recordings DISABLE ROW LEVEL SECURITY",
      "CREATE POLICY cloud_own ON measure_readings USING (true)",
      "CREATE POLICY cloud_own ON measure_recordings USING (true)",
      ...policies.map((policy) => `DROP POLICY "${policy.policyname}" ON ${policy.tablename}`),
      "CREATE INDEX cloud_own ON measure_readings (project)",
      "DROP TABLE measure_readings",
      "DROP TABLE measure_recordings",
    ]) {
      await assert.rejects(refused(change), /must be owner|permission denied/, change);
    }
    assert.deepEqual(await readingsSeen(owner, [project, other]), readings);
    assert.deepEqual(await recordingsSeen(owner, [project, other]), recordings);
  });
});

test("3.10 · cloud-session-measure-readings-grants.sql grants only reading, and run again changes nothing more", async () => {
  await withCloudAccount(async ({ project, cloud, cloudDb }) => {
    const first = await cloudRights(cloud);
    assert.deepEqual(first.tables, READ_ONLY);
    assert.deepEqual(first.schema, { uses: true, may_create: false });
    await runGrants(cloud, project);
    assert.deepEqual(await cloudRights(cloud), first);
    assert.deepEqual((await recordingsSeen(await cloudDb())).map((row) => row.project), [project]);
  });
});

test("3.10 · cloud-session-measure-readings-grants.sql as written refuses another database and changes no privilege there or on the measure readings", async () => {
  const project = uniqueProjectName();
  const cloud = `${project}-cloud`;
  const onBox = await connect({ url: testServerUrl() });
  const elsewhere = () => withTestClient(async (client) => (await client.query(
    "SELECT current_database() AS database, has_database_privilege($1, current_database(), 'CONNECT') AS may_connect, has_schema_privilege($1, 'public', 'USAGE') AS uses_schema, has_schema_privilege($1, 'public', 'CREATE') AS may_create",
    [cloud],
  )).rows[0]);
  try {
    await measureReadingsPool(onBox);
    await createTestRole(cloud, { createdb: false });
    const before = await cloudRights(cloud);
    const elsewhereBefore = await elsewhere();
    await assert.rejects(
      withTestClient((client) => client.query(cloudSessionGrants(cloud, project))),
      /connected to .*, not storytree-measure-readings/,
    );
    assert.deepEqual(await cloudRights(cloud), before);
    assert.deepEqual(await elsewhere(), elsewhereBefore);
  } finally {
    await onBox.close();
    await dropTestRoles([cloud]);
  }
});

test("3.10 · cloud-session-measure-readings-grants.sql as written refuses an account that may not act as the database's owner and changes no privilege", async () => {
  const project = uniqueProjectName();
  const cloud = `${project}-cloud`;
  const onBox = await connect({ url: testServerUrl() });
  try {
    await measureReadingsPool(onBox);
    await createTestRole(cloud, { createdb: false });
    const before = await cloudRights(cloud);
    await assert.rejects(
      withTestClientAs(cloud, (client) => client.query(cloudSessionGrants(cloud, project)), MEASURE_READINGS_DATABASE),
      new RegExp(`${cloud} may not act as .*, the role that owns storytree-measure-readings`),
    );
    assert.deepEqual(await cloudRights(cloud), before);
  } finally {
    await onBox.close();
    await dropTestRoles([cloud]);
  }
});
