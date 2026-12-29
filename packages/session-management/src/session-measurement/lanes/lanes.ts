import type { Library, Line } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import type { ActivityLog } from "../../activity/index.js";
import type { PlacedFile } from "../../activity/verb-context.js";
import { readingLines, transcriptOf, type ModelUsage } from "../context/index.js";
import { spendGrowth } from "../index.js";
import { dollarsOf } from "./prices.js";

export interface LaneWindow {
  readonly from: string;
  readonly to: string;
}

export interface LaneSources {
  prFiles?(pr: number): Promise<readonly string[] | undefined>;
  placeFiles?(paths: readonly string[]): Promise<readonly PlacedFile[]>;
  reviewRounds?(increments: readonly string[]): Promise<ReadonlyMap<string, number> | undefined>;
}

export interface Touched {
  readonly id: string;
  readonly title: string;
  readonly by: "list" | "files" | "both";
}

export interface Unattributed {
  tokens?: string;
  dollars?: string;
  rounds?: string;
  files?: string;
}

export interface Caveats {
  tokens?: string;
  dollars?: string;
}

export interface BackOff {
  readonly yieldingSession: string;
  readonly yieldingIncrement: string;
  readonly contested: { readonly kind: "capability" | "increment"; readonly id: string; readonly title: string };
  readonly holder: string;
  readonly tokens?: number;
  readonly dollars?: number;
  readonly unattributed: { readonly tokens?: string; readonly dollars?: string };
}

export interface Prediction {
  readonly kind: "listed" | "none-needed" | "unchecked";
  readonly reason?: string;
  readonly predicted: readonly string[];
  readonly claimed: readonly string[];
  readonly touched?: readonly string[];
  readonly storyOnlyFiles?: number;
  readonly unownedFiles?: number;
  readonly predictedClaimed: number;
  readonly touchedPredicted?: number;
  readonly touchedClaimed?: number;
  readonly foundMidWork: number;
  readonly held?: boolean;
}

export interface LaneRow {
  readonly increment: string;
  readonly title: string;
  readonly closed: string;
  readonly disposition: "landed" | "failed" | "withdrawn";
  readonly pr?: number;
  readonly sessions: readonly string[];
  readonly tokens?: number;
  readonly dollars?: number;
  readonly rounds?: number;
  readonly fixSessions: number;
  readonly reviewSessions?: number;
  readonly fixSessionsPerRed?: number | undefined;
  readonly fixSessionsPerPullRequest?: number | undefined;
  readonly queueReds: number;
  readonly stories: readonly Touched[];
  readonly capabilities: readonly Touched[];
  readonly backOffs?: readonly BackOff[];
  readonly prediction?: Prediction;
  readonly unattributed: Unattributed;
  readonly caveats: Caveats;
}

const PULL_HOLDER = /^pull-request-\d+$/;

interface Spend {
  tokens: number;
  bill?: Map<string, ModelUsage>;
}

function timeOf(line: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    const stamp = typeof parsed === "object" && parsed !== null ? (parsed as { timestamp?: unknown }).timestamp : undefined;
    const time = typeof stamp === "string" ? Date.parse(stamp) : NaN;
    return Number.isNaN(time) ? undefined : time;
  } catch {
    return undefined;
  }
}

