import { basename } from "node:path";

import type { Storytree } from "@storytree/library";
import { isTestCode } from "@storytree/session-management";

import type { Slice } from "../checks/checks.js";
import { noWeakeningClaim } from "./confirmed.js";
import { HIT_COLUMNS, hitRow, type HitRecord } from "./hit-rows.js";

export const LEDGER_DATABASE = "storytree-quality";

type Pool = Awaited<ReturnType<Storytree["ownDatabase"]>>;

const SCHEMA: readonly string[] = [
  `DO $$ BEGIN
    IF to_regclass('quality_runs') IS NOT NULL AND to_regclass('quality_hits') IS NOT NULL THEN
      LOCK TABLE quality_runs, quality_hits IN ACCESS EXCLUSIVE MODE;
    END IF;
  END $$`,
  `CREATE TABLE IF NOT EXISTS quality_runs (
    project  text NOT NULL,
    review   text NOT NULL,
    check_id text NOT NULL,
    package  text NOT NULL,
    at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project, review, check_id, package)
  )`,
  `CREATE TABLE IF NOT EXISTS quality_hits (
    id          bigserial PRIMARY KEY,
    project     text NOT NULL,
    review      text NOT NULL,
    check_id    text NOT NULL,
    package     text NOT NULL,
    file        text NOT NULL,
    line        integer NOT NULL,
    at          timestamptz NOT NULL DEFAULT now(),
    answer      text CHECK (answer IN ('fixed', 'rejected')),
    reason      text,
    answered_at timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS quality_hits_project_idx ON quality_hits (project, check_id, package)`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS change text`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS found text`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS accepted boolean NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS quality_briefs (
    project   text NOT NULL,
    change    text NOT NULL,
    iteration integer NOT NULL,
    brief     jsonb NOT NULL,
    at        timestamptz NOT NULL DEFAULT now(),
    taken     jsonb,
    taken_at  timestamptz,
    PRIMARY KEY (project, change, iteration)
  )`,
  `ALTER TABLE quality_runs ADD COLUMN IF NOT EXISTS found_by text NOT NULL DEFAULT 'reviewer' CHECK (found_by IN ('reviewer', 'graduated'))`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS found_by text NOT NULL DEFAULT 'reviewer' CHECK (found_by IN ('reviewer', 'graduated'))`,
  `ALTER TABLE quality_runs DROP CONSTRAINT IF EXISTS quality_runs_pkey`,
  `CREATE UNIQUE INDEX IF NOT EXISTS quality_runs_key ON quality_runs (project, review, check_id, package, found_by)`,
  `ALTER TABLE quality_runs DROP CONSTRAINT IF EXISTS quality_runs_found_by_check`,
  `ALTER TABLE quality_runs ADD CONSTRAINT quality_runs_found_by_check CHECK (found_by IN ('reviewer', 'graduated', 'mutation'))`,
  `ALTER TABLE quality_hits DROP CONSTRAINT IF EXISTS quality_hits_found_by_check`,
  `ALTER TABLE quality_hits ADD CONSTRAINT quality_hits_found_by_check CHECK (found_by IN ('reviewer', 'graduated', 'mutation'))`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS source text`,
  `CREATE TABLE IF NOT EXISTS quality_arid (
    project text NOT NULL,
    file    text NOT NULL,
    source  text NOT NULL,
    hit     bigint NOT NULL,
    reason  text NOT NULL,
    at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project, file, source)
  )`,
  `CREATE TABLE IF NOT EXISTS quality_mutations (
    project   text NOT NULL,
    change    text NOT NULL,
    iteration integer NOT NULL,
    report    jsonb NOT NULL,
    recorded  boolean NOT NULL DEFAULT false,
    at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project, change, iteration)
  )`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS part text`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS reading jsonb`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS read_at timestamptz`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS on_main jsonb`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS granted jsonb`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS panel jsonb`,
  `ALTER TABLE quality_runs DROP CONSTRAINT IF EXISTS quality_runs_found_by_check, ADD CONSTRAINT quality_runs_found_by_check CHECK (found_by IN ('reviewer', 'graduated', 'mutation', 'weakening'))`,
  `ALTER TABLE quality_hits DROP CONSTRAINT IF EXISTS quality_hits_found_by_check, ADD CONSTRAINT quality_hits_found_by_check CHECK (found_by IN ('reviewer', 'graduated', 'mutation', 'weakening'))`,
  `ALTER TABLE quality_runs ADD COLUMN IF NOT EXISTS drill boolean NOT NULL DEFAULT false`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS drill boolean NOT NULL DEFAULT false`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS drill boolean NOT NULL DEFAULT false`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS slice text NOT NULL DEFAULT 'whole' CHECK (slice IN ('code', 'test', 'whole'))`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS agent text CHECK (agent IN ('builder', 'test-writer'))`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS slice text NOT NULL DEFAULT 'whole' CHECK (slice IN ('code', 'test', 'whole'))`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS size integer`,
  `ALTER TABLE quality_briefs ADD COLUMN IF NOT EXISTS digest text`,
  `CREATE TABLE IF NOT EXISTS quality_kills (
    id      bigserial PRIMARY KEY,
    project text NOT NULL,
    hit     bigint NOT NULL,
    change  text NOT NULL,
    test    text NOT NULL,
    red     boolean NOT NULL,
    failing jsonb NOT NULL,
    file    text NOT NULL,
    line    integer NOT NULL,
    what    text NOT NULL,
    at      timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS claim text`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS accepted_why text`,
  `ALTER TABLE quality_hits DROP CONSTRAINT IF EXISTS quality_hits_slice_check, ADD CONSTRAINT quality_hits_slice_check CHECK (slice IN ('code', 'test', 'plan', 'whole'))`,
  `ALTER TABLE quality_hits DROP CONSTRAINT IF EXISTS quality_hits_agent_check, ADD CONSTRAINT quality_hits_agent_check CHECK (agent IN ('builder', 'test-writer', 'planner'))`,
  `ALTER TABLE quality_briefs DROP CONSTRAINT IF EXISTS quality_briefs_slice_check, ADD CONSTRAINT quality_briefs_slice_check CHECK (slice IN ('code', 'test', 'plan', 'whole'))`,
  `ALTER TABLE quality_kills ALTER COLUMN hit DROP NOT NULL`,
  `ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS graduated_part text`,
  `ALTER TABLE quality_kills ADD COLUMN IF NOT EXISTS messages jsonb NOT NULL DEFAULT '{}'`,
];

