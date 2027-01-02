import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { saveKey } from "@storytree/keys";
import pg from "pg";

import { createTestRole, dropTestDatabases, dropTestRoles, testServerUrl, uniqueProjectName } from "../testing/pg.js";
import { addressServer, connectionString } from "./address.js";
import { ConnectionError } from "./connection-error.js";
import { localServer, type ServerAccess } from "./server.js";

function address(user: string, port?: number): string {
  const url = new URL(testServerUrl());
  url.username = user;
  url.password = "";
  if (port !== undefined) url.port = String(port);
  return url.href;
}

function home(): string {
  const made = mkdtempSync(path.join(tmpdir(), "storytree-address-"));
  process.env.STORYTREE_HOME = made;
  delete process.env.PGPASSWORD;
  return made;
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function asking(server: ServerAccess): Promise<unknown> {
  try {
    return await server.admin.query("SELECT 1");
  } catch (error) {
    throw server.explain(error);
  }
}

test("2.3 · a local password URL still opens admin and project connections through SCRAM", async () => {
  const run = uniqueProjectName();
  const [role, database] = [`${run}-local`, `storytree_${run}-scram`];
  let server: ServerAccess | undefined;
  try {
    await createTestRole(role, { createdb: true, password: "synthetic-local-secret" });
    const url = new URL(address(role));
    url.password = "synthetic-local-secret";
    server = localServer(new URL(url.href));
    await server.admin.query(`CREATE DATABASE "${database}"`);
    const project = server.pool(database);
    try {
      await project.query("CREATE TABLE story (title text)");
      await project.query("INSERT INTO story VALUES ('Authenticated locally')");
      assert.deepEqual((await project.query("SELECT title, current_user AS who FROM story")).rows, [{ title: "Authenticated locally", who: role }]);
    } finally {
      await project.end();
    }
    assert.deepEqual((await server.admin.query("SELECT datname FROM pg_database WHERE datname = $1", [database])).rows, [{ datname: database }]);
  } finally {
    await server?.admin.end();
    server?.close();
    await dropTestDatabases([database]);
    await dropTestRoles([role]);
  }
});

test("2.8 · with no password saved for the library, connecting is refused saying how to save one, before reaching the server", async () => {
  const keys = home();
  try {
    const port = await closedPort();
    assert.throws(
      () => addressServer(address("someone", port)),
      (error: unknown) => {
        assert.ok(error instanceof ConnectionError, String(error));
        assert.equal(error.problem, "no-password");
        assert.match(error.message, /no password saved for this library/i);
        assert.match(error.message, /storytree auth set postgres/);
        return true;
      },
    );
  } finally {
    await removeTemp(keys);
  }
});

test("2.9 · a refused password and an unreachable host are each their own refusal, never showing the password", async () => {
  const run = uniqueProjectName();
  const [role, keys] = [`${run}-pw`, home()];
  const opened: ServerAccess[] = [];
  try {
    await createTestRole(role, { createdb: true, password: "right-secret" });
    saveKey("postgres", "wrong-secret", { home: keys });
    const refused = addressServer(address(role));
    opened.push(refused);
    await assert.rejects(asking(refused), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, String(error));
      assert.equal(error.problem, "password");
      assert.ok(!error.message.includes("wrong-secret"), error.message);
      assert.match(error.message, /storytree auth set postgres/);
      return true;
    });

    const away = addressServer(address(role, await closedPort()));
    opened.push(away);
    await assert.rejects(asking(away), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, String(error));
      assert.equal(error.problem, "unreachable");
      assert.ok(!error.message.includes("wrong-secret"), error.message);
      return true;
    });
  } finally {
    await Promise.allSettled(opened.map((server) => server.admin.end()));
    for (const server of opened) server.close();
    await dropTestRoles([role]);
    await removeTemp(keys);
  }
});

test("2.10 · the library's connection string, signed in with its password, reaches the database it names; a library with no password saved is refused", async () => {
  const run = uniqueProjectName();
  const [role, keys] = [`${run}-pw`, home()];
  assert.throws(() => connectionString({ address: address(role) }), (error: unknown) => error instanceof ConnectionError && error.problem === "no-password");
  try {
    await createTestRole(role, { createdb: true, password: "right-secret" });
    saveKey("postgres", "right-secret", { home: keys });
    const signedIn = connectionString({ address: address(role) }, "template1");
    assert.equal(new URL(signedIn).password, "right-secret");
    const reached = new pg.Client({ connectionString: signedIn });
    await reached.connect();
    try {
      assert.deepEqual((await reached.query<{ db: string; who: string }>("SELECT current_database() AS db, current_user AS who")).rows[0], { db: "template1", who: role });
    } finally {
      await reached.end();
    }
  } finally {
    await dropTestRoles([role]);
    await removeTemp(keys);
  }
});
