import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { createTestRole, dropTestRoles, testRoleUrl, testServerUrl, uniqueProjectName, withTestClient, withTestClientAs } from "@storytree/library/testing/pg";

import type pg from "pg";

import { LEASES_DATABASE, leasesPool, takeLease } from "./index.js";

async function changeSharedLeases<T>(change: (client: pg.Client) => Promise<T>): Promise<T> {
  return withTestClient(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("LOCK TABLE storytree_setup, lease_tickets, lease_moves, lease_history IN ACCESS EXCLUSIVE MODE");
      const result = await change(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }, LEASES_DATABASE);
}

function cloudSessionGrants(cloud: string): string {
  return readFileSync(new URL("../../library-host/src/cloud-session-leases-grants.sql", import.meta.url), "utf8")
    .replaceAll("storytree-leases", LEASES_DATABASE)
    .replaceAll(':"cloud_role"', `"${cloud}"`)
    .replaceAll(":'cloud_role'", `'${cloud}'`);
}

async function cloudPrivileges(cloud: string) {
  const result = await withTestClient((client) => client.query(
    `SELECT has_database_privilege($1, $2, 'CONNECT') AS may_connect,
            has_schema_privilege($1, 'public', 'USAGE') AS uses_schema,
            has_schema_privilege($1, 'public', 'CREATE') AS may_create,
            has_table_privilege($1, 'storytree_setup', 'SELECT') AS reads,
            has_table_privilege($1, 'lease_tickets', 'SELECT, INSERT, UPDATE, DELETE') AS uses_leases,
            has_sequence_privilege($1, 'lease_tickets_ticket_seq', 'USAGE') AS uses_sequence,
            has_table_privilege($1, 'lease_moves', 'SELECT, INSERT, UPDATE, DELETE') AS uses_history,
            pg_has_role($1, datdba, 'SET') AS may_act_as_owner
       FROM pg_database WHERE datname = $2`,
    [cloud, LEASES_DATABASE],
  ), LEASES_DATABASE);
  return result.rows[0];
}

async function wrongDatabasePrivileges(cloud: string) {
  const result = await withTestClient((client) => client.query(
    `SELECT current_database() AS database,
            has_database_privilege($1, current_database(), 'CONNECT') AS may_connect,
            has_schema_privilege($1, 'public', 'USAGE') AS uses_schema,
            has_schema_privilege($1, 'public', 'CREATE') AS may_create`,
    [cloud],
  ));
  return result.rows[0];
}

test("1.16 · The cloud sessions' account opens the lease database through leasesPool, takes and releases a lease under cloud-session-leases-grants.sql as written, and is refused any change to the tables", async () => {
  const run = uniqueProjectName();
  const cloud = `${run}-cloud`;
  const key = `heavy-run:${run}`;
  const holder = { session: "cloud-lane", reason: "pnpm gate", machine: "cloud", pid: process.pid };
  const onBox = await connect({ url: testServerUrl() });
  let inCloud: Storytree | undefined;
  try {
    const owner = await leasesPool(onBox);
    await createTestRole(cloud, { createdb: false });
    await changeSharedLeases((client) => client.query(cloudSessionGrants(cloud)));

    inCloud = await connect({ url: testRoleUrl(cloud) });
    const db = await leasesPool(inCloud);
    const lease = await takeLease({ db, key, capacity: 1, holder, alive: () => true });
    assert.equal(lease.inUse, 0);
    const held = await owner.query<{ ticket: number; session: string; reason: string; machine: string; pid: number; held_at: Date | null }>(
      "SELECT ticket, session, reason, machine, pid, held_at FROM lease_tickets WHERE key = $1",
      [key],
    );
    assert.deepEqual(held.rows.map(({ held_at, ...row }) => row), [{ ticket: Number(lease.ticket), ...holder }]);
    assert.ok(held.rows[0]?.held_at instanceof Date, "the taken ticket holds its place");

    await lease.release();
    assert.deepEqual((await owner.query("SELECT ticket FROM lease_tickets WHERE key = $1", [key])).rows, []);

    const sql = (statement: string) => withTestClientAs(cloud, (client) => client.query(statement), LEASES_DATABASE);
    for (const change of [
      "TRUNCATE lease_tickets",
      "TRUNCATE lease_moves",
      "CREATE TABLE cloud_own (n int)",
      "ALTER TABLE lease_tickets ADD COLUMN cloud_own integer",
      "DROP TABLE lease_moves",
      "CREATE INDEX cloud_own ON lease_tickets (key)",
    ]) {
      await assert.rejects(sql(change), /must be owner|permission denied/, change);
    }
  } finally {
    await Promise.allSettled([onBox.close(), inCloud?.close()]);
    await changeSharedLeases(async (client) => {
      await client.query(`DROP OWNED BY "${cloud}"`);
      await client.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
      await client.query("DELETE FROM lease_history WHERE key = $1", [key]);
    });
    await dropTestRoles([cloud]);
  }
});

