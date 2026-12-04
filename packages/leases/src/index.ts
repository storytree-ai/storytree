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
];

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
}

interface TicketRow {
  readonly ticket: number;
  readonly machine: string;
  readonly pid: number;
  readonly held_at: Date | null;
}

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

export async function takeLease(options: TakeLeaseOptions): Promise<Lease> {
  const { db, key, holder, capacity, outside = () => 0, alive = processAlive, sleep = pause, pollMs = 60_000, onWait } = options;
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
      const all = await client.query<TicketRow>("SELECT ticket, machine, pid, held_at FROM lease_tickets WHERE key = $1 ORDER BY ticket", [key]);
      const dead = all.rows.filter((row) => row.machine === holder.machine && row.ticket !== ticket && !alive(row.pid)).map((row) => row.ticket);
      if (dead.length > 0) await client.query("DELETE FROM lease_tickets WHERE ticket = ANY($1)", [dead]);
      const live = all.rows.filter((row) => !dead.includes(row.ticket));
      const held = live.filter((row) => row.held_at !== null).length;
      const older = live.filter((row) => row.held_at === null && row.ticket < ticket!).length;
      const inUse = (await outside()) + held;
      const places = typeof capacity === "number" ? capacity : await capacity();
      const granted = inUse + older < places;
      if (granted) await client.query("UPDATE lease_tickets SET held_at = now() WHERE ticket = $1", [ticket]);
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
    if (ticket !== undefined) await db.query("DELETE FROM lease_tickets WHERE ticket = $1", [ticket]).catch(() => undefined);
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
        release: async () => {
          await db.query("DELETE FROM lease_tickets WHERE ticket = $1", [mine]);
        },
      };
    }
    if (!waited) {
      waited = true;
      onWait?.(seen.inUse);
    }
    await sleep(pollMs);
  }
}
