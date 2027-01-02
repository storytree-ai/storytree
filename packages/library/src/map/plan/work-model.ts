import path from "node:path";

import { isInsufficientPrivilege } from "@storytree/database-connection/connection-error";
import { byCreation, checkReference, checkReferences, couldBeId, declaredEdit, DependencyLoopError, type FieldsOf, type ListChanges, inProject, inTurn, liveRecord, refuseUnread, loopThrough, type RecordStore, SchemaError, type SchemaRecord, stepsNamed, type WriteOptions } from "../../records/index.js";

import { frontCovers } from "../../knowledge/notes/front-covers.js";
import { applyRelink, capabilitiesOf, contractsOf, dependentsOf, faceOf, faces, isNew, linksNow, type PendingPlanChange, relink, relisted, split, withFace } from "./plan-links.js";
import { capabilityNumber, contractNumber, nextFree, numberedAs, separated, within } from "./plan-numbers.js";
import { type Anchor, ANCHOR_ID, type AnchorEdit, type ArcNode, type ProjectTree, treeOf } from "./plan-tree.js";
import { type ImportedPluginPlan, PLUGIN_CAPABILITY_FIELDS, PLUGIN_STORY_FIELDS, type PluginPlan, type PluginPlanOptions, pluginsOwn, syncPluginPlan } from "./plugin-plan.js";
import { historyOf, PR_CUTOVER_ID, type PrCutover } from "./pr-cutover.js";
import { RetireRefusedError } from "./retire-refused.js";

export type NewStory = Omit<FieldsOf<"story">, "mapped" | "plugin">;
export interface MappedPackage {
  readonly package: string;
  readonly title: string;
  readonly description?: string;
  readonly folders: readonly string[];
}
export interface MappedStories {
  readonly added: SchemaRecord<"story">[];
  readonly retired: string[];
  readonly kept: string[];
}
export type NewCapability = Omit<FieldsOf<"capability">, "proposed"> & { proposed?: boolean };
export type NewContract = FieldsOf<"contract">;
export type NewEdge = FieldsOf<"edge">;
export type EdgeEdit = { description?: string | undefined };
export interface MovedToEdges {
  readonly edges: string[];
  readonly capabilities: string[];
}
export type CapabilityEdit = { [F in keyof FieldsOf<"capability">]?: FieldsOf<"capability">[F] | undefined };
export type StoryEdit = { [F in keyof NewStory]?: NewStory[F] | undefined };
export type ContractEdit = { [F in keyof FieldsOf<"contract">]?: FieldsOf<"contract">[F] | undefined };
export interface ContractWriteOptions extends WriteOptions {
  readonly testedNumbers?: readonly string[];
}
export interface CapabilityWriteOptions extends WriteOptions {
  readonly pending?: readonly PendingPlanChange[];
  readonly levels?: readonly string[] | undefined;
  readonly levelsChecked?: boolean | undefined;
  readonly relist?: ((live: readonly string[]) => readonly string[]) | undefined;
}

export interface PlanPendingStep {
  readonly step: "plan pending";
  open(records: RecordStore): Promise<readonly { readonly id: string; readonly changes: readonly PendingPlanChange[] }[]>;
  over(records: RecordStore, holderId: string, tree: ProjectTree): Promise<ProjectTree | null>;
}
export interface PlanArcsStep {
  readonly step: "plan arcs";
  arcs(records: RecordStore): Promise<ArcNode[]>;
}

export class WorkModel {
  readonly #records: RecordStore;
  readonly #serially = inTurn();

  constructor(records: RecordStore) {
    this.#records = records;
  }

