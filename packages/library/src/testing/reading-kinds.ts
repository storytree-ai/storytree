import { z } from "zod";

import type { NoteToolContext } from "../door/commands/index.js";
import type { Library } from "../index.js";
import type { SchemaRecord, StoryRecordKind, WriteOptions } from "../records/index.js";
import { slip } from "./slip-kind.js";

const text = z.string().min(1);
const day = z.string().min(1);
const ids = z.array(z.string()).optional();

export const chit: StoryRecordKind = {
  kind: "chit",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({
    title: text,
    line: text,
    stage: z.enum(["waiting", "queued", "shelved", "dropped"]),
    putAway: z.object({ how: text, date: day }).strict().optional(),
    binder: text.optional(),
    parts: ids,
  }).strict(),
  reading: {
    search: { ranked: true, field: "line" },
    state: { field: "stage", settled: ["shelved", "dropped"], readsAs: { waiting: "queued" } },
    closes: { by: "settled", says: "put away", mark: ["putAway.how", "putAway.date"] },
    naming: "parts",
  },
};

export const binder: StoryRecordKind = {
  kind: "binder",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, line: text, shelved: z.literal(true).optional(), shelvedUntil: day.optional() }).strict(),
  reading: {
    search: { ranked: true, field: "line" },
    closes: {
      by: "members",
      says: "bound",
      members: { kind: "chit", field: "binder" },
      open: { kind: "knock", field: "binder", value: "unanswered" },
      date: "putAway.date",
      parked: { flag: "shelved", until: "shelvedUntil" },
    },
  },
};

export const knock: StoryRecordKind = {
  kind: "knock",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, binder: text, stage: z.enum(["unanswered", "answered"]), replaces: ids }).strict(),
  reading: {
    state: { field: "stage", settled: ["answered"] },
  },
};

export const bulletin: StoryRecordKind = {
  kind: "bulletin",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, line: text, replaces: ids }).strict(),
  reading: {
    search: { ranked: true, field: "line" },
    closes: { by: "replaced", says: "overtaken", kinds: ["bulletin", "knock"], field: "replaces" },
  },
};

export const stub: StoryRecordKind = {
  kind: "stub",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, line: text }).strict(),
  reading: { search: { ranked: false, field: "line" } },
};

export const blank: StoryRecordKind = {
  kind: "blank",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text }).strict(),
};

const { history: _history, ...slipNote } = slip.note!;

export const errand: StoryRecordKind = {
  ...slip,
  kind: "errand",
  declaredIn: import.meta.url,
  note: { ...slipNote, name: "Errand" },
  reading: {
    search: { ranked: true, field: "detail" },
    closes: { by: "settled", says: "run", mark: ["settledBy"] },
  },
};

export const cutting: StoryRecordKind = {
  kind: "cutting",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, links: ids, cited: z.number().int().optional() }).strict(),
  reading: {
    linksTo: {
      kinds: ["definition", "cutting"],
      refusal: "a cutting cites only definitions and cuttings",
      write: (library: Library, id: string, to: string, writer?: WriteOptions) => cite(library, id, to, writer),
    },
  },
};

export const scrap: StoryRecordKind = {
  kind: "scrap",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, links: ids, cited: z.number().int().optional() }).strict(),
  reading: {
    linksTo: {
      refusal: "never said: a scrap links anything",
      write: (library: Library, id: string, to: string, writer?: WriteOptions) => cite(library, id, to, writer),
    },
  },
};

async function cite(library: Library, id: string, to: string, writer?: WriteOptions) {
  return library.inOneWrite(async () => {
    const stored = (await library.get(id))!.fields as { links?: string[] };
    const links = [...(stored.links ?? []), to];
    return library.editStoryRecord(id, { links, cited: links.length }, writer);
  });
}

export const clipping: StoryRecordKind = {
  kind: "clipping",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, cites: ids, answeredBy: text.optional() }).strict(),
  reading: { pointsAt: ["cites", "answeredBy"] },
};

export const memo: StoryRecordKind = {
  kind: "memo",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, lapses: day }).strict(),
  reading: {
    curated: {
      lapsed: async (library: Library, now: Date = new Date()) =>
        ((await library.list("memo" as never)) as SchemaRecord[]).filter((record) => (record.fields as unknown as { lapses: string }).lapses < now.toISOString().slice(0, 10)),
    },
  },
};

export const doodle: StoryRecordKind = {
  kind: "doodle",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text }).strict(),
};

export const posting: StoryRecordKind = {
  kind: "posting",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text }).strict(),
  reading: { place: { noun: "job posting" } },
};

export const deed: StoryRecordKind = {
  kind: "deed",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text, body: text }).strict(),
  reading: {
    open: {
      read: async (record: { readonly id: string; readonly fields: unknown }, context: NoteToolContext) => {
        const { title, body } = record.fields as { title: string; body: string };
        return { text: `Deed "${title}" (${record.id}), held in ${context.library.name}: ${body}`, data: { deed: record.id } };
      },
    },
  },
};

export const vaultRefusal = (id: string, projectFlag: string): string => `${id} is sealed: read it with \`storytree vault show ${id}${projectFlag}\`.`;

export const vault: StoryRecordKind = {
  kind: "vault",
  version: 1,
  declaredIn: import.meta.url,
  schema: z.object({ title: text }).strict(),
  reading: { open: { refused: vaultRefusal } },
};
