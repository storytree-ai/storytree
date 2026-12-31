import type { Pool } from "pg";

import { declaredKind, handedNoteKinds, readingKinds, stateDeclared, type StoryClosing, type StoryState } from "../rules/index.js";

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
  readonly mark: string;
}

const TITLE = "coalesce(fields->>'title', fields->>'term')";

type Bind = (value: unknown) => string;

type Members = Extract<StoryClosing, { by: "members" }>;

const binding = (values: unknown[]): Bind => (value) => `$${values.push(value)}`;

const day = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;

function stateSql(row: string, { field, readsAs }: StoryState, bind: Bind): string {
  const held = `${row}.fields->>${bind(field)}::text`;
  return readsAs === undefined ? held : `coalesce(${bind(JSON.stringify(readsAs))}::jsonb->>(${held}), ${held})`;
}

function statusSql(bind: Bind): string {
  const when = readingKinds().flatMap((declared) => {
    const state = stateDeclared(declared);
    return state === undefined ? [] : [`WHEN ${bind(declared.kind)}::text THEN ${stateSql("record", state, bind)}`];
  });
  return `CASE type
  WHEN 'decision' THEN fields->>'status'
  ${when.join("\n  ")}
END`;
}

function parkedSql(row: string, { parked }: Members, bind: Bind): string {
  if (parked === undefined) return "false";
  const flag = `${row}.fields->>${bind(parked.flag)}::text = 'true'`;
  if (parked.until === undefined) return `coalesce(${flag}, false)`;
  const until = `${row}.fields->>${bind(parked.until)}::text`;
  return `coalesce(${flag} AND (${until} IS NULL OR ${until} > ${day("now()")}), false)`;
}

function membersSql(row: string, member: string, { members }: Members, bind: Bind): string {
  return `FROM record ${member} WHERE ${member}.type = ${bind(members.kind)}::text AND ${member}.fields->>${bind(members.field)}::text = ${row}.id`;
}

function replacersSql(row: string, other: string, closing: Extract<StoryClosing, { by: "replaced" }>, bind: Bind): string {
  return `FROM record ${other} WHERE ${other}.type = ANY(${bind(closing.kinds)}::text[]) AND ${other}.fields->${bind(closing.field)}::text ? ${row}.id`;
}

function closedSql(kind: string, row: string, bind: Bind, within: readonly string[] = []): string {
  const declared = declaredKind(kind);
  const closing = declared?.reading?.closes;
  if (closing === undefined || within.includes(kind)) return "false";
  if (closing.by === "replaced") return `EXISTS (SELECT 1 ${replacersSql(row, `other${within.length}`, closing, bind)})`;
  if (closing.by === "settled") {
    const state = stateDeclared(declared);
    return state === undefined ? "false" : `(${stateSql(row, state, bind)} = ANY(${bind(state.settled)}::text[]))`;
  }
  const member = `member${within.length}`;
  const asked = `asked${within.length}`;
  const members = membersSql(row, member, closing, bind);
  const { open } = closing;
  const state = stateDeclared(declaredKind(open.kind));
  const asking = state === undefined ? "" : ` AND NOT EXISTS (SELECT 1 FROM record ${asked} WHERE ${asked}.type = ${bind(open.kind)}::text AND ${asked}.fields->>${bind(open.field)}::text = ${row}.id AND ${stateSql(asked, state, bind)} = ${bind(open.value)}::text)`;
  return `(NOT ${parkedSql(row, closing, bind)} AND EXISTS (SELECT 1 ${members}) AND NOT EXISTS (SELECT 1 ${members} AND NOT ${closedSql(closing.members.kind, member, bind, [...within, kind])})${asking})`;
}

