import { statSync } from "node:fs";
import path from "node:path";

import type { QueueEntry } from "@storytree/leases";
import type { Library, Line, WriteOptions } from "@storytree/library";
import { isIncrement, workRecords } from "@storytree/work-records";

import { thisRestart, type ActivityLog, type LogReads, type Restart } from "../activity/index.js";
import { worktreeRoot } from "../activity/branch.js";
import { attributeFrom, CLAIM_KINDS, claimOf, fixHolder, fixOf, holdersOf, LogFold, LONGEST_COMMAND_MS, partOf, pullHolder, pullOf, type Attributed, type Claim, type Beat, type ClaimsOptions, type Part } from "../fold/readings.js";
import { idleAfterMs } from "@storytree/project-and-caller";
import { foldLines } from "../sessions/session-lines.js";
import { chainOn, HOP_CAP } from "./chains.js";
import { endClaim } from "./end-claim.js";
import { standing as standingLines } from "./standing.js";
import { dropHold, holdFor, moveHold } from "./hold.js";

export { attributeFrom, claimFrom, claimsFrom } from "../fold/readings.js";
export type { Attributed, Claim, ClaimsOptions } from "../fold/readings.js";

export interface ClaimContext {
  readonly log: ActivityLog;
  readonly library: Library;
  readonly writer?: WriteOptions;
  readonly project: string;
  readonly session: string;
  readonly harness?: string;
  readonly folder?: string;
  readonly source?: "hook" | "tool";
  readonly branch?: string;
  readonly quietMs?: number;
  readonly restarted?: Restart;
}

export { thisRestart };

type Hold = NonNullable<Awaited<ReturnType<ReturnType<typeof workRecords<Library>>["holds"]>>["waits"][string]>[number];

type StoredIncrement = Awaited<ReturnType<ReturnType<typeof workRecords<Library>>["listIncrements"]>>[number];

export type ClaimAnswer =
  | { ok: true; claim: Claim; takenOverFrom?: Claim; alreadyHeld?: true }
  | Held
  | { ok: false; refused: "unknown-capability"; capability: string }
  | { ok: false; refused: "closed"; increment: string }
  | { ok: false; refused: "waiting"; waits: Waiting[] };

export type Held = { ok: false; refused: "held"; holder: Claim; heldFor: string[]; through?: string; listedOn?: string };

export interface Waiting extends Hold {
  readonly increment: string;
  readonly onOwner?: true;
  readonly waitsFor?: "owner" | "event";
  readonly checkBack?: string;
}

export type ReleaseAnswer = { ok: true; returned?: true } | { ok: false; refused: "not-held"; holder?: Claim };

export type ReleaseForAnswer = { ok: true; returned?: true } | { ok: false; refused: "not-held" | "live"; holder?: Claim };

export type LandAnswer =
  | { ok: true; line: Line }
  | { ok: false; refused: "held"; holder: Claim }
  | { ok: false; refused: "unknown-capability"; capability: string };

type ClaimOptions = { readonly moveBranch?: true; readonly keepBranch?: true; readonly file?: string; readonly throughOwnerWait?: true; readonly standing?: readonly Claim[] };

