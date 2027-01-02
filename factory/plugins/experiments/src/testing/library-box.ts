import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { saveKey } from "@storytree/keys";
import { start } from "@storytree/local-postgres";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import pg from "pg";

import { SHARED_DATABASES } from "../workspaces.js";
import type { AsDatabase } from "./pg.js";

export const LIBRARY_ROLE = "storytree_library";

export interface LibraryBox {
  readonly home: string;
  readonly superuser: AsDatabase;
}

function asUrl(address: string): AsDatabase {
  return async (database, body) => {
    const url = new URL(address);
    url.pathname = `/${encodeURIComponent(database)}`;
    const client = new pg.Client({ connectionString: url.href });
    client.on("error", () => {});
    await client.connect();
    try {
      return await body(client);
    } finally {
      await client.end();
    }
  };
}

export async function withLibraryBox(body: (box: LibraryBox) => Promise<void>): Promise<void> {
  await withTempDir(async (folder) => {
    const server = await start({
      dataDir: path.join(folder, "data"),
      serverLog: path.join(folder, "server.log"),
      toolLog: path.join(folder, "tools.log"),
      owner: "an experiments test",
      superuserUrl: true,
      settings: { fsync: "off", synchronous_commit: "off", full_page_writes: "off" },
    });
    const before = { home: process.env.STORYTREE_HOME, password: process.env.PGPASSWORD };
    try {
      const superuser = asUrl(server.superuserUrl!);
      const password = randomBytes(12).toString("hex");
      await superuser("postgres", (client) => client.query(`CREATE ROLE ${LIBRARY_ROLE} LOGIN CREATEDB CREATEROLE NOSUPERUSER PASSWORD '${password}'`));
      const signedIn = new URL(`postgres://${LIBRARY_ROLE}@127.0.0.1:${server.port}/postgres`);
      signedIn.password = password;
      const library = asUrl(signedIn.href);
      for (const { database } of SHARED_DATABASES) {
        await superuser("postgres", (client) => client.query(`CREATE DATABASE "${database}" OWNER ${LIBRARY_ROLE}`));
        await library(database, async (client) => {
          await client.query("CREATE TABLE lines (project text)");
          await client.query("INSERT INTO lines VALUES ('storytree')");
        });
      }
      const home = path.join(folder, "home");
      mkdirSync(home);
      const address = `postgres://${LIBRARY_ROLE}@127.0.0.1:${server.port}/storytree`;
      writeFileSync(path.join(home, "settings.json"), `${JSON.stringify({ library: { location: "postgres", address } })}\n`);
      saveKey("postgres", password, { home });
      process.env.STORYTREE_HOME = home;
      delete process.env.PGPASSWORD;
      await body({ home, superuser });
    } finally {
      if (before.home === undefined) delete process.env.STORYTREE_HOME;
      else process.env.STORYTREE_HOME = before.home;
      if (before.password !== undefined) process.env.PGPASSWORD = before.password;
      await server.stop();
    }
  });
}
