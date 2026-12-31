import type { Library, Line, NewLine, WriteOptions } from "@storytree/library";
import { CaptureError, frictionRecords, recordFriction, reinforceFriction } from "@storytree/friction";
import { workRecords } from "@storytree/work-records";

import { checkDoors } from "./doors-check.js";
import { handedOver, namesOf, reviewTitle } from "./handed-over.js";
import { BARS, evidenceOf, judgedRanges, learnDoors, type Candidate, type CutGroup, type Fallback, type NewPointer, type Pointer, type RangeTally, type Surfaces, type Want } from "./learn.js";
import { doorLineOf, type DoorsLog } from "./read.js";
import type { DoorLine } from "./reading.js";

export const ARCS = { wants: "arc_32e1fe58d6a6", cuts: "arc_4a62104e4de4" } as const;

export const LEARNER_BRANCH = "(doors learner)";

const DAY_MS = 24 * 60 * 60 * 1000;
const GAPS_SHOWN = 5;

export interface LearnerWorld {
  readonly log: DoorsLog & {
    append(project: string, line: NewLine, options?: { readonly at?: string }): Promise<unknown>;
    doorTally(project: string, since: string): Promise<{ readonly sessions: number; readonly first?: string; readonly calls: ReadonlyMap<string, number>; readonly steps: readonly Line[] }>;
  };
  readonly caller: { readonly session: string; readonly harness?: string };
  readonly project: string;
  readonly library: Library;
  readonly writer?: WriteOptions;
  readonly surfaces: Surfaces;
  readonly arcs: { readonly wants: string; readonly cuts: string };
  readonly now: Date;
}

export async function learnInDrain(world: LearnerWorld): Promise<string[]> {
  for (const arc of [world.arcs.wants, world.arcs.cuts]) if ((await world.library.get(arc))?.type !== "arc") return [];
  const sinceOf = (days: number) => new Date(world.now.getTime() - days * DAY_MS).toISOString();
  const since = sinceOf(BARS.days);
  const tally = await world.log.doorTally(world.project, since);
  const lines = tally.steps.flatMap((line) => doorLineOf(line) ?? []);
  const pointers = (await world.log.lines(world.project, { kinds: ["door-pointer"], latestBy: ["where", "word"] })).flatMap((line) =>
    line.kind === "door-pointer" ? [{ where: line.where, word: line.word, ...(line.to === undefined ? {} : { to: line.to }), others: line.others, at: new Date(line.at).toISOString() } satisfies Pointer] : []);
  const mounted = await mountedAt(world);
  const ranged = new Map<number, RangeTally>();
  for (const days of new Set(judgedRanges(world.surfaces).values())) {
    if (days === BARS.days || days > BARS.longestRange) continue;
    const from = sinceOf(days);
    ranged.set(days, { ...await world.log.doorTally(world.project, from), since: from });
  }
  const lesson = learnDoors({ sessions: tally.sessions, ...(tally.first === undefined ? {} : { first: tally.first }), calls: tally.calls, lines }, world.surfaces, since, pointers, mounted, ranged);
  const said = [`The doors learner read ${[...tally.calls.values()].reduce((sum, count) => sum + count, 0)} door-answered lines from ${lesson.sessions} sessions over ${BARS.days} days (ADR-1045 D4 to D6).`];
  said.push(...await writePointers(world, lesson.pointers, lesson.fallbacks));
  said.push(...await fileWants(world, lesson.wants, lines, since));
  const needs = `disuse needs ${BARS.days} days of lines and ${BARS.cutSessions} sessions.`;
  if (lesson.cuts !== undefined && !lesson.monthJudged) said.push(`  No verb judged over ${BARS.days} days: ${needs}`);
  said.push(...lesson.cuts === undefined
    ? [`  No cut candidates judged: ${needs}`]
    : await queueReviews(world, lesson.cuts, lesson.sessions));
  if (lesson.uncovered.length > 0) said.push(`  Not judged for disuse, the log's lines not covering their time range (none over ${BARS.longestRange} days can be): ${lesson.uncovered.map(({ verb, days }) => `${verb} (${days} days)`).join(", ")}.`);
  for (const gap of lesson.gaps.slice(0, GAPS_SHOWN)) said.push(`  Door gap, not cut: ${gap.unused} has no call while ${gap.carriedBy} carries it (${gap.calls}).`);
  if (lesson.gaps.length > GAPS_SHOWN) said.push(`  ${lesson.gaps.length - GAPS_SHOWN} more door gaps: storytree doors --days ${BARS.days}.`);
  said.push(...await checkDoors(world, lesson, pointers, (where, word) => wantTitle({ where, word })));
  return said;
}