const DRILL = "drill:";

export function drillChange(increment: string, checkout?: string): string {
  return checkout === undefined ? `${DRILL}${increment}` : `${DRILL}${increment}@${basename(checkout).replace(/[^A-Za-z0-9._-]/g, "-")}`;
}

export function isDrill(change: string): boolean {
  return change.startsWith(DRILL);
}

const APART = "apart:";

export function apartChange(change: string): string {
  return `${APART}${change}`;
}

export function ownChange(filed: string): string {
  return filed.startsWith(APART) ? filed.slice(APART.length) : filed;
}

const SLICED = /\/(code|test|plan)$/;

export function sliceChange(change: string, slice: Slice): string {
  return `${unsliced(change)}/${slice}`;
}

export function sliceOf(change: string): Slice | undefined {
  return SLICED.exec(change)?.[1] as Slice | undefined;
}

export function unsliced(change: string): string {
  return change.replace(SLICED, "");
}

export function incrementOf(change: string): string {
  const whole = unsliced(change);
  if (!isDrill(whole)) return whole;
  const drilled = whole.slice(DRILL.length);
  const lastLine = drilled.split(/[\n\r\u2028\u2029]/).at(-1)!;
  const at = lastLine.indexOf("@");
  return at === -1 ? drilled : drilled.slice(0, at - lastLine.length);
}

export type Agent = "builder" | "test-writer" | "planner";

function agentOf(slice: Slice | undefined, file?: string): Agent | undefined {
  if (slice === undefined) return undefined;
  if (slice === "plan") return "planner";
  return file !== undefined && isTestCode(file) ? "test-writer" : slice === "code" ? "builder" : "test-writer";
}

export interface Of {
  readonly drill?: boolean | undefined;
}

export type FoundBy = "reviewer" | "graduated" | "mutation" | "weakening";

export interface Hit {
  readonly package: string;
  readonly file: string;
  readonly line: number;
  readonly found?: string;
  readonly source?: string;
  readonly part?: string;
  readonly graduatedPart?: string | undefined;
  readonly to?: Agent;
}

export interface Review {
  readonly project: string;
  readonly review: string;
  readonly change?: string;
  readonly drill?: boolean;
  readonly packages: readonly string[];
  readonly ran: readonly { readonly check: string; readonly hits: readonly Hit[]; readonly foundBy?: FoundBy }[];
}

