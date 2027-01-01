import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

import type { Library } from "@storytree/library";

import { checks as liveChecks } from "../checks/checks.js";
import { stillAsked } from "../graduation/graduation.js";
import { incrementOf, inTransaction, isDrill, sliceChange, sliceOf, unsliced, type ledgerDatabase } from "../ledger/ledger.js";
import { boundRefusal, countedRounds, earlierHits, fileApart, fixWaits, lastTaken, madeApart, mainsOwn, panelState, recordsSince, sinceLast, takenCount, toJudge, unansweredRefusal, unmetIn, unverifiedIn, type Mark, type Outside, type Unmet } from "./loop.js";
import { briefedContract, byTitle, crossedFields, crossedPluginFields, factoryRead, handedContracts, leftOutRules, linkedFields, listCapabilities, namedContracts, picturesFor, pluginCapabilities, plannedContracts, plannedFields, pluginContracts, writtenEntries, writtenRecords, type PendingChange } from "./review-contracts.js";
import { AGENTIC, driveStates, failedIn, passedIn, unread } from "./review-drives.js";
import { propertiesOf, redsOf } from "./review-reds.js";
import { ORDINARY, UNREACHABLE } from "./review-reach.js";
import { evidenceLinks, unkeptRuns } from "./review-evidence.js";
import { diffCrossesNoCapability, touchedCapabilities, touchedContracts } from "./review-touched.js";
import { diffFiles, diffPackages, handedHit, LIBRARY_PACKAGE, OUT_OF_KIND_CHECK, outsideCheckouts, PLAN_PACKAGE, READING_PACKAGE, rulesCheck, slicer, UNNAMED_DEFECT_CHECK } from "./review-returns.js";
import { carriedStore, checkoutOf, planChanges } from "./review-git.js";
import { briefText } from "./review-text.js";
import { keptWords, wordDrives, wordLines, wordsLive } from "./review-words.js";
import type { Base, Brief, BriefGuardrail, PlanEntry, PluginReader, ReadCheckout, TakenRow, WorktreeChange, Writer } from "./review-types.js";

export type Pool = Awaited<ReturnType<typeof ledgerDatabase>>;

const reported = new WeakMap<Brief, Brief>();

export function reportedOf(brief: Brief): Brief {
  return reported.get(brief) ?? brief;
}

export interface BriefSource {
  readonly pool: Pool;
  now(): Date;
  reviewsTaken(project: string, change: string): Promise<TakenRow[]>;
  unmet(library: Library, change: string): Promise<Unmet[]>;
}

type Change = Awaited<ReturnType<typeof readChange>>;
type Bound = Awaited<ReturnType<typeof boundOf>>;
type Listing = Awaited<ReturnType<typeof listContracts>>;
type Rest = Awaited<ReturnType<typeof listRest>>;
type Since = Awaited<ReturnType<typeof readSince>>;
type Asked = Awaited<ReturnType<typeof readAsked>>;

const BILLED = /Subscription-billed/;

const title = (record: Awaited<ReturnType<Library["get"]>>): string | undefined => (record?.fields as { title?: string } | undefined)?.title;

export async function issueBrief(source: BriefSource, library: Library, change: string, read: string | WorktreeChange, given: Base | undefined, plugins: PluginReader | undefined, also: readonly WorktreeChange[], writers: readonly Writer[], checkout: string | undefined): Promise<Brief> {
  const state = await readChange(library, change, read, given, plugins, also, writers, checkout);
  const bound = await boundOf(source, library, state);
  const listing = await listContracts(source, library, state, bound);
  const asked = await readAsked(library, state, listing);
  const checkouts = await readCheckouts(state);
  const digest = await nothingNew(source.pool, state, bound, listing, asked, checkouts);
  const rest = await listRest(library, state, bound, listing);
  const since = await readSince(source.pool, state, bound, listing, rest);
  return assemble(source.pool, library, state, bound, listing, rest, since, asked, digest, checkouts);
}

