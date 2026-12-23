import { readFileSync } from "node:fs";
import path from "node:path";

import { SchemaError, type Library, type Storytree, type WriteOptions } from "../../index.js";
import { isPluginKind } from "../../records/index.js";
import { fieldValue, VerbRefusal, type DoorWords, type VerbContext } from "../../verbs/verb.js";
import { recordDecision, writtenKinds, type HeldClaim } from "../../knowledge/index.js";
import { RECORD_SCHEMAS } from "../../project/index.js";

export interface LibraryVerbContext extends VerbContext<Library, Pick<Storytree, "ownDatabase">> {
  claims(): Promise<readonly HeldClaim[]>;
  testedNumbers(capability: string): Promise<{ readonly tested: readonly string[]; readonly untested: readonly string[] }>;
  pluginInFactory?(plugin: string): Promise<boolean>;
  levelsBehind?(parent: string, pendingOf: string | undefined): Promise<string[]>;
}

export type Fields = Record<string, unknown>;

export function fieldsOf(given: Readonly<Record<string, string>>, kind?: string): Fields {
  const shape: Record<string, { safeParse(value: unknown): { success: boolean } } | undefined> = RECORD_SCHEMAS[kind as keyof typeof RECORD_SCHEMAS]?.shape ?? {};
  const withoutBreak = (name: string, text: string): string => {
    const dropped = text.replace(/\r?\n$/, "");
    if (dropped === text || name === "title" || name === "term") return dropped;
    const schema = shape[name];
    return schema !== undefined && !schema.safeParse(fieldValue(text)).success && schema.safeParse(fieldValue(dropped)).success ? dropped : text;
  };
  return Object.fromEntries(Object.entries(given).map(([name, text]) => [name, fieldValue(withoutBreak(name, text))]));
}

function commaSeparatedIds(value: string, name: string): string[] {
  const ids = value.split(",").map((one) => one.trim()).filter((one) => one !== "");
  if (ids.some((id) => /\s/.test(id))) {
    throw new VerbRefusal(
      `--${name} contains whitespace inside an id. PowerShell may have converted an unquoted comma list to an array and joined it with spaces. Retry with the whole comma-separated list quoted, for example --${name} "id1,id2" (replace id1 and id2 with your intended ids). No ids were guessed or split on whitespace.`,
      { misuse: true },
    );
  }
  return ids;
}

export function readAt(value: string, folder: string): string {
  if (!value.startsWith("@") || value.length === 1) return value;
  const file = path.resolve(folder, value.slice(1));
  try {
    return readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch (error) {
    const missing = ["ENOENT", "ENOTDIR", "EINVAL"].includes((error as NodeJS.ErrnoException).code ?? "");
    if (missing && /\s/.test(value)) return value;
    throw new VerbRefusal(`cannot read ${file}: ${(error as Error).message}`);
  }
}

export function needed<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new VerbRefusal(`this needs ${what}`, { misuse: true });
  return value;
}

export function placedOnly(kind: string, fields: Fields): Fields {
  const shape: Record<string, unknown> = RECORD_SCHEMAS[kind as keyof typeof RECORD_SCHEMAS]?.shape ?? {};
  return Object.fromEntries(Object.entries(fields).filter(([name]) => !(name === "arc" || name === "increment") || name in shape));
}

export function countOf(limit: string | undefined): number | undefined {
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) throw new VerbRefusal(`--limit is how many to show, a whole number above 0; got "${limit}"`, { misuse: true });
  return limit === undefined ? undefined : Number(limit);
}

export async function withIdLists<T>(fields: Fields, write: (fields: Fields) => Promise<T>): Promise<T> {
  try {
    return await write(fields);
  } catch (error) {
    if (!(error instanceof SchemaError) || error.lists.length === 0) throw error;
    const lists = error.lists.filter((name) => typeof fields[name] === "string");
    if (lists.length === 0) throw error;
    return write({ ...fields, ...Object.fromEntries(lists.map((name) => [name, commaSeparatedIds(fields[name] as string, name)])) });
  }
}

type Writer = (library: Library, fields: Fields, options: WriteOptions & { readonly arc?: string }) => Promise<{ id: string }>;

export const writers = (): Readonly<Record<string, Writer>> => ({
  story: (library, fields, options) => library.addStory(fields as never, options),
  capability: (library, fields, options) => library.addCapability(fields as never, options),
  contract: (library, fields, options) => library.addContract(fields as never, options),
  edge: (library, fields, options) => library.addEdge(fields as never, options),
  arc: (library, fields, options) => library.createArc(fields as never, options),
  increment: (library, fields, options) => library.addIncrement(fields as never, options),
  question: (library, fields, options) => library.raiseQuestion(fields as never, options),
  decision: (library, fields, options) => recordDecision(library, fields as never, options),
  definition: (library, fields, options) => library.defineTerm(fields as never, options),
  ...Object.fromEntries(
    writtenKinds().map((kind) => [
      kind,
      ((library, fields, options) => library.writeKnowledge(kind as never, fields as never, options)) satisfies Writer,
    ]),
  ),
});

export async function dormantSaid(context: LibraryVerbContext, words: DoorWords, kinds?: readonly string[]): Promise<string[]> {
  const dormant = (await context.library.dormantKinds()).filter(({ kind }) => kinds === undefined || kinds.includes(kind));
  return Promise.all(dormant.map(async ({ kind, count }) => {
    if (!isPluginKind(kind)) return `${count} ${kind} ${count === 1 ? "record is" : "records are"} dormant here: ${count === 1 ? "its" : "their"} story is not connected on this computer.`;
    const plugin = kind.slice(0, kind.indexOf("."));
    const mount = words.say({ command: `settings set module ${plugin} plugin ${plugin}` });
    const how = await context.pluginInFactory?.(plugin) === false ? `${plugin} is not in this computer's factory, so it cannot be mounted here` : `mount it with ${mount}`;
    return `${count} ${kind} ${count === 1 ? "record is" : "records are"} dormant here: ${count === 1 ? "its" : "their"} plugin, ${plugin}, is not mounted on this computer; ${how}.`;
  }));
}

export const NOT_A_TOOL = { absent: "an agent's artifact tools are search_notes, find_text, open, write_note and correct_note, which record its reads" } as const;
