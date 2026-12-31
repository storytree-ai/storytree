import { existsSync, readFileSync, statSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import type { Library, Storytree } from "@storytree/library";
import { isTestCode } from "@storytree/session-management";

import { graduatedNotRun, graduatedRan, type GraduatedFindings } from "../graduation/graduation.js";
import { incrementOf, inTransaction, isDrill, ledgerDatabase, sliceChange, sliceOf, writeReview, type Agent, type HitRow } from "../ledger/ledger.js";
import {
  acceptRejections, apartOf, changedLines, earlierHits, foldedInto, foundOn, freshHits, heldWhenSettled, inChange, keptHits, lastTaken, latestReturn, madeApart, markGraduated, panelBriefOf, panelsOf, recordPanel, standingHits, stillNamed, unmetIn, unverifiedIn,
  type GraduatedMark, type OwnerGrant, type PanelBrief, type PanelMember, type PanelVerdict, type Unmet, type Unverified,
} from "./loop.js";
import { issueBrief, sliceDigests, type Pool } from "./review-brief.js";
import { issuePlanBrief } from "./review-plan.js";
import { handedContracts, linkedFields, namedContracts, pluginCapabilities } from "./review-contracts.js";
import { driveRefusals, driveStates, drivesBrief, passedIn } from "./review-drives.js";
import { keptWords, wordsLive } from "./review-words.js";
import { droveText } from "./review-text.js";
import { carriedStore, changeFolder, factoryHalf, worktreeChange } from "./review-git.js";
import { coverage, handedHit, hitPackage, OUT_OF_KIND, packageOf, PLAN_PACKAGE, redRuns, refusals, repeats, sameAnswers, sameFinding, sameWords } from "./review-returns.js";
import type { Base, Brief, Doors, DrivesBrief, DrivesPrompt, DrivesReturn, Failed, Inconclusive, OnMain, OnMainAnswer, Read, ReadCheckout, Reviews, ReviewReturn, Standing, TakenRow, Taken, TestEvidence, WorktreeChange, PluginReader, Writer } from "./review-types.js";

export type { Grant, Mark, Moved, OwnerGrant, PanelBrief, PanelMember, PanelVerdict, Rounds, Unmet } from "./loop.js";
export { reportedOf } from "./review-brief.js";
export { claimingWriters, picturesFor, type ClaimLines } from "./review-contracts.js";
export { branchBase, branchDiff, changeFolder, factoryHalf, factoryPlugins, heldRef, worktreeChange } from "./review-git.js";
export { propertiesOf, redsOf } from "./review-reds.js";
export { COVERING_TEST, diffPackages, OUT_OF_KIND, outsideCheckouts, packageOf, RED_RUN } from "./review-returns.js";
export { evidenceText, testEvidence } from "./review-evidence.js";
export { briefText, drivesText, droveText, falseAlarmText, onMainText, takenText } from "./review-text.js";
export type {
  Base, Brief, BriefGuardrail, BriefProperty, BriefRed, DriveAnswer, Failed, Inconclusive, Main, OnMain, OnMainAnswer, PlanEntry, PluginRead, PluginReader,
  DrivesBrief, DrivesPrompt, DrivesReturn, Read, RecordEntry, Reviews, ReviewReturn, Standing, Taken, TestEvidence, Verdict, WorktreeChange, Writer,
} from "./review-types.js";

export async function standingOf(reviews: Reviews, library: Library, change: string, doors?: Doors): Promise<Standing> {
  const project = library.name;
  const all: Standing = { standing: [], unmet: [], unverified: [], unreviewed: [], failed: [], inconclusive: [], onMain: [] };
  const increment = await library.get(incrementOf(change));
  const handed = increment === null || increment.type !== "increment" ? new Map<string, string>() : await handedContracts(library, incrementOf(change), increment.fields);
  for (const one of sliceOf(change) === undefined ? [change, sliceChange(change, "code"), sliceChange(change, "test"), sliceChange(change, "plan")] : [change]) {
    all.standing.push(...(await reviews.standing(project, one)).filter((hit) => !handedHit(handed, hit)));
    all.unmet.push(...await reviews.unmet(library, one));
    all.unverified.push(...await reviews.unverified(project, one));
    all.failed.push(...await reviews.failed(project, one));
    all.inconclusive.push(...await reviews.inconclusive(project, one));
    all.onMain.push(...await reviews.onMain(project, one));
  }
  if (doors !== undefined && increment !== null && increment.type === "increment" && change === incrementOf(change)) all.unreviewed.push(...await reviews.unreviewed(project, change, doors));
  return all;
}

export async function drivesPrompt(library: Library, brief: DrivesBrief): Promise<DrivesPrompt> {
  const id = incrementOf(brief.change);
  const fields = ((await library.get(id))?.fields ?? {}) as { title?: string; objective?: string };
  return { ...brief, increment: { id, title: fields.title ?? id, ...(fields.objective === undefined ? {} : { objective: fields.objective }) } };
}

export async function recordDrives(reviews: Reviews, project: string, increment: string, answers: DrivesReturn): Promise<{ read: Read; failed: Failed[]; inconclusive: Inconclusive[]; onMain: OnMain[]; text: string }> {
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) throw new Error(`The drives are not a JSON object: give {"review":<n>,"drives":[…]}.`);
  const read = await reviews.drove(project, increment, answers);
  const change = read.review.slice(0, read.review.lastIndexOf("#"));
  const failed = await reviews.failed(project, change);
  const inconclusive = await reviews.inconclusive(project, change);
  const onMain = await reviews.onMain(project, change);
  return { read, failed, inconclusive, onMain, text: droveText(read, failed, inconclusive, onMain) };
}

