import type { Library } from "@storytree/library";

export interface Enforced {
  readonly id: string;
  readonly kind?: string;
  readonly title?: string;
}

export type Slice = "code" | "test" | "plan";

const PLAN_DECISION = { id: "decision_181eb2645edf", title: "A plan slice is reviewed when a lane claims an increment" } as const;

const TEST_PRINCIPLE = { id: "principle_049430a6e917", title: "Test creation principles" } as const;

export interface Check {
  readonly id: string;
  readonly title: string;
  readonly question: string;
  readonly enforces: readonly Enforced[];
  readonly graduated?: readonly Graduated[];
  readonly projects?: readonly string[];
  readonly slice: Slice;
}

export interface Graduated {
  readonly part: string;
  readonly enforcedBy: string;
  readonly whole?: true | undefined;
  readonly trial?: string | undefined;
  readonly struck?: string | undefined;
  readonly arc?: string | undefined;
}

export function onTrial(part: Graduated): boolean {
  return part.trial !== undefined && part.struck === undefined;
}

export async function checks(library: Library): Promise<Check[]> {
  const live = await library.list("check");
  const ids = [...new Set(live.flatMap((check) => check.fields.enforces))];
  const notes = new Map(await Promise.all(ids.map(async (id) => [id, await library.get(id)] as const)));
  return live.map((check) => {
    const enforces = check.fields.enforces.map((id): Enforced => {
      const note = notes.get(id);
      if (note === null || note === undefined) return { id };
      const fields = note.fields as { title?: string; term?: string };
      return { id, kind: note.type, title: fields.title ?? fields.term ?? id };
    });
    return {
      id: check.id,
      title: check.fields.title,
      question: check.fields.question,
      enforces,
      ...(check.fields.graduated === undefined ? {} : { graduated: check.fields.graduated }),
      ...(check.fields.projects === undefined ? {} : { projects: check.fields.projects }),
      slice: enforces.some(({ id, title }) => id === PLAN_DECISION.id || title?.startsWith(PLAN_DECISION.title)) ? "plan" : enforces.some(({ id, title }) => id === TEST_PRINCIPLE.id || title === TEST_PRINCIPLE.title) ? "test" : "code",
    };
  });
}

export function checksText(reading: readonly Check[]): string {
  if (reading.length === 0) return "No quality control checks are in this library.";
  return [
    `${reading.length} quality control check${reading.length === 1 ? "" : "s"}:`,
    ...reading.flatMap((check) => [
      `  ${check.id}  ${check.title}  (${check.slice} slice)`,
      `    ${check.question}`,
      ...check.enforces.map((note) => `    enforces ${note.id}${note.kind === undefined ? "  (no longer live)" : `  [${note.kind}]  ${note.title}`}`),
      ...(check.graduated ?? []).map((part) => `    graduated${part.whole ? " whole" : ""} to Architecture checks' ${part.enforcedBy}: ${part.part}${partState(part)}`),
    ]),
  ].join("\n");
}

function partState(part: Graduated): string {
  if (part.struck !== undefined) return `  (struck ${part.struck})`;
  return part.trial === undefined ? "" : `  (on trial since ${part.trial})`;
}
