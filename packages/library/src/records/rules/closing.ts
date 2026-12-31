import type { SchemaRecord } from "./records.js";
import { declaredKind, stateDeclared } from "./story-kinds.js";

export function judgedBy(kinds: readonly string[]): string[] {
  const read = new Set(kinds);
  for (const kind of read) {
    const closing = declaredKind(kind)?.reading?.closes;
    if (closing?.by === "members") read.add(closing.members.kind).add(closing.open.kind);
    if (closing?.by === "replaced") for (const each of closing.kinds) read.add(each);
  }
  return [...read];
}

const fieldsOf = (record: SchemaRecord): Readonly<Record<string, unknown>> => record.fields as Readonly<Record<string, unknown>>;

function stateOf(record: SchemaRecord): string | undefined {
  const state = stateDeclared(declaredKind(record.type));
  const value = state === undefined ? undefined : fieldsOf(record)[state.field];
  return typeof value === "string" ? state!.readsAs?.[value] ?? value : undefined;
}

export function closedIds(records: readonly SchemaRecord[]): Set<string> {
  const indexes = new Map<string, Map<unknown, SchemaRecord[]>>();
  const pointing = (kind: string, field: string, id: string): readonly SchemaRecord[] => {
    const key = JSON.stringify([kind, field]);
    let index = indexes.get(key);
    if (index === undefined) {
      indexes.set(key, (index = new Map()));
      for (const record of records) {
        if (record.type !== kind) continue;
        for (const to of [fieldsOf(record)[field]].flat()) index.set(to, [...(index.get(to) ?? []), record]);
      }
    }
    return index.get(id) ?? [];
  };
  const known = new Map<string, boolean>();
  const isClosed = (record: SchemaRecord): boolean => {
    const judged = known.get(record.id);
    if (judged !== undefined) return judged;
    known.set(record.id, false);
    const declared = declaredKind(record.type);
    const closing = declared?.reading?.closes;
    let closed = false;
    if (closing?.by === "settled") {
      closed = stateDeclared(declared)?.settled.includes(stateOf(record) ?? "") === true;
    } else if (closing?.by === "members") {
      const members = pointing(closing.members.kind, closing.members.field, record.id);
      const { kind, field, value } = closing.open;
      closed = members.length > 0 && members.every(isClosed) && !pointing(kind, field, record.id).some((asked) => stateOf(asked) === value);
    } else if (closing !== undefined) {
      closed = closing.kinds.some((kind) => pointing(kind, closing.field, record.id).length > 0);
    }
    known.set(record.id, closed);
    return closed;
  };
  return new Set(records.filter(isClosed).map(({ id }) => id));
}
