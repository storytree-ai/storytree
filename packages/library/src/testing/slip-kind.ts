import { z } from "zod";

import type { StoryRecordKind } from "../records/index.js";

export const SLIP_NAMED_STATE = "a slip's state is never named: filing makes it open, and settling it or rewriting it moves it";

const nonEmpty = z.string().min(1);

export const slip: StoryRecordKind = {
  kind: "slip",
  version: 1,
  schema: z.object({
    title: nonEmpty,
    description: nonEmpty,
    detail: nonEmpty,
    state: z.enum(["open", "done", "dropped"]),
    settledBy: nonEmpty.optional(),
  }).strict(),
  note: {
    name: "Slip",
    captured: { command: "storytree slip new", tool: "record_slip" },
    history: true,
    unlinked: "a slip",
    state: { field: "state", settled: ["done", "dropped"] },
    linkedBy: ["settledBy"],
    filed(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
      if ("state" in fields) throw new RangeError(SLIP_NAMED_STATE);
      return { ...fields, state: "open" };
    },
    edited(before: Readonly<Record<string, unknown>>, edit: Readonly<Record<string, unknown>>): Record<string, unknown> {
      if ("state" in edit) throw new RangeError(SLIP_NAMED_STATE);
      if (typeof edit["settledBy"] === "string") return { ...edit, state: "done" };
      if (before["state"] === "done" && "detail" in edit) return { ...edit, state: "open", settledBy: undefined };
      return edit;
    },
  },
};

export interface FiledSlip {
  readonly id: string;
  readonly type: string;
  readonly fields: Record<string, unknown>;
}

type SlipWriter =
  | { createStoryRecord(kind: never, fields: never): Promise<unknown> }
  | { create(kind: never, fields: never): Promise<unknown> };

export const slipFields = (title: string, more: Readonly<Record<string, unknown>> = {}): Record<string, unknown> => ({
  title,
  description: `${title}, in one line.`,
  detail: `${title}, in full.`,
  ...more,
});

export async function fileSlip(library: SlipWriter, title: string, more: Readonly<Record<string, unknown>> = {}): Promise<FiledSlip> {
  const fields = { state: "open", ...slipFields(title, more) } as never;
  return await ("createStoryRecord" in library ? library.createStoryRecord("slip" as never, fields) : library.create("slip" as never, fields)) as FiledSlip;
}
