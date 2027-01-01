import { createHash } from "node:crypto";

import { byCreation, type FieldsOf, liveRecord, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";
import { entryOf, healthId, verdictOf, type HealthEntry } from "../../map/index.js";
import type { OpenIncrement, OpenWait } from "../in-flight/work-in-flight-types.js";
import type { WorkInFlight } from "../in-flight/work-in-flight.js";
import type { Holds } from "../in-flight/waits.js";
import { beingDone, NO_HOLDS } from "../routing.js";

export interface ToldTurn {
  contract: string;
  title: string;
  at: string;
  released: string[];
  investigated?: string[];
}

export interface FlakeSeen {
  readonly test: string;
  readonly story?: string;
  readonly of?: string;
  readonly contract?: string;
  readonly seen: string;
  readonly evidence: string;
  readonly found: string;
  readonly by: string;
  readonly at?: string;
}

export type TellingFlight = Pick<WorkInFlight, "releaseOnVerdict" | "holds" | "createArc" | "addIncrement" | "editIncrement">;

const VERDICT_TITLES = ["Red: ", "Green again: ", "Still red after a fix: "];

export class VerdictTelling {
  readonly #records: SchemaRecords;
  readonly #flight: TellingFlight | undefined;

  constructor(records: SchemaRecords, flight?: TellingFlight) {
    this.#records = records;
    this.#flight = flight;
  }

  afterVerdict(contractId: string, earlier: "passing" | "failing" | undefined, entry: HealthEntry, write: WriteOptions, options: { failedLast?: string } = {}): Promise<ToldTurn | undefined> {
    return this.#told(contractId, earlier, entry, write, options.failedLast === undefined ? {} : { failedLast: options.failedLast });
  }

  async tellUntold(from: string, options: WriteOptions = {}): Promise<ToldTurn[]> {
    const [changes, fyis, standing] = await Promise.all([
      this.#records.history({ types: ["health"], healthColumns: ["verified"], from }),
      this.#records.history({ types: ["fyi"], actions: ["created"], from }),
      this.#records.list("health", { where: { column: "verified", state: "failing" } }),
    ]);
    const told = new Set(fyis.map(({ record }) => { const { about, at, title } = this.#records.current(record).fields as FieldsOf<"fyi">; return `${about} ${at} ${title}`; }));
    const byContract = new Map<string, { seq: number; entry: HealthEntry }[]>();
    for (const change of changes) {
      const fields = this.#records.current(change.record).fields as FieldsOf<"health">;
      if (change.action === "retired" || change.recordId !== healthId(fields.node, "verified")) continue;
      byContract.set(fields.node, [...(byContract.get(fields.node) ?? []), { seq: change.seq, entry: entryOf(fields, change.at) }]);
    }
    const repeats = new Map<string, { updatedAt: string; fields: FieldsOf<"health"> }>();
    for (const { id, fields, updatedAt } of standing) {
      if (updatedAt < from || id !== healthId(fields.node, "verified")) continue;
      const [newest] = await this.#records.history({ id, newest: 1 });
      if (newest === undefined || newest.action === "retired" || newest.at >= updatedAt) continue;
      repeats.set(fields.node, { updatedAt, fields });
    }
    const turns: { seq: number; turn: ToldTurn }[] = [];
    for (const contractId of new Set([...byContract.keys(), ...repeats.keys()])) {
      const entries = byContract.get(contractId) ?? [];
      let earlier: "passing" | "failing" | undefined = "failing";
      if (entries.length > 0) {
        const [before] = await this.#records.history({ id: healthId(contractId, "verified"), upTo: entries[0]!.seq - 1, newest: 1 });
        earlier = before === undefined || before.action === "retired" ? undefined : verdictOf(entryOf(this.#records.current(before.record).fields as FieldsOf<"health">, before.at));
      }
      for (const { seq, entry } of entries) {
        const turn = await this.#told(contractId, earlier, entry, options, { asOf: seq, told });
        if (turn !== undefined) turns.push({ seq, turn });
        earlier = verdictOf(entry);
      }
      const repeat = repeats.get(contractId);
      if (repeat === undefined) continue;
      const [next] = await this.#records.history({ from: repeat.updatedAt, oldest: 1, fields: [] });
      const turn = await this.#told(contractId, "failing", entryOf(repeat.fields, repeat.updatedAt), options, { ...(next === undefined ? {} : { asOf: next.seq - 1 }), told });
      if (turn !== undefined) turns.push({ seq: next === undefined ? Number.MAX_SAFE_INTEGER : next.seq - 0.5, turn });
    }
    return turns.sort((a, b) => a.seq - b.seq).map(({ turn }) => turn);
  }

  async #told(contractId: string, earlier: "passing" | "failing" | undefined, entry: HealthEntry, write: WriteOptions, { asOf, failedLast, told = new Set() }: { asOf?: number; failedLast?: string; told?: ReadonlySet<string> } = {}): Promise<ToldTurn | undefined> {
    const { state } = entry;
    if (state === "not-checked" || (state === "passing" && earlier !== "failing")) return undefined;
    const contract = await liveRecord(this.#records, contractId, ["contract"]);
    if (contract === null) return undefined;
    const by = [entry.by, entry.source].filter((part) => part !== undefined).join(", ");
    const fyi = { about: contractId, by: entry.by ?? "storytree", at: entry.at };
    if (state === "passing") {
      const title = `Green again: ${contract.fields.title}`;
      if (told.has(`${contractId} ${entry.at} ${title}`)) return undefined;
      const replaces = await this.#replaced(contractId, entry.at, true);
      await this.#records.create("fyi", { ...fyi, title, what: `${contract.fields.title} was verified passing${by === "" ? "" : ` by ${by}`} at ${entry.at}, after failing.`, ...replaces }, write);
      return { contract: contractId, title, at: entry.at, released: [] };
    }
    const verdict = `VERDICT ${entry.at}: ${contract.fields.title} verified failing${by === "" ? "" : ` by ${by}`}${entry.note === undefined ? "." : `: ${entry.note}.`}`;
    const investigated = await this.#investigate(contract, entry, write);
    const released = this.#flight === undefined ? [] : await this.#flight.releaseOnVerdict(contractId, contract.fields.capability, verdict, write, asOf, failedLast);
    if (earlier === "failing" && released.length === 0) return undefined;
    const title = earlier === "failing" ? `Still red after a fix: ${contract.fields.title}` : `Red: ${contract.fields.title}`;
    const already = told.has(`${contractId} ${entry.at} ${title}`);
    if (already && released.length === 0) return undefined;
    if (!already) {
      const open = await this.#records.select("increment", ["title", "status", "links", "capabilities"], { not: { status: "closed" } });
      const doing = beingDone(open, contractId, contract.fields.capability, (await this.#flight?.holds()) ?? NO_HOLDS);
      const ran = `the run ${released.join(", ")} waited for`;
      const after = released.length === 0 ? "" : ` It was still failing on ${ran}, so that work is ready again.`;
      const folded = earlier !== "failing" || released.length === 0 ? undefined : (await this.#records.list("fyi")).find(({ fields }) => fields.about === contractId && fields.title === title && fields.heardAt === undefined && fields.what.includes(`on ${ran}`));
      const carried = folded === undefined ? 1 : (folded.fields.carries ?? 1) + 1;
      const count = carried === 1 ? "" : ` It carries ${carried} still-red verdicts.`;
      const what = `${verdict}${after}${count} ${doing}`;
      if (folded === undefined) await this.#records.create("fyi", { ...fyi, title, what, reason: "broken", ...(await this.#replaced(contractId, entry.at)) }, write);
      else await this.#records.edit(folded.id, { at: entry.at, what, carries: carried, reason: "broken" }, write);
    }
    return { contract: contractId, title, at: entry.at, released, ...(investigated.length === 0 ? {} : { investigated }) };
  }

  async #replaced(contractId: string, before: string, green = false): Promise<{ replaces?: string[] }> {
    const [fyis, questions] = await Promise.all([this.#records.list("fyi"), this.#records.list("question")]);
    const named = new Set([...fyis, ...questions].flatMap(({ fields }) => fields.replaces ?? []));
    const earlier = fyis.filter(({ fields }) => fields.about === contractId && fields.at < before);
    const opened = green ? earlier.filter(({ fields }) => fields.title.startsWith("Red: ")).map(({ fields }) => fields.at).sort().pop() : undefined;
    const replaces = earlier
      .filter(({ id, fields }) => (VERDICT_TITLES.some((prefix) => fields.title.startsWith(prefix)) || (opened !== undefined && fields.at >= opened)) && !named.has(id))
      .sort(byCreation)
      .map(({ id }) => id);
    return replaces.length === 0 ? {} : { replaces };
  }

  async #investigate(contract: SchemaRecord<"contract">, entry: HealthEntry, write: WriteOptions): Promise<string[]> {
    if (this.#flight === undefined || entry.flaky === undefined || entry.flaky.length === 0) return [];
    const capability = contract.fields.capability === undefined ? null : await liveRecord(this.#records, contract.fields.capability, ["capability"]);
    const story = capability === null ? null : await liveRecord(this.#records, capability.fields.story, ["story"]);
    const commit = /\bat commit ([0-9a-f]{7,40})\b/.exec(entry.note ?? "")?.[1];
    const seen = commit === undefined ? `the verdict of ${entry.at}` : `commit ${commit}`;
    const investigated: string[] = [];
    for (const test of entry.flaky) {
      const id = await this.investigateFlake({
        test,
        ...(story === null ? { of: contract.id } : { story: story.id }),
        contract: contract.id,
        seen,
        evidence: `${seen} (verdict ${entry.at}${entry.by === undefined ? "" : `, by ${entry.by}`}): ${contract.fields.title} failed${entry.note === undefined ? "" : `: ${entry.note}`}`,
        found: `Own health's run on main failed it where a passing CI run of the same commit passed it`,
        by: "storytree's telling of verified health",
        at: entry.at,
      }, write);
      if (id !== undefined) investigated.push(id);
    }
    return investigated;
  }

  async investigateFlake(flake: FlakeSeen, write: WriteOptions = {}): Promise<string | undefined> {
    if (this.#flight === undefined) throw new RangeError("investigating a flaky test needs work in flight");
    const { test, contract: contractId } = flake;
    const key = flake.story ?? flake.of;
    if (key === undefined) throw new RangeError("a flaky test is investigated under its story, or what stands for it (of)");
    const story = flake.story === undefined ? null : await liveRecord(this.#records, flake.story, ["story"]);
    const contract = contractId === undefined ? null : await liveRecord(this.#records, contractId, ["contract"]);
    const evidence = `- ${flake.evidence}`;
    const arcId = `arc_${createHash("sha256").update(`${key}\n${test}`).digest("hex").slice(0, 12)}`;
    if (flake.at !== undefined && (await this.#landedAfter(arcId, flake.at))) return undefined;
    const increments = await this.#records.select("increment", ["arc", "title"], { not: { status: "closed" } });
    const name = test.split(/[\\/]/).pop()!;
    const named = (title: string) => [test, name].some((one) => new RegExp(`(?<![\\w.-])${one.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(title));
    const open = increments.filter(({ fields }) => fields.arc === arcId).sort(byCreation);
    const [joinable] = open.length > 0 ? open : increments.filter(({ fields }) => named(fields.title)).sort(byCreation);
    const [current] = joinable === undefined ? [] : await this.#records.list("increment", { ids: [joinable.id] });
    if (current !== undefined) {
      const { body } = current.fields as FieldsOf<"increment">;
      if (!body.includes(flake.seen)) await this.#flight.editIncrement(current.id, (stored) => (stored.body.includes(flake.seen) ? {} : { body: `${stored.body}\n${evidence}` }), write);
      if (current.fields.arc === arcId && (current.fields as { fixesTest?: string }).fixesTest === undefined) await this.#records.edit(current.id, { fixesTest: test }, write);
      return current.id;
    }
    if ((await liveRecord(this.#records, arcId, ["arc"])) === null) {
      try {
        await this.#flight.createArc({
          title: `The flaky test "${test}" passes reliably`,
          intent: `${flake.found}: "${test}"${story === null ? "" : ` (${story.fields.title})`} is a flaky test, which stays red where it is seen and is investigated here, one investigation for the test however often and wherever it flakes.`,
          endState: "Every investigation on it is closed: the test was fixed so it no longer flakes, or the fix that would change what it checks was put to the owner as a question on this arc.",
          ...(story === null ? {} : { stories: [story.id] }),
        }, { ...write, id: arcId, onlyIfNew: true });
      } catch (error) {
        if (error instanceof RangeError) return undefined;
        throw error;
      }
    }
    const parked = await this.#flight.addIncrement({
      arc: arcId,
      title: `Find why "${test}" flakes, and fix the test`,
      objective: `Find why the test "${test}" fails now and then where a passing run of the same code passes it, and fix the test.`,
      body: [
        `Queued by ${flake.by}: ${flake.found}, a flake. The red stays where it was seen; this is the one investigation of the test, and each later flake of it, wherever it is found, is added to the evidence below.`,
        "",
        `Test: ${test}${story === null ? "" : ` (story: ${story.fields.title})`}${contract === null ? "" : `; contract: ${contract.fields.title}`}.`,
        "",
        "What to do: find why the test is flaky, and fix the test quietly when the fix is clear-cut (it waits for what it checks, it no longer depends on timing, order or a shared resource), keeping what it checks. A retry the fix adds goes through the shared retry helper (retryStep from @storytree/test-waits), whose marker the CI harvest counts in green runs, so the next flaky test's retry is seen too. Only when the fix would change what the test checks, raise an open question to the owner on this arc, holding this increment.",
        "",
        "Flakes seen:",
        evidence,
      ].join("\n"),
      ...(contract === null ? {} : { links: [contract.id] }),
      noneNeeded: "A flake investigation finds which capability it touches by investigating the test, so none can be predicted when it is queued.",
    }, write);
    await this.#records.edit(parked.id, { fixesTest: test }, write);
    return parked.id;
  }

  async #landedAfter(arcId: string, at: string): Promise<boolean> {
    const landed = (await this.#records.select("increment", ["arc"], { where: { status: "closed", "outcome.disposition": "landed" } })).filter(({ fields }) => fields.arc === arcId);
    for (const { id } of landed) {
      let closedAt: string | undefined;
      let wasClosed = false;
      for (const change of await this.#records.history({ id })) {
        const isClosed = (this.#records.current(change.record).fields as FieldsOf<"increment">).status === "closed";
        if (isClosed && !wasClosed) closedAt = change.at;
        wasClosed = isClosed;
      }
      if (closedAt !== undefined && Date.parse(closedAt) > Date.parse(at)) return true;
    }
    return false;
  }

  async openWork(owners: ReadonlyMap<string, string>): Promise<Map<string, OpenIncrement[]>> {
    const increments = await this.#records.select("increment", ["title", "status", "capabilities", "links"], { not: { status: "closed" } });
    const ordered = increments.sort((a, b) => Number(b.fields.status === "active") - Number(a.fields.status === "active") || byCreation(a, b));
    const named = new Map<string, OpenIncrement[]>();
    for (const { id, fields } of ordered) {
      const linked = (fields.links ?? []).flatMap((link) => owners.get(link) ?? []);
      for (const capability of new Set([...(fields.capabilities ?? []), ...linked])) {
        const one: OpenIncrement = { increment: id, title: fields.title, ...(fields.status === "active" ? { active: true as const } : {}) };
        const list = named.get(capability);
        if (list === undefined) named.set(capability, [one]);
        else list.push(one);
      }
    }
    const holds = named.size === 0 ? undefined : await this.#flight?.holds();
    if (holds === undefined) return named;
    const said = await this.#waitsSaid(holds, increments);
    for (const [first] of named.values()) {
      const waits = said(first!.increment);
      if (waits.length > 0) first!.waits = waits;
    }
    return named;
  }

  async #waitsSaid(holds: Holds, increments: readonly { id: string; fields: { title: string; status: string } }[]): Promise<(id: string) => OpenWait[]> {
    const open = new Map(increments.map((increment) => [increment.id, increment]));
    const onArc = Object.values(holds.waits).some((held) => held.some(({ on, claim }) => !claim && !open.has(on)));
    const arcs = new Map(onArc ? (await this.#records.select("arc", ["title"])).map(({ id, fields }) => [id, fields.title]) : []);
    const holding = (id: string): boolean => (holds.waits[id]?.length ?? 0) > 0 || (holds.heldOn[id]?.length ?? 0) > 0 || (holds.waitsFor?.[id] ?? []).some((wait) => wait.holds);
    const work = (on: string): OpenWait => {
      const blocker = open.get(on);
      if (blocker === undefined) return { kind: "work", on, title: arcs.get(on) ?? on };
      const state = blocker.fields.status === "active" ? "active" : holding(on) ? undefined : "ready";
      return { kind: "work", on, title: blocker.fields.title, ...(state === undefined ? {} : { state }) };
    };
    return (id) => [
      ...(holds.waits[id] ?? []).map((hold): OpenWait => (hold.claim ? { kind: "claim", on: hold.on, title: hold.title ?? hold.on } : work(hold.on))),
      ...(holds.heldOn[id] ?? []).map((on): OpenWait => ({ kind: "question", on })),
      ...(holds.waitsFor?.[id] ?? []).filter((wait) => wait.holds).map(({ releaser, note }): OpenWait => ({ kind: releaser, note })),
    ];
  }
}
