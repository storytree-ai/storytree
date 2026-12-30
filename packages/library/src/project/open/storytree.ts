import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import { HealthRecord } from "../../map/index.js";
import { Knowledge, modelsFolder, PgVectors, vectorServerIdentity, type EmbedderSource, type VectorDomain } from "../../knowledge/index.js";
import { PgTransactions, type PluginRecordKind, SchemaRecords, type Transactions } from "../../records/index.js";
import { pluginSchema, storySchema } from "./record-schemas.js";
import { WorkModel } from "../../map/index.js";
import { WorkInFlight } from "../../work/index.js";
import { addressServer, type ConnectOptions } from "../shared/address.js";
import { CachedTransactions } from "./record-cache.js";
import { ConnectionError, sqlState } from "../shared/connection-error.js";
import { assertProjectName, ProjectGoneError } from "./names.js";
import { FactoryCircle, InheritedRecords, OutsideCircleError, ProjectLineage, type Reached } from "./factory.js";
import { SwitchedRecords, type SystemSwitches } from "./switches.js";
import { openTables } from "./tables.js";
import { recordVersioned } from "./record-versions.js";
import { schemaMergedOnce, type SchemaMerged } from "./schema-merged.js";
import { readSnapshot, readSnapshotPages, writeSnapshot, type ProjectSnapshot, type SnapshotPage } from "./snapshot.js";
import { localServer, PROJECT_DATABASE_PREFIX, projectDatabase, type ServerAccess, type WaitBounds } from "../shared/server.js";
import { ServerDatabases, type OwnDatabaseOptions } from "../shared/server-databases.js";

export type { ConnectOptions, OwnDatabaseOptions };
export interface OpenOptions {
  readonly create?: boolean;
  readonly identity?: string;
  readonly system?: SystemSwitches;
  readonly kinds?: readonly PluginRecordKind[];
}

export interface Storytree {
  openProject(name: string, options?: OpenOptions): Promise<Project>;
  listProjects(): Promise<string[]>;
  projectIdentities(): Promise<Record<string, string>>;
  snapshot(name: string): Promise<ProjectSnapshot>;
  snapshotPages(name: string, options?: { readonly pageSize?: number }): AsyncIterable<SnapshotPage>;
  restore(name: string, snapshot: ProjectSnapshot): Promise<void>;
  dropProject(name: string): Promise<void>;
  ownDatabase(name: string, options?: OwnDatabaseOptions): Promise<Pool>;
  close(): Promise<void>;
}

export interface Project {
  readonly name: string;
  readonly identity: string;
  readonly pool: Pool;
  readonly transactions: Transactions;
  readonly records: SchemaRecords;
  readonly work: WorkModel;
  readonly flight: WorkInFlight;
  readonly knowledge: Knowledge;
  readonly health: HealthRecord;
  readonly lineage: ProjectLineage;
  readonly factory: Project | undefined;
  reach(name: string): Promise<Project>;
  reachAll(): Promise<Reached<Project>[]>;
  deleted(error: unknown): Promise<boolean>;
  close(): Promise<void>;
}

export async function connect(options: ConnectOptions, seams: ProjectSeams = {}): Promise<Storytree> {
  if (options.url !== undefined && options.address !== undefined) {
    throw new ConnectionError("config", "Give connect() one of a url or an address, not both.");
  }
  const bounds: WaitBounds = options;
  if (options.address !== undefined) {
    return new ServerConnection(addressServer(options.address, options.connectTimeoutMs, bounds), { sharedLibrary: !onTestServer(options.address), ...seams });
  }
  return new ServerConnection(localServer(new URL(options.url), options.connectTimeoutMs, bounds), seams);
}

function onTestServer(address: string): boolean {
  const at = (url: string | undefined): string | undefined => {
    if (url === undefined || url === "") return undefined;
    try {
      const parsed = new URL(url);
      return `${parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname}:${parsed.port || "5432"}`;
    } catch {
      return undefined;
    }
  };
  const here = at(address);
  return here !== undefined && [process.env.STORYTREE_TEST_PG_URL, process.env.STORYTREE_TEST_PG_ADMIN_URL].some((url) => at(url) === here);
}

const SCHEMA_FILE = import.meta.url === undefined ? undefined : path.join(path.dirname(fileURLToPath(import.meta.url)), "schema.ts");

export type ProjectSeams = {
  readonly embedder?: EmbedderSource;
  readonly vectorCache?: string | null;
  readonly recordCache?: string | null;
  readonly sharedLibrary?: boolean;
  readonly schemaMerged?: (file: string) => SchemaMerged;
};

