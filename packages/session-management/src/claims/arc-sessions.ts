import type { SchemaRecord } from "@storytree/library";
import type { VerbContext } from "@storytree/library/verbs";

import type { ActivityLog } from "../activity/index.js";
import { CLOUD_MACHINE, incrementMachine, MachineNameError } from "../machines/machines.js";
import { holdersOf, LogFold, LONGEST_COMMAND_MS, type LogReading } from "../fold/readings.js";
import { foldLines } from "../sessions/session-lines.js";
import { claimClearingOwnerWait, closed, readClaims, releaseAsked, type Claim } from "./claims.js";
import { closeRefusalText } from "./refusals.js";
import { presentersOf, presentQuestion, stopPresenting, type PresentAnswer } from "./presenting.js";
import { standing as standingLines } from "./standing.js";
import { workspaceRefusalText } from "./verbs.js";

export function arcSessions(log: ActivityLog) {
  return {
    async claimClearingOwnerWait(context: VerbContext, increment: string, reason: string): Promise<{ ok: true } | { ok: false; refused: string }> {
      const answer = await claimClearingOwnerWait({ ...context, log }, increment, reason);
      return answer.ok ? { ok: true } : { ok: false, refused: workspaceRefusalText(increment, answer) };
    },
    cloudMachine: CLOUD_MACHINE,
    async incrementMachine(context: VerbContext, name: string): Promise<{ machine: string | undefined } | { refused: string }> {
      if (context.server === undefined) return { refused: "the machines' names cannot be read here" };
      try {
        return { machine: await incrementMachine(context.server, name) };
      } catch (error) {
        if (error instanceof MachineNameError) return { refused: error.message };
        throw error;
      }
    },
    closeRefusal(context: VerbContext, increment: string): Promise<string | undefined> {
      return closeRefusalText({ ...context, log }, increment);
    },
    async closed(context: VerbContext, increment: string, disposition: "landed" | "failed" | "withdrawn"): Promise<void> {
      await closed({ ...context, log }, increment, disposition);
    },
    claims(context: VerbContext): Promise<readonly Claim[]> {
      return readClaims(log, context.library.name);
    },
    releaseAsked(context: VerbContext, increment: string): Promise<readonly string[]> {
      return releaseAsked({ ...context, log }, increment);
    },
    present(context: VerbContext, question: string): Promise<PresentAnswer> {
      return presentQuestion({ ...context, log }, question);
    },
    stopPresenting(context: VerbContext, question: string): Promise<boolean> {
      return stopPresenting({ ...context, log }, question);
    },
    presenters(context: VerbContext, questions: readonly SchemaRecord<"question">[]): Promise<ReadonlyMap<string, { readonly session: string; readonly label: string }>> {
      return presentersOf(log, context.project, questions);
    },
    async reading({ project }: VerbContext, now: number): Promise<LogReading> {
      const reads = log.reading(project);
      const claimLines = await standingLines(reads);
      const holders = holdersOf(claimLines);
      const lines = holders.length === 0 ? [] : await foldLines(reads, holders, new Date(now - LONGEST_COMMAND_MS - 60_000).toISOString());
      return { fold: LogFold.fromBounded(lines, claimLines), lines };
    },
  };
}
