import { isDeepStrictEqual } from "node:util";

import type { Library } from "@storytree/library";

import type { Slice } from "../checks/checks.js";
import { HIT_COLUMNS, hitRow, type HitRecord } from "../ledger/hit-rows.js";
import { apartChange, incrementOf, inTransaction, isDrill, sliceChange, sliceLabel, sliceOf, unsliced, type HitRow, type ledgerDatabase } from "../ledger/ledger.js";
import type { PlanEntry, RecordEntry, SinceRecord } from "./review-types.js";
import type { Brief, Failed, Inconclusive, OnMain, ReviewReturn, WorktreeChange } from "./review.js";

export const REVIEW_LIMIT = 3;

export const PANEL_SIZE = 3;

export type PanelGround =
  | { readonly kind: "main-gap"; readonly contract: string; readonly gap: string; readonly test: string }
  | { readonly kind: "own-gap"; readonly contract: string; readonly fix: string; readonly test: string };

export interface PanelMember {
  readonly role: string;
  readonly verdict: "grant" | "escalate";
  readonly reason: string;
  readonly ground?: PanelGround;
}

export interface PanelVerdict {
  readonly verdict: "grant" | "escalate";
  readonly after: number;
  readonly findings: readonly string[];
  readonly members: readonly PanelMember[];
}

export interface OwnerGrant {
  readonly question: string;
  readonly answer: string;
  readonly after: number;
}

export type Grant = OwnerGrant | { readonly panel: PanelVerdict; readonly after: number };

export interface PanelRow {
  readonly granted?: Grant | null;
  readonly panel?: PanelVerdict | null;
}

export interface Found {
  readonly project: string;
  readonly change: string;
  readonly standing: readonly HitRow[];
  readonly unmet: readonly Unmet[];
  readonly failed: readonly Failed[];
}

export async function foundOn(reviews: { standing(project: string, change: string): Promise<HitRow[]>; unmet(library: Library, change: string): Promise<Unmet[]>; failed(project: string, change: string): Promise<Failed[]> }, library: Library, change: string): Promise<Found> {
  return { project: library.name, change, standing: await reviews.standing(library.name, change), unmet: await reviews.unmet(library, change), failed: await reviews.failed(library.name, change) };
}

export interface Panels {
  panel(library: Library, change: string, members: readonly PanelMember[]): Promise<PanelVerdict>;
  panels(project: string, change: string): Promise<PanelVerdict[]>;
  panelBrief(library: Library, change: string): Promise<PanelBrief>;
}

export interface PanelBrief {
  readonly change: string;
  readonly after: number;
  readonly standing: readonly HitRow[];
  readonly unmet: readonly Unmet[];
  readonly failed: readonly Failed[];
  readonly contracts: readonly { readonly id: string; readonly title: string }[];
  readonly diff: string;
}

export interface Mark {
  readonly head: string;
  readonly from: string;
}

export interface Moved {
  readonly folder: string;
  readonly from?: string;
  readonly to: string;
}

export interface Unmet {
  readonly contract: string;
  readonly why: string;
  readonly slice?: Slice;
}

export interface Unverified {
  readonly check: string;
  readonly title: string;
  readonly why: string;
  readonly slice?: Slice;
}

export interface Outside {
  readonly folder: string;
  readonly diff: string;
  readonly mark?: Mark;
}

type Pool = Awaited<ReturnType<typeof ledgerDatabase>>;

export type Git = (...args: string[]) => string;

const STANDING = "(answer IS NULL OR (answer = 'rejected' AND NOT accepted))";

async function hits(pool: Pool, project: string, change: string, where: string): Promise<HitRow[]> {
  const { rows } = await pool.query<HitRecord>(`SELECT ${HIT_COLUMNS} FROM quality_hits WHERE project = $1 AND change IN ($2, $3) AND ${where} ORDER BY id`, [project, change, apartChange(change)]);
  return rows.map(hitRow);
}

export function standingHits(pool: Pool, project: string, change: string): Promise<HitRow[]> {
  return hits(pool, project, change, STANDING);
}

export function earlierHits(pool: Pool, project: string, change: string): Promise<HitRow[]> {
  return hits(pool, project, change, "TRUE");
}

export function toJudge(earlier: readonly HitRow[]): number[] {
  return earlier.filter((hit) => hit.answer === "rejected" && !hit.accepted).map((hit) => hit.id);
}

