import type { z } from "zod";

import { isPluginKind } from "./plugin-kinds.js";
import type { SchemaRecord, WriteOptions } from "./records.js";
import type { LibrarySchema } from "./schema.js";

export interface StoryUpgradeStep {
  readonly from: number;
  readonly name: string;
  readonly reads?: readonly string[];
  up(fields: Record<string, unknown>): Record<string, unknown>;
}

export interface StoryNoteKind {
  readonly name: string;
  readonly shelf?: string;
  readonly references?: readonly { readonly field: string; readonly types: readonly string[]; readonly why: string }[];
  readonly captured?: { readonly command: string; readonly tool: string };
  readonly history?: true;
  readonly unlinked?: string;
  readonly state?: { readonly field: string; readonly settled: readonly string[] };
  readonly linkedBy?: readonly string[];
  checkEdit?(current: SchemaRecord, change: Readonly<Record<string, unknown>>): void;
  filed?(fields: Readonly<Record<string, unknown>>): Record<string, unknown>;
  edited?(before: Readonly<Record<string, unknown>>, edit: Readonly<Record<string, unknown>>): Record<string, unknown>;
}

export interface StoryNoteKinds {}

export interface RankedRecordKinds {}

export interface PhraseRecordKinds {}

export interface StoryState {
  readonly field: string;
  readonly settled: readonly string[];
  readonly readsAs?: Readonly<Record<string, string>>;
}

export type StoryClosing =
  | { readonly by: "settled"; readonly says: string; readonly mark: readonly string[] }
  | {
    readonly by: "members";
    readonly says: string;
    readonly members: { readonly kind: string; readonly field: string };
    readonly open: { readonly kind: string; readonly field: string; readonly value: string };
    readonly date: string;
    readonly parked?: { readonly flag: string; readonly until?: string };
  }
  | { readonly by: "replaced"; readonly says: string; readonly kinds: readonly string[]; readonly field: string };

export interface StoryReading {
  readonly search?: { readonly ranked: boolean; readonly field: string };
  readonly state?: StoryState;
  readonly closes?: StoryClosing;
  readonly linksTo?: {
    readonly kinds?: readonly string[];
    readonly refusal: string;
    write(library: unknown, id: string, to: string, writer?: WriteOptions): Promise<SchemaRecord | null>;
  };
  readonly pointsAt?: readonly string[];
  readonly curated?: { lapsed(library: unknown, now?: Date): Promise<readonly SchemaRecord[]> };
  readonly place?: { readonly noun: string };
  readonly open?:
    | { read(record: SchemaRecord, context: unknown): Promise<{ readonly text: string; readonly data?: Record<string, unknown> }> }
    | { refused(id: string, projectFlag: string): string };
  readonly naming?: string;
  holding?(library: unknown): Promise<Readonly<Record<string, readonly string[]>>>;
  readWith?(library: unknown, ids: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;
}

export interface StoryRecordKind {
  readonly kind: string;
  readonly version: number;
  readonly schema: z.ZodType;
  readonly upgrades?: readonly StoryUpgradeStep[];
  readonly note?: StoryNoteKind;
  readonly declaredIn?: string;
  readonly reading?: StoryReading;
}

export type ReadingKind = Pick<StoryRecordKind, "kind" | "note" | "reading">;

export type HandedNoteKind = StoryRecordKind & { readonly note: StoryNoteKind };

let handed: readonly StoryRecordKind[] = [];

let own: readonly ReadingKind[] = [];

export function declareOwnKinds(kinds: readonly ReadingKind[]): void {
  own = kinds;
}

export function readingKinds(): readonly ReadingKind[] {
  return [...own, ...handed];
}

export function declaredKind(kind: string): ReadingKind | undefined {
  return readingKinds().find((one) => one.kind === kind);
}

export function stateDeclared(declared: ReadingKind | undefined): StoryState | undefined {
  return declared?.note?.state ?? declared?.reading?.state;
}

export function handStoryKinds(kinds: readonly StoryRecordKind[]): void {
  handed = kinds;
}

export function handedStoryKinds(): readonly StoryRecordKind[] {
  return handed;
}

export function handedNoteKinds(): readonly HandedNoteKind[] {
  return handed.filter((one): one is HandedNoteKind => one.note !== undefined);
}

export function handedNoteKind(kind: string): HandedNoteKind | undefined {
  return handedNoteKinds().find((one) => one.kind === kind);
}

export function withStoryKinds(base: LibrarySchema, kinds: readonly StoryRecordKind[]): LibrarySchema {
  const taken = new Map<string, StoryRecordKind>();
  for (const declared of kinds) {
    const { kind, version } = declared;
    const name = JSON.stringify(kind);
    if (Object.hasOwn(base.versions, kind)) throw new Error(`the record kind ${name} is a core kind's name, which a story may not declare`);
    if (isPluginKind(kind)) throw new Error(`the record kind ${name} is named <plugin>.<kind>, a plugin's name, which a story may not declare`);
    if (!Number.isInteger(version) || version < 1) throw new Error(`${name}'s version must be a whole number from 1`);
    if (declared.note?.state !== undefined && declared.reading?.state !== undefined) throw new Error(`the record kind ${name} declares its state twice, as a note kind and in its reading; declare one`);
    const earlier = taken.get(kind);
    if (earlier !== undefined && !sameDeclaration(earlier, declared)) throw new Error(`the record kind ${name} is already handed with a different declaration`);
    taken.set(kind, earlier ?? declared);
  }
  const chosen = [...taken.values()];
  return {
    versions: { ...base.versions, ...Object.fromEntries(chosen.map(({ kind, version }) => [kind, version])) },
    schemas: { ...base.schemas, ...Object.fromEntries(chosen.map(({ kind, schema }) => [kind, schema])) },
    upgrades: [...base.upgrades, ...chosen.flatMap(({ kind, upgrades = [] }) => upgrades.map((step) => ({ ...step, type: kind })))],
  };
}

function sameDeclaration(one: StoryRecordKind, other: StoryRecordKind): boolean {
  const [ours, theirs] = [one.upgrades ?? [], other.upgrades ?? []];
  return one.version === other.version
    && one.schema === other.schema
    && ours.length === theirs.length
    && ours.every((step, at) => step.from === theirs[at]!.from && step.name === theirs[at]!.name && step.up === theirs[at]!.up);
}
