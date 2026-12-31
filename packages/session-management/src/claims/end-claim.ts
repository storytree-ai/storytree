import type { Library, Line, NewLine, WriteOptions } from "@storytree/library";
import { isIncrement, workRecords } from "@storytree/work-records";

import type { LockedLog } from "../activity/activity-log.js";
import { partOf, standingFrom, type Ending } from "../fold/readings.js";
import { givesBack, handBack, standingNow } from "./chains.js";
import { dropEnded, type LeaseScope } from "./hold.js";
import { standing as standingLines } from "./standing.js";

type On = { capability: string; increment?: undefined } | { increment: string; capability?: undefined };

export type Ender = Pick<NewLine, "session" | "harness" | "source" | "folder" | "branch">;

export type Returning = { readonly library: Library; readonly writer?: WriteOptions; readonly session: string };

export async function endClaim(log: Pick<LockedLog, "append" | "read" | "readSessions" | "claimIndexServes" | "lines">, ender: Ender, on: On, ending: Ending, scope: LeaseScope, returning?: Returning): Promise<{ line: Line; returned?: true }> {
  const returned = (ending.by === "holder" || ending.by === "manager") && returning !== undefined ? await returnUnclosed(returning, on.increment) : undefined;
  const before = givesBack(ending) ? await standingNow(log) : undefined;
  const line = await log.append(endingLine(ender, on, ending));
  if (before !== undefined) await handBack(log, before, scope, ender.source);
  await dropEnded(scope, await standingLines(log));
  return returned ? { line, returned } : { line };
}

export async function endClaimsOf(log: Pick<LockedLog, "append" | "read" | "readSessions" | "claimIndexServes" | "lines">, ender: Ender, session: string, scope: LeaseScope, returning?: Returning): Promise<string[]> {
  const released: string[] = [];
  for (const [id, claim] of standingFrom(await standingLines(log))) {
    if (claim.session !== session) continue;
    await endClaim(log, ender, partOf(claim), { by: "holder" }, scope, returning);
    released.push(id);
  }
  return released;
}

function endingLine(ender: Ender, on: On, ending: Ending): NewLine {
  const part = on.increment !== undefined ? { increment: on.increment } : { capability: on.capability };
  switch (ending.by) {
    case "holder":
      return { ...ender, kind: "released", ...part };
    case "manager":
      return { ...ender, kind: "released", ...part, holder: ending.holder, reason: ending.reason };
    case "landing":
      return { ...ender, kind: "landed", capability: on.capability ?? on.increment! };
    case "merge":
      return { ...ender, kind: "merged", ...part, holder: ending.holder, branch: ending.branch, pr: ending.pr };
    case "close":
      return { ...ender, kind: "closed", increment: on.increment ?? on.capability!, disposition: ending.disposition };
  }
}

export async function returnUnclosed(returning: Returning, increment: string | undefined): Promise<true | undefined> {
  if (increment === undefined) return undefined;
  const work = await returning.library.get(increment);
  if (!isIncrement(work) || work.fields.status !== "active") return undefined;
  await workRecords(returning.library).returnIncrement(increment, { ...returning.writer, actor: `session:${returning.session}` });
  return true;
}