class ServerConnection implements Storytree {
  readonly #server: ServerAccess;
  readonly #databases: ServerDatabases;
  readonly #projects = new Set<ProjectLibrary>();
  readonly #opening = new Set<Promise<Project>>();
  readonly #embedder: EmbedderSource | undefined;
  readonly #vectorCache: string | null;
  readonly #recordCache: string | null;
  readonly #merged: ((file: string) => SchemaMerged) | undefined;
  #closing: Promise<void> | undefined;

  constructor(server: ServerAccess, seams: ProjectSeams) {
    this.#server = server;
    this.#embedder = seams.embedder;
    this.#merged = seams.sharedLibrary === true ? (seams.schemaMerged ?? schemaMergedOnce) : undefined;
    this.#databases = new ServerDatabases(server, this.#merged);
    this.#vectorCache = seams.vectorCache === undefined
      ? (seams.embedder === undefined ? path.join(modelsFolder(), "vectors.sqlite") : null)
      : seams.vectorCache;
    this.#recordCache = seams.recordCache === undefined
      ? (seams.sharedLibrary === true && !process.env.STORYTREE_TEST_PG_URL ? path.join(process.env.STORYTREE_HOME ?? path.join(homedir(), ".storytree/0.3"), "records.sqlite") : null)
      : seams.recordCache;
  }

  async openProject(name: string, options: OpenOptions = {}): Promise<Project> {
    this.#assertOpen();
    const opening = this.#openProject(name, options);
    this.#opening.add(opening);
    try {
      return await opening;
    } finally {
      this.#opening.delete(opening);
    }
  }