export type Answer = { readonly answer: "fixed" } | { readonly answer: "rejected"; readonly reason: string; readonly noWeakening?: true };

export interface RunRow {
  readonly project: string;
  readonly review: string;
  readonly check: string;
  readonly package: string;
  readonly at: string;
  readonly foundBy: FoundBy;
  readonly drill?: true;
}

export interface HitRow extends Hit {
  readonly id: number;
  readonly project: string;
  readonly review: string;
  readonly check: string;
  readonly change?: string;
  readonly at: string;
  readonly answer: "fixed" | "rejected" | "unanswered";
  readonly reason?: string;
  readonly accepted: boolean;
  readonly acceptedWhy?: string;
  readonly claim?: "no-weakening";
  readonly foundBy: FoundBy;
  readonly drill?: true;
  readonly slice?: Slice | "whole";
  readonly agent?: Agent;
}

export interface Load {
  readonly slice: Slice | "whole";
  readonly reviews: number;
  readonly meanBriefSize: number;
  readonly hits: number;
  readonly meanMinutes: number;
}

export interface Count {
  readonly check: string;
  readonly package: string;
  readonly reviews: number;
  readonly hits: number;
  readonly fixed: number;
  readonly rejected: number;
  readonly unanswered: number;
  readonly graduated: number;
}

export const DRIVE_VERDICTS = ["passed", "failed", "inconclusive"] as const;
export const HIT_ANSWERS = ["fixed", "rejected", "unanswered"] as const;

export interface ListFilter extends Of {
  readonly since?: string | undefined;
  readonly verdict?: string | undefined;
  readonly check?: string | undefined;
}

export interface DriveRow {
  readonly change: string;
  readonly iteration: number;
  readonly guardrail: string;
  readonly verdict: string;
  readonly why?: string;
  readonly at: string;
}

export interface Listed {
  readonly hits: HitRow[];
  readonly drives: DriveRow[];
}

export interface Ledger {
  record(review: Review): Promise<{ hits: HitRow[] }>;
  answer(project: string, id: number, answer: Answer): Promise<void>;
  rows(project: string, of?: Of): Promise<{ runs: RunRow[]; hits: HitRow[] }>;
  reading(project: string, of?: Of): Promise<Count[]>;
  listed(project: string, filter: ListFilter): Promise<Listed>;
  load(project: string, filter?: { readonly since?: string | undefined }): Promise<Load[]>;
}

export async function openLedger(server: Pick<Storytree, "ownDatabase">): Promise<Ledger> {
  return new PgLedger(await ledgerDatabase(server));
}

export function ledgerDatabase(server: Pick<Storytree, "ownDatabase">): Promise<Pool> {
  return server.ownDatabase(LEDGER_DATABASE, { tables: SCHEMA, declaredIn: [import.meta.url] });
}

const connectTo = (pool: Pool) => pool.connect();

export type LedgerClient = Awaited<ReturnType<typeof connectTo>>;

