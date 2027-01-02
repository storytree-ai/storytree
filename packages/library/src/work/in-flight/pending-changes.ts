import { isDeepStrictEqual } from "node:util";

import { byCreation, checkReference, checkReferences, type FieldsOf, type HistoryEntry, liveRecord, type SchemaRecord, type RecordStore, type WriteOptions } from "../../records/index.js";
import { contractNumber, isNew, landedLinks, linksOf, numberedAs, setsList, WorkModel, type CapabilityNode, type CapabilityWriteOptions, type ContractNode, type ContractWriteOptions, type EdgeNode, type ProjectTree, type StoryNode } from "../../map/index.js";
import { readsOfOneWrite } from "./one-write-reads.js";

export type PendingChange = NonNullable<FieldsOf<"increment">["pending"]>[number];

export type PlanChange =
  | { readonly record: string; readonly fields: Readonly<Record<string, unknown>> }
  | { readonly record: string; readonly retire: string };

export type NewRecord =
  | { readonly type: "edge"; readonly fields: Readonly<FieldsOf<"edge">> }
  | { readonly type: "contract"; readonly fields: Readonly<FieldsOf<"contract">> };

export type PendOptions = CapabilityWriteOptions & ContractWriteOptions & { readonly refusePlannedHere?: boolean };

export type Pended = { readonly pending: PendingChange } | { readonly plannedHere: true };

export interface StalePending {
  readonly record: string;
  readonly type: PendingChange["type"];
  readonly base: number;
  readonly moved: { readonly seq: number; readonly action: "created" | "updated" | "retired"; readonly at: string; readonly actor?: string };
}

export type UnappliedPending =
  | (StalePending & { readonly why: "stale" })
  | { readonly record: string; readonly type: PendingChange["type"]; readonly base: number; readonly why: "refused"; readonly refusal: string };

export interface AppliedPending {
  readonly applied: string[];
  readonly residue?: { readonly increment: string; readonly changes: UnappliedPending[] };
}

export interface SettledPending extends AppliedPending {
  readonly increment: string;
  readonly dropped: number;
}

const PLAN_RECORD = { name: "story, capability, contract or edge", types: ["story", "capability", "contract", "edge"] } as const;

export type Retire = (id: string, reason: string, options?: WriteOptions) => Promise<void>;

export async function pendChange(records: RecordStore, id: string, change: PlanChange, options?: PendOptions): Promise<Pended | null> {
  return (await pendChanges(records, id, [change], options))?.[0] ?? null;
}

export function pendChanges(records: RecordStore, id: string, changes: readonly PlanChange[], options?: PendOptions): Promise<Pended[] | null> {
  return records.inOneWrite(() => pendOnList(records, id, changes, options), options?.signal);
}

export function pendNew(records: RecordStore, id: string, change: NewRecord, options?: PendOptions): Promise<Pended | null> {
  return records.inOneWrite(() => addToList(records, id, change, options), options?.signal);
}

async function activeIncrement(records: RecordStore, id: string): Promise<SchemaRecord<"increment"> | null> {
  const increment = await liveRecord(records, id, ["increment"]);
  if (increment !== null && increment.fields.status !== "active") {
    throw new RangeError(`increment ${JSON.stringify(id)} is ${increment.fields.status}: only an active increment, one a session holds, takes pending changes`);
  }
  return increment;
}

function plannedOn(history: readonly HistoryEntry[], increment: string, record: string): boolean {
  const started = history.find((entry) => entry.recordId === increment && entry.record.fields["status"] === "active");
  return started !== undefined && history.find((entry) => entry.recordId === record)!.seq > started.seq;
}

