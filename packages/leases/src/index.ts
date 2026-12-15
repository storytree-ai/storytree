import type { Storytree } from "@storytree/library";
import { isUnreachable, LIBRARY_UNREACHABLE, sqlState } from "@storytree/library/connection-error";
import type pg from "pg";

export const LEASES_DATABASE = "storytree-leases";

const tables: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS lease_tickets (
    ticket   serial PRIMARY KEY,
    key      text NOT NULL,
    session  text,
    reason   text NOT NULL,
    machine  text NOT NULL,
    pid      integer NOT NULL,
    since    timestamptz NOT NULL DEFAULT now(),
    held_at  timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS lease_tickets_key ON lease_tickets (key, ticket)`,
  `ALTER TABLE lease_tickets ADD COLUMN IF NOT EXISTS place double precision, ADD COLUMN IF NOT EXISTS moved_by text, ADD COLUMN IF NOT EXISTS moved_reason text`,
  `CREATE TABLE IF NOT EXISTS lease_moves (
    id      serial PRIMARY KEY,
    key     text NOT NULL,
    ticket  integer NOT NULL,
    by      text NOT NULL,
    reason  text NOT NULL,
    at      timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS lease_history (
    ticket    integer NOT NULL,
    key       text NOT NULL,
    session   text,
    reason    text NOT NULL,
    machine   text NOT NULL,
    pid       integer NOT NULL,
    since     timestamptz NOT NULL,
    held_at   timestamptz,
    ended_at  timestamptz NOT NULL DEFAULT now(),
    ending    text NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS lease_history_key_ended ON lease_history (key, ended_at)`,
  `CREATE OR REPLACE FUNCTION lease_tickets_ended() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
  BEGIN
    INSERT INTO lease_history (ticket, key, session, reason, machine, pid, since, held_at, ending)
    VALUES (OLD.ticket, OLD.key, OLD.session, OLD.reason, OLD.machine, OLD.pid, OLD.since, OLD.held_at,
            COALESCE(NULLIF(current_setting('storytree.lease_ending', true), ''), 'released'));
    RETURN OLD;
  END
  $$`,
  `CREATE OR REPLACE TRIGGER lease_tickets_ended AFTER DELETE ON lease_tickets FOR EACH ROW EXECUTE FUNCTION lease_tickets_ended()`,
];

type Ending = "released" | "refused" | "abandoned" | "reaped" | "moved";

const markEnding = (client: pg.PoolClient, ending: Ending): Promise<unknown> => client.query("SELECT set_config('storytree.lease_ending', $1, true)", [ending]);

async function deleteAs(db: pg.Pool, ending: Ending, condition: string, params: unknown[]): Promise<number> {
  const { rowCount } = await db.query(`DELETE FROM lease_tickets WHERE ${condition} AND set_config('storytree.lease_ending', $${params.length + 1}, true) IS NOT NULL`, [...params, ending]);
  return rowCount ?? 0;
}

export class LeaseOutage extends Error {
  constructor(cause: unknown) {
    super(`${LIBRARY_UNREACHABLE}, so no lease can be granted: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "LeaseOutage";
  }
}

export interface LeaseHolder {
  readonly reason: string;
  readonly machine: string;
  readonly pid: number;
  readonly session?: string;
}

export interface Lease {
  readonly ticket: string;
  readonly inUse: number;
  release(): Promise<void>;
}

export interface TakeLeaseOptions {
  readonly db: pg.Pool;
  readonly key: string;
  readonly capacity: number | (() => number | Promise<number>);
  readonly outside?: () => number | Promise<number>;
  readonly holder: LeaseHolder;
  readonly alive?: (pid: number) => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollMs?: number;
  readonly onWait?: (inUse: number) => void;
  readonly policy?: "queue" | "refuse";
  readonly reap?: boolean;
}

export interface HoldLeaseOptions {
  readonly db: pg.Pool;
  readonly key: string;
  readonly holder: LeaseHolder & { readonly session: string };
  readonly live: (entry: QueueEntry) => boolean | Promise<boolean>;
}

export type HoldResult = { readonly ok: true; readonly held: QueueEntry } | { readonly ok: false; readonly holder: QueueEntry };

interface TicketRow {
  readonly ticket: number;
  readonly machine: string;
  readonly pid: number;
  readonly held_at: Date | null;
  readonly place: number | null;
}

const served = (row: Pick<TicketRow, "ticket" | "place">): number => row.place ?? row.ticket;
const serveOrder = (a: TicketRow, b: TicketRow): number => served(a) - served(b) || a.ticket - b.ticket;

export function leasesPool(server: Pick<Storytree, "ownDatabase">): Promise<pg.Pool> {
  return server.ownDatabase(LEASES_DATABASE, { tables, declaredIn: [import.meta.url] });
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const CUT_OFF = /terminating connection|Client has encountered a connection error and is not queryable/i;

function isOutage(error: unknown): boolean {
  if (isUnreachable(error)) return true;
  const state = sqlState(error);
  if (state === "57P01" || state === "57P02" || state === "57P03") return true;
  return error instanceof Error && CUT_OFF.test(error.message);
}

const ignore = (): void => undefined;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function releaseLease(db: pg.Pool, ticket: string | number): Promise<void>;
export function releaseLease(options: { readonly db: pg.Pool; readonly key: string; readonly session: string }): Promise<boolean>;
export async function releaseLease(
  first: pg.Pool | { readonly db: pg.Pool; readonly key: string; readonly session: string },
  ticket?: string | number,
): Promise<void | boolean> {
  if (!("db" in first)) {
    await deleteAs(first, "released", "ticket = $1", [ticket]);
    return;
  }
  return expireLease({ ...first, ending: "released" });
}

export async function expireLease({ db, key, session, ending }: { readonly db: pg.Pool; readonly key: string; readonly session: string; readonly ending: Ending }): Promise<boolean> {
  return (await deleteAs(db, ending, "key = $1 AND session = $2", [key, session])) === 1;
}

export async function moveLease({ db, key, from, to, by, reason }: { readonly db: pg.Pool; readonly key: string; readonly from: string; readonly to: LeaseHolder & { readonly session: string }; readonly by: string; readonly reason: string }): Promise<boolean> {
  const client = await db.connect().catch((error: unknown): never => {
    throw isOutage(error) ? new LeaseOutage(error) : error;
  });
  client.on("error", ignore);
  let failed = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    await markEnding(client, "moved");
    const { rowCount } = await client.query("DELETE FROM lease_tickets WHERE key = $1 AND session = $2", [key, from]);
    if (rowCount === 1) {
      const already = await client.query("UPDATE lease_tickets SET held_at = COALESCE(held_at, now()) WHERE key = $1 AND session = $2", [key, to.session]);
      if (already.rowCount === 0) {
        await client.query(
          "INSERT INTO lease_tickets (key, session, reason, machine, pid, held_at, moved_by, moved_reason) VALUES ($1, $2, $3, $4, $5, now(), $6, $7)",
          [key, to.session, to.reason, to.machine, to.pid, by, reason],
        );
      }
    }
    await client.query("COMMIT");
    return rowCount === 1;
  } catch (error) {
    failed = true;
    await client.query("ROLLBACK").catch(() => undefined);
    throw isOutage(error) ? new LeaseOutage(error) : error;
  } finally {
    client.off("error", ignore);
    client.release(failed);
  }
}

export function takeLease(options: TakeLeaseOptions & { readonly policy: "refuse" }): Promise<Lease | undefined>;
export function takeLease(options: TakeLeaseOptions): Promise<Lease>;
export async function takeLease(options: TakeLeaseOptions): Promise<Lease | undefined> {
  const { db, key, holder, capacity, outside = () => 0, alive = processAlive, sleep = pause, pollMs = 60_000, onWait, policy = "queue", reap = true } = options;
  let ticket: number | undefined;

  const look = async (): Promise<{ granted: boolean; inUse: number }> => {
    const client = await db.connect();
    client.on("error", ignore);
    let failed = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
      if (ticket === undefined) {
        const inserted = await client.query<{ ticket: number }>(
          "INSERT INTO lease_tickets (key, session, reason, machine, pid) VALUES ($1, $2, $3, $4, $5) RETURNING ticket",
          [key, holder.session ?? null, holder.reason, holder.machine, holder.pid],
        );
        ticket = inserted.rows[0]!.ticket;
      }
      const all = await client.query<TicketRow>("SELECT ticket, machine, pid, held_at, place FROM lease_tickets WHERE key = $1 ORDER BY ticket", [key]);
      const dead = reap ? all.rows.filter((row) => row.machine === holder.machine && row.ticket !== ticket && !alive(row.pid)).map((row) => row.ticket) : [];
      if (dead.length > 0) {
        await markEnding(client, "reaped");
        await client.query("DELETE FROM lease_tickets WHERE ticket = ANY($1)", [dead]);
      }
      const live = all.rows.filter((row) => !dead.includes(row.ticket));
      const held = live.filter((row) => row.held_at !== null).length;
      const mine = live.find((row) => row.ticket === ticket)!;
      const older = live.filter((row) => row.held_at === null && serveOrder(row, mine) < 0).length;
      const inUse = (await outside()) + held;
      const places = typeof capacity === "number" ? capacity : await capacity();
      const granted = inUse + older < places;
      if (granted) await client.query("UPDATE lease_tickets SET held_at = now() WHERE ticket = $1", [ticket]);
      else if (policy === "refuse") {
        await markEnding(client, "refused");
        await client.query("DELETE FROM lease_tickets WHERE ticket = $1", [ticket]);
      }
      await client.query("COMMIT");
      return { granted, inUse };
    } catch (error) {
      failed = true;
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.off("error", ignore);
      client.release(failed);
    }
  };

  const giveUp = async (error: unknown): Promise<never> => {
    if (ticket !== undefined) await deleteAs(db, "abandoned", "ticket = $1", [ticket]).catch(() => undefined);
    throw isOutage(error) ? new LeaseOutage(error) : error;
  };

  let waited = false;
  for (;;) {
    let seen: { granted: boolean; inUse: number };
    try {
      seen = await look();
    } catch (error) {
      return giveUp(error);
    }
    if (seen.granted) {
      const mine = ticket!;
      return {
        ticket: String(mine),
        inUse: seen.inUse,
        release: () => releaseLease(db, mine),
      };
    }
    if (!waited) {
      waited = true;
      onWait?.(seen.inUse);
    }
    if (policy === "refuse") return undefined;
    try {
      await sleep(pollMs);
    } catch (error) {
      await deleteAs(db, "abandoned", "ticket = $1", [ticket]).catch(() => undefined);
      throw error;
    }
  }
}