async function sessionSpend(log: ActivityLog, project: string, session: string, claims: readonly (readonly [string, number])[]): Promise<Map<string, Spend> | undefined> {
  const parts = [...(await log.transcripts.cursors(project, session)).keys()];
  if (parts.length === 0) return undefined;
  const harness = transcriptOf(await readingLines(log, project, [session]), session)?.harness;
  const spends = new Map<string, Spend>(claims.map(([increment]) => [increment, { tokens: 0, bill: new Map() }]));
  const owner = (time: number | undefined, before: string): string => {
    if (time === undefined) return before;
    return claims.findLast(([, at]) => at <= time)?.[0] ?? claims[0]![0];
  };
  for (const part of parts) {
    const text = (await log.transcripts.text(project, session, part)) ?? "";
    const runs: { increment: string; lines: string[] }[] = [];
    let increment = claims[0]![0];
    for (const line of text.split("\n").filter((one) => one.includes('"usage"') || one.includes('"token_count"'))) {
      increment = claims.length === 1 ? increment : owner(timeOf(line), increment);
      const last = runs.at(-1);
      if (last?.increment === increment) last.lines.push(line);
      else runs.push({ increment, lines: [line] });
    }
    let billed = new Map<string, ModelUsage>();
    const growths = spendGrowth(harness, part, runs.map((run) => run.lines.join("\n")));
    let step = growths.next();
    for (let index = 0; !step.done; index += 1) {
      const spend = spends.get(runs[index]!.increment)!;
      spend.tokens += step.value.tokens;
      const bill = step.value.fold.bill();
      if (bill !== undefined) {
        for (const [model, usage] of bill) spend.bill?.set(model, add(spend.bill.get(model), minus(usage, billed.get(model))));
        billed = bill;
      }
      step = growths.next();
    }
    if (step.value.bill() === undefined) for (const spend of spends.values()) delete spend.bill;
  }
  return spends;
}

function minus(usage: ModelUsage, before: ModelUsage | undefined): ModelUsage {
  if (before === undefined) return usage;
  return { input: usage.input - before.input, cacheRead: usage.cacheRead - before.cacheRead, cacheWrite5m: usage.cacheWrite5m - before.cacheWrite5m, cacheWrite1h: usage.cacheWrite1h - before.cacheWrite1h, output: usage.output - before.output };
}

function add(sum: ModelUsage | undefined, usage: ModelUsage): ModelUsage {
  if (sum === undefined) return { ...usage };
  return { input: sum.input + usage.input, cacheRead: sum.cacheRead + usage.cacheRead, cacheWrite5m: sum.cacheWrite5m + usage.cacheWrite5m, cacheWrite1h: sum.cacheWrite1h + usage.cacheWrite1h, output: sum.output + usage.output };
}

function prNumber(pr: string | undefined): number | undefined {
  const match = /^#?(\d+)$/.exec(pr?.trim() ?? "");
  return match === null ? undefined : Number(match[1]);
}

function touched(list: ReadonlyMap<string, string>, files: ReadonlyMap<string, string>): Touched[] {
  const ids = new Set([...list.keys(), ...files.keys()]);
  return [...ids].map((id) => ({ id, title: list.get(id) ?? files.get(id)!, by: list.has(id) ? (files.has(id) ? "both" : "list") : "files" }));
}

type CapabilityOf = ReadonlyMap<string, { readonly title: string; readonly story: { readonly id: string; readonly title: string } }>;
type Closed = Awaited<ReturnType<typeof closedIn>>[number];

interface Shared {
  readonly sessionsOf: ReadonlyMap<string, ReadonlySet<string>>;
  readonly spends: ReadonlyMap<string, Map<string, Spend> | undefined>;
  readonly drove: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly rounds: ReadonlyMap<string, number> | undefined;
  readonly capabilityOf: CapabilityOf;
  readonly sources: LaneSources;
  readonly filesOf: ReadonlyMap<number, readonly string[] | undefined>;
  readonly placedOf: ReadonlyMap<string, PlacedFile>;
  readonly backOffs: ReadonlyMap<string, readonly BackOff[]>;
  readonly fixes: ReadonlyMap<string, number>;
  readonly reds: readonly Red[];
  readonly queued: readonly Line[];
  readonly claimsOf: ReadonlyMap<string, AgentClaims>;
  readonly histories: ReadonlyMap<string, History>;
}

type History = Awaited<ReturnType<Library["history"]>>;

interface AgentClaims {
  readonly capabilities: Set<string>;
  first?: { readonly session: string; readonly at: number };
}

interface PredictedFields {
  readonly capabilities?: readonly string[] | undefined;
  readonly noneNeeded?: string | undefined;
}

