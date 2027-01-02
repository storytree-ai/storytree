import assert from "node:assert/strict";
import { createServer, connect as openSocket, type Server } from "node:net";
import { hostname } from "node:os";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl as as, testServerUrl, uniqueProjectName, withTestClient, withTestClientAs } from "../testing/pg.js";
import { localServer, type ServerAccess, type WaitBounds } from "./server.js";

const titles = "SELECT title FROM story ORDER BY title";

function reaching(url: string, opened: ServerAccess[], bounds: WaitBounds = {}): ServerAccess {
  const server = localServer(new URL(url), undefined, bounds);
  opened.push(server);
  return server;
}

async function closeAll(opened: readonly ServerAccess[], pools: readonly { end(): Promise<void> }[]): Promise<void> {
  await Promise.allSettled([...pools.map((pool) => pool.end()), ...opened.map((server) => server.admin.end())]);
  for (const server of opened) server.close();
}

async function writeStory(database: string, title: string, role?: string): Promise<void> {
  const write = async (client: { query(text: string): Promise<unknown> }) => {
    await client.query("CREATE TABLE story (title text)");
    await client.query(`INSERT INTO story VALUES ('${title}')`);
  };
  await (role === undefined ? withTestClient(write, database) : withTestClientAs(role, write, database));
}

test("2.12 · a library read refused for want of a connection slot waits for one and then succeeds", async () => {
  const run = uniqueProjectName();
  const lane = `${run}-lane@storytree.test`;
  const database = `storytree_${run}-busy`;
  const opened: ServerAccess[] = [];
  const pools: { end(): Promise<void> }[] = [];
  try {
    await createTestRole(lane, { createdb: true });
    await withTestClient((client) => client.query(`CREATE DATABASE "${database}" OWNER "${lane}"`));
    await writeStory(database, "Written before the rush", lane);
    await withTestClient((client) => client.query(`ALTER DATABASE "${database}" CONNECTION LIMIT 1`));

    const said: string[] = [];
    const pool = reaching(as(lane), opened, { onWait: (what) => said.push(what) }).pool(database);
    pools.push(pool);
    let reading: Promise<string[]> | undefined;
    await withTestClient(async () => {
      reading = pool.query<{ title: string }>(titles).then(({ rows }) => rows.map((row) => row.title));
      reading.catch(() => {});
      await waitUntil(() => said.length > 0, 5_000, "the read to say it waits for a connection slot");
    }, database);

    assert.deepEqual(await reading, ["Written before the rush"]);
  } finally {
    await closeAll(opened, pools);
    await dropTestDatabases([database]);
    await dropTestRoles([lane]);
  }
});

test("2.12 · a connection reset while it is being opened, as Windows delivers a full server's refusal, is asked for again and the read succeeds", async () => {
  const database = `storytree_${uniqueProjectName()}-reset`;
  const opened: ServerAccess[] = [];
  const pools: { end(): Promise<void> }[] = [];
  const target = new URL(testServerUrl());
  let resets = 2;
  const proxy: Server = createServer((client) => {
    client.on("error", () => {});
    if (resets > 0) {
      resets -= 1;
      client.once("data", () => client.resetAndDestroy());
      return;
    }
    const server = openSocket(Number(target.port || 5432), target.hostname);
    server.on("error", () => client.destroy());
    client.pipe(server).pipe(client);
  });
  try {
    await withTestClient((client) => client.query(`CREATE DATABASE "${database}"`));
    await writeStory(database, "Written before the resets");
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    assert.ok(address !== null && typeof address === "object");
    const through = new URL(target.href);
    through.hostname = "127.0.0.1";
    through.port = String(address.port);

    const pool = reaching(through.href, opened).pool(database);
    pools.push(pool);

    assert.deepEqual((await pool.query<{ title: string }>(titles)).rows.map((row) => row.title), ["Written before the resets"]);
    assert.equal(resets, 0, "both resets were met");
  } finally {
    await closeAll(opened, pools);
    await new Promise((resolve) => proxy.close(resolve));
    await dropTestDatabases([database]);
  }
});

