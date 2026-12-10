import { couldBeId, type FieldsOf, type RecordType, type SchemaRecord, type WriteOptions } from "../../records/index.js";

export type FyiNote = Omit<FieldsOf<"fyi">, "at" | "heardAt" | "arc"> & { readonly at?: string | undefined };

export interface FyiStore {
  get(id: string): Promise<SchemaRecord | null>;
  list<K extends RecordType>(kind: K): Promise<SchemaRecord<K>[]>;
  create<K extends RecordType>(kind: K, fields: FieldsOf<K>, options?: WriteOptions): Promise<SchemaRecord<K>>;
  edit(id: string, fields: Partial<FieldsOf<"fyi">>, options?: WriteOptions): Promise<SchemaRecord | null>;
}

export interface FyiInbox {
  recordFyi(fyi: FyiNote, options?: WriteOptions): Promise<SchemaRecord<"fyi">>;
  unheardFyis(): Promise<SchemaRecord<"fyi">[]>;
  unplacedFyis(): Promise<SchemaRecord<"fyi">[]>;
  fyisTouching(increment: string): Promise<SchemaRecord<"fyi">[]>;
  markFyisHeard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
}

const newestFirst = (one: SchemaRecord<"fyi">, other: SchemaRecord<"fyi">): number => other.fields.at.localeCompare(one.fields.at);

function incrementArc(increment: SchemaRecord | undefined): string | undefined {
  return increment === undefined ? undefined : (increment.fields as FieldsOf<"increment">).arc;
}

async function arcOf(records: FyiStore, about: SchemaRecord | null): Promise<string | undefined> {
  if (about === null) return undefined;
  if (about.type === "arc") return about.id;
  if (about.type === "increment" || about.type === "question") return (about.fields as { arc?: string }).arc;
  if (about.type !== "research" && about.type !== "contract" && about.type !== "capability") return undefined;
  const increments = (await records.list("increment")) as SchemaRecord<"increment">[];
  if (about.type === "research") {
    const linking = increments.filter(({ fields }) => fields.links?.includes(about.id));
    return incrementArc(linking.sort((one, other) => one.createdAt.localeCompare(other.createdAt))[0]);
  }
  const capability = about.type === "capability" ? about.id : (about.fields as FieldsOf<"contract">).capability;
  const touching = increments.filter(({ fields }) => (capability !== undefined && fields.capabilities?.includes(capability)) || (about.type === "contract" && fields.links?.includes(about.id)));
  return incrementArc(touching.sort((one, other) => other.updatedAt.localeCompare(one.updatedAt))[0]);
}

export function fyiMethods(records: FyiStore): FyiInbox {
  return {
    async recordFyi({ at, ...fyi }, options = {}) {
      const about = couldBeId(fyi.about) ? await records.get(fyi.about) : null;
      const arc = await arcOf(records, about);
      const fields = { ...fyi, at: at ?? new Date().toISOString(), ...(arc === undefined ? {} : { arc }) };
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
    async unplacedFyis() {
      return (await records.list("fyi")).filter(({ fields }) => fields.arc === undefined).sort(newestFirst);
    },
    async fyisTouching(increment) {
      const found = couldBeId(increment) ? await records.get(increment) : null;
      if (found?.type !== "increment") return [];
      const capabilities = (found.fields as FieldsOf<"increment">).capabilities ?? [];
      const contracts = (await records.list("contract")).filter(({ fields }) => fields.capability !== undefined && capabilities.includes(fields.capability)).map(({ id }) => id);
      const about = new Set([...capabilities, ...contracts]);
      return (await records.list("fyi")).filter(({ fields }) => about.has(fields.about)).sort(newestFirst);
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