export async function inTransaction<T>(pool: Pool, body: (client: LedgerClient) => Promise<T>): Promise<T> {
  const client = await connectTo(pool);
  let broken = false;
  try {
    await client.query("BEGIN");
    const result = await body(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    broken = true;
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release(broken);
  }
}

export async function forgetProjectQuality(server: Storytree, project: string): Promise<void> {
  assertName("project", project);
  await inTransaction(await ledgerDatabase(server), async (client) => {
    for (const table of ["quality_runs", "quality_hits", "quality_arid", "quality_mutations", "quality_kills"]) await client.query(`DELETE FROM ${table} WHERE project = $1`, [project]);
  });
}

export async function writeReview(client: LedgerClient, review: Review): Promise<HitRow[]> {
  assertName("project", review.project);
  assertName("review", review.review);
  if (review.packages.length === 0) throw new Error("A review names at least one package the change touches.");
  for (const name of review.packages) assertName("package", name);
  for (const { check, hits } of review.ran) {
    assertName("check", check);
    for (const hit of hits) {
      if (!review.packages.includes(hit.package)) throw new Error(`Check ${check} hit ${hit.file} in package "${hit.package}", which the review does not name among the packages the change touches.`);
      assertName("file", hit.file);
      if (!Number.isInteger(hit.line) || hit.line < 1) throw new Error(`A hit's line is a whole number from 1, not ${hit.line}.`);
    }
  }
  const hits: HitRow[] = [];
  const drill = review.drill ?? (review.change !== undefined && isDrill(review.change));
  const slice = review.change === undefined ? undefined : sliceOf(review.change);
  for (const { check, hits: found, foundBy = "reviewer" } of review.ran) {
    for (const name of review.packages) {
      await client.query("INSERT INTO quality_runs (project, review, check_id, package, found_by, drill) VALUES ($1, $2, $3, $4, $5, $6)", [review.project, review.review, check, name, foundBy, drill]);
    }
    for (const hit of found) {
      const { rows } = await client.query<HitRecord>(
        `INSERT INTO quality_hits (project, review, check_id, package, file, line, change, found, found_by, source, part, drill, slice, agent, graduated_part) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING ${HIT_COLUMNS}`,
        [review.project, review.review, check, hit.package, hit.file, hit.line, review.change ?? null, hit.found ?? null, foundBy, hit.source ?? null, hit.part ?? null, drill, slice ?? "whole", hit.to ?? agentOf(slice, hit.file) ?? null, hit.graduatedPart ?? null],
      );
      hits.push(hitRow(rows[0]!));
    }
  }
  return hits;
}

class PgLedger implements Ledger {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async record(review: Review): Promise<{ hits: HitRow[] }> {
    return { hits: await inTransaction(this.#pool, (client) => writeReview(client, review)) };
  }

  async answer(project: string, id: number, answer: Answer): Promise<void> {
    const reason = answer.answer === "rejected" ? answer.reason.trim() : null;
    if (answer.answer === "rejected" && reason === "") throw new Error("A rejected hit needs its reason.");
    await inTransaction(this.#pool, async (client) => {
      const { said, claim } = await noWeakeningClaim(client, project, id, answer, reason);
      const { rows } = await client.query<{ file: string; source: string | null; found_by: FoundBy }>(
        `UPDATE quality_hits SET answer = $3, reason = $4, answered_at = now(), accepted = ($3 = 'rejected' AND found_by = 'mutation'), claim = $5
          WHERE project = $1 AND id = $2 RETURNING file, source, found_by`,
        [project, id, answer.answer, said, claim],
      );
      const hit = rows[0];
      if (hit === undefined) throw new Error(`The ledger holds no hit ${id} in project "${project}".`);
      if (answer.answer === "rejected" && hit.found_by === "mutation" && hit.source !== null) {
        await client.query(
          `INSERT INTO quality_arid (project, file, source, hit, reason) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (project, file, source) DO UPDATE SET hit = EXCLUDED.hit, reason = EXCLUDED.reason, at = now()`,
          [project, hit.file, hit.source, id, said],
        );
      }
    });
  }

  async rows(project: string, of: Of = {}): Promise<{ runs: RunRow[]; hits: HitRow[] }> {
    const drill = of.drill === true;
    const runs = await this.#pool.query<{ project: string; review: string; check_id: string; package: string; at: Date; found_by: FoundBy }>(
      "SELECT project, review, check_id, package, at, found_by FROM quality_runs WHERE project = $1 AND drill = $2 ORDER BY at, review, check_id, package, found_by DESC",
      [project, drill],
    );
    const hits = await this.#pool.query<HitRecord>(`SELECT ${HIT_COLUMNS} FROM quality_hits WHERE project = $1 AND drill = $2 ORDER BY id`, [project, drill]);
    return {
      runs: runs.rows.map((row) => ({ project: row.project, review: row.review, check: row.check_id, package: row.package, at: row.at.toISOString(), foundBy: row.found_by, ...(drill ? { drill: true as const } : {}) })),
      hits: hits.rows.map(hitRow),
    };
  }

  async reading(project: string, of: Of = {}): Promise<Count[]> {
    const { rows } = await this.#pool.query<{ check_id: string; package: string; reviews: number; hits: number; fixed: number; rejected: number; unanswered: number; graduated: number }>(
      `SELECT r.check_id, r.package, r.reviews,
              coalesce(h.hits, 0)::int AS hits, coalesce(h.fixed, 0)::int AS fixed,
              coalesce(h.rejected, 0)::int AS rejected, coalesce(h.unanswered, 0)::int AS unanswered,
              coalesce(h.graduated, 0)::int AS graduated
         FROM (SELECT check_id, package, count(DISTINCT review)::int AS reviews FROM quality_runs WHERE project = $1 AND drill = $2 GROUP BY check_id, package) r
         LEFT JOIN (SELECT check_id, package, count(*) AS hits,
                           count(*) FILTER (WHERE answer = 'fixed') AS fixed,
                           count(*) FILTER (WHERE answer = 'rejected') AS rejected,
                           count(*) FILTER (WHERE answer IS NULL) AS unanswered,
                           count(*) FILTER (WHERE found_by = 'graduated' OR graduated_part IS NOT NULL) AS graduated
                      FROM quality_hits WHERE project = $1 AND drill = $2 GROUP BY check_id, package) h
           ON h.check_id = r.check_id AND h.package = r.package
        ORDER BY r.check_id, r.package`,
      [project, of.drill === true],
    );
    return rows.map((row) => ({ check: row.check_id, package: row.package, reviews: row.reviews, hits: row.hits, fixed: row.fixed, rejected: row.rejected, unanswered: row.unanswered, graduated: row.graduated }));
  }

  async listed(project: string, filter: ListFilter): Promise<Listed> {
    const { since, verdict, check } = checkedFilter(filter);
    const drill = filter.drill === true;
    const hitVerdict = (DRIVE_VERDICTS as readonly (string | null)[]).includes(verdict) ? undefined : verdict;
    const driveVerdict = (HIT_ANSWERS as readonly (string | null)[]).includes(verdict) ? undefined : verdict;
    const hits = hitVerdict === undefined ? [] : (await this.#pool.query<HitRecord>(
      `SELECT ${HIT_COLUMNS} FROM quality_hits
        WHERE project = $1 AND drill = $5 AND ($2::timestamptz IS NULL OR at >= $2) AND ($3::text IS NULL OR coalesce(answer, 'unanswered') = $3) AND ($4::text IS NULL OR check_id = $4)
        ORDER BY at, id`,
      [project, since, hitVerdict, check, drill],
    )).rows.map(hitRow);
    const drives = driveVerdict === undefined ? [] : (await this.#pool.query<{ change: string; iteration: number; recorded: Date; guardrail: string; verdict: string; why: string | null }>(
      `SELECT b.change, b.iteration, r.recorded, d->>'guardrail' AS guardrail, d->>'verdict' AS verdict, d->>'why' AS why
         FROM quality_briefs b, jsonb_array_elements((b.reading->'verdicts') || coalesce(b.reading->'earlier', '[]')) WITH ORDINALITY AS v(d, n),
              LATERAL (SELECT coalesce((d->>'at')::timestamptz, b.read_at) AS recorded) r
        WHERE b.project = $1 AND b.drill = $5 AND b.reading IS NOT NULL AND d->>'verdict' IS NOT NULL AND ($2::timestamptz IS NULL OR r.recorded >= $2)
          AND ($3::text IS NULL OR d->>'verdict' = $3) AND ($4::text IS NULL OR d->>'guardrail' = $4)
        ORDER BY r.recorded, b.change, b.iteration, v.n`,
      [project, since, driveVerdict, check, drill],
    )).rows.map((row) => ({ change: row.change, iteration: row.iteration, guardrail: row.guardrail, verdict: row.verdict, ...(row.why === null ? {} : { why: row.why }), at: row.recorded.toISOString() }));
    return { hits, drives };
  }

  async load(project: string, filter: { readonly since?: string | undefined } = {}): Promise<Load[]> {
    const { since } = checkedFilter({ since: filter.since });
    const { rows } = await this.#pool.query<Load>(
      `SELECT b.slice, count(*)::int AS reviews, coalesce(avg(b.size), 0)::float8 AS "meanBriefSize",
              coalesce(sum(h.hits), 0)::int AS hits, coalesce(avg(extract(epoch FROM b.taken_at - b.at) / 60), 0)::float8 AS "meanMinutes"
         FROM quality_briefs b
         LEFT JOIN (SELECT review, count(*) AS hits FROM quality_hits WHERE project = $1 AND NOT drill GROUP BY review) h ON h.review = b.change || '#' || b.iteration
        WHERE b.project = $1 AND NOT b.drill AND b.taken_at IS NOT NULL AND ($2::timestamptz IS NULL OR b.taken_at >= $2)
        GROUP BY b.slice ORDER BY b.slice`,
      [project, since],
    );
    return rows;
  }
}

