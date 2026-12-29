import { randomUUID } from "node:crypto";

import type { RecordType, SchemaRecord, SchemaRecords } from "../../records/index.js";
import { isNew } from "../../map/index.js";
import type { PendingChange } from "./pending-changes.js";

export async function readsOfOneWrite(records: SchemaRecords, increment: string, changed: readonly string[], pending: () => readonly PendingChange[], stage?: (record: string, type: PendingChange["type"], fields: Record<string, unknown>) => void): Promise<SchemaRecords> {
  const known = new Map<string, SchemaRecord | null>();
  const whole = new Map<RecordType, SchemaRecord[]>();
  const remember = (found: readonly SchemaRecord[]) => {
    for (const record of found) known.set(record.id, record);
  };
  const load = async (kinds: readonly RecordType[]) => {
    const found = await records.list(kinds);
    remember(found);
    for (const kind of kinds) whole.set(kind, found.filter((record) => record.type === kind));
  };
  const waiting = () => pending().filter(isNew).map((change) => ({ id: change.record, type: change.type, fields: change.after, createdAt: "", updatedAt: "" }) as unknown as SchemaRecord);
  const list = async (kind: RecordType) => {
    if (!whole.has(kind)) await load([kind]);
    return [...whole.get(kind)!, ...waiting().filter((record) => record.type === kind)];
  };
  const get = async (id: string) => {
    const staged = waiting().find((record) => record.id === id);
    if (staged !== undefined) return staged;
    if (!known.has(id)) {
      const contract = id.startsWith("contract_");
      if (contract) await list("contract");
      if (!known.has(id)) known.set(id, contract ? null : await records.get(id));
    }
    return known.get(id)!;
  };
  let open: Awaited<ReturnType<typeof records.select<"increment", "pending">>> | undefined;
  const select = async () => {
    open ??= await records.select("increment", ["pending"], { not: { status: "closed" } });
    return open.map((one) => (one.id === increment ? { ...one, fields: { pending: [...pending()] } } : one));
  };
  const create = async (type: PendingChange["type"], fields: Record<string, unknown>) => {
    const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    records.check(type, given);
    const id = `${type}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    stage!(id, type, given);
    return { id, type, fields: given };
  };
  const found = await records.list(["story", "capability", "contract", "edge"], { ids: changed });
  remember(found);
  if (found.some((record) => record.type === "contract")) await load(["story", "capability", "edge"]);
  return { project: records.project, get, list, select, create } as unknown as SchemaRecords;
}
