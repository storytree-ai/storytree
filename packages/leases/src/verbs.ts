import { verb, VerbRefusal, type VerbContext, type VerbFamily } from "@storytree/library/verbs";
import type { Storytree } from "@storytree/library";

import type { HistoryEntry, QueueEntry } from "./index.js";

const NO_TOOL = { absent: "the lease queue is read and reordered at the box's terminal by the session manager" };

function server(context: VerbContext): Storytree {
  if (context.server === undefined) throw new VerbRefusal("the leases are kept on the library server, which this door has not opened");
  return context.server as Storytree;
}

function lasted(since: Date, now: number): string {
  const minutes = Math.max(0, Math.floor((now - since.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
}

function lineOf(entry: QueueEntry, now: number): string {
  const state = entry.heldAt === undefined ? `waited ${lasted(entry.since, now)}` : `held ${lasted(entry.heldAt, now)}`;
  const parts = [entry.reason, entry.machine, `process ${entry.pid}`, ...(entry.session === undefined ? [] : [entry.session]), state];
  const moved = entry.movedBy === undefined ? "" : `; moved by ${entry.movedBy}: ${entry.movedReason}`;
  return `  ticket ${entry.ticket}: ${parts.join(", ")}${moved}`;
}

function queueSaid(queue: readonly QueueEntry[], now: number): string {
  if (queue.length === 0) return "No lease is held or waited for.";
  const keys = [...new Set(queue.map((entry) => entry.key))];
  return keys.flatMap((key) => [`${key}:`, ...queue.filter((entry) => entry.key === key).map((entry) => lineOf(entry, now))]).join("\n");
}

function historyLine(entry: HistoryEntry): string {
  const waited = lasted(entry.since, (entry.heldAt ?? entry.endedAt).getTime());
  const parts = [entry.reason, entry.machine, `process ${entry.pid}`, ...(entry.session === undefined ? [] : [entry.session]), `waited ${waited}`, ...(entry.heldAt === undefined ? [] : [`held ${lasted(entry.heldAt, entry.endedAt.getTime())}`]), entry.ending];
  return `  ticket ${entry.ticket}: ${parts.join(", ")}`;
}

const list = verb({
  command: { family: "leases", name: "leases", summary: "the lease queue: each key's holders, then the waiters in the order they are served, with who moved a ticket and why", usage: "leases [key]" },
  tool: NO_TOOL,
  inputs: { key: { kind: "text", optional: true, word: 0, describe: "list only this key's tickets" } },
  async act({ key }, context) {
    const { leasesPool, queueOf } = await import("./index.js");
    const queue = await queueOf(await leasesPool(server(context)), key);
    return { text: queueSaid(queue, Date.now()), data: { queue }, next: [{ command: "leases move <ticket> --reason <why>", why: "put a waiting ticket first" }] };
  },
});

const move = verb({
  command: { family: "leases", name: "move", summary: "put a waiting ticket at the front of its key's queue, so it takes the next freed place; a holder is never moved", usage: "leases move <ticket> --reason <why>" },
  tool: NO_TOOL,
  inputs: {
    ticket: { kind: "text", word: 0, describe: "the waiting ticket's number, from `leases`" },
    reason: { kind: "text", describe: "why it goes first" },
  },
  async act({ ticket, reason }, context) {
    const { leasesPool, moveToFront, MoveRefused } = await import("./index.js");
    try {
      const queue = await moveToFront({ db: await leasesPool(server(context)), ticket, by: context.session, reason });
      return { text: [`Moved ticket ${ticket} to the front of its queue.`, queueSaid(queue, Date.now())].join("\n"), data: { queue } };
    } catch (error) {
      if (error instanceof MoveRefused) throw new VerbRefusal(error.message);
      throw error;
    }
  },
});

const history = verb({
  command: { family: "leases", name: "history", summary: "the tickets that ended on a key, oldest first: how long each waited and how it ended (released, refused, abandoned or reaped)", usage: "leases history <key> [--since <time>]" },
  tool: NO_TOOL,
  inputs: {
    key: { kind: "text", word: 0, describe: "the key whose ended tickets to list" },
    since: { kind: "text", optional: true, describe: "list only tickets that ended at or after this time" },
  },
  async act({ key, since }, context) {
    const { leasesPool, historyOf } = await import("./index.js");
    const from = since === undefined ? undefined : new Date(since);
    if (from !== undefined && Number.isNaN(from.getTime())) throw new VerbRefusal(`--since ${since} is not a time`);
    const entries = await historyOf(await leasesPool(server(context)), key, from);
    const text = entries.length === 0 ? `No ended ticket on ${key}.` : [`${key}:`, ...entries.map(historyLine)].join("\n");
    return { text, data: { history: entries } };
  },
});

export const LEASES_FAMILIES: readonly VerbFamily[] = [
  { name: "leases", summary: "the lease queue behind every one-at-a-time guard: see who holds and who waits, and put a waiting ticket first", order: 24.3, bare: list, verbs: [move, history] },
];
