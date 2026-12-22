import type { SchemaRecord, SchemaRecords, WriteOptions } from "../../records/index.js";
import type { PendingChange, PlanChange } from "./pending-changes.js";
import type { WorkInFlight } from "./work-in-flight.js";
import type { WorkModel } from "../../map/index.js";

export type PlanEditors = Pick<SchemaRecords, "get" | "history">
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

export type PlanEdit = { readonly held: string } | { readonly refused: string } | { readonly edited: SchemaRecord };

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

async function capabilityOf(library: Pick<SchemaRecords, "get">, id: string): Promise<string | undefined> {
  const record = await library.get(id);
  if (record === null) return undefined;
  const fields = record.fields as { capability?: string; edge?: string; from?: string };
  if (record.type === "capability") return record.id;
  if (record.type === "edge") return fields.from;
  if (record.type !== "contract") return undefined;
  return fields.capability ?? (fields.edge === undefined ? undefined : await capabilityOf(library, fields.edge));
}

async function listedOn(library: Pick<SchemaRecords, "get">, increment: string): Promise<readonly string[]> {
  const record = await library.get(increment);
  return record?.type === "increment" ? ((record.fields as { capabilities?: string[] }).capabilities ?? []) : [];
}

export async function refuseHeldPlanWrite(library: Pick<SchemaRecords, "get">, claims: readonly PlanClaim[], session: string, id: string): Promise<string | undefined> {
  if (session.startsWith("person:")) return undefined;
  const others = claims.filter((claim) => claim.session !== session && claim.holder === "live");
  if (others.length === 0) return undefined;
  const capability = await capabilityOf(library, id);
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

export async function holdPlanChange(library: PlanEditors, claims: readonly PlanClaim[], session: string, change: PlanChange, writer: WriteOptions, named?: string): Promise<string | undefined> {
  const increment = named ?? heldIncrement(claims, session);
  if (increment === undefined) return undefined;
  const pended = await library.pendChange(increment, change, writer);
  return pended !== null && "pending" in pended ? increment : undefined;
}

export function heldSaid(increment: string): string {
  return `pending on increment ${increment}; the live plan is unchanged until it applies when ${increment} lands, at its pull request's merge or, for one that lands with no storytree pull request, when it closes landed. Reading the increment lists it.`;
}

export async function heldPending(library: PlanEditors, claims: readonly PlanClaim[], session: string): Promise<readonly PendingChange[]> {
  const increment = heldIncrement(claims, session);
  const record = increment === undefined ? null : await library.get(increment);
  return record?.type === "increment" ? ((record.fields as { pending?: PendingChange[] }).pending ?? []) : [];
}

async function plannedBy(library: Pick<SchemaRecords, "history">, increment: string, record: string): Promise<boolean> {
  const [created] = await library.history({ id: record, oldest: 1 });
  const started = (await library.history({ id: increment })).find((entry) => entry.record.fields["status"] === "active");
  return created !== undefined && started !== undefined && created.seq > started.seq;
}

async function refuseSplitNest(library: PlanEditors, claims: readonly PlanClaim[], session: string, id: string, fields: Record<string, unknown>): Promise<string | undefined> {
  const others = Object.keys(fields).filter((field) => field !== "parent");
  if (others.length === 0) return undefined;
  const increment = heldIncrement(claims, session);
  if (increment === undefined || (await plannedBy(library, increment, id))) return undefined;
  const parent = typeof fields["parent"] === "string" ? `parent ${fields["parent"]}` : "parent (cleared)";
  return `Refused, nothing written: the ${parent} of capability ${id} goes to the live plan at once, but its ${others.join(", ")} would wait on increment ${increment} until it lands, so one edit cannot carry both. Give --parent alone (applied to the live plan at once), the ${others.join(", ")} in an edit of their own (pending on ${increment}), or the whole edit with --live.`;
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
  { type, id, fields, live = false, nests = false, increment }: { readonly type: PlanRecordType; readonly id: string; readonly fields: Record<string, unknown>; readonly live?: boolean; readonly nests?: boolean; readonly increment?: string | undefined },
  writer: WriteOptions,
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
  if (nests && !live) {
    const refused = await refuseSplitNest(library, claims, session, id, fields);
    if (refused !== undefined) return { refused };
  }
  if (PLAN_TYPES.has(type) && !live && !nests) {
    const named = namedHold(claims, session, increment);
    if (named.refused !== undefined) return { refused: named.refused };
    const held = increment !== undefined && named.pend === undefined ? undefined : await holdPlanChange(library, claims, session, { record: id, fields }, writer, named.pend);
    if (held !== undefined) return { held };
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
    if (held !== undefined) await library.trimPending(held, id, Object.keys(fields), writer);
  }
  return edited === null ? null : { edited };
}