export async function claim(context: ClaimContext, id: string, reason: string, given: ClaimOptions = {}): Promise<ClaimAnswer> {
  const options: ClaimOptions = given.moveBranch || given.keepBranch || !inLinkedWorktree(context.folder) ? given : { ...given, moveBranch: true };
  const file = options.file === undefined ? {} : { file: options.file };
  const reading = options.standing ?? (await readHeld(context.log, context.project, context));
  const standing = reading.find((claim) => (claim.increment ?? claim.capability) === id);
  const moves = options.moveBranch && context.branch !== undefined && context.branch !== standing?.branch;
  if (standing?.session === context.session && standing.holder === "live" && !moves) return { ok: true, claim: standing, alreadyHeld: true };
  const found = await claimable(context, id, options.throughOwnerWait === true);
  if (!("part" in found)) return found;
  await freeDead(context.log, context.project, reading, context, id);
  const answer = await context.log.locked<ClaimAnswer>(context.project, async (log) => {
    const standing = await heldNow(log, context);
    const current = standing.get(id);
    const mine = current?.session === context.session;
    const under = underOf(standing, context.session, found.part);
    const branch = branchFor(standing, context.branch, found.part.increment ?? under.under);
    if (mine && current.holder === "live" && !(options.moveBranch && context.branch !== undefined && branch !== current.branch)) return { ok: true, claim: current, alreadyHeld: true };
    if (!mine && current?.holder === "live" && !takesOver(current, context, heldBy(context.session, standing.values()))) {
      await holdFor(context, id, current, (entry) => entry.session === current.session);
      await log.append({ ...who(context), kind: "claim-refused", ...found.part, holder: current.session, reason, ...file, ...underOf(standing, context.session, found.part) });
      return held(standing.values(), current);
    }
    const listing = current?.holder === "live" ? undefined : await listingOf(context, standing.values(), found.part);
    if (listing !== undefined) {
      await log.append({ ...who(context), kind: "claim-refused", ...found.part, holder: listing.holder.session, reason, ...file, ...underOf(standing, context.session, found.part), ...throughOf(listing) });
      return held(standing.values(), listing.holder, listing);
    }
    await holdFor(context, id, { session: context.session, reason }, liveHold(context, standing, id));
    let line: Line;
    try {
      context.writer?.signal?.throwIfAborted();
      if (found.status === "proposal") await workRecords(context.library).advanceIncrement(id, "active", { ...context.writer, actor: `session:${context.session}` });
      line = await log.append({
        ...who(context),
        kind: "claimed",
        ...found.part,
        reason,
        ...(current === undefined || mine ? {} : { takenOverFrom: current.session, ...(current.quiet === undefined ? {} : { quietSince: current.quiet.since, takenBecause: current.quiet.because }) }),
        ...(branch === undefined ? {} : { branch }),
        ...file,
        ...under,
      });
    } catch (error) {
      if (!mine) await dropHold(context, id, context.session);
      throw error;
    }
    const claimed: Claim = { ...claimOf(line.session, line.harness, found.part, reason, line.at, branch), holder: "live" } as Claim;
    return current === undefined || mine ? { ok: true, claim: claimed } : { ok: true, claim: claimed, takenOverFrom: current };
  });
  if (answer.ok && answer.alreadyHeld !== true && found.part.increment !== undefined) await clearCapabilityWaits(context, found.part.increment, reason);
  return answer;
}

function liveHold(context: ClaimContext, standing: ReadonlyMap<string, Claim>, id: string): (entry: QueueEntry) => boolean {
  return (entry) => {
    if (entry.session === context.session) return true;
    const holder = standing.get(id);
    return holder !== undefined && holder.session === entry.session && holder.holder === "live" && !takesOver(holder, context, heldBy(context.session, standing.values()));
  };
}

async function clearCapabilityWaits(context: ClaimContext, increment: string, reason: string): Promise<void> {
  const stored = ((await context.library.get(increment))?.fields as { waits?: { on: string }[] } | undefined)?.waits ?? [];
  for (const { on } of stored) {
    if (on.startsWith("capability_")) await workRecords(context.library).removeWait(increment, on, { ...context.writer, reason: `cleared by ${context.session}, which now holds ${increment}: ${reason}` });
  }
}

export type ClaimAllAnswer =
  | { ok: true; claims: Extract<ClaimAnswer, { ok: true }>[] }
  | { ok: false; id: string; refusal: Exclude<ClaimAnswer, { ok: true }> };

