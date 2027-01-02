import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { Pool } from "pg";

import { hasQuietSeq, listed, type EditInput, type HistoryEntry, type HistoryFilter, type ListFilter, type RecordEnvelope, type RetireInput, type RevertedWrite, type RevertInput, type RevertWritesInput, type SaveInput, type Transactions } from "../../records/index.js";
import type { VectorDomain } from "../../knowledge/index.js";

interface CachedRow {
  id: string;
  type: string;
  version: number;
  fields: string;
  created_at: string;
  updated_at: string;
}

const PART = 500;

interface Change {
  seq: number;
  quiet: boolean;
  id: string;
  record: RecordEnvelope | undefined;
}

export class CachedTransactions implements Transactions {
  readonly #inner: Transactions;
  readonly #pool: Pool;
  readonly #file: string;
  readonly #domain: string;
  readonly #inside = new AsyncLocalStorage<true>();
  #db: DatabaseSync | null | undefined;
  #quiet: Promise<boolean> | undefined;
  #queued: Promise<void> | undefined;
  #running: Promise<void> | undefined;

  constructor(inner: Transactions, pool: Pool, file: string, domain: VectorDomain) {
    this.#inner = inner;
    this.#pool = pool;
    this.#file = file;
    this.#domain = createHash("sha256").update(JSON.stringify(["records", domain.server, domain.database, domain.identity])).digest("hex");
  }