export async function sliceDigests(): Promise<(diff: string) => { code: string; test: string }> {
  const code = await slicer("code");
  const test = await slicer("test");
  const unmoved = (diff: string) => diff
    .split(/^(?=diff --git )/m)
    .map((file) => file.replace(/^Binary files /m.test(file) ? /^similarity index .*$/m : /^(?:similarity index|index) .*$/gm, "").replace(/^@@ .*$/gm, "@@"))
    .join("");
  const digest = (diff: string) => (diff === "" ? "" : createHash("sha256").update(unmoved(diff)).digest("hex"));
  return (diff) => ({ code: digest(code(diff)), test: digest(test(diff)) });
}

export function realCheckout(folder: string): string {
  const top = checkoutOf(folder);
  try {
    return realpathSync.native(top);
  } catch {
    return top;
  }
}

async function readCheckouts({ change, read, factory, halves }: Change): Promise<ReadCheckout[]> {
  if (typeof read === "string" || read.root === undefined) return [];
  const digests = await sliceDigests();
  const reads = [
    { folder: read.root, diff: read.diff, own: true as const },
    ...(factory?.brief?.diff === undefined ? [] : [{ folder: factory.brief.folder!, diff: factory.brief.diff }]),
    ...halves.filter(({ folder }) => folder !== ""),
  ].map((checkout) => ({ ...checkout, folder: realCheckout(checkout.folder) }));
  return reads
    .filter(({ folder }, at) => reads.findIndex((other) => other.folder === folder) === at)
    .map((checkout) => {
      const carried = carriedStore(checkout.folder, incrementOf(change));
      return { folder: checkout.folder, ...("own" in checkout ? { own: checkout.own } : {}), ...(carried === undefined ? {} : { carried }), ...digests(checkout.diff) };
    });
}

async function readChange(library: Library, change: string, read: string | WorktreeChange, given: Base | undefined, plugins: PluginReader | undefined, also: readonly WorktreeChange[], writers: readonly Writer[], checkout: string | undefined) {
  const diff = typeof read === "string" ? read : read.diff;
  const base = typeof read === "string" ? given : read.base;
  const slice = sliceOf(change);
  const id = incrementOf(change);
  const increment = await library.get(id);
  if (increment === null || increment.type !== "increment") throw new Error(`${id} is not an increment in project "${library.name}": a change is reviewed by its increment.`);
  const pendingChanges = (increment.fields as { pending?: PendingChange[] }).pending ?? [];
  const arcRules = ((await library.get((increment.fields as { arc: string }).arc))?.fields as { rules?: string } | undefined)?.rules;
  const incrementRules = (increment.fields as { rules?: string }).rules;
  const rules = { ...(arcRules === undefined ? {} : { arc: arcRules }), ...(incrementRules === undefined ? {} : { increment: incrementRules }), ...(await leftOutRules(library, (increment.fields as { leavesOut?: string[] }).leavesOut ?? [], slice)) };
  const listedFields = await linkedFields(library, increment.fields);
  const worktrees = [...(typeof read === "string" ? [] : [read]), ...also];
  const crossedReads = worktrees.flatMap((change) => (change.root === undefined ? [] : [{ root: change.root, files: diffFiles(change.diff) }]));
  const worktreeEdits = worktrees.flatMap(planChanges);
  const crossedOver = isDrill(change) && typeof read !== "string" && read.root !== undefined ? await crossedFields(library, listedFields, read.root, diffFiles(diff)) : await crossedPluginFields(library, listedFields, crossedReads, worktreeEdits);
  const halves = also.map((other) => ({ folder: other.root ?? "", diff: other.diff, ...(other.mark === undefined ? {} : { mark: other.mark }) }));
  const entries = await writtenEntries(library, writers);
  const records = writtenRecords(entries, id, pendingChanges);
  const under = async (fields: unknown) => {
    const pluginOf = await pluginCapabilities(library, fields);
    const factory = factoryRead([...new Set([...pluginOf.values()].map(({ plugin }) => plugin))].sort(), plugins, typeof read === "string" ? checkout : read.root, also.flatMap(({ root }) => (root === undefined ? [] : [root])));
    const planEdits = factory?.diff === undefined ? worktreeEdits : [...worktreeEdits, ...planChanges({ diff: factory.diff, root: factory.brief!.folder!, ...(factory.brief!.mark === undefined ? {} : { mark: factory.brief!.mark }) })];
    const changed = [...new Set([...diffPackages(diff), ...diffPackages(factory?.diff ?? ""), ...halves.flatMap((half) => diffPackages(half.diff)), ...(pendingChanges.length === 0 ? [] : [PLAN_PACKAGE]), ...(records.length === 0 ? [] : [LIBRARY_PACKAGE])])].sort();
    return { fields, pluginOf, factory, planEdits, changed };
  };
  const crossed = await under(crossedOver);
  const judged = slice !== undefined && !isDrill(change) && ((listedFields as { capabilities?: string[] }).capabilities ?? []).length > 0 && crossed.changed.length > 0;
  const promised = judged ? await plannedContracts(library, increment, entries) : new Map<string, string>();
  const widened = plannedFields(crossedOver, promised);
  const { fields, pluginOf, factory, planEdits, changed } = widened === crossedOver ? crossed : await under(widened);
  const named = await namedContracts(library, fields);
  const links = new Set((increment.fields as { links?: string[] }).links ?? []);
  const readings = changed.length > 0 ? [] : named.filter(({ contract, fields }) => links.has(contract.id) && (fields["proof"] as { by?: string } | undefined)?.by === AGENTIC).map(({ contract }) => contract.id).sort();
  const packages = readings.length === 0 ? changed : [READING_PACKAGE];
  if (packages.length === 0) throw new Error("The diff touches no file, the increment changes nothing in the plan, and its sessions wrote no library record: commit the change, then review it.");
  const project = library.name;
  return { change, read, also, diff, base, slice, id, increment, pendingChanges, rules, fields, pluginOf, factory, planEdits, halves, records, named, readings, packages, project, promised };
}