async function addToList(records: RecordStore, id: string, change: NewRecord, options?: PendOptions): Promise<Pended | null> {
  const { testedNumbers = [], levels: _levels, refusePlannedHere: _refuse, ...write } = options ?? {};
  const increment = await activeIncrement(records, id);
  if (increment === null) return null;
  let pending = increment.fields.pending ?? [];
  let entry: PendingChange | undefined;
  const reads = await readsOfOneWrite(records, id, [], () => pending, (record, type, fields) => {
    entry = { record, type, base: 0, before: {}, after: fields };
  });
  const work = new WorkModel(reads);
  if (change.type === "edge") {
    await work.addEdge(change.fields, { pending });
    const { from, to } = change.fields;
    if (plannedOn(await records.history({ ids: [from, id], fields: ["status"] }), id, from)) return { plannedHere: true };
    const holder = (await reads.select("increment", ["pending"], { not: { status: "closed" } }))
      .find((other) => other.id !== id && (other.fields.pending ?? []).some((held) => isNew(held) && held.after["from"] === from && held.after["to"] === to));
    if (holder !== undefined) {
      throw new RangeError(`a link from ${from} to ${to} already waits on open increment ${JSON.stringify(holder.id)}: two increments never hold the same new link (ADR-0966 D5); take other work, or wait for that one to land or close`);
    }
    pending = pending.map((other) => relisted(other, from, (list) => [...new Set([...list, to])]));
  } else {
    if (!pending.some((held) => isNew(held) && held.record === change.fields.edge)) {
      throw new RangeError(`increment ${JSON.stringify(id)} holds no waiting link ${JSON.stringify(change.fields.edge)}: only a contract on one waits with it`);
    }
    await work.addContract(change.fields, { testedNumbers });
  }
  await records.edit(id, { pending: [...pending, entry!] }, write);
  return { pending: entry! };
}

function relisted(entry: PendingChange, capability: string, relist: (list: readonly string[]) => string[]): PendingChange {
  if (entry.record !== capability || !setsList(entry)) return entry;
  return { ...entry, after: { ...entry.after, dependsOn: relist((entry.after["dependsOn"] as string[] | null) ?? []) } };
}

