import { FRESHNESS } from "../plan/index.js";
import type { FieldsOf, SchemaRecord } from "../../records/index.js";
import type { AnnotatedCapability, CapabilityStatus, CapabilityWhy, ChangedOnMain, HealthColumn, HealthColumnName, HealthEntry, HealthReason, HealthState, HealthWorkItem, NamedOnMain, NodeHealth, PendingRun, PluginOnMain, SkipKind } from "./health-record.js";

const PENDING_FOR = 90 * 60 * 1000;

const MERGE_WAITS_FOR = 135 * 60 * 1000;

export function verdictOf(entry: HealthEntry): "passing" | "failing" | undefined {
  return entry.state === "not-checked" ? entry.was?.state : entry.state;
}

export function healthId(contractId: string, column: HealthColumnName | "pending" | "unclaimed" | "ci" | "observed"): string {
  return `health_${contractId}_${column}`;
}

export const PENDING = "_pending";

export function waitingOn(carrying: readonly { mark: SchemaRecord<"health"> | undefined; verified: HealthColumn | undefined }[], now: Date): PendingRun | undefined {
  const live = carrying.flatMap(({ mark, verified }) =>
    mark !== undefined && now.getTime() - Date.parse(mark.updatedAt) < PENDING_FOR && (verified?.at === undefined || verified.at < mark.updatedAt) ? [mark] : [],
  );
  if (live.length === 0 || live.length < carrying.length) return undefined;
  const newest = live.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  const { by, note } = newest.fields;
  return { since: newest.updatedAt, ...(by === undefined ? {} : { by }), ...(note === undefined ? {} : { note }) };
}

export function waitingOnMerge(merged: ChangedOnMain | undefined, carrying: readonly (HealthColumn | undefined)[], now: Date): PendingRun | undefined {
  if (merged === undefined || carrying.length === 0 || now.getTime() - Date.parse(merged.at) >= MERGE_WAITS_FOR) return undefined;
  if (carrying.some((verified) => verified?.at !== undefined && Date.parse(verified.at) >= Date.parse(merged.at))) return undefined;
  return { since: merged.at, note: `commit ${merged.commit} changed its code on main; its own-health run has not recorded it yet` };
}

export function waitingOnPlugin(moved: PluginOnMain | undefined, carrying: readonly (HealthColumn | undefined)[]): PendingRun | undefined {
  if (moved === undefined || carrying.length === 0) return undefined;
  if (carrying.some((verified) => verified?.at !== undefined && Date.parse(verified.at) >= Date.parse(moved.at))) return undefined;
  return { since: moved.at, note: `the plugin ${moved.plugin}'s main moved at commit ${moved.commit.slice(0, 12)} after its contracts were last verified; storytree health plugin ${moved.plugin} reads it again` };
}

export function waitingOnNamed(named: NamedOnMain | undefined, why: CapabilityWhy, contracts: readonly { id: string; title: string }[]): PendingRun | undefined {
  if (named === undefined || why.reason !== "no test names it" || why.contracts.length === 0 || !why.contracts.every((id) => named.contracts.includes(id))) return undefined;
  const titles = new Map(contracts.map(({ id, title }) => [id, title]));
  const numbers = why.contracts.map((id) => /^(\d+\.\d+) · /.exec(titles.get(id) ?? "")?.[1] ?? id);
  return { since: named.at, note: `a test on main (commit ${named.commit}) names ${numbers.join(", ")}; no recorded run has seen it yet` };
}

type ContractProof = NonNullable<FieldsOf<"contract">["proof"]>;

export function ownHealth(contractId: string, entries: ReadonlyMap<string, SchemaRecord<"health">>, proof?: ContractProof, now: Date = new Date()): NodeHealth {
  const ci = entries.get(healthId(contractId, "ci"));
  const tested = columnOf(entries.get(healthId(contractId, "verified")));
  const observed = proof?.by === "observability-as-proof" && tested.state !== "failing";
  return {
    reported: columnOf(entries.get(healthId(contractId, "reported"))),
    verified: observed ? readingOf(entries.get(healthId(contractId, "observed")), proof.freshness, now) : tested,
    ...(ci === undefined ? {} : { ci: columnOf(ci) }),
  };
}

