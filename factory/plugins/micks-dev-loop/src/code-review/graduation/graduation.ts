import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import { checks, onTrial, type Check, type Graduated } from "../checks/checks.js";
import { GRADUATED_CHECKS, graduatedChecks } from "../graduated/graduated.js";
import { unsliced, type HitRow, type Ledger, type RunRow } from "../ledger/ledger.js";

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

async function graduatedOf(library: Library, id: string): Promise<Graduated[]> {
  const check = await library.get(id);
  if (check === null || check.type !== "check") throw new Error(`${id} is not a live quality control check.`);
  return [...((check.fields as { graduated?: Graduated[] }).graduated ?? [])];
}

export async function graduate(library: Library, id: string, graduated: Pick<Graduated, "part" | "enforcedBy" | "whole" | "arc">, at = new Date()): Promise<void> {
  if (!(GRADUATED_CHECKS as readonly string[]).includes(graduated.enforcedBy)) {
    throw new Error(`Architecture checks has no graduated check "${graduated.enforcedBy}"; it has ${GRADUATED_CHECKS.join(", ")}.`);
  }
  if (graduated.part.trim() === "") throw new Error("Name the part of the check that graduated.");
  await library.inOneWrite(async () => {
    const earlier = await graduatedOf(library, id);
    await library.editNote(id, { graduated: [...earlier, {
      part: graduated.part, enforcedBy: graduated.enforcedBy, ...(graduated.whole ? { whole: true } : {}),
      trial: dayOf(at), ...(graduated.arc === undefined ? {} : { arc: graduated.arc }),
    }] });
  });
}

export async function strike(library: Library, id: string, part: string, at = new Date()): Promise<void> {
  await library.inOneWrite(async () => {
    const parts = await graduatedOf(library, id);
    const index = parts.findIndex((one) => one.part === part && onTrial(one));
    if (index === -1) {
      const trials = parts.filter(onTrial).map((one) => `"${one.part}"`);
      throw new Error(`${id} has no part "${part}" on trial${trials.length === 0 ? "" : `; on trial: ${trials.join(", ")}`}.`);
    }
    parts[index] = { ...parts[index]!, struck: dayOf(at) };
    await library.editNote(id, { graduated: parts });
  });
}

export type GraduatedFindings =
  | { readonly ran: true; readonly checks: readonly { readonly check: string; readonly hits: readonly { readonly file: string; readonly line: number; readonly found: string; readonly part?: string }[] }[] }
  | { readonly ran: false; readonly reason: string };

