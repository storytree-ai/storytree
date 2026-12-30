import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { frontCovers } from "../../knowledge/notes/front-covers.js";
import { checkReferences, inProject, SchemaError, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";

import { applyRelink, capabilitiesOf, contractsOf, faceOf, relink, split } from "./plan-links.js";
import { capabilityNumber, contractNumber, sameMembers, separated } from "./plan-numbers.js";
import type { ContractProof } from "./plan-tree.js";

export interface PluginPlan {
  readonly story: { readonly title: string; readonly description?: string; readonly text?: string };
  readonly capabilities: readonly PluginPlanCapability[];
}
export interface PluginPlanCapability {
  readonly title: string;
  readonly description?: string;
  readonly text?: string;
  readonly proposed?: boolean;
  readonly dependsOn?: string[];
  readonly contracts: readonly { readonly title: string; readonly description?: string; readonly proof?: Readonly<ContractProof> }[];
}
export interface ImportedPluginPlan {
  readonly story: string;
  readonly added: string[];
  readonly edited: string[];
  readonly retired: string[];
  readonly kept: string[];
  readonly left: string[];
  readonly stood: string[];
  apart?: string[];
}
export interface PluginPlanHeld {
  readonly capabilities: readonly number[];
  readonly contracts: readonly string[];
  readonly versions?: readonly unknown[];
  readonly changes?: readonly { readonly from: unknown; readonly to: unknown }[];
}
export type PluginPlanOptions = WriteOptions & { adopt?: string; held?: PluginPlanHeld; refuse?: (id: string) => Promise<string | undefined> };

export const PLUGIN_STORY_FIELDS = ["title", "description", "text", "plugin"] as const;
export const PLUGIN_CAPABILITY_FIELDS = ["title", "description", "text", "proposed", "dependsOn", "story"] as const;
const PLUGIN_CONTRACT_FIELDS = ["title", "description", "proof", "capability"] as const;
const GUARDED_PLAN_FIELDS = new Set(["title", "description", "text", "proposed", "proof"]);
const PLAN_FIELDS = [...GUARDED_PLAN_FIELDS, "dependsOn"];

interface PlanImport {
  readonly records: SchemaRecords;
  readonly plugin: string;
  readonly options: PluginPlanOptions;
  readonly done: ImportedPluginPlan;
  readonly held: Map<string, unknown[]> | undefined;
  readonly heldCapabilities: Set<number> | undefined;
  readonly heldContracts: Set<string> | undefined;
  readonly touched: ReadonlySet<string> | undefined;
  readonly apart: Set<string>;
}

export async function syncPluginPlan(records: SchemaRecords, plugin: string, plan: PluginPlan, options: PluginPlanOptions): Promise<ImportedPluginPlan> {
  const { refuse: refusing, ...write } = options;
  if (refusing !== undefined) {
    const targets = new Set<string>();
    await sync(recordingTargets(records, targets), plugin, plan, write);
    for (const id of targets) {
      const message = await refusing(id);
      if (message !== undefined) throw new Error(message);
    }
  }
  return sync(records, plugin, plan, write);
}

function recordingTargets(records: SchemaRecords, targets: Set<string>): SchemaRecords {
  const standIn: Pick<SchemaRecords, "create" | "edit" | "retire"> = {
    async create(type, fields) {
      if (type === "contract") targets.add((fields as { capability: string }).capability);
      const now = new Date().toISOString();
      return { id: `${type}_${randomUUID().replaceAll("-", "").slice(0, 12)}`, type, fields, version: 1, createdAt: now, updatedAt: now } as never;
    },
    async edit(id) {
      if ((await records.get(id))?.type === "contract") targets.add(id);
      return records.get(id);
    },
    async retire(id) {
      if ((await records.get(id))?.type === "contract") targets.add(id);
    },
  };
  return new Proxy(records, {
    get: (target, name) => (name in standIn ? standIn[name as keyof typeof standIn] : bound(target, name)),
  });
}

function bound(target: SchemaRecords, name: string | symbol): unknown {
  const value = Reflect.get(target, name, target);
  return typeof value === "function" ? value.bind(target) : value;
}

async function sync(records: SchemaRecords, plugin: string, plan: PluginPlan, options: PluginPlanOptions): Promise<ImportedPluginPlan> {
  if (typeof plugin !== "string" || plugin === "") refuse("plugin", "a plugin's story names its plugin");
  const stories = await records.list("story");
  const own = stories.find((story) => story.fields.plugin === plugin);
  const story = storyToSync(stories, plugin, own, options.adopt, records.project);
  const capabilities = await numberedCapabilities(records, story);
  const changes = options.held?.changes;
  const touched = own === undefined || changes === undefined ? undefined : touchedBy(changes);
  const planned = await checkPlan(records, plan, touched);
  const storyFields = { ...plan.story, plugin };
  records.check("story", storyFields);
  const run: PlanImport = {
    records,
    plugin,
    options,
    done: { story: "", added: [], edited: [], retired: [], kept: [], left: [], stood: [] },
    heldCapabilities: options.held === undefined ? undefined : new Set(options.held.capabilities),
    heldContracts: options.held === undefined ? undefined : new Set(options.held.contracts),
    held: options.held?.versions === undefined || own === undefined ? undefined : heldValues(options.held.versions),
    touched,
    apart: new Set(),
  };
  refuseContractsWithNoCapability(run, plan, capabilities);
  await refuseTakenNumbers(run, plan, capabilities);
  const storyId = await syncStory(run, story, storyFields);
  for (const capability of plan.capabilities) await syncCapability(run, storyId, capability, capabilities.get(capabilityNumber(capability.title)!));
  await retireDropped(run, storyId, capabilities, planned);
  return { ...run.done, story: storyId, ...(changes === undefined ? {} : { apart: [...run.apart] }) };
}

function refuse(field: string, problem: string): never {
  throw new SchemaError("story", [{ field, problem }]);
}

function storyToSync(stories: readonly SchemaRecord<"story">[], plugin: string, own: SchemaRecord<"story"> | undefined, adopt: string | undefined, project: string | undefined): SchemaRecord<"story"> | undefined {
  if (adopt === undefined || adopt === own?.id) return own;
  if (own !== undefined) refuse("plugin", `${plugin}'s story is ${own.id}, not ${adopt}`);
  const story = stories.find((candidate) => candidate.id === adopt);
  if (story === undefined) refuse("plugin", `${adopt} is not a live story${inProject(project)} to adopt`);
  if (story.fields.mapped !== undefined) refuse("plugin", `${story.id} is imported from ${story.fields.mapped.from}, so it is that import's`);
  if (story.fields.plugin !== undefined) refuse("plugin", `${story.id} is ${story.fields.plugin}'s story`);
  return story;
}

async function numberedCapabilities(records: SchemaRecords, story: SchemaRecord<"story"> | undefined): Promise<Map<number, SchemaRecord<"capability">>> {
  const capabilities = new Map<number, SchemaRecord<"capability">>();
  for (const capability of story === undefined ? [] : await capabilitiesOf(records, story.id)) {
    const number = capabilityNumber(capability.fields.title);
    if (number === undefined) refuse("plugin", `${capability.id} (${capability.fields.title}) carries no number for the plan to match it by`);
    capabilities.set(number, capability);
  }
  return capabilities;
}

async function checkPlan(records: SchemaRecords, plan: PluginPlan, touched: ReadonlySet<string> | undefined): Promise<Set<number>> {
  const planned = new Set<number>();
  for (const capability of plan.capabilities) {
    const number = capabilityNumber(capability.title);
    if (number === undefined) refuse("plugin", `the plan's capability "${capability.title}" carries no number`);
    if (planned.has(number)) refuse("plugin", `the plan numbers two capabilities ${number}`);
    planned.add(number);
    const contracts = new Set<string>();
    for (const contract of capability.contracts) {
      const own = contractNumber(contract.title);
      if (own === undefined) refuse("plugin", `the plan's contract "${contract.title}" carries no number`);
      if (!own.startsWith(`${number}.`)) refuse("plugin", `the plan's contract ${own} is under capability ${number}`);
      if (contracts.has(own)) refuse("plugin", `the plan numbers two contracts ${own}`);
      contracts.add(own);
      records.check("contract", { ...contract, capability: "capability_000000000000" });
    }
    records.check("capability", { ...withoutContracts(capability), proposed: capability.proposed ?? true, story: "story_000000000000" });
    if (!untouched(touched, `capability ${number}:dependsOn`)) await checkReferences(records, "dependsOn", capability.dependsOn, "capability");
  }
  return planned;
}

function untouched(touched: ReadonlySet<string> | undefined, key: string): boolean {
  return touched !== undefined && !touched.has(key);
}

function neitherAddedNorDropped(run: PlanImport, key: string): boolean {
  return untouched(run.touched, `${key}:added`) && untouched(run.touched, `${key}:dropped`);
}

function refuseContractsWithNoCapability(run: PlanImport, plan: PluginPlan, capabilities: ReadonlyMap<number, SchemaRecord<"capability">>): void {
  for (const capability of plan.capabilities) {
    const number = capabilityNumber(capability.title)!;
    if (capabilities.has(number) || !untouched(run.touched, `capability ${number}:added`)) continue;
    const changed = capability.contracts.find(({ title }) => !untouched(run.touched, `contract ${contractNumber(title)}`));
    if (changed === undefined) continue;
    refuse("plugin", `the branch changed the plan's contract "${changed.title}", but its capability "${capability.title}" is not live in the library${inProject(run.records.project)} and the branch did not add it: another lane may have retired it, and an import from a branch never brings it back, so put the contract on a capability the library holds or one the branch adds`);
  }
}

async function refuseTakenNumbers(run: PlanImport, plan: PluginPlan, capabilities: ReadonlyMap<number, SchemaRecord<"capability">>): Promise<void> {
  if (run.held === undefined) return;
  for (const capability of plan.capabilities) {
    const found = capabilities.get(capabilityNumber(capability.title)!);
    if (found === undefined) continue;
    const live = new Map((await contractsOf(run.records, found.id)).map((contract) => [contractNumber(contract.fields.title), contract]));
    for (const { title } of capability.contracts) {
      const number = contractNumber(title)!;
      const taken = live.get(number);
      if (taken === undefined || untouched(run.touched, `contract ${number}`)) continue;
      const history = await run.records.history({ id: taken.id });
      const held = run.held.get(`contract ${number}:title`) ?? [];
      const titles = [taken.fields.title, ...history.map((entry) => (entry.record.fields as { title?: unknown }).title)];
      if (held.length === run.options.held!.versions!.length || titles.some((own) => held.some((value) => isDeepStrictEqual(value, own)))) continue;
      const writer = history.find((entry) => entry.action === "created")?.actor ?? "an unknown writer";
      refuse("plugin", `contract ${number} is ${taken.id} (${taken.fields.title}), written by ${writer}: another branch took the number, so renumber the plan's contract "${title}"`);
    }
  }
}

async function update(run: PlanImport, record: SchemaRecord, fields: Record<string, unknown>, owned: readonly string[], key: string): Promise<void> {
  const { held, done } = run;
  const live = record.fields as Record<string, unknown>;
  const differing = owned.filter((field) => !isDeepStrictEqual(fields[field], live[field]));
  const changed = differing.filter((field) => !untouched(run.touched, `${key}:${field}`));
  if (changed.length < differing.length) run.apart.add(record.id);
  const stands = (field: string): boolean => held !== undefined && GUARDED_PLAN_FIELDS.has(field) && !(held.get(`${key}:${field}`) ?? []).some((value) => isDeepStrictEqual(value, live[field]));
  if (changed.some(stands)) done.stood.push(record.id);
  const edit = Object.fromEntries(changed.filter((field) => !stands(field)).map((field) => [field, fields[field]]));
  if (Object.keys(edit).length === 0) {
    done.kept.push(record.id);
    return;
  }
  await run.records.edit(record.id, edit, run.options);
  done.edited.push(record.id);
}

function heldRecord(run: PlanImport, record: SchemaRecord<"capability" | "contract">, key: string): boolean {
  return run.held === undefined || (run.held.get(`${key}:title`) ?? []).some((value) => isDeepStrictEqual(value, record.fields.title));
}

async function syncStory(run: PlanImport, story: SchemaRecord<"story"> | undefined, storyFields: PluginPlan["story"] & { plugin: string }): Promise<string> {
  if (story === undefined) {
    const created = await run.records.create("story", storyFields, run.options);
    run.done.added.push(created.id);
    return created.id;
  }
  await update(run, story, storyFields, PLUGIN_STORY_FIELDS, "story");
  return story.id;
}

async function syncCapability(run: PlanImport, storyId: string, capability: PluginPlanCapability, found: SchemaRecord<"capability"> | undefined): Promise<void> {
  const { dependsOn: wanted, ...fields } = { ...withoutContracts(capability), proposed: capability.proposed ?? true, story: storyId };
  const contracts = new Map<string, SchemaRecord<"contract">>();
  const key = `capability ${capabilityNumber(capability.title)}`;
  let stored = found;
  if (stored === undefined && untouched(run.touched, `${key}:added`)) {
    for (const { title } of [capability, ...capability.contracts]) run.apart.add(title);
    return;
  }
  if (stored === undefined) {
    const links = wanted === undefined ? undefined : await split(run.records, storyId, wanted);
    stored = await run.records.create("capability", { ...fields, ...(links === undefined ? {} : { dependsOn: links.cross }) }, run.options);
    for (const to of links?.same ?? []) await run.records.create("edge", { from: stored.id, to }, run.options);
    run.done.added.push(stored.id);
  } else {
    await updateCapability(run, stored, key, fields, wanted ?? []);
    for (const contract of await contractsOf(run.records, stored.id)) contracts.set(contractNumber(contract.fields.title) ?? contract.id, contract);
  }
  await syncContracts(run, stored.id, capability, contracts, found === undefined);
}

async function updateCapability(run: PlanImport, stored: SchemaRecord<"capability">, key: string, fields: Record<string, unknown> & { story: string }, wanted: string[]): Promise<void> {
  const relinks = !sameMembers(await faceOf(run.records, stored.id), wanted);
  await update(run, stored, { ...fields, ...(relinks ? {} : { dependsOn: stored.fields.dependsOn }) }, relinks ? PLUGIN_CAPABILITY_FIELDS.filter((field) => field !== "dependsOn") : PLUGIN_CAPABILITY_FIELDS, key);
  if (!relinks) return;
  if (untouched(run.touched, `${key}:dependsOn`)) {
    run.apart.add(stored.id);
    return;
  }
  const own = { id: stored.id, story: fields.story, face: wanted, listed: stored.fields.dependsOn ?? [] };
  await applyRelink(run.records, await relink(run.records, own, own), run.options);
  if (run.done.kept.at(-1) === stored.id) run.done.kept.pop();
  if (!run.done.edited.includes(stored.id)) run.done.edited.push(stored.id);
}

async function syncContracts(run: PlanImport, capabilityId: string, capability: PluginPlanCapability, contracts: Map<string, SchemaRecord<"contract">>, fresh: boolean): Promise<void> {
  for (const contract of capability.contracts) {
    const number = contractNumber(contract.title)!;
    const fieldsOf = { ...contract, title: separated(contract.title), capability: capabilityId };
    const theirs = contracts.get(number);
    contracts.delete(number);
    if (theirs === undefined && !fresh && untouched(run.touched, `contract ${number}`)) run.apart.add(contract.title);
    else if (theirs === undefined) run.done.added.push((await run.records.create("contract", fieldsOf, run.options)).id);
    else await update(run, theirs, fieldsOf, PLUGIN_CONTRACT_FIELDS, `contract ${number}`);
  }
  for (const [number, gone] of contracts) {
    if (neitherAddedNorDropped(run, `contract ${number}`)) {
      run.apart.add(gone.id);
      continue;
    }
    if ((run.heldContracts !== undefined && !run.heldContracts.has(number)) || !heldRecord(run, gone, `contract ${number}`)) {
      run.done.left.push(gone.id);
      continue;
    }
    await run.records.retire(gone.id, `${run.plugin}'s plan no longer holds it`, run.options);
    run.done.retired.push(gone.id);
  }
}

async function retireDropped(run: PlanImport, storyId: string, capabilities: ReadonlyMap<number, SchemaRecord<"capability">>, planned: ReadonlySet<number>): Promise<void> {
  for (const [number, gone] of capabilities) {
    if (planned.has(number)) continue;
    if (neitherAddedNorDropped(run, `capability ${number}`)) {
      for (const record of [gone, ...(await contractsOf(run.records, gone.id))]) run.apart.add(record.id);
      continue;
    }
    if ((run.heldCapabilities !== undefined && !run.heldCapabilities.has(number)) || !heldRecord(run, gone, `capability ${number}`)) {
      run.done.left.push(gone.id, ...(await contractsOf(run.records, gone.id)).map((contract) => contract.id));
      continue;
    }
    await run.records.inOneWrite(async () => {
      for (const cover of await frontCovers(run.records, gone.id)) {
        await run.records.edit(cover.id, { frontCoverOf: [...new Set((cover.fields.frontCoverOf ?? []).map((shelf) => (shelf === gone.id ? storyId : shelf)))] }, run.options);
        run.done.edited.push(cover.id);
      }
    }, run.options.signal);
    for (const contract of await contractsOf(run.records, gone.id)) {
      await run.records.retire(contract.id, `${run.plugin}'s plan no longer holds its capability`, run.options);
      run.done.retired.push(contract.id);
    }
    for (const edge of await run.records.list("edge")) {
      if (edge.fields.from !== gone.id && edge.fields.to !== gone.id) continue;
      await run.records.retire(edge.id, `${run.plugin}'s plan no longer holds its capability`, run.options);
      run.done.retired.push(edge.id);
    }
    await run.records.retire(gone.id, `${run.plugin}'s plan no longer holds it`, run.options);
    run.done.retired.push(gone.id);
  }
}

function planRecords(version: unknown): [string, Record<string, unknown>][] {
  const found: [string, Record<string, unknown>][] = [];
  const object = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined);
  const story = object(object(version)?.story);
  if (story !== undefined) found.push(["story", story]);
  const capabilities = object(version)?.capabilities;
  for (const capability of Array.isArray(capabilities) ? capabilities.map(object) : []) {
    const number = typeof capability?.title === "string" ? capabilityNumber(capability.title) : undefined;
    if (number === undefined) continue;
    found.push([`capability ${number}`, { ...capability, proposed: capability!.proposed ?? true }]);
    for (const contract of Array.isArray(capability!.contracts) ? capability!.contracts.map(object) : []) {
      const own = typeof contract?.title === "string" ? contractNumber(contract.title) : undefined;
      if (own !== undefined) found.push([`contract ${own}`, { ...contract, title: separated(contract!.title as string) }]);
    }
  }
  return found;
}

