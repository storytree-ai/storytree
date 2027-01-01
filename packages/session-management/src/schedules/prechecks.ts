import type { Library, Precheck, RecordType, Storytree } from "@storytree/library";
import { leaveReplaced, prepCurrent, workRecords } from "@storytree/work-records";

import type { NamedLibrary } from "./pool-record.js";

export type PrecheckReading = { readonly work: boolean; readonly found: string };

type FeedbackStatus = { readonly fields: { readonly status?: unknown } };

type ToPrep = { readonly toPrep: readonly string[]; readonly toScore: readonly string[] };

async function questionsIn(library: Library): Promise<ToPrep> {
  const [questions, predictions] = await Promise.all([workRecords(library).listQuestions(), workRecords(library).listPredictions()]);
  const unprepped = leaveReplaced(questions).filter((question) => question.fields.lifecycle === "open" && !prepCurrent(question));
  const views = await Promise.all([...new Set(unprepped.map(({ fields }) => fields.arc))].map((arc) => workRecords(library).arcView(arc)));
  const active = new Set(views.flatMap((view) => (view?.state === "active" ? [view.arc.id] : [])));
  const toPrep = unprepped.filter(({ fields }) => active.has(fields.arc)).map(({ id }) => id);
  const predicted = new Set(predictions.map(({ fields }) => fields.question));
  const toScore = questions.filter(({ id, fields }) => fields.lifecycle === "settled" && fields.score === undefined && predicted.has(id)).map(({ id }) => id);
  return { toPrep, toScore };
}

export async function questionsToPrep(library: Library, others: readonly NamedLibrary[] = []): Promise<ToPrep> {
  const own = await questionsIn(library);
  const rest = await Promise.all(others.map(async ({ project, library: other }) => {
    const found = await questionsIn(other);
    const qualified = (ids: readonly string[]): string[] => ids.map((id) => `${project}:${id}`);
    return { toPrep: qualified(found.toPrep), toScore: qualified(found.toScore) };
  }));
  return { toPrep: [...own.toPrep, ...rest.flatMap((one) => one.toPrep)], toScore: [...own.toScore, ...rest.flatMap((one) => one.toScore)] };
}

type Server = Pick<Storytree, "ownDatabase">;

const READS: Readonly<Record<Precheck, (library: Library, others: readonly NamedLibrary[], server: Server | undefined) => Promise<PrecheckReading>>> = {
  async "feedback-waiting"(library) {
    const waiting = ((await library.list("feedback" as RecordType)) as readonly FeedbackStatus[]).filter((note) => note.fields.status === "new").length;
    return waiting === 0 ? { work: false, found: "no feedback note waits to be routed" } : { work: true, found: `${waiting} feedback note${waiting === 1 ? "" : "s"} wait${waiting === 1 ? "s" : ""} to be routed` };
  },
  async "questions-to-prep"(library, others) {
    const { toPrep, toScore } = await questionsToPrep(library, others);
    if (toPrep.length + toScore.length === 0) return { work: false, found: "no question waits to be prepped or scored" };
    const named = (ids: readonly string[], what: string): string[] => (ids.length === 0 ? [] : [`${ids.length} question${ids.length === 1 ? "" : "s"} to ${what} (${ids.join(", ")})`]);
    return { work: true, found: [...named(toPrep, "prep"), ...named(toScore, "score")].join(" and ") };
  },
  async "app-errors-waiting"(_library, _others, server) {
    const unreadable = (why: string): PrecheckReading => ({ work: true, found: `the app's error table could not be read: ${why}` });
    if (server === undefined) return unreadable("this call has no library server");
    try {
      const pool = await server.ownDatabase("storytree-app-errors");
      const { rows } = await pool.query<{ waiting: number }>("SELECT count(*)::int AS waiting FROM main_errors e WHERE coalesce((to_jsonb(e)->>'waiting')::boolean, true)");
      const waiting = rows[0]!.waiting;
      return waiting === 0 ? { work: false, found: "no app error waits for an outcome" } : { work: true, found: `${waiting} app error record${waiting === 1 ? " waits" : "s wait"} for an outcome` };
    } catch (error) {
      if ((error as { code?: unknown }).code === "42P01") return { work: false, found: "no app error is recorded" };
      return unreadable(error instanceof Error ? error.message : String(error));
    }
  },
};

export function readPrecheck(precheck: Precheck, library: Library, others: readonly NamedLibrary[] = [], server?: Server): Promise<PrecheckReading> {
  return READS[precheck](library, others, server);
}