export async function graduatedFindings(library: Library, checkout: string, also: readonly string[] = [], base?: string): Promise<GraduatedFindings> {
  const trips: Extract<ReturnType<typeof graduatedChecks>, { ran: true }>["trips"][number][] = [];
  for (const folder of [checkout, ...also]) {
    const report = graduatedChecks(folder, folder === checkout ? base : undefined);
    if (!report.ran) return also.length === 0 ? report : { ran: false, reason: `in ${folder}: ${report.reason}` };
    trips.push(...report.trips);
  }
  const report = { trips };
  const found: { check: string; hits: { file: string; line: number; found: string; part: string }[] }[] = [];
  for (const check of await checks(library)) {
    if (check.graduated === undefined) continue;
    const hits = check.graduated.flatMap(({ part, enforcedBy }) => report.trips
      .filter((trip) => trip.check === enforcedBy)
      .map(({ file, line, helper }) => ({ file, line, found: `Architecture checks' ${enforcedBy}: ${part}${helper === undefined ? "" : `; use @storytree/test-waits' ${helper}`}`, part })));
    found.push({ check: check.id, hits });
  }
  return { ran: true, checks: found };
}

export function stillAsked<T extends { readonly graduated?: readonly Graduated[] }>(live: readonly T[]): T[] {
  return live.filter(({ graduated = [] }) => !(graduated.some(({ whole }) => whole) && !graduated.some(onTrial)));
}

export function graduatedPartLines(check: { readonly graduated?: readonly Graduated[] }): string[] {
  return (check.graduated ?? []).map((part) => (onTrial(part)
    ? `    On trial beside Architecture checks' ${part.enforcedBy}: ${part.part}. Judge it with the rest of the check, and give each hit that falls under it "part": ${JSON.stringify(part.part)}.`
    : `    Not yours to judge: Architecture checks' ${part.enforcedBy} checks ${part.part}.`));
}

export function trialParts(check: { readonly graduated?: readonly Graduated[] } | undefined): string[] {
  return (check?.graduated ?? []).filter(onTrial).map(({ part }) => part);
}

export function graduatedRan(graduated: GraduatedFindings | undefined, packages: readonly string[], packageOf: (file: string) => string, kept: (hit: { file: string; line: number }) => boolean = () => true) {
  return (graduated?.ran ? graduated.checks : []).map(({ check, hits }) => ({
    check, foundBy: "graduated" as const,
    hits: hits.map(({ file, line, found, part }) => ({ package: packageOf(file), file, line, found, ...(part === undefined ? {} : { part }) })).filter((hit) => packages.includes(hit.package) && kept(hit)),
  }));
}

export function graduatedNotRun(graduated: GraduatedFindings | undefined): { graduatedNotRun?: string } {
  return graduated !== undefined && !graduated.ran ? { graduatedNotRun: graduated.reason } : {};
}

export function graduatedNotRunLines(reason: string | undefined): string[] {
  return reason === undefined ? [] : [`  Architecture checks' graduated checks did not run, so nothing of theirs is recorded: ${reason}`];
}

export const STRIKE_BAR = { agreed: 3, changes: 3, days: 14 } as const;

const NEAR = 2;

const DAY = 86_400_000;

const NO_CODE = /^(?:[\p{P}\s]*|\s*(?:\/\/|\/\*|\*|#(?=\s|$)).*)$/u;

type CitedHit = { readonly file?: string; readonly line?: number; readonly part?: string; readonly found?: string };

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

const NAMED = /(?<![\w$])(?:[A-Za-z_$][\w$]*(?=\()|[_$]*[a-z][\w$]*[A-Z][\w$]*)/g;

const IMPORTS = /^[ \t]*import\b(?:[\w$ \t,*]*\{[^{}]*\})?.*$/gm;

const nearest = (hits: readonly { readonly line: number }[], to: number) => hits.reduce((a, b) => (Math.abs(b.line - to) < Math.abs(a.line - to) ? b : a)).line;

export function relocateMiscited<T extends { readonly checks: readonly { readonly check: string; readonly hits?: readonly CitedHit[] }[] }>(
  review: T, graduated: GraduatedFindings, folders: readonly string[],
): { review: T; lines: string[] } {
  if (!graduated.ran || !Array.isArray(review?.checks)) return { review, lines: [] };
  const lines: string[] = [];
  const textOf = (file: string) => {
    const folder = folders.find((one) => existsSync(path.join(one, file)));
    return folder === undefined ? undefined : readFileSync(path.join(folder, file), "utf8").replace(/\r?\n$/, "").split(/\r?\n/);
  };
  const miscited = (check: string, hit: CitedHit) => {
    if (hit?.part === undefined || typeof hit.file !== "string" || typeof hit.line !== "number" || !Number.isInteger(hit.line)) return undefined;
    const { file, part, line: cites } = hit;
    const theirs = (graduated.checks.find((one) => one.check === check)?.hits ?? []).filter((one) => one.file === file && one.part === part);
    if (cites < 1 || theirs.length === 0 || theirs.some(({ line }) => Math.abs(line - cites) <= NEAR)) return undefined;
    const text = textOf(file);
    if (text === undefined) return undefined;
    const quoted = [...(hit.found ?? "").matchAll(/`([^`]+)`/g)].map(([, code]) => squash(code!));
    return { file, part, cites, theirs, text, cited: text[cites - 1], quoted };
  };
  const moved = (check: string, hit: CitedHit, why: string, to: number) => {
    lines.push(`  Moved ${check}'s hit on "${hit.part}" from ${hit.file}:${hit.line}, ${why}, to line ${to}, where its graduated check hit (ADR-1281 D2).`);
    return { ...hit, line: to };
  };
  const checks = review.checks.map((answer) => (!Array.isArray(answer?.hits) ? answer : { ...answer, hits: (answer.hits as readonly CitedHit[]).map((hit) => {
    const miss = miscited(answer.check, hit);
    if (miss?.cited === undefined) return hit;
    const { cites, theirs, text, cited, quoted } = miss;
    const holds = (line: string) => quoted.some((code) => squash(line).includes(code));
    const empty = NO_CODE.test(cited);
    if (!empty && (quoted.length === 0 || holds(cited))) return hit;
    const candidates = empty ? theirs : theirs.filter(({ line }) => holds(text[line - 1] ?? ""));
    if (candidates.length === 0) return hit;
    return moved(answer.check, hit, empty ? "a line holding no code" : "a line not holding the code its finding quotes", nearest(candidates, cites));
  }) }));
  for (const answer of checks) {
    if (!Array.isArray(answer?.hits)) continue;
    const hits = answer.hits as CitedHit[];
    for (const [index, hit] of hits.entries()) {
      const miss = miscited(answer.check, hit);
      if (miss === undefined || (miss.cited !== undefined && miss.quoted.length > 0)) continue;
      const { file, part, cites, theirs, text, cited } = miss;
      const names: readonly string[] = hit.found?.match(NAMED) ?? [];
      const holds = (line: string) => (line.match(/[\w$]+/g) ?? []).some((word) => names.includes(word));
      const code = text.join("\n").replace(IMPORTS, (statement) => statement.replace(/.+/g, "")).split("\n");
      if (code.slice(Math.max(0, cites - 1 - NEAR), cites + NEAR).some(holds)) continue;
      const matched = checks.filter((one) => one?.check === answer.check).flatMap((one) => (Array.isArray(one.hits) ? (one.hits as readonly CitedHit[]) : []))
        .filter((one) => one?.file === file && one.part === part);
      const candidates = theirs.filter(({ line }) => holds(text[line - 1] ?? "") && !matched.some((one) => Math.abs((one.line ?? Number.NaN) - line) <= NEAR));
      if (candidates.length === 0) continue;
      hits[index] = moved(answer.check, hit, cited === undefined ? "a line past the file's end" : "a line with none of the code its finding names within two lines", nearest(candidates, cites));
    }
  }
  return { review: { ...review, checks }, lines };
}

export interface Place {
  readonly review: string;
  readonly change: string;
  readonly file: string;
  readonly line: number;
  readonly found?: string;
  readonly hits: readonly number[];
}

export interface Trial {
  readonly check: string;
  readonly part: string;
  readonly enforcedBy: string;
  readonly trial: string;
  readonly struck?: string;
  readonly started: string;
  readonly days: number;
  readonly agreed: number;
  readonly changes: number;
  readonly falseAlarms: number;
  readonly leaks: readonly Place[];
  readonly proposed: boolean;
  readonly triage: boolean;
}

function lastAt(hits: readonly HitRow[]): HitRow[] {
  const places = new Map<string, HitRow>();
  for (const hit of [...hits].sort((a, b) => a.id - b.id)) places.set(`${hit.change ?? ""}\u0000${hit.file}\u0000${hit.line}`, hit);
  return [...places.values()];
}

const placeOf = (hit: HitRow, review: string, hits: readonly number[]): Place => ({ review, change: hit.change ?? hit.review, file: hit.file, line: hit.line, ...(hit.found === undefined ? {} : { found: hit.found }), hits });

export function countTrial(check: string, part: Graduated, rows: { readonly runs: readonly RunRow[]; readonly hits: readonly HitRow[] }, now = new Date()): Trial {
  const day = part.trial!;
  const from = Date.parse(`${day}T00:00:00Z`);
  const ran = new Map<string, number>();
  for (const run of rows.runs) {
    const at = Date.parse(run.at);
    if (run.check === check && run.foundBy === "graduated" && at >= from) ran.set(run.review, Math.min(at, ran.get(run.review) ?? at));
  }
  const under = rows.hits
    .flatMap((hit) => (hit.graduatedPart === undefined ? [hit] : [hit, { ...hit, part: hit.graduatedPart, foundBy: "graduated" as const }]))
    .filter((hit) => hit.check === check && hit.part === part.part && (ran.has(hit.review) || hit.graduatedPart === part.part));
  const dated = (hit: HitRow) => ran.get(hit.review) ?? Date.parse(hit.at);
  const reviewer = lastAt(under.filter(({ foundBy }) => foundBy === "reviewer"));
  const deterministic = lastAt(under.filter(({ foundBy }) => foundBy === "graduated"));
  const earliest = new Map<HitRow, HitRow>(reviewer.concat(deterministic).map((hit) => [hit, under
    .filter((one) => one.change === hit.change && one.file === hit.file && one.line === hit.line && one.foundBy === hit.foundBy)
    .reduce((a, b) => (dated(b) < dated(a) ? b : a))]));
  const first = new Map<HitRow, number>([...earliest].map(([hit, one]) => [hit, dated(one)]));
  const accepted = (hit: HitRow) => hit.answer === "rejected" && hit.accepted;
  const agrees = (hit: HitRow) => deterministic.some((other) => unsliced(other.change ?? other.review) === unsliced(hit.change ?? hit.review) && other.file === hit.file && Math.abs(other.line - hit.line) <= NEAR);
  const leaked = reviewer.filter((hit) => !accepted(hit) && !agrees(hit)).sort((a, b) => first.get(a)! - first.get(b)!);
  const restart = leaked.length === 0 ? undefined : first.get(leaked.at(-1)!)!;
  const since = (hit: HitRow) => (restart === undefined ? first.get(hit)! >= from : first.get(hit)! > restart);
  const agreed = reviewer.filter((hit) => since(hit) && agrees(hit));
  const falseAlarms = deterministic.filter((hit) => since(hit) && accepted(hit)).length;
  const started = restart ?? from;
  const days = Math.max(0, Math.floor((now.getTime() - started) / DAY));
  const changes = new Set(agreed.map((hit) => unsliced(hit.change ?? hit.review))).size;
  return {
    check, part: part.part, enforcedBy: part.enforcedBy, trial: day, ...(part.struck === undefined ? {} : { struck: part.struck }),
    started: new Date(started).toISOString(), days, agreed: agreed.length, changes, falseAlarms, leaks: leaked.map((hit) => placeOf(hit, earliest.get(hit)!.review, under
      .filter((one) => one.foundBy === "reviewer" && one.change === hit.change && one.file === hit.file && one.line === hit.line).map(({ id }) => id))),
    proposed: part.struck === undefined && agreed.length >= STRIKE_BAR.agreed && changes >= STRIKE_BAR.changes && days >= STRIKE_BAR.days,
    triage: falseAlarms > agreed.length,
  };
}

export async function trials(library: Library, ledger: Pick<Ledger, "rows">, now = new Date()): Promise<Trial[]> {
  const live = (await checks(library)).filter(({ graduated = [] }) => graduated.some(({ trial }) => trial !== undefined));
  if (live.length === 0) return [];
  const rows = await ledger.rows(library.name);
  return live.flatMap((check: Check) => (check.graduated ?? []).filter(({ trial }) => trial !== undefined).map((part) => countTrial(check.id, part, rows, now)));
}

export function trialsText(reading: readonly Trial[]): string[] {
  if (reading.length === 0) return [];
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  return [
    `Graduated parts on trial beside the reviewer (ADR-1281): the strike is proposed at ${STRIKE_BAR.agreed} agreed catches in ${STRIKE_BAR.changes} changes over ${STRIKE_BAR.days} days with no leak since the trial last started; each place (change, file, line) counts once, by its last answer, where its answers differ across reviews.`,
    ...reading.flatMap((trial) => {
      const head = `  ${trial.check}  ${trial.enforcedBy}: ${trial.part}  ${trial.struck === undefined ? `on trial since ${trial.trial}` : `struck ${trial.struck}, trial from ${trial.trial}`}`;
      const counts = `    ${plural(trial.days, "day")} since the trial last started: ${plural(trial.agreed, "agreed catch", "agreed catches")} in ${plural(trial.changes, "change")}, ${plural(trial.falseAlarms, "false alarm")}, ${plural(trial.leaks.length, "leak")} since ${trial.trial}`;
      const last = trial.leaks.at(-1);
      const short = [
        trial.agreed < STRIKE_BAR.agreed ? plural(STRIKE_BAR.agreed - trial.agreed, "more agreed catch", "more agreed catches") : undefined,
        trial.changes < STRIKE_BAR.changes ? plural(STRIKE_BAR.changes - trial.changes, "more change") : undefined,
        trial.days < STRIKE_BAR.days ? plural(STRIKE_BAR.days - trial.days, "more day") : undefined,
      ].filter((one) => one !== undefined);
      return [
        head, counts,
        ...(last === undefined ? [] : [`    restarted ${trial.started.slice(0, 10)} by a leak at ${last.change} ${last.file}:${last.line}`]),
        ...(trial.struck !== undefined ? [] : trial.proposed
          ? [`    Bar met: propose the owner's strike, \`storytree quality graduate ${trial.check} --strike --part ${JSON.stringify(trial.part)}\`.`]
          : [`    Not yet at the bar: ${short.join(", ")}.`]),
        ...(trial.triage ? ["    More false alarms than agreed catches: a reason to triage the check (ADR-1677 D1)."] : []),
      ];
    }),
  ];
}

const GRADUATED_CHECKS_CAPABILITY = "22 · Graduated checks";

const leakExample = (trial: Trial, where: string) => `Leaked past Architecture checks' ${trial.enforcedBy} on trial (${trial.part}): ${where}`;

const recordsPlace = (example: string) => (line: string) => line === example || line.startsWith(`${example}: `);

const partOnTrial = (trial: Trial) => `Part on trial: ${trial.enforcedBy}, part of ${trial.check}: "${trial.part}"`;

const placePrefix = (where: string) => `- ${where}, review `;

const listedPlaces = (body: string) => body.split("\n").filter((line) => line.startsWith("- "));

const triageBody = (trial: Trial, place: string) => [
  `Architecture checks' ${trial.enforcedBy}, on trial for part of ${trial.check}, missed each place listed here: the reviewer tagged it under that part on a review where the check ran and did not hit it. The trial restarted, and the place is in the check's examples (ADR-1281 D4).`,
  "What is the root cause? Can code remove it (a shared helper, a fixture, a safer function)? Was the check's claim already right? Is the check worth keeping?",
  "This may end in a fix in shared code, a narrower claim, the check removed, or nothing when the claim was already right (ADR-1677 D1). Widening the check needs Mick's yes to a question (ADR-1668).",
  partOnTrial(trial),
  place,
].join("\n\n");

async function openTriages(library: Library, trial: Trial) {
  const line = partOnTrial(trial);
  return (await workRecords(library).listIncrements()).filter(({ fields }) => fields.status !== "closed" && fields.body.split(/\r?\n/).includes(line));
}

async function putOnTriage(library: Library, trial: Trial, place: string): Promise<string> {
  const [open] = await openTriages(library, trial);
  if (open !== undefined) {
    await workRecords(library).editIncrement(open.id, (stored) => ({ body: `${stored.body}\n${place}` }));
    return `the place joins ${open.id}, its open triage`;
  }
  const arc = (await graduatedOf(library, trial.check)).find(({ part }) => part === trial.part)?.arc;
  if (arc === undefined) return "no arc is named on the part, so no increment is parked: name one with `storytree quality graduate --arc`";
  const capability = (await library.list("capability")).find(({ fields }) => (fields as { title?: string }).title === GRADUATED_CHECKS_CAPABILITY);
  const prediction = capability === undefined
    ? { capabilities: [], noneNeeded: `The plan has no capability titled "${GRADUATED_CHECKS_CAPABILITY}", the graduated checks' own, for this triage to name.` }
    : {
      capabilities: [capability.id],
      waits: (await workRecords(library).listIncrements())
        .filter(({ fields }) => fields.status !== "closed" && ((fields as { capabilities?: string[] }).capabilities ?? []).includes(capability.id))
        .map(({ id }) => ({ on: id, reason: `${GRADUATED_CHECKS_CAPABILITY} is one increment's at a time: this one touches the same checks.` })),
    };
  const increment = await workRecords(library).addIncrement({
    arc, title: `The check ${trial.enforcedBy} on trial missed a place: what is the root cause, and is the check worth keeping?`,
    objective: `Find the root cause of what Architecture checks' ${trial.enforcedBy} missed, and whether the check is worth keeping (ADR-1677 D1).`,
    body: triageBody(trial, place),
    ...prediction,
  } as never);
  return `${increment.id}, its open triage, is queued on ${arc}`;
}

export async function restartOnLeaks(library: Library, ledger: Pick<Ledger, "rows">, settled: readonly number[], now = new Date()): Promise<string[]> {
  const lines: string[] = [];
  for (const trial of await trials(library, ledger, now)) {
    if (trial.struck !== undefined) continue;
    for (const place of trial.leaks.filter(({ hits }) => hits.some((id) => settled.includes(id)))) {
      const where = `${place.change} ${place.file}:${place.line}`;
      const record = await library.get(trial.check);
      const examples = (record?.fields as { examples?: string } | undefined)?.examples;
      const recorded = leakExample(trial, where);
      if (examples?.split("\n").some(recordsPlace(recorded))) continue;
      const found = place.found === undefined ? "" : `: ${squash(place.found)}`;
      const example = `${recorded}${found}`;
      await library.editNote(trial.check, { examples: examples === undefined ? example : `${examples}\n${example}` });
      const line = `${placePrefix(where)}${place.review}${found}`;
      let triaged: string;
      try {
        triaged = await putOnTriage(library, trial, line);
      } catch (error) {
        triaged = `the restart's queueing was refused (${error instanceof Error ? error.message : String(error)}), so the answer stands, the place is in the check's examples and it is on no triage`;
      }
      lines.push(`  Leak: ${trial.check}'s part on trial "${trial.part}" missed ${place.file}:${place.line}; its trial restarts, the place is in the check's examples, and ${triaged}.`);
    }
  }
  return lines;
}

export async function undoLeaks(library: Library, ledger: Pick<Ledger, "rows">, accepted: readonly number[], now = new Date()): Promise<string[]> {
  if (accepted.length === 0) return [];
  const { hits } = await ledger.rows(library.name);
  const lines: string[] = [];
  for (const trial of await trials(library, ledger, now)) {
    if (trial.struck !== undefined) continue;
    for (const hit of hits.filter(({ id, check, part, foundBy }) => accepted.includes(id) && check === trial.check && part === trial.part && foundBy === "reviewer")) {
      const change = hit.change ?? hit.review;
      if (trial.leaks.some((place) => place.change === change && place.file === hit.file && place.line === hit.line)) continue;
      const where = `${change} ${hit.file}:${hit.line}`;
      const example = leakExample(trial, where);
      const examples = (((await library.get(trial.check))?.fields as { examples?: string } | undefined)?.examples ?? "").split("\n");
      const isThisPlace = recordsPlace(example);
      const kept = examples.filter((line) => !isThisPlace(line));
      if (kept.length === examples.length) continue;
      await library.editNote(trial.check, { examples: kept.every((line) => line === "") ? undefined : kept.join("\n") });
      const prefix = placePrefix(where);
      const open = (await openTriages(library, trial)).find(({ fields }) => fields.body.split("\n").some((line) => line.startsWith(prefix)));
      let left = "";
      if (open !== undefined) {
        const edited = await workRecords(library).editIncrement(open.id, (stored) => ({ body: stored.body.split("\n").filter((line) => !line.startsWith(prefix)).join("\n") }));
        if (listedPlaces(edited!.fields.body).length > 0) {
          left = ` and its place leaves ${open.id}, which stays open with the places left`;
        } else {
          await workRecords(library).closeIncrement(open.id, { disposition: "withdrawn", note: `The rejection of hit ${hit.id} was accepted, so ${where} did not leak past "${trial.part}" (ADR-1281 D4).` });
          left = ` and ${open.id} is withdrawn`;
        }
      }
      lines.push(`  Leak undone: ${trial.check}'s part on trial "${trial.part}" at ${hit.file}:${hit.line} was not a leak (hit ${hit.id}'s rejection accepted); its line leaves the check's examples${left}.`);
    }
  }
  return lines;
}