async function pendOnList(records: RecordStore, id: string, changes: readonly PlanChange[], options?: PendOptions): Promise<Pended[] | null> {
  const { testedNumbers: tested = [], ...write } = options ?? {};
  const increment = await activeIncrement(records, id);
  if (increment === null) return null;
  let pending = increment.fields.pending ?? [];
  const changed = changes.map((change) => change.record);
  const reads = await readsOfOneWrite(records, id, changed, () => pending);
  const work = new WorkModel(reads);
  const history = await records.history({ ids: [...changed, id], fields: ["status"] });
  const results: Pended[] = [];
  for (const change of changes) {
    await checkReference(reads, "record", change.record, PLAN_RECORD);
    const record = (await liveRecord(reads, change.record, PLAN_RECORD.types))!;
    const own = history.filter((entry) => entry.recordId === record.id);
    const earlier = pending.find((entry) => entry.record === record.id);
    const fresh = earlier !== undefined && isNew(earlier);
    if (!fresh && plannedOn(history, id, record.id)) {
      if (options?.refusePlannedHere) throw new RangeError(`${record.type} ${JSON.stringify(record.id)} was planned on this increment, so no change to it can pend and nothing was written: move it with library edit, then give the others again`);
      if (record.type === "capability" && "fields" in change && Array.isArray(change.fields["dependsOn"])) await work.refuseLoop(record.id, change.fields["dependsOn"], pending);
      results.push({ plannedHere: true });
      continue;
    }
    const holder = (await reads.select("increment", ["pending"], { not: { status: "closed" } }))
      .find((other) => other.id !== id && (other.fields.pending ?? []).some((held) => held.record === record.id));
    if (holder !== undefined) {
      throw new RangeError(
        `${record.type} ${JSON.stringify(record.id)} already has a pending change on open increment ${JSON.stringify(holder.id)}: ` +
          "two increments never hold changes to one record (ADR-0966 D5); take other work, or wait for that one to land or close",
      );
    }
    const head = { record: record.id, type: record.type, base: earlier?.base ?? own.at(-1)!.seq };
    let entry: PendingChange;
    if ("retire" in change) {
      if (fresh) throw new RangeError(`${record.type} ${JSON.stringify(record.id)} only waits on this increment: drop it from the increment instead of retiring it`);
      entry = { ...head, retire: change.retire };
    } else {
      if (earlier !== undefined && "retire" in earlier) {
        throw new RangeError(`${record.type} ${JSON.stringify(record.id)} is pending retirement on this increment: it takes no edit after that`);
      }
      if (record.type === "edge") work.refuseEdgeEnds(change.fields);
      await work.refusePluginEdit(record as SchemaRecord<"story"> | SchemaRecord<"capability"> | SchemaRecord<"contract"> | SchemaRecord<"edge">, change.fields);
      const live = record.fields as Record<string, unknown>;
      const given = Object.keys(change.fields);
      const values = Object.fromEntries(given.map((field) => [field, change.fields[field] ?? null]));
      const other = record.type === "contract" ? otherPlace(change.fields) : undefined;
      const kept = (held: Readonly<Record<string, unknown>> = {}): Record<string, unknown> => Object.fromEntries(Object.entries(held).filter(([field]) => field !== other));
      const after = fresh ? overlaid(record.type, live, values) : { ...kept(earlier?.after), ...values };
      const before = fresh ? {} : { ...Object.fromEntries(given.map((field) => [field, live[field] ?? null])), ...kept(earlier?.before) };
      const merged = fresh ? after : overlaid(record.type, live, after);
      records.check(record.type, merged);
      await checkReference(reads, "story", record.type === "capability" ? change.fields["story"] : undefined, "story");
      await checkReferences(reads, "dependsOn", change.fields["dependsOn"], "capability");
      await checkReference(reads, "capability", record.type === "contract" ? change.fields["capability"] : undefined, "capability");
      await checkReference(reads, "edge", record.type === "contract" ? change.fields["edge"] : undefined, "edge");
      const dependsOn = record.type === "capability" && Object.hasOwn(change.fields, "dependsOn") ? (change.fields["dependsOn"] ?? []) : undefined;
      if (Array.isArray(dependsOn)) {
        const left = pending.filter(isNew).find((held) => held.after["from"] === record.id && !dependsOn.includes(held.after["to"]));
        if (left !== undefined) throw new RangeError(`${record.id} cannot stop depending on ${String(left.after["to"])}: its link ${left.record} waits on this increment; drop that link first`);
        await work.refuseLoop(record.id, dependsOn, pending);
      }
      entry = { ...head, before: dependsOn === undefined ? before : { ...before, linked: await linksOf(reads, record.id, pending) }, after };
      if (record.type === "contract") {
        const title = fresh
          ? await work.contractTitle((record as SchemaRecord<"contract">).fields, change.fields, tested, record.id)
          : change.fields["title"] === undefined ? await pendedTitle(work, record as SchemaRecord<"contract">, earlier?.after ?? {}, change.fields, merged, tested) : undefined;
        if (title !== undefined) entry = { ...head, before: fresh ? {} : { title: live["title"], ...before }, after: { ...after, title } };
        if (["title", "capability", "edge"].some((field) => Object.hasOwn(change.fields, field))) await work.refusePendedNumber(title ?? merged["title"], merged, record.id);
      }
      if (record.type === "capability" && change.fields["parent"] !== undefined) {
        await work.refuseParent(change.fields["parent"], merged["story"], record.id, { levels: options?.levels, pending: [...pending.filter((other) => other !== earlier), entry] });
      }
    }
    pending = earlier === undefined ? [...pending, entry] : pending.map((other) => (other === earlier ? entry : other));
    results.push({ pending: entry });
  }
  if (results.some((result) => "pending" in result)) await records.edit(id, { pending }, write);
  return results;
}

function overlaid(type: PendingChange["type"], live: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...live, ...after };
  for (const [field, value] of Object.entries(after)) if (value === null) delete merged[field];
  if (type === "contract" && typeof after["edge"] === "string" && !Object.hasOwn(after, "capability")) delete merged["capability"];
  if (type === "contract" && typeof after["capability"] === "string" && !Object.hasOwn(after, "edge")) delete merged["edge"];
  return merged;
}

function otherPlace(fields: Readonly<Record<string, unknown>>): "capability" | "edge" | undefined {
  const capability = typeof fields["capability"] === "string";
  if (capability === (typeof fields["edge"] === "string")) return undefined;
  return capability ? "edge" : "capability";
}

