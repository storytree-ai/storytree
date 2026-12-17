import type { Pool } from "pg";

export interface FunctionDescription {
  readonly hash: string;
  readonly description: string;
  readonly model: string;
}

export interface FunctionDescriptionMethods {
  functionDescriptions(hashes: readonly string[]): Promise<Map<string, FunctionDescription>>;
  recordFunctionDescriptions(descriptions: readonly FunctionDescription[]): Promise<void>;
}

export function functionDescriptionMethods(pool: Pool): FunctionDescriptionMethods {
  return {
    async functionDescriptions(hashes) {
      if (hashes.length === 0) return new Map();
      const { rows } = await pool.query<{ code_hash: string; description: string; model: string }>(
        "SELECT code_hash, description, model FROM function_description WHERE code_hash = ANY($1::text[])",
        [[...hashes]],
      );
      return new Map(rows.map(({ code_hash, description, model }) => [code_hash, { hash: code_hash, description, model }]));
    },
    async recordFunctionDescriptions(descriptions) {
      if (descriptions.length === 0) return;
      await pool.query(
        "INSERT INTO function_description (code_hash, description, model) SELECT * FROM unnest($1::text[], $2::text[], $3::text[]) ON CONFLICT (code_hash) DO NOTHING",
        [descriptions.map(({ hash }) => hash), descriptions.map(({ description }) => description), descriptions.map(({ model }) => model)],
      );
    },
  };
}
