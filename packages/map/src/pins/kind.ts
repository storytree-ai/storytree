import { z } from "zod";

import type { StoryRecordKind } from "@storytree/library";

export const PIN_ICONS = ["cache", "queue", "store", "api", "auth", "config", "job", "events", "search", "logging", "flag"] as const;

export const PIN_LABEL_LIMIT = 40;

const nonEmpty = z.string().min(1);

const schema = z
  .object({
    anchor: z.union([
      z.object({ capability: nonEmpty, part: nonEmpty.optional(), name: nonEmpty.optional() }).strict(),
      z.object({ store: nonEmpty, table: nonEmpty.optional() }).strict(),
    ]),
    icon: z.enum(PIN_ICONS),
    label: nonEmpty.max(PIN_LABEL_LIMIT),
    evidence: nonEmpty,
    commit: z.string().regex(/^[0-9a-f]{7,40}$/, "a commit is 7 to 40 hexadecimal characters"),
    at: nonEmpty,
  })
  .strict();

declare module "@storytree/library" {
  interface RecordSchemas {
    pin: typeof schema;
  }
}

export const pinKinds: readonly StoryRecordKind[] = [{ kind: "pin", version: 1, get declaredIn() { return import.meta.url; }, schema }];
