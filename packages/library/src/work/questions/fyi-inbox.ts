import { couldBeId, type FieldsOf, type RecordType, type SchemaRecord, type WriteOptions } from "../../records/index.js";

export type FyiNote = Omit<FieldsOf<"fyi">, "at" | "heardAt"> & { readonly at?: string | undefined };

export interface FyiStore {
  get(id: string): Promise<SchemaRecord | null>;
  list<K extends RecordType>(kind: K): Promise<SchemaRecord<K>[]>;
  create<K extends RecordType>(kind: K, fields: FieldsOf<K>, options?: WriteOptions): Promise<SchemaRecord<K>>;
  edit(id: string, fields: Partial<FieldsOf<"fyi">>, options?: WriteOptions): Promise<SchemaRecord | null>;
}

export interface FyiInbox {
  recordFyi(fyi: FyiNote, options?: WriteOptions): Promise<SchemaRecord<"fyi">>;
  unheardFyis(): Promise<SchemaRecord<"fyi">[]>;
  markFyisHeard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
}

export function fyiMethods(records: FyiStore): FyiInbox {
  return {
    async recordFyi({ at, ...fyi }, options = {}) {
      const fields = { ...fyi, at: at ?? new Date().toISOString() };
      const about = couldBeId(fyi.about) ? await records.get(fyi.about) : null;
      if (about?.type === "research" || about?.type === "experiment") {
        const unheard = (await records.list("fyi")).find(({ fields: one }) => one.about === fyi.about && one.heardAt === undefined);
        const replaced = unheard === undefined ? null : await records.edit(unheard.id, fields, options);
        if (replaced !== null) return replaced as SchemaRecord<"fyi">;
      }
      return records.create("fyi", fields, options);
    },
    async unheardFyis() {
      const unheard = (await records.list("fyi")).filter(({ fields }) => fields.heardAt === undefined);
      return unheard.sort((one, other) => one.fields.at.localeCompare(other.fields.at));
    },
    async markFyisHeard(ids, options = {}) {
      const found = await Promise.all(ids.map(async (id) => (couldBeId(id) ? await records.get(id) : null)));
      const missing = ids.filter((_, at) => found[at]?.type !== "fyi");
      if (missing.length > 0) throw new Error(`no FYI ${missing.join(", ")}; nothing was marked heard`);
      const heardAt = new Date().toISOString();
      const marked: string[] = [];
      for (const record of found) {
        if ((record!.fields as FieldsOf<"fyi">).heardAt !== undefined || marked.includes(record!.id)) continue;
        await records.edit(record!.id, { heardAt }, options);
        marked.push(record!.id);
      }
      return marked;
    },
  };
}
