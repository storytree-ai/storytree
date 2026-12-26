import type { SchemaRecord, SchemaRecords } from "../../records/index.js";
import type { NewRecord, Pended, PendingChange, PendOptions, PlanChange } from "./pending-changes.js";
import type { WorkInFlight } from "./work-in-flight.js";
import { contractNumber, isNew, type ContractWriteOptions, type WorkModel } from "../../map/index.js";

export type PlanEditors = Pick<SchemaRecords, "get">
  & Pick<WorkModel, "editStory" | "editCapability" | "editContract" | "editEdge">
  & Pick<WorkInFlight, "editArc" | "editIncrement" | "pendChange" | "trimPending">;

export const PLAN_TYPES: ReadonlySet<string> = new Set(["story", "capability", "contract", "edge"]);

export interface PlanClaim {
  readonly session: string;
  readonly increment?: string | undefined;
  readonly capability?: string | undefined;
  readonly since: string;
  readonly branch?: string | undefined;
  readonly holder?: string | undefined;
  readonly label?: string | undefined;
  readonly reason?: string | undefined;
}

const MAIN_BRANCHES: ReadonlySet<string> = new Set(["main", "master"]);

export type PlanRecordType = "story" | "capability" | "contract" | "edge" | "arc" | "increment";

export function isPlanRecordType(type: string): type is PlanRecordType {
  return PLAN_TYPES.has(type) || type === "arc" || type === "increment";
}

export type PlanEdit = { readonly held: string; readonly title?: string } | { readonly refused: string } | { readonly edited: SchemaRecord };

function claimedOnBranch(claim: PlanClaim): boolean {
  return claim.increment !== undefined && claim.branch !== undefined && !MAIN_BRANCHES.has(claim.branch);
}

export function heldIncrement(claims: readonly PlanClaim[], session: string): string | undefined {
  const own = claims.filter((claim) => claim.session === session && claim.increment !== undefined);
  const carried = own.find((claim) => claimedOnBranch(claim) && claim.branch!.includes(claim.increment!.replace(/^increment_/, "")));
  if (carried !== undefined) return carried.increment;
  const last = own.sort((one, other) => one.since.localeCompare(other.since)).at(-1);
  return last === undefined || !claimedOnBranch(last) ? undefined : last.increment;
}

async function capabilityOf(library: Pick<SchemaRecords, "get">, id: string, pending: readonly PendingChange[] = []): Promise<string | undefined> {
  const waiting = pending.filter(isNew).find((one) => one.record === id);
  const record = waiting === undefined ? await library.get(id) : { id, type: waiting.type, fields: waiting.after };
  if (record === null) return undefined;
  const fields = record.fields as { capability?: string; edge?: string; from?: string };
  if (record.type === "capability") return record.id;
  if (record.type === "edge") return fields.from;
  if (record.type !== "contract") return undefined;
  return fields.capability ?? (fields.edge === undefined ? undefined : await capabilityOf(library, fields.edge, pending));
}

async function listedOn(library: Pick<SchemaRecords, "get">, increment: string): Promise<readonly string[]> {
  const record = await library.get(increment);
  return record?.type === "increment" ? ((record.fields as { capabilities?: string[] }).capabilities ?? []) : [];
}

export async function refuseHeldPlanWrite(library: Pick<SchemaRecords, "get">, claims: readonly PlanClaim[], session: string, id: string): Promise<string | undefined> {
  if (session.startsWith("person:")) return undefined;
  const others = claims.filter((claim) => claim.session !== session && claim.holder === "live");
  if (others.length === 0) return undefined;
  const capability = await capabilityOf(library, id, await heldPending(library, claims, session));
  if (capability === undefined) return undefined;
  let holder = others.find((claim) => claim.capability === capability);
  let on: string | undefined;
  if (holder === undefined) {
    if (claims.some((claim) => claim.capability === capability && claim.session === session)) return undefined;
    for (const claim of others) {
      if (claim.increment !== undefined && (await listedOn(library, claim.increment)).includes(capability)) {
        holder = claim;
        on = claim.increment;
        break;
      }
    }
  }
  if (holder === undefined) return undefined;
  const where = on === undefined ? "holds it" : `holds it on the capabilities list of ${on}`;
  return `Refused, nothing written: ${id} is on capability ${capability}, and live session ${holder.session} ${where}, so another session does not add, edit or retire its contracts. Back off (ADR-0944 D3): wait on that capability's claim (the set_wait tool with on: ${capability}, or \`storytree arc increment wait <increment> --on ${capability} --reason …\`), which clears when ${holder.session} releases it, and take other work.`;
}