async function closedIn(library: Library, window: LaneWindow) {
  return (await workRecords(library).listIncrements()).filter((one) => {
    const day = one.fields.outcome?.date;
    return day !== undefined && day >= window.from && day <= window.to;
  });
}

function isAgentClaim(line: Line): line is Extract<Line, { kind: "claimed" }> {
  return line.kind === "claimed" && line.harness !== "watcher" && !PULL_HOLDER.test(line.session);
}

function claimsByIncrement(lines: readonly Line[]): Map<string, AgentClaims> {
  const claimsOf = new Map<string, AgentClaims>();
  for (const line of lines) {
    if (!isAgentClaim(line)) continue;
    const increment = line.increment ?? line.under;
    if (increment === undefined) continue;
    const claims = claimsOf.get(increment) ?? { capabilities: new Set<string>() };
    if (line.capability !== undefined) claims.capabilities.add(line.capability);
    const at = Date.parse(line.at);
    if (claims.first === undefined || at < claims.first.at) claims.first = { session: line.session, at };
    claimsOf.set(increment, claims);
  }
  return claimsOf;
}

function sessionsByIncrement(lines: readonly Line[]): Map<string, Set<string>> {
  const sessionsOf = new Map<string, Set<string>>();
  for (const line of lines) {
    if (!isAgentClaim(line)) continue;
    const increment = line.increment ?? line.under;
    if (increment === undefined) continue;
    const set = sessionsOf.get(increment) ?? new Set<string>();
    set.add(line.session);
    sessionsOf.set(increment, set);
  }
  return sessionsOf;
}

type Refusal = Extract<Line, { kind: "claim-refused" }>;
type Named = Extract<Line, { kind: "session-named" }>;
type Red = Extract<Line, { kind: "pr-red" }>;
type FixStarted = Extract<Line, { kind: "fix-started" }>;

function backedOffRefusals(refused: readonly Line[], endings: readonly Line[], landings: readonly Line[], handovers: readonly Line[], claimed: readonly Line[]): Refusal[] {
  const backed: Refusal[] = [];
  for (const line of refused) {
    if (line.kind !== "claim-refused") continue;
    const increment = line.increment ?? line.under;
    if (increment === undefined) continue;
    const ended = endings.some((one) => one.session === line.session && one.seq > line.seq && (one.kind === "session-ended" || (one.kind === "turn-ended" && one.exits === true) || (one.kind === "released" && one.increment === increment)));
    const neverClaimed = !claimed.some((one) => one.kind === "claimed" && one.session === line.session && (one.increment ?? one.under) === increment);
    const landed = landings.some((one) => one.kind === "closed" && one.session === line.session && one.increment === increment && one.disposition === "landed" && one.seq > line.seq);
    const handed = handovers.some((one) => one.kind === "claimed" && PULL_HOLDER.test(one.session) && one.takenOverFrom === line.session && (one.increment ?? one.under) === increment && one.seq > line.seq);
    if ((ended || neverClaimed) && !landed && !handed) backed.push(line);
  }
  return backed;
}

function includeBackOffClaims(drove: Map<string, Map<string, number>>, refused: readonly Refusal[]): void {
  for (const line of refused) {
    const increment = line.increment ?? line.under!;
    const claims = drove.get(line.session) ?? new Map<string, number>();
    if (!claims.has(increment)) claims.set(increment, Date.parse(line.at));
    drove.set(line.session, claims);
  }
}