function closingSql(bind: Bind): { readonly closed: string[]; readonly marks: string[] } {
  const closed: string[] = [];
  const marks: string[] = [];
  for (const { kind, reading } of readingKinds()) {
    const closing = reading?.closes;
    if (closing === undefined) continue;
    const type = `type = ${bind(kind)}::text`;
    const is = `(${type} AND ${closedSql(kind, "record", bind)})`;
    const says = `${bind(closing.says)}::text`;
    const path = (dotted: string): string => `${bind(dotted.split("."))}::text[]`;
    closed.push(is);
    if (closing.by === "members") {
      marks.push(`WHEN ${is} THEN concat_ws(' ', ${says}, (SELECT max(member0.fields #>> ${path(closing.date)}) ${membersSql("record", "member0", closing, bind)}))`);
      marks.push(`WHEN ${type} THEN CASE WHEN ${parkedSql("record", closing, bind)} THEN 'parked ' ELSE 'active ' END || ${day("updated_at")}`);
    } else if (closing.by === "settled") {
      marks.push(`WHEN ${is} THEN concat_ws(' ', ${[says, ...closing.mark.map((field) => `record.fields #>> ${path(field)}`)].join(", ")})`);
    } else {
      marks.push(`WHEN ${is} THEN ${says} || ' ' || (SELECT ${day("min(other0.created_at)")} ${replacersSql("record", "other0", closing, bind)})`);
    }
  }
  return { closed, marks };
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
    const values: unknown[] = [];
    const status = statusSql(binding(values));
    const [byStatus, byArc] = await Promise.all([
      this.#pool.query<{ type: string; status: string | null; count: string }>(
        `SELECT type, ${status} AS status, count(*) AS count FROM record WHERE type <> 'health' GROUP BY 1, 2 ORDER BY 1, 3 DESC, 2`,
        values,
      ),
      this.#openByOwner(),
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
      openByArc: byArc.map((row) => ({ arc: row.arc, title: row.title, open: Number(row.open) })),
    };
  }

  async #openByOwner(): Promise<{ arc: string; title: string | null; open: string }[]> {
    const closing = readingKinds().map(({ reading }) => reading?.closes).find((one): one is Members => one?.by === "members");
    if (closing === undefined) return [];
    const values: unknown[] = [];
    const bind = binding(values);
    const owner = `i.fields->>${bind(closing.members.field)}::text`;
    const { rows } = await this.#pool.query<{ arc: string; title: string | null; open: string }>(
      `SELECT ${owner} AS arc, a.fields->>'title' AS title, count(*) AS open
         FROM record i LEFT JOIN record a ON a.id = ${owner}
        WHERE i.type = ${bind(closing.members.kind)}::text AND NOT ${closedSql(closing.members.kind, "i", bind)}
        GROUP BY 1, 2 ORDER BY 3 DESC, 1 LIMIT ${ANSWER_ROWS}`,
      values,
    );
    return rows;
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
    return this.#hits(`${TITLE} ~* ALL($1::text[])`, [patterns(words)], options.history === true);
  }

  async decisionNumbered(number: number): Promise<TitleHit | null> {
    if (!Number.isSafeInteger(number) || number < 1) return null;
    const rows = await this.#hits("type = 'decision' AND fields->'number' = to_jsonb($1::bigint)", [number], true);
    return rows[0] ?? null;
  }

  async #hits(where: string, given: unknown[], history: boolean): Promise<TitleHit[]> {
    const values = [...given];
    const bind = binding(values);
    const kept = `${bind(handedNoteKinds().filter(({ note }) => note.history === true).map(({ kind }) => kind))}::text[]`;
    const { closed, marks } = closingSql(bind);
    const named = (field: "supersedes" | "partly"): string =>
      `EXISTS (SELECT 1 FROM record other WHERE other.type = 'decision' AND other.fields->>'status' = 'accepted' AND ${
        field === "supersedes"
          ? "other.fields->'supersedes' ? record.id"
          : "(other.fields->'narrows' ? record.id OR other.fields->'supersedesClauses' @> jsonb_build_array(jsonb_build_object('decision', record.id)))"
      })`;
    const { rows } = await this.#pool.query<TitleHit>(
      `SELECT id, type, title, mark FROM (
         SELECT id, type, ${TITLE} AS title, updated_at,
                CASE
                  WHEN ${[`type = ANY(${kept})`, "type = 'research'", ...closed, `(type = 'decision' AND ${named("supersedes")})`].join(" OR ")} THEN 2
                  WHEN type = 'decision' AND ${named("partly")} THEN 1
                  ELSE 0
                END AS rank,
                CASE
                  ${marks.join("\n                  ")}
                  WHEN type = 'research' THEN ${day("created_at")}
                  WHEN type = 'decision' AND ${named("supersedes")} THEN 'superseded ' || ${day("updated_at")}
                  WHEN type = 'decision' AND ${named("partly")} THEN 'narrowed ' || ${day("updated_at")}
                  ELSE coalesce(${statusSql(bind)} || ' ', '') || ${day("updated_at")}
                END AS mark
           FROM record
          WHERE type <> 'health' AND ${where}
       ) found
       WHERE ${bind(history)}::boolean OR rank < 2
       ORDER BY rank, updated_at DESC, id
       LIMIT ${ANSWER_ROWS}`,
      values,
    );
    return rows;
  }
}
