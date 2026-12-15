import type { ActivityLog, StampedRecord } from "../activity/index.js";
import { ContextFold, readingLines, transcriptOf } from "../context/index.js";

export function* spendGrowth(harness: string | undefined, part: string, chunks: Iterable<string>): Generator<{ tokens: number; fold: ContextFold }, ContextFold> {
  const fold = new ContextFold(harness, { subagent: part !== "" });
  let spent = 0;
  for (const chunk of chunks) {
    fold.feed(chunk);
    const now = fold.spent();
    yield { tokens: now - spent, fold };
    spent = now;
  }
  return fold;
}

export async function tokensSpent(log: ActivityLog, project: string, { upTo, after }: { upTo: Date; after?: Date }): Promise<number> {
  const records = await log.transcripts.storedUpTo(project, upTo, after);
  const parts = new Map<string, StampedRecord[]>();
  for (const record of records) {
    const key = `${record.session}\0${record.part}`;
    const part = parts.get(key);
    if (part === undefined) parts.set(key, [record]);
    else part.push(record);
  }
  const sessions = [...new Set(records.map((record) => record.session))];
  const lines = sessions.length === 0 ? [] : await readingLines(log, project, sessions);
  let spent = 0;
  for (const part of parts.values()) {
    const { session, part: subagent } = part[0]!;
    let total = 0;
    let before = 0;
    let index = 0;
    for (const { tokens } of spendGrowth(transcriptOf(lines, session)?.harness, subagent, part.map((record) => record.record))) {
      total += tokens;
      if (after !== undefined && part[index]!.at <= after) before = total;
      index += 1;
    }
    spent += total - before;
  }
  return spent;
}