  async #openProject(name: string, options: OpenOptions & { readonly inherit?: boolean }): Promise<Project> {
    assertProjectName(name);
    const database = projectDatabase(name);
    let identity: string | undefined;
    try {
      if (options.create !== false) await this.#databases.createDatabaseIfMissing(database);
      identity = await this.#databases.databaseIdentity(database);
      if (identity === undefined || (options.create === false && options.identity !== undefined && identity !== options.identity)) throw new ProjectGoneError(name);
      return await this.#openFound(name, database, identity, options);
    } catch (error) {
      const opened = identity !== undefined && !(error instanceof ProjectGoneError);
      if (options.create === false && opened && (await this.#deletedUnder(database, error))) throw new ProjectGoneError(name);
      throw this.#server.explain(error);
    }
  }

  async #deletedUnder(database: string, error: unknown): Promise<boolean> {
    return [undefined, "57P01", "3D000", "55000"].includes(sqlState(error)) && (await this.#databases.goneWithin(database, 5_000));
  }

  async #openFound(name: string, database: string, identity: string, options: OpenOptions & { readonly inherit?: boolean }): Promise<Project> {
    const pool = await this.#databases.pool(database);
    try {
      const merged = this.#merged;
      await openTables(pool, name, merged && (() => (SCHEMA_FILE === undefined ? { merged: true } : merged(SCHEMA_FILE))));
    } catch (error) {
      await pool.end();
      throw error;
    }
    const factory = options.inherit === false ? undefined : await this.#factoryOf(pool, name).catch(async (error: unknown) => {
      await pool.end();
      throw error;
    });
    const domain = { server: vectorServerIdentity(pool), database, identity };
    const others = {
      open: (other: string) => this.openProject(other, { create: false, ...(options.system === undefined ? {} : { system: options.system }), ...(options.kinds === undefined ? {} : { kinds: options.kinds }) }),
      list: () => this.listProjects(),
    };
    const project = new ProjectLibrary(name, identity, pool, () => this.#projects.delete(project), (error) => this.#deletedUnder(database, error), this.#vectorCache, domain, this.#embedder, factory, options.system, options.kinds, this.#recordCache, others, this.#merged);
    this.#projects.add(project);
    return project;
  }

  async #factoryOf(pool: Pool, name: string): Promise<Project | undefined> {
    const link = await new ProjectLineage(pool, name).factory();
    if (link.kind !== "product") return undefined;
    const factory = await this.#openProject(link.factory, { create: false, inherit: false }).catch((error: unknown) => {
      if (error instanceof ProjectGoneError) return undefined;
      throw error;
    });
    if (factory === undefined) return undefined;
    try {
      if ((await factory.lineage.factory()).kind === "factory") return factory;
    } catch (error) {
      await factory.close();
      if (await factory.deleted(error)) return undefined;
      throw error;
    }
    await factory.close();
    return undefined;
  }

  async ownDatabase(name: string, options?: OwnDatabaseOptions): Promise<Pool> {
    this.#assertOpen();
    return this.#databases.ownDatabase(name, options);
  }

  async listProjects(): Promise<string[]> {
    this.#assertOpen();
    return this.#databases.names(PROJECT_DATABASE_PREFIX);
  }

  async projectIdentities(): Promise<Record<string, string>> {
    this.#assertOpen();
    return this.#databases.identities(PROJECT_DATABASE_PREFIX);
  }

  async snapshot(name: string): Promise<ProjectSnapshot> {
    assertProjectName(name);
    if (!(await this.listProjects()).includes(name)) throw new Error(`There is no project "${name}" to take a snapshot of.`);
    const project = await this.openProject(name);
    try {
      return await readSnapshot(project.pool, name);
    } finally {
      await project.close();
    }
  }

  async *snapshotPages(name: string, options: { readonly pageSize?: number } = {}): AsyncGenerator<SnapshotPage> {
    assertProjectName(name);
    if (!(await this.listProjects()).includes(name)) throw new Error(`There is no project "${name}" to take a snapshot of.`);
    const project = await this.openProject(name);
    try {
      yield* readSnapshotPages(project.pool, name, options);
    } finally {
      await project.close();
    }
  }

  async restore(name: string, snapshot: ProjectSnapshot): Promise<void> {
    const project = await this.openProject(name);
    try {
      await writeSnapshot(project.pool, name, snapshot);
    } finally {
      await project.close();
    }
  }

  async dropProject(name: string): Promise<void> {
    assertProjectName(name);
    if (!(await this.listProjects()).includes(name)) throw new Error(`There is no project "${name}" to delete.`);
    await Promise.all([...this.#projects].filter((project) => project.name === name).map((project) => project.close()));
    await this.#databases.drop(projectDatabase(name));
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    await Promise.allSettled(this.#opening);
    const closed = await Promise.allSettled([...[...this.#projects].map((project) => project.close()), this.#databases.close()]);
    const failed = closed.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  #assertOpen(): void {
    if (this.#closing !== undefined) throw new Error("This library server connection is closed.");
  }
}

class ProjectLibrary implements Project {
  readonly name: string;
  readonly identity: string;
  readonly pool: Pool;
  readonly transactions: Transactions;
  readonly records: SchemaRecords;
  readonly work: WorkModel;
  readonly flight: WorkInFlight;
  readonly knowledge: Knowledge;
  readonly health: HealthRecord;
  readonly lineage: ProjectLineage;
  readonly factory: Project | undefined;
  readonly deleted: (error: unknown) => Promise<boolean>;
  readonly #circle: FactoryCircle<Project> | undefined;
  readonly #forget: () => void;
  #closing: Promise<void> | undefined;

  readonly #cache: CachedTransactions | undefined;

  constructor(name: string, identity: string, pool: Pool, forget: () => void, deleted: (error: unknown) => Promise<boolean>, vectorCache: string | null, domain: VectorDomain, embedder?: EmbedderSource, factory?: Project, system?: SystemSwitches, kinds: readonly PluginRecordKind[] = [], recordCache: string | null = null, others?: { open(name: string): Promise<Project>; list(): Promise<string[]> }, merged?: (file: string) => SchemaMerged) {
    this.name = name;
    this.identity = identity;
    this.pool = pool;
    this.#cache = recordCache === null ? undefined : new CachedTransactions(new PgTransactions(pool), pool, recordCache, domain);
    this.transactions = recordVersioned(this.#cache ?? new PgTransactions(pool), pool, merged);
    const schema = pluginSchema(kinds, storySchema());
    const records = factory === undefined ? new SchemaRecords(this.transactions, schema, name) : new InheritedRecords(this.transactions, factory.records, schema, name, factory.deleted);
    this.records = system === undefined ? records : new SwitchedRecords(this.transactions, records, system, schema);
    this.factory = factory;
    this.work = new WorkModel(this.records);
    this.flight = new WorkInFlight(this.records, this.work, name);
    this.knowledge = new Knowledge(this.records, name, { vectors: new PgVectors(pool, vectorCache, domain), ...(embedder === undefined ? {} : { embedder }) });
    this.health = new HealthRecord(this.records, this.work, this.flight);
    this.lineage = new ProjectLineage(pool, name);
    this.#circle = others === undefined ? undefined : new FactoryCircle<Project>(this, others.open, others.list);
    this.#forget = forget;
    this.deleted = deleted;
  }

  async reach(name: string): Promise<Project> {
    if (this.#circle === undefined) throw new OutsideCircleError(`Project "${this.name}" reads only its own library, never "${name}"'s.`);
    return this.#circle.reach(name);
  }

  async reachAll(): Promise<Reached<Project>[]> {
    return this.#circle === undefined ? [] : this.#circle.reachAll();
  }

  close(): Promise<void> {
    this.#cache?.close();
    this.#closing ??= Promise.all([this.pool.end(), this.factory?.close(), this.#circle?.close()]).then(() => undefined).finally(this.#forget);
    return this.#closing;
  }
}
