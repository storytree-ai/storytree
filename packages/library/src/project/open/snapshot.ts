import { createHash } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";

import { marksOutsideRead, takeWriteLock } from "../../records/index.js";

export interface SnapshotRecord {
  id: string;
  type: string;
  version: number;
  fields: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface SnapshotEvent {
  seq: number;
  recordId: string;
  type: string;
  action: "created" | "updated" | "retired";
  record: unknown;
  reason?: string;
  actor?: string;
  outsideRead?: string[];
  at: string;
}

export interface SnapshotMedia {
  recordId: string;
  name: string;
  type: string;
  size: number;
  sha256: string;
  addedAt: string;
  addedBy?: string;
  bytes: string;
}

export interface SnapshotEmbedding {
  model: string;
  key: string;
  vector: string;
}

export interface SnapshotFunctionDescription {
  hash: string;
  description: string;
  model: string;
}

export interface SnapshotHealthRun {
  commit: string;
  at: string;
  by: string;
  source?: string;
  run?: string;
  verdicts: unknown;
}

export interface ProjectSnapshot {
  format: "storytree-project-snapshot";
  version: 1;
  project: string;
  takenAt: string;
  records: SnapshotRecord[];
  history: SnapshotEvent[];
  media?: SnapshotMedia[];
  healthRuns?: SnapshotHealthRun[];
  embeddings?: SnapshotEmbedding[];
  functionDescriptions?: SnapshotFunctionDescription[];
}

export class RestoreRefusedError extends Error {
  readonly project: string;

