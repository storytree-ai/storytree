import type { Library, Precheck, RecordType } from "@storytree/library";

export type PrecheckReading = { readonly work: boolean; readonly found: string };

type FeedbackStatus = { readonly fields: { readonly status?: unknown } };

export async function questionsToPrep(library: Library): Promise<{ readonly toPrep: readonly string[]; readonly toScore: readonly string[] }> {
  const [questions, predictions] = await Promise.all([library.list("question"), library.list("prediction")]);
  const unprepped = questions.filter(({ fields }) => fields.lifecycle === "open" && (fields.prep === undefined || fields.prep.editedAt !== undefined));
  const views = await Promise.all([...new Set(unprepped.map(({ fields }) => fields.arc))].map((arc) => library.arcView(arc)));
  const active = new Set(views.flatMap((view) => (view?.state === "active" ? [view.arc.id] : [])));
  const toPrep = unprepped.filter(({ fields }) => active.has(fields.arc)).map(({ id }) => id);
  const predicted = new Set(predictions.map(({ fields }) => fields.question));
  const toScore = questions.filter(({ id, fields }) => fields.lifecycle === "settled" && fields.score === undefined && predicted.has(id)).map(({ id }) => id);
  return { toPrep, toScore };
}

const READS: Readonly<Record<Precheck, (library: Library) => Promise<PrecheckReading>>> = {
  async "feedback-waiting"(library) {
    const waiting = ((await library.list("feedback" as RecordType)) as readonly FeedbackStatus[]).filter((note) => note.fields.status === "new").length;
    return waiting === 0 ? { work: false, found: "no feedback note waits to be routed" } : { work: true, found: `${waiting} feedback note${waiting === 1 ? "" : "s"} wait${waiting === 1 ? "s" : ""} to be routed` };
  },
  async "questions-to-prep"(library) {
    const { toPrep, toScore } = await questionsToPrep(library);
    if (toPrep.length + toScore.length === 0) return { work: false, found: "no question waits to be prepped or scored" };
    const named = (ids: readonly string[], what: string): string[] => (ids.length === 0 ? [] : [`${ids.length} question${ids.length === 1 ? "" : "s"} to ${what} (${ids.join(", ")})`]);
    return { work: true, found: [...named(toPrep, "prep"), ...named(toScore, "score")].join(" and ") };
  },
};

export function readPrecheck(precheck: Precheck, library: Library): Promise<PrecheckReading> {
  return READS[precheck](library);
}