async function mountedAt(world: LearnerWorld): Promise<Map<string, string>> {
  const mounted = new Map<string, string>();
  for (const line of await world.log.lines(world.project, { kinds: ["door-mounted"] })) {
    if (line.kind !== "door-mounted") continue;
    const at = new Date(line.at).toISOString();
    for (const verb of line.verbs) if (!mounted.has(verb) || at < mounted.get(verb)!) mounted.set(verb, at);
  }
  const fresh = [...new Set([...world.surfaces.commands, ...world.surfaces.tools].map(({ verb }) => verb))].filter((verb) => !mounted.has(verb));
  if (fresh.length === 0) return mounted;
  await world.log.append(world.project, {
    session: world.caller.session, ...(world.caller.harness === undefined ? {} : { harness: world.caller.harness }), source: "tool", kind: "door-mounted", verbs: fresh,
  }, { at: world.now.toISOString() });
  for (const verb of fresh) mounted.set(verb, world.now.toISOString());
  return mounted;
}

function wantTitle(want: Pick<Want, "where" | "word">): string {
  return `Agents type "${want.where} ${want.word}", which no command answers`;
}

const SHELL_LINES_QUOTED = 3;

async function shellLinesOf(world: LearnerWorld, want: Want, lines: readonly DoorLine[], since: string): Promise<string[]> {
  const sessions = [...new Set(lines.filter((line) => line.door === "command" && line.outcome === "unknown" && line.verb === want.where && line.word === want.word).map((line) => line.session))];
  if (sessions.length === 0) return [];
  const typed = `${want.where} ${want.word}`;
  const commands = (await world.log.lines(world.project, { kinds: ["command-started"], sessions, since })).flatMap((line) =>
    line.kind === "command-started" && line.command.includes(typed) ? [line.command] : []);
  return [...new Set(commands)].slice(0, SHELL_LINES_QUOTED);
}

async function fileWants(world: LearnerWorld, wants: readonly Want[], lines: readonly DoorLine[], windowStart: string): Promise<string[]> {
  if (wants.length === 0) return [];
  const filed = new Map((await frictionRecords(world.library)).map((friction) => [friction.fields.title, friction] as const));
  const said: string[] = [];
  for (const want of wants) {
    const title = wantTitle(want);
    const shell = await shellLinesOf(world, want, lines, windowStart);
    const evidence = `${readingTo(world.now)}: ${evidenceOf(want)}${shell.length === 0 ? "" : ` Run in: ${shell.map((command) => `\`${command}\``).join("; ")}.`}`;
    const earlier = filed.get(title);
    if (earlier === undefined) {
      const friction = await recordFriction(world.library, {
        title,
        description: `A word agents type where storytree has no command, refused ${want.refusals} times in ${BARS.days} days.`,
        statement: `Agents typed "${want.where} ${want.word}" ${want.refusals} times in ${want.sessions} sessions, and the door refused it as unknown each time; no command its refusal offered was taken often enough to stand for it (ADR-1045 D4, D5). The nearest surface is ${want.where}, measured on ${world.arcs.wants}. Find what they want before building it: a command, a pointer, or a refusal that names the right one.`,
        evidence,
        impact: "Each refusal costs the session a call and another guess at the command it wanted.",
        branch: LEARNER_BRANCH,
      }, world.writer).catch((error: unknown) => {
        if (error instanceof CaptureError) return undefined;
        throw error;
      });
      if (friction === undefined) {
        const left = wants.length - wants.indexOf(want);
        said.push(`  ${left} more ${left === 1 ? "want waits" : "wants wait"} for a later drain: the learner has filed its three for today.`);
        break;
      }
      said.push(`  Want filed as ${friction.id}: "${want.where} ${want.word}", refused ${want.refusals} times.`);
      continue;
    }
    if (earlier.fields.state === "open") continue;
    const last = [earlier.createdAt.slice(0, 10), ...(earlier.fields.reinforcedBy ?? []).map(({ date }) => date)].sort().at(-1)!;
    const since = lines.filter((line) => line.at.slice(0, 10) > last && line.door === "command" && line.outcome === "unknown" && line.verb === want.where && line.word === want.word).length;
    if (since < BARS.wantRefusals) continue;
    await reinforceFriction(world.library, earlier.id, { branch: LEARNER_BRANCH, evidence }, world.writer);
    said.push(`  Want ${earlier.id} reinforced: "${want.where} ${want.word}", refused ${since} more times since ${last}.`);
  }
  return said;
}

function readingTo(now: Date): string {
  return `\`storytree doors --days ${BARS.days}\` to ${now.toISOString().slice(0, 10)}`;
}

