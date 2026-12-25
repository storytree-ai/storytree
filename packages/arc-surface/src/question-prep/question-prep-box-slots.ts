import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { leasesPool, queueOf, releaseLease, type QueueEntry } from "@storytree/leases";
import type { Storytree } from "@storytree/library";

import type { PrepSlotWaits } from "./question-prep-slot-wait.js";
import type { PrepRun } from "./question-prep.js";

const ENGINE_SLOTS = "engine-slots";

const ticketsOf = (queue: readonly QueueEntry[], run: PrepRun): QueueEntry[] => queue.filter((ticket) => ticket.machine === os.hostname() && ticket.reason.endsWith(path.basename(run.files.brief)));

const stillWaits = (queue: readonly QueueEntry[], run: PrepRun): boolean => ticketsOf(queue, run).some((ticket) => ticket.heldAt === undefined);

export function boxSlotWaits(server: Storytree, notNeeded: PrepSlotWaits["notNeeded"]): PrepSlotWaits {
  return {
    async waiting(runs) {
      const queue = await queueOf(await leasesPool(server), ENGINE_SLOTS);
      return runs.filter((run) => stillWaits(queue, run)).map(({ name }) => name);
    },
    async leave(run) {
      const db = await leasesPool(server);
      if (!stillWaits(await queueOf(db, ENGINE_SLOTS), run)) throw new Error("it is no longer waiting for a slot");
      const stopped = spawnSync("systemctl", ["--user", "stop", run.unit!], { encoding: "utf8", timeout: 100_000 });
      if (stopped.error !== undefined) throw stopped.error;
      if (stopped.status !== 0) throw new Error(stopped.stderr.trim() || `systemctl exited ${stopped.status}`);
      try {
        for (const { ticket } of ticketsOf(await queueOf(db, ENGINE_SLOTS), run)) await releaseLease(db, ticket);
      } catch {
        void 0;
      }
    },
    notNeeded,
  };
}
