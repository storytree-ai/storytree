import assert from "node:assert/strict";
import { test } from "node:test";

import { quietFor, waitUntil } from "@storytree/test-waits";
import pg from "pg";

import { dropTestDatabases, testServerUrl, uniqueProjectName, withTestClient } from "../testing/pg.js";
import { localServer, type WaitBounds } from "./server.js";

const HELD = "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' AND application_name LIKE $2";

async function withWatcher<T>(body: (held: (database: string) => Promise<number>) => Promise<T>): Promise<T> {
  const watcher = new pg.Client({ connectionString: testServerUrl() });
  watcher.on("error", () => {});
  await watcher.connect();
  try {
    return await body(async (database) => (await watcher.query<{ n: number }>(HELD, [database, `storytree % ${process.pid}%`])).rows[0]!.n);
  } finally {
    await watcher.end();
  }
}

async function withPool(bounds: WaitBounds, body: (own: string, pool: pg.Pool) => Promise<void>, url = testServerUrl(), connectTimeoutMs?: number): Promise<void> {
  const own = `${uniqueProjectName()}-bounds`;
  await withTestClient((client) => client.query(`CREATE DATABASE "${own}"`));
  const server = localServer(new URL(url), connectTimeoutMs, bounds);
  const pool = server.pool(own);
  try {
    await body(own, pool);
  } finally {
    await Promise.all([pool.end(), server.admin.end()]);
    server.close();
    await dropTestDatabases([own]);
  }
}

async function mostHeldDuring(held: (database: string) => Promise<number>, own: string, run: () => Promise<unknown>): Promise<number> {
  let finished = false;
  let most = 0;
  const sampling = (async () => {
    while (!finished) most = Math.max(most, await held(own));
  })();
  try {
    await run();
  } finally {
    finished = true;
    await sampling;
  }
  return most;
}

test("2.11 · a connection given idleMs 0 lets each pool's connection go as soon as its read has finished", async () => {
  await withWatcher((held) =>
    withPool({ idleMs: 0 }, async (own, pool) => {
      assert.deepEqual((await pool.query<{ n: number }>("SELECT 1 AS n")).rows, [{ n: 1 }]);

      await waitUntil(async () => (await held(own)) === 0, 3_000, "the finished read's connection to be closed");
    }),
  );
});

test("2.11 · a connection given maxConnections 3 holds at most three of a pool's connections at once while eight concurrent reads all complete", async () => {
  await withWatcher((held) =>
    withPool({ maxConnections: 3 }, async (own, pool) => {
      let reads: pg.QueryResult<{ n: number }>[] = [];

      const most = await mostHeldDuring(held, own, async () => {
        reads = await Promise.all(Array.from({ length: 8 }, (_, n) => pool.query<{ n: number }>("SELECT pg_sleep(0.3), $1::int AS n", [n])));
      });

      assert.deepEqual(reads.map((read) => read.rows[0]!.n), [0, 1, 2, 3, 4, 5, 6, 7]);
      assert.equal(most, 3);
    }),
  );
});

test("2.11 · a connection given neither bound keeps a finished read's connection open and opens up to ten at once", async () => {
  await withWatcher((held) =>
    withPool({}, async (own, pool) => {
      await pool.query("SELECT 1");
      await quietFor(async () => (await held(own)) === 0, 300, "the finished read's connection closing");
      assert.equal(await held(own), 1);

      const most = await mostHeldDuring(held, own, () => Promise.all(Array.from({ length: 12 }, () => pool.query("SELECT pg_sleep(0.3)"))));

      assert.equal(most, 10);
    }),
  );
});

test("2.11 · a connection given maxConnections 1 completes a read that waits for the pool's one busy connection longer than its connect timeout", async () => {
  const url = new URL(testServerUrl());
  url.searchParams.delete("connect_timeout");
  await withPool({ maxConnections: 1 }, async (_own, pool) => {
    const reads = await Promise.all([
      pool.query<{ n: number }>("SELECT 1::int AS n FROM pg_sleep(1.2)"),
      pool.query<{ n: number }>("SELECT 2::int AS n"),
    ]);

    assert.deepEqual(reads.map((read) => read.rows), [[{ n: 1 }], [{ n: 2 }]]);
  }, url.href, 300);
});
