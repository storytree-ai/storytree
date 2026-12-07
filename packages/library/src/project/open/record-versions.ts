import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import type { EditInput, HistoryEntry, HistoryFilter, ListFilter, RecordEnvelope, RetireInput, RevertedWrite, RevertInput, RevertWritesInput, SaveInput, Transactions, Validate } from "../../records/index.js";
import { isInsufficientPrivilege } from "../shared/connection-error.js";
import { LIBRARY_SCHEMA } from "./record-schemas.js";
import type { SchemaMerged } from "./schema-merged.js";

const VERSION_FILES = [
  "record-schemas.ts",
  "../../work/schema.ts",
  "../../map/plan/schema.ts",
  "../../map/health/schema.ts",
  "../../knowledge/schema.ts",
  "../../knowledge/decisions/schema.ts",
];

const HERE = import.meta.url === undefined ? undefined : path.dirname(fileURLToPath(import.meta.url));

export type RecordVersionFence = { readonly published: Readonly<Record<string, number>>; readonly why: string };

export function recordVersionsMerged(merged: (file: string) => SchemaMerged): SchemaMerged {
  if (HERE === undefined) return { merged: true };
  return VERSION_FILES.map((file) => merged(path.join(HERE, file))).find((one) => !one.merged) ?? { merged: true };
}

export async function settleRecordVersions(pool: Pool, standing: () => SchemaMerged): Promise<RecordVersionFence | undefined> {
  const state = standing();
  const stored = await publishedVersions(pool);
  if (!state.merged) return stored === undefined ? undefined : { published: stored, why: state.why };
  const own: Record<string, number> = LIBRARY_SCHEMA.versions;
  if (stored !== undefined && Object.entries(own).every(([kind, version]) => (stored[kind] ?? 0) >= version)) return undefined;
  try {
    await pool.query(
      `INSERT INTO library_meta (key, value) VALUES ('record-versions', $1)
         ON CONFLICT (key) DO UPDATE SET value = (
           SELECT jsonb_object_agg(k, v)::text FROM (
             SELECT k, max(v) AS v FROM (
               SELECT k, v::int AS v FROM jsonb_each_text(library_meta.value::jsonb) AS had(k, v)
               UNION ALL
               SELECT k, v::int FROM jsonb_each_text(excluded.value::jsonb) AS given(k, v)
             ) both_sides GROUP BY k
           ) raised
         )`,
      [JSON.stringify(own)],
    );
  } catch (error) {
    if (!isInsufficientPrivilege(error)) throw error;
  }
  return undefined;
}

async function publishedVersions(pool: Pool): Promise<Record<string, number> | undefined> {
  const { rows } = await pool.query<{ value: string }>("SELECT value FROM library_meta WHERE key = 'record-versions'");
  if (rows[0] === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(rows[0].value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, number>) : undefined;
  } catch {
    return undefined;
  }
}

export class FencedTransactions implements Transactions {
  readonly #inner: Transactions;
  readonly #fence: RecordVersionFence;

  constructor(inner: Transactions, fence: RecordVersionFence) {
    this.#inner = inner;
    this.#fence = fence;
  }

  #guard(validate: Validate | undefined): Validate {
    return (candidate: RecordEnvelope) => {
      const published = this.#fence.published[candidate.type];
      if (typeof published === "number" && candidate.version > published) {
        throw new Error(
          `Record "${candidate.id}" (${candidate.type}) would be written at version ${candidate.version}, but the shared library has published version ${published} for ${candidate.type}, ` +
            `and this storytree's record-version files are not merged (${this.#fence.why}). Run from a checkout of origin/main, or against a throwaway library.`,
        );
      }
      validate?.(candidate);
    };
  }

  save(input: SaveInput): Promise<RecordEnvelope> {
    return this.#inner.save({ ...input, validate: this.#guard(input.validate) });
  }

  saveAll(inputs: readonly SaveInput[], signal?: AbortSignal): Promise<RecordEnvelope[]> {
    return this.#inner.saveAll(inputs.map((input) => ({ ...input, validate: this.#guard(input.validate) })), signal);
  }

  get(id: string): Promise<RecordEnvelope | null> {
    return this.#inner.get(id);
  }

  list(type: string | readonly string[], filter?: ListFilter): Promise<RecordEnvelope[]> {
    return this.#inner.list(type, filter);
  }

  edit(input: EditInput): Promise<RecordEnvelope | null> {
    return this.#inner.edit({ ...input, validate: this.#guard(input.validate) });
  }

  retire(input: RetireInput): Promise<void> {
    return this.#inner.retire(input);
  }

  revert(input: RevertInput): Promise<RecordEnvelope> {
    return this.#inner.revert({ ...input, validate: this.#guard(input.validate) });
  }

  revertWrites(input: RevertWritesInput): Promise<RevertedWrite[]> {
    return this.#inner.revertWrites({ ...input, validate: this.#guard(input.validate) });
  }

  history(filter?: HistoryFilter): Promise<HistoryEntry[]> {
    return this.#inner.history(filter);
  }

  inOneWrite<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.#inner.inOneWrite(work, signal);
  }
}
