import { z } from "zod";

import { day, ids, nonEmpty } from "../records/rules/fields.js";
import type { UpgradeStep } from "../records/index.js";

export const INCREMENT_STATUSES = ["proposal", "active", "closed"] as const;

const waits = z.array(z.object({ on: z.string(), reason: nonEmpty }).strict()).optional();

const waitsFor = z
  .array(
    z
      .object({
        releaser: z.enum(["owner", "event"]),
        note: nonEmpty,
        checkBack: day.optional(),
        why: nonEmpty.optional(),
        rank: z.number().int().min(1).optional(),
        reviewed: z.union([day, z.iso.datetime()]).optional(),
        merged: z.number().int().min(1).optional(),
      })
      .strict()
      .superRefine(({ releaser, checkBack, why, rank, reviewed, merged }, context) => {
        if (releaser === "event" && checkBack === undefined) context.addIssue({ code: "custom", path: ["checkBack"], message: "an event wait needs a check-back day" });
        if (releaser === "owner" && checkBack !== undefined) context.addIssue({ code: "custom", path: ["checkBack"], message: "an owner wait takes no check-back day" });
        if (releaser === "event" && (why !== undefined || rank !== undefined || reviewed !== undefined || merged !== undefined)) context.addIssue({ code: "custom", path: ["releaser"], message: "only an owner wait carries a why, a rank, a review day or a merged pull request" });
      }),
  )
  .refine((list) => new Set(list.map(({ releaser }) => releaser)).size === list.length, "at most one wait per releaser")
  .optional();

const pendingHead = { record: nonEmpty, type: z.enum(["story", "capability", "contract", "edge"]), base: z.number().int().min(0) };
const pendingChange = z.union([
  z.object({ ...pendingHead, before: z.record(z.string(), z.unknown()), after: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ ...pendingHead, retire: nonEmpty }).strict(),
]);

export const VERDICTS = ["match", "match-with-changes", "different", "rejected"] as const;

export const FYI_REASONS = ["stuck", "broken", "costing", "asked"] as const;