export async function claimAll(context: ClaimContext, ids: readonly string[], reason: string, given?: readonly Claim[]): Promise<ClaimAllAnswer> {
  const reading = given ?? (await readHeld(context.log, context.project, context));
  const shared = reading.some((claim) => claim.session === context.session && claim.holder !== "live") ? {} : { standing: reading };
  const claims: Extract<ClaimAnswer, { ok: true }>[] = [];
  for (const id of [...new Set(ids)].sort()) {
    const answer = await claim(context, id, reason, shared);
    if (!answer.ok) {
      for (const taken of claims) if (taken.alreadyHeld !== true) await release(context, taken.claim.capability ?? taken.claim.increment!);
      return { ok: false, id, refusal: answer };
    }
    claims.push(answer);
  }
  return { ok: true, claims };
}

export async function claimClearingOwnerWait(context: ClaimContext, increment: string, reason: string): Promise<ClaimAnswer> {
  const answer = await claim({ ...context, project: context.library.name }, increment, reason, { throughOwnerWait: true });
  if (answer.ok) await workRecords(context.library).removeWaitFor(increment, "owner", { ...context.writer, reason: `cleared by ${context.session}, which finishes it: ${reason}` });
  return answer;
}

function inLinkedWorktree(folder: string | undefined): boolean {
  const root = folder === undefined ? undefined : worktreeRoot(folder);
  try {
    return root !== undefined && statSync(path.join(root, ".git")).isFile();
  } catch {
    return false;
  }
}

export async function claimRefusal(context: ClaimContext, id: string, reason?: string, under?: string, given?: readonly Claim[]): Promise<Exclude<ClaimAnswer, { ok: true }> | undefined> {
  const found = await claimable(context, id);
  if (!("part" in found)) return found;
  const standing = given ?? (await readClaims(context.log, context.project, context));
  const current = standing.find((claim) => (claim.increment ?? claim.capability) === id);
  const direct = current !== undefined && current.session !== context.session && current.holder === "live" && !takesOver(current, context, heldBy(context.session, standing));
  const listing = direct || current?.holder === "live" ? undefined : await listingOf(context, standing, found.part);
  const holder = direct ? current : listing?.holder;
  if (holder === undefined) return undefined;
  if (reason !== undefined) {
    const named = under !== undefined && found.part.capability !== undefined ? { under } : underOf(new Map(standing.map((claim) => [claim.increment ?? claim.capability!, claim])), context.session, found.part);
    await context.log.append(context.project, { ...who(context), kind: "claim-refused", ...found.part, holder: holder.session, reason, ...named, ...(listing === undefined ? {} : throughOf(listing)) });
  }
  return held(standing, holder, listing);
}

type Listing = { readonly holder: Claim; readonly through: string; readonly listedOn?: string };

function throughOf({ through, listedOn }: Listing): { through: string; listedOn?: string } {
  return listedOn === undefined ? { through } : { through, listedOn };
}

async function listingOf(context: ClaimContext, standing: Iterable<Claim>, part: Part): Promise<Listing | undefined> {
  if (part.capability === undefined) return undefined;
  const nested = await nestedWith(context.library, part.capability);
  const all = [...standing];
  const mine = heldBy(context.session, all);
  for (const claim of all) {
    if (claim.session === context.session || claim.holder !== "live" || takesOver(claim, context, mine)) continue;
    if (claim.increment === undefined) {
      if (claim.capability !== undefined && claim.capability !== part.capability && nested.has(claim.capability)) return { holder: claim, through: claim.capability };
      continue;
    }
    const listed = ((await context.library.get(claim.increment))?.fields as { capabilities?: string[] } | undefined)?.capabilities ?? [];
    const through = listed.find((id) => nested.has(id));
    if (through !== undefined) return { holder: claim, through, listedOn: claim.increment };
  }
  return undefined;
}