  addStory(story: NewStory, options?: WriteOptions): Promise<SchemaRecord<"story">> {
    return this.#serially(() => {
      refuseMapped(story);
      return this.#records.create("story", story, options);
    });
  }

  mapStories(from: string, packages: readonly MappedPackage[], options?: WriteOptions): Promise<MappedStories> {
    return this.#serially(async () => {
      const mapped = new Map<string, SchemaRecord<"story">>();
      for (const story of (await this.#records.list("story")).sort(byCreation)) {
        if (story.fields.mapped?.from === from) mapped.set(story.fields.mapped.package, story);
      }
      const named = new Set(packages.map((found) => found.package));
      const added: SchemaRecord<"story">[] = [];
      const kept: string[] = [];
      for (const found of packages) {
        const story = mapped.get(found.package);
        if (story !== undefined) {
          kept.push(story.id);
          continue;
        }
        const fields = { title: found.title, ...(found.description === undefined ? {} : { description: found.description }), mapped: { from, package: found.package, folders: [...found.folders] } };
        added.push(await this.#records.create("story", fields, options));
      }
      const retired: string[] = [];
      for (const [pkg, story] of mapped) {
        if (named.has(pkg)) continue;
        await this.#records.retire(story.id, `its package ${pkg} is no longer in ${from}`, options);
        retired.push(story.id);
      }
      return { added, retired, kept };
    });
  }

  importPluginPlan(plugin: string, plan: PluginPlan, options: PluginPlanOptions = {}): Promise<ImportedPluginPlan> {
    return this.#serially(() => syncPluginPlan(this.#records, plugin, plan, options));
  }

  retire(id: string, reason: string, options?: WriteOptions): Promise<void> {
    return this.#serially(async () => {
      if ((await liveRecord(this.#records, id, ["capability"])) !== null) {
        const capabilities = await this.#records.select("capability", ["dependsOn"]);
        const live = new Set(capabilities.map((capability) => capability.id));
        const byEdge = (await this.#records.list("edge")).filter((edge) => edge.fields.to === id && live.has(edge.fields.from)).map((edge) => edge.fields.from);
        const dependents = [...new Set([...capabilities.filter((capability) => capability.fields.dependsOn?.includes(id) === true).map((capability) => capability.id), ...byEdge])];
        if (dependents.length > 0) throw new RetireRefusedError(id, dependents, "dependsOn");
        const covers = await frontCovers(this.#records, id);
        if (covers.length > 0) throw new RetireRefusedError(id, covers.map((cover) => cover.id), "frontCoverOf");
        for (const edge of await this.#records.list("edge")) {
          if (edge.fields.from === id) await this.#records.retire(edge.id, reason, options);
        }
      }
      await this.#records.retire(id, reason, options);
    });
  }

  addCapability(capability: NewCapability, options?: CapabilityWriteOptions): Promise<SchemaRecord<"capability">> {
    return this.#serially(async () => {
      this.#refusePlugins("capability", "story", await this.#pluginOfStory(capability.story));
      await checkReference(this.#records, "story", capability.story, "story");
      await checkReferences(this.#records, "dependsOn", capability.dependsOn, "capability");
      const covers = await this.#covered(capability.story, capability.covers);
      if (capability.parent !== undefined) await this.refuseParent(capability.parent, capability.story, undefined, { levels: options?.levels });
      const { pending = [], levels: _levels, ...write } = options ?? {};
      const title = await this.#capabilityNumbered(capability.title, capability.story, pending);
      const links = !Array.isArray(capability.dependsOn) ? undefined : await split(this.#records, capability.story, capability.dependsOn);
      const fields = { ...capability, title, proposed: capability.proposed ?? true, ...(covers === undefined ? {} : { covers }), ...(links === undefined ? {} : { dependsOn: links.cross }) };
      const created = await this.#records.create("capability", fields, write);
      if (links === undefined) return created;
      for (const to of links.same) await this.#records.create("edge", { from: created.id, to }, write);
      return withFace(created, await faceOf(this.#records, created.id));
    });
  }

  editCapability(id: string, fields: CapabilityEdit, options?: CapabilityWriteOptions & ListChanges): Promise<SchemaRecord<"capability"> | null> {
    const withFaceNow = async (): Promise<object | undefined> => {
      const stored = await liveRecord(this.#records, id, ["capability"]);
      return stored === null ? undefined : { ...stored.fields, dependsOn: await faceOf(this.#records, id) };
    };
    return this.#serially(() => {
      const relist = options?.relist;
      if (relist === undefined) return declaredEdit(this.#records, id, fields, options, (edit, declared) => this.#editCapability(id, edit, declared), withFaceNow);
      return this.#records.inOneWrite(async () => {
        const live = await faceOf(this.#records, id);
        return this.#editCapability(id, { ...fields, dependsOn: [...relist(live)] }, { ...options, read: { ...options?.read, dependsOn: live } });
      }, options?.signal);
    });
  }

  async #editCapability(id: string, fields: CapabilityEdit, options?: CapabilityWriteOptions & ListChanges): Promise<SchemaRecord<"capability"> | null> {
    if (!("dependsOn" in fields)) return this.#writeCapability(id, fields, options);
    return this.#records.inOneWrite(async () => {
      refuseUnread(id, { dependsOn: await faceOf(this.#records, id) }, ["dependsOn"], options?.read, this.#records.hasRead(id));
      return this.#writeCapability(id, fields, options);
    }, options?.signal);
  }

  async #writeCapability(id: string, fields: CapabilityEdit, options?: CapabilityWriteOptions & ListChanges): Promise<SchemaRecord<"capability"> | null> {
    const stored = (await liveRecord(this.#records, id, ["capability"])) as SchemaRecord<"capability"> | null;
    if (stored === null) return null;
    await this.refusePluginEdit(stored, fields);
    await checkReference(this.#records, "story", fields.story, "story");
    await checkReferences(this.#records, "dependsOn", fields.dependsOn, "capability");
    if (Array.isArray(fields.dependsOn)) await this.#refuseLoop(id, fields.dependsOn);
    if (fields.story !== undefined && fields.story !== stored.fields.story) await this.#refuseNestedMove(stored, "parent" in fields);
    if (fields.title !== undefined || fields.story !== undefined) await this.#refuseTakenCapabilityNumber(fields.title ?? stored.fields.title, fields.story ?? stored.fields.story, id);
    if (fields.parent !== undefined) await this.refuseParent(fields.parent, fields.story ?? stored.fields.story, id, { levels: options?.levels, levelsChecked: options?.levelsChecked });
    let edit: CapabilityEdit = fields;
    if ("story" in fields || "covers" in fields) {
      const covers = await this.#covered(fields.story ?? stored.fields.story, "covers" in fields ? fields.covers : stored.fields.covers, id);
      if ("covers" in fields) edit = { ...fields, covers };
    }
    const listed = !("dependsOn" in fields) || fields.dependsOn === undefined || Array.isArray(fields.dependsOn);
    const relinks = listed && ("dependsOn" in fields || ("story" in fields && fields.story !== stored.fields.story));
    if (!relinks) return (await this.#records.edit(id, edit, options)) as SchemaRecord<"capability"> | null;
    const story = fields.story ?? stored.fields.story;
    const links = "dependsOn" in fields ? { face: fields.dependsOn ?? [], listed: stored.fields.dependsOn ?? [] } : await linksNow(this.#records, id);
    const own = { ...links, id, story };
    const dependents = story === stored.fields.story ? [] : await dependentsOf(this.#records, id);
    const plans = [await relink(this.#records, own, own), ...(await Promise.all(dependents.map(async (dependent) => relink(this.#records, dependent, own))))];
    const { dependsOn: _given, ...rest } = edit;
    const lists = relisted(plans[0]!.listed, plans[0]!.cross);
    const written = Object.keys(rest).length === 0 && lists === undefined ? stored : ((await this.#records.edit(id, rest, { ...options, ...lists })) as SchemaRecord<"capability"> | null);
    const { read: _read, ...elsewhere } = options ?? {};
    for (const plan of plans) await applyRelink(this.#records, plan, elsewhere);
    return written === null ? null : withFace(written, await faceOf(this.#records, id));
  }

  setProposed(id: string, proposed: boolean, options?: WriteOptions): Promise<SchemaRecord<"capability"> | null> {
    return this.editCapability(id, { proposed }, options);
  }

  addContract(contract: NewContract, options?: ContractWriteOptions & { readonly id?: string }): Promise<SchemaRecord<"contract">> {
    return this.#serially(async () => {
      if (contract.edge !== undefined && contract.capability === undefined) return this.#addEdgeContract(contract, options);
      this.#refusePlugins("contract", "capability", await this.#pluginOfCapability(contract.capability));
      await checkReference(this.#records, "capability", contract.capability, "capability");
      const title = await this.#numbered(contract.title, contract.capability!, options?.testedNumbers ?? [], options?.id);
      return this.#records.create("contract", { ...contract, title }, options);
    });
  }

  addEdge(edge: NewEdge, options?: CapabilityWriteOptions & { readonly id?: string }): Promise<SchemaRecord<"edge">> {
    return this.#serially(async () => {
      const { pending = [], levels: _levels, ...write } = options ?? {};
      await checkReference(this.#records, "from", edge.from, "capability");
      await checkReference(this.#records, "to", edge.to, "capability");
      const from = couldBeId(edge.from) ? ((await this.#records.get(edge.from)) as SchemaRecord<"capability"> | null) : null;
      const to = couldBeId(edge.to) ? ((await this.#records.get(edge.to)) as SchemaRecord<"capability"> | null) : null;
      if (from !== null && to !== null) {
        this.#refusePlugins("edge", "from", await this.#pluginOfStory(from.fields.story));
        const refuse = (field: string, problem: string): never => { throw new SchemaError("edge", [{ field, problem }]); };
        if (from.id === to.id) refuse("to", "a capability does not depend on itself");
        if (from.fields.story !== to.fields.story) refuse("to", `${to.id} is another story's capability: a link between stories is a dependsOn on ${from.id}, not an edge`);
        const face = await faceOf(this.#records, from.id);
        if (face.includes(to.id)) refuse("to", `${from.id} already depends on ${to.id}`);
        const known = await faces(this.#records, pending);
        await this.#refuseLoop(from.id, [...(known.get(from.id) ?? []), to.id], known);
      }
      return this.#records.create("edge", edge, write);
    });
  }

  editEdge(id: string, fields: EdgeEdit, options?: WriteOptions & ListChanges): Promise<SchemaRecord<"edge"> | null> {
    return this.#serially(() => declaredEdit(this.#records, id, fields, options, async (fields, options) => {
      const stored = (await liveRecord(this.#records, id, ["edge"])) as SchemaRecord<"edge"> | null;
      if (stored === null) return null;
      this.refuseEdgeEnds(fields);
      await this.refusePluginEdit(stored, fields);
      return (await this.#records.edit(id, fields, options)) as SchemaRecord<"edge"> | null;
    }));
  }

  async dependsOn(id: string): Promise<string[] | null> {
    if ((await liveRecord(this.#records, id, ["capability"])) === null) return null;
    return faceOf(this.#records, id);
  }

  moveDependsOnToEdges(options?: WriteOptions): Promise<MovedToEdges> {
    return this.#serially(async () => {
      const capabilities = new Map((await this.#records.list("capability")).map((capability) => [capability.id, capability]));
      const edges = await this.#records.list("edge");
      const moved: MovedToEdges = { edges: [], capabilities: [] };
      for (const capability of [...capabilities.values()].sort(byCreation)) {
        const stored = capability.fields.dependsOn ?? [];
        const same = stored.filter((to) => to !== capability.id && capabilities.get(to)?.fields.story === capability.fields.story);
        if (same.length === 0) continue;
        for (const to of same) {
          if (edges.some((edge) => edge.fields.from === capability.id && edge.fields.to === to)) continue;
          moved.edges.push((await this.#records.create("edge", { from: capability.id, to }, options)).id);
        }
        await this.#records.edit(capability.id, {}, { ...options, remove: { dependsOn: same } });
        moved.capabilities.push(capability.id);
      }
      return moved;
    });
  }

  editStory(id: string, fields: StoryEdit, options?: WriteOptions & ListChanges): Promise<SchemaRecord<"story"> | null> {
    return this.#serially(() => declaredEdit(this.#records, id, fields, options, async (fields, options) => {
      refuseMapped(fields);
      const stored = (await liveRecord(this.#records, id, ["story"])) as SchemaRecord<"story"> | null;
      if (stored === null) return null;
      await this.refusePluginEdit(stored, fields);
      return (await this.#records.edit(id, { audience: undefined, ...fields } as StoryEdit, options)) as SchemaRecord<"story"> | null;
    }));
  }

  editContract(id: string, fields: ContractEdit, options?: ContractWriteOptions & ListChanges): Promise<SchemaRecord<"contract"> | null> {
    const { testedNumbers: tested = [], ...given } = options ?? {};
    return this.#serially(() => declaredEdit(this.#records, id, fields, given, async (fields, write) => {
      const own = (await liveRecord(this.#records, id, ["contract"])) as SchemaRecord<"contract"> | null;
      if (own === null) return null;
      await this.refusePluginEdit(own, fields);
      await checkReference(this.#records, "capability", fields.capability, "capability");
      await checkReference(this.#records, "edge", fields.edge, "edge");
      const owner = ownerOf(fields);
      const titled = await this.contractTitle(own.fields, fields, tested, id);
      if (titled !== undefined) fields = { ...fields, title: titled };
      const after = { ...own.fields, ...fields, ...owner };
      if (fields.title !== undefined || fields.capability !== undefined || fields.edge !== undefined) {
        const title = after.title;
        if (typeof title === "string" && after.edge !== undefined && after.capability === undefined) await this.#refuseTakenStoryNumber(title, after.edge, id);
        else if (typeof title === "string" && couldBeId(after.capability)) await this.#refuseTakenNumber(title, after.capability, id);
      }
      const edit = { ...fields, ...owner, ...(typeof fields.title === "string" ? { title: separated(fields.title) } : {}) };
      return (await this.#records.edit(id, edit, write)) as SchemaRecord<"contract"> | null;
    }));
  }

  async contractTitle(own: FieldsOf<"contract">, edit: ContractEdit, tested: readonly string[], self: string): Promise<string | undefined> {
    const moved = edit.title === undefined && edit.capability !== undefined && edit.capability !== own.capability ? await this.#movedTitle(own.title, edit.capability, tested, self) : undefined;
    const after = { ...own, ...edit, ...ownerOf(edit) };
    const title = moved ?? after.title;
    if (after.edge === undefined || after.capability !== undefined || (edit.title === undefined && edit.edge === undefined) || typeof title !== "string" || contractNumber(title) !== undefined) return moved;
    const number = contractNumber(own.title);
    return number !== undefined ? `${number} · ${title}` : this.#numbered(title, (await this.#fromOf(after.edge))!, tested, self);
  }

  async refusePendedNumber(title: unknown, { capability, edge }: Readonly<Record<string, unknown>>, self: string): Promise<void> {
    const number = typeof title === "string" ? contractNumber(title) : undefined;
    if (number === undefined) return;
    const owners = couldBeId(capability) ? await this.#beside(capability) : await this.#storyOwners(edge);
    if (owners !== undefined) await this.#refusePended(number, owners, self);
  }

  async refuseLoop(id: string, dependsOn: readonly unknown[], pending: readonly PendingPlanChange[]): Promise<void> {
    await this.#refuseLoop(id, dependsOn, await faces(this.#records, pending));
  }

  async #movedTitle(title: string, capability: string, tested: readonly string[], self: string): Promise<string | undefined> {
    const prefix = /^(\d+) · /.exec((await this.#titleOf(capability)) ?? "")?.[1];
    if (prefix === undefined || contractNumber(title)?.startsWith(`${prefix}.`)) return undefined;
    return this.#numbered(numberedAs(title, undefined), capability, tested, self);
  }

  async projectTree(): Promise<ProjectTree> {
    const [stories, capabilities, contracts, edges, arcs, anchor] = await Promise.all([
      this.#records.list("story"),
      this.#records.list("capability"),
      this.#records.list("contract"),
      this.#records.list("edge"),
      stepsNamed<PlanArcsStep>("plan arcs")[0]?.arcs(this.#records) ?? [],
      this.anchor(),
    ]);
    return treeOf({ stories, capabilities, contracts, edges, arcs, anchor });
  }

  async anchor(): Promise<Anchor | undefined> {
    const record = (await liveRecord(this.#records, ANCHOR_ID, ["anchor"])) as SchemaRecord<"anchor"> | null;
    if (record === null || (record.fields.what === undefined && record.fields.audience === undefined)) return undefined;
    return { ...record.fields };
  }

  setAnchor(fields: AnchorEdit, options?: WriteOptions): Promise<SchemaRecord<"anchor"> | null> {
    return this.#serially(async () => {
      if ((await liveRecord(this.#records, ANCHOR_ID, ["anchor"])) === null) {
        const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
        return this.#records.create("anchor", given as Anchor, { ...options, id: ANCHOR_ID });
      }
      return (await this.#records.edit(ANCHOR_ID, fields, options)) as SchemaRecord<"anchor"> | null;
    }).catch(nullIfForbidden);
  }

  async prCutover(): Promise<PrCutover | undefined> {
    const record = (await liveRecord(this.#records, PR_CUTOVER_ID, ["prCutover"])) as SchemaRecord<"prCutover"> | null;
    return record === null ? undefined : { ...record.fields };
  }

  setPrCutover(fields: Partial<PrCutover>, options?: WriteOptions): Promise<SchemaRecord<"prCutover"> | null> {
    return this.#serially(async () => {
      if ((await liveRecord(this.#records, PR_CUTOVER_ID, ["prCutover"])) === null) {
        const before = fields.before !== undefined ? fields.before : fields.repository === undefined ? undefined : historyOf(fields.repository);
        return this.#records.create("prCutover", { ...fields, before } as PrCutover, { ...options, id: PR_CUTOVER_ID });
      }
      return (await this.#records.edit(PR_CUTOVER_ID, fields, options)) as SchemaRecord<"prCutover"> | null;
    }).catch(nullIfForbidden);
  }

  async #numbered(title: string, capability: string, tested: readonly string[], self?: string): Promise<string> {
    if (typeof title !== "string" || !couldBeId(capability)) return title;
    if (contractNumber(title) !== undefined) {
      await this.#refuseTakenNumber(title, capability, self);
      return separated(title);
    }
    const prefix = /^(\d+) · /.exec((await this.#titleOf(capability)) ?? "")?.[1];
    if (prefix === undefined) return title;
    const own = (numbers: readonly (string | undefined)[]) => numbers.flatMap((number) => (number?.startsWith(`${prefix}.`) ? [Number(number.slice(prefix.length + 1))] : []));
    const beside = await this.#beside(capability);
    const live = (await this.#records.list("contract")).filter(({ fields }) => fields.capability === capability || beside.has(fields.edge ?? ""));
    const planned = own([...live.map((contract) => contractNumber(contract.fields.title)), ...(await this.#pended(beside, self)).map(({ number }) => number)]);
    return `${prefix}.${Math.max(0, ...planned, ...own(tested)) + 1} · ${title}`;
  }

  async #beside(capability: string): Promise<Set<string>> {
    const capabilities = await this.#records.list("capability");
    const story = capabilities.find(({ id }) => id === capability)?.fields.story;
    const inStory = new Set(capabilities.filter((one) => one.fields.story === story).map(({ id }) => id));
    const edges = (await this.#links()).filter(({ from }) => inStory.has(from)).map(({ id }) => id);
    return new Set([capability, ...edges]);
  }

  async #storyOwners(edge: unknown): Promise<Set<string> | undefined> {
    const from = await this.#fromOf(edge);
    const story = from === undefined ? undefined : ((await this.#records.get(from)) as SchemaRecord<"capability"> | null)?.fields.story;
    if (story === undefined) return undefined;
    const capabilities = (await this.#records.list("capability")).filter((capability) => capability.fields.story === story).map(({ id }) => id);
    const edges = (await this.#links()).filter(({ from }) => capabilities.includes(from)).map(({ id }) => id);
    return new Set([...capabilities, ...edges]);
  }

  async #links(): Promise<{ id: string; from: string }[]> {
    const waiting = (await this.#open()).flatMap(({ changes }) => changes).flatMap((change) => (change.type === "edge" && isNew(change) ? [{ id: change.record, from: change.after["from"] as string }] : []));
    return [...(await this.#records.list("edge")).map(({ id, fields }) => ({ id, from: fields.from })), ...waiting];
  }

  async #open(): ReturnType<PlanPendingStep["open"]> {
    return (await stepsNamed<PlanPendingStep>("plan pending")[0]?.open(this.#records)) ?? [];
  }

  async #pended(owners: ReadonlySet<string>, self: string | undefined): Promise<{ number: string | undefined; contract: string; on: string }[]> {
    const held: { number: string | undefined; contract: string; on: string }[] = [];
    for (const { id, changes } of await this.#open()) {
      for (const change of changes) {
        if (change.type !== "contract" || change.record === self || !("after" in change)) continue;
        const { title, capability, edge } = change.after as ContractEdit;
        if (title === undefined && capability === undefined && edge === undefined) continue;
        const live = isNew(change) ? { fields: change.after as FieldsOf<"contract"> } : ((await this.#records.get(change.record)) as SchemaRecord<"contract"> | null);
        if (live === null || !owners.has(capability ?? edge ?? live.fields.capability ?? live.fields.edge ?? "")) continue;
        held.push({ number: contractNumber(title ?? live.fields.title), contract: change.record, on: id });
      }
    }
    return held;
  }

  async #refusePended(number: string, owners: ReadonlySet<string>, self: string | undefined): Promise<void> {
    const holder = (await this.#pended(owners, self)).find((one) => one.number === number);
    if (holder !== undefined) {
      throw new SchemaError("contract", [{ field: "title", problem: `contract number ${number} is taken: a pending change on ${holder.on} gives it to ${holder.contract}; leave the number off to be given the next free one` }]);
    }
  }

  async #capabilityNumbered(title: string, story: string, pending: readonly PendingPlanChange[]): Promise<string> {
    if (typeof title !== "string") return title;
    if (capabilityNumber(title) !== undefined) {
      await this.#refuseTakenCapabilityNumber(title, story, undefined, pending);
      return title;
    }
    return `${nextFree(await capabilitiesOf(this.#records, story, pending))} · ${title}`;
  }

  async refuseParent(parent: unknown, story: unknown, self: string | undefined, { levels, levelsChecked, pending = [] }: CapabilityWriteOptions): Promise<void> {
    const refuse = (problem: string): never => { throw new SchemaError("capability", [{ field: "parent", problem }]); };
    const named = (await liveRecord(this.#records, parent, ["capability"])) as SchemaRecord<"capability"> | null;
    if (named === null) refuse(`${String(parent)} is no live capability${inProject(this.#records.project)}`);
    if (pending.some((change) => change.record === named!.id && "retire" in change)) refuse(`${named!.id} is pending retirement on this increment`);
    const theirs = new Map((await capabilitiesOf(this.#records, story as string, pending)).map((capability) => [capability.id, capability]));
    if (!theirs.has(named!.id)) refuse(`${named!.id} is a capability of another story: a capability sits inside one of its own story's`);
    const passed = new Set<string>();
    for (let at: string | undefined = named!.id; at !== undefined; at = theirs.get(at)?.fields.parent ?? undefined) {
      if (at === self || passed.has(at)) refuse(`${named!.id} is ${self} itself or a capability inside it: a capability cannot sit inside itself`);
      passed.add(at);
    }
    if (!levelsChecked && (levels === undefined || levels.length === 0)) refuse(`${named!.id} has no folder with its own entry file (index.ts, index.js or __init__.py) or nested package behind it: a capability sits inside another only where its code has such a level`);
  }

  async #refuseNestedMove(stored: SchemaRecord<"capability">, parentGiven: boolean): Promise<void> {
    const refuse = (problem: string): never => { throw new SchemaError("capability", [{ field: "parent", problem }]); };
    if (!parentGiven && stored.fields.parent !== undefined) refuse(`${stored.id} sits inside ${stored.fields.parent} of its story: clear its parent before moving it to another story`);
    const inside = (await this.#records.list("capability")).filter((capability) => capability.fields.parent === stored.id).map(({ id }) => id);
    if (inside.length > 0) refuse(`${inside.join(", ")} ${inside.length === 1 ? "sits" : "sit"} inside ${stored.id}: move or clear ${inside.length === 1 ? "it" : "them"} before moving it to another story`);
  }

  async #refuseTakenCapabilityNumber(title: unknown, story: unknown, self?: string, pending: readonly PendingPlanChange[] = []): Promise<void> {
    const number = capabilityNumber(title);
    if (number === undefined || typeof story !== "string") return;
    const theirs = await capabilitiesOf(this.#records, story, pending);
    const holder = theirs.find((capability) => capability.id !== self && capabilityNumber(capability.fields.title) === number);
    if (holder !== undefined) {
      throw new SchemaError("capability", [{ field: "title", problem: `capability number ${number} is taken: ${holder.id} (${holder.fields.title}) carries it in this story; the next free number is ${nextFree(theirs)}` }]);
    }
  }

  async refusePluginEdit(record: SchemaRecord<"story"> | SchemaRecord<"capability"> | SchemaRecord<"contract"> | SchemaRecord<"edge">, fields: Readonly<Record<string, unknown>>): Promise<void> {
    if (record.type === "edge") {
      this.#refusePlugins("edge", "from", await this.#pluginOfCapability((record as SchemaRecord<"edge">).fields.from));
    } else if (record.type === "story") {
      if (PLUGIN_STORY_FIELDS.some((field) => field in fields)) this.#refusePlugins("story", "title", (record as SchemaRecord<"story">).fields.plugin);
    } else if (record.type === "capability") {
      if (PLUGIN_CAPABILITY_FIELDS.some((field) => field in fields)) this.#refusePlugins("capability", "story", await this.#pluginOfStory((record as SchemaRecord<"capability">).fields.story));
      this.#refusePlugins("capability", "story", await this.#pluginOfStory(fields["story"]));
    } else {
      const contract = (record as SchemaRecord<"contract">).fields;
      this.#refusePlugins("contract", "capability", await this.#pluginOfCapability(contract.capability ?? (await this.#fromOf(contract.edge))));
      this.#refusePlugins("contract", "capability", await this.#pluginOfCapability(fields["capability"]));
      this.#refusePlugins("contract", "edge", await this.#pluginOfCapability(await this.#fromOf(fields["edge"])));
    }
  }

  refuseEdgeEnds(fields: Readonly<Record<string, unknown>>): void {
    for (const field of ["from", "to"]) {
      if (field in fields) throw new SchemaError("edge", [{ field, problem: "an edge keeps its two capabilities: retire it and add another" }]);
    }
  }

  #refusePlugins(type: "story" | "capability" | "contract" | "edge", field: string, plugin: string | undefined): void {
    if (plugin !== undefined) throw pluginsOwn(type, field, plugin);
  }

  async #pluginOfStory(story: unknown): Promise<string | undefined> {
    const record = couldBeId(story) ? await this.#records.get(story) : null;
    return record?.type === "story" ? (record as SchemaRecord<"story">).fields.plugin : undefined;
  }

  async #pluginOfCapability(capability: unknown): Promise<string | undefined> {
    const record = couldBeId(capability) ? await this.#records.get(capability) : null;
    return record?.type === "capability" ? this.#pluginOfStory((record as SchemaRecord<"capability">).fields.story) : undefined;
  }

  async #covered(story: string, covers: readonly unknown[] | undefined, self?: string): Promise<string[] | undefined> {
    const given = covers as string[] | undefined;
    const record = couldBeId(story) ? await this.#records.get(story) : null;
    if (record?.type !== "story") return given;
    const mapped = (record as SchemaRecord<"story">).fields.mapped;
    const refuse = (problem: string): never => { throw new SchemaError("capability", [{ field: "covers", problem }]); };
    if (mapped === undefined) {
      if (covers !== undefined) refuse("a capability of a story storytree built covers no folders: its numbered tests find its files");
      return undefined;
    }
    if (covers !== undefined && !Array.isArray(covers)) return given;
    if (covers === undefined || covers.length === 0) refuse(`a capability of the imported story ${story} names the folders and files of its import it covers`);
    if (!covers!.every((cover) => typeof cover === "string" && cover !== "")) return given;
    const paths = given!.map((cover) => {
      const plain = path.posix.normalize(cover.replaceAll("\\", "/")).replace(/(?<!\/)\/+$/, "") || ".";
      if (plain === ".." || plain.startsWith("../") || path.posix.isAbsolute(plain) || /^[A-Za-z]:/.test(plain)) refuse(`${cover} is outside the imported folder: give it from there`);
      if (!mapped.folders.some((folder) => within(plain, path.posix.normalize(folder)))) refuse(`${cover} is outside the story's folders (${mapped.folders.join(", ")})`);
      return plain;
    });
    for (const other of await this.#records.list("capability")) {
      if (other.id === self || other.fields.story !== story) continue;
      for (const theirs of other.fields.covers ?? []) {
        const mine = paths.find((plain) => within(plain, theirs) || within(theirs, plain));
        if (mine !== undefined) refuse(`${mine} overlaps ${theirs}, which ${other.id} (${other.fields.title}) covers: correct that capability instead, or cover a path it does not`);
      }
    }
    return paths;
  }

  async #refuseTakenNumber(title: string, capability: string, self?: string): Promise<void> {
    const number = contractNumber(title);
    if (number === undefined) return;
    const holder = (await contractsOf(this.#records, capability)).find((contract) => contract.id !== self && contractNumber(contract.fields.title) === number);
    if (holder !== undefined) {
      throw new SchemaError("contract", [{ field: "title", problem: `contract number ${number} is taken: ${holder.id} carries it in this capability; leave the number off to be given the next free one` }]);
    }
    await this.#refusePended(number, await this.#beside(capability), self);
  }

  async #titleOf(capability: string): Promise<string | undefined> {
    const record = await this.#records.get(capability);
    return record?.type === "capability" ? (record as SchemaRecord<"capability">).fields.title : undefined;
  }

  async #refuseLoop(id: string, dependsOn: readonly unknown[], known?: Map<string, string[]>): Promise<void> {
    const graph = new Map<string, readonly unknown[]>(known ?? (await faces(this.#records)));
    graph.set(id, dependsOn);
    const loop = loopThrough(id, (at) => graph.get(at) ?? []);
    if (loop !== undefined) throw new DependencyLoopError(loop);
  }

  async #fromOf(edge: unknown): Promise<string | undefined> {
    const record = couldBeId(edge) ? await this.#records.get(edge) : null;
    return record?.type === "edge" ? (record as SchemaRecord<"edge">).fields.from : undefined;
  }

  async #addEdgeContract(contract: NewContract, options?: ContractWriteOptions): Promise<SchemaRecord<"contract">> {
    await checkReference(this.#records, "edge", contract.edge, "edge");
    const from = await this.#fromOf(contract.edge);
    this.#refusePlugins("contract", "edge", await this.#pluginOfCapability(from));
    const { testedNumbers: tested = [], ...write } = options ?? {};
    if (typeof contract.title !== "string") return this.#records.create("contract", contract, write);
    if (contractNumber(contract.title) !== undefined) {
      await this.#refuseTakenStoryNumber(contract.title, contract.edge!, (options as { readonly id?: string } | undefined)?.id);
      return this.#records.create("contract", { ...contract, title: separated(contract.title) }, write);
    }
    return this.#records.create("contract", { ...contract, title: await this.#numbered(contract.title, from!, tested) }, write);
  }

  async #refuseTakenStoryNumber(title: string, edge: string, self?: string): Promise<void> {
    const number = contractNumber(title);
    const owners = await this.#storyOwners(edge);
    if (number === undefined || owners === undefined) return;
    const holder = (await this.#records.list("contract")).find((contract) => contract.id !== self && owners.has(contract.fields.capability ?? contract.fields.edge ?? "") && contractNumber(contract.fields.title) === number);
    if (holder !== undefined) {
      throw new SchemaError("contract", [{ field: "title", problem: `contract number ${number} is taken: ${holder.id} carries it in this story` }]);
    }
    await this.#refusePended(number, owners, self);
  }
}

function nullIfForbidden(error: unknown): null {
  if (!isInsufficientPrivilege(error)) throw error;
  return null;
}

function ownerOf(edit: ContractEdit): ContractEdit {
  return edit.edge !== undefined && !("capability" in edit) ? { capability: undefined } : edit.capability !== undefined && !("edge" in edit) ? { edge: undefined } : {};
}

function refuseMapped(fields: object): void {
  if ("mapped" in fields) throw new SchemaError("story", [{ field: "mapped", problem: "only importing a project makes an imported story" }]);
  if ("plugin" in fields) throw new SchemaError("story", [{ field: "plugin", problem: "a story is made a plugin's only by importing its plan (storytree plugin import-plan)" }]);
}