function fixCount(increment: string, reds: readonly Red[], named: readonly Named[], started: readonly FixStarted[], backed: readonly Refusal[]): number {
  const all = reds.filter((line) => line.increment === increment);
  const mine = all.filter((line) => line.review !== true);
  const distinct = mine.filter((line, index) => line.fix === undefined || mine.findLastIndex((other) => other.fix === line.fix) === index);
  let backedFixes = 0;
  for (const red of distinct) {
    const next = all.find((line) => line.seq > red.seq)?.seq ?? Number.POSITIVE_INFINITY;
    const backedOff = (session: string, after: number) => backed.some((refusal) =>
      refusal.session === session && (refusal.increment ?? refusal.under) === increment && refusal.seq > after && refusal.seq < next);
    if (red.fix !== undefined) {
      if (started.some((one) => one.fix === red.fix && one.increment === increment && one.seq > red.seq && one.seq < next && backedOff(one.session, one.seq))) backedFixes += 1;
      continue;
    }
    const marker = new RegExp(`^Fix PR #${red.pr}, session \\d+$`);
    if (named.some((one) => marker.test(one.title) && one.seq > red.seq && one.seq < next && backedOff(one.session, one.seq))) backedFixes += 1;
  }
  return distinct.length - backedFixes;
}

function backOffOf(line: Refusal, spends: ReadonlyMap<string, Map<string, Spend> | undefined>, capabilityOf: CapabilityOf, increments: ReadonlyMap<string, string>): BackOff {
  const yieldingIncrement = line.increment ?? line.under!;
  const unattributed: Pick<Unattributed, "tokens" | "dollars"> = {};
  const spend = spends.get(line.session)?.get(yieldingIncrement);
  let tokens: number | undefined;
  let dollars: number | undefined;
  if (spend === undefined) {
    unattributed.tokens = unattributed.dollars = `session ${line.session} has no transcript stored in the log`;
  } else {
    tokens = spend.tokens;
    dollars = priceSpend([spend], unattributed);
  }
  const contested = line.capability === undefined
    ? { kind: "increment" as const, id: yieldingIncrement, title: increments.get(yieldingIncrement) ?? yieldingIncrement }
    : { kind: "capability" as const, id: line.capability, title: capabilityOf.get(line.capability)?.title.replace(/^\d+ · /, "") ?? line.capability };
  return {
    yieldingSession: line.session,
    yieldingIncrement,
    contested,
    holder: line.holder,
    ...(tokens === undefined ? {} : { tokens }),
    ...(dollars === undefined ? {} : { dollars }),
    unattributed,
  };
}

async function firstClaims(log: ActivityLog, project: string, allSessions: readonly string[]): Promise<Map<string, Map<string, number>>> {
  const drove = new Map<string, Map<string, number>>();
  if (allSessions.length === 0) return drove;
  for (const line of await log.lines(project, { kinds: ["claimed"], sessions: [...allSessions] })) {
    if (line.kind !== "claimed") continue;
    const increment = line.increment ?? line.under;
    if (increment === undefined) continue;
    const first = drove.get(line.session) ?? new Map<string, number>();
    const at = Date.parse(line.at);
    const seen = first.get(increment);
    if (seen === undefined || at < seen) first.set(increment, at);
    drove.set(line.session, first);
  }
  return drove;
}

async function spendsOf(log: ActivityLog, project: string, allSessions: readonly string[], drove: ReadonlyMap<string, ReadonlyMap<string, number>>): Promise<Map<string, Map<string, Spend> | undefined>> {
  const spends = new Map<string, Map<string, Spend> | undefined>();
  const queue = [...allSessions];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let session = queue.shift(); session !== undefined; session = queue.shift()) {
      const claims = [...drove.get(session)!].sort((a, b) => a[1] - b[1]);
      spends.set(session, await sessionSpend(log, project, session, claims));
    }
  }));
  return spends;
}

async function filesByPr(closed: readonly Closed[], sources: LaneSources): Promise<Map<number, readonly string[] | undefined>> {
  const filesOf = new Map<number, readonly string[] | undefined>();
  if (sources.prFiles === undefined) return filesOf;
  for (const pr of new Set(closed.map((one) => prNumber(one.fields.outcome!.pr)))) if (pr !== undefined) filesOf.set(pr, await sources.prFiles(pr));
  return filesOf;
}