async function nestedWith(library: Library, capability: string): Promise<Set<string>> {
  const parents = new Map((await library.list("capability")).flatMap(({ id, fields }) => (fields.parent === undefined ? [] : [[id, fields.parent] as const])));
  const above = (id: string): string[] => {
    const chain: string[] = [];
    for (let at = parents.get(id); at !== undefined && at !== id && !chain.includes(at); at = parents.get(at)) chain.push(at);
    return chain;
  };
  return new Set([capability, ...above(capability), ...[...parents.keys()].filter((id) => above(id).includes(capability))]);
}

function heldBy(session: string, standing: Iterable<Claim>): ReadonlySet<string> {
  return new Set([...standing].flatMap((claim) => (claim.session === session && claim.holder === "live" && claim.increment !== undefined ? [claim.increment] : [])));
}

function takesOver(current: Claim, context: ClaimContext, mine: ReadonlySet<string>): boolean {
  const fix = fixOf(current.session);
  if (fix !== undefined) return mine.has(fix);
  return pullOf(current.session) !== undefined && context.branch !== undefined && (context.branch === current.branch || context.branch === current.handedOn);
}

function held(standing: Iterable<Claim>, holder: Claim, listing?: Listing): Held {
  const listedOn = listing?.listedOn;
  const holds = [...standing].filter((claim) => claim.session === holder.session && claim.increment !== undefined).map((claim) => claim.increment!);
  const heldFor = [...new Set([...(listedOn === undefined ? [] : [listedOn]), ...(holder.under === undefined ? [] : [holder.under]), ...holds])];
  return { ok: false, refused: "held", holder, heldFor, ...(listing === undefined ? {} : throughOf(listing)) };
}

async function claimable(context: ClaimContext, id: string, throughOwnerWait = false): Promise<Found | Exclude<ClaimAnswer, { ok: true } | { refused: "held" }>> {
  const { library } = context;
  const found = await partNamed(library, id);
  if (found === undefined) return { ok: false, refused: "unknown-capability", capability: id };
  if (found.status === "closed") return { ok: false, refused: "closed", increment: id };
  const waits = (await waitingOn(context, found)).filter((wait) => !(throughOwnerWait && wait.waitsFor === "owner"));
  return waits.length === 0 ? found : { ok: false, refused: "waiting", waits };
}

export async function release(context: ClaimContext, id: string): Promise<ReleaseAnswer> {
  return context.log.locked(context.project, async (log) => {
    const current = (await heldNow(log, context)).get(id);
    if (current?.session !== context.session) return current === undefined ? { ok: false, refused: "not-held" } : { ok: false, refused: "not-held", holder: current };
    const { returned } = await endClaim(log, who(context), partOf(current), { by: "holder" }, context, context);
    return returned ? { ok: true, returned } : { ok: true };
  });
}

export async function holdForPull(context: ClaimContext, session: string, pr: number, branch: string, increment?: string): Promise<string[]> {
  return context.log.locked(context.project, async (log) => {
    const moved: string[] = [];
    const own = [...(await heldNow(log, context)).values()].filter((claim) => claim.session === session);
    const handed = new Set([...(increment === undefined ? [] : [increment]), ...own.filter((claim) => claim.branch === branch).flatMap((claim) => claim.increment ?? [])]);
    for (const claim of own) {
      const onHanded = [claim.increment, claim.under].some((id) => id !== undefined && handed.has(id));
      if (claim.branch !== branch && !onHanded) continue;
      await moveHold(context, claim.increment ?? claim.capability!, session, { session: pullHolder(pr), reason: claim.reason });
      await log.append({ session: pullHolder(pr), harness: "watcher", source: context.source ?? "tool", kind: "claimed", ...partOf(claim),
        reason: claim.reason, takenOverFrom: session, branch, ...(claim.under === undefined ? {} : { under: claim.under }) });
      moved.push(claim.increment ?? claim.capability!);
    }
    return moved;
  });
}

export type HopAnswer =
  | { ok: true; holder: string; hops: number }
  | { ok: false; refused: "cap" | "not-marked" | "not-held"; message: string };

