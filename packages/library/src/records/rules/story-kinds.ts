import type { z } from "zod";

import { isPluginKind } from "./plugin-kinds.js";
import type { SchemaRecord } from "./records.js";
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
  readonly namedBy?: readonly { readonly kind: string; readonly field: string; readonly why: string }[];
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

export interface StoryRecordKind {
  readonly kind: string;
  readonly version: number;
  readonly schema: z.ZodType;
  readonly upgrades?: readonly StoryUpgradeStep[];
  readonly note?: StoryNoteKind;
}

export type HandedNoteKind = StoryRecordKind & { readonly note: StoryNoteKind };

let handed: readonly StoryRecordKind[] = [];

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
