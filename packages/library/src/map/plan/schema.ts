import { z } from "zod";

import { ids, nonEmpty } from "../../records/rules/fields.js";
import type { UpgradeStep } from "../../records/index.js";

const repositoryName = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "a repository is written owner/name");

const guardrails = z.array(z.object({ check: nonEmpty, trigger: z.enum(["change", "release"]) }).strict()).optional();

export const STORE_LINK_DIRECTIONS = ["read", "write", "both", "unknown"] as const;

const storeLink = z
  .object({ store: nonEmpty, table: nonEmpty, direction: z.enum(STORE_LINK_DIRECTIONS), cites: z.array(z.string().regex(/^\S.*:[1-9]\d*$/, "a cite is a file and its line, file:line")).min(1) })
  .strict();

export const CONTRACT_PROOFS = ["test-criterion", "agentic-user-acceptance-testing", "observability-as-proof"] as const;

export const FRESHNESS = /^([1-9]\d*)([hd])$/;

const contractProof = z.union([
  z.object({ by: z.enum(["test-criterion", "agentic-user-acceptance-testing"]), reason: nonEmpty }).strict(),
  z.object({ by: z.literal("observability-as-proof"), reason: nonEmpty, freshness: z.string().regex(FRESHNESS, "a whole number of hours or days, as 36h or 2d"), watcher: nonEmpty }).strict(),
]);

export const PLAN_TYPES: ReadonlySet<string> = new Set(["story", "capability", "contract", "edge"]);

const pendingHead = { record: nonEmpty, type: z.enum(["story", "capability", "contract", "edge"]), base: z.number().int().min(0) };
export const pendingChange = z.union([
  z.object({ ...pendingHead, before: z.record(z.string(), z.unknown()), after: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ ...pendingHead, retire: nonEmpty }).strict(),
]);

export const PLAN_RECORD_SCHEMAS = {
  anchor: z.object({ what: nonEmpty.optional(), audience: nonEmpty.optional() }).strict(),
  prCutover: z.object({ at: z.iso.datetime(), repository: repositoryName, before: repositoryName.nullable() }).strict(),
  story: z
    .object({
      title: nonEmpty,
      description: z.string().optional(),
      text: z.string().optional(),
      mapped: z.object({ from: nonEmpty, package: nonEmpty, folders: z.array(nonEmpty) }).strict().optional(),
      folders: z.array(nonEmpty).optional(),
      plugin: nonEmpty.optional(),
      guardrails,
    })
    .strict(),
  capability: z
    .object({
      title: nonEmpty,
      story: z.string(),
      description: z.string().optional(),
      text: z.string().optional(),
      dependsOn: ids.optional(),
      proposed: z.boolean(),
      parent: nonEmpty.optional(),
      covers: z.array(nonEmpty).min(1).optional(),
      storeLinks: z.array(storeLink).min(1).optional(),
      guardrails,
    })
    .strict(),
  edge: z.object({ from: z.string(), to: z.string(), description: z.string().optional() }).strict(),
  contract: z
    .object({
      title: nonEmpty,
      capability: z.string().optional(),
      edge: z.string().optional(),
      description: z.string().optional(),
      provedBy: z.array(nonEmpty).min(1).optional(),
      proof: contractProof.optional(),
    })
    .strict()
    .superRefine((fields, context) => {
      if (fields.capability === undefined && fields.edge === undefined) {
        context.addIssue({ code: "custom", path: ["capability"], message: 'missing required field "capability"' });
      } else if (fields.capability !== undefined && fields.edge !== undefined) {
        context.addIssue({ code: "custom", path: ["edge"], message: 'a contract names "capability" or "edge", never both' });
      }
    }),
} as const;

export const PLAN_SCHEMA_VERSIONS: Readonly<Record<keyof typeof PLAN_RECORD_SCHEMAS, number>> = {
  story: 2,
  capability: 2,
  contract: 1,
  edge: 1,
  anchor: 1,
  prCutover: 1,
};

export const PLAN_UPGRADES: readonly UpgradeStep[] = [
  {
    type: "capability",
    from: 1,
    name: "capability-proposed",
    reads: [],
    up: (fields) => ({ ...fields, proposed: true }),
  },
  {
    type: "story",
    from: 1,
    name: "story-risk-retired",
    reads: ["risk"],
    up: ({ risk: _risk, ...fields }) => fields,
  },
];
