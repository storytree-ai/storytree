import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import { createServer, connect as openSocket, type Server } from "node:net";
import os from "node:os";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl as as, testServerUrl, uniqueProjectName, withTestClient, withTestClientAs } from "../testing/pg.js";
import { nameReader, processReaderName } from "./reads.js";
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

async function writeStory(client: { query(text: string): Promise<unknown> }, title: string): Promise<void> {
  await client.query("CREATE TABLE story (title text)");
  await client.query(`INSERT INTO story VALUES ('${title}')`);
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
    await withTestClientAs(lane, (client) => writeStory(client, "Written before the rush"), database);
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
    const direct = reaching(testServerUrl(), opened);
    await direct.admin.query(`CREATE DATABASE "${database}"`);
    const seeding = direct.pool(database);
    pools.push(seeding);
    await writeStory(seeding, "Written before the resets");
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

test("2.13 · on a shared server, each of a library's connections names the machine and process that hold it, in at most Postgres's 63 characters", async (t) => {
  const database = `storytree_${uniqueProjectName()}-named`;
  const opened: ServerAccess[] = [];
  const pools: { end(): Promise<void> }[] = [];
  const reader = processReaderName();
  const machine = t.mock.method(os, "hostname", () => "Ann's Mac (2).office-network.example.com");
  syncBuiltinESMExports();
  nameReader("the map view");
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

    assert.deepEqual([...new Set(names)], [`storytree AnnsMac2.office-network. ${process.pid} the map view`]);
    for (const name of names) assert.ok(name.length <= 63);
  } finally {
    nameReader(reader);
    machine.mock.restore();
    syncBuiltinESMExports();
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
    await withTestClientAs(lane, (client) => writeStory(client, "Written before the rush"), database);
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

async function withCountingRelay<T>(url: string, during: (through: string, asked: () => number) => Promise<T>): Promise<T> {
  const target = new URL(url);
  let asked = 0;
  const relay = createServer((client) => {
    asked += 1;
    const server = openSocket(Number(target.port || 5432), target.hostname);
    client.on("error", () => server.destroy());
    server.on("error", () => client.destroy());
    client.pipe(server).pipe(client);
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const address = relay.address();
  assert.ok(address !== null && typeof address === "object");
  const through = new URL(target.href);
  through.hostname = "127.0.0.1";
  through.port = String(address.port);
  try {
    return await during(through.href, () => asked);
  } finally {
    await new Promise((resolve) => relay.close(resolve));
  }
}

test("2.17 · a library call still refused a connection slot at its wait bound fails with the server's reason", async (t) => {
  await withFullDatabase(async (url, database) => {
    await withCountingRelay(url, async (through, asked) => {
      const hour = 3_600_000;
      const start = Date.now();
      t.mock.timers.enable({ apis: ["Date"], now: start });
      const said: string[] = [];
      const opened: ServerAccess[] = [];
      const pool = reaching(through, opened, { waitMs: hour, onWait: (what) => said.push(what) }).pool(database);
      try {
        await withTestClient(async () => {
          let settled = false;
          let failure = "no failure";
          const reading = pool.query(titles).then(
            () => { settled = true; },
            (error: unknown) => { failure = String(error); settled = true; },
          );
          await waitUntil(() => said.length > 0, 5_000, "the read to say it waits for a connection slot");

          t.mock.timers.setTime(start + hour - 60_000);
          const short = asked();
          await waitUntil(() => settled || asked() >= short + 2, 10_000, "the read to ask again, or to end");
          assert.equal(settled, false, `still waiting a minute short of its bound, not ended with ${failure}`);

          t.mock.timers.setTime(start + hour + 1);
          const past = asked();
          await waitUntil(() => settled || asked() >= past + 3, 15_000, "the read to give up, or to ask three more times");
          assert.ok(asked() - past <= 1, `gave up at its first refusal past the bound, not after ${asked() - past} more asks`);
          await reading;
          assert.match(failure, /too many connections/);
        }, database);
        assert.equal(said.length, 1);
      } finally {
        t.mock.timers.reset();
        await closeAll(opened, [pool]);
      }
    });
  });
});
