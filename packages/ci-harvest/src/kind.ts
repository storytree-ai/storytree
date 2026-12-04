import { z } from "zod";

import type { Library, SchemaRecord, StoryRecordKind } from "@storytree/library";

const nonEmpty = z.string().min(1);
const commit = z.string().regex(/^[0-9a-f]{7,40}$/, "a commit, 7 to 40 hex characters");

const replayVerdict = z
  .object({ verdict: z.enum(["passed", "failed", "inconclusive"]), why: nonEmpty.optional() })
  .strict()
  .refine((fields) => fields.verdict === "passed" || fields.why !== undefined, "a failed or inconclusive verdict carries its why");

const schema = z
  .object({
    title: nonEmpty,
    description: nonEmpty,
    links: z.array(z.string()).optional(),
    instance: z
      .object({
        run: z.number().int().min(1).optional(),
        pr: z.number().int().min(1).optional(),
        head: commit.optional(),
        test: nonEmpty.optional(),
        contract: nonEmpty.optional(),
        story: nonEmpty.optional(),
        capability: nonEmpty.optional(),
        escape: z.string().regex(/^increment_/, "the increment carrying the escape link").optional(),
      })
      .strict(),
    caughtAt: z.enum(["ci", "escaped"]),
    reasoning: nonEmpty,
    construct: nonEmpty.optional(),
    elsewhere: nonEmpty.optional(),
    generalises: z.enum(["yes", "no", "local"]).optional(),
    generalisesWhy: nonEmpty.optional(),
    rung: z.enum(["lint", "property", "fault-injection", "learned-break", "reviewer-check", "none"]).optional(),
    rungWhy: nonEmpty.optional(),
    defences: z.array(z.string()).optional(),
    plants: z.array(z.string()).optional(),
    replay: z.object({ commit, check: nonEmpty, driveAgent: replayVerdict, reader: replayVerdict }).strict().optional(),
  })
  .strict()
  .superRefine((fields, context) => {
    if (fields.replay !== undefined && fields.caughtAt !== "escaped") {
      context.addIssue({ code: "custom", path: ["replay"], message: "a replay is recorded only on a pattern that escaped" });
    }
    if (fields.caughtAt === "escaped" && fields.instance.escape === undefined) {
      context.addIssue({ code: "custom", path: ["instance", "escape"], message: "an escaped pattern names the increment carrying its escape link" });
    }
    if (fields.caughtAt === "ci" && fields.instance.run === undefined && fields.instance.pr === undefined) {
      context.addIssue({ code: "custom", path: ["instance"], message: "a pattern CI caught names its run or its pull request" });
    }
    if ((fields.generalises === undefined) !== (fields.generalisesWhy === undefined)) {
      context.addIssue({ code: "custom", path: ["generalisesWhy"], message: 'whether a pattern generalises is judged with its reason: give "generalises" and "generalisesWhy" together' });
    }
    if (fields.generalises === "yes" && (fields.construct === undefined || fields.elsewhere === undefined)) {
      context.addIssue({ code: "custom", path: ["generalises"], message: 'a pattern that generalises names its "construct" and the other places it appears ("elsewhere")' });
    }
    if ((fields.rung === undefined) !== (fields.rungWhy === undefined)) {
      const missing = fields.rung === undefined ? "rung" : "rungWhy";
      context.addIssue({ code: "custom", path: [missing], message: 'a rung is chosen with its reason: give "rung" and "rungWhy" together' });
    }
    if (fields.rung !== undefined && fields.generalises !== "yes") {
      context.addIssue({ code: "custom", path: ["rung"], message: 'a rung is chosen only for a pattern judged to generalise ("generalises" yes)' });
    }
    if (fields.rung !== undefined && fields.rung !== "none" && (fields.defences === undefined || fields.defences.length === 0)) {
      context.addIssue({ code: "custom", path: ["defences"], message: 'a rung other than none names its "defences"' });
    }
  });

declare module "@storytree/library" {
  interface RecordSchemas {
    escape: typeof schema;
  }
  interface StoryNoteKinds {
    escape: true;
  }
}

export const escapeKinds: readonly StoryRecordKind[] = [
  {
    kind: "escape",
    version: 1,
    schema,
    note: {
      name: "Escape pattern",
      namedBy: [{ kind: "drill", field: "pattern", why: "a drill replants a harvested escape pattern" }],
    },
  },
];

export function escapesOf(library: Pick<Library, "list">): Promise<SchemaRecord<"escape">[]> {
  return library.list("escape");
}