export function loadText(load: readonly Load[], since?: string): string {
  const over = `reviews taken${since === undefined || since === "" ? "" : ` since ${since}`}`;
  if (load.length === 0) return `The QA ledger holds no ${over} in this project.`;
  return [
    `QA load per slice, over the ${over}: reviews, their briefs' mean size, the hits they made, and the mean minutes from brief to take:`,
    ...load.map(({ slice, reviews, meanBriefSize, hits, meanMinutes }) => `  ${slice === "whole" ? "whole" : `${slice} slice`}  ${reviews} review${reviews === 1 ? "" : "s"}, briefs ${Math.round(meanBriefSize)} characters on average, ${hits} hit${hits === 1 ? "" : "s"}, ${Math.round(meanMinutes * 10) / 10} minutes on average`),
  ].join("\n");
}

export function listedText(filter: ListFilter, listed: Listed): string {
  const by = [filter.drill === true ? "drills only" : "", filter.since ? `since ${filter.since}` : "", filter.verdict ? `verdict ${filter.verdict}` : "", filter.check ? `check ${filter.check}` : ""].filter((one) => one !== "");
  const tally = (values: readonly string[], of: readonly string[]) => values.map((value) => `${of.filter((one) => one === value).length} ${value}`).join(", ");
  return [
    `QA ledger${by.length === 0 ? "" : `, ${by.join(", ")}`}:`,
    `Hits: ${listed.hits.length} (${tally(HIT_ANSWERS, listed.hits.map(({ answer }) => answer))})`,
    ...listed.hits.map((hit) => `  ${hit.at.slice(0, 10)}  #${hit.id}  ${hit.check}  ${hit.foundBy}  ${hit.change ?? "no change"}  ${sliceLabel(hit)}  ${hit.file}:${hit.line}  ${hit.answer}${hit.reason === undefined ? "" : `: ${hit.reason}`}`),
    `Drive readings: ${listed.drives.length} (${tally(DRIVE_VERDICTS, listed.drives.map(({ verdict }) => verdict))})`,
    ...listed.drives.map((drive) => `  ${drive.at.slice(0, 10)}  ${drive.guardrail}  ${drive.verdict}  ${drive.change} review ${drive.iteration}${drive.why === undefined ? "" : `: ${drive.why}`}`),
  ].join("\n");
}