export async function holdLease({ db, key, holder, live }: HoldLeaseOptions): Promise<HoldResult> {
  const client = await db.connect().catch((error: unknown): never => {
    throw isOutage(error) ? new LeaseOutage(error) : error;
  });
  client.on("error", ignore);
  let failed = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    const all = await client.query<QueueRow>(
      "SELECT ticket, key, reason, machine, pid, session, since, held_at, place, moved_by, moved_reason FROM lease_tickets WHERE key = $1 ORDER BY ticket",
      [key],
    );
    const standing: QueueRow[] = [];
    const gone: number[] = [];
    for (const row of all.rows) {
      if (await live(entryOf(row))) standing.push(row);
      else gone.push(row.ticket);
    }
    if (gone.length > 0) {
      await markEnding(client, "reaped");
      await client.query("DELETE FROM lease_tickets WHERE ticket = ANY($1)", [gone]);
    }
    const mine = standing.find((row) => row.session === holder.session);
    let result: HoldResult;
    if (mine !== undefined) result = { ok: true, held: entryOf(mine) };
    else if (standing[0] !== undefined) result = { ok: false, holder: entryOf(standing[0]) };
    else {
      const inserted = await client.query<QueueRow>(
        `INSERT INTO lease_tickets (key, session, reason, machine, pid, held_at) VALUES ($1, $2, $3, $4, $5, now())
         RETURNING ticket, key, reason, machine, pid, session, since, held_at, place, moved_by, moved_reason`,
        [key, holder.session, holder.reason, holder.machine, holder.pid],
      );
      result = { ok: true, held: entryOf(inserted.rows[0]!) };
    }
    await client.query("COMMIT");
    return result;
  } catch (error) {
    failed = true;
    await client.query("ROLLBACK").catch(() => undefined);
    throw isOutage(error) ? new LeaseOutage(error) : error;
  } finally {
    client.off("error", ignore);
    client.release(failed);
  }
}

