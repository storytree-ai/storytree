import { z } from "zod";

import { type FieldsOf, type Library, type SchemaRecord, type StoryRecordKind, type WriteOptions } from "@storytree/library";
import { checkMessageLinks } from "@storytree/work-records";

const nonEmpty = z.string().min(1);

const schema = z
  .object({
    text: nonEmpty,
    surface: nonEmpty,
    story: nonEmpty.optional(),
    selection: nonEmpty.optional(),
    project: nonEmpty.optional(),
    version: nonEmpty,
    window: z.object({ width: z.number().int().nonnegative(), height: z.number().int().nonnegative() }).strict(),
    theme: z.enum(["light", "dark"]),
    at: nonEmpty,
    anchor: z
      .object({
        selector: nonEmpty,
        tag: nonEmpty,
        role: nonEmpty.optional(),
        name: nonEmpty.optional(),
        text: nonEmpty.optional(),
        marks: z.array(nonEmpty),
        components: z.array(nonEmpty).max(6),
        box: z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() }).strict(),
        styles: z.record(z.string(), z.string()),
        html: z.string().max(2048),
        drawn: z
          .object({
            kind: z.enum(["gate", "capability", "island"]),
            story: nonEmpty,
            capability: nonEmpty.optional(),
            between: z.tuple([nonEmpty, nonEmpty]).optional(),
            name: nonEmpty,
            box: z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() }).strict(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    status: z.enum(["new", "routed"]),
    screenshot: z.boolean(),
    crop: z.boolean().optional(),
    route: z.enum(["increment", "question", "closed"]).optional(),
    routedTo: nonEmpty.optional(),
    routeReason: nonEmpty.optional(),
    arc: nonEmpty.optional(),
    replaces: z.array(nonEmpty).optional(),
  })
  .strict()
  .superRefine((fields, context) => {
    const problem = (path: string[], message: string): void => context.addIssue({ code: "custom", path, message });
    if (fields.status === "routed") {
      if (fields.route === undefined) problem(["route"], 'a routed note needs field "route": increment, question or closed');
      if (fields.routeReason === undefined) problem(["routeReason"], 'a routed note needs field "routeReason": why it went there');
      if (fields.route !== "closed" && fields.routedTo === undefined) problem(["routedTo"], `a note routed to a${fields.route === "increment" ? "n" : ""} ${fields.route ?? "work"} needs field "routedTo": its id`);
    } else {
      for (const field of ["route", "routedTo", "routeReason", "arc"] as const) {
        if (fields[field] !== undefined) problem([field], `a new note has no "${field}" yet`);
      }
    }
  });

declare module "@storytree/library" {
  interface RecordSchemas {
    feedback: typeof schema;
  }
}

export const feedbackKinds: readonly StoryRecordKind[] = [{ kind: "feedback", version: 1, get declaredIn() { return import.meta.url; }, schema }];

export interface FeedbackRoute {
  readonly route: NonNullable<FieldsOf<"feedback">["route"]>;
  readonly routedTo?: string;
  readonly arc?: string;
  readonly routeReason: string;
  readonly replaces?: readonly string[];
}

export type FeedbackNote = Omit<FieldsOf<"feedback">, "status" | "screenshot" | "crop" | "arc" | keyof FeedbackRoute>;

export type FeedbackWriter = Pick<Library, "createStoryRecord" | "attachMedia" | "retire">;

export async function sendFeedback(
  library: FeedbackWriter,
  note: FeedbackNote,
  { screenshot, crop, ...write }: WriteOptions & { readonly screenshot?: Uint8Array | undefined; readonly crop?: Uint8Array | undefined } = {},
): Promise<SchemaRecord<"feedback">> {
  if (crop !== undefined && screenshot === undefined) throw new Error("a feedback note's crop is kept only with its window picture");
  const record = await library.createStoryRecord("feedback", { ...note, status: "new", screenshot: screenshot !== undefined, ...(crop === undefined ? {} : { crop: true }) }, write);
  const pictures = [...(screenshot === undefined ? [] : [{ name: "screenshot.jpg", bytes: screenshot }]), ...(crop === undefined ? [] : [{ name: "element.jpg", bytes: crop }])];
  try {
    for (const { name, bytes } of pictures) await library.attachMedia(record.id, { name, type: "image/jpeg", bytes }, write);
  } catch (error) {
    await library.retire(record.id, `its picture could not be kept: ${error instanceof Error ? error.message : String(error)}`, write);
    throw error;
  }
  return record;
}

export async function feedbackScreenshot(library: Pick<Library, "mediaFile">, id: string, { element = false }: { readonly element?: boolean } = {}): Promise<Uint8Array | null> {
  return (await library.mediaFile(id, element ? "element.jpg" : "screenshot.jpg"))?.bytes ?? null;
}

export async function routeFeedback(library: Pick<Library, "get" | "editStoryRecord" | "name">, id: string, route: FeedbackRoute, options: WriteOptions = {}): Promise<SchemaRecord<"feedback"> | null> {
  const note = await library.get(id);
  if (note?.type !== "feedback") return null;
  await checkMessageLinks(library, route);
  let arc: string | undefined;
  if (route.route === "closed") {
    if (route.arc === undefined) throw new RangeError("a note routed to closed names the live arc it is placed on");
    if ((await library.get(route.arc))?.type !== "arc") throw new RangeError(`${route.arc} is not a live arc`);
    arc = route.arc;
  } else {
    const target = route.routedTo === undefined ? null : await library.get(route.routedTo);
    arc = target !== null && target.type === route.route && typeof target.fields["arc"] === "string" ? target.fields["arc"] : undefined;
  }
  const routed = await library.editStoryRecord(id, { ...route, status: "routed", arc }, {
    ...options,
    checkCurrent: (current) => {
      const { status, route: to, routedTo } = current.fields as FieldsOf<"feedback">;
      if (status !== "new") throw new Error(`feedback ${id} is already routed (${to ?? "somewhere"}${routedTo === undefined ? "" : ` to ${routedTo}`})`);
    },
  });
  return routed as SchemaRecord<"feedback"> | null;
}