function readingOf(record: SchemaRecord<"health"> | undefined, freshness: string, now: Date): HealthColumn {
  const reading = columnOf(record);
  if (reading.state !== "passing" || reading.at === undefined) return reading;
  const { count, unit } = freshnessOf(freshness);
  if (now.getTime() - Date.parse(reading.at) <= count * (unit === "d" ? 86_400_000 : 3_600_000)) return reading;
  const { note, ...kept } = reading;
  return { ...kept, state: "not-checked", was: { state: "passing", at: reading.at }, note: `not re-run: its newest live reading, at ${reading.at}, is older than its freshness of ${freshnessSaid(freshness)}${note === undefined ? "" : `: ${note}`}` };
}

function freshnessOf(freshness: string): { count: number; unit: string } {
  const [, count = "0", unit = "h"] = FRESHNESS.exec(freshness) ?? [];
  return { count: Number(count), unit };
}

function freshnessSaid(freshness: string): string {
  const { count, unit } = freshnessOf(freshness);
  return `${count} ${unit === "d" ? "day" : "hour"}${count === 1 ? "" : "s"}`;
}

function columnOf(record: SchemaRecord<"health"> | undefined): HealthColumn {
  if (record === undefined) return { state: "not-checked" };
  const { column: _column, ...entry } = entryOf(record.fields, record.updatedAt);
  return entry;
}

export function nestedIn(capabilities: readonly { readonly id: string; readonly parent?: string }[]): Map<string, string[]> {
  const parents = new Map(capabilities.flatMap(({ id, parent }) => (parent === undefined ? [] : [[id, parent] as const])));
  const inside = new Map<string, string[]>();
  for (const { id } of capabilities) {
    const seen = new Set([id]);
    for (let at = parents.get(id); at !== undefined && !seen.has(at); at = parents.get(at)) {
      seen.add(at);
      inside.set(at, [...(inside.get(at) ?? []), id]);
    }
  }
  return inside;
}

export function failingInside(capabilities: readonly { readonly id: string; readonly title: string }[], nested: readonly string[], contractsOf: ReadonlyMap<string, readonly { id: string; health: NodeHealth }[]>): CapabilityWhy | undefined {
  const failing = nested.flatMap((id) => {
    const contracts = contractsOf.get(id)!.filter((contract) => contract.health.verified.state === "failing");
    return contracts.length === 0 ? [] : [{ capability: id, title: capabilities.find((each) => each.id === id)!.title.replace(/^\d+ · /, ""), contracts }];
  });
  if (failing.length === 0) return undefined;
  const carrying = failing.flatMap(({ contracts }) => contracts);
  const since = carrying.flatMap(({ health }) => (health.verified.at === undefined ? [] : [health.verified.at])).sort()[0];
  return { reason: "failing", mover: "agent", contracts: carrying.map(({ id }) => id), inside: failing.map(({ capability, title }) => ({ capability, title })), ...(since === undefined ? {} : { since }) };
}

export function rolledUp(contracts: readonly NodeHealth[], own: readonly HealthState[] = []): NodeHealth {
  return {
    reported: rollUp(contracts.map((health) => health.reported.state)),
    verified: rollUp([...contracts.map((health) => health.verified.state), ...own]),
  };
}

export function unclaimedOf(capabilityId: string, entries: ReadonlyMap<string, SchemaRecord<"health">>): HealthColumn | undefined {
  const record = entries.get(healthId(capabilityId, "unclaimed"));
  return record === undefined ? undefined : columnOf(record);
}

export function counted(unclaimed: HealthColumn | undefined): HealthState[] {
  return unclaimed === undefined || unclaimed.state === "not-checked" ? [] : [unclaimed.state];
}

function rollUp(states: readonly HealthState[]): HealthColumn {
  if (states.includes("failing")) return { state: "failing" };
  if (states.length > 0 && states.every((state) => state === "passing")) return { state: "passing" };
  return { state: "not-checked" };
}

export function capabilityStatus(proposed: boolean, verified: readonly HealthState[]): CapabilityStatus {
  if (proposed) return "proposed";
  const { state } = rollUp(verified);
  return state === "passing" ? "healthy" : state === "failing" ? "unhealthy" : "untested";
}

