import type { Pool } from "pg";

import { handedNoteKinds } from "../records/index.js";

export const ANSWER_ROWS = 20;

export interface KindCount {
  readonly kind: string;
  readonly count: number;
  readonly statuses: readonly { readonly status: string; readonly count: number }[];
}

export interface Counts {
  readonly kinds: readonly KindCount[];
  readonly openByArc: readonly { readonly arc: string; readonly title: string | null; readonly open: number }[];
}

export interface RecentChange {
  readonly seq: number;
  readonly at: string;
  readonly action: string;
  readonly type: string;
  readonly id: string;
  readonly title: string | null;
}

export interface TitleHit {
  readonly id: string;
  readonly type: string;
  readonly title: string | null;
}

const TITLE = "coalesce(fields->>'title', fields->>'term')";

function statusOf(): { readonly sql: string; readonly values: string[] } {
  const stated = handedNoteKinds().flatMap(({ kind, note }) => (note.state === undefined ? [] : [[kind, note.state.field] as const]));
  const when = stated.map((_, at) => `WHEN $${2 * at + 1}::text THEN fields->>$${2 * at + 2}::text`).join("\n  ");
  return {
    sql: `CASE type
  WHEN 'increment' THEN CASE fields->>'status' WHEN 'ready' THEN 'proposal' ELSE fields->>'status' END
  WHEN 'question' THEN fields->>'lifecycle'
  WHEN 'decision' THEN fields->>'status'
  ${when}
END`,
    values: stated.flat(),
  };
}

function patterns(words: readonly string[]): string[] {
  return words.map((word) => `\\m${word.replace(/[\\^$.|?*+()[\]{}]/g, (character) => `\\${character}`)}`);
}

export class DataQuestions {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async counts(): Promise<Counts> {
    const status = statusOf();
    const [byStatus, byArc] = await Promise.all([
      this.#pool.query<{ type: string; status: string | null; count: string }>(
        `SELECT type, ${status.sql} AS status, count(*) AS count FROM record WHERE type <> 'health' GROUP BY 1, 2 ORDER BY 1, 3 DESC, 2`,
        status.values,
      ),
      this.#pool.query<{ arc: string; title: string | null; open: string }>(
        `SELECT i.fields->>'arc' AS arc, a.fields->>'title' AS title, count(*) AS open
           FROM record i LEFT JOIN record a ON a.id = i.fields->>'arc'
          WHERE i.type = 'increment' AND i.fields->>'status' <> 'closed'
          GROUP BY 1, 2 ORDER BY 3 DESC, 1 LIMIT ${ANSWER_ROWS}`,
      ),
    ]);
    const kinds = new Map<string, { count: number; statuses: { status: string; count: number }[] }>();
    for (const row of byStatus.rows) {
      const kind = kinds.get(row.type) ?? { count: 0, statuses: [] };
      kind.count += Number(row.count);
      if (row.status !== null) kind.statuses.push({ status: row.status, count: Number(row.count) });
      kinds.set(row.type, kind);
    }
    return {
      kinds: [...kinds].map(([kind, { count, statuses }]) => ({ kind, count, statuses })),
      openByArc: byArc.rows.map((row) => ({ arc: row.arc, title: row.title, open: Number(row.open) })),
    };
  }

  async latestChanges(limit = ANSWER_ROWS): Promise<RecentChange[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > ANSWER_ROWS) throw new RangeError(`latest changes come ${ANSWER_ROWS} at most, and at least 1; not ${limit}`);
    const { rows } = await this.#pool.query<{ seq: string; at: Date; action: string; type: string; id: string; title: string | null }>(
      `SELECT seq, at, action, type, record_id AS id, coalesce(record->'fields'->>'title', record->'fields'->>'term') AS title
         FROM record_event WHERE type <> 'health' ORDER BY seq DESC LIMIT $1`,
      [limit],
    );
    return rows.map((row) => ({ seq: Number(row.seq), at: row.at.toISOString(), action: row.action, type: row.type, id: row.id, title: row.title }));
  }

  async findByTitle(words: readonly string[], options: { readonly history?: boolean } = {}): Promise<TitleHit[]> {
    if (words.length === 0) return [];
    const namedBy = (field: "supersedes" | "partly"): string =>
      `EXISTS (SELECT 1 FROM record other WHERE other.type = 'decision' AND other.fields->>'status' = 'accepted' AND ${
        field === "supersedes"
          ? "other.fields->'supersedes' ? record.id"
          : "(other.fields->'narrows' ? record.id OR other.fields->'supersedesClauses' @> jsonb_build_array(jsonb_build_object('decision', record.id)))"
      })`;
    const kept = handedNoteKinds().filter(({ note }) => note.history === true).map(({ kind }) => kind);
    const current = options.history === true ? "" : `AND NOT (type = ANY($2::text[])) AND NOT (type = 'decision' AND ${namedBy("supersedes")})`;
    const { rows } = await this.#pool.query<TitleHit>(
      `SELECT id, type, ${TITLE} AS title FROM record
        WHERE type <> 'health' AND ${TITLE} ~* ALL($1::text[]) ${current}
        ORDER BY CASE
                   WHEN type = ANY($2::text[]) THEN 2
                   WHEN type = 'decision' AND ${namedBy("supersedes")} THEN 2
                   WHEN type = 'decision' AND ${namedBy("partly")} THEN 1
                   ELSE 0
                 END, updated_at DESC, id
        LIMIT ${ANSWER_ROWS}`,
      [patterns(words), kept],
    );
    return rows;
  }

  async decisionNumbered(number: number): Promise<TitleHit | null> {
    if (!Number.isSafeInteger(number) || number < 1) return null;
    const { rows } = await this.#pool.query<TitleHit>(
      `SELECT id, type, ${TITLE} AS title FROM record WHERE type = 'decision' AND fields->'number' = to_jsonb($1::bigint)`,
      [number],
    );
    return rows[0] ?? null;
  }
}
