import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { saveKey } from "@storytree/keys";
import { removeTemp } from "@storytree/test-waits";
import { build } from "esbuild";

import { addressServer, ConnectionError, localServer, PASSWORD_KEY, ServerDatabases, type ServerAccess } from "./index.js";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl, uniqueProjectName } from "./testing/pg.js";

const PAGE = `
import { ConnectionError, isUnreachable, LIBRARY_UNREACHABLE, saysUnreachable } from "@storytree/database-connection/connection-error";

export const told = [
  isUnreachable(new ConnectionError("unreachable", "no route to the library")),
  isUnreachable(new ConnectionError("password", "the saved password was refused")),
  saysUnreachable(new Error(LIBRARY_UNREACHABLE + ": no route")),
];
`;

test("1.1 · a browser page importing the connection's failure words alone loads no Postgres driver and no Node module", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const built = await build({
    absWorkingDir: root,
    stdin: { contents: PAGE, resolveDir: root, loader: "ts" },
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });

  assert.deepEqual(Object.keys(built.metafile.inputs).sort(), ["<stdin>", "src/reach/connection-error.ts"]);
  const page = (await import(`data:text/javascript,${encodeURIComponent(built.outputFiles[0]!.text)}`)) as { told: boolean[] };
  assert.deepEqual(page.told, [true, false, true]);
});

test("1.2 · the entry alone hands a server by its url or by its address with a saved password, whose databases are made, listed by prefix, read from and dropped; a password that will not sign in is refused with the entry's ConnectionError", async () => {
  const run = uniqueProjectName();
  const role = `${run}-door`;
  const prefix = `storytree_${run}-`;
  const keys = mkdtempSync(path.join(tmpdir(), "storytree-door-"));
  process.env.STORYTREE_HOME = keys;
  delete process.env.PGPASSWORD;
  const opened: ServerDatabases[] = [];
  const served = (server: ServerAccess) => {
    const databases = new ServerDatabases(server, undefined);
    opened.push(databases);
    return databases;
  };
  try {
    await createTestRole(role, { createdb: true, password: "door-secret" });
    saveKey(PASSWORD_KEY, "door-secret", { home: keys });
    const url = testRoleUrl(role);
    const address = new URL(url);
    address.password = "";

    const ways = { url: () => localServer(new URL(url)), address: () => addressServer(address.href) };
    for (const [way, server] of Object.entries(ways)) {
      const databases = served(server());
      const database = `${prefix}${way}`;
      await databases.createDatabaseIfMissing(database);
      assert.deepEqual(await databases.names(prefix), [way]);
      const pool = await databases.pool(database);
      try {
        assert.deepEqual((await pool.query("SELECT current_database() AS database, current_user AS who")).rows, [{ database, who: role }]);
      } finally {
        await pool.end();
      }
      await databases.drop(database);
      assert.deepEqual(await databases.names(prefix), []);
    }

    saveKey(PASSWORD_KEY, "not-the-password", { home: keys });
    await assert.rejects(served(addressServer(address.href)).names(prefix), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, String(error));
      assert.equal(error.problem, "password");
      return true;
    });
  } finally {
    await Promise.allSettled(opened.map((databases) => databases.close()));
    await dropTestDatabases([`${prefix}url`, `${prefix}address`]);
    await dropTestRoles([role]);
    await removeTemp(keys);
  }
});