test("1.16 · cloud-session-leases-grants.sql as written refuses another database and leaves its and the lease database's privileges unchanged", async () => {
  const cloud = `${uniqueProjectName()}-cloud`;
  await createTestRole(cloud, { createdb: false });
  try {
    const leasesBefore = await cloudPrivileges(cloud);
    const wrongBefore = await wrongDatabasePrivileges(cloud);
    await assert.rejects(
      withTestClient((client) => client.query(cloudSessionGrants(cloud))),
      /connected to .*, not storytree-leases: connect to the lease database and run this again/,
    );
    assert.deepEqual(await cloudPrivileges(cloud), leasesBefore, "the refused run grants nothing on the lease database");
    assert.deepEqual(await wrongDatabasePrivileges(cloud), wrongBefore, "the refused run changes nothing in the database it connected to");
  } finally {
    await dropTestRoles([cloud]);
  }
});

test("1.16 · cloud-session-leases-grants.sql as written refuses an account that may not act as the database owner and leaves every lease privilege unchanged", async () => {
  const cloud = `${uniqueProjectName()}-cloud`;
  await createTestRole(cloud, { createdb: false });
  try {
    const before = await cloudPrivileges(cloud);
    await assert.rejects(
      withTestClientAs(cloud, (client) => client.query(cloudSessionGrants(cloud)), LEASES_DATABASE),
      new RegExp(`${cloud} may not act as .*, the role that owns storytree-leases: connect as an account that may`),
    );
    assert.deepEqual(await cloudPrivileges(cloud), before, "the refused run grants nothing and revokes nothing");
  } finally {
    await dropTestRoles([cloud]);
  }
});

test("1.17 · the cloud sessions' account under cloud-session-leases-grants.sql as written takes and releases a lease and a released history row appears for the owner", async () => {
  const run = uniqueProjectName();
  const cloud = `${run}-cloud`;
  const key = `heavy-run:${run}`;
  const holder = { session: "cloud-lane", reason: "pnpm gate", machine: "cloud", pid: process.pid };
  const onBox = await connect({ url: testServerUrl() });
  let inCloud: Storytree | undefined;
  try {
    const owner = await leasesPool(onBox);
    await createTestRole(cloud, { createdb: false });
    await changeSharedLeases((client) => client.query(cloudSessionGrants(cloud)));

    inCloud = await connect({ url: testRoleUrl(cloud) });
    const db = await leasesPool(inCloud);
    const lease = await takeLease({ db, key, capacity: 1, holder, alive: () => true });
    await lease.release();

    const rows = await owner.query<{ ticket: number; session: string; reason: string; machine: string; pid: number; held_at: Date | null; ended_at: Date; ending: string }>(
      "SELECT ticket, session, reason, machine, pid, held_at, ended_at, ending FROM lease_history WHERE key = $1",
      [key],
    );
    assert.deepEqual(rows.rows.map(({ held_at, ended_at, ...row }) => row), [{ ticket: Number(lease.ticket), ...holder, ending: "released" }]);
    assert.ok(rows.rows[0]!.held_at instanceof Date && rows.rows[0]!.ended_at >= rows.rows[0]!.held_at);
  } finally {
    await Promise.allSettled([onBox.close(), inCloud?.close()]);
    await changeSharedLeases(async (client) => {
      await client.query(`DROP OWNED BY "${cloud}"`);
      await client.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
      await client.query("DELETE FROM lease_history WHERE key = $1", [key]);
    });
    await dropTestRoles([cloud]);
  }
});