test("2.13 · on a shared server, each of a library's connections names the machine and process that hold it, in at most Postgres's 63 characters", async () => {
  const database = `storytree_${uniqueProjectName()}-named`;
  const opened: ServerAccess[] = [];
  const pools: { end(): Promise<void> }[] = [];
  try {
    await withTestClient((client) => client.query(`CREATE DATABASE "${database}"`));
    const pool = reaching(testServerUrl(), opened).pool(database);
    pools.push(pool);
    await pool.query("SELECT 1");

    const names = await withTestClient(async (client) =>
      (
        await client.query<{ name: string }>(
          "SELECT application_name AS name FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' AND state IS NOT NULL AND state <> 'starting'",
          [database],
        )
      ).rows.map((row) => row.name),
    );

    assert.ok(names.length > 0, "the project's pool holds a connection");
    for (const name of names) {
      assert.match(name, new RegExp(`^storytree ${hostname().replace(/[^\w.-]/g, "").slice(0, 24)} ${process.pid}\\b`));
      assert.ok(name.length <= 63);
    }
  } finally {
    await closeAll(opened, pools);
    await dropTestDatabases([database]);
  }
});

test("2.7 · a caller that may be cut off bounds each statement, and the server ends one still running at the bound, so a cut-off process's slot comes free", async () => {
  const database = `${uniqueProjectName()}-bounded`;
  const opened: ServerAccess[] = [];
  const pools: { end(): Promise<void> }[] = [];
  try {
    await withTestClient((client) => client.query(`CREATE DATABASE "${database}"`));
    const pool = reaching(testServerUrl(), opened, { statementTimeoutMs: 200 }).pool(database);
    pools.push(pool);

    await assert.rejects(pool.query("SELECT pg_sleep(5)"), { code: "57014" });
    assert.deepEqual((await pool.query<{ n: number }>("SELECT 1 AS n")).rows, [{ n: 1 }]);
  } finally {
    await closeAll(opened, pools);
    await dropTestDatabases([database]);
  }
});

async function withFullDatabase<T>(during: (url: string, database: string) => Promise<T>): Promise<T> {
  const run = uniqueProjectName();
  const lane = `${run}-lane@storytree.test`;
  const database = `storytree_${run}-full`;
  try {
    await createTestRole(lane, { createdb: true });
    await withTestClient((client) => client.query(`CREATE DATABASE "${database}" OWNER "${lane}"`));
    await writeStory(database, "Written before the rush", lane);
    await withTestClient((client) => client.query(`ALTER DATABASE "${database}" CONNECTION LIMIT 1`));
    return await during(as(lane), database);
  } finally {
    await dropTestDatabases([database]);
    await dropTestRoles([lane]);
  }
}

test("2.17 · a library call kept waiting for a connection slot says once what it waits for, then goes on when one comes free", async () => {
  await withFullDatabase(async (url, database) => {
    const said: string[] = [];
    const opened: ServerAccess[] = [];
    const pool = reaching(url, opened, { onWait: (what) => said.push(what) }).pool(database);
    try {
      let reading: Promise<string[]> | undefined;
      await withTestClient(async () => {
        reading = pool.query<{ title: string }>(titles).then(({ rows }) => rows.map((row) => row.title));
        reading.catch(() => {});
        await waitUntil(() => said.length > 0, 5_000, "the read to say it waits for a connection slot");
      }, database);

      assert.deepEqual(await reading, ["Written before the rush"]);
      assert.equal(said.length, 1, `said once: ${JSON.stringify(said)}`);
      assert.match(said[0] ?? "", /connection slot/);
      assert.match(said[0] ?? "", /too many connections/, "with the server's reason");
    } finally {
      await closeAll(opened, [pool]);
    }
  });
});

test("2.17 · a library call still refused a connection slot at its wait bound fails with the server's reason", async () => {
  await withFullDatabase(async (url, database) => {
    const said: string[] = [];
    const opened: ServerAccess[] = [];
    const pool = reaching(url, opened, { waitMs: 2_000, onWait: (what) => said.push(what) }).pool(database);
    try {
      await withTestClient(async () => {
        const started = Date.now();
        await assert.rejects(pool.query(titles), /too many connections/);
        assert.ok(Date.now() - started < 6_000, "given up at the bound");
      }, database);
      assert.equal(said.length, 1);
    } finally {
      await closeAll(opened, [pool]);
    }
  });
});