export async function hopToFix(context: ClaimContext, pr: number, capability: string, fix: string, test: string, reason: string): Promise<HopAnswer> {
  return context.log.locked(context.project, async (log) => {
    const chain = await chainOn(log, capability);
    const hops = chain?.pr === pr ? chain.hops : 0;
    if (hops >= HOP_CAP) return { ok: false, refused: "cap", message: `${capability} has hopped ${hops} times from PR #${pr}: a claim chain holds at most three hops (ADR-1485), so no fourth hop is made` };
    const marked = ((await context.library.get(fix))?.fields as { fixesTest?: string } | undefined)?.fixesTest;
    if (marked !== test) return { ok: false, refused: "not-marked", message: `${fix} is not marked as the fix of ${test}: only the one investigation of a flaky test is hopped to` };
    const current = (await heldNow(log, context)).get(capability);
    if (current?.session !== pullHolder(pr)) return { ok: false, refused: "not-held", message: `PR #${pr} does not hold ${capability}${current === undefined ? "" : `: ${current.session} does`}` };
    const holder = fixHolder(fix);
    await moveHold(context, capability, current.session, { session: holder, reason }, "hop");
    await log.append({ session: holder, harness: "watcher", source: context.source ?? "tool", kind: "claimed", capability, reason, takenOverFrom: current.session,
      under: fix, ...(current.branch === undefined ? {} : { branch: current.branch }), hop: true });
    return { ok: true, holder, hops: hops + 1 };
  });
}

export async function letGo(context: ClaimContext, pr: number, reason: string, { merged = false }: { merged?: boolean } = {}): Promise<string[]> {
  const holder = pullHolder(pr);
  if (merged) {
    const held = (await readClaims(context.log, context.project)).filter((claim) => claim.session === holder).flatMap((claim) => claim.increment ?? []);
    const ended = (await context.log.lines(context.project, { kinds: ["merged"], where: { holder }, has: ["increment"] }))
      .flatMap((line) => (line.kind === "merged" && line.increment !== undefined ? [line.increment] : []));
    for (const increment of new Set([...held, ...ended])) await workRecords(context.library).applyPending(increment, `#${pr}`, context.writer);
  }
  return context.log.locked(context.project, async (log) => {
    const held = [...(await heldNow(log, context)).values()].filter((claim) => claim.session === holder)
      .sort((a, b) => Number(a.capability === undefined) - Number(b.capability === undefined));
    for (const claim of held) await endClaim(log, who(context), partOf(claim), { by: "manager", holder, reason }, context, context);
    const hopped: typeof held = [];
    for (const claim of (await heldNow(log, context)).values()) {
      if (claim.capability === undefined || fixOf(claim.session) === undefined) continue;
      const chain = await chainOn(log, claim.capability);
      if (chain?.pr === pr && chain.last.session === claim.session) hopped.push(claim);
    }
    for (const claim of hopped) await endClaim(log, who(context), partOf(claim), { by: "manager", holder: claim.session, reason }, context, context);
    return [...held, ...hopped].map((claim) => claim.increment ?? claim.capability!);
  });
}

export async function recordRed(context: ClaimContext, pr: number, increment: string, conflict: boolean, checks: string[], fix?: string, review = false, head?: string): Promise<void> {
  await context.log.append(context.project, { session: pullHolder(pr), harness: "watcher", source: context.source ?? "tool", kind: "pr-red", pr, increment, conflict, checks, ...(fix === undefined ? {} : { fix }), ...(review ? { review: true } : {}), ...(head === undefined ? {} : { head }) });
}

export async function recordFixStarted(context: ClaimContext, pr: number, increment: string, fix: string): Promise<void> {
  await context.log.append(context.project, { ...who(context), kind: "fix-started", pr, increment, fix });
}

export const WATCHER_SESSION = "watcher";

