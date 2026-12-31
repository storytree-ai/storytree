import { z } from "zod";

import type { FieldsOf, Library, SchemaRecord, StoryRecordKind } from "@storytree/library";

const nonEmpty = z.string().min(1);
const ids = z.array(z.string());
const head = { title: nonEmpty, description: nonEmpty, links: ids.optional() };

export const FRICTION_STATES = ["open", "routed", "resolved", "dismissed"] as const;
export type FrictionState = (typeof FRICTION_STATES)[number];

export function judgedState(route: string, dischargedBy: string | undefined): FrictionState {
  if (route === "nothing") return "dismissed";
  return dischargedBy === undefined ? "routed" : "resolved";
}

const RESTEER_MODES = [
  "disobey-task-specification",
  "disobey-role-specification",
  "step-repetition",
  "loss-of-conversation-history",
  "unaware-of-termination-conditions",
  "conversation-reset",
  "fail-to-ask-for-clarification",
  "task-derailment",
  "information-withholding",
  "ignored-other-agents-input",
  "reasoning-action-mismatch",
  "premature-termination",
  "no-or-incomplete-verification",
  "incorrect-verification",
  "tool-defect",
  "environment-defect",
  "missing-capability",
  "data-model-gap",
  "no-mast-home",
] as const;

const provenance = z
  .object({ branch: nonEmpty, date: nonEmpty, source: z.enum(["retro", "run-analysis"]) })
  .strict();

const frictionSchema = z
  .object({
    ...head,
    statement: nonEmpty,
    evidence: nonEmpty,
    impact: nonEmpty,
    state: z.enum(FRICTION_STATES),
    route: z.enum(["adr", "tool", "principle", "guardrail", "process", "definition", "edit-existing", "nothing"]).optional(),
    routeReason: nonEmpty.optional(),
    provenance: provenance.optional(),
    reinforcedBy: z.array(z.object({ branch: nonEmpty, date: nonEmpty, evidence: nonEmpty }).strict()).optional(),
    dischargedBy: nonEmpty.optional(),
    increment: nonEmpty.optional(),
    from: z.object({ project: nonEmpty, increment: nonEmpty.optional() }).strict().optional(),
    lease: z.object({ holder: nonEmpty, until: nonEmpty }).strict().optional(),
    lookup: z.union([z.literal("none"), z.object({ shown: ids, noneMatch: z.boolean() }).strict()]).optional(),
  })
  .strict();

const resteerSchema = z
  .object({
    ...head,
    doing: nonEmpty,
    redirect: nonEmpty,
    evidence: nonEmpty,
    selfReport: nonEmpty.optional(),
    disposition: z.enum(["defect", "taste"]),
    dispositionBy: z.enum(["owner", "agent"]),
    mode: z.enum(RESTEER_MODES).optional(),
    provenance: provenance.optional(),
    increment: nonEmpty.optional(),
  })
  .strict()
  .superRefine((fields, context) => {
    if (fields.disposition === "defect" && fields.mode === undefined) {
      context.addIssue({
        code: "custom",
        path: ["mode"],
        message: 'a re-steer marked "defect" needs field "mode", its failure mode ("no-mast-home" when none describes it)',
      });
    }
  });

declare module "@storytree/library" {
  interface RecordSchemas {
    friction: typeof frictionSchema;
    resteer: typeof resteerSchema;
  }
  interface StoryNoteKinds {
    friction: "state";
    resteer: true;
  }
}

const UNNAMED_STATE = "a friction report's state is never named: filing makes it open, and routing, a recurrence or closing the increment that remedies it moves it (ADR-1016 D2)";

type FrictionEdit = { [F in keyof FieldsOf<"friction">]?: FieldsOf<"friction">[F] | undefined };

function frictionMove(before: FieldsOf<"friction">, edit: FrictionEdit): FrictionEdit {
  const after = { ...before, ...edit };
  const recurred = (after.reinforcedBy?.length ?? 0) > (before.reinforcedBy?.length ?? 0);
  if (recurred && (before.state === "resolved" || before.state === "dismissed")) {
    return { ...edit, state: "open", route: undefined, routeReason: undefined, dischargedBy: undefined };
  }
  if (!("route" in edit) && !("dischargedBy" in edit)) return edit;
  return { ...edit, state: after.route === undefined ? "open" : judgedState(after.route, after.dischargedBy) };
}

export const frictionKinds: readonly StoryRecordKind[] = [
  {
    kind: "friction",
    get declaredIn() { return import.meta.url; },
    version: 2,
    schema: frictionSchema,
    upgrades: [
      {
        from: 1,
        name: "friction-state",
        reads: ["route", "dischargedBy"],
        up: (fields) => ({
          ...fields,
          state: typeof fields["route"] === "string"
            ? judgedState(fields["route"], typeof fields["dischargedBy"] === "string" ? fields["dischargedBy"] : undefined)
            : "open",
        }),
      },
    ],
    note: {
      name: "Friction",
      captured: { command: "storytree friction new", tool: "record_friction" },
      history: true,
      unlinked: "friction",
      state: { field: "state", settled: ["resolved", "dismissed"] },
      linkedBy: ["dischargedBy"],
      filed(fields) {
        if ("state" in fields) throw new RangeError(UNNAMED_STATE);
        return { ...fields, state: "open" };
      },
      edited(before, edit) {
        if ("state" in edit) throw new RangeError(UNNAMED_STATE);
        return frictionMove(before as FieldsOf<"friction">, edit as FrictionEdit);
      },
    },
  },
  {
    kind: "resteer",
    get declaredIn() { return import.meta.url; },
    version: 1,
    schema: resteerSchema,
    note: {
      name: "Re-steer",
      captured: { command: "storytree resteer new", tool: "record_resteer" },
      history: true,
      unlinked: "a re-steer",
    },
  },
];

export function frictionRecords(library: Pick<Library, "list">): Promise<SchemaRecord<"friction">[]> {
  return library.list("friction");
}