function heldValues(versions: readonly unknown[]): Map<string, unknown[]> {
  const values = new Map<string, unknown[]>();
  for (const [key, fields] of versions.flatMap(planRecords)) {
    for (const field of GUARDED_PLAN_FIELDS) values.set(`${key}:${field}`, [...(values.get(`${key}:${field}`) ?? []), fields[field]]);
  }
  return values;
}

function touchedBy(changes: NonNullable<PluginPlanHeld["changes"]>): Set<string> {
  const touched = new Set<string>();
  const compared = (fields: Record<string, unknown> | undefined, field: string): unknown => (field === "dependsOn" ? [...new Set((fields?.[field] as string[] | undefined) ?? [])].sort() : fields?.[field]);
  for (const { from, to } of changes) {
    const before = new Map(planRecords(from));
    const after = new Map(planRecords(to));
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const one = before.get(key);
      const other = after.get(key);
      const parts = PLAN_FIELDS.filter((field) => !isDeepStrictEqual(compared(one, field), compared(other, field)));
      if (one === undefined) parts.push("added");
      if (other === undefined) parts.push("dropped");
      if (parts.length === 0) continue;
      touched.add(key);
      for (const part of parts) touched.add(`${key}:${part}`);
    }
  }
  return touched;
}

function withoutContracts({ contracts: _contracts, ...fields }: PluginPlanCapability): Omit<PluginPlanCapability, "contracts"> {
  return fields;
}

export function pluginsOwn(type: "story" | "capability" | "contract" | "edge", field: string, plugin: string): SchemaError {
  return new SchemaError(type, [{ field, problem: `this is ${plugin}'s plan: edit plugins/${plugin}'s plan file in the factory and import it (storytree plugin import-plan ${plugin})` }]);
}