async function placedFiles(filesOf: ReadonlyMap<number, readonly string[] | undefined>, sources: LaneSources): Promise<Map<string, PlacedFile>> {
  const allFiles = [...new Set([...filesOf.values()].flatMap((files) => files ?? []))];
  return new Map(sources.placeFiles === undefined || allFiles.length === 0 ? [] : (await sources.placeFiles(allFiles)).map((placed) => [placed.file, placed] as const));
}

function priceSpend(found: readonly Spend[], unattributed: Unattributed): number | undefined {
  if (found.some((spend) => spend.bill === undefined)) {
    unattributed.dollars = "a session's harness names no per-model split of its spend";
    return undefined;
  }
  const bill = new Map<string, ModelUsage>();
  for (const spend of found) for (const [model, usage] of spend.bill!) bill.set(model, add(bill.get(model), usage));
  const priced = dollarsOf(bill);
  if ("dollars" in priced) return priced.dollars;
  unattributed.dollars = `no list price for ${priced.unpriced.join(", ")}`;
  return undefined;
}

function spendNotes(read: readonly string[], unread: readonly string[], drove: ReadonlyMap<string, ReadonlyMap<string, number>>): string[] {
  return [
    ...read.filter((session) => drove.get(session)!.size > 1).map((session) => `session ${session} drove ${drove.get(session)!.size} increments; each request is counted toward the increment it had claimed most recently`),
    ...unread.map((session) => `a lower bound: session ${session} has no transcript stored in the log`),
  ];
}

function spentOn(increment: string, sessions: readonly string[], shared: Shared, unattributed: Unattributed, caveats: Caveats): { tokens: number | undefined; dollars: number | undefined } {
  const { spends, drove } = shared;
  const read = sessions.filter((session) => spends.get(session) !== undefined);
  const unread = sessions.filter((session) => spends.get(session) === undefined);
  if (sessions.length === 0) {
    unattributed.tokens = unattributed.dollars = "no agent session claimed it";
    return { tokens: undefined, dollars: undefined };
  }
  if (read.length === 0) {
    unattributed.tokens = unattributed.dollars = `session ${unread[0]} has no transcript stored in the log`;
    return { tokens: undefined, dollars: undefined };
  }
  const notes = spendNotes(read, unread, drove);
  if (notes.length > 0) caveats.tokens = notes.join("; ");
  const found = read.map((session) => spends.get(session)!.get(increment)!);
  const tokens = found.reduce((sum, spend) => sum + spend.tokens, 0);
  const dollars = priceSpend(found, unattributed);
  if (dollars !== undefined && caveats.tokens !== undefined) caveats.dollars = caveats.tokens;
  return { tokens, dollars };
}

function listedTouched(ids: readonly string[], capabilityOf: CapabilityOf): { capabilities: Map<string, string>; stories: Map<string, string> } {
  const capabilities = new Map<string, string>();
  const stories = new Map<string, string>();
  for (const id of ids) {
    const found = capabilityOf.get(id);
    if (found === undefined) continue;
    capabilities.set(id, found.title);
    stories.set(found.story.id, found.story.title);
  }
  return { capabilities, stories };
}

interface FilesTouched {
  readonly capabilities: Map<string, string>;
  readonly stories: Map<string, string>;
  storyOnly: number;
  unowned: number;
}

function filesTouched(pr: number | undefined, shared: Shared, unattributed: Unattributed): FilesTouched {
  const { sources, filesOf, placedOf, capabilityOf } = shared;
  const found: FilesTouched = { capabilities: new Map(), stories: new Map(), storyOnly: 0, unowned: 0 };
  const files = pr === undefined ? undefined : filesOf.get(pr);
  if (pr === undefined) unattributed.files = "its outcome names no pull request";
  else if (sources.prFiles === undefined || sources.placeFiles === undefined) unattributed.files = "no git history or map placement was handed in";
  else if (files === undefined) unattributed.files = `pull request #${pr}'s merge is not on the checkout's main line`;
  else {
    for (const file of files) {
      const placed = placedOf.get(file);
      if (placed?.story !== undefined) found.stories.set(placed.story.id, placed.story.title);
      if (placed?.capability !== undefined) found.capabilities.set(placed.capability, capabilityOf.get(placed.capability)?.title ?? placed.capability);
      else if (placed?.story !== undefined) found.storyOnly += 1;
      else found.unowned += 1;
    }
  }
  return found;
}

