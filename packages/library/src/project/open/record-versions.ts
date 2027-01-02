import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import type { SchemaMerged } from "@storytree/database-connection";
import { isInsufficientPrivilege } from "@storytree/database-connection/connection-error";

import { handedStoryKinds } from "../../records/index.js";
import type { EditInput, HistoryEntry, HistoryFilter, ListFilter, RecordEnvelope, RetireInput, RevertedWrite, RevertInput, RevertWritesInput, SaveInput, Transactions, Validate } from "../../records/index.js";
import { storySchema } from "./record-schemas.js";

const VERSION_FILES = [
  "record-schemas.ts",
  "../../work/schema.ts",
  "../../map/plan/schema.ts",
  "../../map/health/schema.ts",
  "../../knowledge/schema.ts",
  "../../knowledge/decisions/schema.ts",
];

const HERE = import.meta.url === undefined ? undefined : path.dirname(fileURLToPath(import.meta.url));
const SOURCES = HERE === undefined ? [] : VERSION_FILES.map((file) => path.join(HERE, file));

type Standing = (kind: string) => SchemaMerged;

type RecordVersionFence = { readonly published: Readonly<Record<string, number>>; readonly standing: Standing };

function recordVersionsMerged(kind: string, merged: (file: string) => SchemaMerged): SchemaMerged {
  if (!SOURCES.some(existsSync)) return { merged: true };
  const handed = handedStoryKinds().find((one) => one.kind === kind);
  if (handed === undefined) return SOURCES.map(merged).find((one) => !one.merged) ?? { merged: true };
  return handed.declaredIn === undefined ? { merged: false, why: `the kind ${kind} names no file that declares it` } : merged(fileURLToPath(handed.declaredIn));
}

async function settleRecordVersions(pool: Pool, standing: Standing): Promise<RecordVersionFence | undefined> {
  const stored = await publishedVersions(pool);
  const fence = stored === undefined ? undefined : { published: stored, standing };
  const raised = Object.entries(storySchema().versions).filter(([kind, version]) => (stored?.[kind] ?? 0) < version && standing(kind).merged);
  if (raised.length === 0) return fence;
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
      [JSON.stringify(Object.fromEntries(raised))],
    );
  } catch (error) {
    if (!isInsufficientPrivilege(error)) throw error;
  }
  return fence;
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

export function recordVersioned(inner: Transactions, pool: Pool, merged: ((file: string) => SchemaMerged) | undefined): Transactions {
  return merged === undefined ? inner : new VersionedTransactions(inner, pool, (kind) => recordVersionsMerged(kind, merged));
}

class VersionedTransactions implements Transactions {
  readonly #inner: Transactions;
  readonly #pool: Pool;
  readonly #standing: Standing;
  #settled: Promise<RecordVersionFence | undefined> | undefined;

  constructor(inner: Transactions, pool: Pool, standing: Standing) {
    this.#inner = inner;
    this.#pool = pool;
    this.#standing = standing;
  }

  #fence(): Promise<RecordVersionFence | undefined> {
    this.#settled ??= settleRecordVersions(this.#pool, this.#standing).catch((error: unknown) => {
      this.#settled = undefined;
      throw error;
    });
    return this.#settled;
  }

  #guard(fence: RecordVersionFence | undefined, validate: Validate | undefined): Validate | undefined {
    if (fence === undefined) return validate;
    return (candidate: RecordEnvelope) => {
      const published = fence.published[candidate.type];
      const standing = typeof published === "number" && candidate.version > published ? fence.standing(candidate.type) : undefined;
      if (standing !== undefined && !standing.merged) {
        throw new Error(
          `Record "${candidate.id}" (${candidate.type}) would be written at version ${candidate.version}, but the shared library has published version ${published} for ${candidate.type}, ` +
            `and this storytree's record-version files are not merged (${standing.why}). Run from a checkout of origin/main, or against a throwaway library.`,
        );
      }
      validate?.(candidate);
    };
  }

  async #guarded<T extends { readonly validate?: Validate }>(input: T): Promise<T> {
    const validate = this.#guard(await this.#fence(), input.validate);
    return validate === undefined ? input : { ...input, validate };
  }

  async save(input: SaveInput): Promise<RecordEnvelope> {
    return this.#inner.save(await this.#guarded(input));
  }

  async saveAll(inputs: readonly SaveInput[], signal?: AbortSignal): Promise<RecordEnvelope[]> {
    const fence = await this.#fence();
    return this.#inner.saveAll(inputs.map((input) => { const validate = this.#guard(fence, input.validate); return validate === undefined ? input : { ...input, validate }; }), signal);
  }

  get(id: string): Promise<RecordEnvelope | null> {
    return this.#inner.get(id);
  }

  list(type: string | readonly string[], filter?: ListFilter): Promise<RecordEnvelope[]> {
    return this.#inner.list(type, filter);
  }

  async edit(input: EditInput): Promise<RecordEnvelope | null> {
    return this.#inner.edit(await this.#guarded(input));
  }

  async retire(input: RetireInput): Promise<void> {
    await this.#fence();
    return this.#inner.retire(input);
  }

  async revert(input: RevertInput): Promise<RecordEnvelope> {
    return this.#inner.revert(await this.#guarded(input));
  }

  async revertWrites(input: RevertWritesInput): Promise<RevertedWrite[]> {
    return this.#inner.revertWrites(await this.#guarded(input));
  }

  history(filter?: HistoryFilter): Promise<HistoryEntry[]> {
    return this.#inner.history(filter);
  }

  inOneWrite<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.#inner.inOneWrite(work, signal);
  }

  hasRead(id: string): boolean {
    return this.#inner.hasRead(id);
  }
}