export function refuseHeldIncrementEdit(claims: readonly PlanClaim[], session: string, increment: string, { body, capabilities }: { readonly body?: unknown; readonly capabilities?: readonly string[] | undefined }, had: readonly string[]): string | undefined {
  if (session.startsWith("person:")) return undefined;
  const holder = claims.find((claim) => claim.increment === increment && claim.session !== session && claim.holder === "live");
  if (holder === undefined) return undefined;
  const dropped = capabilities === undefined ? [] : had.filter((capability) => !capabilities.includes(capability));
  if (body === undefined && dropped.length === 0) return undefined;
  const who = [holder.label, "session", holder.session].filter((word) => word !== undefined).join(" ");
  const why = holder.reason === undefined ? "" : ` (${holder.reason})`;
  const change = body !== undefined ? "rewrite its body" : `drop ${dropped.join(", ")} from its capabilities list`;
  return `Refused, nothing written: ${increment} is held by ${who}${why}, so another session does not ${change}: the lane builds to the text and the list it took. Append instead (append-body, \`--append-body\`), add capabilities and keep the ones listed, or take other work.`;
}

export async function refuseSharedCapability(library: Pick<SchemaRecords, "get">, claims: readonly PlanClaim[], session: string, target: string, added: readonly string[]): Promise<string | undefined> {
  const others = claims.filter((claim) => claim.session !== session && claim.holder === "live" && claim.increment !== undefined && claim.increment !== target);
  for (const claim of others) {
    const listed = await listedOn(library, claim.increment!);
    const heldElsewhere = (id: string) => claims.some((one) => one.capability === id && one.holder === "live" && one.session !== claim.session);
    const capability = added.find((id) => listed.includes(id) && !heldElsewhere(id));
    if (capability !== undefined)
      return `${capability} is already on the capabilities list of ${claim.increment}, which ${claim.label} session ${claim.session} holds (${claim.reason}): two sessions never plan changes to the same capability (ADR-1528 D3). Leave it off this list, or take other work.`;
  }
  return undefined;
}

export function refuseHeldUnstart(claims: readonly PlanClaim[], increment: string): string | undefined {
  const holder = claims.find((claim) => claim.increment === increment);
  if (holder === undefined) return undefined;
  return `${increment} is held by ${holder.label} session ${holder.session} (${holder.reason}): it is work in progress. Its holder releases it, which returns it to proposal.`;
}

export function refuseNoneNeededOverwrite(increment: string, noneNeeded: string | undefined, capabilities: readonly string[] | undefined, clearsNoneNeeded: boolean): string | undefined {
  if ((capabilities ?? []).length === 0 || clearsNoneNeeded || noneNeeded === undefined) return undefined;
  return `${increment} holds a none-needed reason ("${noneNeeded}"): give --none-needed none in the same edit to clear it before setting capabilities`;
}

export function refuseHoldOffArc(holds: readonly string[], onArc: readonly string[], arc: string | undefined): string | undefined {
  const off = holds.find((id) => !onArc.includes(id));
  if (off === undefined) return undefined;
  return `${off} is not an increment on ${arc ?? "the question's arc"}: hold it afterwards with \`storytree arc increment edit ${off} --held-on <question>\``;
}

export async function holdPlanChange(library: PlanEditors, claims: readonly PlanClaim[], session: string, change: PlanChange, writer: PendOptions, named?: string): Promise<string | undefined> {
  return (await pendHeld(library, claims, session, change, writer, named))?.held;
}

async function pendHeld(library: PlanEditors, claims: readonly PlanClaim[], session: string, change: PlanChange, writer: PendOptions, named: string | undefined): Promise<{ readonly held: string; readonly pending: PendingChange } | undefined> {
  const increment = named ?? heldIncrement(claims, session);
  if (increment === undefined) return undefined;
  const pended = await library.pendChange(increment, change, writer);
  return pended !== null && "pending" in pended ? { held: increment, pending: pended.pending } : undefined;
}

export async function holdNewPlan(
  library: Pick<SchemaRecords, "get"> & Pick<WorkInFlight, "pendNew">,
  claims: readonly PlanClaim[],
  session: string,
  change: NewRecord,
  writer: PendOptions,
): Promise<{ readonly held: string; readonly pending: Extract<PendingChange, { after: unknown }> } | undefined> {
  const increment = heldIncrement(claims, session);
  if (increment === undefined) return undefined;
  if (change.type === "contract" && (await waitingRecord(library, claims, session, change.fields.edge)) === undefined) return undefined;
  const pended = await library.pendNew(increment, change, writer);
  return pended !== null && "pending" in pended && "after" in pended.pending ? { held: increment, pending: pended.pending } : undefined;
}

export async function movePlanContracts(
  library: Pick<SchemaRecords, "get"> & Pick<WorkInFlight, "pendChanges">,
  claims: readonly PlanClaim[],
  session: string,
  contracts: readonly string[],
  to: { readonly capability: string } | { readonly edge: string },
  writer: PendOptions,
): Promise<{ readonly held: string; readonly results: readonly Extract<Pended, { readonly pending: PendingChange }>[] } | { readonly refused: string } | undefined> {
  const touched = [...contracts, ...Object.values(to)];
  const refused = (await Promise.all(touched.map((id) => refuseHeldPlanWrite(library, claims, session, id)))).find((one) => one !== undefined);
  if (refused !== undefined) return { refused };
  const held = heldIncrement(claims, session);
  if (held === undefined) return undefined;
  const results = await library.pendChanges(held, contracts.map((record) => ({ record, fields: to })), { ...writer, refusePlannedHere: true });
  return results === null ? undefined : { held, results: results as Extract<Pended, { readonly pending: PendingChange }>[] };
}

