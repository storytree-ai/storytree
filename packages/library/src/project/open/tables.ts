import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

import { pendingMemories, upgradeMemories } from "../../knowledge/index.js";
import { takeWriteLock } from "../../records/index.js";
import { cannotSetUpProject, ConnectionError, isInsufficientPrivilege, sqlState } from "../shared/connection-error.js";
import { quoteIdentifier } from "./databases.js";
import { PROJECT_SCHEMA } from "./schema.js";
import type { SchemaMerged } from "./schema-merged.js";

export async function openTables(pool: Pool, name: string, merged: (() => SchemaMerged) | undefined): Promise<void> {
  if (await tablesCurrent(pool, name)) return;
  const standing = merged?.();
  if (standing !== undefined && !standing.merged) {
    const setUp = await pool.query<{ setUp: boolean }>("SELECT to_regclass('public.library_meta') IS NOT NULL AS \"setUp\"");
    const why = `this storytree's project schema is not merged (${standing.why}), and a shared library takes schema changes only from merged code`;
    if (setUp.rows[0]?.setUp !== true) throw new ConnectionError("project-owner", `Project "${name}" is not set up, and ${why}. Set it up from code on origin/main.`);
    if (!behindWarned.has(name)) {
      behindWarned.add(name);
      console.warn(`Project "${name}"'s tables are behind this storytree's, and ${why}, so it opens them as they stand.`);
    }
    return;
  }
  const rights = await schemaRights(pool);
  if (!rights.mayChange) {
    if (!rights.setUp) throw cannotSetUpProject(name, rights.account, rights.owner, undefined);
    if (!behindWarned.has(name)) {
      behindWarned.add(name);
      console.warn(
        `Project "${name}"'s tables are behind this storytree's, and ${quoteIdentifier(rights.account)} may not change them, ` +
          `so it opens them as they stand. Open it once as the role that owns its database (${quoteIdentifier(rights.owner)}) to bring them up to date.`,
      );
    }
    return;
  }
  try {
    await applySchema(pool, name);
  } catch (error) {
    if (!isInsufficientPrivilege(error)) throw error;
    throw cannotSetUpProject(name, rights.account, rights.owner, error);
  }
}

const behindWarned = new Set<string>();
const ownBehindWarned = new Set<string>();

const SCHEMA_TABLES = PROJECT_SCHEMA.flatMap((statement) => /CREATE TABLE IF NOT EXISTS (\w+)/.exec(statement)?.[1] ?? []);

async function schemaRights(pool: Pool): Promise<{ mayChange: boolean; setUp: boolean; account: string; owner: string }> {
  const { rows } = await pool.query<{ mayChange: boolean; setUp: boolean; account: string; owner: string }>(
    `SELECT has_schema_privilege('public', 'CREATE')
              AND COALESCE(bool_and(pg_has_role(current_user, c.relowner, 'USAGE')), true) AS "mayChange",
            to_regclass('public.library_meta') IS NOT NULL AS "setUp",
            session_user AS account, pg_get_userbyid(d.datdba) AS owner
       FROM pg_database d
       LEFT JOIN pg_class c ON c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])
      WHERE d.datname = current_database()
      GROUP BY d.datdba`,
    [SCHEMA_TABLES],
  );
  const [found] = rows;
  if (found === undefined) throw new Error("The project's database was not found on its own connection.");
  return found;
}

async function tablesCurrent(pool: Pool, name: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    const version = await client.query<{ value: string }>("SELECT value FROM library_meta WHERE key = 'schema'").then(
      ({ rows }) => rows[0]?.value,
      (error: unknown) => {
        if (sqlState(error) === "42P01") return undefined;
        throw error;
      },
    );
    if (!(Number(version) >= PROJECT_SCHEMA.length)) return false;
    const { convertible, warnings } = await pendingMemories(client, name, false);
    if (convertible.length > 0) return false;
    for (const warning of warnings) console.warn(warning);
    return true;
  } finally {
    client.release();
  }
}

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

async function applySchema(pool: Pool, name: string): Promise<void> {
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('storytree.project-schema'))");
    await takeWriteLock(client, pool);
    for (const statement of PROJECT_SCHEMA) await client.query(statement);
    await client.query(
      "INSERT INTO library_meta (key, value) VALUES ('project', $1) ON CONFLICT (key) DO NOTHING",
      [name],
    );
    await client.query(
      `INSERT INTO library_meta (key, value) VALUES ('schema', $1) ON CONFLICT (key)
         DO UPDATE SET value = excluded.value WHERE library_meta.value::int < excluded.value::int`,
      [String(PROJECT_SCHEMA.length)],
    );
    const warnings = await upgradeMemories(client, name);
    await client.query("COMMIT");
    for (const warning of warnings) console.warn(warning);
  } catch (error) {
    failed = true;
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release(failed);
  }
}