export function freshHits(earlier: readonly HitRow[], rejections: ReviewReturn["rejections"], same: (check: string, earlier: string | undefined, found: string | undefined) => boolean) {
  const nowAccepted = new Set((rejections ?? []).filter(({ accepted }) => accepted).map(({ hit }) => hit));
  const settled = earlier.filter((hit) => hit.answer === "rejected" && (hit.accepted || nowAccepted.has(hit.id)));
  return (check: string) => (hit: { file: string; found?: string }) => settled.find((one) => one.check === check && one.file === hit.file && same(check, one.found, hit.found));
}

interface Place {
  readonly file: string;
  readonly line: number;
  readonly found?: string;
  readonly part?: string;
  graduatedPart?: string | undefined;
}

export async function keptHits(pool: Pool, project: string, change: string): Promise<HitRow[]> {
  const whole = unsliced(change);
  const kept: HitRow[] = [];
  for (const one of [whole, sliceChange(whole, "code"), sliceChange(whole, "test"), sliceChange(whole, "plan")]) {
    const apart = await apartOf(pool, project, one);
    kept.push(...(await earlierHits(pool, project, one)).filter((hit) => !madeApart(one, apart, hit)));
  }
  return kept;
}

export function foldedInto(kept: readonly HitRow[], same: (check: string, earlier: Place, hit: Place) => boolean) {
  const open: { check: string; foundBy: string; id?: number; file: string; line: number; found?: string; written?: Place }[] = kept.filter((hit) => hit.answer !== "fixed");
  return (check: string, foundBy: string, hit: Place): { folded: boolean; into?: number; of?: Place; mark?: GraduatedMark } => {
    const one = open.find((earlier) => earlier.check === check && earlier.foundBy === foundBy && same(check, earlier, hit))
      ?? (foundBy === "graduated" ? open.find((earlier) => earlier.check === check && earlier.foundBy === "reviewer" && earlier.file === hit.file && earlier.line === hit.line) : undefined);
    if (one === undefined) {
      open.push({ check, foundBy, file: hit.file, line: hit.line, written: hit, ...(hit.found === undefined ? {} : { found: hit.found }) });
      return { folded: false };
    }
    const across = one.foundBy !== foundBy;
    if (across && one.written !== undefined) one.written.graduatedPart ??= hit.part;
    return {
      folded: true,
      ...(one.id === undefined ? { of: one.written! } : { into: one.id }),
      ...(across && one.id !== undefined && hit.part !== undefined ? { mark: { id: one.id, part: hit.part } } : {}),
    };
  };
}

export interface GraduatedMark {
  readonly id: number;
  readonly part: string;
}

export async function markGraduated(client: { query(text: string, values: unknown[]): Promise<unknown> }, project: string, marks: readonly GraduatedMark[]): Promise<void> {
  for (const { id, part } of marks) {
    await client.query("UPDATE quality_hits SET graduated_part = COALESCE(graduated_part, $3) WHERE project = $1 AND id = $2", [project, id, part]);
  }
}

export async function acceptRejections(client: { query(text: string, values: unknown[]): Promise<unknown> }, project: string, rejections: ReviewReturn["rejections"]): Promise<void> {
  for (const { hit, why } of (rejections ?? []).filter(({ accepted }) => accepted)) {
    await client.query("UPDATE quality_hits SET accepted = true, accepted_why = $3 WHERE project = $1 AND id = $2", [project, hit, why?.trim() ?? null]);
  }
}

export async function latestReturn(pool: Pool, project: string, change: string, apart: readonly number[] = []): Promise<ReviewReturn | undefined> {
  const { rows } = await pool.query<{ iteration: number; taken: ReviewReturn }>(
    "SELECT iteration, taken FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration DESC LIMIT 1",
    [project, change],
  );
  return rows[0] === undefined || apart.includes(rows[0].iteration) ? undefined : rows[0].taken;
}

export function unmetIn(review: ReviewReturn, slice?: Slice): Unmet[] {
  if (slice === "test") return [];
  return (review.contracts ?? []).filter(({ met }) => !met).map(({ contract, why }) => ({ contract, why: why ?? "", ...(slice === undefined ? {} : { slice }) }));
}

export function unverifiedIn(review: ReviewReturn, brief: Pick<Brief, "checks" | "slice">, passed: ReadonlySet<string> = new Set()): Unverified[] {
  const titles = new Map(brief.checks.map(({ id, title }) => [id, title]));
  return review.checks.flatMap(({ check, unverified, drives }) => (unverified === undefined || drives?.every((drive) => passed.has(drive)) ? [] : [{ check, title: titles.get(check) ?? check, why: unverified, ...(brief.slice === undefined ? {} : { slice: brief.slice }) }]));
}

