import assert from "node:assert/strict";
import { test } from "node:test";

import { ConnectionError, type ConnectionProblem } from "../reach/connection-error.js";
import { localServer } from "../reach/server.js";
import {
  createTestRole,
  dropTestDatabases,
  dropTestRoles,
  testRoleUrl,
  uniqueProjectName,
  withTestClient,
} from "../testing/pg.js";
import { ServerDatabases } from "./server-databases.js";

const signedInAs = (role: string) => new ServerDatabases(localServer(new URL(testRoleUrl(role))), undefined);

test("3.3 · creating a database as a server user that may not create them, with no role to borrow, is refused with the two lines that grant one and makes no database; a CREATE DATABASE refused for another reason is said in the server's own words", async () => {
  const run = uniqueProjectName();
  const role = `${run}-user`;
  const creator = `${run}-creator`;
  const reader = `${run}-reader`;
  const database = `storytree_${run}`;
  let databases: ServerDatabases | undefined;
  let readOnly: ServerDatabases | undefined;
  try {
    await createTestRole(role, { createdb: false });
    databases = signedInAs(role);

    const refused = await refusalOf(databases.createDatabaseIfMissing(database), "create-database");
    assert.equal(
      refused.message,
      "Your Postgres user cannot create databases, and storytree keeps one database per project. Run these two lines " +
        "once, as a superuser (such as `postgres`), to give it a role that can: `CREATE ROLE storytree_creator NOLOGIN CREATEDB;` " +
        `\`GRANT storytree_creator TO "${role}";\` Storytree then borrows that role to create each project's database.`,
    );
    assert.equal(codeOf(refused.cause), "42501", "the server's own refusal is its cause");
    assert.deepEqual(await databasesContaining(run), [], "no database was made");

    for (const line of linesIn(refused.message)) await withTestClient((client) => client.query(renamed(line, creator)));
    await databases.createDatabaseIfMissing(database);
    await assertBorrowed(databases, database, role, creator);
    assert.deepEqual(await databasesContaining(run), [database], "once the two lines are run as written, the database is made");

    await createTestRole(reader, { createdb: true });
    await withTestClient((client) => client.query(`ALTER ROLE "${reader}" SET default_transaction_read_only = on`));
    readOnly = signedInAs(reader);
    await assert.rejects(readOnly.createDatabaseIfMissing(`${database}-replica`), (error: unknown) => {
      assert.ok(!(error instanceof ConnectionError), `not a ConnectionError: ${String(error)}`);
      assert.equal(codeOf(error), "25006", "Postgres's own read-only refusal");
      return true;
    });
    assert.deepEqual(await databasesContaining(run), [database], "no database was made");
  } finally {
    await databases?.close();
    await readOnly?.close();
    await dropTestDatabases([database, `${database}-replica`]);
    await dropTestRoles([role, creator, reader]);
  }
});

test("3.4 · a user that may not create databases makes one by borrowing a role that may, and hands the role back", async () => {
  const run = uniqueProjectName();
  const user = `${run}@storytree.test`;
  const creator = `${run}-creator`;
  const [first, raced, later] = ["first", "raced", "later"].map((part) => `storytree_${run}-${part}`) as [string, string, string];
  const opened: ServerDatabases[] = [];
  try {
    await createTestRole(user, { createdb: false });
    await createTestRole(creator, { createdb: true, login: false });
    await withTestClient((client) => client.query(`GRANT "${creator}" TO "${user}"`));
    const one = signedInAs(user);
    opened.push(one);
    const two = signedInAs(user);
    opened.push(two);

    await one.createDatabaseIfMissing(first);
    await assertBorrowed(one, first, user, creator);

    await Promise.all([one.createDatabaseIfMissing(raced), two.createDatabaseIfMissing(raced)]);
    assert.deepEqual(await databasesContaining(`${run}-raced`), [raced]);
    for (const databases of opened) await assertBorrowed(databases, raced, user, creator);

    await withTestClient((client) => client.query(`REVOKE "${creator}" FROM "${user}"`));
    for (const databases of opened) await refusalOf(databases.createDatabaseIfMissing(later), "create-database");
    assert.deepEqual(await databasesContaining(`${run}-later`), [], "no database was made");
  } finally {
    await Promise.allSettled(opened.map((databases) => databases.close()));
    await dropTestDatabases([first, raced, later]);
    await dropTestRoles([user, creator]);
  }
});