export class MoveRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoveRefused";
  }
}

export interface QueueEntry {
  readonly ticket: string;
  readonly key: string;
  readonly reason: string;
  readonly machine: string;
  readonly pid: number;
  readonly session?: string;
  readonly since: Date;
  readonly heldAt?: Date;
  readonly movedBy?: string;
  readonly movedReason?: string;
}

export interface Move {
  readonly ticket: string;
  readonly key: string;
  readonly by: string;
  readonly reason: string;
  readonly at: Date;
}

interface QueueRow {
  readonly ticket: number;
  readonly key: string;
  readonly reason: string;
  readonly machine: string;
  readonly pid: number;
  readonly session: string | null;
  readonly since: Date;
  readonly held_at: Date | null;
  readonly place: number | null;
  readonly moved_by: string | null;
  readonly moved_reason: string | null;
}

export async function queueOf(db: pg.Pool, key?: string): Promise<QueueEntry[]> {
  const { rows } = await db.query<QueueRow>(
    `SELECT ticket, key, reason, machine, pid, session, since, held_at, place, moved_by, moved_reason FROM lease_tickets
     WHERE ($1::text IS NULL OR key = $1) ORDER BY key, (held_at IS NULL), held_at, COALESCE(place, ticket), ticket`,
    [key ?? null],
  );
  return rows.map(entryOf);
}