export function stillNamed(found: readonly Unmet[], named: ReadonlySet<string>, plugins: ReadonlySet<string>): Unmet[] {
  return found.filter(({ contract }) => named.has(contract) || plugins.has(contract.split(":")[0]!));
}

export async function takenCount(pool: Pool, project: string, change: string, read: WorktreeChange | undefined, also: readonly WorktreeChange[] = []): Promise<{ all: number; taken: number; branch: number[]; apart: number[] }> {
  const { rows } = await pool.query<{ iteration: number; mark: Mark | null }>("SELECT iteration, brief->'mark' AS mark FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration", [project, change]);
  const branch = rows.filter(({ mark }) => read === undefined || mark === null || !read.foreign(mark)).map(({ iteration }) => iteration);
  const heldOutside = (mark: Mark | null) => mark !== null && also.some((other) => other.mark !== undefined && !other.foreign(mark));
  return { all: rows.length, taken: branch.length, branch, apart: rows.filter(({ iteration, mark }) => !branch.includes(iteration) && !heldOutside(mark)).map(({ iteration }) => iteration) };
}

export async function apartOf(pool: Pool, project: string, change: string): Promise<number[]> {
  const { rows } = await pool.query<{ apart: number[] | null }>("SELECT brief->'apart' AS apart FROM quality_briefs WHERE project = $1 AND change = $2 ORDER BY iteration DESC LIMIT 1", [project, change]);
  return rows[0]?.apart ?? [];
}

export function madeApart(change: string, apart: readonly number[], hit: { readonly review: string }): boolean {
  return apart.some((iteration) => hit.review === `${change}#${iteration}`);
}

export async function fileApart(client: { query(text: string, values: unknown[]): Promise<unknown> }, project: string, change: string, apart: readonly number[]): Promise<void> {
  await client.query(
    `UPDATE quality_hits SET change = CASE WHEN change = $2 THEN $3 ELSE $2 END
      WHERE project = $1 AND ((change = $2 AND review = ANY($4::text[])) OR (change = $3 AND NOT review = ANY($4::text[])))`,
    [project, change, apartChange(change), apart.map((iteration) => `${change}#${iteration}`)],
  );
}

export interface Round {
  readonly iteration: number;
  readonly hits: readonly { readonly file: string; readonly line: number }[];
  readonly failed: readonly (readonly string[])[];
  readonly unmet: number;
}

export interface Rounds {
  readonly counted: readonly number[];
  readonly outside: readonly number[];
}

export function elsewhere(change: string, pictures: readonly string[]): boolean {
  return pictures.length > 0 && pictures.every((picture) => {
    const named: string[] = picture.match(/increment_[0-9a-f]{12}/g) ?? [];
    return named.length > 0 && !named.includes(incrementOf(change));
  });
}

export function countedRounds(change: string, rounds: readonly Round[], diffs: readonly string[]): Rounds {
  const changed = changedLines(diffs.join("\n"));
  const lost = ({ hits, failed, unmet }: Round) => hits.length + failed.length > 0 && unmet === 0 && !hits.some((hit) => inChange(changed, hit)) && failed.every((pictures) => elsewhere(change, pictures));
  return { counted: rounds.filter((round) => !lost(round)).map(({ iteration }) => iteration), outside: rounds.filter(lost).map(({ iteration }) => iteration) };
}

export function roundsText({ counted, outside }: Rounds): string {
  return `Reviews counted toward the three: ${counted.length === 0 ? "none" : counted.join(", ")}${outside.length === 0 ? "" : `; not counted, every finding outside the change: ${outside.join(", ")}`}.`;
}

export async function lastTaken(pool: Pool, project: string, change: string): Promise<Brief | undefined> {
  const { rows } = await pool.query<{ brief: Brief }>(
    "SELECT brief FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration DESC LIMIT 1",
    [project, change],
  );
  return rows[0]?.brief;
}

