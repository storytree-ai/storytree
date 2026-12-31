import { createHash } from "node:crypto";

import type { Storytree } from "@storytree/library";

import type { PageErrorKind } from "./page-errors.js";

export const MAIN_ERRORS_DATABASE = "storytree-app-errors";

const SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS main_errors (
    key      text PRIMARY KEY,
    kind     text NOT NULL CHECK (kind IN ('uncaught-exception', 'unhandled-rejection')),
    build    text NOT NULL,
    stack    text NOT NULL,
    count    integer NOT NULL,
    first_at timestamptz NOT NULL,
    last_at  timestamptz NOT NULL
  )`,
  "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS submitted_at timestamptz",
  "ALTER TABLE main_errors DROP CONSTRAINT IF EXISTS main_errors_kind_check",
  "ALTER TABLE main_errors ADD CONSTRAINT main_errors_kind_check CHECK (kind IN ('uncaught-exception', 'unhandled-rejection', 'restarts-stopped'))",
  "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS source text",
  "ALTER TABLE main_errors DROP CONSTRAINT IF EXISTS main_errors_kind_check, ADD CONSTRAINT main_errors_kind_check CHECK (kind IN ('uncaught-exception', 'unhandled-rejection', 'restarts-stopped', 'page-error', 'renderer-gone'))",
];

const MAIN_PROCESS_KINDS = ["uncaught-exception", "unhandled-rejection", "restarts-stopped"] as const;

export type MainErrorKind = (typeof MAIN_PROCESS_KINDS)[number];

type AppErrorKind = MainErrorKind | PageErrorKind;

interface Held {
  readonly key: string;
  readonly kind: AppErrorKind;
  readonly build: string;
  readonly stack: string;
  readonly source: string | undefined;
  count: number;
  readonly firstAt: Date;
  lastAt: Date;
}

type Pool = Awaited<ReturnType<Storytree["ownDatabase"]>>;

export interface MainErrorRecords {
  record(kind: AppErrorKind, stack: string, source?: string): void;
  open(server: Pick<Storytree, "ownDatabase">): Promise<void>;
  settled(): Promise<void>;
  unsubmitted(): Promise<readonly UnsubmittedError[]>;
  markSubmitted(keys: readonly string[]): Promise<void>;
}

export interface UnsubmittedError {
  readonly key: string;
  readonly stack: string;
}

export function mainErrorRecords({ build, log, now = () => new Date(), hold = 50, database = MAIN_ERRORS_DATABASE }: {
  build: () => string;
  log: (line: string) => void;
  now?: () => Date;
  hold?: number;
  database?: string;
}): MainErrorRecords {
  const held = new Map<string, Held>();
  let pool: Pool | undefined;
  let writing: Promise<void> | undefined;

  const write = (): void => {
    if (pool === undefined || writing !== undefined || held.size === 0) return;
    const into = pool;
    const rows = [...held.values()];
    held.clear();
    writing = writeRows(into, rows)
      .catch((error: unknown) => log(`app errors not recorded in the library (${rows.length}): ${described(error)}`))
      .finally(() => { writing = undefined; write(); });
  };

  return {
    record(kind, stack, source) {
      const at = now();
      const running = build();
      const key = createHash("sha256").update([kind, running, stack, ...(source === undefined ? [] : [source])].join("\0")).digest("hex");
      const same = held.get(key);
      if (same !== undefined) {
        same.count += 1;
        same.lastAt = at;
      } else if (held.size < hold) {
        held.set(key, { key, kind, build: running, stack, source, count: 1, firstAt: at, lastAt: at });
      }
      write();
    },
    async open(server) {
      try {
        pool = await server.ownDatabase(database, { tables: SCHEMA, declaredIn: [import.meta.url] });
      } catch (error) {
        log(`app errors will not be recorded in the library: ${described(error)}`);
        return;
      }
      write();
    },
    async settled() {
      while (writing !== undefined) await writing;
    },
    async unsubmitted() {
      if (pool === undefined) return [];
      const { rows } = await pool.query<UnsubmittedError>("SELECT key, stack FROM main_errors WHERE submitted_at IS NULL AND kind = ANY($1) ORDER BY first_at", [MAIN_PROCESS_KINDS]);
      return rows;
    },
    async markSubmitted(keys) {
      if (pool === undefined || keys.length === 0) return;
      await pool.query("UPDATE main_errors SET submitted_at = $2 WHERE key = ANY($1) AND submitted_at IS NULL", [keys, now()]);
    },
  };
}

export interface ReportMessage {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly buttons: readonly ["Keep going", "It's been submitted"];
}

export function reportBox(
  show: (options: ReportMessage & { type: "warning"; buttons: string[]; defaultId: 0; cancelId: 0; noLink: true }) => Promise<{ response: number }>,
): (message: ReportMessage) => Promise<"keep-going" | "submitted"> {
  return async ({ title, message, detail, buttons }) => {
    const { response } = await show({ type: "warning", title, message, detail, buttons: [...buttons], defaultId: 0, cancelId: 0, noLink: true });
    return response === 1 ? "submitted" : "keep-going";
  };
}

export async function askToReportErrors(
  records: Pick<MainErrorRecords, "unsubmitted" | "markSubmitted">,
  { ask }: { ask: (message: ReportMessage) => Promise<"keep-going" | "submitted"> },
): Promise<void> {
  const errors = await records.unsubmitted();
  if (errors.length === 0) return;
  const lines = errors.map(error => `- ${error.stack.split("\n")[0]}`).join("\n");
  const choice = await ask({
    title: "storytree 0.3",
    message: errors.length === 1 ? "Something went wrong in storytree, and it has not been reported yet." : `${errors.length} things went wrong in storytree, and they have not been reported yet.`,
    detail: `Please ask your agent to submit a GitHub issue on github.com/storytree-ai/storytree, and we'll work on it. Once it has been submitted, say so here and this stops asking; until the next update, keep going with storytree as it is.\n\nWhat went wrong:\n${lines}`,
    buttons: ["Keep going", "It's been submitted"],
  });
  if (choice === "submitted") await records.markSubmitted(errors.map(error => error.key));
}

async function writeRows(pool: Pool, rows: readonly Held[]): Promise<void> {
  for (const row of rows) {
    await pool.query(
      `INSERT INTO main_errors (key, kind, build, stack, source, count, first_at, last_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (key) DO UPDATE SET count = main_errors.count + excluded.count, last_at = greatest(main_errors.last_at, excluded.last_at)`,
      [row.key, row.kind, row.build, row.stack, row.source, row.count, row.firstAt, row.lastAt],
    );
  }
}

function described(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
