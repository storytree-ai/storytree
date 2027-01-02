import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import { createDatabase, createDatabaseAs, quoteIdentifier } from "./databases.js";
import type { SchemaMerged } from "./schema-merged.js";
import { cannotCreateDatabases, isInsufficientPrivilege } from "../reach/connection-error.js";
import { setUpOwnDatabase } from "./own-database.js";
import { PROJECT_DATABASE_PREFIX, type ServerAccess } from "../reach/server.js";

export interface OwnDatabaseOptions {
  readonly tables?: readonly string[];
  readonly declaredIn?: readonly (string | undefined)[];
}

export class ServerDatabases {
  readonly #server: ServerAccess;
  readonly #own = new Map<string, Promise<Pool>>();
  readonly #ownSetUp = new Map<string, Promise<void>>();
  readonly #merged: ((file: string) => SchemaMerged) | undefined;
  #closing: Promise<void> | undefined;

  constructor(server: ServerAccess, merged: ((file: string) => SchemaMerged) | undefined) {
    this.#server = server;
    this.#merged = merged;
  }

  async createDatabaseIfMissing(database: string): Promise<void> {
    const { admin } = this.#server;
    if (await this.#databaseExists(database)) return;
    try {
      await createDatabase(admin, database);
    } catch (error) {
      if (!isInsufficientPrivilege(error)) throw error;
      const creator = await this.#creatorRole();
      if (creator !== undefined) return createDatabaseAs(admin, creator, database);
      const user = await this.#serverUser().catch(() => undefined);
      if (user !== undefined) throw cannotCreateDatabases(user, error);
      throw error;
    }
  }

  async databaseIdentity(database: string): Promise<string | undefined> {
    return (await this.#server.admin.query<{ identity: string }>("SELECT oid::text AS identity FROM pg_database WHERE datname = $1", [database])).rows[0]?.identity;
  }

  async goneWithin(database: string, ms: number): Promise<boolean> {
    const look = "SELECT 1 FROM pg_database WHERE datname = $1 AND datconnlimit <> -2";
    for (const until = Date.now() + ms; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
      const live = await this.#server.admin.query(look, [database]).then(({ rowCount }) => (rowCount ?? 0) > 0, () => true);
      if (!live) return true;
      if (Date.now() >= until) return false;
    }
  }

  async pool(database: string): Promise<Pool> {
    return this.#server.pool(database, await this.#owningRole(database));
  }

  async names(prefix: string): Promise<string[]> {
    try {
      const { rows } = await this.#server.admin.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE starts_with(datname, $1)",
        [prefix],
      );
      return rows.map((row) => row.datname.slice(prefix.length)).sort();
    } catch (error) {
      throw this.#server.explain(error);
    }
  }

  async identities(prefix: string): Promise<Record<string, string>> {
    try {
      const { rows } = await this.#server.admin.query<{ datname: string; identity: string }>(
        "SELECT datname, oid::text AS identity FROM pg_database WHERE starts_with(datname, $1) ORDER BY datname",
        [prefix],
      );
      return Object.fromEntries(rows.map((row) => [row.datname.slice(prefix.length), row.identity]));
    } catch (error) {
      throw this.#server.explain(error);
    }
  }

  async drop(database: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.#server.admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)} WITH (FORCE)`);
        return;
      } catch (error) {
        if ((error as { code?: unknown }).code !== "42501" || attempt >= 20) throw this.#server.explain(error);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  async ownDatabase(name: string, options: OwnDatabaseOptions = {}): Promise<Pool> {
    this.#assertOpen();
    if (name.startsWith(PROJECT_DATABASE_PREFIX) || name === "" || name === "postgres") {
      return Promise.reject(new Error(`"${name}" is not a database of its own to hand out: it is a project's, or the server's.`));
    }
    let pool = this.#own.get(name);
    if (pool === undefined) {
      pool = this.createDatabaseIfMissing(name).then(
        () => this.pool(name),
        (error: unknown) => Promise.reject(this.#server.explain(error)),
      );
      pool.catch(() => this.#own.delete(name));
      this.#own.set(name, pool);
    }
    if (options.tables === undefined || options.tables.length === 0) return pool;
    const tables = options.tables;
    const declaredIn = (options.declaredIn ?? []).map((file) => (file?.startsWith("file:") ? fileURLToPath(file) : file));
    const merged = this.#merged;
    const standing = merged && ((): SchemaMerged =>
      declaredIn.length === 0
        ? { merged: false, why: "its caller names no file declaring its tables" }
        : (declaredIn.map((file): SchemaMerged => (file === undefined ? { merged: true } : merged(file))).find((one) => !one.merged) ?? { merged: true }));
    const key = `${name}\0${declaredIn.join("\0")}\0${tables.join("\0")}`;
    let setUp = this.#ownSetUp.get(key);
    if (setUp === undefined) {
      setUp = pool.then((opened) => setUpOwnDatabase(opened, name, tables, standing).catch((error: unknown) => Promise.reject(this.#server.explain(error))));
      setUp.catch(() => this.#ownSetUp.delete(key));
      this.#ownSetUp.set(key, setUp);
    }
    await setUp;
    return pool;
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    try {
      const own = await Promise.allSettled(this.#own.values());
      const closed = await Promise.allSettled([
        ...own.map((opened) => (opened.status === "fulfilled" && !opened.value.ended ? opened.value.end() : undefined)),
        this.#server.admin.end(),
      ]);
      const failed = closed.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    } finally {
      this.#server.close();
    }
  }

  #assertOpen(): void {
    if (this.#closing !== undefined) throw new Error("This library server connection is closed.");
  }

  async #owningRole(database: string): Promise<string | undefined> {
    const { rows } = await this.#server.admin.query<{ owner: string; mine: boolean; may: boolean }>(
      `SELECT pg_get_userbyid(datdba) AS owner, datdba = (SELECT oid FROM pg_roles WHERE rolname = current_user) AS mine,
              pg_has_role(current_user, datdba, 'SET') AS may
         FROM pg_database WHERE datname = $1`,
      [database],
    );
    const [found] = rows;
    return found === undefined || found.mine || !found.may ? undefined : found.owner;
  }

  async #databaseExists(database: string): Promise<boolean> {
    return (await this.#server.admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database])).rows.length > 0;
  }

  async #creatorRole(): Promise<string | undefined> {
    const { rows } = await this.#server.admin.query<{ name: string }>(
      `SELECT rolname AS name FROM pg_roles
        WHERE rolcreatedb
          AND pg_has_role(session_user, oid,
                CASE WHEN current_setting('server_version_num')::int >= 160000 THEN 'SET' ELSE 'MEMBER' END)
        ORDER BY rolname COLLATE "C"
        LIMIT 1`,
    );
    return rows[0]?.name;
  }

  async #serverUser(): Promise<string | undefined> {
    const { rows } = await this.#server.admin.query<{ name: string }>("SELECT session_user AS name");
    return rows[0]?.name;
  }
}
