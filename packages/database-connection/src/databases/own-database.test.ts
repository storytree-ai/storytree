import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { waitUntil } from "@storytree/test-waits";

import { ConnectionError } from "../reach/connection-error.js";
import { localServer } from "../reach/server.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName, withTestClient } from "../testing/pg.js";
import type { SchemaMerged } from "./schema-merged.js";
import { ServerDatabases } from "./server-databases.js";

const connected = (merged?: (file: string) => SchemaMerged) => new ServerDatabases(localServer(new URL(testServerUrl())), merged);

test("3.1 · a shared library gets an own database's table statements only from merged code: a branch-only statement is not applied there, and is applied to a throwaway one", async (t) => {
  const own = `storytree-own-${uniqueProjectName()}`;
  const fresh = `storytree-own-${uniqueProjectName()}`;
  const declaredIn = "/checkout/packages/caller/src/tables.ts";
  const merged = { "/checkout/packages/caller/src/tables.ts": true };
  const asked: string[] = [];
  const probe = (file: string) => {
    asked.push(file);
    return file in merged && merged[file as keyof typeof merged] ? { merged: true as const } : { merged: false as const, why: `${path.basename(file)}'s last change is a test branch's` };
  };
  const first = "CREATE TABLE IF NOT EXISTS entries (id serial PRIMARY KEY)";
  const branch = "CREATE TABLE IF NOT EXISTS branch_only (id serial PRIMARY KEY)";
  const has = (database: string, table: string) => withTestClient(async (client) => (await client.query("SELECT to_regclass($1) AS t", [table])).rows[0]?.t !== null, database);
  const opened: ServerDatabases[] = [];
  const open = (check?: (file: string) => SchemaMerged) => {
    const databases = connected(check);
    opened.push(databases);
    return databases;
  };
  try {
    await open(probe).ownDatabase(own, { tables: [first], declaredIn: [declaredIn, undefined] });
    assert.deepEqual(asked, [declaredIn], "the probe reads the file that declares the tables, and a bundled one with no URL reads as released");
    assert.equal(await has(own, "entries"), true);

    const warn = t.mock.method(console, "warn", () => undefined);
    const branchFile = path.resolve("/checkout/packages/caller/src/branch-tables.ts");
    const pool = await open(probe).ownDatabase(own, { tables: [first, branch], declaredIn: [declaredIn, pathToFileURL(branchFile).href] });
    await pool.query("INSERT INTO entries DEFAULT VALUES");
    await open(probe).ownDatabase(own, { tables: [first, branch], declaredIn: [branchFile] });
    const warnings = warn.mock.calls.map((call) => String(call.arguments[0])).filter((text) => text.includes(own));
    warn.mock.restore();
    assert.equal(await has(own, "branch_only"), false, "the branch's statement is not applied to the shared library");
    assert.equal(warnings.length, 1, `one warning over two connections, not ${JSON.stringify(warnings)}`);
    assert.match(warnings[0]!, /not merged.*branch-tables\.ts's last change is a test branch's/s, "saying why");

    const quiet = t.mock.method(console, "warn", () => undefined);
    await open(probe).ownDatabase(own, { tables: [first, branch] });
    quiet.mock.restore();
    assert.equal(await has(own, "branch_only"), false, "statements naming no declaring file are not applied");

    await assert.rejects(open(probe).ownDatabase(fresh, { tables: [branch], declaredIn: [branchFile] }), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, `a ConnectionError, not ${String(error)}`);
      assert.match(error.message, /not merged.*test branch's/s);
      return true;
    });
    assert.equal(await has(fresh, "branch_only"), false, "no table was made");

    await open().ownDatabase(own, { tables: [first, branch], declaredIn: [branchFile] });
    assert.equal(await has(own, "branch_only"), true, "a throwaway library takes the branch's tables");
  } finally {
    await Promise.all(opened.map((databases) => databases.close()));
    await dropTestDatabases([own, fresh]);
  }
});

test("3.5 · a caller hands in its tables and gets its own database set up: connections setting it up at once all succeed, and every table is there", async () => {
  const name = `storytree-own-${uniqueProjectName()}`;
  const tables = ["CREATE TABLE IF NOT EXISTS entries (id serial PRIMARY KEY, said text NOT NULL)", "CREATE INDEX IF NOT EXISTS entries_said ON entries (said)"];
  const connections = Array.from({ length: 4 }, () => connected());
  try {
    const pools = await Promise.all(connections.map((databases) => databases.ownDatabase(name, { tables })));
    await pools[0]?.query("INSERT INTO entries (said) VALUES ('hello')");
    assert.deepEqual((await pools[3]?.query<{ said: string }>("SELECT said FROM entries"))?.rows, [{ said: "hello" }]);
    assert.equal(await connections[0]?.ownDatabase(name), pools[0], "a reader asking without tables gets the same pool");
  } finally {
    await Promise.all(connections.map((databases) => databases.close()));
    await dropTestDatabases([name]);
  }
});

test("3.5 · once its tables are there, a new connection's set-up runs no DDL, so it never waits behind a writer's open transaction", async () => {
  const name = `storytree-own-${uniqueProjectName()}`;
  const tables = ["CREATE TABLE IF NOT EXISTS entries (id serial PRIMARY KEY, said text NOT NULL)", "ALTER TABLE entries ADD COLUMN IF NOT EXISTS at timestamptz"];
  const first = connected();
  const second = connected();
  const pool = await first.ownDatabase(name, { tables });
  const writer = await pool.connect();
  let opening: Promise<unknown> = Promise.resolve();
  try {
    await writer.query("BEGIN");
    await writer.query("INSERT INTO entries (said) VALUES ('mid-write')");
    let settled = false;
    opening = second.ownDatabase(name, { tables }).finally(() => (settled = true));
    const outcome = await waitUntil(async () => {
      if (settled) return "finished";
      const { rows } = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock' AND backend_type = 'client backend'", [name]);
      return rows.length > 0 && "waited";
    }, 10_000, "the second connection's set-up to finish or wait on a lock");
    assert.equal(outcome, "finished", "the second connection's set-up waited on the writer's lock");
    await opening;
    await writer.query("COMMIT");
  } finally {
    await writer.query("ROLLBACK").catch(() => undefined);
    writer.release();
    await opening.catch(() => undefined);
    await Promise.all([first.close(), second.close()]);
    await dropTestDatabases([name]);
  }
});
