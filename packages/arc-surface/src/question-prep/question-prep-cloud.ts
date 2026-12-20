import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { homeDir, liveCloudLanes, poolCloud } from "@storytree/session-management/schedules/pool-record";
import type { Attempt, AttemptOutcome, PrepCloud, PrepFiles, PrepPlace, PrepWakeInput } from "./question-prep.js";

export const DEFAULT_CLOUD_DEADLINE_MS = 2 * 60 * 60_000;

export function cloudQuestion(question: string, places: readonly PrepPlace[] | undefined): string | undefined {
  const colon = question.indexOf(":");
  if (colon < 0) return question;
  return places?.[0]?.project === question.slice(0, colon) ? question.slice(colon + 1) : undefined;
}

export async function liveCloudPreps(dir: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let live = 0;
  for (const file of names.filter((name) => name.endsWith(".questions.json"))) {
    try {
      const attempt = JSON.parse(await readFile(path.join(dir, file), "utf8")) as Attempt;
      if (attempt.route === "cloud" && attempt.outcome === undefined) live += 1;
    } catch {
      continue;
    }
  }
  return live;
}

export function cloudSettlement(name: string, attempt: Attempt, files: PrepFiles, input: Pick<PrepWakeInput, "cloud" | "reported" | "noted" | "now">, at: string): Attempt | undefined {
  const reported = input.reported?.(name);
  const deadline = input.cloud?.deadlineMs ?? DEFAULT_CLOUD_DEADLINE_MS;
  const overdue = input.now.getTime() - Date.parse(attempt.startedAt) > deadline;
  if (reported === undefined && !overdue) return undefined;
  const session = attempt.cloud?.session;
  const note = reported === undefined ? undefined : input.noted?.(name);
  const outcome: AttemptOutcome = {
    state: reported === "ok" ? "succeeded" : "failed",
    at,
    reason: reported === undefined
      ? `run ${name} recorded no outcome in the library within the cloud deadline (${Math.round(deadline / 60_000)} minutes)${session === undefined ? ", and no cloud session was journaled" : `: cloud session ${session}`}`
      : `run ${name} recorded ${reported} in the library`,
    ...(note === undefined ? {} : { note }),
    ...(session === undefined ? {} : { sessionId: session }),
    questions: attempt.questions,
    files,
  };
  return { ...attempt, outcome, ...(reported === undefined ? {} : { recordedAt: at }) };
}

export async function cloudRoute(home: string = homeDir(), fetchFire: typeof fetch = globalThis.fetch): Promise<PrepCloud | undefined> {
  const pool = await poolCloud(home);
  if (pool === undefined) return undefined;
  return {
    room: pool.cap - await liveCloudLanes(home),
    async fire(_run, payload) {
      const response = await fetchFire(`https://api.anthropic.com/v1/claude_code/routines/${encodeURIComponent(pool.trigger)}/fire`, {
        method: "POST",
        body: JSON.stringify({ text: payload }),
        signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${pool.token}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { claude_code_session_id?: string; claude_code_session_url?: string };
      if (!body.claude_code_session_id) throw new Error("the fire answered with no session");
      return { session: body.claude_code_session_id, ...(body.claude_code_session_url === undefined ? {} : { url: body.claude_code_session_url }) };
    },
  };
}
