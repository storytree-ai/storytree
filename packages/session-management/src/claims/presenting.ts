import type { Library } from "@storytree/library";
import { isQuestion, prepCurrent, workRecords } from "@storytree/work-records";
import { holdLease, queueOf, releaseLease } from "@storytree/leases";

import { readSessions } from "../sessions/sessions.js";
import type { ClaimContext } from "./claims.js";

export interface Presenter {
  readonly session: string;
  readonly label: string;
  readonly since: string;
}

export type PresentAnswer =
  | { ok: true; since: string }
  | { ok: false; refused: "presenting"; presenter: Presenter }
  | { ok: false; refused: "settled" | "unprepared" | "unknown-question"; question: string };

type Question = Awaited<ReturnType<ReturnType<typeof workRecords<Library>>["listQuestions"]>>[number];

type PresentContext = Pick<ClaimContext, "log" | "library" | "project" | "session" | "writer">;

const keyOf = (project: string, question: string): string => `presenting:${project}/${question}`;

export async function presentQuestion(context: PresentContext, id: string): Promise<PresentAnswer> {
  const question = await questionNamed(context.library, id);
  if (question === undefined) return { ok: false, refused: "unknown-question", question: id };
  if (question.fields.lifecycle === "settled") return { ok: false, refused: "settled", question: id };
  if (!prepCurrent(question)) return { ok: false, refused: "unprepared", question: id };
  const answer = await holdLease({
    db: await context.log.leases(),
    key: keyOf(context.project, id),
    holder: { session: context.session, reason: "presenting", machine: "unknown", pid: process.pid },
    live: (entry) => liveSession(context.log, context.project, entry.session),
  });
  if (answer.ok) return { ok: true, since: answer.held.since.toISOString() };
  const presenter = (await presentersOf(context.log, context.project, [question])).get(id);
  if (presenter !== undefined) return { ok: false, refused: "presenting", presenter };
  return presentQuestion(context, id);
}

export async function stopPresenting(context: PresentContext, id: string): Promise<boolean> {
  const question = await questionNamed(context.library, id);
  if (question?.fields.lifecycle !== "open") return false;
  return releaseLease({ db: await context.log.leases(), key: keyOf(context.project, id), session: context.session });
}

export async function presentersOf(log: ClaimContext["log"], project: string, questions: readonly Question[]): Promise<Map<string, Presenter>> {
  if (questions.length === 0) return new Map();
  const db = await log.leases();
  const standing = (await Promise.all(questions.map(async (question) =>
    (await queueOf(db, keyOf(project, question.id))).map((entry) => ({ question, entry })),
  ))).flat();
  if (standing.length === 0) return new Map();
  const sessions = await readSessions(log, project, { of: [...new Set(standing.flatMap(({ entry }) => entry.session === undefined ? [] : [entry.session]))] });
  const live = new Map(sessions.filter((one) => (one.state === "working" || one.state === "waiting") && one.closeOut === undefined).map((one) => [one.session, one]));
  const presented = new Map<string, Presenter>();
  for (const { question, entry } of standing) {
    const session = entry.session;
    const presenting = session === undefined ? undefined : live.get(session);
    if (question.fields.lifecycle !== "open" || session === undefined || presenting === undefined) {
      await dropStale(() => session === undefined ? releaseLease(db, entry.ticket) : releaseLease({ db, key: entry.key, session }));
      continue;
    }
    presented.set(question.id, { session, label: presenting.label, since: entry.since.toISOString() });
  }
  return presented;
}

async function dropStale(drop: () => Promise<unknown>): Promise<void> {
  try {
    await drop();
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "42501") throw error;
  }
}

async function liveSession(log: ClaimContext["log"], project: string, session: string | undefined): Promise<boolean> {
  if (session === undefined) return false;
  return (await readSessions(log, project, { of: [session] })).some((one) => (one.state === "working" || one.state === "waiting") && one.closeOut === undefined);
}

async function questionNamed(library: Library, id: string): Promise<Question | undefined> {
  const record = await library.get(id);
  return isQuestion(record) ? record : undefined;
}