export async function recordRerun(context: ClaimContext, rerun: { repo: string; run: number; attempt: number; what: "main" | "release" | "pr" }): Promise<void> {
  await context.log.append(context.project, { session: WATCHER_SESSION, harness: "watcher", source: context.source ?? "tool", kind: "ci-rerun", ...rerun });
}

export interface QueueRed { pr: number; increment: string; removedAt: string; commit: string; checks: string[]; tests: string[]; outcome: "real" | "flake" | "ahead" | "unknown" }

export async function recordQueueRed(context: ClaimContext, red: QueueRed): Promise<void> {
  await context.log.append(context.project, { session: WATCHER_SESSION, harness: "watcher", source: context.source ?? "tool", kind: "queue-red", ...red });
}

export async function releaseAsked(given: ClaimContext, increment: string): Promise<string[]> {
  const context = { ...given, project: given.library.name };
  return context.log.locked(context.project, async (log) => {
    const standing = await heldNow(log, context);
    if (standing.get(increment)?.session !== context.session) return [];
    const taken = [...standing.values()].filter((claim) => claim.session === context.session && claim.under === increment);
    const released: string[] = [];
    for (const claim of [standing.get(increment)!, ...taken]) {
      await endClaim(log, who(context), partOf(claim), { by: "holder" }, context, context);
      released.push(claim.increment ?? claim.capability!);
    }
    return released;
  });
}

export async function releaseFor(context: ClaimContext, id: string, holder: string, reason: string): Promise<ReleaseForAnswer> {
  return context.log.locked(context.project, async (log) => {
    const current = (await heldNow(log, context)).get(id);
    if (current?.session !== holder) return current === undefined ? { ok: false, refused: "not-held" } : { ok: false, refused: "not-held", holder: current };
    if (current.holder === "live" && !(await isClosed(context.library, id))) return { ok: false, refused: "live", holder: current };
    const { returned } = await endClaim(log, who(context), partOf(current), { by: "manager", holder, reason }, context, context);
    return returned ? { ok: true, returned } : { ok: true };
  });
}

export async function land(context: ClaimContext, capability: string): Promise<LandAnswer> {
  if ((await partNamed(context.library, capability))?.part.capability === undefined) return { ok: false, refused: "unknown-capability", capability };
  return context.log.locked(context.project, async (log) => {
    const current = (await heldNow(log, context)).get(capability);
    if (current !== undefined && current.session !== context.session) return { ok: false, refused: "held", holder: current };
    return { ok: true, line: (await endClaim(log, who(context), { capability }, { by: "landing" }, context)).line };
  });
}

export async function closeRefusal(context: ClaimContext, increment: string): Promise<Held | undefined> {
  if (context.session.startsWith("person:")) return undefined;
  const standing = await readClaims(context.log, context.library.name, {
    ...(context.quietMs === undefined ? {} : { quietMs: context.quietMs }),
    ...(context.restarted === undefined ? {} : { restarted: context.restarted }),
  });
  const current = standing.find((claim) => claim.increment === increment);
  if (current === undefined || current.session === context.session || current.holder !== "live") return undefined;
  return held(standing, current);
}

export async function closed(context: ClaimContext, increment: string, disposition: "landed" | "failed" | "withdrawn"): Promise<Line> {
  return context.log.locked(context.library.name, async (log) => (await endClaim(log, who(context), { increment }, { by: "close", disposition }, { log: context.log, project: context.library.name })).line);
}

async function readHeld(log: ActivityLog, project: string, options: ClaimsOptions): Promise<Claim[]> {
  const reads: ClaimReads = { ...log.reading(project), beats: (sessions) => log.beats.of(project, sessions) };
  const now = (options.now ?? new Date()).getTime();
  return [...(await heldIn(reads, now, options.quietMs ?? idleAfterMs(), options.restarted ?? thisRestart())).values()];
}

const REAPER_SESSION = "claims-reaper";

const diedWithItsMachine = (claim: Claim): boolean => claim.holder === "idle" && claim.quiet?.because === "restart";

