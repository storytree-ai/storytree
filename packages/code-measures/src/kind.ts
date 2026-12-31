import { z } from "zod";

import { SchemaError, type FieldsOf, type Library, type SchemaRecord, type StoryRecordKind } from "@storytree/library";

const nonEmpty = z.string().min(1);

export const STATISTICS = ["latest", "median", "iqr", "mean", "min", "max", "p10", "p25", "p75", "p90"] as const;

export type Statistic = (typeof STATISTICS)[number];

const schema = z
  .object({
    title: nonEmpty,
    description: nonEmpty,
    links: z.array(z.string()).optional(),
    story: nonEmpty,
    base: z.boolean().optional(),
    reads: nonEmpty,
    unit: nonEmpty,
    better: z.enum(["higher", "lower", "neither"]),
    howRead: nonEmpty,
    machine: nonEmpty,
    runs: z.number().int().min(1),
    version: z.number().int().min(1),
    headline: z.array(z.enum(STATISTICS)).min(1).refine((names) => new Set(names).size === names.length, "a statistic is named once").optional(),
    factoryHealth: z.boolean().optional(),
  })
  .strict();

declare module "@storytree/library" {
  interface RecordSchemas {
    measure: typeof schema;
  }
  interface StoryNoteKinds {
    measure: true;
  }
}

const MEASURE_READING = ["reads", "howRead", "unit", "better", "machine", "runs", "base", "story"] as const;

function refuseUnversionedEdit(note: SchemaRecord, change: Readonly<Record<string, unknown>>): void {
  const before = note.fields as FieldsOf<"measure">;
  const version = "version" in change ? change.version : before.version;
  const raised = typeof version === "number" && version > before.version;
  if (typeof version === "number" && version < before.version) {
    throw new SchemaError("measure", [{ field: "version", problem: `measure ${note.id} is at version ${before.version}: its version never falls, not to ${version}` }]);
  }
  const changed = MEASURE_READING.filter((field) => field in change && change[field] !== before[field]);
  if (changed.length > 0 && !raised) {
    throw new SchemaError("measure", [{ field: "version", problem: `changing what measure ${note.id} reads (${changed.map((field) => JSON.stringify(field)).join(", ")}) raises its version above ${before.version}` }]);
  }
}

export const measureKinds: readonly StoryRecordKind[] = [
  {
    kind: "measure",
    get declaredIn() { return import.meta.url; },
    version: 1,
    schema,
    note: {
      name: "Measure",
      shelf: "story",
      references: [{ field: "story", types: ["story"], why: "a measure is of the story whose package reads it" }],
      checkEdit: refuseUnversionedEdit,
    },
  },
];

function oldestFirst(a: SchemaRecord, b: SchemaRecord): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

export async function measuresOf(library: Pick<Library, "list">, story?: string): Promise<SchemaRecord<"measure">[]> {
  const measures = (await library.list("measure")).sort(oldestFirst);
  return story === undefined ? measures : measures.filter(({ fields }) => fields.story === story);
}