async function writePointers(world: LearnerWorld, pointers: readonly NewPointer[], fallbacks: readonly Fallback[]): Promise<string[]> {
  const said: string[] = [];
  const write = (line: { where: string; word: string; to?: string; others: readonly string[]; evidence: string }) => world.log.append(world.project, {
    session: world.caller.session, ...(world.caller.harness === undefined ? {} : { harness: world.caller.harness }), source: "tool", kind: "door-pointer",
    where: line.where, word: line.word, ...(line.to === undefined ? {} : { to: line.to }), others: [...line.others], evidence: `${readingTo(world.now)}: ${line.evidence}`,
  }, { at: world.now.toISOString() });
  for (const pointer of pointers) {
    await write(pointer);
    said.push(`  Pointer written: "${pointer.where} ${pointer.word}" now runs ${pointer.to} (${pointer.follows} follows from ${pointer.sessions} sessions).`);
  }
  for (const fallback of fallbacks) {
    await write({ where: fallback.where, word: fallback.word, others: [], evidence: fallback.evidence });
    said.push(`  Pointer fallen back: "${fallback.where} ${fallback.word}" is refused with hints again, ${fallback.left} of ${fallback.calls} pointed calls having left ${fallback.to}.`);
  }
  return said;
}

function namedOf(verb: Candidate): string {
  const names = namesOf(verb).map((name) => `\`${name}\``).join(" / ");
  return verb.days === undefined ? names : `${names} (no call in ${verb.days} days across ${verb.sessions} sessions)`;
}

async function queueReviews(world: LearnerWorld, cuts: readonly CutGroup[], sessions: number): Promise<string[]> {
  if (cuts.length === 0) return [];
  const notHandedOver = await handedOver(world);
  const said: string[] = [];
  for (const { group, verbs } of cuts) {
    const fresh = notHandedOver(group, verbs);
    if (fresh.length === 0) continue;
    const increment = await workRecords(world.library).addIncrement({
      arc: world.arcs.cuts,
      ...reviewText(world, group, fresh, sessions),
      noneNeeded: "The review decides which of these verbs are cut, kept or merged, so no capability can be predicted before it has.",
    }, world.writer);
    said.push(`  Cut candidates in ${group} (${fresh.length}): ${increment.id} queued for a session to review.`);
  }
  return said;
}

function reviewText(world: LearnerWorld, group: string, verbs: readonly Candidate[], sessions: number): { title: string; objective: string; body: string } {
  const day = world.now.toISOString().slice(0, 10);
  const ranges = [...new Set(verbs.map(({ days }) => days ?? BARS.days))];
  const readings = ranges.map((days) => `\`storytree doors --days ${days}\``).join(" and ");
  const names = verbs.flatMap(namesOf).map((name) => `\`${name}\``).join(", ");
  const alone = verbs.some((verb) => verb.days === undefined) ? `A verb named alone was judged over ${BARS.days} days across ${sessions} sessions. ` : "";
  return {
    title: reviewTitle(group),
    objective: `Each of these is decided as cut, kept or merged, and the decision is built: ${names}.`,
    body: [
      `Queued by the doors learner in the friction drain on ${day} (ADR-1045 D6, ADR-1627 D2). This is a review for the session that takes it: no question has been raised, and you decide and build it.`,
      "",
      `Evidence, to ${day}. No call through either door reached these verbs in ${group}:`,
      ...verbs.map((verb) => `- ${namedOf(verb)}`),
      "",
      `${alone}A verb with a range of its own is named with that range and its sessions. Read the calls with ${readings}. Only verbs whose consumers are all agents are judged: neither a person nor the Mint box's watcher writes a line, so a verb either may call is never flagged. A verb one door leaves unused while the other carries its job is a door gap, never flagged. A verb both doors mount is listed as its command / its tool.`,
      "",
      "What to do:",
      "1. Check the evidence, including every accepted decision and standing process that names one of these verbs.",
      "2. Decide cut, keep or merge for each verb.",
      "3. Give a kept verb its own time range, or a base-set reason. A kept verb with neither comes back once its range has passed again after this review closes.",
      "4. Build what you decided.",
      "5. Retire or rehome the contracts of anything you cut, in the same plan change.",
      "",
      `When to ask Mick: only for an actual issue or discrepancy, for example evidence that conflicts, an accepted decision of his that says otherwise, or a person or user who relies on the verb ("Standing delegation" item 9, definition_d42095d5c9e8). Cutting a tool while its command stays is still his call (ADR-1090 D1). Otherwise this does not go to him (ADR-1627 D2, D3).`,
    ].join("\n"),
  };
}