export function sliceLabel(hit: Pick<HitRow, "slice" | "agent">): string {
  return hit.slice === undefined || hit.slice === "whole" ? "whole" : `${hit.slice} slice, ${hit.agent ?? agentOf(hit.slice)}`;
}

function checkedFilter(filter: ListFilter): { since: string | null; verdict: string | null; check: string | null } {
  const since = filter.since === undefined || filter.since === "" ? null : filter.since;
  if (since !== null && !Number.isFinite(Date.parse(since))) throw new Error(`since is a date, as 2026-11-01, not "${since}".`);
  const verdict = filter.verdict === undefined || filter.verdict === "" ? null : filter.verdict;
  if (verdict !== null && ![...DRIVE_VERDICTS, ...HIT_ANSWERS].includes(verdict as never)) {
    throw new Error(`verdict is a drive's (${DRIVE_VERDICTS.join(", ")}) or a hit's answer (${HIT_ANSWERS.join(", ")}), not "${verdict}".`);
  }
  return { since: since === null ? null : new Date(since).toISOString(), verdict, check: filter.check === undefined || filter.check === "" ? null : filter.check };
}

export function ledgerText(reading: readonly Count[], of: Of = {}): string {
  const drills = of.drill === true;
  if (reading.length === 0) return `The QA ledger holds no ${drills ? "drill " : ""}review in this project.`;
  return [
    `QA ledger${drills ? ", drills only" : ""}: per check and package, reviews that ran it, and its hits (fixed, rejected, unanswered):`,
    ...reading.map((count) => `  ${count.check}  ${count.package}  ran ${count.reviews}, ${count.hits === 0 ? "no hits" : `${count.hits} hit${count.hits === 1 ? "" : "s"} (${count.fixed} fixed, ${count.rejected} rejected, ${count.unanswered} unanswered)${count.graduated === 0 ? "" : `, ${count.graduated} found by Guardrails`}`}`),
  ].join("\n");
}

export function assertName(what: string, value: string): void {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`A review's ${what} is named, not empty.`);
}
