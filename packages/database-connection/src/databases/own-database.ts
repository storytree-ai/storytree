import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

import type { SchemaMerged } from "./schema-merged.js";
import { ConnectionError, isInsufficientPrivilege, sqlState } from "../reach/connection-error.js";

const ownBehindWarned = new Set<string>();

export async function setUpOwnDatabase(pool: Pool, name: string, tables: readonly string[], merged: (() => SchemaMerged) | undefined): Promise<void> {
  if ((await unappliedStatements(pool, tables)).length === 0) return;
  const standing = merged?.();
  if (standing !== undefined && !standing.merged) {
    const setUp = await pool.query<{ setUp: boolean }>("SELECT to_regclass('public.storytree_setup') IS NOT NULL AS \"setUp\"");
    const why = `the file declaring its tables is not merged (${standing.why}), and a shared library takes table changes only from merged code`;
    if (setUp.rows[0]?.setUp !== true) throw new ConnectionError("project-owner", `Database "${name}" is not set up, and ${why}. Set it up from code on origin/main.`);
    if (!ownBehindWarned.has(name)) {
      ownBehindWarned.add(name);
      console.warn(`Database "${name}"'s tables are behind this storytree's, and ${why}, so it opens them as they stand.`);
    }
    return;
  }
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('storytree.own-database'), hashtext($1))", [name]);
    await client.query("CREATE TABLE IF NOT EXISTS storytree_setup (digest text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())");
    for (const statement of await unappliedStatements(client, tables)) {
      await client.query(statement);
      await client.query("INSERT INTO storytree_setup (digest) VALUES (md5($1))", [statement]);
    }
    await client.query("COMMIT");
  } catch (error) {
    failed = true;
    await client.query("ROLLBACK").catch(() => undefined);
    if (!isInsufficientPrivilege(error) || !(await ownSetUp(pool))) throw error;
    if (!ownBehindWarned.has(name)) {
      ownBehindWarned.add(name);
      console.warn(`Database "${name}"'s tables are behind this storytree's, and this account may not change them, so it opens them as they stand.`);
    }
  } finally {
    client.release(failed);
  }
}

async function ownSetUp(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query<{ setUp: boolean }>("SELECT to_regclass('public.storytree_setup') IS NOT NULL AS \"setUp\"");
  return rows[0]?.setUp === true;
}

async function unappliedStatements(client: Pool | PoolClient, tables: readonly string[]): Promise<string[]> {
  const applied = await client.query<{ digest: string }>("SELECT digest FROM storytree_setup").then(
    ({ rows }) => new Set(rows.map((row) => row.digest)),
    (error: unknown) => {
      if (sqlState(error) === "42P01") return new Set<string>();
      throw error;
    },
  );
  return tables.filter((statement) => !applied.has(createHash("md5").update(statement).digest("hex")));
}
