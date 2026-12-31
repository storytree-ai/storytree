import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { graduatedFindings, relocateMiscited, restartOnLeaks, undoLeaks } from "../graduation/graduation.js";
import { drillChange, openLedger, sliceChange } from "../ledger/ledger.js";
import { briefWithReports } from "../weakening/brief.js";
import { takenWithReports } from "../weakening/weakening.js";
import { AGENT, AGENT_WRITES, type DefineTool } from "../tools.js";
import { refusePlanInputs } from "../verb-parts.js";
import { refuseUnlisted } from "./review-contracts.js";
import { ONE_READ, readable } from "./review-reading.js";
import { briefText, claimingWriters, drivesPrompt, drivesText, evidenceText, factoryHalf, falseAlarmText, factoryPlugins, heldRef, onMainText, openReviews, recordDrives, takenText, testEvidence, worktreeChange, type Brief, type DrivesReturn, type ReviewReturn } from "./review.js";

const reviewReturn = z.object({
  review: z.number().int().optional().describe("The review it answers, as its brief numbers it: a return naming none, or another, is refused"),
  checks: z.array(z.object({ check: z.string(), tripped: z.boolean().optional(), unverified: z.string().optional().describe("Why the check could not be run, given in place of tripped and hits"), drives: z.array(z.string()).optional().describe("Beside unverified only: the ids of the brief's drives whose passing would answer the check, each one that would show the surface it asks about"), hits: z.array(z.object({
    file: z.string().optional().describe("The file the hit is in; a plan hit names none"), line: z.number().optional().describe("The line the hit is on; a plan hit names none"), found: z.string(),
    part: z.string().optional().describe("The check's part on trial the hit falls under, as the brief names it, when it does; for a plan hit, the part of the plan it is on: body, contracts, capabilities, rules, waits or done"),
    to: z.string().optional().describe("For an out-of-kind hit: the agent it goes to, builder or test-writer; for a plan hit, the planner, or left out"),
  })).optional() })).describe("Every check in the brief: tripped or not, and where tripped each file, line, what was found, and the part on trial it falls under; or unverified, and why it could not be run"),
  contracts: z.array(z.object({
    contract: z.string(), met: z.boolean().optional().describe("Whether the change does what the contract says; never given by the test slice's return"), why: z.string().optional(),
    touched: z.boolean().optional().describe("Whether the change touches the contract: adds or rewords it, or changes code under it; required when met"),
    test: z.string().optional().describe("For a touched contract met: the test covering the changed behaviour, as <file> › <title>"),
    at: z.object({ file: z.string(), line: z.number() }).optional().describe("For a touched contract met that no test covers: the changed line, taken as a hit asking for a test"),
  })).describe("Each contract the brief requires an answer on, and any other you find the change touches (test slice) or bears on (code slice): met or not, why not, and, when met, whether the change touches it and the test that covers it"),
  rejections: z.array(z.object({ hit: z.number(), accepted: z.boolean(), why: z.string().optional().describe("Why the reason is accepted, checked against the diff or the contracts: required when accepted, and a return accepting one without it is refused") })).optional().describe("Each rejection the brief asks to judge: whether its reason is accepted, and why for each one accepted"),
  guardrails: z.array(z.unknown()).optional().describe("Leave out: the reviewer drives none of the drives its brief lists, so a return giving any is refused; a drive agent drives and judges them"),
});

const drivesReturn = z.object({
  review: z.number().int().describe("The review it answers, as the drives brief numbers it"),
  drives: z.array(z.object({
    guardrail: z.string(), verdict: z.enum(["passed", "failed", "inconclusive"]).optional().describe("Passed, failed or inconclusive; absent for a drive that could not run"),
    why: z.string().optional().describe("Why, when failed or inconclusive"),
    pictures: z.array(z.string()).optional().describe("The pictures the verdict was judged from: at least one"),
    heard: z.array(z.string()).optional().describe("Of a drive of a line of the owner's words judged from what he would hear: the files quality hear saved, in place of pictures"),
    trace: z.string().optional().describe("What the drive agent did, step by step, or the file it is saved in"),
    onMain: z.boolean().optional().describe("Of a drive with a replay on main judged failed: true only when every failure found shows in main's replay too"),
    fault: z.string().optional().describe("For a drive that could not run: why, in place of a verdict"),
    minutes: z.number().optional().describe("Of a drive of a line of the owner's words, a fault included: the minutes it took, above zero"),
  })).describe("An answer on each drive in the drives brief; of an already answered review, on one or more of them"),
});

