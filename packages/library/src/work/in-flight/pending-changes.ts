import { isDeepStrictEqual } from "node:util";

import { byCreation, checkReference, checkReferences, type FieldsOf, type HistoryEntry, liveRecord, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";
import { contractNumber, numberedAs, WorkModel, type CapabilityNode, type CapabilityWriteOptions, type ContractWriteOptions, type EdgeNode, type ProjectTree, type StoryNode } from "../../map/index.js";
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

export async function pendChange(records: SchemaRecords, id: string, change: PlanChange, options?: PendOptions): Promise<Pended | null> {
  return (await pendChanges(records, id, [change], options))?.[0] ?? null;
}

export function pendChanges(records: SchemaRecords, id: string, changes: readonly PlanChange[], options?: PendOptions): Promise<Pended[] | null> {
  return records.inOneWrite(() => pendOnList(records, id, changes, options), options?.signal);
}

async function pendOnList(records: SchemaRecords, id: string, changes: readonly PlanChange[], options?: PendOptions): Promise<Pended[] | null> {
  const { testedNumbers: tested = [], ...write } = options ?? {};
  const increment = await liveRecord(records, id, ["increment"]);
  if (increment === null) return null;
  if (increment.fields.status !== "active") {
    throw new RangeError(`increment ${JSON.stringify(id)} is ${increment.fields.status}: only an active increment, one a session holds, takes pending changes`);
  }
  let pending = increment.fields.pending ?? [];
  const changed = changes.map((change) => change.record);
  const reads = await readsOfOneWrite(records, id, changed, () => pending);
  const work = new WorkModel(reads);
  const history = await records.history({ ids: [...changed, id], fields: ["status"] });
  const started = history.find((entry) => entry.recordId === id && entry.record.fields["status"] === "active");
  const results: Pended[] = [];
  for (const change of changes) {
    await checkReference(reads, "record", change.record, PLAN_RECORD);
    const record = (await liveRecord(reads, change.record, PLAN_RECORD.types))!;
    const own = history.filter((entry) => entry.recordId === record.id);
    if (started !== undefined && own[0]!.seq > started.seq) {
      if (options?.refusePlannedHere) throw new RangeError(`${record.type} ${JSON.stringify(record.id)} was planned on this increment, so no change to it can pend and nothing was written: move it with library edit, then give the others again`);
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
    const earlier = pending.find((entry) => entry.record === record.id);
    const head = { record: record.id, type: record.type, base: earlier?.base ?? own.at(-1)!.seq };
    let entry: PendingChange;
    if ("retire" in change) {
      entry = { ...head, retire: change.retire };
    } else {
      if (earlier !== undefined && "retire" in earlier) {
        throw new RangeError(`${record.type} ${JSON.stringify(record.id)} is pending retirement on this increment: it takes no edit after that`);
      }
      if (record.type === "edge") work.refuseEdgeEnds(change.fields);
      await work.refusePluginEdit(record as SchemaRecord<"story"> | SchemaRecord<"capability"> | SchemaRecord<"contract"> | SchemaRecord<"edge">, change.fields);
      const live = record.fields as Record<string, unknown>;
      const given = Object.keys(change.fields);
      const after = { ...(earlier?.after ?? {}), ...Object.fromEntries(given.map((field) => [field, change.fields[field] ?? null])) };
      const before = { ...Object.fromEntries(given.map((field) => [field, live[field] ?? null])), ...(earlier?.before ?? {}) };
      const merged = overlaid(record.type, live, after);
      records.check(record.type, merged);
      await checkReference(reads, "story", record.type === "capability" ? change.fields["story"] : undefined, "story");
      await checkReferences(reads, "dependsOn", change.fields["dependsOn"], "capability");
      await checkReference(reads, "capability", record.type === "contract" ? change.fields["capability"] : undefined, "capability");
      await checkReference(reads, "edge", record.type === "contract" ? change.fields["edge"] : undefined, "edge");
      entry = { ...head, before, after };
      if (record.type === "contract") {
        const title = change.fields["title"] === undefined ? await pendedTitle(work, record as SchemaRecord<"contract">, earlier?.after ?? {}, change.fields, merged, tested) : undefined;
        if (title !== undefined) entry = { ...head, before: { title: live["title"], ...before }, after: { ...after, title } };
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

async function pendedTitle(work: WorkModel, live: SchemaRecord<"contract">, earlier: Readonly<Record<string, unknown>>, fields: Readonly<Record<string, unknown>>, merged: Readonly<Record<string, unknown>>, tested: readonly string[]): Promise<string | undefined> {
  const pended = earlier["title"];
  const moves = Object.hasOwn(fields, "capability") || Object.hasOwn(fields, "edge");
  if (moves && typeof pended === "string" && merged["capability"] === live.fields.capability && merged["edge"] === live.fields.edge) return numberedAs(pended, contractNumber(live.fields.title));
  return work.contractTitle(overlaid("contract", live.fields, earlier) as SchemaRecord<"contract">["fields"], fields, tested, live.id);
}

export async function withPending(records: SchemaRecords, id: string, tree: ProjectTree): Promise<ProjectTree | null> {
  const increment = await liveRecord(records, id, ["increment"]);
  return increment === null ? null : overlay(tree, increment.fields.pending ?? []);
}

export async function stalePending(records: SchemaRecords, id: string): Promise<StalePending[] | null> {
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

export async function applyPending(records: SchemaRecords, work: WorkModel, retire: Retire, increment: SchemaRecord<"increment">, pr: string | undefined, options?: WriteOptions): Promise<AppliedPending> {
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
  const refused = new Map<string, UnappliedPending>();
  let progressed = true;
  while (tryable.length > 0 && progressed) {
    progressed = false;
    refused.clear();
    for (const change of tryable) {
      const { record, type, base } = change;
      try {
        if ("retire" in change) {
          await retire(record, `${change.retire} (${mark})`, options);
        } else {
          const fields = Object.fromEntries(Object.entries(change.after).map(([field, value]) => [field, value ?? undefined]));
          const write = { ...options, reason: mark };
          if (type === "story") await work.editStory(record, fields, write);
          else if (type === "capability") await work.editCapability(record, fields, { ...write, levelsChecked: true });
          else if (type === "edge") await work.editEdge(record, fields, write);
          else await work.editContract(record, fields, write);
        }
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
    }
    tryable = tryable.filter((change) => refused.has(change.record));
  }
  const unapplied = pending.flatMap((change) => {
    const one = stale.get(change.record) ?? refused.get(change.record);
    return one === undefined ? [] : [one];
  });
  return records.inOneWrite(() => closeList(records, increment, mark, { applied, unapplied, done }, options), options?.signal);
}

async function closeList(records: SchemaRecords, increment: SchemaRecord<"increment">, mark: string, run: { readonly applied: string[]; readonly unapplied: readonly UnappliedPending[]; readonly done: readonly PendingChange[] }, options?: WriteOptions): Promise<AppliedPending> {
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

async function listWithout(records: SchemaRecords, id: string, done: readonly PendingChange[]): Promise<PendingChange[]> {
  const list: PendingChange[] = [];
  for (const entry of (await liveRecord(records, id, ["increment"]))?.fields.pending ?? []) {
    const handled = done.find((change) => change.record === entry.record);
    if (handled === undefined) list.push(entry);
    else if (!isDeepStrictEqual(entry, handled)) {
      const written = (await records.history({ id: entry.record })).findLast((one) => one.seq > handled.base && appliedBy(one.reason, id));
      if (written === undefined) list.push(entry);
      else if (written.action !== "retired") list.push(rebased(entry, written));
    }
  }
  return list;
}

function rebased(change: PendingChange, written: HistoryEntry): PendingChange {
  if ("retire" in change) return { ...change, base: written.seq };
  const live = written.record.fields as Record<string, unknown>;
  return { ...change, base: written.seq, before: Object.fromEntries(Object.keys(change.before).map((field) => [field, live[field] ?? null])) };
}

export function dropPending(records: SchemaRecords, id: string, record: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
  return records.inOneWrite(() => dropFromList(records, id, record, reason, options), options?.signal);
}

async function dropFromList(records: SchemaRecords, id: string, record: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
  const increment = await liveRecord(records, id, ["increment"]);
  if (increment === null) return null;
  if (increment.fields.status === "closed") throw new RangeError(`increment ${JSON.stringify(id)} is closed: its pending changes were applied or dropped when it closed`);
  const pending = increment.fields.pending ?? [];
  const change = pending.find((entry) => entry.record === record);
  if (change === undefined) throw new RangeError(`increment ${JSON.stringify(id)} holds no pending change to ${JSON.stringify(record)}`);
  const rest = pending.filter((entry) => entry !== change);
  const why = `dropped the pending change to ${change.type} ${record}: ${reason}`;
  return (await records.edit(id, { pending: rest.length === 0 ? undefined : rest }, { ...options, reason: why })) as SchemaRecord<"increment"> | null;
}

export function trimPending(records: SchemaRecords, id: string, record: string, fields: readonly string[], options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
  return records.inOneWrite(() => trimOnList(records, id, record, fields, options), options?.signal);
}

async function trimOnList(records: SchemaRecords, id: string, record: string, fields: readonly string[], options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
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

export async function settleClosedPending(records: SchemaRecords, work: WorkModel, retire: Retire, options?: WriteOptions): Promise<SettledPending[]> {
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
      await records.edit(id, { pending: undefined }, { ...options, reason: droppedReason(dropped, fields.outcome?.disposition ?? "withdrawn") });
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
    const why = one.why === "stale"
      ? `stale: read at history entry #${one.base}, since moved by entry #${one.moved.seq} (${one.moved.action}${one.moved.at === "" ? "" : ` ${one.moved.at}`}${one.moved.actor === undefined ? "" : ` by ${one.moved.actor}`})`
      : `refused by its editor at history entry #${one.base}: ${one.refusal}`;
    const change = changes.get(one.record)!;
    const what = "retire" in change ? `retire it: ${change.retire}` : `set ${JSON.stringify(change.after)} (was ${JSON.stringify(change.before)})`;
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
  return Object.entries(change.before).some(([field, value]) => !isDeepStrictEqual(live[field] ?? null, value));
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
  const edgeNode = (edge: EdgeNode): EdgeNode => {
    const fields = after.get(edge.id);
    if (fields === undefined || !Object.hasOwn(fields, "description")) return edge;
    const { description: _, ...rest } = edge;
    const description = fields["description"] as string | null;
    return { ...rest, ...(description === null ? {} : { description }) };
  };
  const capabilityNode = (capability: CapabilityNode): CapabilityNode => {
    const fields = after.get(capability.id) ?? {};
    const linked = capability.dependsOn.filter((to) => !unlinked.some((edge) => edge.from === capability.id && edge.to === to));
    const { parent: had, ...node } = shown(capability);
    const parent = Object.hasOwn(fields, "parent") ? (fields["parent"] as string | null) : had;
    return {
      ...node,
      ...(parent === null || parent === undefined ? {} : { parent }),
      dependsOn: Object.hasOwn(fields, "dependsOn") ? [...((fields["dependsOn"] as string[] | null) ?? [])] : linked,
      proposed: Object.hasOwn(fields, "proposed") ? fields["proposed"] === true : capability.proposed,
      contracts: contracts.filter((one) => one.capability === capability.id && !retired.has(one.contract.id)).map(({ contract }) => shown(contract)),
    };
  };
  const stories: StoryNode[] = tree.stories
    .filter((story) => !retired.has(story.id))
    .map((story) => {
      const { edges, ...node } = shown(story);
      const kept = (edges ?? []).filter((edge) => !retired.has(edge.id)).map(edgeNode);
      return {
        ...node,
        capabilities: capabilities.filter((one) => one.story === story.id && !retired.has(one.capability.id)).map(({ capability }) => capabilityNode(capability)),
        ...(kept.length === 0 ? {} : { edges: kept }),
      };
    });
  return { ...(tree.anchor === undefined ? {} : { anchor: { ...tree.anchor } }), stories, arcs: tree.arcs.map((arc) => ({ ...arc, stories: [...arc.stories] })) };
}
