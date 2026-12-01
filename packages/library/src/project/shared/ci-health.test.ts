// Capability 28 · Shared library
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { QueryResult } from "pg";

import { connect } from "@storytree/library";

import { Knowledge } from "../../knowledge/index.js";
import { connect as connectProjects } from "../index.js";
import { NumberTakenError } from "../../records/index.js";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl as as, uniqueProjectName, withTestClient, withTestClientAs } from "../../testing/pg.js";

type LibraryProject = Awaited<ReturnType<Awaited<ReturnType<typeof connect>>["openProject"]>>;
type OwnerProject = Awaited<ReturnType<Awaited<ReturnType<typeof connectProjects>>["openProject"]>>;
type AsCi = (sql: string, params?: unknown[]) => Promise<QueryResult>;

async function assertCiWritesOnlyPlanAndHealth(world: { recorder: LibraryProject; onLaptop: LibraryProject; ownerProject: OwnerProject; asCi: AsCi; story: { id: string } }): Promise<void> {
  const { recorder, onLaptop, ownerProject, asCi, story } = world;
  await assert.rejects(recorder.addStory({ title: "Refunds", description: "Written by CI?" }), /row-level security/);
  assert.equal(await recorder.editStory(story.id, { title: "Renamed by CI" }), null);
  assert.equal((await asCi("UPDATE record SET fields = '{}' WHERE id = $1", [story.id])).rowCount, 0);
  await assert.rejects(
    asCi("INSERT INTO record_event (record_id, type, action, record) VALUES ($1, 'health', 'updated', '{}')", [story.id]),
    /row-level security/,
    "no history entry under another record's id, even one that says it is health",
  );
  assert.deepEqual((await onLaptop.projectTree()).stories.map((each) => [each.title, each.description]), [["Checkout", "Paying for an order."]]);
  assert.deepEqual((await recorder.projectTree()).stories.map((each) => each.title), ["Checkout"]);
  const PLAN_AND_HEALTH = "('health', 'story', 'capability', 'contract', 'arc', 'increment', 'anchor')";
  assert.equal((await asCi(`SELECT count(*)::int AS n FROM record WHERE type NOT IN ${PLAN_AND_HEALTH}`)).rows[0].n, 0);
  assert.equal((await asCi(`SELECT count(*)::int AS n FROM record_event WHERE type NOT IN ${PLAN_AND_HEALTH}`)).rows[0].n, 0);
  const hidden = (await ownerProject.records.list("decision"))[0];
  assert.ok(hidden, "the owner has decisions CI cannot see");
  await assert.rejects(
    asCi("INSERT INTO record_event (record_id, type, action, record) VALUES ($1, 'health', 'updated', '{\"type\": \"health\"}')", [hidden.id]),
    /row-level security/,
    "no history entry under the id of a record it cannot see",
  );
  for (const ddl of [
    "CREATE INDEX IF NOT EXISTS record_updated_idx ON record (updated_at)",
    "ALTER TABLE record DISABLE ROW LEVEL SECURITY",
    "DROP POLICY IF EXISTS ci_health_insert ON record",
    "CREATE TABLE ci_own (n int)",
  ]) {
    await assert.rejects(asCi(ddl), /must be owner|permission denied/, ddl);
  }
}

const GRANTS_FILES = ["infra/ci-health/grants.sql", "packages/library-host/src/grants.sql"];

