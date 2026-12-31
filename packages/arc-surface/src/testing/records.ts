import type { FieldsOf, RecordEnvelope, RecordType } from "@storytree/library";
type Planted<T extends RecordType> = Omit<RecordEnvelope, "type" | "fields"> & { type: T; fields: FieldsOf<T> };
export function record<T extends RecordType>(id: string, type: T, fields: FieldsOf<T>, at = "2026-09-27T00:00:00Z"): Planted<T> {
  return { id, type, fields, version: 1, createdAt: at, updatedAt: at } as Planted<T>;
}