export function boundRefusal(at: { change: string; arc: string; branch: boolean; taken: number; rounds: Rounds; standing: readonly HitRow[]; unmet: readonly Unmet[]; failed: readonly Failed[]; answered?: readonly string[]; waitsOn?: readonly string[]; diffs: readonly string[]; panel?: PanelVerdict; panelGranted?: boolean }): string | undefined {
  const { change, arc, taken, rounds, standing, unmet, failed } = at;
  const count = standing.length + unmet.length + failed.length;
  const answered = new Set(at.answered ?? []);
  if (count > 0 && standing.length + unmet.length === 0 && failed.every(({ guardrail }) => answered.has(guardrail)) && rounds.counted.length <= REVIEW_LIMIT) return undefined;
  const changed = changedLines(at.diffs.join("\n"));
  const planned = sliceOf(change) === "plan";
  const inside = planned ? count : standing.filter((hit) => inChange(changed, hit)).length + unmet.length + failed.filter((drive) => drive.elsewhere !== true).length;
  const counted = rounds.counted.length;
  if (!(counted >= REVIEW_LIMIT && count > 0 && (taken > REVIEW_LIMIT || inside > 0))) return undefined;
  const plural = (list: readonly number[]) => (list.length === 1 ? `review ${list[0]}` : `reviews ${list.join(", ")}`);
  const slice = sliceOf(change);
  const held = unsliced(change);
  return [
    `${counted} reviews of ${slice === undefined ? change : `the ${slice} slice of ${held}`}${at.branch ? "'s branch" : ""} have run and ${count} finding${count === 1 ? "" : "s"} still stand${count === 1 ? "s" : ""}, so no further review runs (ADR-1120 D1): ${plural(rounds.counted)} counted${rounds.outside.length === 0 ? "" : `; ${plural(rounds.outside)} did not, every finding outside the change`}.`,
    ...standing.map((hit) => `  hit ${hit.id}  ${hit.check}  ${hit.file}:${hit.line}  ${hit.answer === "rejected" ? `rejected: ${hit.reason}` : "unanswered"}`),
    ...unmet.map(({ contract, why }) => `  contract ${contract} not met: ${why}`),
    ...failed.map(({ guardrail, why }) => `  guardrail ${guardrail} failed: ${why}`),
    mainsOwn(at)
      ? `Each finding standing is a defect origin/main has too, so raise no owner question (ADR-1325 D1): ${(at.waitsOn ?? []).length === 0 ? "" : `${held} waits on ${at.waitsOn!.join(", ")}; if that is not the fix, `}name the increment that fixes it, or park one on the arc that owns the defect, set ${held} waiting on it (arc increment wait ${held} --on <fix>) and release the claims. Once the fix lands the review bound resets (ADR-1325 D2): re-drive on top of it and review again.`
      : unmet.length > 1 || at.panelGranted === true || at.panel?.verdict === "escalate"
        ? [
          ...(at.panel?.verdict === "escalate" ? [`The review panel escalated after review ${at.panel.after} (ADR-1423 D1); carry its verdict and reasons in the question: ${at.panel.members.map(({ role, verdict, reason }) => `${role}, ${verdict}: ${reason}`).join("; ")}.`] : []),
          `Raise an open question on arc ${arc} holding ${held}, in ADR-0944 D4's order: land what is green, push the rest and name its branch in the residue, raise the question, release the claims.${slice === undefined ? "" : ` The owner's grant of one more review is given its slice: quality grant ${held} <question> --slice ${slice}.`}`,
        ].join("\n")
        : `Convene the review panel before the owner is asked (ADR-1423 D1): read its brief with quality panel ${held}${slice === undefined ? "" : ` --slice ${slice}`}, have ${PANEL_SIZE} or more fresh-context agents each judge it, grant or escalate with a reason, and record their verdict with the same command and --members '<JSON array of {role, verdict, reason, ground?}>'. A unanimous grant lets one more review run; any other verdict goes to the owner, as an open question on arc ${arc} holding ${held}.${unmet.length === 0 ? "" : " Over the contract not met the panel may grant only when every member states a ground, that its gap was already origin/main's (ADR-1643 D1) or that the change's own code left it unmet (ADR-1660 D1), and in either that the change now fixes it with a test that failed before the fix."}`,
  ].join("\n");
}

export function mainsOwn(at: { standing: readonly unknown[]; unmet: readonly unknown[]; failed: readonly Failed[]; answered?: readonly string[] }): boolean {
  const answered = new Set(at.answered ?? []);
  return at.failed.length > 0 && at.standing.length + at.unmet.length === 0 && at.failed.every(({ guardrail }) => answered.has(guardrail));
}

export function unansweredRefusal(change: string, standing: readonly HitRow[], iteration: number | undefined): string | undefined {
  const slice = sliceOf(change);
  if (slice === undefined || isDrill(change) || iteration === undefined) return undefined;
  const unanswered = standing.filter((hit) => hit.answer === "unanswered" && hit.review === `${change}#${iteration}`);
  if (unanswered.length === 0) return undefined;
  const held = unsliced(change);
  return [
    `The ${slice} slice of ${held} is not briefed again while ${unanswered.length === 1 ? "a hit" : `${unanswered.length} hits`} its last review taken made ${unanswered.length === 1 ? "has" : "have"} no recorded answer:`,
    ...unanswered.map((hit) => `  hit ${hit.id}  ${hit.check}  ${hit.file}:${hit.line}  unanswered`),
    `Record each answer first: storytree quality answer <hit> fixed|rejected --reason … --increment ${held}`,
  ].join("\n");
}

