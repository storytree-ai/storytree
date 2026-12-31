import { z } from "zod";

import type { Library, SchemaRecord, StoryRecordKind } from "@storytree/library";

const nonEmpty = z.string().min(1);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "a day is YYYY-MM-DD")
  .refine((text) => {
    const at = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(text);
  }, "a day is a real day");

const DRILL_LAYERS = ["test-writer", "builder", "lint", "tests", "mutation", "test-reviewer", "code-reviewer", "ci-linux", "ci-windows"] as const;
type DrillLayer = (typeof DRILL_LAYERS)[number];
const DRILL_FIXERS: Readonly<Record<DrillLayer | "none", "test-writer" | "builder" | "watcher-fix-session" | "escaped">> = {
  "test-writer": "builder",
  builder: "builder",
  lint: "builder",
  tests: "builder",
  mutation: "test-writer",
  "test-reviewer": "test-writer",
  "code-reviewer": "builder",
  "ci-linux": "watcher-fix-session",
  "ci-windows": "watcher-fix-session",
  none: "escaped",
};

const schema = z
  .object({
    title: nonEmpty,
    description: nonEmpty,
    links: z.array(z.string()).optional(),
    pattern: nonEmpty,
    plant: z.object({ story: nonEmpty, capability: nonEmpty, file: nonEmpty, shape: nonEmpty }).strict(),
    mode: z.enum(["defect", "task"]),
    layers: z.array(z.object({ layer: z.enum(DRILL_LAYERS), result: z.enum(["caught", "missed", "not-run"]), evidence: nonEmpty }).strict()),
    caughtBy: z.enum([...DRILL_LAYERS, "none"]),
    fixer: z.enum(["test-writer", "builder", "watcher-fix-session", "escaped"]),
    sameModel: z.boolean().optional(),
    session: nonEmpty,
    date: day,
  })
  .strict()
  .superRefine((fields, context) => {
    const inOrder = fields.layers.length === DRILL_LAYERS.length && fields.layers.every((row, at) => row.layer === DRILL_LAYERS[at]);
    if (!inOrder) {
      context.addIssue({ code: "custom", path: ["layers"], message: `a drill gives each layer's result once, in the fixed order: ${DRILL_LAYERS.join(", ")}` });
    }
    const resultOf = (layer: DrillLayer) => fields.layers.find((row) => row.layer === layer)?.result;
    if (inOrder && resultOf("ci-windows") !== "not-run") {
      context.addIssue({ code: "custom", path: ["layers"], message: "CI's Windows leg is not run in a drill: its result is not-run" });
    }
    if (inOrder && fields.mode === "defect" && (resultOf("test-writer") !== "not-run" || resultOf("builder") !== "not-run")) {
      context.addIssue({ code: "custom", path: ["layers"], message: "a planted defect skips the test writer and the builder: their results are not-run" });
    }
    if (inOrder) {
      const first = fields.layers.find((row) => row.result === "caught")?.layer ?? "none";
      if (fields.caughtBy !== first) {
        context.addIssue({ code: "custom", path: ["caughtBy"], message: `the first layer that caught this drill is ${first}, not ${fields.caughtBy}` });
      }
    }
    const fixer = DRILL_FIXERS[fields.caughtBy];
    if (fields.fixer !== fixer) {
      context.addIssue({ code: "custom", path: ["fixer"], message: `a catch by ${fields.caughtBy} goes to ${fixer}, not ${fields.fixer}` });
    }
    const byReviewer = fields.caughtBy === "test-reviewer" || fields.caughtBy === "code-reviewer";
    if (byReviewer !== (fields.sameModel !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["sameModel"],
        message: byReviewer ? "a reviewer's catch says whether the reviewer was the planter's model (sameModel)" : "only a reviewer's catch carries sameModel",
      });
    }
  });

declare module "@storytree/library" {
  interface RecordSchemas {
    drill: typeof schema;
  }
  interface StoryNoteKinds {
    drill: true;
  }
}

export const drillKinds: readonly StoryRecordKind[] = [
  {
    kind: "drill",
    get declaredIn() { return import.meta.url; },
    version: 1,
    schema,
    note: {
      name: "Red-team drill",
      references: [{ field: "pattern", types: ["escape"], why: "a drill replants a harvested escape pattern" }],
    },
  },
];

export function drillsOf(library: Pick<Library, "list">): Promise<SchemaRecord<"drill">[]> {
  return library.list("drill");
}