const slice = z.enum(["code", "test", "plan"]).optional().describe("Review one slice of the change: test, its test code alone, by the test reviewer; code, every other path, by the code reviewer; plan, the increment's plan alone, by the plan reviewer, with no diff or worktree. With none, the whole change");

function changeOf(increment: string, drill: boolean | undefined, sliced: "code" | "test" | "plan" | undefined, worktree?: string): string {
  const change = drill === true ? drillChange(increment, worktree) : increment;
  return sliced === undefined ? change : sliceChange(change, sliced);
}

function withHalf(factory: string, increment: string, drill: boolean | undefined, worktree: string | undefined, also: readonly string[] = []): string[] {
  const half = drill === true ? undefined : factoryHalf(factory, increment, [...(worktree === undefined ? [] : [worktree]), ...also]);
  return half === undefined ? [...also] : [...also, half];
}

function served(brief: Brief, text: string): string {
  const path = join(tmpdir(), `qa-served-${`${brief.project}-${brief.change}-${brief.iteration}`.replace(/[^A-Za-z0-9_-]+/g, "-")}.txt`);
  const held = readable(text, path);
  if (held.length > ONE_READ) writeFileSync(path, held);
  return held;
}

export function reviewTools(define: DefineTool): void {
  define("quality_brief", "Issue the next review's brief for an increment's change: its diff against the default branch origin names (origin/main when it names none, and the local default branch in a repository with no origin/main), the contracts of the capabilities it names and every live check. Give the diff, or the worktree whose branch is the change.", z.object({
    increment: z.string().min(1).describe("The increment whose change is reviewed"),
    diff: z.string().optional().describe("The change's diff against its default branch, as git diff gives it"),
    worktree: z.string().optional().describe("The worktree whose branch is the change, to read the diff from"),
    also: z.array(z.string().min(1)).optional().describe("Each checkout outside the project whose branch is the change's other half, as an increment landing in storytree and the factory repo has: its diff is listed beside the change's"),
    drill: z.boolean().optional().describe("The review is a red-team drill's on a planted defect: kept apart from the increment's own reviews and out of the live readings"),
    slice,
  }), async ({ increment, diff, worktree, also, drill, slice: sliced }, { library, storytree, project, log, folder }) => {
    if (sliced === "plan") {
      refusePlanInputs({ diff, checkout: worktree, also, drill });
      const brief = await (await openReviews(storytree)).brief(library, sliceChange(increment, "plan"), folder ?? "");
      return { text: served(brief, briefText(brief)), data: { brief } };
    }
    if (diff === undefined && worktree === undefined) throw new Error("Give the change's diff, or the worktree whose branch is the change: this server's folder is not the branch.");
    const writers = log === undefined ? [] : await claimingWriters(log as Parameters<typeof claimingWriters>[0], project, increment);
    const factory = (await import("@storytree/project-and-caller")).factoryFolder().folder;
    const halves = withHalf(factory, increment, drill, worktree, also);
    const read = diff ?? worktreeChange(worktree!);
    if (typeof read !== "string" && drill !== true) await refuseUnlisted(library, increment, read);
    const brief = await (await openReviews(storytree)).brief(library, changeOf(increment, drill, sliced, worktree), read, undefined, factoryPlugins(factory, increment, drill === true && worktree !== undefined ? [worktree, ...halves] : halves, drill), halves.map((half) => worktreeChange(half)), writers, drill ? undefined : worktree ?? folder);
    const { text, mutation } = await briefWithReports(storytree, brief, diff === undefined ? worktree : undefined);
    return { text: served(brief, text), data: { brief, ...(mutation === undefined ? {} : { mutation }) } };
  }, AGENT);
  define("quality_take", "Take the reviewer's return on an increment's brief into the QA ledger, or refuse it naming what it leaves out, recording nothing. Give the worktree whose branch is the change, and what Architecture checks' graduated checks find there is recorded with it. Or, with `drives` in place of `return`, record the drive agent's answers on the increment's latest review (ADR-1431).", z.object({
    increment: z.string().min(1).describe("The increment whose change was reviewed"),
    return: reviewReturn.optional().describe("The reviewer's return; give it or `drives`, not both"),
    drives: drivesReturn.optional().describe("The drive agent's verdict on each drive in the drives brief (one or more once the review is answered), or the fault that kept it from running; give it or `return`, not both"),
    worktree: z.string().optional().describe("The worktree whose branch is the change, for Architecture checks' graduated checks to run on"),
    also: z.array(z.string().min(1)).optional().describe("Each checkout the brief read the change's other half from, for the graduated checks to run on too"),
    drill: z.boolean().optional().describe("The review is a red-team drill's on a planted defect: kept apart from the increment's own reviews and out of the live readings"),
    slice,
  }), async ({ increment, return: review, drives, worktree, also, drill, slice: sliced }, { library, storytree }) => {
    const project = library.name;
    if ((review === undefined) === (drives === undefined)) throw new Error("Give the reviewer's return or the drive agent's drives, one of them and not both.");
    if (drives !== undefined) {
      const { read, failed, inconclusive, onMain, text } = await recordDrives(await openReviews(storytree), project, increment, drives as DrivesReturn);
      return { text, data: { read, failed, inconclusive, onMain } };
    }
    if (review === undefined) throw new Error("Give the reviewer's return.");
    if (sliced === "plan") {
      refusePlanInputs({ checkout: worktree, also, drill });
      const taken = await (await openReviews(storytree)).take(project, sliceChange(increment, "plan"), review as ReviewReturn);
      return { text: takenText(taken), data: { taken } };
    }
    const halves = worktree === undefined ? [] : withHalf((await import("@storytree/project-and-caller")).factoryFolder().folder, increment, drill, worktree, also);
    const graduated = worktree === undefined
      ? { ran: false as const, reason: "no worktree was given, and this server's folder is not the branch." }
      : await graduatedFindings(library, worktree, halves, heldRef(worktree));
    const moved = relocateMiscited(review as ReviewReturn, graduated, worktree === undefined ? [] : [worktree, ...halves]);
    const reviews = await openReviews(storytree);
    const change = changeOf(increment, drill, sliced, worktree);
    const awaiting = sliced === "code" ? await reviews.awaiting(project, change) : undefined;
    const evidence = awaiting === undefined ? undefined : await testEvidence(library, awaiting, worktree);
    const taken = await takenWithReports(storytree, reviews, project, change, await reviews.take(project, change, moved.review, graduated, evidence));
    const ledger = await openLedger(storytree);
    const leaks = [
      ...await restartOnLeaks(library, ledger, (review.rejections ?? []).filter(({ accepted }) => !accepted).map(({ hit }) => hit)),
      ...await undoLeaks(library, ledger, (review.rejections ?? []).filter(({ accepted }) => accepted).map(({ hit }) => hit)),
    ];
    return { text: [takenText(taken), ...evidenceText(evidence ?? []), ...moved.lines, ...leaks].join("\n"), data: { taken, ...(leaks.length === 0 ? {} : { leaks }) } };
  }, AGENT_WRITES);
  define("quality_drives", "The drive agent's brief for an increment's latest review: the increment's title and objective and each drive the review lists (of an already answered review, only its open ones: inconclusive or could not run), with its check, the pictures it needs and, once answered on main, main's replay. The drive agent drives and judges them, never the reviewer.", z.object({
    increment: z.string().min(1).describe("The increment whose change was reviewed"),
  }), async ({ increment }, { library, storytree }) => {
    const drives = await drivesPrompt(library, await (await openReviews(storytree)).drives(library.name, increment));
    return { text: drivesText(drives), data: { drives } };
  }, AGENT);
  define("quality_on_main", "Answer a drive standing failed on an increment's change as on main: the replay of the same drive at the same step on origin/main, its pictures and action trace. It clears nothing by itself: the next review's drive agent judges it (ADR-1313).", z.object({
    increment: z.string().min(1).describe("The increment whose change was reviewed"),
    guardrail: z.string().min(1).describe("The drive standing failed, as the brief names it"),
    pictures: z.array(z.string()).describe("The replay's pictures on origin/main, at the same step"),
    trace: z.string().describe("The replay's action trace on origin/main"),
  }), async ({ increment, guardrail, pictures, trace }, { storytree, library: { name: project } }) => {
    await (await openReviews(storytree)).answerOnMain(project, increment, { guardrail, pictures, trace });
    return { text: onMainText(guardrail), data: { guardrail, pictures, trace } };
  }, AGENT_WRITES);
  falseAlarmTool(define);
}

function falseAlarmTool(define: DefineTool): void {
  define("quality_false_alarm", "Mark a line of the owner's words judged failed as a false alarm, with why: kept with the verdict for the count, clearing nothing.", z.object({
    increment: z.string().min(1).describe("The increment whose change was reviewed"),
    guardrail: z.string().min(1).describe("The drive of his line judged failed, as the brief names it"),
    reason: z.string().describe("Why the failure was a false alarm"),
  }), async ({ increment, guardrail, reason }, { storytree, library: { name: project } }) => {
    await (await openReviews(storytree)).falseAlarm(project, increment, guardrail, reason);
    return { text: falseAlarmText(guardrail), data: { guardrail, reason } };
  }, AGENT_WRITES);
}