async function pendedTitle(work: WorkModel, live: SchemaRecord<"contract">, earlier: Readonly<Record<string, unknown>>, fields: Readonly<Record<string, unknown>>, merged: Readonly<Record<string, unknown>>, tested: readonly string[]): Promise<string | undefined> {
  const pended = earlier["title"];
  const moves = Object.hasOwn(fields, "capability") || Object.hasOwn(fields, "edge");
  const words = typeof pended === "string" ? numberedAs(pended, contractNumber(live.fields.title)) : undefined;
  const to = fields["capability"] ?? fields["edge"];
  const from = earlier["capability"] ?? earlier["edge"];
  const elsewhere = typeof to === "string" && typeof from === "string" && to !== from;
  const back = merged["capability"] === live.fields.capability && merged["edge"] === live.fields.edge;
  if (moves && back && (words !== undefined || elsewhere)) return words;
  if (!elsewhere) return work.contractTitle(overlaid("contract", live.fields, earlier) as SchemaRecord<"contract">["fields"], fields, tested, live.id);
  return (await work.contractTitle(words === undefined ? live.fields : { ...live.fields, title: words }, fields, tested, live.id)) ?? words;
}

export async function withPending(records: RecordStore, id: string, tree: ProjectTree): Promise<ProjectTree | null> {
  const increment = await liveRecord(records, id, ["increment"]);
  return increment === null ? null : overlay(tree, increment.fields.pending ?? []);
}

export async function stalePending(records: RecordStore, id: string): Promise<StalePending[] | null> {
  const increment = await liveRecord(records, id, ["increment"]);
  if (increment === null) return null;
  const stale: StalePending[] = [];
  for (const change of increment.fields.pending ?? []) {
    const { record, type, base } = change;
    const [latest] = await records.history({ id: record, newest: 1 });
    if (latest === undefined || !movedSince(change, latest) || appliedBy(latest.reason, id)) continue;
    const moved = { seq: latest.seq, action: latest.action, at: latest.at, ...(latest.actor === undefined ? {} : { actor: latest.actor }) };
    stale.push({ record, type, base, moved });
  }
  return stale;
}

export async function applyPending(records: RecordStore, work: WorkModel, retire: Retire, increment: SchemaRecord<"increment">, pr: string | undefined, options?: WriteOptions): Promise<AppliedPending> {
  const pending = increment.fields.pending ?? [];
  if (pending.length === 0) return { applied: [] };
  const number = pr?.replace(/^#/, "");
  const mark = number === undefined || number === "" ? `applied at the landing of ${increment.id}` : `applied at the merge of PR #${number} (${increment.id})`;
  const applied: string[] = [];
  const done: PendingChange[] = [];
  const stale = new Map<string, UnappliedPending>();
  let tryable: PendingChange[] = [];
  for (const change of pending) {
    const { record, type, base } = change;
    const [latest] = await records.history({ id: record, newest: 1 });
    if (isNew(change)) {
      if (latest === undefined) {
        tryable.push(change);
      } else {
        applied.push(record);
        done.push(change);
      }
      continue;
    }
    const ours = latest !== undefined && latest.seq !== base && appliedBy(latest.reason, increment.id);
    if (ours && carriedOut(change, latest)) {
      applied.push(record);
      done.push(change);
      continue;
    }
    if (latest === undefined || (!ours && movedSince(change, latest))) {
      const moved = latest === undefined
        ? { seq: base, action: "retired" as const, at: "", actor: undefined }
        : { seq: latest.seq, action: latest.action, at: latest.at, actor: latest.actor };
      stale.set(record, { record, type, base, moved: { seq: moved.seq, action: moved.action, at: moved.at, ...(moved.actor === undefined ? {} : { actor: moved.actor }) }, why: "stale" });
      continue;
    }
    tryable.push(change);
  }
  const linking = new Set<string>(pending.filter(isNew).flatMap((change) => (change.type === "edge" ? [change.after["from"] as string] : [])));
  const turn = (change: PendingChange): number => (isNew(change) ? 0 : "after" in change && Object.hasOwn(change.after, "dependsOn") && linking.has(change.record) ? 2 : 1);
  tryable.sort((one, other) => turn(one) - turn(other));
  const refused = new Map<string, UnappliedPending>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    refused.clear();
    for (const change of tryable) {
      const { record, type, base } = change;
      try {
        await applyOne(work, retire, change, mark, options);
        applied.push(record);
        done.push(change);
        progressed = true;
      } catch (error) {
        refused.set(record, { record, type, base, why: "refused", refusal: error instanceof Error ? error.message : String(error) });
        continue;
      }
      await records.inOneWrite(async () => {
        const left = await listWithout(records, increment.id, done);
        if (left.length === 0) return;
        await records.edit(increment.id, { pending: left }, { ...options, reason: `${mark}: ${record}` });
        done.length = 0;
      }, options?.signal);
      tryable = tryable.filter((other) => other !== change);
      break;
    }
  }
  const unapplied = pending.flatMap((change) => {
    const one = stale.get(change.record) ?? refused.get(change.record);
    return one === undefined ? [] : [one];
  });
  return records.inOneWrite(() => closeList(records, increment, mark, { applied, unapplied, done }, options), options?.signal);
}

