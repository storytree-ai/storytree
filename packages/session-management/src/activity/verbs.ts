import { contractHealth } from "@storytree/contract-health";
import { inProject, verb, VerbRefusal, type Verb, type VerbFamily, type VerbInputs } from "@storytree/library/verbs";

import type { SessionVerbContext } from "../activity/verb-context.js";
import { thisMachine, type LogReads } from "./activity-log.js";
import { freshnessMs, readTwoMachines } from "./observe.js";

const FRESHNESS = "2d";
const KEEP_DAYS = 180;
const DAY_MS = 86_400_000;

function sized(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}

const observe = verb({
  baseSet: "process_0ebec3174f61 · Recording contract 2.5's live reading",
  command: { family: "activity", name: "observe", summary: "whether two or more machines wrote this project's activity log lately and their latest lines read back in order; --record <contract> records it as that contract's live reading", usage: "activity observe [--freshness 2d] [--record <contract>]" },
  tool: { absent: "the Mint box's scheduled run takes it from the command line, as a person checking it does" },
  writes: true,
  inputs: {
    freshness: { kind: "text", optional: true, describe: "how far back the machines must have written, as 36h or 2d; 2d unless given, and the contract's own with --record" },
    record: { kind: "text", optional: true, describe: "a contract proved by observability as proof, to record the reading as its live reading" },
  },
  async act({ freshness: given, record }, context: SessionVerbContext) {
    const proof = record === undefined ? undefined : await proofOf(context, record);
    if (proof !== undefined && given !== undefined) throw new VerbRefusal(`${record}'s proof names its own freshness (${proof.freshness}): leave --freshness out with --record.`, { misuse: true });
    const freshness = proof?.freshness ?? given ?? FRESHNESS;
    if (freshnessMs(freshness) === undefined) throw new VerbRefusal(`"${freshness}" is no freshness: give a whole number of hours or days, as 36h or 2d.`, { misuse: true });
    const reading = await readTwoMachines(context.log, context.project, freshness);
    if (record !== undefined) await contractHealth(context.library).recordObserved(record, reading.state, { machine: thisMachine() ?? "unknown", evidence: reading.evidence, ...context.writer });
    return {
      text: `${reading.state}: ${reading.evidence}${record === undefined ? "" : `. Recorded as ${record}'s live reading.`}`,
      data: { state: reading.state, freshness, machines: reading.machines, ...(record === undefined ? {} : { recorded: record }) },
    };
  },
});

async function proofOf(context: SessionVerbContext, id: string): Promise<{ freshness: string }> {
  const record = await context.library.get(id);
  if (record === null || record === undefined || record.type !== "contract") throw new VerbRefusal(`${id} is no contract${record ? "" : inProject(context.library.name)}: give the id of a contract proved by observability as proof.`);
  const proof = (record.fields as { proof?: { by: string; freshness?: string } }).proof;
  if (proof?.by !== "observability-as-proof" || proof.freshness === undefined) throw new VerbRefusal(`${id} is not proved by observability as proof, so a live reading does not prove it: its proof is ${proof?.by ?? "unstated"}.`);
  return { freshness: proof.freshness };
}

const pruneVerb = (keepSessions: (before: string) => (reads: LogReads) => Promise<readonly string[]>) => verb({
  command: { family: "activity", name: "prune", summary: `delete this project's old history lines (commands, file edits, door answers, tool calls and the like) of sessions no longer in view, keeping every line that decides current state; a dry run that tallies rows and bytes by kind unless --apply; --keep-days ${KEEP_DAYS} unless given`, usage: `activity prune [--keep-days ${KEEP_DAYS}] [--apply]` },
  tool: { absent: "deleting activity history is the owner's step from the command line, never an agent's" },
  writes: true,
  inputs: {
    "keep-days": { kind: "count", optional: true, describe: `keep lines newer than this many days (a whole number, 1 or more); ${KEEP_DAYS} unless given` },
    apply: { kind: "switch", describe: "delete the lines; without it, only say what would go" },
  },
  async act({ "keep-days": given, apply }, context: SessionVerbContext) {
    const keep = given ?? KEEP_DAYS;
    if (!Number.isSafeInteger(keep) || keep < 1) throw new VerbRefusal(`--keep-days takes a whole number of days, 1 or more, not ${String(keep)}.`, { misuse: true });
    const before = new Date(Date.now() - keep * DAY_MS).toISOString();
    const pruned = await context.log.prune(context.project, { before, apply, keep: keepSessions(before) });
    const head = `Activity lines before ${pruned.before} (${keep} days back)`;
    const text = pruned.rows === 0
      ? `${head}: nothing is old enough to prune.`
      : [`${head}: ${pruned.applied ? "deleted" : "a dry run, would delete"} ${pruned.rows.toLocaleString("en")} lines, ${sized(pruned.bytes)}.`, ...pruned.kinds.map(({ kind, rows, bytes }) => `  ${kind}: ${rows.toLocaleString("en")} lines, ${sized(bytes)}`)].join("\n");
    return { text, data: { ...pruned } };
  },
});

export const activityFamilies = (keepSessions: (before: string) => (reads: LogReads) => Promise<readonly string[]>): readonly VerbFamily<SessionVerbContext>[] => [
  { name: "activity", summary: "whether the machines sharing this project's library share its activity log (the Mint box's live reading for contract 2.5), and pruning its old history lines", order: 24.6, verbs: [observe, pruneVerb(keepSessions)] },
];
