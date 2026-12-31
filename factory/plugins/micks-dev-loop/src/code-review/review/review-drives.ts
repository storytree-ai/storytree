import { statSync } from "node:fs";

import { holdsVoiceDoor } from "./hear.js";
import { elsewhere } from "./loop.js";
import type { DrivesBrief, DrivesReturn, Failed, Inconclusive, Main, OnMain, PassedDrive, TakenRow, Verdict } from "./review-types.js";

export const AWAITS = "awaits its drive agent";

export const AGENTIC = "agentic-user-acceptance-testing";

export function drivesBrief(rows: readonly TakenRow[]): DrivesBrief {
  const row = rows.at(-1)!;
  const open = row.reading === null ? undefined : new Set([...row.reading.verdicts.filter(({ verdict }) => verdict === "inconclusive"), ...(row.reading.faults ?? [])].map(({ guardrail }) => guardrail));
  const drives = (row.brief.guardrails ?? []).filter(({ id }) => open?.has(id) ?? true).map((drive) => {
    const main = mainFor(rows, drive.id);
    return main === undefined ? drive : { ...drive, main };
  });
  const factory = voiceFactory(row);
  return { project: row.brief.project, change: row.brief.change, review: row.iteration, ...(row.brief.mark === undefined ? {} : { commit: row.brief.mark.head }), ...(open === undefined ? {} : { answered: true as const }), ...(factory === undefined ? {} : { factory }), drives };
}

function voiceFactory({ brief }: TakenRow): string | undefined {
  return [brief.factory?.folder, ...(brief.also ?? []).map(({ folder }) => folder), ...(brief.checkouts ?? []).map(({ folder }) => folder)]
    .find((folder) => folder !== undefined && folder !== "" && holdsVoiceDoor(folder));
}

function heardFaults(guardrail: string, heard: unknown): string[] {
  const files: unknown[] = Array.isArray(heard) ? heard : [];
  if (files.length === 0) return [`drive ${guardrail} names no heard file: give the files quality hear saved, at least one`];
  return files.filter((file) => !holdsText(file)).map((file) => `drive ${guardrail} names heard file ${String(file)}, which is missing or empty`);
}

function holdsText(file: unknown): boolean {
  if (typeof file !== "string") return false;
  try {
    const held = statSync(file);
    return held.isFile() && held.size > 0;
  } catch {
    return false;
  }
}

function mainFor(rows: readonly TakenRow[], guardrail: string): Main | undefined {
  return unread(rows.slice(0, -1), guardrail);
}

export function unread(rows: readonly TakenRow[], guardrail: string): Main | undefined {
  for (const row of [...rows].reverse()) {
    const answer = (row.on_main ?? []).find((one) => one.guardrail === guardrail);
    if (answer !== undefined) return { pictures: answer.pictures, trace: answer.trace };
    if (["passed", "failed"].includes(verdictIn(row, guardrail)?.verdict ?? "")) return undefined;
  }
  return undefined;
}

export function driveRefusals(brief: DrivesBrief, row: TakenRow, answers: DrivesReturn, traces: ReadonlyMap<string, string> = new Map()): string[] {
  if (answers.review !== brief.review) return [`${answers.review === undefined ? "the answers name no review" : `the answers are for review ${answers.review}`}, and the latest review taken is review ${brief.review}`];
  const answered = row.reading !== null;
  if (answered && brief.drives.length === 0) return [`review ${brief.review} is already answered: a later review's drive is answered on its own`];
  const problems: string[] = [];
  const given = Array.isArray(answers.drives) ? answers.drives : [];
  const ids = given.map(({ guardrail }) => guardrail);
  if (answered && given.length === 0) problems.push(`no drive is answered: answer at least one of those review ${brief.review} left open`);
  for (const { id } of brief.drives) {
    const times = ids.filter((one) => one === id).length;
    if (times === 0 && !answered) problems.push(`drive ${id} is in the brief and the drive agent does not answer it`);
    if (times > 1) problems.push(`drive ${id} is answered ${times} times`);
  }
  for (const id of new Set(ids)) {
    if (brief.drives.some((drive) => drive.id === id)) continue;
    problems.push(answered && row.brief.guardrails?.some((drive) => drive.id === id) ? `drive ${id} is already answered: review ${brief.review} judged it passed or failed` : `drive ${id} is not in the brief`);
  }
  for (const answer of given) {
    const { guardrail, minutes } = answer;
    const words = brief.drives.some((drive) => drive.id === guardrail && drive.words !== undefined);
    const heard = (answer as { readonly heard?: unknown }).heard;
    if (heard !== undefined && !words) problems.push(`drive ${guardrail} gives heard text: only a drive of a line of the owner's words is judged from what was heard`);
    if (heard !== undefined && words) problems.push(...heardFaults(guardrail, heard));
    if (words && !(typeof minutes === "number" && minutes > 0)) problems.push(`drive ${guardrail} gives no minutes: give the minutes it took, a number above zero`);
    if ("fault" in answer && !("verdict" in answer)) {
      if (typeof answer.fault !== "string" || answer.fault.trim() === "") problems.push(`drive ${guardrail} could not run and the drive agent does not say why`);
      continue;
    }
    if ("fault" in answer) problems.push(`drive ${guardrail} gives a verdict and a fault: it ran, or it could not run, not both`);
    const { verdict, why, pictures, trace, onMain } = answer as Extract<DrivesReturn["drives"][number], { verdict: Verdict }>;
    if (!(["passed", "failed", "inconclusive"] as unknown[]).includes(verdict)) problems.push(`drive ${guardrail} is judged ${JSON.stringify(verdict)}: a drive is judged passed, failed or inconclusive`);
    if ((verdict === "failed" || verdict === "inconclusive") && (why ?? "").trim() === "") problems.push(`drive ${guardrail} is judged ${verdict} and the drive agent does not say why`);
    if (!(words && heard !== undefined) && (!Array.isArray(pictures) || !pictures.some((picture) => typeof picture === "string" && picture.trim() !== ""))) problems.push(`drive ${guardrail} names no picture: save at least one of what you saw`);
    if (typeof trace !== "string" || trace.trim() === "") problems.push(`drive ${guardrail} gives no action trace: give what you did, step by step, or the file it is saved in`);
    if (/check-app-linux/.test(traces.get(guardrail) ?? "") && !/runCapture|withCapture|captureSequence|fakeBridge|liveAnswers|\b(click|hover|press)/i.test(traces.get(guardrail)!)) problems.push(`drive ${guardrail}'s trace only runs check-app-linux, the generic smoke launch, which is never a drive: drive to the state nearest the change and click through it, or answer could not run with the fault`);
    const main = brief.drives.find((drive) => drive.id === guardrail)?.main;
    if (onMain !== undefined && main === undefined && brief.drives.some((drive) => drive.id === guardrail)) problems.push(`drive ${guardrail} has no replay on main: "onMain" is said only of a drive the session answered on main`);
    if (onMain !== undefined && typeof onMain !== "boolean") problems.push(`drive ${guardrail}'s "onMain" is ${JSON.stringify(onMain)}: say true or false`);
    if (main !== undefined && verdict === "failed" && onMain === undefined) problems.push(`drive ${guardrail} is judged failed and the drive agent does not say whether main's replay shows it too: give "onMain" true or false`);
  }
  return problems;
}