  constructor(project: string) {
    super(
      `The project "${project}" already holds records, history or health runs, so a snapshot is not restored into it: ` +
        "a restore goes only into an empty project, so that it never overwrites live edits.",
    );
    this.name = "RestoreRefusedError";
    this.project = project;
  }
}

interface RecordRow {
  id: string;
  type: string;
  version: number;
  fields: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  seq: string;
  record_id: string;
  type: string;
  action: SnapshotEvent["action"];
  record: unknown;
  reason: string | null;
  actor: string | null;
  outside_read: string[] | null;
  at: string;
}

interface MediaRow {
  record_id: string;
  name: string;
  type: string;
  size: number;
  sha256: string;
  added_at: string;
  added_by: string | null;
  bytes: string;
}

interface FunctionDescriptionRow {
  code_hash: string;
  description: string;
  model: string;
}

interface HealthRunRow {
  commit: string;
  at: string;
  by: string;
  source: string | null;
  run: string | null;
  verdicts: unknown;
}

export type SnapshotHead = Omit<ProjectSnapshot, "records" | "history" | "media" | "healthRuns" | "embeddings" | "functionDescriptions">;

export type SnapshotPage =
  | { head: SnapshotHead }
  | { records: SnapshotRecord[] }
  | { history: SnapshotEvent[] }
  | { healthRuns: SnapshotHealthRun[] }
  | { functionDescriptions: SnapshotFunctionDescription[] }
  | { media: SnapshotMedia[] };

const PAGE_SIZE = 500;
const MEDIA_PAGE_MAX = 4;

const recordOf = (row: RecordRow): SnapshotRecord => ({
  id: row.id,
  type: row.type,
  version: row.version,
  fields: row.fields,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const eventOf = (row: EventRow): SnapshotEvent => ({
  seq: Number(row.seq),
  recordId: row.record_id,
  type: row.type,
  action: row.action,
  record: row.record,
  ...(row.reason === null ? {} : { reason: row.reason }),
  ...(row.actor === null ? {} : { actor: row.actor }),
  ...(row.outside_read === null ? {} : { outsideRead: row.outside_read }),
  at: row.at,
});

const mediaOf = (row: MediaRow): SnapshotMedia => ({
  recordId: row.record_id, name: row.name, type: row.type, size: row.size, sha256: row.sha256, addedAt: row.added_at,
  ...(row.added_by === null ? {} : { addedBy: row.added_by }),
  bytes: row.bytes.replaceAll("\n", ""),
});

const functionDescriptionOf = (row: FunctionDescriptionRow): SnapshotFunctionDescription => ({
  hash: row.code_hash, description: row.description, model: row.model,
});

const healthRunOf = (row: HealthRunRow): SnapshotHealthRun => ({
  commit: row.commit,
  at: row.at,
  by: row.by,
  ...(row.source === null ? {} : { source: row.source }),
  ...(row.run === null ? {} : { run: row.run }),
  verdicts: row.verdicts,
});

async function* cursorRows<Row extends QueryResultRow>(client: PoolClient, name: string, query: string, size: number): AsyncGenerator<Row[]> {
  await client.query(`DECLARE ${name} NO SCROLL CURSOR FOR ${query}`);
  for (;;) {
    const { rows } = await client.query<Row>(`FETCH ${size} FROM ${name}`);
    if (rows.length === 0) return;
    yield rows;
  }
}

export async function* readSnapshotPages(pool: Pool, project: string, options: { readonly pageSize?: number } = {}): AsyncGenerator<SnapshotPage> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? PAGE_SIZE));
  yield { head: { format: "storytree-project-snapshot", version: 1, project, takenAt: new Date().toISOString() } };
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      const outsideRead = (await marksOutsideRead(client)) ? "outside_read" : "NULL::jsonb AS outside_read";
      const hasMedia = (await client.query<{ held: boolean }>("SELECT to_regclass('media') IS NOT NULL AS held")).rows[0]?.held === true;
      const hasDescriptions = (await client.query<{ held: boolean }>("SELECT to_regclass('function_description') IS NOT NULL AS held")).rows[0]?.held === true;
      for await (const rows of cursorRows<RecordRow>(client, "snapshot_records",
        `SELECT id, type, version, fields,
                to_json(created_at) #>> '{}' AS created_at, to_json(updated_at) #>> '{}' AS updated_at
           FROM record ORDER BY id COLLATE "C"`, pageSize)) {
        yield { records: rows.map(recordOf) };
      }
      for await (const rows of cursorRows<EventRow>(client, "snapshot_history",
        `SELECT seq, record_id, type, action, record, reason, actor, ${outsideRead}, to_json(at) #>> '{}' AS at
           FROM record_event ORDER BY seq`, pageSize)) {
        yield { history: rows.map(eventOf) };
      }
      for await (const rows of cursorRows<HealthRunRow>(client, "snapshot_health_runs",
        `SELECT commit, to_json(at) #>> '{}' AS at, by, source, run, verdicts FROM health_run ORDER BY seq`, pageSize)) {
        yield { healthRuns: rows.map(healthRunOf) };
      }
      if (hasDescriptions) {
        for await (const rows of cursorRows<FunctionDescriptionRow>(client, "snapshot_function_descriptions",
          `SELECT code_hash, description, model FROM function_description ORDER BY code_hash COLLATE "C"`, pageSize)) {
          yield { functionDescriptions: rows.map(functionDescriptionOf) };
        }
      }
      if (hasMedia) {
        for await (const rows of cursorRows<MediaRow>(client, "snapshot_media",
          `SELECT record_id, name, type, size, sha256, to_json(added_at) #>> '{}' AS added_at, added_by, encode(bytes, 'base64') AS bytes
             FROM media ORDER BY record_id COLLATE "C", name COLLATE "C"`, Math.min(pageSize, MEDIA_PAGE_MAX))) {
          yield { media: rows.map(mediaOf) };
        }
      }
    } finally {
      await client.query("COMMIT");
    }
  } finally {
    client.release();
  }
}

export async function readSnapshot(pool: Pool, project: string): Promise<ProjectSnapshot> {
  let head: SnapshotHead | undefined;
  const records: SnapshotRecord[] = [];
  const history: SnapshotEvent[] = [];
  const media: SnapshotMedia[] = [];
  const healthRuns: SnapshotHealthRun[] = [];
  const functionDescriptions: SnapshotFunctionDescription[] = [];
  for await (const page of readSnapshotPages(pool, project)) {
    if ("head" in page) head = page.head;
    else if ("records" in page) records.push(...page.records);
    else if ("history" in page) history.push(...page.history);
    else if ("healthRuns" in page) healthRuns.push(...page.healthRuns);
    else if ("functionDescriptions" in page) functionDescriptions.push(...page.functionDescriptions);
    else media.push(...page.media);
  }
  return {
    ...head!, records, history,
    ...(media.length === 0 ? {} : { media }),
    ...(healthRuns.length === 0 ? {} : { healthRuns }),
    ...(functionDescriptions.length === 0 ? {} : { functionDescriptions }),
  };
}

