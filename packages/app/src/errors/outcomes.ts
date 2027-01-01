import { createHash } from "node:crypto";

import type { openAppErrors } from "./table.js";

type Pool = Awaited<ReturnType<typeof openAppErrors>>;

export type ErrorOutcome = { readonly fix: string } | { readonly dismissed: string };

export interface AppError {
  readonly id: string;
  readonly kind: string;
  readonly message: string;
  readonly text: string;
  readonly source?: string;
  readonly builds: readonly string[];
  readonly count: number;
  readonly firstAt: string;
  readonly lastAt: string;
  readonly outcome?: ErrorOutcome & { readonly at: string };
}

interface Row {
  readonly key: string;
  readonly kind: string;
  readonly build: string;
  readonly stack: string;
  readonly source: string | null;
  readonly count: number;
  readonly first_at: Date;
  readonly last_at: Date;
  readonly outcome_fix: string | null;
  readonly outcome_dismissed: string | null;
  readonly outcome_at: Date | null;
  readonly waiting: boolean;
}

export async function listAppErrors(pool: Pool, { all }: { readonly all: boolean }): Promise<AppError[]> {
  return [...await grouped(pool)].filter(([, rows]) => all || rows.some((row) => row.waiting)).map(([id, rows]) => errorOf(id, rows));
}

export async function answerAppError(pool: Pool, id: string, outcome: ErrorOutcome): Promise<boolean> {
  const rows = (await grouped(pool)).get(id);
  if (rows === undefined) return false;
  await pool.query(
    "UPDATE main_errors SET outcome_fix = $2, outcome_dismissed = $3, outcome_at = now(), outcome_count = count WHERE key = ANY($1)",
    [rows.map((row) => row.key), "fix" in outcome ? outcome.fix : null, "dismissed" in outcome ? outcome.dismissed : null],
  );
  return true;
}

async function grouped(pool: Pool): Promise<Map<string, [Row, ...Row[]]>> {
  const { rows } = await pool.query<Row>(
    "SELECT key, kind, build, stack, source, count, first_at, last_at, outcome_fix, outcome_dismissed, outcome_at, waiting FROM main_errors ORDER BY last_at DESC, key",
  );
  const errors = new Map<string, [Row, ...Row[]]>();
  for (const row of rows) {
    const id = idOf(row);
    const same = errors.get(id);
    if (same === undefined) errors.set(id, [row]);
    else same.push(row);
  }
  return errors;
}

function idOf({ kind, stack, source }: Row): string {
  const unplaced = stack.replace(/^[ \t]+at .*$/gm, (frame) => frame.replace(/:\d+:\d+(?=[),]|$)/g, ""));
  return createHash("sha256").update(JSON.stringify([kind, unplaced, source?.replace(/:\d+$/, "") ?? null])).digest("hex").slice(0, 12);
}

function errorOf(id: string, rows: [Row, ...Row[]]): AppError {
  const [latest] = rows;
  const [answered] = rows
    .flatMap(({ outcome_at, outcome_fix, outcome_dismissed }) => (outcome_at === null ? [] : [{ at: outcome_at.toISOString(), ...(outcome_fix === null ? { dismissed: outcome_dismissed! } : { fix: outcome_fix }) }]))
    .sort((a, b) => b.at.localeCompare(a.at));
  return {
    id,
    kind: latest.kind,
    message: latest.stack.split("\n")[0]!,
    text: latest.stack,
    ...(latest.source === null ? {} : { source: latest.source }),
    builds: [...new Set(rows.map((row) => row.build))].sort(),
    count: rows.reduce((sum, row) => sum + row.count, 0),
    firstAt: new Date(Math.min(...rows.map((row) => row.first_at.getTime()))).toISOString(),
    lastAt: latest.last_at.toISOString(),
    ...(answered === undefined ? {} : { outcome: answered }),
  };
}
