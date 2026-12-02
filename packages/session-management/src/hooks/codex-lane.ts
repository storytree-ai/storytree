// Capability 3 · Hooks
import type { TakenAt } from "../activity/index.js";
import { approvedHere, route, type LocateOptions } from "@storytree/project-and-caller";
import { LANE_RUN } from "./close-out-reminder.js";
import { withDeadline } from "./deadlines.js";
import type { HookFailure } from "./failures.js";

export const LANE_TAKE_MS = 4_000;

export interface LaneReach {
  readonly locate?: LocateOptions | undefined;
  readonly home: string;
  readonly connectMs: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly started?: number;
  readonly limitMs?: number;
  readonly failed?: (stage: HookFailure["stage"], error: unknown) => void;
}

export async function codexLaneMessages(harness: string, input: unknown, at: TakenAt, { locate, home, connectMs, env = process.env, started = Date.now(), limitMs, failed }: LaneReach): Promise<string | undefined> {
  if (harness !== "codex" || !env[LANE_RUN] || typeof input !== "object" || input === null) return undefined;
  const { session_id: session, cwd: folder } = input as Record<string, unknown>;
  if (typeof session !== "string" || session === "" || typeof folder !== "string" || folder === "") return undefined;
  let stage: HookFailure["stage"] = "lane-import";
  try {
    const where = route(folder, locate);
    if (where.status !== "routed" || !approvedHere(where.project, folder, home)) return undefined;
    const [{ openActivityLog, TAKE_MARGIN_MS }, { connect }, { deliveryText }] = await Promise.all([import("../activity/index.js"), import("@storytree/library"), import("../sessions/message-lane.js")]);
    stage = "lane-connect";
    const storytree = await connect(withDeadline(where.library, connectMs));
    try {
      const log = await openActivityLog(storytree, { connectTimeoutMs: connectMs });
      try {
        stage = "lane-take";
        await log.messages.mark(where.project, session);
        const before = started + (limitMs ?? LANE_TAKE_MS);
        if (before - Date.now() - TAKE_MARGIN_MS <= 0) {
          failed?.(stage, new Error("the take budget was spent before the lane was asked"));
          return undefined;
        }
        const text = deliveryText(await log.messages.take(where.project, session, at, before));
        return text === "" ? undefined : text;
      } finally {
        await log.close();
      }
    } finally {
      await storytree.close();
    }
  } catch (error) {
    failed?.(stage, error);
    return undefined;
  }
}

export function withSteers(answer: string | undefined, text: string | undefined): string | undefined {
  if (text === undefined) return answer;
  const parsed = answer === undefined ? {} : (JSON.parse(answer) as { hookSpecificOutput?: { additionalContext?: string } });
  const said = parsed.hookSpecificOutput?.additionalContext;
  return JSON.stringify({ ...parsed, hookSpecificOutput: { ...parsed.hookSpecificOutput, hookEventName: "PostToolUse", additionalContext: said === undefined ? text : `${said}\n\n${text}` } });
}

export function withFollowUps(answer: string | undefined, text: string | undefined): string | undefined {
  if (text === undefined) return answer;
  const parsed = answer === undefined ? {} : (JSON.parse(answer) as { decision?: string; reason?: string });
  return JSON.stringify({ ...parsed, decision: "block", reason: parsed.decision === "block" && parsed.reason !== undefined ? `${parsed.reason}\n\n${text}` : text });
}
