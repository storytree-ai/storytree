import assert from "node:assert/strict";
import { test } from "node:test";

import { dropTestDatabases, uniqueProjectName, withCountedServer, withTestClient } from "../testing/pg.js";
import { asReader, nameReader, scriptReader, takeReads } from "./reads.js";
import { localServer } from "./server.js";

test("2.16 · every byte a library connection receives, its handshake included, is counted against the reader that asked: the process's named reader, or the one a call runs as; and each connection is named for the process's reader", async () => {
  takeReads();
  nameReader("arc show");
  const database = `storytree_${uniqueProjectName()}-counted`;
  await withTestClient((client) => client.query(`CREATE DATABASE "${database}"`));
  try {
    await withCountedServer(async (url, received) => {
      const server = localServer(new URL(url));
      const pool = server.pool(database);
      try {
        await server.admin.query("SELECT 1");
        const answer = await asReader("tool show_plan", () => pool.query<{ said: string }>("SELECT repeat('x', 100000) AS said"));
        assert.equal(answer.rows[0]!.said.length, 100_000);
        await pool.query("SELECT 1");

        const counted = new Map(takeReads().map((total) => [total.reader, total]));
        assert.deepEqual([...counted.keys()].sort(), ["arc show", "tool show_plan"]);
        assert.ok(counted.get("tool show_plan")!.bytes > 100_000 && counted.get("tool show_plan")!.statements > 0, "the tool's call is the tool's");
        assert.ok(counted.get("arc show")!.bytes > 0 && counted.get("arc show")!.bytes < 100_000, "the process's own reads are its own");
        assert.equal([...counted.values()].reduce((sum, total) => sum + total.bytes, 0), received(), "every byte the server sent is counted, once");

        const names = await withTestClient(async (client) =>
          (await client.query<{ name: string }>("SELECT application_name AS name FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'", [database])).rows.map((row) => row.name),
        );
        assert.ok(names.length > 0);
        for (const name of names) assert.match(name, new RegExp(` ${process.pid} arc show$`));
      } finally {
        await Promise.all([pool.end(), server.admin.end()]);
        server.close();
      }
    });
  } finally {
    await dropTestDatabases([database]);
  }
});

test("2.6 · a process that names no reader is counted as the script it runs, or, running none (argv[1] empty or a flag), as having no script, never under a flag", () => {
  assert.equal(scriptReader(["/usr/bin/node", "/home/me/storytree/dist/pool.mjs", "--once"]), "pool.mjs");
  assert.equal(scriptReader(["C:\\Program Files\\storytree\\storytree.exe", "--updated"]), "no script (storytree.exe)");
  assert.equal(scriptReader(["/opt/storytree/storytree"]), "no script (storytree)");
  assert.equal(scriptReader(["/opt/storytree/storytree", ""]), "no script (storytree)");
  assert.equal(scriptReader([]), "no script");
});