export async function heldWhenSettled(library: Pick<Library, "history">, increment: string, question: string): Promise<boolean> {
  const settled = (await library.history({ id: question })).find(({ record }) => (record.fields as { lifecycle?: string }).lifecycle === "settled");
  if (settled === undefined) return false;
  const [then] = await library.history({ id: increment, upTo: settled.seq - 1, newest: 1 });
  return (then?.record.fields as { heldOn?: string[] } | undefined)?.heldOn?.includes(question) === true;
}

export async function fixWaits(library: Pick<Library, "get" | "history">, change: string, since: Date | undefined): Promise<{ waitsOn: string[]; landed?: string }> {
  const waitsOn = incrementWaits((await library.get(change))?.fields ?? {});
  if (since === undefined) return { waitsOn };
  const fix = (await landedWaits(library, change)).find(({ at }) => at > since);
  return fix === undefined ? { waitsOn } : { waitsOn, landed: fix.id };
}

function incrementWaits(fields: unknown): string[] {
  return ((fields as { waits?: { on: string }[] }).waits ?? []).map(({ on }) => on).filter((on) => on.startsWith("increment_"));
}

export async function landedWaits(library: Pick<Library, "history">, change: string): Promise<{ id: string; at: Date }[]> {
  const waited = new Set((await library.history({ id: change, fields: ["waits"] })).flatMap(({ record }) => incrementWaits(record.fields)));
  const landed: { id: string; at: Date }[] = [];
  for (const id of waited) {
    const closed = (await library.history({ id, fields: ["outcome"] })).find(({ record }) => (record.fields as { outcome?: { disposition?: string } }).outcome?.disposition === "landed");
    if (closed !== undefined) landed.push({ id, at: new Date(closed.at) });
  }
  return landed;
}

export function changedLines(diff: string): Map<string, Set<number> | undefined> {
  const files = new Map<string, Set<number> | undefined>();
  let file: string | undefined;
  let line = 0;
  for (const text of diff.split("\n")) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/.exec(text);
    if (header !== null) {
      files.set(file = header[2]!, undefined);
      continue;
    }
    if (file === undefined) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
      if (files.get(file) === undefined) files.set(file, new Set());
      continue;
    }
    const lines = files.get(file);
    if (lines === undefined) continue;
    if (text.startsWith("+")) lines.add(line++);
    else if (text.startsWith("-")) lines.add(line);
    else if (text.startsWith(" ")) line += 1;
  }
  return files;
}

export function inChange(changed: Map<string, Set<number> | undefined>, hit: { file: string; line: number }): boolean {
  if (!changed.has(hit.file)) return false;
  const lines = changed.get(hit.file);
  return lines === undefined || hit.line <= 0 || lines.has(hit.line);
}

export function sinceLast(last: Brief | undefined, read: WorktreeChange, diffFiles: readonly string[], before: readonly Outside[], now: readonly Outside[]): { diff: string; since: NonNullable<Brief["since"]> } | undefined {
  if (last?.mark === undefined || read.mark === undefined || last.mark.from !== read.mark.from) return undefined;
  const newer = read.since(last.mark);
  if (newer === undefined) return undefined;
  const moved = movedOutside(before, now);
  return { diff: newer, since: { review: last.iteration, head: last.mark.head, ...(moved.length === 0 ? {} : { moved }), files: [...diffFiles] } };
}

export function recordsSince(last: Brief, plan: readonly PlanEntry[], records: readonly RecordEntry[]): SinceRecord[] {
  const before = new Map<string, PlanEntry | RecordEntry>([...(last.plan ?? []), ...(last.records ?? [])].map((entry) => [entry.record, entry]));
  const written = [...plan, ...records].flatMap((entry): SinceRecord[] => {
    const earlier = before.get(entry.record);
    if (isDeepStrictEqual(JSON.parse(JSON.stringify(entry)), earlier)) return [];
    const action = "retire" in entry ? "retired" : !("action" in entry) ? "pending" : entry.action === "created" && earlier !== undefined ? "updated" : entry.action;
    return [{ record: entry.record, title: entry.title, action }];
  });
  const pending = new Set(plan.map(({ record }) => record));
  const withdrawn = (last.plan ?? []).filter(({ record }) => !pending.has(record));
  return [...written, ...withdrawn.map(({ record, title }): SinceRecord => ({ record, title, action: "withdrawn" }))];
}