export function renumberedSaid(before: string, after: string | undefined, pending: boolean): string {
  const from = contractNumber(before);
  const to = after === undefined ? undefined : contractNumber(after);
  if (to === undefined || to === from) return "";
  const when = pending ? " when the change applies" : "";
  const said = from === undefined ? `It takes number ${to}${when}` : pending ? `Its number ${from} becomes ${to}${when}` : `Renumbered ${from} to ${to}`;
  return ` ${said}: rename its tests' titles to ${to}, since a test's number is what credits its contract.`;
}

export function heldSaid(increment: string): string {
  return `pending on increment ${increment}; the live plan is unchanged until it applies when ${increment} lands, at its pull request's merge or, for one that lands with no storytree pull request, when it closes landed. Reading the increment lists it.`;
}

export function liveSaid(claims: readonly PlanClaim[], session: string, undo: string): string {
  const increment = heldIncrement(claims, session);
  return increment === undefined ? "" : ` It is live now and does not wait on increment ${increment}; if ${increment} closes without landing, undo it with ${undo}.`;
}

export async function waitingRecord(library: Pick<SchemaRecords, "get">, claims: readonly PlanClaim[], session: string, id: unknown) {
  const change = (await heldPending(library, claims, session)).filter(isNew).find((one) => one.record === id);
  return change === undefined ? undefined : { increment: heldIncrement(claims, session)!, change };
}

export async function heldPending(library: Pick<SchemaRecords, "get">, claims: readonly PlanClaim[], session: string): Promise<readonly PendingChange[]> {
  const increment = heldIncrement(claims, session);
  const record = increment === undefined ? null : await library.get(increment);
  return record?.type === "increment" ? ((record.fields as { pending?: PendingChange[] }).pending ?? []) : [];
}

function namedHold(claims: readonly PlanClaim[], session: string, named: string | undefined): { readonly pend?: string; readonly refused?: string } {
  if (named === undefined) return {};
  const onBranch = claims.filter((claim) => claim.session === session && claimedOnBranch(claim));
  if (onBranch.length === 0) return {};
  if (onBranch.some((claim) => claim.increment === named)) return { pend: named };
  const held = heldIncrement(claims, session) ?? onBranch.at(-1)!.increment;
  return { refused: `Refused, nothing written: --increment ${named} names an increment this session does not hold claimed on a branch, while it holds ${held}, so the edit would wait on the wrong one. Claim ${named} from its worktree, name ${held} instead, give the edit without --increment (it waits on ${held}), or give --live.` };
}

export async function editPlanRecord(
  library: PlanEditors,
  claims: readonly PlanClaim[],
  session: string,
  { type, id, fields, live = false, increment }: { readonly type: PlanRecordType; readonly id: string; readonly fields: Record<string, unknown>; readonly live?: boolean; readonly increment?: string | undefined },
  writer: ContractWriteOptions,
): Promise<PlanEdit | null> {
  if (type === "contract") {
    for (const target of [id, fields.capability, fields.edge]) {
      if (typeof target !== "string") continue;
      const refused = await refuseHeldPlanWrite(library, claims, session, target);
      if (refused !== undefined) return { refused };
    }
  }
  if (type === "increment") {
    const had = await listedOn(library, id);
    const refused = refuseHeldIncrementEdit(claims, session, id, { body: fields["body"], capabilities: fields["capabilities"] as readonly string[] | undefined }, had);
    if (refused !== undefined) return { refused };
  }
  if (PLAN_TYPES.has(type) && !live) {
    const named = namedHold(claims, session, increment);
    if (named.refused !== undefined) return { refused: named.refused };
    const held = increment !== undefined && named.pend === undefined ? undefined : await pendHeld(library, claims, session, { record: id, fields }, writer, named.pend);
    if (held !== undefined) {
      const retitled = held.pending.type === "contract" && "after" in held.pending && ["title", "capability", "edge"].some((field) => Object.hasOwn(fields, field));
      const title = retitled ? (held.pending as { after: { title?: string } }).after.title : undefined;
      return { held: held.held, ...(title === undefined ? {} : { title }) };
    }
  }
  const edit = fields as never;
  const edited =
    type === "story"
      ? await library.editStory(id, edit, writer)
      : type === "capability"
        ? await library.editCapability(id, edit, writer)
        : type === "contract"
          ? await library.editContract(id, edit, writer)
          : type === "edge"
            ? await library.editEdge(id, edit, writer)
            : type === "arc"
            ? await library.editArc(id, edit, writer)
            : await library.editIncrement(id, edit, writer);
  if (edited !== null && PLAN_TYPES.has(type) && live && !session.startsWith("person:")) {
    const held = namedHold(claims, session, increment).pend ?? heldIncrement(claims, session);
    const { testedNumbers: _, ...write } = writer;
    if (held !== undefined) await library.trimPending(held, id, Object.keys(fields), write);
  }
  return edited === null ? null : { edited };
}