function predictedFields(history: History, first: AgentClaims["first"], fallback: PredictedFields): PredictedFields {
  const stood = first === undefined ? history : history.filter((entry) => Date.parse(entry.at) <= first.at && entry.actor !== `session:${first.session}`);
  return (stood.at(-1) ?? history[0])?.record.fields ?? fallback;
}

function predictionOf(fields: PredictedFields, claims: AgentClaims | undefined, filed: FilesTouched, attributed: boolean): Prediction {
  const predicted = [...(fields.capabilities ?? [])].sort();
  const claimed = [...(claims?.capabilities ?? [])].sort();
  const kind = predicted.length > 0 ? "listed" : fields.noneNeeded === undefined ? "unchecked" : "none-needed";
  const predictedClaimed = claimed.filter((id) => predicted.includes(id)).length;
  const base: Prediction = {
    kind, ...(kind === "none-needed" ? { reason: fields.noneNeeded! } : {}), predicted, claimed, predictedClaimed, foundMidWork: claimed.length - predictedClaimed,
  };
  if (!attributed) return base;
  const ids = [...filed.capabilities.keys()].sort();
  const touchedPredicted = ids.filter((id) => predicted.includes(id)).length;
  return {
    ...base, touched: ids, storyOnlyFiles: filed.storyOnly, unownedFiles: filed.unowned,
    touchedPredicted, touchedClaimed: ids.filter((id) => claimed.includes(id)).length,
    ...(kind === "unchecked" ? {} : { held: touchedPredicted === ids.length }),
  };
}

function rowOf(increment: Closed, shared: Shared): LaneRow {
  const outcome = increment.fields.outcome!;
  const pr = prNumber(outcome.pr);
  const sessions = [...(shared.sessionsOf.get(increment.id) ?? [])].sort();
  const unattributed: Unattributed = {};
  const caveats: Caveats = {};
  const { tokens, dollars } = spentOn(increment.id, sessions, shared, unattributed, caveats);
  const { rounds } = shared;
  const round = rounds?.get(increment.id) ?? (rounds === undefined ? undefined : 0);
  if (round === undefined) unattributed.rounds = "no part keeping a QA ledger is mounted here";
  const listed = listedTouched(increment.fields.capabilities ?? [], shared.capabilityOf);
  const filed = filesTouched(pr, shared, unattributed);
  const reds = shared.reds.filter((line) => line.increment === increment.id);
  const redCount = new Set(reds.map((line) => line.head === undefined ? `legacy:${line.seq}` : JSON.stringify([line.pr, line.head]))).size;
  const redPulls = new Set(reds.map((line) => line.pr)).size;
  const fixSessions = shared.fixes.get(increment.id) ?? 0;
  return {
    increment: increment.id,
    title: increment.fields.title,
    closed: outcome.date,
    disposition: outcome.disposition,
    ...(pr === undefined ? {} : { pr }),
    sessions,
    ...(tokens === undefined ? {} : { tokens }),
    ...(dollars === undefined ? {} : { dollars }),
    ...(round === undefined ? {} : { rounds: round }),
    fixSessions,
    reviewSessions: reds.filter((line) => line.review === true).length,
    ...(redCount === 0 ? {} : { fixSessionsPerRed: fixSessions / redCount }),
    ...(redPulls === 0 ? {} : { fixSessionsPerPullRequest: fixSessions / redPulls }),
    queueReds: shared.queued.filter((line) => line.kind === "queue-red" && line.increment === increment.id).length,
    stories: touched(listed.stories, filed.stories),
    capabilities: touched(listed.capabilities, filed.capabilities),
    backOffs: shared.backOffs.get(increment.id) ?? [],
    prediction: predictionOf(predictedFields(shared.histories.get(increment.id) ?? [], shared.claimsOf.get(increment.id)?.first, increment.fields), shared.claimsOf.get(increment.id), filed, unattributed.files === undefined),
    unattributed,
    caveats,
  };
}

