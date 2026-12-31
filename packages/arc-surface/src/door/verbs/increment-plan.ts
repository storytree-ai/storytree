import { VerbRefusal } from "@storytree/library/verbs";

import type { NewIncrement } from "../../work-states/work-reads.js";
import { listOf, type ArcVerbContext } from "./context.js";
import { fieldsOf, rulesOf } from "./verb-fields.js";

export type Overtake = NonNullable<NewIncrement["overtakes"]>[number];

export const OVERTAKE_INPUTS = {
  overtakes: { kind: "text", optional: true, describe: "an earlier increment this work overtakes, given when it reverses something that one landed; with --extent and --no-longer-holds" },
  extent: { kind: "text", optional: true, describe: "with --overtakes: whole or part" },
  "no-longer-holds": { kind: "text", optional: true, describe: "with --overtakes: what of it no longer holds, in a line" },
} as const;

export const PLAN_INPUTS = {
  arc: { kind: "text", optional: true, describe: "the arc it is on" },
  title: { kind: "text", optional: true, describe: "its title" },
  objective: { kind: "text", optional: true, describe: "what it delivers" },
  body: { kind: "text", optional: true, describe: "its breakdown" },
  rules: { kind: "text", optional: true, describe: "the rules every agent on it keeps, beside its arc's, or none to clear them" },
  "leaves-out": { kind: "text", optional: true, describe: "the default rules of an agent role it leaves out, comma-separated, or none to clear them" },
  capabilities: { kind: "text", optional: true, blank: true, describe: "the capabilities its contracts' paths cross, comma-separated, or none to empty the list" },
  "none-needed": { kind: "text", optional: true, blank: true, describe: "why no capabilities are needed, or none to clear the reason" },
  links: { kind: "text", optional: true, describe: "what it cites, comma-separated" },
  remedies: { kind: "text", optional: true, blank: true, describe: "the friction it remedies, comma-separated, or none to clear" },
  "held-on": { kind: "text", optional: true, blank: true, describe: "the owner's questions it is held on, comma-separated, or none to clear" },
  machine: { kind: "text", optional: true, describe: "the one machine that can take it, cloud for work only a cloud container can prove (no dispatcher takes it), or none to clear" },
  "estimate-hours": { kind: "text", optional: true, describe: "the hours its claim should be held, a positive number, which the watcher's time limit uses instead of the default, or none to clear" },
  pool: { kind: "text", optional: true, describe: "never: the pool never dispatches it (a drill's scratch increment), on a new increment only" },
  "escape-of": { kind: "text", optional: true, describe: "the pull request (#123) or increment that caused the escape it fixes, or none to clear" },
  "escape-commit": { kind: "text", optional: true, describe: "the merge commit of the pull request --escape-of names (numbers restarted at #2 on 2026-10-26)" },
  "escape-story": { kind: "text", optional: true, describe: "the story that escape hit, with --escape-of" },
  touches: { kind: "text", optional: true, describe: "retired: --capabilities and --links" },
  ...OVERTAKE_INPUTS,
} as const;

export type PlanGiven = { readonly [K in keyof typeof PLAN_INPUTS]?: string | undefined };

export type OvertakeGiven = { readonly [K in keyof typeof OVERTAKE_INPUTS]?: string | undefined };

export function overtakesOf({ overtakes, extent, "no-longer-holds": noLongerHolds }: OvertakeGiven): Overtake[] | undefined {
  if (overtakes === undefined && extent === undefined && noLongerHolds === undefined) return undefined;
  if (overtakes === undefined || noLongerHolds === undefined || (extent !== "whole" && extent !== "part")) {
    throw new VerbRefusal("--overtakes, --extent and --no-longer-holds go together: the earlier increment, whole or part, and what no longer holds", { misuse: true });
  }
  return [{ increment: overtakes, extent, noLongerHolds }];
}