async function applyOne(work: WorkModel, retire: Retire, change: PendingChange, mark: string, options?: WriteOptions): Promise<void> {
  const { record, type } = change;
  if ("retire" in change) {
    await retire(record, `${change.retire} (${mark})`, options);
  } else if (isNew(change)) {
    const write = { ...options, id: record };
    if (type === "edge") await work.addEdge(change.after as FieldsOf<"edge">, write);
    else await work.addContract(change.after as FieldsOf<"contract">, write);
  } else {
    const fields = Object.fromEntries(Object.entries(change.after).map(([field, value]) => [field, value ?? undefined]));
    const write = { ...options, reason: mark, read: change.before };
    if (type === "story") await work.editStory(record, fields, write);
    else if (type === "capability") await work.editCapability(record, fields, { ...write, levelsChecked: true, ...(setsList(change) ? { relist: (live) => landedLinks(change, live) } : {}) });
    else if (type === "edge") await work.editEdge(record, fields, write);
    else await work.editContract(record, fields, write);
  }
}

async function closeList(records: RecordStore, increment: SchemaRecord<"increment">, mark: string, run: { readonly applied: string[]; readonly unapplied: readonly UnappliedPending[]; readonly done: readonly PendingChange[] }, options?: WriteOptions): Promise<AppliedPending> {
  const { applied, unapplied, done } = run;
  const pending = increment.fields.pending!;
  const list = await listWithout(records, increment.id, done);
  const changes = new Map(pending.map((change) => [change.record, change]));
  const redo = unapplied.filter((one) => list.some((entry) => isDeepStrictEqual(entry, changes.get(one.record))));
  let residue: AppliedPending["residue"];
  if (redo.length > 0) {
    const parked = await records.create("increment", {
      arc: increment.fields.arc,
      title: `Redo the plan changes ${increment.id} could not apply at its landing`,
      objective: `The plan says what ${increment.id} meant it to say: each change below is redone by hand against its record as it is now, or let go with a reason.`,
      body: residueBody(increment.id, mark, redo, changes),
      links: [increment.id],
      status: "proposal",
      parked: new Date().toISOString(),
    }, options);
    residue = { increment: parked.id, changes: redo };
  }
  const rest = list.filter((entry) => !redo.some((one) => one.record === entry.record));
  const summary = `${mark}: ${applied.length} applied${redo.length === 0 ? "" : `, ${redo.length} queued as residue on ${residue!.increment}`}`;
  await records.edit(increment.id, { pending: rest.length === 0 ? undefined : rest }, { ...options, reason: summary });
  return { applied, ...(residue === undefined ? {} : { residue }) };
}

async function listWithout(records: RecordStore, id: string, done: readonly PendingChange[]): Promise<PendingChange[]> {
  const list: PendingChange[] = [];
  for (const entry of (await liveRecord(records, id, ["increment"]))?.fields.pending ?? []) {
    const handled = done.find((change) => change.record === entry.record);
    if (handled === undefined) list.push(entry);
    else if (!isDeepStrictEqual(entry, handled) && isNew(handled)) {
      const [created] = await records.history({ id: entry.record });
      const edited = editedSince(handled, entry, created!);
      if (edited !== undefined) list.push(edited);
    } else if (!isDeepStrictEqual(entry, handled)) {
      const written = (await records.history({ id: entry.record })).findLast((one) => one.seq > handled.base && appliedBy(one.reason, id));
      if (written === undefined) list.push(judgedFrom(entry, handled));
      else if (written.action !== "retired") list.push(judgedFrom(rebased(entry, written), handled));
    }
  }
  return list;
}

