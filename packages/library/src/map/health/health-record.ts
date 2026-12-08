import { couldBeId, type FieldsOf, liveRecord, MissingReferenceError, recordNamed, type RecordType, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";
import { type Anchor, type ArcNode, type CapabilityNode, type ContractNode, type EdgeNode, type ProjectTree, type StoryNode, type WorkModel } from "../plan/index.js";
import { capabilityStatus, capabilityWhy, counted, entryOf, failingInside, healthId, nestedIn, ownHealth, PENDING, rolledUp, unclaimedOf, verdictOf, waitingOn, waitingOnMerge, waitingOnNamed, waitingOnPlugin } from "./health-reading.js";

export type HealthState = FieldsOf<"health">["state"];

export type HealthColumnName = FieldsOf<"health">["column"];

export interface HealthColumn {
  state: HealthState;
  by?: string;
  at?: string;
  note?: string;
  skip?: SkipKind;
  was?: EarlierVerdict;
  source?: HealthSource;
  tests?: string[];
  flaky?: string[];
}

export type HealthSource = NonNullable<FieldsOf<"health">["source"]>;

export type SkipKind = "owner" | "other" | `platform:${string}`;

export interface EarlierVerdict {
  state: "passing" | "failing";
  at: string;
}

export interface NodeHealth {
  reported: HealthColumn;
  verified: HealthColumn;
  ci?: HealthColumn;
}

export interface HealthOptions extends WriteOptions {
  readonly by?: string;
  readonly note?: string;
  readonly skip?: SkipKind;
  readonly was?: EarlierVerdict;
  readonly source?: HealthSource;
  readonly tests?: readonly string[];
  readonly flaky?: readonly string[];
}

export interface VerifiedVerdict {
  readonly contractId: string;
  readonly state: HealthState;
  readonly options?: HealthOptions;
}

export interface HealthEntry {
  column: HealthColumnName;
  state: HealthState;
  by?: string;
  at: string;
  note?: string;
  skip?: SkipKind;
  was?: EarlierVerdict;
  source?: HealthSource;
  tests?: string[];
  flaky?: string[];
}

export interface AnnotatedContract extends ContractNode {
  health: NodeHealth;
}

export type CapabilityStatus = "proposed" | "healthy" | "unhealthy" | "untested";

export interface AnnotatedCapability extends Omit<CapabilityNode, "contracts"> {
  contracts: AnnotatedContract[];
  health: NodeHealth;
  status: CapabilityStatus;
  why?: CapabilityWhy;
  unclaimed?: HealthColumn;
  reportOnly?: true;
  parkedOn?: ParkedOn[];
  openWork?: OpenIncrement[];
}

export interface OpenIncrement {
  increment: string;
  title: string;
  active?: true;
  waits?: OpenWait[];
}

export type OpenWait =
  | { kind: "work"; on: string; title: string; state?: "active" | "ready" }
  | { kind: "claim"; on: string; title: string }
  | { kind: "question"; on: string }
  | { kind: "owner" | "event"; note: string };

export type HealthReason = "not built" | "failing" | "not re-run" | "no test names it" | "no live reading" | "acceptance test not run" | "out of CI's reach" | "needs owner";

export interface CapabilityWhy {
  reason: HealthReason;
  mover: "agent" | "owner";
  contracts: string[];
  inside?: { capability: string; title: string }[];
  since?: string;
}

export interface HealthWorkItem {
  capability: string;
  title: string;
  story: string;
  status: CapabilityStatus;
  why: CapabilityWhy;
  since: string;
  waits?: PendingRun;
  contractsPass?: true;
  failure?: string;
}

export interface PendingRun {
  since: string;
  by?: string;
  note?: string;
}

export interface ChangedOnMain {
  commit: string;
  at: string;
}

export interface NamedOnMain extends ChangedOnMain {
  contracts: readonly string[];
}

export interface PluginOnMain extends ChangedOnMain {
  plugin: string;
}

export interface AnnotatedEdge extends Omit<EdgeNode, "contracts"> {
  contracts: AnnotatedContract[];
}

export interface AnnotatedStory extends Omit<StoryNode, "capabilities" | "edges"> {
  capabilities: AnnotatedCapability[];
  edges?: AnnotatedEdge[];
  health: NodeHealth;
}

export interface AnnotatedTree {
  anchor?: Anchor;
  stories: AnnotatedStory[];
  arcs: ArcNode[];
  unverified?: true;
}

const COLUMNS: readonly HealthColumnName[] = ["reported", "verified"];

const NODE_TYPES = ["story", "capability", "contract"] as const;

const ROLLED_UP: Partial<Readonly<Record<RecordType, string>>> = {
  story: "health is recorded on contracts: a story's health is rolled up from its contracts",
  capability: "health is recorded on contracts: a capability's health is rolled up from its contracts",
};

function repeats(current: FieldsOf<"health"> | undefined, state: HealthState, { tests, source }: HealthOptions): boolean {
  return current !== undefined && state !== "failing" && current.state === state && current.source === source && (current.tests ?? []).join("\n") === (tests ?? []).join("\n");
}

export interface ParkedOn {
  arc: string;
  title: string;
}

export interface VerdictReactions {
  afterVerdict(contractId: string, earlier: "passing" | "failing" | undefined, entry: HealthEntry, write: WriteOptions, options?: { failedLast?: string }): Promise<unknown>;
  openWork(owners: ReadonlyMap<string, string>): Promise<ReadonlyMap<string, readonly OpenIncrement[]>>;
}

export class HealthRecord {
  readonly #records: SchemaRecords;
  readonly #work: WorkModel;
  readonly #reactions: VerdictReactions | undefined;

  constructor(records: SchemaRecords, work: WorkModel, reactions?: VerdictReactions) {
    this.#records = records;
    this.#work = work;
    this.#reactions = reactions;
  }

  reportHealth(contractId: string, state: HealthState, options: HealthOptions = {}): Promise<HealthEntry> {
    return this.#write("reported", contractId, state, options);
  }

  async recordVerified(contractId: string, state: HealthState, options: HealthOptions = {}): Promise<HealthEntry> {
    const earlier = await this.#lastVerdict(contractId);
    const entry = await this.#write("verified", contractId, state, options);
    const { by: _by, note: _note, skip: _skip, was: _was, source: _source, tests: _tests, flaky: _flaky, ...write } = options;
    await this.#reactions?.afterVerdict(contractId, earlier, entry, write);
    return entry;
  }

  async recordVerifiedAll(verdicts: readonly VerifiedVerdict[], { signal }: Pick<WriteOptions, "signal"> = {}): Promise<(HealthEntry | undefined)[]> {
    const ids = verdicts.map(({ contractId }) => contractId);
    const twice = ids.find((id, index) => ids.indexOf(id) !== index);
    if (twice !== undefined) throw new RangeError(`recordVerifiedAll was given contract ${twice} twice`);
    const contracts = new Set((await this.#records.list("contract", { ids: ids.filter(couldBeId) })).map(({ id }) => id));
    for (const id of ids) if (!contracts.has(id)) await this.#contract(id);
    const current = new Map((await this.#records.list("health", { ids: ids.map((id) => healthId(id, "verified")) })).map(({ fields }) => [fields.node, fields]));
    const earlier = new Map([...current].map(([node, fields]) => [node, fields.state === "not-checked" ? fields.was : fields.state]));
    const quiet = verdicts.map(({ contractId, state }) => state === "not-checked" || (state === "passing" && earlier.get(contractId) !== "failing"));
    const writes = verdicts.flatMap(({ contractId, state, options = {} }, index) => !quiet[index] ? [] : [
      this.#entry("verified", contractId, state, options, "verified", repeats(current.get(contractId), state, options)),
      ...(options.source === "ci" ? [this.#entry("verified", contractId, state, options, "ci")] : []),
    ]);
    const saved = new Map((await this.#records.createAll(writes, signal)).map((record) => [record.id, entryOf(record.fields, record.updatedAt)]));
    return verdicts.map(({ contractId }, index) => (quiet[index] ? saved.get(healthId(contractId, "verified")) : undefined));
  }

  async #lastVerdict(contractId: string): Promise<"passing" | "failing" | undefined> {
    if (!couldBeId(contractId)) return undefined;
    const current = await this.#records.get(healthId(contractId, "verified"));
    if (current?.type !== "health") return undefined;
    const { state, was } = current.fields as FieldsOf<"health">;
    return state === "not-checked" ? was : state;
  }

  async recordUnclaimed(capabilityId: string, state: HealthState, options: HealthOptions = {}): Promise<HealthEntry> {
    const target = await recordNamed(this.#records, capabilityId);
    if (target?.type !== "capability") throw new MissingReferenceError("node", capabilityId, "capability", target?.type);
    return this.#save("verified", capabilityId, state, options, "unclaimed");
  }

  async recordObserved(contractId: string, state: "passing" | "failing", { machine, evidence, failedLast, ...write }: { machine: string; evidence: string; failedLast?: string } & WriteOptions): Promise<HealthEntry> {
    const contract = await liveRecord(this.#records, contractId, ["contract"]);
    if (contract === null) await this.#contract(contractId);
    const proof = (contract?.fields as FieldsOf<"contract"> | undefined)?.proof;
    if (proof?.by !== "observability-as-proof") throw new RangeError(`contract ${contractId} is not proved by observability as proof, so a live reading does not prove it`);
    const current = await this.#records.get(healthId(contractId, "observed"));
    const earlier = current?.type === "health" ? verdictOf(entryOf(current.fields as FieldsOf<"health">, current.updatedAt)) : undefined;
    const entry = await this.#save("verified", contractId, state, { ...write, by: proof.watcher, note: `${evidence}, taken on ${machine}`, source: "local" }, "observed");
    await this.#reactions?.afterVerdict(contractId, earlier, entry, write, failedLast === undefined ? {} : { failedLast });
    return entry;
  }

  markVerifiedPending(contractId: string, options: HealthOptions = {}): Promise<HealthEntry> {
    return this.#write("verified", contractId, "not-checked", options, "pending");
  }

  async health(nodeId: string, { now = new Date() }: { now?: Date } = {}): Promise<NodeHealth> {
    const node = await liveRecord(this.#records, nodeId, NODE_TYPES);
    if (node === null) return rolledUp([]);
    if (node.type === "contract") return ownHealth(node.id, new Map((await this.#records.list("health", { ids: (["reported", "verified", "ci", "observed"] as const).map((column) => healthId(node.id, column)) })).map((record) => [record.id, record])), (node.fields as FieldsOf<"contract">).proof, now);
    const entries = await this.#entries();
    const contracts = (await this.#contractsUnder(node)).map(({ id, fields }) => ownHealth(id, entries, fields.proof, now));
    const capabilities = node.type === "capability" ? [node.id] : (await this.#records.list("capability")).filter((capability) => capability.fields.story === node.id).map(({ id }) => id);
    return rolledUp(contracts, capabilities.flatMap((id) => counted(unclaimedOf(id, entries))));
  }

  async healthHistory(contractId: string): Promise<HealthEntry[]> {
    if (!couldBeId(contractId)) return [];
    const columns = await Promise.all(COLUMNS.map((column) => this.#records.history({ id: healthId(contractId, column) })));
    return columns
      .flat()
      .filter((change) => change.action !== "retired")
      .sort((a, b) => a.seq - b.seq)
      .map((change) => entryOf(this.#records.current(change.record).fields as FieldsOf<"health">, change.at));
  }

  async annotate(tree?: ProjectTree, parked: ReadonlyMap<string, readonly ParkedOn[]> = new Map(), now: Date = new Date()): Promise<AnnotatedTree> {
    const plan = tree ?? (await this.#work.projectTree());
    const owners = new Map(plan.stories.flatMap((story) => story.capabilities.flatMap((capability) => capability.contracts.map((contract) => [contract.id, capability.id] as const))));
    const [entries, open] = await Promise.all([this.#entries(), (this.#reactions?.openWork(owners) ?? new Map<string, readonly OpenIncrement[]>())]);
    const unverified = ![...entries.values()].some(({ fields }) => fields.column === "verified");
    return {
      ...(unverified ? { unverified } : {}),
      ...(plan.anchor === undefined ? {} : { anchor: { ...plan.anchor } }),
      stories: plan.stories.map(({ edges: links, ...story }) => {
        const contractsOf = new Map(story.capabilities.map((capability) => [capability.id, capability.contracts.map((contract) => ({ ...contract, health: ownHealth(contract.id, entries, contract.proof, now) }))]));
        const inside = nestedIn(story.capabilities);
        const capabilities = story.capabilities.map((capability) => {
          const contracts = contractsOf.get(capability.id)!;
          const unclaimed = unclaimedOf(capability.id, entries);
          const own = counted(unclaimed);
          const nested = [capability.id, ...(inside.get(capability.id) ?? [])];
          const rolled = nested.flatMap((id) => contractsOf.get(id)!.map((contract) => contract.health));
          const rolledOwn = nested.flatMap((id) => counted(unclaimedOf(id, entries)));
          const health = rolledUp(rolled, rolledOwn);
          const verified = [...rolled.map((contractHealth) => contractHealth.verified.state), ...rolledOwn];
          const proposed = capability.proposed && !(story.mapped !== undefined && verified.some((state) => state !== "not-checked"));
          const status = capabilityStatus(proposed, verified);
          const reportOnly = unverified && !capability.proposed;
          const explored = story.mapped !== undefined && contracts.length === 0;
          const failingOwn = own.includes("failing") ? { reason: "failing" as const, mover: "agent" as const, contracts: contracts.filter((contract) => contract.health.verified.state === "failing").map(({ id }) => id), ...(unclaimed?.at === undefined ? {} : { since: unclaimed.at }) } : undefined;
          const ownWhy = reportOnly ? undefined : failingOwn ?? (explored ? undefined : capabilityWhy(proposed, contracts.map((contract) => ({ id: contract.id, verified: contract.health.verified, ...(contract.proof === undefined ? {} : { proof: contract.proof.by }) }))));
          const why = reportOnly || ownWhy?.reason === "failing" ? ownWhy : (failingInside(story.capabilities, inside.get(capability.id) ?? [], contractsOf) ?? ownWhy);
          const parkedOn = status === "proposed" || status === "untested" ? parked.get(capability.id) : undefined;
          return { ...capability, dependsOn: [...capability.dependsOn], contracts, health, status, ...(unclaimed === undefined ? {} : { unclaimed }), ...(why === undefined ? {} : { why }), ...(reportOnly ? { reportOnly } : {}), ...(parkedOn === undefined ? {} : { parkedOn: [...parkedOn] }), ...(open.has(capability.id) ? { openWork: open.get(capability.id)!.map((one) => ({ ...one })) } : {}) };
        });
        const health = rolledUp(capabilities.flatMap((capability) => capability.contracts.map((contract) => contract.health)), capabilities.flatMap((capability) => counted(capability.unclaimed)));
        const edges = links?.map((edge) => ({ ...edge, contracts: edge.contracts.map((contract) => ({ ...contract, health: ownHealth(contract.id, entries, contract.proof, now) })) }));
        return { ...story, capabilities, ...(edges === undefined ? {} : { edges }), health };
      }),
      arcs: plan.arcs.map((arc) => ({ ...arc, stories: [...arc.stories] })),
    };
  }

  async worklist({ now = new Date(), changed = new Map(), named, plugins = new Map() }: { now?: Date; changed?: ReadonlyMap<string, ChangedOnMain>; named?: NamedOnMain; plugins?: ReadonlyMap<string, PluginOnMain> } = {}): Promise<HealthWorkItem[]> {
    const routed = new Set([
      ...(await this.#records.list("increment")).filter(({ fields }) => fields.status !== "closed").flatMap(({ fields }) => fields.capabilities ?? []),
      ...(await this.#records.list("question")).filter(({ fields }) => fields.lifecycle === "settled").flatMap(({ fields }) => fields.unbuilt ?? []),
    ]);
    const recorded = new Map((await this.#records.list("capability")).map(({ id, createdAt }) => [id, createdAt]));
    const marks = new Map((await this.#records.list("health")).filter(({ id }) => id.endsWith(PENDING)).map((record) => [record.fields.node, record]));
    return (await this.annotate(undefined, undefined, now)).stories
      .flatMap((story) => story.capabilities.flatMap(({ id, title, status, why, contracts, unclaimed }) => {
        if (why === undefined || routed.has(id)) return [];
        const verified = new Map(contracts.map((contract) => [contract.id, contract.health.verified]));
        const carrying = why.contracts.map((id) => verified.get(id));
        const waits = waitingOn(why.contracts.map((id) => ({ mark: marks.get(id), verified: verified.get(id) })), now) ?? waitingOnMerge(changed.get(story.id), carrying, now) ?? waitingOnPlugin(plugins.get(story.id), carrying) ?? waitingOnNamed(named, why, contracts);
        const contractsPass = status === "proposed" && contracts.length > 0 && contracts.every((contract) => contract.health.verified.state === "passing");
        const failure = why.reason === "failing" ? (carrying[0] ?? unclaimed)?.note : undefined;
        return [{ capability: id, title, story: story.id, status, why, since: why.since ?? recorded.get(id) ?? "", ...(waits === undefined ? {} : { waits }), ...(contractsPass ? { contractsPass } : {}), ...(failure === undefined ? {} : { failure }) }];
      }))
      .sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
  }

  async #write(column: HealthColumnName, contractId: string, state: HealthState, options: HealthOptions, kept: HealthColumnName | "pending" = column): Promise<HealthEntry> {
    await this.#contract(contractId);
    const entry = await this.#save(column, contractId, state, options, kept);
    if (kept === "verified" && options.source === "ci") await this.#save(column, contractId, state, options, "ci");
    return entry;
  }

  async #contract(contractId: string): Promise<void> {
    const target = await recordNamed(this.#records, contractId);
    if (target?.type !== "contract") {
      throw new MissingReferenceError("node", contractId, "contract", target?.type, target === null ? undefined : ROLLED_UP[target.type]);
    }
  }

  async #save(column: HealthColumnName, nodeId: string, state: HealthState, options: HealthOptions, kept: HealthColumnName | "pending" | "unclaimed" | "ci" | "observed"): Promise<HealthEntry> {
    const current = await this.#records.get(healthId(nodeId, kept));
    const { type, fields, options: write } = this.#entry(column, nodeId, state, options, kept, current?.type === "health" && repeats(current.fields as FieldsOf<"health">, state, options));
    const record = await this.#records.create(type, fields, { ...write, ...(options.signal === undefined ? {} : { signal: options.signal }) });
    return entryOf(record.fields, record.updatedAt);
  }

  #entry(column: HealthColumnName, nodeId: string, state: HealthState, options: HealthOptions, kept: HealthColumnName | "pending" | "unclaimed" | "ci" | "observed", repeat = false): { type: "health"; fields: FieldsOf<"health">; options: { id: string; actor?: string; history?: boolean } } {
    const { by, note, skip, was, source, tests, flaky } = options;
    const actor = options.actor ?? by;
    return {
      type: "health",
      fields: {
        node: nodeId,
        column,
        state,
        ...(by === undefined ? {} : { by }),
        ...(note === undefined ? {} : { note }),
        ...(skip === undefined ? {} : { skip }),
        ...(was === undefined ? {} : { was: was.state, wasAt: was.at }),
        ...(source === undefined ? {} : { source }),
        ...(tests === undefined ? {} : { tests: [...tests] }),
        ...(flaky === undefined || flaky.length === 0 ? {} : { flaky: [...flaky] }),
      },
      options: { id: healthId(nodeId, kept), ...(actor === undefined ? {} : { actor }), ...(kept === "ci" || repeat ? { history: false } : {}) },
    };
  }

  async #entries(): Promise<ReadonlyMap<string, SchemaRecord<"health">>> {
    return new Map((await this.#records.list("health")).filter(({ id }) => !id.endsWith(PENDING)).map((record) => [record.id, record]));
  }

  async #contractsUnder(node: SchemaRecord<"story" | "capability">): Promise<SchemaRecord<"contract">[]> {
    const capabilities =
      node.type === "capability"
        ? new Set([node.id])
        : new Set((await this.#records.list("capability")).filter((capability) => capability.fields.story === node.id).map(({ id }) => id));
    const contracts = await this.#records.list("contract");
    return contracts.filter((contract) => contract.fields.capability !== undefined && capabilities.has(contract.fields.capability));
  }
}
