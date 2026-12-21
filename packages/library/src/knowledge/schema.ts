import { z } from "zod";

import { day, ids, nonEmpty } from "../records/rules/fields.js";
import { isTimeZone, parseSchedule, PRECHECKS } from "../records/rules/schedule.js";

const knowledgeHead = { title: nonEmpty, description: nonEmpty, links: ids.optional() };

export const KNOWLEDGE_RECORD_SCHEMAS = {
  definition: z
    .object({
      term: nonEmpty,
      meaning: nonEmpty,
      links: ids.optional(),
    })
    .strict(),
  principle: z
    .object({ ...knowledgeHead, statement: nonEmpty, why: nonEmpty, howToApply: nonEmpty })
    .strict(),
  guardrail: z
    .object({ ...knowledgeHead, statement: nonEmpty, rule: nonEmpty, enforcedBy: nonEmpty, failureMode: nonEmpty })
    .strict(),
  pattern: z
    .object({ ...knowledgeHead, statement: nonEmpty, problem: nonEmpty, approach: nonEmpty, tradeoffs: nonEmpty.optional() })
    .strict(),
  process: z
    .object({
      ...knowledgeHead,
      statement: nonEmpty,
      trigger: nonEmpty,
      steps: nonEmpty,
      surfaces: nonEmpty,
      failureModes: nonEmpty,
      verification: nonEmpty.optional(),
      branchEdges: z.array(z.object({ to: z.string(), label: nonEmpty.optional() }).strict()).optional(),
      skill: z
        .string()
        .max(64)
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "a skill's name is lowercase letters, digits and single hyphens, such as grill-me")
        .optional(),
      schedule: nonEmpty
        .superRefine((text, context) => {
          const read = parseSchedule(text);
          if ("refused" in read) context.addIssue({ code: "custom", message: `field "schedule": ${read.refused}` });
        })
        .optional(),
      timeZone: nonEmpty.refine(isTimeZone, 'field "timeZone" names no time zone this machine knows: it is an IANA name, such as Australia/Sydney').optional(),
      precheck: z.enum(PRECHECKS).optional(),
    })
    .strict()
    .superRefine(({ schedule, timeZone, precheck }, context) => {
      if (timeZone !== undefined && schedule === undefined) context.addIssue({ code: "custom", path: ["timeZone"], message: 'field "timeZone" is for the times of a "schedule", and this process has none' });
      if (precheck !== undefined && schedule === undefined) context.addIssue({ code: "custom", path: ["precheck"], message: 'field "precheck" is checked before a scheduled run, and this process has no "schedule"' });
    }),
  agent: z
    .object({
      ...knowledgeHead,
      oneLine: nonEmpty,
      role: nonEmpty,
      outcome: nonEmpty,
      context: ids.min(1),
      tools: nonEmpty,
      workflow: nonEmpty,
      rules: ids.optional(),
      antiPatterns: ids.optional(),
      escalation: nonEmpty.optional(),
      stepRefs: z.array(z.object({ step: nonEmpty, refs: ids }).strict()).optional(),
      model: z.enum(["inherit", "sonnet", "opus"]).optional(),
      effort: z.enum(["low", "medium", "high", "xhigh"]).optional(),
      aliases: z.array(nonEmpty).optional(),
      allowedTools: z.array(nonEmpty).min(1).optional(),
      skills: z.array(nonEmpty).min(1).optional(),
      omitClaudeMd: z.boolean().optional(),
    })
    .strict(),
  techstack: z
    .object({ ...knowledgeHead, statement: nonEmpty, whatItIs: nonEmpty, whyThis: nonEmpty, constraints: nonEmpty.optional() })
    .strict(),
  check: z
    .object({
      ...knowledgeHead,
      question: nonEmpty,
      enforces: ids.min(1),
      howToAnswer: nonEmpty.optional(),
      examples: nonEmpty.optional(),
      graduated: z
        .array(z.object({ part: nonEmpty, enforcedBy: nonEmpty, whole: z.literal(true).optional(), trial: day.optional(), struck: day.optional(), arc: nonEmpty.optional() }).strict())
        .optional(),
      projects: z.array(nonEmpty).min(1).optional(),
    })
    .strict(),
  research: z.object({ ...knowledgeHead, researched: day, findings: nonEmpty }).strict(),
  experiment: z
    .object({
      ...knowledgeHead,
      arms: z
        .array(
          z.object({
            name: nonEmpty,
            description: nonEmpty,
            denies: z.object({ tools: z.array(nonEmpty), commands: z.array(nonEmpty) }).strict().optional(),
          }).strict(),
        )
        .min(2)
        .refine((arms) => new Set(arms.map(({ name }) => name)).size === arms.length, "no two arms share a name"),
      hypotheses: z.array(nonEmpty).min(1),
      measures: z.array(nonEmpty).min(1),
      criteria: z.object({ helps: nonEmpty, noHelp: nonEmpty, inconclusive: nonEmpty }).strict(),
      budget: nonEmpty,
      stopRules: z.array(nonEmpty).min(1),
      frozen: z.iso.datetime().optional(),
      outcome: nonEmpty.optional(),
    })
    .strict()
    .superRefine((fields, context) => {
      if (fields.outcome !== undefined && fields.frozen === undefined) {
        context.addIssue({ code: "custom", path: ["outcome"], message: "an experiment's outcome is added only once it is frozen" });
      }
    }),
} as const;

export type KnowledgeKind =
  | "principle"
  | "guardrail"
  | "pattern"
  | "process"
  | "agent"
  | "techstack"
  | "check"
  | "research"
  | "experiment";

export const KNOWLEDGE_SCHEMA_VERSIONS: Readonly<Record<keyof typeof KNOWLEDGE_RECORD_SCHEMAS, number>> = {
  definition: 1,
  principle: 1,
  guardrail: 1,
  pattern: 1,
  process: 1,
  agent: 1,
  techstack: 1,
  check: 1,
  research: 1,
  experiment: 1,
};