export async function laneRows(context: { log: ActivityLog; library: Library; project: string }, window: LaneWindow, sources: LaneSources = {}): Promise<LaneRow[]> {
  const { log, library, project } = context;
  const closed = await closedIn(library, window);
  if (closed.length === 0) return [];
  const ids = closed.map((one) => one.id);
  const tree = await library.projectTree();
  const capabilityOf = new Map(tree.stories.flatMap((story) => story.capabilities.map((capability) => [capability.id, { title: capability.title, story }] as const)));

  const [own, under, reds, started, queued, refusedOwn, refusedUnder] = await Promise.all([
    log.lines(project, { kinds: ["claimed"], where: { increment: ids } }),
    log.lines(project, { kinds: ["claimed"], where: { under: ids } }),
    log.lines(project, { kinds: ["pr-red"], where: { increment: ids } }) as Promise<Red[]>,
    log.lines(project, { kinds: ["fix-started"], where: { increment: ids } }) as Promise<FixStarted[]>,
    log.lines(project, { kinds: ["queue-red"], where: { increment: ids } }),
    log.lines(project, { kinds: ["claim-refused"], where: { increment: ids } }),
    log.lines(project, { kinds: ["claim-refused"], where: { under: ids } }),
  ]);
  const refused = [...refusedOwn, ...refusedUnder].sort((a, b) => a.seq - b.seq);
  const yieldingSessions = [...new Set(refused.map((line) => line.session))];
  const [endings, landings, handovers] = await Promise.all([
    log.lines(project, { kinds: ["session-ended", "turn-ended", "released"], sessions: yieldingSessions }),
    log.lines(project, { kinds: ["closed"], sessions: yieldingSessions, where: { increment: ids } }),
    log.lines(project, { kinds: ["claimed"], where: { takenOverFrom: yieldingSessions } }),
  ]);
  const backed = backedOffRefusals(refused, endings, landings, handovers, [...own, ...under]);
  const claimsOf = claimsByIncrement([...own, ...under]);
  const histories = new Map(await Promise.all(ids.map(async (id) => [id, await library.history({ id })] as const)));
  const sessionsOf = sessionsByIncrement([...own, ...under]);
  for (const line of backed) sessionsOf.get(line.increment ?? line.under!)?.delete(line.session);
  const allSessions = [...new Set([...sessionsOf.values()].flatMap((set) => [...set]).concat(backed.map((line) => line.session)))];
  const [drove, named] = await Promise.all([
    firstClaims(log, project, allSessions),
    log.lines(project, { kinds: ["session-named"], sessions: allSessions }) as Promise<Named[]>,
  ]);
  includeBackOffClaims(drove, backed);
  const spends = await spendsOf(log, project, allSessions, drove);
  const fixes = new Map(ids.map((id) => [id, fixCount(id, reds, named, started, backed)]));
  const increments = new Map(closed.map((one) => [one.id, one.fields.title]));
  const backOffs = new Map(ids.map((id) => [id, backed.filter((line) => (line.increment ?? line.under) === id).map((line) => backOffOf(line, spends, capabilityOf, increments))]));
  const rounds = sources.reviewRounds === undefined ? undefined : await sources.reviewRounds(ids);
  const filesOf = await filesByPr(closed, sources);
  const placedOf = await placedFiles(filesOf, sources);
  const shared: Shared = { sessionsOf, spends, drove, rounds, capabilityOf, sources, filesOf, placedOf, backOffs, fixes, reds, queued, claimsOf, histories };
  return closed.map((increment) => rowOf(increment, shared)).sort((a, b) => a.closed.localeCompare(b.closed) || a.increment.localeCompare(b.increment));
}
