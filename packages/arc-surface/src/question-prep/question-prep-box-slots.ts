import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { leasesPool, queueOf, releaseLease, type QueueEntry } from "@storytree/leases";
import type { Storytree } from "@storytree/library";

import type { PrepSlotWaits } from "./question-prep-slot-wait.js";
import type { PrepRun } from "./question-prep.js";

const ENGINE_SLOTS = "engine-slots";

const ticketsOf = (queue: readonly QueueEntry[], run: PrepRun): QueueEntry[] => queue.filter((ticket) => ticket.machine === os.hostname() && ticket.reason.endsWith(path.basename(run.files.brief)));

export function boxSlotWaits(server: Storytree, notNeeded: PrepSlotWaits["notNeeded"]): PrepSlotWaits {
  return {
    async waiting(runs) {
      const queue = await queueOf(await leasesPool(server), ENGINE_SLOTS);
      return runs.filter((run) => ticketsOf(queue, run).some((ticket) => ticket.heldAt === undefined)).map(({ name }) => name);
    },
    async leave(run) {
      const stopped = spawnSync("systemctl", ["--user", "stop", run.unit!], { encoding: "utf8", timeout: 3_000 });
      if (stopped.error !== undefined) throw stopped.error;
      if (stopped.status !== 0) throw new Error(stopped.stderr.trim() || `systemctl exited ${stopped.status}`);
      const db = await leasesPool(server);
      for (const { ticket } of ticketsOf(await queueOf(db, ENGINE_SLOTS), run)) await releaseLease(db, ticket);
    },
    notNeeded,
  };
}