for (const source of GRANTS_FILES) test(`28.16 CI's health account (${source}) writes health without controlling storytree decision numbers`, async () => {
  const run = uniqueProjectName();
  const [owner, ci, creator] = [`${run}-owner@storytree.test`, `${run}-ci-health@storytree.test`, `${run}-creator`];
  const database = `storytree_${run}`;
  const opened: { close(): Promise<void> }[] = [];
  try {
    await createTestRole(owner, { createdb: false });
    await createTestRole(ci, { createdb: false });
    await createTestRole(creator, { createdb: true, login: false });
    await withTestClient((client) => client.query(`GRANT "${creator}" TO "${owner}"`));

    const laptop = await connect({ url: as(owner) });
    opened.push(laptop);
    const onLaptop = await laptop.openProject(run);
    const story = await onLaptop.addStory({ title: "Checkout", description: "Paying for an order." });
    const capability = await onLaptop.addCapability({ title: "1 · Card payment", story: story.id });
    const contract = await onLaptop.addContract({ title: "1.1 · A declined card is refused", capability: capability.id });

    const grants = readFileSync(new URL(`../../../../../${source}`, import.meta.url), "utf8")
      .replaceAll("storytree_storytree", database).replaceAll(':"ci_role"', `"${ci}"`).replaceAll(":'ci_role'", `'${ci}'`);
    await withTestClientAs(owner, (client) => client.query(grants), database);

    const ownerProjects = await connectProjects({ url: as(owner) });
    opened.push(ownerProjects);
    const ownerProject = await ownerProjects.openProject(run);
    const decisions = new Knowledge(ownerProject.records, "storytree");
    const decision = { title: "Use a queue", text: "Jobs wait their turn.", status: "accepted" as const };
    await decisions.setDecisionNumberFloor(662, { apply: true });
    assert.equal((await decisions.recordDecision(decision)).fields.number, 663);
    await ownerProject.transactions.save({ id: "old-artifact", type: "legacy", fields: { number: 1000 } });
    await ownerProject.transactions.retire({ id: "old-artifact", reason: "its number remains reserved" });

    const onCi = await connect({ url: as(ci) });
    opened.push(onCi);
    const recorder = await onCi.openProject(run);
    const asCi = (sql: string, params: unknown[] = []) => withTestClientAs(ci, (client) => client.query(sql, params), database);
    await recorder.recordVerified(contract.id, "passing", { by: "storytree test run on CI", note: "1/1 tests passed" });
    assert.equal((await onLaptop.health(contract.id)).verified.state, "passing", "the owner reads what CI recorded");

    const poison = { id: "fresh-health", type: "health", version: 1, fields: { number: 5000 } };
    assert.equal((await asCi(
      "INSERT INTO record_event (record_id, type, action, record) VALUES ($1, 'health', 'created', $2::jsonb)",
      [poison.id, JSON.stringify(poison)],
    )).rowCount, 1, "the authored grants accept the health event");
    assert.equal(await ownerProject.transactions.get(poison.id), null, "history alone exercises the boundary");
    await assert.rejects(asCi(
      "INSERT INTO record_event (record_id, type, action, record) VALUES ('forbidden-decision', 'decision', 'created', $1::jsonb)",
      [JSON.stringify({ ...poison, id: "forbidden-decision", type: "decision" })],
    ), /row-level security/);
    await assert.rejects(asCi(
      "INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ('forbidden-decision', 'decision', 1, $1::jsonb, now(), now())",
      [JSON.stringify({ ...decision, number: 5000 })],
    ), /row-level security/);
    assert.equal((await decisions.recordDecision(decision)).fields.number, 1001, "only non-health history raises the floor");
    await assert.rejects(decisions.recordDecision({ ...decision, number: 1000 }), NumberTakenError);
    assert.equal((await decisions.recordDecision({ ...decision, number: 5000 })).fields.number, 5000, "health cannot reserve an explicit number");
    await assert.rejects(decisions.recordDecision({ ...decision, number: 5000 }), NumberTakenError, "the owner's decision now reserves it");
    assert.equal((await decisions.recordDecision(decision)).fields.number, 5001, "owner decisions still advance numbering");

    await assertCiWritesOnlyPlanAndHealth({ recorder, onLaptop, ownerProject, asCi, story });

    await onLaptop.addStory({ title: "Refunds", description: "Written by the owner." });
  } finally {
    await Promise.allSettled(opened.map((storytree) => storytree.close()));
    await dropTestDatabases([database]);
    await dropTestRoles([ci, owner, creator]);
  }
});

for (const source of GRANTS_FILES) test(`28.16 Granted (${source}) before the floor is set, CI's health at the floor's id neither sets nor blocks it`, async () => {
  const run = uniqueProjectName();
  const [owner, ci, creator] = [`${run}-owner@storytree.test`, `${run}-ci-health@storytree.test`, `${run}-creator`];
  const database = `storytree_${run}`;
  const opened: { close(): Promise<void> }[] = [];
  try {
    await createTestRole(owner, { createdb: false });
    await createTestRole(ci, { createdb: false });
    await createTestRole(creator, { createdb: true, login: false });
    await withTestClient((client) => client.query(`GRANT "${creator}" TO "${owner}"`));
    const ownerProjects = await connectProjects({ url: as(owner) });
    opened.push(ownerProjects);
    const ownerProject = await ownerProjects.openProject(run);
    const decisions = new Knowledge(ownerProject.records, "storytree");
    const grants = readFileSync(new URL(`../../../../../${source}`, import.meta.url), "utf8")
      .replaceAll("storytree_storytree", database).replaceAll(':"ci_role"', `"${ci}"`).replaceAll(":'ci_role'", `'${ci}'`);
    await withTestClientAs(owner, (client) => client.query(grants), database);

    const forged = { id: "project-decision-number-floor", type: "health", version: 1, fields: { floor: 900000 } };
    await withTestClientAs(ci, (client) => client.query(
      "INSERT INTO record_event (record_id, type, action, record) VALUES ($1, 'health', 'created', $2::jsonb)",
      [forged.id, JSON.stringify(forged)],
    ), database);
    await assert.rejects(decisions.recordDecision({ title: "Use a queue", text: "Jobs wait.", status: "accepted" }), /floor is unset/, "health history is no floor");

    assert.equal(await decisions.setDecisionNumberFloor(662, { apply: true }), 662, "health history does not block the owner's floor");
    await assert.rejects(decisions.setDecisionNumberFloor(700, { apply: true }), /already set to 662/);
    assert.equal((await decisions.recordDecision({ title: "Use a queue", text: "Jobs wait.", status: "accepted" })).fields.number, 663);
  } finally {
    await Promise.allSettled(opened.map((storytree) => storytree.close()));
    await dropTestDatabases([database]);
    await dropTestRoles([ci, owner, creator]);
  }
});
