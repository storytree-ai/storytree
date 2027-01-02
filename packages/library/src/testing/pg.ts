import { connect as connectLibrary, type Library } from "../index.js";
import { connect, type Project } from "../project/index.js";

import { assertTestName, dropTestDatabases, quoteIdentifier, testServerUrl, uniqueProjectName, withCountedServer, withTestClient } from "@storytree/database-connection/testing";
import { waitUntil } from "@storytree/test-waits";

import pg from "pg";

export {
  createTestRole,
  dropTestDatabases,
  dropTestRoles,
  TEST_ROLE_PASSWORD_LINE,
  testRoleUrl,
  testServerUrl,
  uniqueProjectName,
  withTestClient,
  withTestClientAs,
  type Queryable,
} from "@storytree/database-connection/testing";

export async function withLibrary(body: (library: Library) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const storytree = await connectLibrary({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(name);
    try {
      await body(library);
    } finally {
      await library.close();
    }
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
}

export async function deleteDatabaseUnder(database: string, pool: pg.Pool): Promise<void> {
  assertTestName("drop", "database", database);
  await withTestClient((client) => client.query(`DROP DATABASE ${quoteIdentifier(database)} WITH (FORCE)`));
  await waitUntil(() => pool.totalCount === 0, 5_000, `the pool to lose its connections to ${database}`);
}

export async function beforeQuery<T>(
  database: string,
  at: { readonly query: RegExp; readonly nth?: number },
  act: (pool: pg.Pool) => Promise<unknown>,
  body: () => Promise<T>,
): Promise<T> {
  const original = pg.Pool.prototype.query as (this: pg.Pool, ...args: unknown[]) => unknown;
  let seen = 0;
  let acted: Promise<unknown> | undefined;
  const acting = function (this: pg.Pool, ...args: unknown[]): unknown {
    const run = (): unknown => original.apply(this, args);
    const url = (this as unknown as { options: { connectionString?: string } }).options.connectionString;
    const matches = url !== undefined && decodeURIComponent(new URL(url).pathname.slice(1)) === database && typeof args[0] === "string" && at.query.test(args[0]);
    if (!matches || (acted === undefined && ++seen < (at.nth ?? 1))) return run();
    acted ??= act(this);
    return acted.then(run);
  };
  pg.Pool.prototype.query = acting as typeof pg.Pool.prototype.query;
  try {
    const value = await body();
    if (acted === undefined) throw new Error(`no query of ${database} matched ${String(at.query)} ${String(at.nth ?? 1)} times, so nothing was done before it`);
    return value;
  } finally {
    pg.Pool.prototype.query = original as typeof pg.Pool.prototype.query;
  }
}

export async function withCountedProject(body: (project: Project, received: () => number) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  try {
    await withCountedServer(async (url, received) => {
      const storytree = await connect({ url });
      try { await body(await storytree.openProject(name), received); }
      finally { await storytree.close(); }
    });
  } finally {
    await dropTestDatabases([`storytree_${name}`]);
  }
}