export async function openReviews(server: Pick<Storytree, "ownDatabase">, now: () => Date = () => new Date()): Promise<Reviews> {
  return new PgReviews(await ledgerDatabase(server), now);
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function checkoutsNow(stored: readonly ReadCheckout[], increment: string, { folder, factory }: Doors): string[] | undefined {
  const resumed = () => {
    const at = changeFolder(folder, undefined, increment);
    return carriedStore(at, increment) === undefined ? undefined : at;
  };
  const held = stored.map((checkout) => (existsSync(checkout.folder) ? checkout.folder : checkout.own ? resumed() : undefined));
  const kept = held.filter((at) => at !== undefined);
  const half = factoryHalf(factory, increment, kept);
  const carried = half === undefined ? undefined : carriedStore(half, increment);
  const lost = stored.some((checkout, at) => held[at] === undefined && (carried === undefined || checkout.carried !== carried));
  return lost ? undefined : [...kept, ...(half === undefined ? [] : [half])];
}

class PgReviews implements Reviews {
  readonly #pool: Pool;

  readonly #now: () => Date;

  constructor(pool: Pool, now: () => Date) {
    this.#pool = pool;
    this.#now = now;
  }

  async brief(library: Library, change: string, read: string | WorktreeChange, given?: Base, plugins?: PluginReader, also: readonly WorktreeChange[] = [], writers: readonly Writer[] = [], checkout?: string): Promise<Brief> {
    const source = { pool: this.#pool, now: this.#now, reviewsTaken: (project: string, change: string) => this.#reviewsTaken(project, change), unmet: (library: Library, change: string) => this.unmet(library, change) };
    if (sliceOf(change) === "plan") return issuePlanBrief(source, library, change, typeof read === "string" ? read : "");
    return issueBrief(source, library, change, read, given, plugins, also, writers, checkout);
  }

  async awaiting(project: string, change: string): Promise<Brief | undefined> {
    const { rows } = await this.#pool.query<{ brief: Brief }>(
      "SELECT brief FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NULL ORDER BY iteration DESC LIMIT 1",
      [project, change],
    );
    return rows[0]?.brief;
  }

  async take(project: string, change: string, review: ReviewReturn, graduated?: GraduatedFindings, evidence?: readonly TestEvidence[]): Promise<Taken> {
    const brief = await this.awaiting(project, change);
    if (brief === undefined) throw new Error(`There is no brief for ${change} awaiting a review's return: issue one first.`);
    const problems = refusals(brief, review);
    const { rows: before } = await this.#pool.query<{ iteration: number; taken: ReviewReturn }>(
      "SELECT iteration, taken FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration",
      [project, change],
    );
    const fixed = (await earlierHits(this.#pool, project, change)).filter((hit) => hit.answer === "fixed");
    const copied = before.find((row) => sameAnswers(row.taken, review) && fixed.some((hit) => hit.review === `${change}#${row.iteration}` && repeats(review, hit)));
    if (copied !== undefined) problems.push(`the return repeats review ${copied.iteration}'s return word for word, hits already answered fixed among them: it is review ${copied.iteration}'s return left over, not this review's; read this brief and write its return afresh`);
    if (problems.length > 0) throw new Error(`The review's return for ${change} is refused and nothing is recorded:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
    const name = `${change}#${brief.iteration}`;
    const planned = brief.slice === "plan";
    const repeated = freshHits(brief.earlier, review.rejections, sameWords);
    const fold = foldedInto(await keptHits(this.#pool, project, change), (check, earlier, hit) => sameFinding(check, earlier, hit) && (!planned || sameWords(check, earlier.found, hit.found)));
    const folded: { check: string; file: string; line: number; into: number | object }[] = [];
    const recorded: object[] = [];
    const changed = brief.given === true ? changedLines([brief.diff, brief.factory?.diff ?? "", ...(brief.also ?? []).map(({ diff }) => diff)].join("\n")) : undefined;
    const marks: GraduatedMark[] = [];
    const run = review.checks.filter(({ unverified }) => unverified === undefined);
    const theirs = (hit: { file: string; line: number }) => (brief.slice !== "code" || !isTestCode(hit.file)) && (changed === undefined || inChange(changed, hit));
    const hits = await inTransaction(this.#pool, async (client) => {
      const written = await writeReview(client, {
        project, review: name, change, packages: brief.packages,
        ran: (planned
          ? run.map(({ check, hits }) => ({ check, hits: (hits ?? []).map(({ part, found }) => ({ package: PLAN_PACKAGE, file: part!, line: 1, found })) }))
          : [
          ...run.map(({ check, hits }) => ({ check, hits: (hits ?? []).map(({ file, line, found, part, to }) => ({ package: hitPackage(brief, file!), file: file!, line: line!, found, ...(part === undefined ? {} : { part }), ...(check === OUT_OF_KIND ? { to: to as Agent } : {}) })) })),
          ...coverage(brief, review),
          ...redRuns(brief),
          ...graduatedRan(graduated, brief.packages, packageOf, theirs),
        ]).map((ran) => ({
          ...ran,
          hits: ran.hits.filter((hit) => {
            const settled = repeated(ran.check)(hit);
            const { folded: gone, into, of, mark }: ReturnType<typeof fold> = settled === undefined ? fold(ran.check, "foundBy" in ran ? String(ran.foundBy) : "reviewer", hit) : { folded: true, into: settled.id };
            if (mark !== undefined) marks.push(mark);
            if (gone) folded.push({ check: ran.check, file: hit.file, line: hit.line, into: into ?? of! });
            else recorded.push(hit);
            return !gone;
          }),
        })),
      });
      await markGraduated(client, project, marks);
      await acceptRejections(client, project, review.rejections);
      await client.query("UPDATE quality_briefs SET taken = $4, taken_at = now() WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, brief.iteration, JSON.stringify(evidence === undefined ? review : { ...review, evidence })]);
      return written;
    });
    return {
      review: name,
      hits,
      folded: folded.map(({ into, ...at }) => ({ ...at, into: typeof into === "number" ? into : hits[recorded.indexOf(into)]!.id })),
      unmet: unmetIn(review, brief.slice),
      unverified: unverifiedIn(review, brief),
      failed: await this.failed(project, change),
      inconclusive: await this.inconclusive(project, change),
      onMain: await this.onMain(project, change),
      standing: await this.standing(project, change),
      named: review.checks.flatMap(({ check, named = [] }) => named.map(({ file, line, found }) => ({ check, file, line, found }))),
      ...graduatedNotRun(graduated),
      ...(brief.capabilities?.length === 0 && brief.crossesNoCapability !== true && brief.noneNeeded === undefined && !planned ? { namesNoCapability: incrementOf(change) } : {}),
      ...(brief.crossesNoCapability === true ? { crossesNoCapability: true as const } : {}),
    };
  }

  async standing(project: string, change: string): Promise<HitRow[]> {
    const apart = await apartOf(this.#pool, project, change);
    return (await standingHits(this.#pool, project, change)).filter((hit) => !madeApart(change, apart, hit));
  }

  async unmet(library: Library, change: string): Promise<Unmet[]> {
    const latest = await latestReturn(this.#pool, library.name, change, await apartOf(this.#pool, library.name, change));
    const found = latest === undefined ? [] : unmetIn(latest, sliceOf(change));
    if (found.length === 0) return [];
    const increment = await library.get(incrementOf(change));
    if (increment === null || increment.type !== "increment") return found;
    const linked = await linkedFields(library, increment.fields);
    const last = await lastTaken(this.#pool, library.name, change);
    const fields = { ...(linked as object), capabilities: [...((linked as { capabilities?: string[] }).capabilities ?? []), ...(last?.addedByPlan ?? [])] };
    const named = new Set((await namedContracts(library, fields)).filter(({ change }) => change === undefined || !("retire" in change)).map(({ contract }) => contract.id));
    const noneNamed = fields.capabilities.length === 0;
    if (isDrill(change) || noneNamed) for (const { id } of last?.contracts ?? []) named.add(id);
    const plugins = new Set([...(await pluginCapabilities(library, fields)).values()].map(({ plugin }) => plugin));
    const handed = await handedContracts(library, incrementOf(change), increment.fields);
    return stillNamed(found.filter(({ contract }) => !handed.has(contract)), named, plugins);
  }

  async unverified(project: string, change: string): Promise<Unverified[]> {
    const latest = (await this.#reviewsTaken(project, change)).at(-1);
    const apart = await apartOf(this.#pool, project, change);
    return latest === undefined || apart.includes(latest.iteration) ? [] : unverifiedIn(latest.taken, latest.brief, new Set(passedIn(latest).map(({ guardrail }) => guardrail)));
  }

  async unreviewed(project: string, change: string, doors: Doors): Promise<("code" | "test")[]> {
    const whole = await this.#ownReviewsTaken(project, change);
    const digests = await sliceDigests();
    const reads = new Map<string, ReturnType<typeof digests>>();
    const readAt = (folder: string) => {
      const read = reads.get(folder) ?? digests(worktreeChange(folder).diff);
      reads.set(folder, read);
      return read;
    };
    const lastRead = ({ brief, taken_at }: TakenRow) => Math.max(taken_at?.getTime() ?? 0, new Date(brief.confirmed ?? 0).getTime());
    const missing: ("code" | "test")[] = [];
    for (const slice of ["code", "test"] as const) {
      const own = await this.#ownReviewsTaken(project, sliceChange(change, slice));
      const latest = [...whole, ...own].sort((left, right) => lastRead(left) - lastRead(right)).at(-1);
      if (latest === undefined) {
        missing.push(slice);
        continue;
      }
      const stored = latest.brief.checkouts;
      if (stored === undefined) continue;
      const changed = (all: readonly string[]) => all.filter((digest) => digest !== "").sort();
      const now = attempt(() => checkoutsNow(stored, change, doors)?.map((folder) => readAt(folder)[slice]));
      if (now === undefined || !isDeepStrictEqual(changed(stored.map((checkout) => checkout[slice])), changed(now))) missing.push(slice);
    }
    return missing;
  }

  async failed(project: string, change: string): Promise<Failed[]> {
    return driveStates(await this.#ownReviewsTaken(project, change), change).failed;
  }

  async inconclusive(project: string, change: string): Promise<Inconclusive[]> {
    return driveStates(await this.#ownReviewsTaken(project, change), change).inconclusive;
  }

  async onMain(project: string, change: string): Promise<OnMain[]> {
    return driveStates(await this.#ownReviewsTaken(project, change), change).onMain;
  }

  async grant(library: Library, change: string, question: string): Promise<OwnerGrant> {
    const increment = incrementOf(change);
    const { arc } = ((await library.get(increment))?.fields ?? { arc: "<arc>" }) as { arc: string };
    const record = await library.get(question);
    if (record === null || record.type !== "question") throw new Error(`${question} is not a question in project "${library.name}": an owner's grant is his settled answer to one. Find his question: storytree question list --arc ${arc}`);
    const fields = record.fields as { lifecycle: string; answer?: string; settledAt?: string; links?: string[] };
    if (fields.lifecycle !== "settled") throw new Error(`${question} is not settled: only the owner's answer grants a review. Once he has answered: storytree question settle ${question} --answer "<his answer>" --project ${library.name}`);
    const links = fields.links ?? [];
    if (!links.includes(increment) && !(await heldWhenSettled(library, increment, question))) throw new Error(`${question} does not link ${increment} and did not hold it when he settled it, so its answer grants ${change} nothing. If he was asked about this increment, link it: storytree library edit ${question} --links ${[...links, increment].join(",")} --project ${library.name} --read ${(await library.history({ id: question, newest: 1 }))[0]!.seq}`);
    return inTransaction(this.#pool, async (client) => {
      const { rows } = await client.query<{ iteration: number; taken_at: Date }>(
        "SELECT iteration, taken_at FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration DESC LIMIT 1 FOR UPDATE",
        [library.name, change],
      );
      const latest = rows[0];
      if (latest === undefined) throw new Error(`No review of ${change} has been taken: a grant follows a capped review. Brief and run one first: storytree quality brief ${increment}${sliceOf(change) === undefined ? "" : ` --slice ${sliceOf(change)}`}`);
      if (new Date(fields.settledAt!) <= latest.taken_at) throw new Error(`${question} was settled before review ${latest.iteration} of ${change} was taken, so it grants no further review. Ask him again: storytree question new --arc ${arc} --title … --stakes … --statement … --context … --options … --hold ${increment}`);
      const grant: OwnerGrant = { question, answer: fields.answer!, after: latest.iteration };
      await client.query("UPDATE quality_briefs SET granted = $4 WHERE project = $1 AND change = $2 AND iteration = $3", [library.name, change, latest.iteration, JSON.stringify(grant)]);
      return grant;
    });
  }

  async panel(library: Library, change: string, members: readonly PanelMember[]): Promise<PanelVerdict> {
    return recordPanel(this.#pool, await foundOn(this, library, change), members);
  }

  panels(project: string, change: string): Promise<PanelVerdict[]> {
    return panelsOf(this.#pool, project, change);
  }

  async panelBrief(library: Library, change: string): Promise<PanelBrief> {
    return panelBriefOf(this.#pool, await foundOn(this, library, change));
  }

  async drives(project: string, given: string): Promise<DrivesBrief> {
    const change = await this.#drivesOf(project, given);
    const rows = await this.#reviewsTaken(project, change);
    if (rows.length === 0) throw new Error(`No review of ${change} has been taken: a drive agent drives a taken review's drives.`);
    return drivesBrief(rows);
  }

  async answerOnMain(project: string, given: string, answer: OnMainAnswer): Promise<void> {
    const change = await this.#drivesOf(project, given);
    const { guardrail, pictures, trace } = answer;
    if (!Array.isArray(pictures) || pictures.length === 0) throw new Error(`The answer on main for drive ${guardrail} names no picture: save the replay's pictures on origin/main, at the same step.`);
    if (typeof trace !== "string" || trace.trim() === "") throw new Error(`The answer on main for drive ${guardrail} gives no action trace of the replay on origin/main.`);
    await inTransaction(this.#pool, async (client) => {
      await client.query("SELECT iteration FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration DESC LIMIT 1 FOR UPDATE", [project, change]);
      const stored = await client.query<TakenRow>(
        "SELECT iteration, brief, taken, reading, on_main FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration",
        [project, change],
      );
      const rows = this.#inTrial(stored.rows);
      const failed = driveStates(rows, change).failed.find((drive) => drive.guardrail === guardrail);
      if (failed === undefined) throw new Error(`The answer on main is refused: drive ${guardrail} does not stand failed on ${change}, and only a drive judged failed is answered on main.`);
      const latest = rows.at(-1)!;
      if (latest.brief.guardrails!.some(({ id, words }) => id === guardrail && words !== undefined)) throw new Error(`The answer on main is refused: drive ${guardrail} is a line of the owner's words, and the change has not yet done what he asked, whatever main shows: it goes back to the builder.`);
      const kept = (latest.on_main ?? []).filter((one) => one.guardrail !== guardrail);
      await client.query("UPDATE quality_briefs SET on_main = $4 WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, latest.iteration, JSON.stringify([...kept, { guardrail, failed: failed.why, pictures: [...pictures], trace }])]);
    });
  }

  async drove(project: string, given: string, answers: DrivesReturn): Promise<Read> {
    const change = await this.#drivesOf(project, given);
    return inTransaction(this.#pool, async (client) => {
      const { rows } = await client.query<TakenRow>(
        "SELECT iteration FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration DESC LIMIT 1 FOR UPDATE",
        [project, change],
      );
      if (rows.length === 0) throw new Error(`No review of ${change} has been taken: a drive agent drives a taken review's drives.`);
      const taken = await client.query<TakenRow>(
        "SELECT iteration, brief, taken, reading, on_main FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration",
        [project, change],
      );
      const listed = this.#inTrial(taken.rows);
      const latest = listed.at(-1)!;
      const brief = drivesBrief(listed);
      const traces = new Map<string, string>();
      for (const answer of Array.isArray(answers.drives) ? answers.drives : []) {
        const trace = (answer as { trace?: unknown }).trace;
        if (typeof trace === "string") traces.set(answer.guardrail, existsSync(trace) && statSync(trace).isFile() ? readFileSync(trace, "utf8") : trace);
      }
      const problems = driveRefusals(brief, latest, answers, traces);
      if (problems.length > 0) throw new Error(`The drive agent's answers on ${change} are refused and nothing is recorded:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
      const main = new Map(brief.drives.map((drive) => [drive.id, drive.main]));
      const timed = new Set(brief.drives.filter(({ words }) => words !== undefined).map(({ id }) => id));
      const taking = ({ guardrail, minutes }: DrivesReturn["drives"][number]) => (timed.has(guardrail) ? { minutes: minutes! } : {});
      const stored = latest.reading;
      const given = new Set(answers.drives.map(({ guardrail }) => guardrail));
      const kept = <T extends { readonly guardrail: string }>(entries: readonly T[] = []) => entries.filter(({ guardrail }) => !given.has(guardrail));
      const verdicts = kept(stored?.verdicts);
      const faults = kept(stored?.faults);
      const earlier = [...(stored?.earlier ?? []), ...[...(stored?.verdicts ?? []), ...(stored?.faults ?? [])].filter(({ guardrail }) => given.has(guardrail))];
      const at = stored === null ? {} : { at: new Date().toISOString() };
      for (const answer of answers.drives) {
        if ("fault" in answer && !("verdict" in answer)) {
          faults.push({ guardrail: answer.guardrail, fault: answer.fault.trim(), ...taking(answer), ...at });
          continue;
        }
        const { guardrail, verdict, why, pictures = [], heard, trace, onMain } = answer as Extract<DrivesReturn["drives"][number], { verdict: unknown }>;
        const replay = main.get(guardrail);
        verdicts.push({
          guardrail, verdict, ...(why === undefined || why.trim() === "" ? {} : { why: why.trim() }), evidence: { pictures: [...pictures], ...(heard === undefined ? {} : { heard: [...heard] }), trace },
          ...(replay === undefined || verdict !== "failed" || onMain === undefined ? {} : { onMain: { accepted: onMain, evidence: { pictures: [...replay.pictures], trace: replay.trace } } }),
          ...taking(answer),
          ...at,
        });
      }
      const read: Read = { review: `${change}#${latest.iteration}`, ...(brief.commit === undefined ? {} : { commit: brief.commit }), verdicts, ...(faults.length === 0 ? {} : { faults }), ...(earlier.length === 0 ? {} : { earlier }) };
      await client.query("UPDATE quality_briefs SET reading = $4, read_at = coalesce(read_at, now()) WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, latest.iteration, JSON.stringify(read)]);
      return read;
    });
  }

  async falseAlarm(project: string, given: string, guardrail: string, reason: string): Promise<void> {
    const change = await this.#drivesOf(project, given);
    if (reason.trim() === "") throw new Error(`The false alarm on drive ${guardrail} gives no reason: say why its failure was wrong.`);
    await inTransaction(this.#pool, async (client) => {
      const { rows } = await client.query<TakenRow>(
        "SELECT iteration, brief, reading FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration DESC FOR UPDATE",
        [project, change],
      );
      const failed = (one: Read["verdicts"][number]) => one.guardrail === guardrail && one.verdict === "failed";
      const row = rows.find(({ brief, reading }) => brief.guardrails?.some(({ id, words }) => id === guardrail && words !== undefined) && reading?.verdicts.some(failed));
      if (row === undefined) throw new Error(`The false alarm is refused: drive ${guardrail} is not a line of the owner's words judged failed on ${change}.`);
      const reading = { ...row.reading!, verdicts: row.reading!.verdicts.map((one) => (failed(one) ? { ...one, falseAlarm: reason.trim() } : one)) };
      await client.query("UPDATE quality_briefs SET reading = $4 WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, row.iteration, JSON.stringify(reading)]);
    });
  }

  async #drivesOf(project: string, change: string): Promise<string> {
    if (sliceOf(change) !== undefined) return change;
    const { rows } = await this.#pool.query<{ change: string }>(
      "SELECT change FROM quality_briefs WHERE project = $1 AND change = ANY($2::text[]) AND taken_at IS NOT NULL ORDER BY taken_at DESC LIMIT 1",
      [project, [change, sliceChange(change, "code")]],
    );
    return rows[0]?.change ?? change;
  }

  async #ownReviewsTaken(project: string, change: string): Promise<TakenRow[]> {
    const apart = await apartOf(this.#pool, project, change);
    return (await this.#reviewsTaken(project, change)).filter(({ iteration }) => !apart.includes(iteration));
  }

  async #reviewsTaken(project: string, change: string): Promise<TakenRow[]> {
    const { rows } = await this.#pool.query<TakenRow>(
      "SELECT iteration, brief, taken, reading, on_main, taken_at, granted, panel, digest FROM quality_briefs WHERE project = $1 AND change = $2 AND taken_at IS NOT NULL ORDER BY iteration",
      [project, change],
    );
    return this.#inTrial(rows);
  }

  #inTrial(rows: TakenRow[]): TakenRow[] {
    return wordsLive(this.#now()) ? rows : keptWords(rows);
  }
}
