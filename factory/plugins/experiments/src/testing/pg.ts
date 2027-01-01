import { randomBytes } from "node:crypto";

import pg from "pg";

import { connect, type Library, type Storytree } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";

export async function withLibrary(body: (library: Library, server: Storytree) => Promise<void>): Promise<void> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  try {
    const library = await storytree.openProject(project);
    try {
      await body(library, storytree);
    } finally {
      await library.close();
    }
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
  }
}

export function testAdminUrl(): string {
  const admin = process.env.STORYTREE_TEST_PG_ADMIN_URL;
  if (admin !== undefined && admin !== "") return admin;
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") {
    throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  }
  return url;
}

export async function withAdmin<T>(fn: (client: pg.Client) => Promise<T>, database?: string): Promise<T> {
  const url = new URL(testAdminUrl());
  if (database !== undefined) url.pathname = `/${encodeURIComponent(database)}`;
  const client = new pg.Client({ connectionString: url.href });
  client.on("error", () => {});
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export type AsDatabase = <T>(database: string, body: (client: pg.Client) => Promise<T>) => Promise<T>;

export async function withLibraryRole(role: string, body: (asRole: AsDatabase, server: string) => Promise<void>): Promise<void> {
  const password = randomBytes(12).toString("hex");
  await withAdmin((client) => client.query(`CREATE ROLE "${role}" LOGIN CREATEDB CREATEROLE NOSUPERUSER PASSWORD '${password}'`));
  const server = new URL(testAdminUrl());
  server.username = role;
  server.password = "";
  const asRole: AsDatabase = async (database, inside) => {
    const url = new URL(server.href);
    url.password = password;
    url.pathname = `/${encodeURIComponent(database)}`;
    const client = new pg.Client({ connectionString: url.href });
    client.on("error", () => {});
    await client.connect();
    try {
      return await inside(client);
    } finally {
      await client.end();
    }
  };
  try {
    await body(asRole, server.href);
  } finally {
    await withAdmin((client) => client.query(`DROP ROLE IF EXISTS "${role}"`));
  }
}