async function freeDead(log: ActivityLog, project: string, held: readonly Claim[], options: ClaimsOptions, except?: string): Promise<Set<string>> {
  const dead = held.filter((claim) => diedWithItsMachine(claim) && (claim.increment ?? claim.capability) !== except);
  if (dead.length === 0) return new Set();
  const now = (options.now ?? new Date()).getTime();
  const quietMs = options.quietMs ?? idleAfterMs();
  const restarted = options.restarted ?? thisRestart();
  return log.locked(project, async (locked) => {
    const standing = await heldIn(locked, now, quietMs, restarted);
    const freed = new Set<string>();
    for (const claim of dead) {
      const id = (claim.increment ?? claim.capability)!;
      const current = standing.get(id);
      if (current === undefined || current.session !== claim.session || !diedWithItsMachine(current)) continue;
      await endClaim(locked, { session: REAPER_SESSION, harness: "manager", source: "tool" }, partOf(current), { by: "manager", holder: current.session, reason: "its machine restarted after the session was last seen, so the session is gone" }, { log, project });
      freed.add(id);
    }
    return freed;
  });
}

export async function reapDead(log: ActivityLog, project: string, options: ClaimsOptions, except?: string): Promise<void> {
  await freeDead(log, project, await readHeld(log, project, options), options, except);
}

export async function readClaims(log: ActivityLog, project: string, options: ClaimsOptions = {}): Promise<Claim[]> {
  const held = await readHeld(log, project, options);
  const freed = await freeDead(log, project, held, options);
  return held.filter((claim) => !freed.has((claim.increment ?? claim.capability)!));
}

export async function readClaim(log: ActivityLog, project: string, id: string, options: ClaimsOptions = {}): Promise<Claim | undefined> {
  return (await readClaims(log, project, options)).find((claim) => (claim.increment ?? claim.capability) === id);
}

export async function readAttribution(log: ActivityLog, project: string): Promise<Attributed[]> {
  return attributeFrom(await log.lines(project, { kinds: [...CLAIM_KINDS, "file-edited", "command-run"] }));
}

async function waitingOn(context: ClaimContext, found: Found): Promise<Waiting[]> {
  const { library } = context;
  const { increment } = found.part;
  if (increment === undefined) return [];
  const unread = await workRecords(library).holds();
  const holds = (unread.waits[increment] ?? []).some((hold) => hold.claim === true) ? await workRecords(library).holds(new Date(), { claimed: await claimedByOthers(context, increment) }) : unread;
  return [
    ...(holds.waits[increment] ?? []).map((hold): Waiting => ({ increment, ...hold })),
    ...(holds.heldOn[increment] ?? []).map((question): Waiting => ({ increment, on: question, reason: "waiting on the owner's answer", forGood: false, onOwner: true })),
    ...(holds.waitsFor?.[increment] ?? []).filter((wait) => wait.holds).map(({ releaser, note, checkBack }): Waiting => ({
      increment, on: releaser === "owner" ? "the owner" : "an outside event", reason: note, forGood: false, waitsFor: releaser, ...(checkBack === undefined ? {} : { checkBack }),
    })),
  ];
}

async function claimedByOthers(context: ClaimContext, waiter: string): Promise<Set<string>> {
  const others = (await readClaims(context.log, context.project, context)).filter((claim) =>
    claim.holder === "live" && claim.session !== context.session && claim.increment !== waiter && claim.under !== waiter);
  const listed = await Promise.all(others.flatMap((claim) => (claim.increment === undefined ? [] : [claim.increment])).map(async (increment) =>
    ((await context.library.get(increment))?.fields as { capabilities?: string[] } | undefined)?.capabilities ?? []));
  return new Set([...others.flatMap((claim) => (claim.capability === undefined ? [] : [claim.capability])), ...listed.flat()]);
}

