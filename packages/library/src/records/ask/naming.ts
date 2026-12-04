import { handedNoteKind, handedNoteKinds, type RecordType, type SchemaRecord } from "../rules/index.js";

export interface Naming {
  list(kinds: readonly RecordType[], filter: { readonly names: string }): Promise<SchemaRecord[]>;
}

export async function naming(records: Naming, kinds: readonly RecordType[], id: string): Promise<SchemaRecord[]> {
  const named = [...kinds, ...handedNoteKinds().map(({ kind }) => kind as RecordType)].filter((kind) => kind !== "health");
  return records.list(named, { names: id });
}

export async function linkingIn(records: Naming, kinds: readonly RecordType[], id: string): Promise<SchemaRecord[]> {
  return (await naming(records, kinds, id)).filter((record) => {
    const fields = record.fields as Record<string, unknown>;
    const links = fields["links"];
    return (Array.isArray(links) && links.includes(id)) || (handedNoteKind(record.type)?.note.linkedBy ?? []).some((field) => fields[field] === id);
  });
}
