import type { ActivityLog } from "../activity/index.js";
import type { Line } from "@storytree/library";
import { standing as standingLines } from "../claims/standing.js";
import { foldLines, sessionsInView, stateLines } from "./session-lines.js";
import { holdersOf, LogFold, LONGEST_COMMAND_MS, sessionsFrom, type Session, type SessionOptions } from "../fold/readings.js";
import { idleAfterMs, leaveAfterMs } from "@storytree/project-and-caller";

export { closeOut } from "./close-out.js";
export { nameRefusal, nameSession, SESSION_NAME_LIMIT } from "./name.js";
export type { CloseOutContext, CloseOutOptions } from "./close-out.js";

export { labelOf } from "../activity/labels.js";
export { LEAVE_MS, LONGEST_COMMAND_MS, QUIET_MS, sessionsFrom } from "../fold/readings.js";
export type { CloseOut, Listing, RunningCommand, Session, SessionApp, SessionOptions, SessionState } from "../fold/readings.js";

export interface ReadSessionsOptions extends SessionOptions {
  readonly of?: "all" | "in-view" | readonly string[];
}

const COMMANDS_MS = LONGEST_COMMAND_MS + 60_000;

export async function readSessions(log: ActivityLog, project: string, options: ReadSessionsOptions = {}): Promise<Session[]> {
  const now = options.now ?? new Date();
  const quietMs = options.quietMs ?? idleAfterMs();
  const leaveMs = options.leaveMs ?? leaveAfterMs();
  const reads = log.reading(project);
  const claimLines = await standingLines(reads);
  const holders = holdersOf(claimLines);
  const of = options.of ?? "all";
  const sessions = Array.isArray(of) ? (of as readonly string[])
    : of === "all" ? await sessionsInView(reads, new Date(0).toISOString())
    : [...new Set([...await sessionsInView(reads, new Date(now.getTime() - Math.max(leaveMs, LONGEST_COMMAND_MS)).toISOString()), ...holders])];
  const standing = LogFold.fromBounded(await foldLines(reads, sessions, new Date(now.getTime() - COMMANDS_MS).toISOString()), claimLines);
  const beats = await log.beats.of(project, sessions);
  return standing.sessions({ now, quietMs, leaveMs, beats });
}

export async function readSessionStates(log: ActivityLog, project: string, options: SessionOptions = {}): Promise<Pick<Session, "session" | "harness" | "state">[]> {
  const now = options.now ?? new Date();
  const lines = await stateLines(log.reading(project), new Date(now.getTime() - LONGEST_COMMAND_MS).toISOString(), new Date(now.getTime() - COMMANDS_MS).toISOString());
  const beats = await log.beats.of(project, [...new Set(lines.map(({ session }) => session))]);
  return sessionsFrom(lines, { ...options, now, quietMs: options.quietMs ?? idleAfterMs(), leaveMs: options.leaveMs ?? leaveAfterMs(), beats }).map(({ session, harness, state }) => ({ session, ...(harness === undefined ? {} : { harness }), state }));
}