async function boundOf(source: BriefSource, library: Library, { change, read, also, diff, id, increment, factory, halves, project }: Change) {
  const { all, branch: branchAll, apart } = await takenCount(source.pool, project, change, typeof read === "string" ? undefined : read, also);
  const earlier = (await earlierHits(source.pool, project, change)).filter((hit) => !madeApart(change, apart, hit));
  const diffs = [diff, factory?.diff ?? "", ...halves.map((half) => half.diff)];
  const everyRow = await source.reviewsTaken(project, change);
  const on = wordsOn(id, increment);
  const rows = keptWords(everyRow.filter(({ iteration }) => !apart.includes(iteration)), new Set(wordDrives(on, on.body).map((drive) => drive.id)));
  const { failed } = driveStates(rows, change, true);
  const handedTo = await handedContracts(library, id, increment.fields);
  const standing = earlier.filter((hit) => (hit.answer === "unanswered" || (hit.answer === "rejected" && !hit.accepted)) && !handedHit(handedTo, hit));
  const unanswered = unansweredRefusal(change, standing, rows.at(-1)?.iteration);
  if (unanswered !== undefined) throw new Error(unanswered);
  const unmet = apart.includes(everyRow.at(-1)?.iteration ?? 0) ? [] : await source.unmet(library, change);
  const last = everyRow.at(-1);
  const own = last === undefined || apart.includes(last.iteration) ? undefined : last;
  const commits = commitsOf(typeof read === "string" ? undefined : read.mark, outsideCheckouts({ ...(factory?.brief === undefined ? {} : { factory: factory.brief }), also: halves }));
  const passed = own !== undefined && commits !== undefined && commits === commitsOf(own.brief.mark, outsideCheckouts(own.brief)) ? passedIn(own) : [];
  const unverified = own === undefined ? [] : unverifiedIn(own.taken, own.brief, new Set(passed.map(({ guardrail }) => guardrail)));
  const answered = failed.filter(({ guardrail }) => unread(rows, guardrail) !== undefined).map(({ guardrail }) => guardrail);
  const bounded = (after: number) => {
    const branch = branchAll.filter((iteration) => iteration > after);
    const rounds = countedRounds(change, rows.filter(({ iteration }) => branch.includes(iteration)).map((row) => ({
      iteration: row.iteration,
      hits: earlier.filter((hit) => hit.review === `${change}#${row.iteration}`),
      failed: failedIn(row),
      unmet: unmetIn(row.taken, row.brief.slice).length,
    })), diffs);
    return { branch, rounds, taken: branch.length };
  };
  let reset = rows.reduce<Brief["reset"]>((last, row) => row.brief.reset ?? last, undefined);
  let { branch, rounds, taken } = bounded(reset?.after ?? 0);
  const waits = await fixWaits(library, id, rows.at(-1)?.taken_at ?? undefined);
  const at = { change, arc: (increment.fields as { arc: string }).arc, branch: typeof read !== "string", standing, unmet, failed, answered, waitsOn: waits.waitsOn, diffs, ...panelState(rows) };
  let refused = boundRefusal({ ...at, taken, rounds });
  if (refused !== undefined && mainsOwn(at) && waits.landed !== undefined) {
    reset = { after: rows.at(-1)!.iteration, fix: waits.landed };
    ({ branch, rounds, taken } = bounded(reset.after));
    refused = boundRefusal({ ...at, taken, rounds });
  }
  const grant = refused === undefined ? undefined : rows.at(-1)?.granted ?? undefined;
  if (refused !== undefined && grant === undefined) throw new Error(refused);
  return { all, branchAll, apart, earlier, rows, failed, handedTo, standing, unmet, unverified, passed, rounds, reset, taken, grant };
}