function underOf(standing: ReadonlyMap<string, Claim>, session: string, part: Part): { under?: string } {
  if (part.capability === undefined) return {};
  const under = [...standing.values()].filter((claim) => claim.session === session && claim.increment !== undefined).sort((a, b) => a.since.localeCompare(b.since)).at(-1)?.increment;
  return under === undefined ? {} : { under };
}

function branchFor(standing: ReadonlyMap<string, Claim>, branch: string | undefined, increment: string | undefined): string | undefined {
  if (branch === undefined || increment === undefined) return branch;
  return [...standing.values()].some((claim) => claim.increment !== undefined && claim.increment !== increment && claim.branch === branch) ? undefined : branch;
}

async function heldNow(log: ClaimReads & { now(): Promise<Date> }, context: ClaimContext): Promise<Map<string, Claim>> {
  return heldIn(log, (await log.now()).getTime(), context.quietMs ?? idleAfterMs(), context.restarted ?? thisRestart());
}

interface ClaimReads extends LogReads {
  beats(sessions: readonly string[]): Promise<Map<string, Beat>>;
}

export const COMMANDS_MS = LONGEST_COMMAND_MS + 60_000;

async function heldIn(reads: ClaimReads, now: number, quietMs: number, restarted: Restart | undefined): Promise<Map<string, Claim>> {
  const claimLines = await standingLines(reads);
  const holders = holdersOf(claimLines);
  if (holders.length === 0) return new Map();
  const [lines, beats] = await Promise.all([foldLines(reads, holders, new Date(now - COMMANDS_MS).toISOString()), reads.beats(holders)]);
  const fold = LogFold.fromBounded(lines, claimLines);
  return new Map(fold.claims({ now: new Date(now), quietMs, beats, ...(restarted === undefined ? {} : { restarted }) })
    .map((claim) => [claim.increment ?? claim.capability, claim]));
}

type Who = Pick<ClaimContext, "session" | "harness" | "source" | "folder">;

function who(context: Who) {
  return {
    session: context.session,
    ...(context.harness === undefined ? {} : { harness: context.harness }),
    source: context.source ?? ("tool" as const),
    ...(context.folder === undefined ? {} : { folder: context.folder }),
  };
}

interface Found {
  readonly part: Part;
  readonly status?: StoredIncrement["fields"]["status"];
}

export async function isClosed(library: Library, id: string): Promise<boolean> {
  return (await partNamed(library, id))?.status === "closed";
}

async function partNamed(library: Library, id: string): Promise<Found | undefined> {
  const record = await library.get(id);
  if (record?.type === "capability") return { part: { capability: id } };
  if (isIncrement(record)) return { part: { increment: id }, status: record.fields.status };
  return undefined;
}

export async function increments(library: Library): Promise<StoredIncrement[]> {
  return (await workRecords(library).arcViews()).flatMap((view) => view.increments);
}

export const claimsGuidance: readonly string[] = [
  [
  "Claim, and open the knowledge you need.",
  "- `claim` the increment you drive: that starts it. `claim` a capability before you touch it; `file_owners` names each file's capability and holder. If another session holds it, or it waits on other work, nobody queues: push unfinished work to a branch named on the increment, `release` all your claims, the increment's too, and pick other work. A session manager reads `stale_claims` for claimed increments whose holder went quiet.",
  "- `name_session` names your sessions-list row, in 40 characters or fewer, once you know your work; again when it shifts. `message_lane` steers lanes.",
  "- Only when the user asks for a separate workspace, call `make_workspace` before claiming: Claude Code gets a claimed worktree to enter. For Codex, call the desktop app’s create_worktree with the ref and name it returns, then `attach_workspace` with the folder, ref, name and your reason; attach a folder returned with a registration error rather than create another.",
  "- `open` the capability to see its shelf: the decisions that are its way into the project's knowledge, as spines. Start at the shelf, open what matches your task, and stop when you can act. `search_notes` finds the artifacts closest in meaning to a question.",
  ].join("\n"),
];
