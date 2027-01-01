import type { Storytree } from "@storytree/library";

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
  "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS outcome_fix text",
  "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS outcome_dismissed text",
  "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS outcome_at timestamptz",
  "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS outcome_count integer",
  "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS waiting boolean GENERATED ALWAYS AS (outcome_at IS NULL OR count > outcome_count) STORED",
];

export function openAppErrors(server: Pick<Storytree, "ownDatabase">, database = MAIN_ERRORS_DATABASE) {
  return server.ownDatabase(database, { tables: SCHEMA, declaredIn: [import.meta.url] });
}
