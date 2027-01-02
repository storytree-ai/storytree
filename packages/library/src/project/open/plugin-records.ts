import type { Pool } from "pg";

import { couldBeId, isPluginKind, UnknownTypeError, type FieldEdit, type FieldsOf, type ListChanges, type RecordType, type SchemaRecord, type WriteOptions } from "../../records/index.js";
import { SCHEMA_VERSIONS } from "./record-schemas.js";
import type { Project } from "./storytree.js";

export interface PluginRecords {
  readonly plugin: string;
  readonly kinds: readonly { readonly kind: string; readonly count: number; readonly ids: readonly string[] }[];
}

export interface DormantKind {
  readonly kind: string;
  readonly count: number;
}

export interface PluginRecordMethods {
  createPluginRecord(kind: string, fields: Record<string, unknown>, options?: WriteOptions): Promise<SchemaRecord>;
  createStoryRecord<K extends RecordType>(kind: K, fields: FieldsOf<K>, options?: WriteOptions): Promise<SchemaRecord<K>>;
  editPluginRecord(id: string, fields: Record<string, unknown>, options?: WriteOptions & ListChanges & { readonly checkCurrent?: (record: SchemaRecord) => void }): Promise<SchemaRecord | null>;
  editStoryRecord(id: string, fields: Record<string, unknown>, options?: WriteOptions & ListChanges & { readonly checkCurrent?: (record: SchemaRecord) => void }): Promise<SchemaRecord | null>;
  pluginRecords(plugin: string): Promise<PluginRecords>;
  removePluginRecords(listed: PluginRecords, reason: string, options?: WriteOptions): Promise<PluginRecords>;
  dormantKinds(): Promise<readonly DormantKind[]>;
}

export function pluginRecordMethods(project: Project): PluginRecordMethods {
  return {
    async createPluginRecord(kind, fields, options = {}) {
      if (!isPluginKind(kind)) throw new UnknownTypeError(kind, Object.keys(SCHEMA_VERSIONS));
      return project.records.create(kind as RecordType, fields as FieldsOf<RecordType>, options);
    },
    async createStoryRecord(kind, fields, options = {}) {
      if (isPluginKind(kind) || Object.hasOwn(SCHEMA_VERSIONS, kind)) throw new UnknownTypeError(kind, Object.keys(SCHEMA_VERSIONS));
      return project.records.create(kind, fields, options);
    },
    async editPluginRecord(id, fields, options = {}) {
      if (!couldBeId(id)) return null;
      const { checkCurrent, ...write } = options;
      return project.records.edit(id, fields as FieldEdit, {
        ...write,
        checkCurrent: (current) => {
          if (!isPluginKind(current.type)) throw new UnknownTypeError(current.type, Object.keys(SCHEMA_VERSIONS));
          checkCurrent?.(current);
        },
      });
    },
    async editStoryRecord(id, fields, options = {}) {
      if (!couldBeId(id)) return null;
      const { checkCurrent, ...write } = options;
      return project.records.edit(id, fields as FieldEdit, {
        ...write,
        checkCurrent: (current) => {
          if (isPluginKind(current.type) || Object.hasOwn(SCHEMA_VERSIONS, current.type)) throw new UnknownTypeError(current.type, Object.keys(SCHEMA_VERSIONS));
          checkCurrent?.(current);
        },
      });
    },
    pluginRecords: (plugin) => pluginRecordsOf(project.pool, plugin),
    async removePluginRecords(listed, reason, options) {
      const now = await pluginRecordsOf(project.pool, listed.plugin);
      if (JSON.stringify(now) !== JSON.stringify({ plugin: listed.plugin, kinds: listed.kinds })) {
        throw new Error(`${listed.plugin}'s records have changed since they were listed; nothing was removed. List them again.`);
      }
      for (const { ids } of now.kinds) for (const id of ids) await project.records.retire(id, reason, options);
      return now;
    },
    async dormantKinds() {
      const { rows } = await project.pool.query<{ type: string; count: string }>("SELECT type, count(*) AS count FROM record GROUP BY type ORDER BY type");
      return rows.filter(({ type }) => project.records.isDormant(type)).map(({ type, count }) => ({ kind: type, count: Number(count) }));
    },
  };
}

async function pluginRecordsOf(pool: Pool, plugin: string): Promise<PluginRecords> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(plugin)) throw new Error(`${JSON.stringify(plugin)} is not a plugin's name: lower-case letters, digits and dashes`);
  const { rows } = await pool.query<{ type: string; id: string }>("SELECT type, id FROM record WHERE starts_with(type, $1) ORDER BY type, id", [`${plugin}.`]);
  const kinds = new Map<string, string[]>();
  for (const { type, id } of rows) kinds.set(type, [...(kinds.get(type) ?? []), id]);
  return { plugin, kinds: [...kinds].map(([kind, ids]) => ({ kind, count: ids.length, ids })) };
}