function movedOutside(before: readonly Outside[], now: readonly Outside[]): Moved[] {
  const read = new Map(before.map((checkout) => [checkout.folder, checkout]));
  return now.flatMap(({ folder, diff, mark }) => {
    if (mark === undefined) return [];
    const earlier = read.get(folder);
    if (earlier?.mark?.head === mark.head && earlier.diff === diff) return [];
    return [{ folder, ...(earlier?.mark === undefined ? {} : { from: earlier.mark.head }), to: mark.head }];
  });
}

export function diffSince(git: Git, earlier: Mark, diffFrom: (commit: string) => string): string | undefined {
  try {
    git("merge-base", "--is-ancestor", earlier.head, "HEAD");
  } catch {
    return undefined;
  }
  return diffFrom(earlier.head);
}

export function foreignTo(git: Git, mark: Mark | undefined, earlier: Mark): boolean {
  if (mark === undefined || earlier.head === mark.from) return false;
  try {
    git("cat-file", "-e", `${earlier.head}^{commit}`);
  } catch {
    return true;
  }
  try {
    git("merge-base", "--is-ancestor", earlier.head, mark.from);
    return true;
  } catch {
  }
  try {
    git("merge-base", "--is-ancestor", earlier.head, mark.head);
    return false;
  } catch {
    return true;
  }
}

export function grantText(change: string, grant: OwnerGrant): string {
  const slice = sliceOf(change);
  return `Recorded the owner's grant of one more review of ${slice === undefined ? change : `the ${slice} slice of ${unsliced(change)}`} after review ${grant.after}: ${grant.question}, answered "${grant.answer}". The next brief runs once past the bound (ADR-1327); with a finding standing after it, the brief after is refused again.`;
}

export function panelState(rows: readonly PanelRow[]): { panel?: PanelVerdict; panelGranted: boolean } {
  const panel = rows.at(-1)?.panel ?? undefined;
  return { ...(panel === undefined ? {} : { panel }), panelGranted: rows.some(({ granted }) => granted != null && "panel" in granted) };
}

function groundsGrant(ground: unknown, contract: string): boolean {
  const given = (ground ?? {}) as Partial<Record<"kind" | "contract" | "gap" | "fix" | "test", unknown>>;
  const evidence = given.kind === "main-gap" ? given.gap : given.kind === "own-gap" ? given.fix : undefined;
  return given.contract === contract && [evidence, given.test].every((part) => typeof part === "string" && part.trim() !== "");
}

export async function recordPanel(pool: Pool, found: Found, members: readonly PanelMember[]): Promise<PanelVerdict> {
  const { project, change, standing, unmet, failed } = found;
  if (!Array.isArray(members) || members.length < PANEL_SIZE) throw new Error(`A review panel has ${PANEL_SIZE} or more members, each with a verdict and a reason (ADR-1423); nothing is recorded.`);
  const wrong = members.filter(({ role, verdict, reason }) => typeof role !== "string" || role.trim() === "" || (verdict !== "grant" && verdict !== "escalate") || typeof reason !== "string" || reason.trim() === "");
  if (wrong.length > 0) throw new Error(`Each member of a review panel names its role, grants or escalates, and gives its reason; ${wrong.length} do${wrong.length === 1 ? "es" : ""} not, so nothing is recorded.`);
  const findings = [...standing.map(({ id }) => `hit ${id}`), ...unmet.map(({ contract }) => `contract ${contract}`), ...failed.map(({ guardrail }) => `guardrail ${guardrail}`)];
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ iteration: number; panel: PanelVerdict | null; granted: Grant | null }>(
      "SELECT iteration, panel, granted FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration FOR UPDATE",
      [project, change],
    );
    const latest = rows.at(-1);
    if (latest === undefined || rows.length < REVIEW_LIMIT) throw new Error(`${rows.length} reviews of ${change} have been taken: a review panel sits only past the bound of ${REVIEW_LIMIT} (ADR-1423 D1).`);
    if (rows.some(({ granted }) => granted !== null && "panel" in granted)) throw new Error(`A review panel already granted ${change} one more review: with a finding standing after it, the owner decides (ADR-1423 D2).`);
    if (latest.panel !== null) throw new Error(`Review ${latest.iteration} of ${change} already has the review panel's verdict, ${latest.panel.verdict}.`);
    if (latest.granted !== null) throw new Error(`Review ${latest.iteration} of ${change} already holds a grant of one more review, so a review panel has nothing to decide.`);
    if (findings.length === 0) throw new Error(`No finding stands on ${change}: there is nothing for a review panel to judge.`);
    const verdict: PanelVerdict = {
      verdict: members.every(({ verdict, ground }) => verdict === "grant" && (unmet.length === 0 || (unmet.length === 1 && groundsGrant(ground, unmet[0]!.contract)))) ? "grant" : "escalate",
      after: latest.iteration,
      findings,
      members: members.map(({ role, verdict, reason, ground }) => ({ role, verdict, reason, ...(ground === undefined ? {} : { ground }) })),
    };
    await client.query("UPDATE quality_briefs SET panel = $4 WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, latest.iteration, JSON.stringify(verdict)]);
    if (verdict.verdict === "grant") await client.query("UPDATE quality_briefs SET granted = $4 WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, latest.iteration, JSON.stringify({ panel: verdict, after: latest.iteration })]);
    return verdict;
  });
}