function editedSince(handled: PendingChange, entry: PendingChange, created: HistoryEntry): PendingChange | undefined {
  if (!("after" in handled) || !("after" in entry)) return undefined;
  const live = created.record.fields as Record<string, unknown>;
  const fields = [...new Set([...Object.keys(handled.after), ...Object.keys(entry.after)])]
    .filter((field) => field !== "from" && field !== "to" && !isDeepStrictEqual(handled.after[field], entry.after[field]));
  if (fields.length === 0) return undefined;
  const of = (values: Readonly<Record<string, unknown>>): Record<string, unknown> => Object.fromEntries(fields.map((field) => [field, values[field] ?? null]));
  return { record: entry.record, type: entry.type, base: created.seq, before: of(live), after: of(entry.after) };
}

function rebased(change: PendingChange, written: HistoryEntry): PendingChange {
  if ("retire" in change) return { ...change, base: written.seq };
  const live = written.record.fields as Record<string, unknown>;
  return { ...change, base: written.seq, before: Object.fromEntries(Object.entries(change.before).map(([field, value]) => [field, field === "linked" ? value : (live[field] ?? null)])) };
}

function judgedFrom(entry: PendingChange, applied: PendingChange): PendingChange {
  if (!setsList(applied) || !setsList(entry)) return entry;
  return { ...entry, before: { ...entry.before, linked: landedLinks(applied, (entry.before["linked"] as string[] | undefined) ?? []) } };
}

export function dropPending(records: RecordStore, id: string, record: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
  return records.inOneWrite(() => dropFromList(records, id, record, reason, options), options?.signal);
}

async function dropFromList(records: RecordStore, id: string, record: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
  const increment = await liveRecord(records, id, ["increment"]);
  if (increment === null) return null;
  if (increment.fields.status === "closed") throw new RangeError(`increment ${JSON.stringify(id)} is closed: its pending changes were applied or dropped when it closed`);
  const pending = increment.fields.pending ?? [];
  const change = pending.find((entry) => entry.record === record);
  if (change === undefined) throw new RangeError(`increment ${JSON.stringify(id)} holds no pending change to ${JSON.stringify(record)}`);
  let rest = pending.filter((entry) => entry !== change);
  if (isNew(change) && change.type === "edge") {
    const mover = rest.find((entry) => !isNew(entry) && "after" in entry && entry.after["edge"] === record);
    if (mover !== undefined) throw new RangeError(`the pending change to contract ${mover.record} moves it onto ${record}: drop that change first`);
    const { from, to } = change.after as FieldsOf<"edge">;
    rest = rest.filter((entry) => !(isNew(entry) && entry.after["edge"] === record)).map((entry) => relisted(entry, from, (list) => list.filter((one) => one !== to)));
  }
  const why = `dropped the pending change to ${change.type} ${record}: ${reason}`;
  return (await records.edit(id, { pending: rest.length === 0 ? undefined : rest }, { ...options, reason: why })) as SchemaRecord<"increment"> | null;
}

export function trimPending(records: RecordStore, id: string, record: string, fields: readonly string[], options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
  return records.inOneWrite(() => trimOnList(records, id, record, fields, options), options?.signal);
}

async function trimOnList(records: RecordStore, id: string, record: string, fields: readonly string[], options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
  const increment = await liveRecord(records, id, ["increment"]);
  if (increment === null || increment.fields.status === "closed") return null;
  const pending = increment.fields.pending ?? [];
  const change = pending.find((entry) => entry.record === record);
  if (change === undefined || "retire" in change) return null;
  const places = ["capability", "edge"];
  const edited = change.type === "contract" && places.some((field) => fields.includes(field)) ? [...fields, ...places] : fields;
  const taken = Object.keys(change.after).filter((field) => edited.includes(field));
  if (taken.length === 0) return null;
  const without = (values: Readonly<Record<string, unknown>>): Record<string, unknown> => Object.fromEntries(Object.entries(values).filter(([field]) => !taken.includes(field)));
  const after = without(change.after);
  const before = without(change.before);
  if (taken.includes("dependsOn")) delete before["linked"];
  if (change.type === "contract" && (taken.includes("capability") || taken.includes("edge")) && typeof after["title"] === "string") {
    const live = ((await records.get(record)) as SchemaRecord<"contract">).fields.title;
    const title = numberedAs(after["title"], contractNumber(live));
    if (title === live) {
      delete after["title"];
      delete before["title"];
    } else {
      after["title"] = title;
      before["title"] = live;
    }
  }
  const rest = Object.keys(after).length === 0
    ? pending.filter((entry) => entry !== change)
    : pending.map((entry) => (entry === change ? { ...change, before, after } : entry));
  const why = `took ${taken.join(", ")} off the pending change to ${change.type} ${record}: the same edit was applied live`;
  return (await records.edit(id, { pending: rest.length === 0 ? undefined : rest as PendingChange[] }, { ...options, reason: why })) as SchemaRecord<"increment"> | null;
}