test("3.4 · of the roles a user may take on that may create databases, it borrows the first by name, reached directly or through another role, and never one it may not SET ROLE to", async () => {
  const run = uniqueProjectName();
  const user = `${run}@storytree.test`;
  const [notSettable, throughGroup, direct] = ["0", "a", "b"].map((suffix) => `${run}-creator-${suffix}`) as [
    string,
    string,
    string,
  ];
  const group = `${run}-group`;
  let databases: ServerDatabases | undefined;
  try {
    await createTestRole(user, { createdb: false });
    await createTestRole(group, { createdb: false, login: false });
    for (const creator of [direct, throughGroup, notSettable]) await createTestRole(creator, { createdb: true, login: false });
    await withTestClient(async (client) => {
      await client.query(`GRANT "${direct}" TO "${user}"`);
      await client.query(`GRANT "${throughGroup}" TO "${group}"`);
      await client.query(`GRANT "${group}" TO "${user}"`);
      await client.query(`GRANT "${notSettable}" TO "${user}" WITH SET FALSE`);
    });
    databases = signedInAs(user);

    for (const part of ["one", "two"]) {
      await databases.createDatabaseIfMissing(`storytree_${run}-${part}`);
      await assertBorrowed(databases, `storytree_${run}-${part}`, user, throughGroup);
    }
  } finally {
    await databases?.close();
    await dropTestDatabases([`storytree_${run}-one`, `storytree_${run}-two`]);
    await dropTestRoles([user, group, notSettable, throughGroup, direct]);
  }
});

function refusal(error: unknown, problem: ConnectionProblem): ConnectionError {
  assert.ok(error instanceof ConnectionError, `a ConnectionError, not ${String(error)}`);
  assert.equal(error.problem, problem, error.message);
  return error;
}

async function refusalOf(promise: Promise<unknown>, problem: ConnectionProblem): Promise<ConnectionError> {
  try {
    await promise;
  } catch (error) {
    return refusal(error, problem);
  }
  assert.fail(`expected a refusal (${problem}), but the call succeeded`);
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
}

function linesIn(message: string): string[] {
  const lines = [...message.matchAll(/`([^`]+;)`/g)].map((match) => match[1] ?? assert.fail(`no line in ${match[0]}`));
  return lines.length > 0 ? lines : assert.fail(`no lines to run in: ${message}`);
}

function renamed(line: string, role: string): string {
  return line.replaceAll("storytree_creator", `"${role}"`);
}

async function assertBorrowed(databases: ServerDatabases, database: string, user: string, creator: string): Promise<void> {
  const owners = await withTestClient(async (client) => {
    const { rows } = await client.query<{ owner: string }>(
      "SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1",
      [database],
    );
    return rows.map((row) => row.owner);
  });
  assert.deepEqual(owners, [creator], "the project's database is the borrowed role's");

  const pool = await databases.pool(database);
  try {
    const { rows: signedIn } = await pool.query<{ current: string; session: string; db: string }>(
      "SELECT current_user AS current, session_user AS session, current_database() AS db",
    );
    assert.deepEqual(signedIn, [{ current: creator, session: user, db: database }], "signed in as the user, acting as the owning role");

    await pool.query("CREATE TABLE IF NOT EXISTS probe (said text)");
    const { rows: written } = await pool.query("INSERT INTO probe VALUES ($1) RETURNING said", ["written in a database a borrowed role made"]);
    assert.deepEqual(written, [{ said: "written in a database a borrowed role made" }]);
  } finally {
    await pool.end();
  }

  const tables = await withTestClient(async (client) => (await client.query<{ name: string; owner: string }>(
    `SELECT tablename AS name, tableowner AS owner FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename COLLATE "C"`,
  )).rows, database);
  assert.deepEqual(tables, [{ name: "probe", owner: creator }], "a table made through the pool is the owning role's");
}

async function databasesContaining(token: string): Promise<string[]> {
  return withTestClient(async (client) => {
    const { rows } = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE strpos(datname, $1) > 0 ORDER BY datname COLLATE "C"`,
      [token],
    );
    return rows.map((row) => row.datname);
  });
}
