import { unstorable, type SchemaRecord, type SchemaRecords } from "./records.js";
import type { RecordType } from "./schema.js";

export function inProject(project?: string): string {
  return project === undefined ? "" : ` in project ${JSON.stringify(project)}`;
}

export class MissingReferenceError extends Error {
  readonly field: string;
  readonly id: string;
  readonly expected: string;
  readonly found: string | undefined;

  constructor(field: string, id: string, expected: string, found?: string, why?: string, project?: string) {
    const named = `field ${JSON.stringify(field)} names ${JSON.stringify(id)}`;
    const problem =
      found === undefined
        ? `there is no ${expected} with that id${inProject(project)} (it is missing or retired)`
        : `that is ${article(found)} ${found} record, not ${article(expected)} ${expected}`;
    super(`${named}: ${problem}${why === undefined ? "" : ` (${why})`}`);
    this.name = "MissingReferenceError";
    this.field = field;
    this.id = id;
    this.expected = expected;
    this.found = found;
  }
}

export class DependencyLoopError extends Error {
  readonly path: readonly string[];

  constructor(path: readonly string[]) {
    super(
      `dependency loop between capabilities: ${path.join(" → ")} ` +
        "(a capability may not depend on itself, directly or through others)",
    );
    this.name = "DependencyLoopError";
    this.path = [...path];
  }
}

export function loopThrough(start: string, next: (id: string) => Iterable<unknown>): string[] | undefined {
  const path = [{ id: start, next: next(start)[Symbol.iterator]() }];
  const reached = new Set([start]);
  for (let step = path.at(-1); step !== undefined; step = path.at(-1)) {
    const edge = step.next.next();
    if (edge.done === true) {
      path.pop();
      continue;
    }
    if (edge.value === start) return [...path.map(({ id }) => id), start];
    if (typeof edge.value !== "string" || reached.has(edge.value)) continue;
    reached.add(edge.value);
    path.push({ id: edge.value, next: next(edge.value)[Symbol.iterator]() });
  }
  return undefined;
}

export type Expected =
  | RecordType
  | "record"
  | { readonly name: string; readonly types: readonly RecordType[]; readonly why?: string };

export async function checkReference(
  records: SchemaRecords,
  field: string,
  value: unknown,
  expected: Expected,
): Promise<void> {
  if (!couldBeId(value)) return;
  const target = await records.get(value);
  if (typeof expected !== "string") {
    if (target === null) throw new MissingReferenceError(field, value, expected.name, undefined, undefined, records.project);
    if (!expected.types.includes(target.type)) {
      throw new MissingReferenceError(field, value, expected.name, target.type, expected.why);
    }
    return;
  }
  if (target === null) throw new MissingReferenceError(field, value, expected, undefined, undefined, records.project);
  if (expected !== "record" && target.type !== expected) {
    throw new MissingReferenceError(field, value, expected, target.type);
  }
}

export async function checkReferences(
  records: SchemaRecords,
  field: string,
  values: unknown,
  expected: Expected,
): Promise<void> {
  if (!Array.isArray(values)) return;
  for (const value of values) await checkReference(records, field, value, expected);
}

export async function liveRecord<T extends RecordType>(
  records: SchemaRecords,
  id: unknown,
  types: readonly T[],
): Promise<SchemaRecord<T> | null> {
  const record = await recordNamed(records, id);
  return record !== null && (types as readonly RecordType[]).includes(record.type) ? (record as SchemaRecord<T>) : null;
}

export async function recordNamed(records: SchemaRecords, id: unknown): Promise<SchemaRecord | null> {
  return couldBeId(id) ? records.get(id) : null;
}

export function couldBeId(value: unknown): value is string {
  return typeof value === "string" && unstorable(value) === undefined;
}

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}