function commitsOf(mark: Mark | undefined, outside: readonly Outside[]): string | undefined {
  const heads = [["", mark?.head], ...outside.map((checkout) => [checkout.folder, checkout.mark?.head]).sort()];
  return heads.some(([, head]) => head === undefined) ? undefined : JSON.stringify(heads);
}

function wordsOn(id: string, increment: Change["increment"]): { readonly id: string; readonly title: string; readonly body: string } {
  const { title, body } = increment.fields as { title: string; body: string };
  return { id, title, body };
}

async function wordsToDrive(source: BriefSource, { change, slice, id, increment, project }: Change) {
  if (slice === "test" || isDrill(change) || !wordsLive(source.now())) return [];
  const on = wordsOn(id, increment);
  const read = (await source.reviewsTaken(project, sliceChange(id, "plan"))).at(-1)?.brief.planned!.increment.body ?? "";
  if (JSON.stringify(wordLines(on.body)) !== JSON.stringify(wordLines(read))) throw new Error(`The lines under "His words to drive" in ${id} are not the ones its last taken plan review read: have the plan reviewed again (storytree quality brief ${id} --slice plan), then brief.`);
  return wordDrives(on, on.body);
}

async function listContracts(source: BriefSource, library: Library, state: Change, { handedTo }: Bound) {
  const { slice, read, diff, fields, pluginOf, factory, halves, pendingChanges, named, readings } = state;
  const words = await wordsToDrive(source, state);
  const cut = slice === undefined ? (text: string) => text : await slicer(slice);
  const ownFactory = factory?.brief === undefined ? undefined : { ...factory.brief, ...(factory.brief.diff === undefined ? {} : { diff: cut(factory.brief.diff) }) };
  const ownHalves = halves.map((half) => ({ ...half, diff: cut(half.diff) }));
  const capabilities = new Set((fields as { capabilities?: string[] }).capabilities ?? []);
  const pending = new Map(pendingChanges.map((change) => [change.record, change]));
  const listed = await listCapabilities(library, capabilities);
  const reads = [
    { diff, root: typeof read === "string" ? undefined : read.root },
    ...(factory?.diff === undefined ? [] : [{ diff: factory.diff, root: factory.brief!.folder }]),
    ...halves.map((half) => ({ diff: half.diff, root: half.folder })),
  ];
  const touched = readings.length > 0 ? undefined : await touchedCapabilities(library, reads, new Map(listed.map(({ id, story }) => [id, story.id])));
  const crossesNoCapability = capabilities.size === 0 && await diffCrossesNoCapability(library, reads);
  const reached = (id: string) => (touched === undefined ? ORDINARY : touched.get(id) ?? UNREACHABLE);
  const storyReached = (storyId: string) => Math.max(UNREACHABLE, ...listed.filter(({ story }) => story.id === storyId).map(({ id }) => reached(id)));
  const carriers = [...new Map(listed.flatMap(({ id, title, story }) => [[story.id, [story.title, storyReached(story.id)]], [id, [title, reached(id)]]] as const).filter(([id, [, level]]) => id !== "" && level > UNREACHABLE)).entries()];
  const guardrails: BriefGuardrail[] = (await Promise.all(carriers.map(async ([id, [carrierTitle, level]]) => {
    const change = pending.get(id);
    const fields = { ...((await library.get(id))?.fields ?? {}), ...(change !== undefined && "after" in change ? change.after : {}) } as { guardrails?: { check: string; trigger: string }[] };
    return (fields.guardrails ?? []).flatMap(({ check, trigger }, index) => (trigger === "change" && (level === ORDINARY || !BILLED.test(check)) ? [{ id: `${id}#${index + 1}`, on: { id, title: carrierTitle }, check, needs: picturesFor(check) }] : []));
  }))).flat();
  const marked = new Set(named.filter(({ fields }) => (fields["proof"] as { by?: string } | undefined)?.by === AGENTIC).map(({ contract }) => contract.id));
  const order = new Map(listed.map(({ id }, index) => [id, index]));
  const planned = pluginContracts(named, pluginOf, factory?.plans ?? new Map(), factory?.held);
  const briefed = [...named
    .filter(({ contract, change }) => !planned.covered.has(contract.fields.capability as string) && (change === undefined || !("retire" in change)))
    .map((entry) => ({
      ...briefedContract(entry),
      ...(pluginOf.has(entry.fields["capability"] as string) ? { plugin: pluginOf.get(entry.fields["capability"] as string)!.plugin } : {}),
    })), ...planned.contracts]
    .sort((a, b) => order.get(a.capability)! - order.get(b.capability)! || byTitle(a, b));
  const contracts = briefed.filter(({ id }) => !handedTo.has(id));
  return { cut, ownFactory, ownHalves, listed, guardrails, words, marked, reached, crossesNoCapability, planned, briefed, contracts };
}