export async function panelsOf(pool: Pool, project: string, change: string): Promise<PanelVerdict[]> {
  const { rows } = await pool.query<{ panel: PanelVerdict }>("SELECT panel FROM quality_briefs WHERE project = $1 AND change = $2 AND panel IS NOT NULL ORDER BY iteration", [project, change]);
  return rows.map(({ panel }) => panel);
}

export async function panelBriefOf(pool: Pool, found: Found): Promise<PanelBrief> {
  const { project, change, standing, unmet, failed } = found;
  const latest = await lastTaken(pool, project, change);
  if (latest === undefined) throw new Error(`No review of ${change} has been taken: a review panel judges a capped change's standing findings.`);
  return { change, after: latest.iteration, standing, unmet, failed, contracts: latest.contracts.map(({ id, title }) => ({ id, title })), diff: latest.diff };
}

export function grantLine(grant: Grant): string {
  return "panel" in grant
    ? `This review runs past the bound on the review panel's unanimous grant of one more, after review ${grant.after}, judging ${grant.panel.findings.join(", ")} (ADR-1423). It counts, so with a finding standing after it the next brief is refused and goes to the owner.`
    : `This review runs past the bound on the owner's grant of one more: ${grant.question}, answered "${grant.answer}" (ADR-1327). It counts, so with a finding standing after it the next brief is refused again.`;
}

export function panelBriefText(brief: PanelBrief): string {
  const slice = sliceOf(brief.change);
  const held = unsliced(brief.change);
  return [
    `The review panel on ${slice === undefined ? brief.change : `the ${slice} slice of ${held}`}, capped after review ${brief.after} (ADR-1423). Read the findings standing with their answers, the contracts and the diff, and return one verdict with a reason: grant one more review, or escalate to the owner. Escalate when a contract stands not met and neither rule for a contract not met, below, lets a member grant, or when the call is the owner's: a trade-off, a contract change other than the two exceptions below, anything the library does not settle (ADR-1423 D2). The first exception is for contract 7.3 only (the library package's exact public API): an addition to its lists which a new numbered contract of the same change defines, queued as a pending change, is bookkeeping, not a contract change to escalate; removing or renaming a public name, or adding one no new contract of the same change defines, still escalates (ADR-1484 D1) unless the next exception covers it. The second exception: when the only contract change is one a decision of the owner's already calls for, on 7.3 as on any contract, and no contract is unmet, a member may grant, naming that decision in its reason (ADR-1630 D1). A contract change no decision of his calls for still escalates, and so does a second contract change beside it. A member who cannot name the decision escalates too. The panel checks nothing about whether 7.3's text matches its test. The first rule for a contract not met: when the only contract judged not met is left unmet by a gap origin/main already has, and the change now fixes it with a test that failed before the fix, a member may grant on that ground (ADR-1643 D1). That member names in the ground the contract, what shows the gap on origin/main and the test. The second rule: when the only contract judged not met was left unmet by the change's own code, and the change now fixes it with a test that failed before the fix, a member may grant on that ground (ADR-1660 D1). That member names in the ground the contract, the fix and the test. In either ground the contract is its id exactly as the findings list it, and a member's reason does not stand for the ground. These still escalate: a second contract not met beside the first, a gap not fixed or fixed with no such test, a contract change beside it (one a decision of the owner's calls for included, ADR-1660 D2), and a member who can show neither ground. The panel grants only when every member grants.`,
    "",
    "Findings standing:",
    ...brief.standing.map((hit) => `  hit ${hit.id}  ${hit.check}  ${hit.file}:${hit.line}${hit.found === undefined ? "" : `  ${hit.found}`}  ${hit.answer === "rejected" ? `rejected: ${hit.reason}` : "unanswered"}`),
    ...brief.unmet.map(({ contract, why }) => `  contract ${contract} not met: ${why}`),
    ...brief.failed.map(({ guardrail, why }) => `  guardrail ${guardrail} failed: ${why}`),
    "",
    "Contracts:",
    ...brief.contracts.map(({ id, title }) => `  ${id}  ${title}`),
    "",
    "Diff:",
    brief.diff,
    "",
    `Record the verdict: quality panel ${held}${slice === undefined ? "" : ` --slice ${slice}`} --members '[{"role": …, "verdict": "grant" | "escalate", "reason": …}, …]', ${PANEL_SIZE} or more members. To grant over a contract not met, each member adds "ground": {"kind": "main-gap", "contract": …, "gap": …, "test": …} or "ground": {"kind": "own-gap", "contract": …, "fix": …, "test": …}.`,
  ].join("\n");
}