function entryOf(row: QueueRow): QueueEntry {
  return {
    ticket: String(row.ticket),
    key: row.key,
    reason: row.reason,
    machine: row.machine,
    pid: row.pid,
    ...(row.session === null ? {} : { session: row.session }),
    since: row.since,
    ...(row.held_at === null ? {} : { heldAt: row.held_at }),
    ...(row.moved_by === null ? {} : { movedBy: row.moved_by }),
    ...(row.moved_reason === null ? {} : { movedReason: row.moved_reason }),
  };
}

export async function movesOf(db: pg.Pool, key: string): Promise<Move[]> {
  const { rows } = await db.query<{ ticket: number; key: string; by: string; reason: string; at: Date }>(
    "SELECT ticket, key, by, reason, at FROM lease_moves WHERE key = $1 ORDER BY id",
    [key],
  );
  return rows.map((row) => ({ ...row, ticket: String(row.ticket) }));
}

export async function moveToFront(options: { readonly db: pg.Pool; readonly ticket: string | number; readonly by: string; readonly reason: string }): Promise<QueueEntry[]> {
  const { db, by, reason } = options;
  const ticket = Number(options.ticket);
  if (reason.trim() === "") throw new MoveRefused("a move needs a reason: say why this ticket goes first");
  const gone = new MoveRefused(`ticket ${options.ticket} is no longer in the queue`);
  const found = Number.isInteger(ticket) ? await db.query<{ key: string }>("SELECT key FROM lease_tickets WHERE ticket = $1", [ticket]) : undefined;
  if (found === undefined || found.rows.length === 0) throw gone;
  const key = found.rows[0]!.key;
  const client = await db.connect();
  client.on("error", ignore);
  let failed = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    const all = await client.query<TicketRow>("SELECT ticket, machine, pid, held_at, place FROM lease_tickets WHERE key = $1", [key]);
    const mine = all.rows.find((row) => row.ticket === ticket);
    if (mine === undefined) throw gone;
    if (mine.held_at !== null) throw new MoveRefused(`ticket ${ticket} already holds a place, so there is nothing to move it ahead of`);
    const front = Math.min(...all.rows.filter((row) => row.held_at === null).map(served)) - 1;
    await client.query("UPDATE lease_tickets SET place = $2, moved_by = $3, moved_reason = $4 WHERE ticket = $1", [ticket, front, by, reason]);
    await client.query("INSERT INTO lease_moves (key, ticket, by, reason) VALUES ($1, $2, $3, $4)", [key, ticket, by, reason]);
    await client.query("COMMIT");
  } catch (error) {
    failed = !(error instanceof MoveRefused);
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.off("error", ignore);
    client.release(failed);
  }
  return queueOf(db, key);
}

export interface HistoryEntry {
  readonly ticket: string;
  readonly key: string;
  readonly reason: string;
  readonly machine: string;
  readonly pid: number;
  readonly session?: string;
  readonly since: Date;
  readonly heldAt?: Date;
  readonly endedAt: Date;
  readonly ending: Ending;
}

export async function historyOf(db: pg.Pool, key: string, since?: Date): Promise<HistoryEntry[]> {
  const { rows } = await db.query<Omit<QueueRow, "place" | "moved_by" | "moved_reason"> & { ended_at: Date; ending: Ending }>(
    `SELECT ticket, key, reason, machine, pid, session, since, held_at, ended_at, ending FROM lease_history
     WHERE key = $1 AND ($2::timestamptz IS NULL OR ended_at >= $2) ORDER BY ended_at, ticket`,
    [key, since ?? null],
  );
  return rows.map((row) => ({
    ticket: String(row.ticket),
    key: row.key,
    reason: row.reason,
    machine: row.machine,
    pid: row.pid,
    ...(row.session === null ? {} : { session: row.session }),
    since: row.since,
    ...(row.held_at === null ? {} : { heldAt: row.held_at }),
    endedAt: row.ended_at,
    ending: row.ending,
  }));
}