  async get(id: string): Promise<RecordEnvelope | null> {
    const db = await this.#current();
    if (db === null) return this.#inner.get(id);
    try {
      const row = db.prepare("SELECT id, type, version, fields, created_at, updated_at FROM record_v1 WHERE domain = ? AND id = ?").get(this.#domain, id) as CachedRow | undefined;
      return row === undefined ? null : envelopeOf(row);
    } catch {
      return this.#inner.get(id);
    }
  }

  async list(type: string | readonly string[], filter: ListFilter = {}): Promise<RecordEnvelope[]> {
    const db = await this.#current();
    if (db === null) return this.#inner.list(type, filter);
    let rows: CachedRow[];
    try {
      const types = typeof type === "string" ? [type] : [...type];
      rows = types.length === 0 ? [] : db.prepare(
        `SELECT id, type, version, fields, created_at, updated_at FROM record_v1 WHERE domain = ? AND type IN (${types.map(() => "?").join(", ")})`,
      ).all(this.#domain, ...types) as unknown as CachedRow[];
    } catch {
      return this.#inner.list(type, filter);
    }
    return listed(rows.map(envelopeOf), type, filter);
  }

  save(input: SaveInput): Promise<RecordEnvelope> {
    return this.#inner.save(input);
  }

  saveAll(inputs: readonly SaveInput[], signal?: AbortSignal): Promise<RecordEnvelope[]> {
    return this.#inner.saveAll(inputs, signal);
  }

  edit(input: EditInput): Promise<RecordEnvelope | null> {
    return this.#inner.edit(input);
  }

  retire(input: RetireInput): Promise<void> {
    return this.#inner.retire(input);
  }

  revert(input: RevertInput): Promise<RecordEnvelope> {
    return this.#inner.revert(input);
  }

  revertWrites(input: RevertWritesInput): Promise<RevertedWrite[]> {
    return this.#inner.revertWrites(input);
  }

  history(filter?: HistoryFilter): Promise<HistoryEntry[]> {
    return this.#inner.history(filter);
  }

  inOneWrite<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.#inside.run(true, () => this.#inner.inOneWrite(work, signal));
  }

  hasRead(id: string): boolean {
    return this.#inner.hasRead(id);
  }

  close(): void {
    this.#db?.close();
    this.#db = undefined;
  }

  async #current(): Promise<DatabaseSync | null> {
    if (this.#inside.getStore() === true) return null;
    const db = this.#open();
    if (db === null) return null;
    this.#queued ??= (async () => {
      await this.#running?.catch(() => undefined);
      this.#running = this.#queued;
      this.#queued = undefined;
      await this.#catchUp(db);
    })().finally(() => {
      this.#running = undefined;
    });
    await this.#queued;
    return this.#db ?? null;
  }

  #open(): DatabaseSync | null {
    if (this.#db !== undefined) return this.#db;
    try {
      const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
      mkdirSync(path.dirname(this.#file), { recursive: true });
      const db = new DatabaseSync(this.#file);
      try {
        db.exec("PRAGMA busy_timeout = 20000");
        try {
          db.exec("PRAGMA journal_mode = WAL");
        } catch {
        }
        db.exec(`CREATE TABLE IF NOT EXISTS record_v1 (domain TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, version INTEGER NOT NULL,
          fields TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (domain, id))`);
        db.exec("CREATE INDEX IF NOT EXISTS record_v1_type ON record_v1 (domain, type)");
        db.exec("CREATE TABLE IF NOT EXISTS cursor_v1 (domain TEXT PRIMARY KEY, seq INTEGER NOT NULL)");
        db.exec("CREATE TABLE IF NOT EXISTS quiet_cursor_v1 (domain TEXT PRIMARY KEY, seq INTEGER NOT NULL)");
      } catch (error) {
        db.close();
        throw error;
      }
      this.#db = db;
    } catch {
      this.#db = null;
    }
    return this.#db;
  }

  async #catchUp(db: DatabaseSync): Promise<void> {
    let cursors = this.#cursors(db);
    if (cursors === undefined || cursors.quiet === undefined) {
      const { seq, quiet, records } = await this.#whole();
      this.#keep(db, (stored) => {
        if (stored?.quiet !== undefined) return;
        db.prepare("DELETE FROM record_v1 WHERE domain = ?").run(this.#domain);
        for (const record of records) this.#put(db, record);
        db.prepare("INSERT INTO cursor_v1 (domain, seq) VALUES (?, ?) ON CONFLICT (domain) DO UPDATE SET seq = excluded.seq").run(this.#domain, seq);
        db.prepare("INSERT INTO quiet_cursor_v1 (domain, seq) VALUES (?, ?) ON CONFLICT (domain) DO UPDATE SET seq = excluded.seq").run(this.#domain, quiet);
      });
      return;
    }
    while (cursors?.quiet !== undefined) {
      const from = { seq: cursors.seq, quiet: cursors.quiet };
      const changes = await this.#changes(from.seq, from.quiet);
      if (changes.length === 0) return;
      const seq = changes.findLast((change) => !change.quiet)?.seq ?? from.seq;
      const quiet = changes.findLast((change) => change.quiet)?.seq ?? from.quiet;
      let last = false;
      this.#keep(db, (stored) => {
        if (stored?.seq !== from.seq || stored.quiet !== from.quiet) return;
        for (const change of changes) {
          if (change.record === undefined) db.prepare("DELETE FROM record_v1 WHERE domain = ? AND id = ?").run(this.#domain, change.id);
          else this.#put(db, change.record);
        }
        db.prepare("INSERT INTO cursor_v1 (domain, seq) VALUES (?, ?) ON CONFLICT (domain) DO UPDATE SET seq = excluded.seq").run(this.#domain, seq);
        db.prepare("INSERT INTO quiet_cursor_v1 (domain, seq) VALUES (?, ?) ON CONFLICT (domain) DO UPDATE SET seq = excluded.seq").run(this.#domain, quiet);
        last = changes.length < PART;
      });
      if (last) return;
      cursors = this.#cursors(db);
    }
  }

  async #changes(since: number, quietSince: number): Promise<Change[]> {
    if (!(await this.#quieted())) {
      const entries = await this.#inner.history({ since, oldest: PART });
      return entries.map((entry) => ({ seq: entry.seq, quiet: false, id: entry.recordId, record: entry.action === "retired" ? undefined : entry.record }));
    }
    const { rows } = await this.#pool.query<{ kind: string; seq: string; id: string; action: string; record: RecordEnvelope }>(
      `WITH logged AS (SELECT seq, record_id AS id, action, record FROM record_event WHERE seq > $1 ORDER BY seq LIMIT $3)
       SELECT 'e' AS kind, seq, id, action, record FROM logged
       UNION ALL
       (SELECT 'q', quiet_seq, id, 'updated', jsonb_build_object('id', id, 'type', type, 'version', version, 'fields', fields, 'createdAt', created_at, 'updatedAt', updated_at)
         FROM record WHERE quiet_seq > $2 ORDER BY quiet_seq LIMIT $3 - (SELECT count(*) FROM logged))
       ORDER BY 1, 2`,
      [since, quietSince, PART],
    );
    return rows.map((row) => ({ seq: Number(row.seq), quiet: row.kind === "q", id: row.id, record: row.action === "retired" ? undefined : row.record }));
  }

  #quieted(): Promise<boolean> {
    return (this.#quiet ??= hasQuietSeq(this.#pool).catch((error: unknown) => {
      this.#quiet = undefined;
      throw error;
    }));
  }

  #cursors(db: DatabaseSync): { seq: number; quiet: number | undefined } | undefined {
    try {
      const row = db.prepare("SELECT seq FROM cursor_v1 WHERE domain = ?").get(this.#domain) as { seq: number } | undefined;
      if (row === undefined) return undefined;
      const quiet = db.prepare("SELECT seq FROM quiet_cursor_v1 WHERE domain = ?").get(this.#domain) as { seq: number } | undefined;
      return { seq: row.seq, quiet: quiet?.seq };
    } catch {
      this.#lose();
      return undefined;
    }
  }

  #keep(db: DatabaseSync, write: (stored: { seq: number; quiet: number | undefined } | undefined) => void): void {
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db.prepare("SELECT seq FROM cursor_v1 WHERE domain = ?").get(this.#domain) as { seq: number } | undefined;
        const quiet = db.prepare("SELECT seq FROM quiet_cursor_v1 WHERE domain = ?").get(this.#domain) as { seq: number } | undefined;
        write(row === undefined ? undefined : { seq: row.seq, quiet: quiet?.seq });
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } catch {
      this.#lose();
    }
  }

  #put(db: DatabaseSync, record: RecordEnvelope): void {
    db.prepare(`INSERT INTO record_v1 (domain, id, type, version, fields, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (domain, id) DO UPDATE SET type = excluded.type, version = excluded.version, fields = excluded.fields,
        created_at = excluded.created_at, updated_at = excluded.updated_at`)
      .run(this.#domain, record.id, record.type, record.version, JSON.stringify(record.fields), iso(record.createdAt), iso(record.updatedAt));
  }

  async #whole(): Promise<{ seq: number; quiet: number; records: RecordEnvelope[] }> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      try {
        const { rows: [newest] } = await client.query<{ seq: string }>("SELECT coalesce(max(seq), 0) AS seq FROM record_event");
        const quiet = (await hasQuietSeq(client))
          ? Number((await client.query<{ seq: string }>("SELECT coalesce(max(quiet_seq), 0) AS seq FROM record")).rows[0]?.seq ?? 0)
          : 0;
        const { rows } = await client.query<{ id: string; type: string; version: number; fields: Record<string, unknown>; created_at: Date; updated_at: Date }>(
          "SELECT id, type, version, fields, created_at, updated_at FROM record",
        );
        return {
          seq: Number(newest?.seq ?? 0),
          quiet,
          records: rows.map((row) => ({ id: row.id, type: row.type, version: row.version, fields: row.fields, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() })),
        };
      } finally {
        await client.query("COMMIT");
      }
    } finally {
      client.release();
    }
  }

  #lose(): void {
    try {
      this.#db?.close();
    } catch {
    }
    this.#db = null;
  }
}

function envelopeOf(row: CachedRow): RecordEnvelope {
  return { id: row.id, type: row.type, version: row.version, fields: JSON.parse(row.fields) as Record<string, unknown>, createdAt: row.created_at, updatedAt: row.updated_at };
}

function iso(at: string): string {
  return new Date(at).toISOString();
}