export async function writeSnapshot(pool: Pool, project: string, snapshot: ProjectSnapshot): Promise<void> {
  if (snapshot?.format !== "storytree-project-snapshot" || snapshot.version !== 1) {
    throw new Error("This is not a storytree project snapshot this library can restore (storytree-project-snapshot, version 1).");
  }
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query("BEGIN");
    await takeWriteLock(client, pool);
    const held = await client.query<{ held: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM record) OR EXISTS (SELECT 1 FROM record_event) OR EXISTS (SELECT 1 FROM media) OR EXISTS (SELECT 1 FROM health_run) AS held",
    );
    if (held.rows[0]?.held === true) throw new RestoreRefusedError(project);
    for (const batch of batches(snapshot.records)) {
      await client.query(
        `INSERT INTO record (id, type, version, fields, created_at, updated_at)
         SELECT id, type, version, fields, created_at, updated_at
           FROM jsonb_to_recordset($1::jsonb)
             AS r(id text, type text, version int, fields jsonb, created_at timestamptz, updated_at timestamptz)`,
        [JSON.stringify(batch.map((record) => ({
          id: record.id, type: record.type, version: record.version, fields: record.fields, created_at: record.createdAt, updated_at: record.updatedAt,
        })))],
      );
    }
    for (const batch of batches(snapshot.history)) {
      await client.query(
        `INSERT INTO record_event (seq, record_id, type, action, record, reason, actor, outside_read, at)
         SELECT seq, record_id, type, action, record, reason, actor, outside_read, at
           FROM jsonb_to_recordset($1::jsonb)
             AS e(seq bigint, record_id text, type text, action text, record jsonb, reason text, actor text, outside_read jsonb, at timestamptz)`,
        [JSON.stringify(batch.map((event) => ({
          seq: event.seq, record_id: event.recordId, type: event.type, action: event.action, record: event.record,
          reason: event.reason ?? null, actor: event.actor ?? null, outside_read: event.outsideRead ?? null, at: event.at,
        })))],
      );
    }
    for (const file of snapshot.media ?? []) {
      const bytes = Buffer.from(file.bytes, "base64");
      if (bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
        throw new Error(`The snapshot's ${file.name} beside ${file.recordId} is not the file its SHA-256 and size say it is, so nothing was restored.`);
      }
      await client.query(
        "INSERT INTO media (record_id, name, type, size, sha256, bytes, added_at, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [file.recordId, file.name, file.type, file.size, file.sha256, bytes, file.addedAt, file.addedBy ?? null],
      );
    }
    for (const batch of batches(snapshot.healthRuns ?? [])) {
      await client.query(
        `INSERT INTO health_run (commit, at, by, source, run, verdicts)
         SELECT e.value->>'commit', (e.value->>'at')::timestamptz, e.value->>'by', e.value->>'source', e.value->>'run', e.value->'verdicts'
           FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS e(value, position)
          ORDER BY e.position`,
        [JSON.stringify(batch)],
      );
    }
    for (const batch of batches(snapshot.embeddings ?? [])) {
      await client.query(
        `INSERT INTO embedding (model, key, vector)
         SELECT model, key, decode(vector, 'base64')
           FROM jsonb_to_recordset($1::jsonb) AS v(model text, key text, vector text)
         ON CONFLICT (model, key) DO NOTHING`,
        [JSON.stringify(batch.map(({ model, key, vector }) => ({ model, key, vector })))],
      );
    }
    for (const batch of batches(snapshot.functionDescriptions ?? [])) {
      await client.query(
        `INSERT INTO function_description (code_hash, description, model)
         SELECT hash, description, model
           FROM jsonb_to_recordset($1::jsonb) AS d(hash text, description text, model text)
         ON CONFLICT (code_hash) DO NOTHING`,
        [JSON.stringify(batch.map(({ hash, description, model }) => ({ hash, description, model })))],
      );
    }
    if (snapshot.history.length > 0) {
      await client.query("SELECT setval(pg_get_serial_sequence('record_event', 'seq'), (SELECT max(seq) FROM record_event))");
    }
    await client.query("COMMIT");
  } catch (error) {
    failed = !(error instanceof RestoreRefusedError);
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release(failed);
  }
}

const RESTORE_BATCH = 500;

function* batches<T>(rows: readonly T[]): Generator<readonly T[]> {
  for (let at = 0; at < rows.length; at += RESTORE_BATCH) yield rows.slice(at, at + RESTORE_BATCH);
}
