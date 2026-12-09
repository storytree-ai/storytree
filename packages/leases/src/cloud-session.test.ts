import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { createTestRole, dropTestRoles, testRoleUrl, testServerUrl, uniqueProjectName, withTestClient, withTestClientAs } from "@storytree/library/testing/pg";

import { LEASES_DATABASE, leasesPool, takeLease } from "./index.js";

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
    const grants = readFileSync(new URL("../../library-host/src/cloud-session-leases-grants.sql", import.meta.url), "utf8")
      .replaceAll("storytree-leases", LEASES_DATABASE)
      .replaceAll(':"cloud_role"', `"${cloud}"`)
      .replaceAll(":'cloud_role'", `'${cloud}'`);
    await withTestClient((client) => client.query(grants), LEASES_DATABASE);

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
    await withTestClient(async (client) => {
      await client.query(`DROP OWNED BY "${cloud}"`);
      await client.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    }, LEASES_DATABASE);
    await dropTestRoles([cloud]);
  }
});
