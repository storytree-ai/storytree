import { handedNoteKind, handedNoteKinds, type RecordType, type SchemaRecord } from "../rules/index.js";

export interface Naming {
  list(kinds: readonly RecordType[], filter: { readonly names: string }): Promise<SchemaRecord[]>;
}

export async function naming(records: Naming, kinds: readonly RecordType[], id: string): Promise<SchemaRecord[]> {
  const named = [...kinds, ...handedNoteKinds().map(({ kind }) => kind as RecordType)].filter((kind) => kind !== "health");
  return records.list(named, { names: id });
}

export async function linkingIn(records: Naming, kinds: readonly RecordType[], id: string, project?: string): Promise<SchemaRecord[]> {
  const named = [...new Set([...kinds, ...handedNoteKinds().map(({ kind }) => kind as RecordType), "feedback" as RecordType, "voice.note" as RecordType])].filter((kind) => kind !== "health");
  return (await records.list(named, { names: id })).filter((record) => {
    const fields = record.fields as Record<string, unknown>;
    const links = fields["links"];
    const elsewhere = fields["elsewhere"];
    const externally = typeof elsewhere === "object" && elsewhere !== null && !Array.isArray(elsewhere) && (elsewhere as Record<string, unknown>)[id] !== undefined && (project === undefined || (elsewhere as Record<string, unknown>)[id] === project);
    return (Array.isArray(links) && links.includes(id)) || fields["routedTo"] === id || externally || (handedNoteKind(record.type)?.note.linkedBy ?? []).some((field) => fields[field] === id);
  });
}