export function incrementOf({ capabilities, "none-needed": noneNeeded, links, remedies, rules, "leaves-out": leavesOut, "held-on": heldOn, machine: _machine, "estimate-hours": estimateHours, pool, "escape-of": escapeOf, "escape-commit": escapeCommit, "escape-story": escapeStory, touches, overtakes, extent, "no-longer-holds": noLongerHolds, ...rest }: PlanGiven, clearable = false): Record<string, unknown> {
  if (touches !== undefined) {
    throw new VerbRefusal("--touches is retired (ADR-1528 D2): name the capabilities it changes with --capabilities, and cite its stories or anything else with --links", { misuse: true });
  }
  if (pool !== undefined && pool !== "never") {
    throw new VerbRefusal(`--pool is never, or left off: not "${pool}"`, { misuse: true });
  }
  const fields: Record<string, unknown> = { ...fieldsOf(rest), ...rulesOf(rules), ...(pool === undefined ? {} : { pool }) };
  const clears = clearable && overtakes === "none" && extent === undefined && noLongerHolds === undefined;
  const overtaking = clears ? [] : overtakesOf({ overtakes, extent, "no-longer-holds": noLongerHolds });
  if (overtaking !== undefined) fields.overtakes = overtaking;
  if (estimateHours !== undefined) fields.estimateHours = estimateHoursOf(estimateHours);
  if (noneNeeded !== undefined) fields.noneNeeded = noneNeeded === "none" ? undefined : noneNeeded;
  if (leavesOut !== undefined) fields.leavesOut = leavesOut === "none" ? undefined : listOf(leavesOut, "leaves-out");
  for (const [flag, field, value] of [["capabilities", "capabilities", capabilities], ["links", "links", links], ["remedies", "remedies", remedies], ["held-on", "heldOn", heldOn]] as const) {
    const list = listOf(value, flag);
    if (list !== undefined) fields[field] = list;
  }
  if ((fields.capabilities as string[] | undefined)?.join() === "none") fields.capabilities = [];
  if ((fields.remedies as string[] | undefined)?.join() === "none") fields.remedies = [];
  const held = fields.heldOn as string[] | undefined;
  if (held?.length === 0 || (held?.length === 1 && held[0] === "none")) fields.heldOn = undefined;
  if (escapeOf === "none" && escapeStory === undefined && escapeCommit === undefined) fields.escape = undefined;
  else if (escapeOf !== undefined && escapeOf !== "none" && escapeStory !== undefined) fields.escape = { causedBy: escapeOf, ...(escapeCommit === undefined ? {} : { commit: escapeCommit }), story: escapeStory };
  else if (escapeOf !== undefined || escapeStory !== undefined || escapeCommit !== undefined) {
    throw new VerbRefusal("--escape-of and --escape-story go together, with --escape-commit for a pull request: the pull request (and its merge commit) or increment that caused the escape, and the story it hit (or --escape-of none alone to clear it)", { misuse: true });
  }
  return fields;
}

function estimateHoursOf(value: string): number | undefined {
  if (value === "none") return undefined;
  const hours = value.trim() === "" ? Number.NaN : Number(value);
  if (!Number.isFinite(hours) || hours <= 0) throw new VerbRefusal(`--estimate-hours is a positive number of hours, or none to clear it; not "${value}"`, { misuse: true });
  return hours;
}

export function poolOnlyOnNew(pool: string | undefined): void {
  if (pool !== undefined) throw new VerbRefusal("--pool is set when an increment is queued (`arc increment new --pool never`), never changed after", { misuse: true });
}

export async function machineGiven(name: string | undefined, context: ArcVerbContext): Promise<{ machine?: string | undefined }> {
  if (name === undefined) return {};
  if (context.server === undefined) throw new VerbRefusal("--machine: the machines' names cannot be read here");
  const named = await context.sessions.incrementMachine(context, name);
  if ("refused" in named) throw new VerbRefusal(`--machine: ${named.refused}`);
  return { machine: named.machine };
}

export const INCREMENT_USAGE = "--arc <arc> --title <t> --objective <o> --body <text|@file> [--rules <text|@file>] [--leaves-out a,b] [--capabilities a,b] [--none-needed <reason|none>] [--links a,b] [--remedies a,b] [--held-on q] [--machine <name>] [--estimate-hours <n>] [--pool never] [--escape-of <pr|increment> [--escape-commit <sha>] --escape-story <story>] [--overtakes <increment> --extent <whole|part> --no-longer-holds <text|@file>]";

export const CLOSE_INPUTS = {
  disposition: { kind: "text", optional: true, describe: "landed, failed or withdrawn" },
  pr: { kind: "text", optional: true, describe: "its pull request" },
  note: { kind: "text", optional: true, describe: "why" },
  date: { kind: "text", optional: true, describe: "the day it closed, YYYY-MM-DD" },
} as const;

export function closeOf(given: { disposition?: string | undefined; pr?: string | undefined; note?: string | undefined; date?: string | undefined }): { disposition: never; pr?: string; note?: string; date?: string } {
  return fieldsOf(given) as never;
}