export async function settleClosedPending(records: RecordStore, work: WorkModel, retire: Retire, options?: WriteOptions): Promise<SettledPending[]> {
  const closed = (await records.select("increment", ["pending", "outcome"], { where: { status: "closed" } }))
    .filter((increment) => (increment.fields.pending ?? []).length > 0)
    .sort(byCreation);
  const settled: SettledPending[] = [];
  for (const { id, fields } of closed) {
    const increment = (await liveRecord(records, id, ["increment"]))!;
    if (fields.outcome?.disposition === "landed") {
      settled.push({ increment: id, ...(await applyPending(records, work, retire, increment, fields.outcome.pr, options)), dropped: 0 });
    } else {
      const dropped = fields.pending!.length;
      await records.edit(id, { pending: undefined }, { ...options, reason: droppedReason(dropped, fields.outcome?.disposition ?? "withdrawn"), read: increment.fields });
      settled.push({ increment: id, applied: [], dropped });
    }
  }
  return settled;
}

function appliedBy(reason: string | undefined, id: string): boolean {
  return reason !== undefined && (reason.includes(`applied at the landing of ${id}`) || new RegExp(`applied at the merge of PR #\\d+ \\(${id}\\)`).test(reason));
}

export function droppedReason(count: number, disposition: string): string {
  return `dropped ${count} pending plan change${count === 1 ? "" : "s"}: the increment closed ${disposition}, so they never apply (ADR-0966 D6)`;
}

function residueBody(increment: string, mark: string, unapplied: readonly UnappliedPending[], changes: ReadonlyMap<string, PendingChange>): string {
  const lines = unapplied.map((one) => {
    const change = changes.get(one.record)!;
    const why = one.why === "stale"
      ? `stale: read at history entry #${one.base}, since moved by entry #${one.moved.seq} (${one.moved.action}${one.moved.at === "" ? "" : ` ${one.moved.at}`}${one.moved.actor === undefined ? "" : ` by ${one.moved.actor}`})`
      : `refused by its editor${isNew(change) ? "" : ` at history entry #${one.base}`}: ${one.refusal}`;
    const what = "retire" in change ? `retire it: ${change.retire}` : isNew(change) ? `add it: ${JSON.stringify(change.after)}` : `set ${JSON.stringify(change.after)} (was ${JSON.stringify(change.before)})`;
    return `- ${one.type} ${one.record}, ${why}. The change: ${what}.`;
  });
  return [
    `RESIDUE of ${increment} (ADR-0966 D5): at its landing (${mark}) these pending plan changes were not applied, and nothing overwrote the record.`,
    ...lines,
    "Redo each against the record as it reads now, or let it go with a reason, then close this.",
  ].join("\n");
}

function carriedOut(change: PendingChange, written: HistoryEntry): boolean {
  if ("retire" in change) return written.action === "retired";
  const live = written.record.fields as Record<string, unknown>;
  return Object.entries(change.after).every(([field, value]) => isDeepStrictEqual(live[field] ?? null, value));
}

function movedSince(change: PendingChange, latest: HistoryEntry): boolean {
  if (latest.seq === change.base) return false;
  if (latest.action === "retired" || "retire" in change) return true;
  const live = latest.record.fields as Record<string, unknown>;
  return Object.entries(change.before).some(([field, value]) => field !== "linked" && !isDeepStrictEqual(live[field] ?? null, value));
}

