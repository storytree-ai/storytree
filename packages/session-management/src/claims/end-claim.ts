import type { IncrementStatus, Library, Line, NewLine, WriteOptions } from "@storytree/library";

import type { LockedLog } from "../activity/activity-log.js";
import type { Ending } from "../fold/readings.js";
import { dropEnded, type LeaseScope } from "./hold.js";

type On = { capability: string; increment?: undefined } | { increment: string; capability?: undefined };

export type Ender = Pick<NewLine, "session" | "harness" | "source" | "folder" | "branch">;

export type Returning = { readonly library: Library; readonly writer?: WriteOptions; readonly session: string };

export async function endClaim(log: Pick<LockedLog, "append" | "standing">, ender: Ender, on: On, ending: Ending, scope: LeaseScope, returning?: Returning): Promise<{ line: Line; returned?: true }> {
  const returned = (ending.by === "holder" || ending.by === "manager") && returning !== undefined ? await returnUnclosed(returning, on.increment) : undefined;
  const line = await log.append(endingLine(ender, on, ending));
  await dropEnded(scope, await log.standing());
  return returned ? { line, returned } : { line };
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
  if (work?.type !== "increment" || (work.fields as { status: IncrementStatus }).status !== "active") return undefined;
  await returning.library.returnIncrement(increment, { ...returning.writer, actor: `session:${returning.session}` });
  return true;
}
