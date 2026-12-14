import type { ActivityLog } from "../activity/index.js";

export const MARKED = 20;

export async function outsideTextReads(log: Pick<ActivityLog, "lines">, project: string, session: string): Promise<string[]> {
  const lines = await log.lines(project, { sessions: [session], kinds: ["outside-text-read"], latestBy: ["what"], newest: MARKED });
  return lines.flatMap((line) => (line.kind === "outside-text-read" ? [line.what] : []));
}