export const WORK_RECORD_SCHEMAS = {
  arc: z
    .object({
      title: nonEmpty,
      description: z.string().optional(),
      stories: ids.optional(),
      intent: nonEmpty,
      endState: nonEmpty,
      rules: nonEmpty.optional(),
      links: ids.optional(),
      parked: z.literal(true).optional(),
      parkedUntil: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "a wake day is YYYY-MM-DD")
        .refine((day) => new Date(`${day}T00:00:00Z`).toISOString().startsWith(day), "a wake day is a real day")
        .optional(),
      priority: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
      waits,
    })
    .strict(),
  increment: z
    .object({
      arc: z.string(),
      title: nonEmpty,
      objective: nonEmpty,
      body: nonEmpty,
      rules: nonEmpty.optional(),
      leavesOut: ids.optional(),
      status: z.enum(INCREMENT_STATUSES),
      parked: nonEmpty.optional(),
      capabilities: ids.optional(),
      noneNeeded: nonEmpty.refine((reason) => reason.trim() !== "", "a none-needed reason is nonblank").optional(),
      fixesTest: nonEmpty.optional(),
      links: ids.optional(),
      remedies: ids.optional(),
      overtakes: z
        .array(z.object({ increment: z.string(), extent: z.enum(["whole", "part"]), noLongerHolds: nonEmpty.refine((line) => line.trim() !== "", "what no longer holds is nonblank") }).strict())
        .refine((list) => new Set(list.map(({ increment }) => increment)).size === list.length, "overtakes names each earlier increment once")
        .optional(),
      waits,
      waitsFor,
      heldOn: ids.optional(),
      machine: nonEmpty.optional(),
      estimateHours: z.number().positive().optional(),
      pool: z.literal("never").optional(),
      pending: z.array(pendingChange).optional(),
      escape: z
        .union([
          z
            .object({
              causedBy: z.string().regex(/^#?\d+$|^increment_/, "a pull request (#123) or an increment"),
              commit: z.string().regex(/^[0-9a-f]{7,40}$/, "a merge commit, 7 to 40 hex characters").optional(),
              story: z.string(),
            })
            .strict(),
          z.literal("none"),
        ])
        .optional(),
      outcome: z
        .object({
          date: nonEmpty,
          pr: nonEmpty.optional(),
          note: nonEmpty.optional(),
          disposition: z.enum(["landed", "failed", "withdrawn"]),
        })
        .strict()
        .optional(),
    })
    .strict()
    .superRefine((fields, context) => {
      const problem = (path: string[], message: string): void => context.addIssue({ code: "custom", path, message });
      if ((fields.capabilities?.length ?? 0) > 0 && fields.noneNeeded !== undefined) {
        problem(["noneNeeded"], 'fields "noneNeeded" and "capabilities" cannot both be set: give a nonempty capabilities prediction or an explicit none-needed reason');
      }
      if (fields.status === "proposal" && fields.parked === undefined) {
        problem(["parked"], 'a proposal needs field "parked", the time it was queued');
      }
      if (fields.status === "closed" && fields.outcome === undefined) {
        problem(["outcome"], 'a closed increment needs field "outcome": how it closed');
      }
      if (fields.status !== "closed" && fields.outcome !== undefined) {
        problem(["outcome"], `an increment that is ${fields.status}, not closed, has no "outcome" yet`);
      }
      const outcome = fields.outcome;
      if (outcome !== undefined && outcome.pr === undefined && outcome.note === undefined && fields.parked !== undefined) {
        problem(["outcome"], 'a close with no pull request needs a "note" saying why it closed');
      }
    }),
  question: z
    .object({
      arc: z.string(),
      title: nonEmpty,
      stakes: nonEmpty,
      statement: nonEmpty,
      context: nonEmpty,
      options: nonEmpty,
      analogy: nonEmpty.optional(),
      diagram: nonEmpty.optional(),
      recommendation: nonEmpty.optional(),
      links: ids.optional(),
      unbuilt: ids.optional(),
      lifecycle: z.enum(["open", "settled"]),
      answer: nonEmpty.optional(),
      settledAt: nonEmpty.optional(),
      settledBy: z.string().optional(),
      verifiedAt: nonEmpty.optional(),
      leaseDays: z.number().int().positive().optional(),
      replaces: ids.optional(),
      answers: nonEmpty.optional(),
      presenting: z.object({ session: nonEmpty, since: nonEmpty }).strict().optional(),
      prep: z
        .object({ at: nonEmpty, stance: z.enum(["agrees", "differs", "retire"]), reason: nonEmpty.optional(), editedAt: nonEmpty.optional() })
        .strict()
        .superRefine((prep, context) => {
          if (prep.stance !== "agrees" && prep.reason === undefined) {
            context.addIssue({ code: "custom", path: ["reason"], message: `a prep mark that ${prep.stance === "differs" ? "differs from the raiser" : "proposes retiring it"} needs field "reason": why` });
          }
        })
        .optional(),
      retiredByPrep: z.object({ rule: nonEmpty, why: nonEmpty, at: nonEmpty }).strict().optional(),
      score: z.object({ prediction: z.enum(VERDICTS).optional(), recommendation: z.enum(VERDICTS).optional(), by: nonEmpty, at: nonEmpty }).strict().optional(),
    })
    .strict()
    .superRefine((fields, context) => {
      const problem = (path: string[], message: string): void => context.addIssue({ code: "custom", path, message });
      if (fields.lifecycle === "settled") {
        if (fields.answer === undefined) problem(["answer"], 'a settled question needs field "answer": the owner\'s answer');
        if (fields.settledAt === undefined) problem(["settledAt"], 'a settled question needs field "settledAt": when it was settled');
        if (fields.presenting !== undefined) problem(["presenting"], "a settled question is no longer being put to the owner");
      } else {
        for (const field of ["answer", "settledAt", "settledBy", "score", "unbuilt"] as const) {
          if (fields[field] !== undefined) problem([field], `an open question has no "${field}" yet`);
        }
      }
    }),
  prediction: z
    .object({
      question: z.string(),
      pick: z.union([z.number().int().positive(), z.enum(["retire", "defer"])]),
      confidence: z.enum(["high", "medium", "low"]),
      why: nonEmpty,
      at: nonEmpty,
    })
    .strict(),
  fyi: z.object({ reason: z.enum(FYI_REASONS).optional(), title: nonEmpty, what: nonEmpty, at: nonEmpty, about: nonEmpty, by: nonEmpty, heardAt: nonEmpty.optional(), arc: nonEmpty.optional(), carries: z.number().int().min(2).optional(), replaces: ids.optional(), answers: nonEmpty.optional() }).strict(),
} as const;

export const WORK_SCHEMA_VERSIONS: Readonly<Record<keyof typeof WORK_RECORD_SCHEMAS, number>> = {
  arc: 2,
  increment: 4,
  question: 1,
  prediction: 1,
  fyi: 1,
};

export const WORK_UPGRADES: readonly UpgradeStep[] = [
  {
    type: "arc",
    from: 1,
    name: "arc-intent-and-end-state",
    reads: ["description", "title"],
    up: (fields) => ({
      ...fields,
      intent: typeof fields["description"] === "string" && fields["description"] !== "" ? fields["description"] : fields["title"],
      endState: "Not recorded: this arc was written before arcs carried an end state.",
    }),
  },
  {
    type: "increment",
    from: 1,
    name: "increment-ready-retired",
    reads: ["status"],
    up: (fields) => (fields["status"] === "ready" ? { ...fields, status: "proposal" } : fields),
  },
  {
    type: "increment",
    from: 2,
    name: "increment-capabilities-list",
    reads: ["touches", "links"],
    up: ({ touches, ...fields }) => {
      if (!Array.isArray(touches)) return fields;
      const named = touches.filter((id): id is string => typeof id === "string");
      const capabilities = named.filter((id) => id.startsWith("capability_"));
      const others = named.filter((id) => !id.startsWith("capability_"));
      const links = [...new Set([...(Array.isArray(fields["links"]) ? (fields["links"] as string[]) : []), ...others])];
      return { ...fields, ...(capabilities.length === 0 ? {} : { capabilities }), ...(links.length === 0 ? {} : { links }) };
    },
  },
  {
    type: "increment",
    from: 3,
    name: "increment-risk-retired",
    reads: ["risk"],
    up: ({ risk: _risk, ...fields }) => fields,
  },
];