function overlay(tree: ProjectTree, pending: readonly PendingChange[]): ProjectTree {
  const retired = new Set(pending.flatMap((change) => ("retire" in change ? [change.record] : [])));
  const after = new Map(pending.flatMap((change) => ("after" in change ? [[change.record, change.after] as const] : [])));
  const shown = <T extends { id: string; title: string; description?: string }>(node: T): T => {
    const fields = after.get(node.id);
    if (fields === undefined) return node;
    const { description: _, ...rest } = node;
    const title = Object.hasOwn(fields, "title") ? (fields["title"] as string) : node.title;
    const description = Object.hasOwn(fields, "description") ? (fields["description"] as string | null) : node.description;
    return { ...rest, title, ...(description === null || description === undefined ? {} : { description }) } as T;
  };
  const parentOf = (id: string, field: string, live: string): string => {
    const moved = after.get(id)?.[field];
    return typeof moved === "string" ? moved : live;
  };
  const capabilities = tree.stories.flatMap((story) => story.capabilities.map((capability) => ({ capability, story: parentOf(capability.id, "story", story.id) })));
  const contracts = capabilities.flatMap(({ capability }) => capability.contracts.map((contract) => ({ contract, capability: parentOf(contract.id, "capability", capability.id) })));
  const unlinked = tree.stories.flatMap((story) => (story.edges ?? []).filter((edge) => retired.has(edge.id)));
  const fresh = pending.filter(isNew);
  const waitingOn = (owner: string): ContractNode[] => fresh
    .filter((change) => change.type === "contract" && (change.after["capability"] ?? change.after["edge"]) === owner)
    .map((change) => {
      const { capability: _capability, edge: _edge, ...fields } = change.after;
      return { id: change.record, ...fields } as ContractNode;
    });
  const waitingEdges: EdgeNode[] = fresh
    .filter((change) => change.type === "edge")
    .map((change) => ({ id: change.record, ...(change.after as FieldsOf<"edge">), contracts: waitingOn(change.record) }) as EdgeNode);
  const edgeNode = (live: EdgeNode): EdgeNode => {
    const edge = { ...live, contracts: [...live.contracts, ...waitingOn(live.id)] };
    const fields = after.get(edge.id);
    if (fields === undefined || !Object.hasOwn(fields, "description")) return edge;
    const { description: _, ...rest } = edge;
    const description = fields["description"] as string | null;
    return { ...rest, ...(description === null ? {} : { description }) };
  };
  const lists = new Map(pending.filter(setsList).map((change) => [change.record, change]));
  const capabilityNode = (capability: CapabilityNode): CapabilityNode => {
    const fields = after.get(capability.id) ?? {};
    const added = waitingEdges.filter((edge) => edge.from === capability.id).map((edge) => edge.to);
    const linked = [...new Set([...capability.dependsOn.filter((to) => !unlinked.some((edge) => edge.from === capability.id && edge.to === to)), ...added])];
    const list = lists.get(capability.id);
    const { parent: had, ...node } = shown(capability);
    const parent = Object.hasOwn(fields, "parent") ? (fields["parent"] as string | null) : had;
    return {
      ...node,
      ...(parent === null || parent === undefined ? {} : { parent }),
      dependsOn: list === undefined ? linked : landedLinks(list, linked),
      proposed: Object.hasOwn(fields, "proposed") ? fields["proposed"] === true : capability.proposed,
      contracts: [...contracts.filter((one) => one.capability === capability.id && !retired.has(one.contract.id)).map(({ contract }) => shown(contract)), ...waitingOn(capability.id)],
    };
  };
  const stories: StoryNode[] = tree.stories
    .filter((story) => !retired.has(story.id))
    .map((story) => {
      const { edges, ...node } = shown(story);
      const own = capabilities.filter((one) => one.story === story.id && !retired.has(one.capability.id));
      const kept = [...(edges ?? []).filter((edge) => !retired.has(edge.id)).map(edgeNode), ...waitingEdges.filter((edge) => own.some((one) => one.capability.id === edge.from))];
      return {
        ...node,
        capabilities: own.map(({ capability }) => capabilityNode(capability)),
        ...(kept.length === 0 ? {} : { edges: kept }),
      };
    });
  return { ...(tree.anchor === undefined ? {} : { anchor: { ...tree.anchor } }), stories, arcs: tree.arcs.map((arc) => ({ ...arc, stories: [...arc.stories] })) };
}