export function panelText(change: string, panel: PanelVerdict): string {
  return [
    panel.verdict === "grant"
      ? `Recorded the review panel's grant of one more review of ${change} after review ${panel.after}. The next brief runs once past the bound (ADR-1423); with a finding standing after it, the brief after goes to the owner.`
      : `Recorded the review panel's escalation of ${change} after review ${panel.after} (ADR-1423): raise the owner's question, carrying its verdict and reasons.`,
    `Findings judged: ${panel.findings.join(", ")}.`,
    ...panel.members.map(({ role, verdict, reason, ground }) => `  ${role}, ${verdict}: ${reason}${ground === undefined ? "" : `  ground: ${JSON.stringify(ground)}`}`),
  ].join("\n");
}

export function standingText(standing: readonly HitRow[], unmet: readonly Unmet[] = [], failed: readonly Failed[] = [], inconclusive: readonly Inconclusive[] = [], onMain: readonly OnMain[] = [], unverified: readonly Unverified[] = [], unreviewed: readonly ("code" | "test")[] = [], slice?: Slice): string {
  const count = standing.length + unmet.length + failed.length;
  const shown = [...(unreviewed.length === 0 ? [] : unreviewed.map((slice) => `  ${slice} slice has no review of the current change.`)), ...(unverified.length === 0 ? [] : [
    "Shown, not standing: a check left unverified is never a clean answer and needs no quality answer; the slice's next review judges it:",
    ...unverified.map(({ check, title, why, slice }) => `  check ${check}  ${title}${slice === undefined ? "" : `  ${slice} slice`}  unverified: ${why}`),
  ]), ...(inconclusive.length === 0 ? [] : [
    `Shown, not standing (ADR-1301 D2): ${inconclusive.length === 1 ? "this drive is" : `these ${inconclusive.length} drives are`} inconclusive, never a pass; judge ${inconclusive.length === 1 ? "it" : "them"} before the gate:`,
    ...inconclusive.map(({ guardrail, why, fault }) => `  drive ${guardrail} inconclusive${fault ? ", a harness fault" : ""}: ${why}`),
  ]), ...(onMain.length === 0 ? [] : [
    `Shown, not standing (ADR-1313 D2): judged failed on a defect origin/main has too, as the drive agent accepted. Park each as its own increment on the arc that owns it, or name the one already parked; if a pull request already fixes it, wait for that fix and re-drive once on top of it; otherwise name it, with its increment, in this change's pull request:`,
    ...onMain.map(({ guardrail, why }) => `  drive ${guardrail} failed on main too: ${why}`),
  ])];
  if (count === 0) return [unverified.length === 0 && unreviewed.length === 0 ? (slice === undefined ? "No finding stands: the change is ready for the gate." : `No finding stands in the ${slice} slice.`) : unreviewed.length === 0 ? "No finding stands, but the change is not ready while a check is left unverified." : "No finding stands, but the change is not ready while a slice has no review of the current change or a check is left unverified.", ...shown].join("\n");
  return [
    `${count} finding${count === 1 ? "" : "s"} stand${count === 1 ? "s" : ""}; answer each hit, fixed or rejected with a reason, fix each contract not met or put it to the owner, fix each guardrail judged failed, or answer one origin/main shows too with quality on-main, then review again:`,
    ...standing.map((hit) => `  hit ${hit.id}  ${hit.check}  ${hit.file}:${hit.line}${hit.slice === undefined || hit.slice === "whole" ? "" : `  ${sliceLabel(hit)}`}  ${hit.answer === "rejected" ? `rejected, not accepted: ${hit.reason}` : "unanswered"}`),
    ...unmet.map(({ contract, why, slice }) => `  contract ${contract} not met${slice === undefined ? "" : `  ${sliceLabel({ slice })}`}: ${why}`),
    ...failed.map(({ guardrail, why }) => `  guardrail ${guardrail} failed: ${why}`),
    ...shown,
  ].join("\n");
}