async function readAsked(library: Library, { slice, diff, factory, halves, pendingChanges, records, readings, planEdits, promised }: Change, { cut, contracts, ownFactory, ownHalves }: Listing) {
  const empty = slice !== undefined && diffFiles(cut(diff)).length === 0 && diffFiles(ownFactory?.diff ?? "").length === 0 && ownHalves.every((half) => diffFiles(half.diff).length === 0)
    && (slice === "test" || (pendingChanges.length === 0 && records.length === 0 && readings.length === 0));
  const whole = [diff, factory?.diff ?? "", ...halves.map((half) => half.diff)];
  const diffs = slice === "code" ? whole : [cut(diff), ownFactory?.diff ?? "", ...ownHalves.map((half) => half.diff)];
  const touched = touchedContracts(diffs, contracts, (await library.projectTree()).stories, planEdits, promised);
  const answer = !empty && (slice === "test" || slice === "code") && ownFactory?.unread === undefined && (slice === "code" || ownFactory?.crossed === undefined)
    ? touched
    : undefined;
  return { empty, whole, touched, answer };
}

async function nothingNew(pool: Pool, { change, diff, slice, factory, halves, pendingChanges, records, project }: Change, { rows, standing, unmet, unverified, failed }: Bound, { cut, ownFactory, ownHalves, contracts, words }: Listing, { answer }: Asked, checkouts: readonly ReadCheckout[]): Promise<string | undefined> {
  const ids = [...contracts, ...words].map(({ id }) => id).sort();
  const digest = slice === undefined ? undefined : createHash("sha256").update(JSON.stringify(isDrill(change)
    ? [diff, factory?.diff ?? "", halves.map((half) => half.diff), slice === "code" ? [pendingChanges, records] : [], ids, answer?.toSorted()]
    : [cut(diff), ownFactory?.diff ?? "", ownHalves.map((half) => half.diff), slice === "code" ? [pendingChanges, records] : [], ids, answer?.toSorted()])).digest("hex");
  const latest = rows.at(-1);
  if (digest !== undefined && latest?.digest === digest && standing.length + unmet.length + failed.length + unverified.length === 0) {
    if (checkouts.length > 0) await pool.query("UPDATE quality_briefs SET brief = jsonb_set(jsonb_set(brief, '{checkouts}', $4::jsonb), '{confirmed}', to_jsonb(now())) WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, latest.iteration, JSON.stringify(checkouts)]);
    throw new Error(`The ${slice} slice of ${unsliced(change)} has nothing new to review: its change is as review ${latest.iteration}, the last taken, read it, and no finding stands in it.`);
  }
  return digest;
}

async function listRest(library: Library, { pendingChanges, named }: Change, { handedTo }: Bound, { listed, guardrails, words, marked, reached, planned, briefed, contracts }: Listing) {
  const capabilityTitle = new Map(listed.map(({ id, title }) => [id, title]));
  guardrails.push(...words, ...contracts.filter(({ id, title: check, capability }) => marked.has(id) && (reached(capability) === ORDINARY || (reached(capability) > UNREACHABLE && !BILLED.test(check)))).map(({ id, title: check, capability }) => ({ id, on: { id: capability, title: capabilityTitle.get(capability) ?? capability }, check, needs: picturesFor(check) })));
  const handed = briefed.flatMap(({ id, title }) => (handedTo.has(id) ? [{ id, title, to: handedTo.get(id)! }] : []));
  const retired = [...named
    .flatMap(({ contract, change }) => (!planned.covered.has(contract.fields.capability as string) && change !== undefined && "retire" in change ? [{ id: contract.id, title: contract.fields.title, reason: change.retire, capability: contract.fields.capability as string }] : [])), ...planned.retired]
    .sort(byTitle);
  const plan = await Promise.all(pendingChanges.map(async (change): Promise<PlanEntry> => {
    const head = { record: change.record, type: change.type, title: title(await library.get(change.record)) ?? change.record };
    return "retire" in change ? { ...head, retire: change.retire } : { ...head, after: change.after };
  }));
  return { handed, retired, plan };
}

async function readSince(pool: Pool, { change, read, diff, slice, project, records }: Change, { taken }: Bound, { cut, ownFactory, ownHalves }: Listing, { plan }: Rest) {
  const mark = typeof read === "string" ? undefined : read.mark;
  const last = mark === undefined || taken === 0 ? undefined : await lastTaken(pool, project, change);
  const outsideNow = outsideCheckouts({ ...(ownFactory === undefined ? {} : { factory: ownFactory }), also: ownHalves });
  const later = last === undefined ? undefined : sinceLast(last, read as WorktreeChange, diffFiles(diff), outsideCheckouts(last), outsideNow);
  const newer = later === undefined ? undefined : cut(later.diff);
  const written = last === undefined || later === undefined || slice === "test" ? [] : recordsSince(last, plan, records);
  const since = later === undefined || written.length === 0 ? later?.since : { ...later.since, records: written };
  const kills = await killedReds(pool, project, change);
  const own = typeof read === "string" || read.root === undefined || slice === "code" ? undefined : redsOf(newer ?? cut(diff), read.root, diff, kills);
  const outside = slice === "code" ? [] : outsideNow.flatMap(({ folder, diff }) => redsOf(diff, folder, diff, kills).map((red) => ({ folder, ...red })));
  const reds = own === undefined && outside.length === 0 ? undefined : [...(own ?? []), ...outside];
  const properties = [
    ...(typeof read === "string" || read.root === undefined || slice === "code" ? [] : propertiesOf(newer ?? cut(diff), read.root)),
    ...(slice === "code" ? [] : outsideNow.flatMap(({ folder, diff }) => propertiesOf(diff, folder).map((check) => ({ folder, ...check })))),
  ];
  return { mark, later, newer, since, reds, properties };
}

async function killedReds(pool: Pool, project: string, change: string): Promise<Map<string, string[]>> {
  const { rows } = await pool.query<{ test: string; red: boolean; failing: string[] }>(
    "SELECT DISTINCT ON (hit, test, file, what) test, red, failing FROM quality_kills WHERE project = $1 AND change = $2 ORDER BY hit, test, file, what, id DESC",
    [project, unsliced(change)],
  );
  const killed = new Map<string, string[]>();
  for (const { test: file, failing } of rows.filter(({ red }) => red)) {
    const named = failing.filter((entry) => entry.startsWith(`${file}:`)).map((entry) => entry.replace(/^\S+ /, ""));
    killed.set(file, [...(killed.get(file) ?? []), ...named]);
  }
  return killed;
}

async function assemble(pool: Pool, library: Library, { project, change, increment, read, diff, slice, base, rules, fields, packages, factory, halves, records, readings }: Change, { all, branchAll, apart, rounds, reset, grant, earlier, unverified, passed }: Bound, { cut, listed, contracts, ownFactory, ownHalves, guardrails, crossesNoCapability }: Listing, { handed, retired, plan }: Rest, { mark, later, newer, since, reds, properties }: Since, { empty, whole, touched, answer }: Asked, digest: string | undefined, checkouts: readonly ReadCheckout[]): Promise<Brief> {
  const coded = slice !== "test";
  const files = [...new Set(whole.flatMap(diffFiles))].sort();
  const { addedByPlan } = fields as { addedByPlan?: string[] };
  const { noneNeeded } = increment.fields as { noneNeeded?: string };
  const evidence = coded ? evidenceLinks(increment.fields) : [];
  const brief: Brief = {
    project, change, iteration: all + 1, diff: newer ?? cut(diff), ...(slice === undefined ? {} : { files }), ...(isDrill(change) ? { drill: true as const } : {}), ...(typeof read === "string" ? { given: true as const } : {}), ...(slice === undefined ? {} : { slice }), ...(base === undefined ? {} : { base }),
    ...(mark === undefined ? {} : { mark }), ...(since === undefined ? {} : { since }),
    ...(Object.keys(rules).length === 0 ? {} : { rules }),
    pass: "full", packages, capabilities: listed, contracts, touched, retired,
    ...(addedByPlan === undefined ? {} : { addedByPlan }),
    ...(crossesNoCapability ? { crossesNoCapability: true as const } : {}),
    ...(noneNeeded === undefined ? {} : { noneNeeded }),
    ...(empty ? { empty: true as const } : {}),
    ...(answer === undefined ? {} : { answer }),
    ...(handed.length === 0 ? {} : { handed }),
    ...(ownFactory === undefined ? {} : { factory: ownFactory }),
    ...(ownHalves.length === 0 ? {} : { also: ownHalves }),
    ...(plan.length === 0 || !coded ? {} : { plan }),
    ...(records.length === 0 || !coded ? {} : { records }),
    ...(readings.length === 0 || !coded ? {} : { readings }),
    ...(guardrails.length === 0 || !coded ? {} : { guardrails }),
    ...(reds === undefined ? {} : { reds }),
    ...(properties.length === 0 ? {} : { properties }),
    checks: [...stillAsked(await liveChecks(library))
      .filter(({ projects, slice: of }) => (projects === undefined || projects.includes(project)) && (slice === undefined ? of !== "plan" : of === slice))
      .map(({ id, title, question, graduated }) => ({ id, title, question, ...(graduated === undefined ? {} : { graduated }) })), ...(slice === undefined ? [] : [OUT_OF_KIND_CHECK, UNNAMED_DEFECT_CHECK]), ...rulesCheck(rules, slice)],
    ...(apart.length === 0 ? {} : { apart }),
    ...(branchAll.length === 0 ? {} : { rounds }),
    ...(reset === undefined ? {} : { reset }),
    ...(grant === undefined ? {} : { grant }),
    ...(unverified.length === 0 ? {} : { unverified }),
    ...(passed.length === 0 || !coded ? {} : { passed }),
    ...(evidence.length === 0 ? {} : { evidence }),
    earlier,
    judge: toJudge(earlier),
  };
  if (slice === "test") reported.set(brief, { ...brief, diff: later?.diff ?? diff, ...(factory === undefined ? {} : { factory: factory.brief }), ...(halves.length === 0 ? {} : { also: halves }) });
  const unkept = slice === "code" ? unkeptRuns(brief, typeof read === "string" ? undefined : read.root) : [];
  const issued = unkept.length === 0 ? brief : { ...brief, unkept };
  await saveBrief(pool, issued, digest, checkouts);
  return issued;
}

export async function saveBrief(pool: Pool, brief: Brief, digest?: string, checkouts: readonly ReadCheckout[] = []): Promise<void> {
  await inTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO quality_briefs (project, change, iteration, brief, drill, slice, size, digest) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (project, change, iteration) DO UPDATE SET brief = EXCLUDED.brief, at = now(), size = EXCLUDED.size, digest = EXCLUDED.digest`,
      [brief.project, brief.change, brief.iteration, JSON.stringify(checkouts.length === 0 ? brief : { ...brief, checkouts }), isDrill(brief.change), brief.slice ?? "whole", briefText(brief).length, digest ?? null],
    );
    await fileApart(client, brief.project, brief.change, brief.apart ?? []);
  });
}
