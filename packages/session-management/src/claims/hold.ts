import { expireLease, holdLease, LeaseOutage, moveLease, queueOf, type QueueEntry } from "@storytree/leases";
import { saysUnreachable } from "@storytree/library/connection-error";
import type { Line } from "@storytree/library";

import { thisMachine, type ActivityLog } from "../activity/index.js";
import { standingFrom } from "../fold/readings.js";

export interface LeaseScope {
  readonly log: Pick<ActivityLog, "leases">;
  readonly project: string;
}

export interface Lessee {
  readonly session: string;
  readonly reason: string;
}

export type Alive = (entry: QueueEntry) => boolean;

const keyOf = (project: string, id: string): string => `claim:${project}/${id}`;

const holderOf = ({ session, reason }: Lessee) => ({ session, reason, machine: thisMachine() ?? "unknown", pid: process.pid });

export async function holdFor(scope: LeaseScope, id: string, lessee: Lessee, live: Alive): Promise<void> {
  const answer = await holdLease({ db: await scope.log.leases(), key: keyOf(scope.project, id), holder: holderOf(lessee), live });
  if (!answer.ok) throw new Error(`the lease on ${id} is held by ${answer.holder.session ?? "another session"}, which the log does not show holding it`);
}

export async function dropHold(scope: LeaseScope, id: string, session: string): Promise<void> {
  await expireLease({ db: await scope.log.leases(), key: keyOf(scope.project, id), session, ending: "released" });
}

export async function moveHold(scope: LeaseScope, id: string, from: string, to: Lessee, by = "holdForPull"): Promise<void> {
  const moved = await moveLease({ db: await scope.log.leases(), key: keyOf(scope.project, id), from, to: { ...holderOf(to), session: to.session }, by, reason: to.reason });
  if (!moved) await holdFor(scope, id, to, (entry) => entry.session === to.session);
}

export async function dropEnded(scope: LeaseScope, standing: readonly Line[]): Promise<void> {
  try {
    const db = await scope.log.leases();
    const stands = standingFrom(standing);
    const prefix = keyOf(scope.project, "");
    for (const entry of await queueOf(db)) {
      if (!entry.key.startsWith(prefix) || entry.session === undefined) continue;
      if (stands.get(entry.key.slice(prefix.length))?.session === entry.session) continue;
      await expireLease({ db, key: entry.key, session: entry.session, ending: "released" });
    }
  } catch (error) {
    if (!(error instanceof LeaseOutage) && !(error instanceof Error && saysUnreachable(error))) throw error;
  }
}