function verdictIn(row: TakenRow, guardrail: string): { verdict: Verdict; why?: string; pictures: readonly string[]; heard?: readonly string[]; onMain?: { readonly accepted: boolean } } | undefined {
  const read = row.reading?.verdicts.find((one) => one.guardrail === guardrail);
  if (read !== undefined) return { ...read, pictures: read.evidence.pictures, ...(read.evidence.heard === undefined ? {} : { heard: read.evidence.heard }) };
  const answer = (row.taken.guardrails ?? []).find((one) => one.guardrail === guardrail);
  return answer !== undefined && "passed" in answer ? { verdict: answer.passed ? "passed" : "failed", ...(answer.why === undefined ? {} : { why: answer.why }), pictures: answer.pictures } : undefined;
}

function faultIn(row: TakenRow, guardrail: string): string | undefined {
  const recorded = row.reading?.faults?.find((one) => one.guardrail === guardrail);
  if (recorded !== undefined) return recorded.fault;
  const answer = (row.taken.guardrails ?? []).find((one) => one.guardrail === guardrail);
  return answer !== undefined && "fault" in answer ? answer.fault : undefined;
}

export function failedIn(row: TakenRow): (readonly string[])[] {
  return (row.brief.guardrails ?? []).flatMap(({ id }) => {
    const verdict = verdictIn(row, id);
    return verdict?.verdict === "failed" ? [verdict.heard === undefined ? verdict.pictures : []] : [];
  });
}

export function passedIn(row: TakenRow): PassedDrive[] {
  return (row.brief.guardrails ?? []).flatMap(({ id }) => {
    const verdict = verdictIn(row, id);
    return verdict?.verdict === "passed" ? [{ guardrail: id, review: row.iteration, pictures: verdict.pictures, ...(verdict.heard === undefined ? {} : { heard: verdict.heard }) }] : [];
  });
}

export function driveStates(rows: readonly TakenRow[], change: string, carry = false): { failed: Failed[]; inconclusive: Inconclusive[]; onMain: OnMain[] } {
  const latest = rows.at(-1);
  const failed: Failed[] = [];
  const inconclusive: Inconclusive[] = [];
  const onMain: OnMain[] = [];
  for (const { id: guardrail } of latest?.brief.guardrails ?? []) {
    const fault = faultIn(latest!, guardrail);
    if (!carry && fault === undefined && verdictIn(latest!, guardrail) === undefined) {
      inconclusive.push({ guardrail, why: AWAITS });
      continue;
    }
    let decided: ReturnType<typeof verdictIn>;
    for (const row of rows) {
      const verdict = verdictIn(row, guardrail);
      if (verdict !== undefined && verdict.verdict !== "inconclusive") decided = verdict;
    }
    if (decided?.verdict === "failed" && decided.onMain?.accepted === true) onMain.push({ guardrail, why: decided.why ?? "" });
    else if (decided?.verdict === "failed") failed.push({ guardrail, why: decided.why ?? "", ...(decided.heard === undefined && elsewhere(change, decided.pictures) ? { elsewhere: true as const } : {}) });
    else if (fault !== undefined) inconclusive.push({ guardrail, why: fault, fault: true });
    else {
      const verdict = verdictIn(latest!, guardrail);
      if (verdict === undefined) inconclusive.push({ guardrail, why: AWAITS });
      else if (verdict.verdict === "inconclusive") inconclusive.push({ guardrail, why: verdict.why ?? "the drive agent could not tell" });
    }
  }
  return { failed, inconclusive, onMain };
}
