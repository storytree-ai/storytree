import type { Line } from "@storytree/library";

import type { LockedLog } from "../activity/activity-log.js";
import { fixOf, pullHolder, pullOf, standingFrom, type Ending } from "../fold/readings.js";
import { moveHold, type LeaseScope } from "./hold.js";
import { standing as standingLines } from "./standing.js";

export const HOP_CAP = 3;

type Claimed = Extract<Line, { kind: "claimed" }>;

export interface Chain {
  readonly pr: number;
  readonly hops: number;
  readonly base: Claimed;
  readonly last: Claimed;
}

export function chainFrom(claimed: readonly Line[]): Chain | undefined {
  const lines = claimed.filter((line): line is Claimed => line.kind === "claimed").sort((a, b) => a.seq - b.seq);
  const at = lines.findLastIndex((line) => line.hop !== true && pullOf(line.session) !== undefined);
  if (at === -1) return undefined;
  const base = lines[at]!;
  let hops = 0;
  for (const line of lines.slice(at + 1)) {
    if (line.hop === true) hops += 1;
    else if (fixOf(line.takenOverFrom ?? "") === undefined) return undefined;
  }
  return { pr: pullOf(base.session)!, hops, base, last: lines.at(-1)! };
}

export async function chainOn(log: Pick<LockedLog, "lines">, capability: string): Promise<Chain | undefined> {
  return chainFrom(await log.lines({ kinds: ["claimed"], where: { capability } }));
}

type Appender = Pick<LockedLog, "append" | "read" | "readSessions" | "claimIndexServes" | "lines">;

type Standing = ReturnType<typeof standingFrom>;

export const givesBack = (ending: Ending): boolean => ending.by === "holder" || ending.by === "manager" || ending.by === "close";

export const standingNow = async (log: Appender): Promise<Standing> => standingFrom(await standingLines(log));

export async function handBack(log: Appender, before: Standing, scope: LeaseScope, source: Claimed["source"]): Promise<void> {
  const after = await standingNow(log);
  for (const [id, claim] of before) {
    if (claim.capability === undefined || after.get(id)?.session === claim.session) continue;
    const chain = await chainOn(log, id);
    if (chain === undefined || chain.last.session !== claim.session || claim.session === pullHolder(chain.pr) || chain.hops >= HOP_CAP) continue;
    const pull = pullHolder(chain.pr);
    if (![...after.values()].some((held) => held.session === pull)) continue;
    await log.append({
      session: pull, harness: "watcher", source, kind: "claimed", capability: id, reason: chain.base.reason, takenOverFrom: claim.session,
      ...(chain.base.branch === undefined ? {} : { branch: chain.base.branch }), ...(chain.base.under === undefined ? {} : { under: chain.base.under }), hop: true,
    });
    await moveHold(scope, id, claim.session, { session: pull, reason: chain.base.reason }, "hop");
  }
}