export function capabilityWhy(proposed: boolean, contracts: readonly { id: string; verified: HealthColumn; proof?: ContractProof["by"] }[]): CapabilityWhy | undefined {
  if (proposed) {
    const missing = contracts.filter((contract) => contract.verified.state !== "passing");
    return { reason: "not built", mover: "agent", contracts: missing.length === contracts.length ? [] : missing.map(({ id }) => id) };
  }
  if (contracts.length === 0) return { reason: "no test names it", mover: "agent", contracts: [] };
  const reasons = contracts.map((contract) => ({ ...contract, reason: contractReason(contract.verified, contract.proof) }));
  const reason = RANKED.find((candidate) => reasons.some((contract) => contract.reason === candidate));
  if (reason === undefined) return undefined;
  const carrying = reasons.filter((contract) => contract.reason === reason);
  const since = carrying.flatMap(({ verified }) => (verified.at === undefined ? [] : [verified.at])).sort()[0];
  return { reason, mover: reason === "needs owner" ? "owner" : "agent", contracts: carrying.map(({ id }) => id), ...(since === undefined ? {} : { since }) };
}

export function wordAndWhy(capability: Pick<AnnotatedCapability, "status" | "why" | "contracts" | "health" | "reportOnly">): string {
  const { status, why } = capability;
  if (capability.reportOnly) return `the agent ${REPORTS[capability.health.reported.state]}; ${NOT_VERIFIED}`;
  if (why === undefined) return status;
  if (why.inside !== undefined) return `${status} — failing inside ${why.inside.map(({ title }) => title).join(", ")}, the agent's to move`;
  const titles = new Map(capability.contracts.map((contract) => [contract.id, contract.title]));
  const named = why.contracts.map((id) => /^(\d+\.\d+) · /.exec(titles.get(id) ?? "")?.[1] ?? id);
  return `${status} — ${why.reason}, the ${why.mover}'s to move${named.length === 0 ? "" : `: ${named.join(", ")}`}`;
}

export function heldBack(items: readonly HealthWorkItem[]): string | undefined {
  const runs = items.flatMap(({ waits }) => (waits === undefined ? [] : [waits]));
  if (runs.length === 0) return undefined;
  const newest = runs.reduce((a, b) => (b.since > a.since ? b : a));
  return `${runs.length} held back until a test run records them: ${newest.note ?? newest.by ?? "a run"}, since ${newest.since.slice(0, 16).replace("T", " ")}.`;
}

export const NOT_VERIFIED = "storytree does not check this project's tests yet";

const REPORTS: Readonly<Record<HealthState, string>> = { passing: "reports passing", failing: "reports failing", "not-checked": "has reported nothing yet" };

const RANKED: readonly HealthReason[] = ["failing", "not re-run", "no test names it", "no live reading", "acceptance test not run", "out of CI's reach", "needs owner"];

function contractReason(verified: HealthColumn, proof: ContractProof["by"] | undefined): HealthReason | undefined {
  if (verified.state === "passing") return undefined;
  if (verified.state === "failing") return "failing";
  if (verified.skip === "owner") return "needs owner";
  if (verified.skip?.startsWith("platform:")) return "out of CI's reach";
  if (verified.skip !== undefined || verified.was !== undefined) return "not re-run";
  if (proof === "observability-as-proof") return "no live reading";
  return proof === "agentic-user-acceptance-testing" ? "acceptance test not run" : "no test names it";
}

export function entryOf(fields: FieldsOf<"health">, at: string): HealthEntry {
  const { column, state, by, note, skip, was, wasAt, source, tests, flaky } = fields;
  return {
    column,
    state,
    ...(by === undefined ? {} : { by }),
    at,
    ...(note === undefined ? {} : { note }),
    ...(skip === undefined ? {} : { skip: skip as SkipKind }),
    ...(was === undefined || wasAt === undefined ? {} : { was: { state: was, at: wasAt } }),
    ...(source === undefined ? {} : { source }),
    ...(tests === undefined ? {} : { tests }),
    ...(flaky === undefined ? {} : { flaky }),
  };
}
