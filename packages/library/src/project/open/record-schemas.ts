import type { z } from "zod";

import { declareOwnKinds, handedStoryKinds, handStoryKinds, withPluginKinds, withStoryKinds, type LibrarySchema, type PluginRecordKind, type RecordType, type StoryRecordKind, type UpgradeStep } from "../../records/index.js";
import { PLAN_RECORD_SCHEMAS, PLAN_SCHEMA_VERSIONS, PLAN_UPGRADES } from "../../map/plan/schema.js";
import { WORK_RECORD_SCHEMAS, WORK_SCHEMA_VERSIONS, WORK_UPGRADES } from "../../work/schema.js";
import { HEALTH_RECORD_SCHEMAS, HEALTH_SCHEMA_VERSIONS } from "../../map/health/schema.js";
import { KNOWLEDGE_RECORD_SCHEMAS, KNOWLEDGE_SCHEMA_VERSIONS } from "../../knowledge/schema.js";
import { DECISION_RECORD_SCHEMAS, DECISION_SCHEMA_VERSIONS, DECISION_UPGRADES } from "../../knowledge/decisions/schema.js";
import { handClosingSteps, handedClosingSteps, type ClosingStep } from "../../work/in-flight/closing-steps.js";
import { WORK_KINDS } from "../../work/kinds.js";

export const RECORD_SCHEMAS = {
  ...DECISION_RECORD_SCHEMAS,
  ...PLAN_RECORD_SCHEMAS,
  ...WORK_RECORD_SCHEMAS,
  ...HEALTH_RECORD_SCHEMAS,
  ...KNOWLEDGE_RECORD_SCHEMAS,
} as const satisfies Record<string, z.ZodType>;

export const SCHEMA_VERSIONS: Readonly<Record<keyof typeof RECORD_SCHEMAS, number>> & Readonly<Partial<Record<RecordType, number>>> = {
  ...DECISION_SCHEMA_VERSIONS,
  ...PLAN_SCHEMA_VERSIONS,
  ...WORK_SCHEMA_VERSIONS,
  ...HEALTH_SCHEMA_VERSIONS,
  ...KNOWLEDGE_SCHEMA_VERSIONS,
};

export const UPGRADES: readonly UpgradeStep[] = [...DECISION_UPGRADES, ...PLAN_UPGRADES, ...WORK_UPGRADES];

type Composed = typeof RECORD_SCHEMAS;

declare module "../../records/rules/schema.js" {
  interface RecordSchemas extends Composed {}
}

export const LIBRARY_SCHEMA: LibrarySchema = { versions: SCHEMA_VERSIONS, schemas: RECORD_SCHEMAS, upgrades: UPGRADES };

declareOwnKinds(WORK_KINDS);

export function pluginSchema(kinds: readonly PluginRecordKind[], base: LibrarySchema = LIBRARY_SCHEMA): LibrarySchema {
  return withPluginKinds(base, kinds);
}

export type StoryPart = StoryRecordKind | ClosingStep;

const isKind = (part: StoryPart): part is StoryRecordKind => "kind" in part;

export function useStoryKinds(parts: readonly StoryPart[]): () => void {
  const kinds = parts.filter(isKind);
  const steps = handedClosingSteps();
  handClosingSteps([...steps, ...new Set(parts.filter((part): part is ClosingStep => !isKind(part) && !steps.includes(part)))]);
  const storyKinds = handedStoryKinds();
  const next = [...storyKinds, ...kinds.filter((kind) => !storyKinds.includes(kind))];
  withStoryKinds(LIBRARY_SCHEMA, next);
  handStoryKinds(next);
  return () => {
    handStoryKinds(storyKinds);
    handClosingSteps(steps);
  };
}

export function storySchema(): LibrarySchema {
  return withStoryKinds(LIBRARY_SCHEMA, handedStoryKinds());
}
