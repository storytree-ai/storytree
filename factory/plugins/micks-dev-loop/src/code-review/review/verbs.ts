import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { verb, VerbRefusal } from "@storytree/library/verbs";

import { refusePlanInputs, servedAs, server, sliceOfWord, SLICE_INPUT, type QualityVerbContext } from "../verb-parts.js";
import { readable } from "./review-reading.js";
import type { ReviewReturn } from "./review.js";

function reviewPrefix(change: string, slice: string | undefined): string {
  return `qa-${change.replace(/[^A-Za-z0-9_-]+/g, "-")}-${slice ?? "whole"}-`;
}

function reviewFiles(change: string, slice: string | undefined, context: QualityVerbContext, folder: string): { brief: string; back: string } {
  const real = existsSync(folder) ? realpathSync.native(folder) : folder;
  const key = createHash("sha256").update(JSON.stringify([context.session ?? "", real])).digest("hex").slice(0, 12);
  const stem = join(tmpdir(), `${reviewPrefix(change, slice)}${key}`);
  return { brief: `${stem}-brief.txt`, back: `${stem}-return.json` };
}

function saveBrief(files: { brief: string; back: string }, text: string): string {
  const held = readable(text, files.brief, files.back);
  writeFileSync(files.brief, held);
  rmSync(files.back, { force: true });
  return `${held}\n\nBrief saved to ${files.brief}\nReturn to ${files.back}`;
}

function briefedReturns(change: string, slice: string | undefined): string[] {
  const prefix = reviewPrefix(change, slice);
  return readdirSync(tmpdir())
    .filter((name) => name.startsWith(prefix) && /^[0-9a-f]{12}-brief\.txt$/.test(name.slice(prefix.length)))
    .map((name) => join(tmpdir(), name.replace(/-brief\.txt$/, "-return.json")));
}

async function changeCheckout(increment: string, context: QualityVerbContext, checkout: string | undefined): Promise<string> {
  if (checkout !== undefined) return resolve(context.folder, checkout);
  const { changeFolder } = await import("../index.js");
  const standing = context.claims === undefined ? [] : await context.claims();
  return changeFolder(context.folder, standing.find((claim) => claim.increment === increment)?.branch, increment);
}

const briefVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "brief", summary: "issue the next review's brief for an increment's change: the diff of the branch it was claimed on against origin/main (or the local default branch with none), or of the branch in a checkout named outside the project, with each other half's in a checkout named by --also, its contracts and the checks; given --slice, of that slice alone", usage: "quality brief <increment> [--diff @file | --checkout <folder>] [--also <folder> …] [--drill] [--slice code|test|plan]" },
  tool: servedAs("quality_brief"),
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change is reviewed" },
    diff: { kind: "text", optional: true, describe: "the change's diff against its default branch, as git diff gives it" },
    checkout: { kind: "text", optional: true, describe: "a checkout outside the project whose branch is the change, as the owner's factory repo is" },
    also: { kind: "text", many: true, optional: true, describe: "a checkout outside the project whose branch is the change's other half, given once for each: its diff is listed beside the change's" },
    drill: { kind: "switch", describe: "the review is a red-team drill's on a planted defect: kept apart from the increment's own reviews and out of the live readings" },
    slice: SLICE_INPUT,
  },
  async act({ increment, diff, checkout, also, drill, slice: word }, context: QualityVerbContext) {
    if (diff !== undefined && checkout !== undefined) throw new VerbRefusal("give the change's diff or its checkout, not both", { misuse: true });
    const slice = sliceOfWord(word);
    if (slice === "plan") {
      refusePlanInputs({ diff, checkout, also, drill });
      const { briefText, openReviews, sliceChange } = await import("../index.js");
      const text = briefText(await (await openReviews(server(context))).brief(context.library, sliceChange(increment, slice), context.folder));
      const files = reviewFiles(increment, slice, context, context.folder);
      return { text: saveBrief(files, text), next: [{ command: `quality take ${increment} --slice plan`, why: `record the review's return, written as JSON to ${files.back}` }] };
    }
    const { briefWithReports, claimingWriters, drillChange, factoryHalf, factoryPlugins, openReviews, sliceChange, worktreeChange } = await import("../index.js");
    const reviews = await openReviews(server(context));
    const folder = diff === undefined ? await changeCheckout(increment, context, checkout) : context.folder;
    const read = diff ?? worktreeChange(folder);
    if (typeof read !== "string" && !drill) await (await import("./review-contracts.js")).refuseUnlisted(context.library, increment, read);
    const factory = checkout === undefined || drill ? (await import("@storytree/project-and-caller")).factoryFolder().folder : folder;
    const named = (also ?? []).map((other) => resolve(context.folder, other));
    const half = checkout === undefined && !drill ? factoryHalf(factory, increment, [folder, ...named]) : undefined;
    if (half !== undefined) named.push(half);
    const halves = named.map((other) => worktreeChange(other));
    const writers = context.log === undefined ? [] : await claimingWriters(context.log as Parameters<typeof claimingWriters>[0], context.project, increment);
    const change = drill ? drillChange(increment, checkout === undefined ? undefined : folder) : increment;
    const brief = await reviews.brief(context.library, slice === undefined ? change : sliceChange(change, slice), read, undefined, factoryPlugins(factory, increment, drill && diff === undefined ? [folder, ...named] : named, drill), halves, writers, drill ? undefined : folder);
    const { text } = await briefWithReports(server(context), brief, diff === undefined ? folder : undefined);
    const files = reviewFiles(change, slice, context, folder);
    return {
      text: saveBrief(files, text),
      next: [{ command: `quality take ${increment}${drill ? " --drill" : ""}${checkout === undefined ? "" : ` --checkout ${checkout}`}${diff === undefined ? "" : " --diff @<file>"}${slice === undefined ? "" : ` --slice ${slice}`}`, why: `record the review's return, written as JSON to ${files.back}` }],
    };
  },
});
const takeVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "take", summary: "take the reviewer's return on the increment's brief into the QA ledger, or refuse it naming what it leaves out; given --slice, on that slice's brief; given --drives, record the drive agent's answers on the increment's latest review instead", usage: "quality take <increment> [--return @file] [--diff @file | --checkout <folder>] [--also <folder> …] [--drill] [--slice code|test|plan] | quality take <increment> --drives @file" },
  tool: servedAs("quality_take"),
  writes: true,
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change was reviewed" },
    return: { kind: "text", optional: true, describe: "the reviewer's return, as JSON; with none, read from the path its brief printed" },
    drives: { kind: "text", optional: true, describe: "the drive agent's answers on the latest review's drives, as JSON, in place of a return" },
    diff: { kind: "text", optional: true, describe: "the change's diff the brief was given with --diff: its return path is the brief's, and no graduated checks are run of the change" },
    checkout: { kind: "text", optional: true, describe: "the checkout outside the project the brief read the change from, for Architecture checks' graduated checks to run on" },
    also: { kind: "text", many: true, optional: true, describe: "a checkout the brief read the change's other half from, given once for each, for the graduated checks to run on too" },
    drill: { kind: "switch", describe: "the review is a red-team drill's on a planted defect: kept apart from the increment's own reviews and out of the live readings" },
    slice: SLICE_INPUT,
  },
  async act({ increment, return: given, drives, diff, checkout, also, drill, slice: word }, context: QualityVerbContext) {
    if (drives !== undefined) {
      if (given !== undefined) throw new VerbRefusal("give the reviewer's return or the drive agent's drives, not both", { misuse: true });
      let answers;
      try {
        answers = JSON.parse(drives);
      } catch (error) {
        throw new VerbRefusal(`the drives are not JSON: ${(error as Error).message}`);
      }
      if (typeof answers !== "object" || answers === null || Array.isArray(answers)) throw new VerbRefusal(`the drives are not a JSON object: give {"review":<n>,"drives":[…]}`);
      const { openReviews, recordDrives } = await import("../index.js");
      return { text: (await recordDrives(await openReviews(server(context)), context.library.name, increment, answers)).text };
    }
    if (diff !== undefined && checkout !== undefined) throw new VerbRefusal("give the change's diff or its checkout, not both", { misuse: true });
    const slice = sliceOfWord(word);
    if (slice === "plan") refusePlanInputs({ diff, checkout, also, drill });
    const { drillChange, evidenceText, factoryHalf, graduatedFindings, heldRef, openLedger, openReviews, relocateMiscited, restartOnLeaks, sliceChange, takenText, takenWithReports, testEvidence, undoLeaks } = await import("../index.js");
    let text = given;
    if (text === undefined) {
      const reviewed = drill ? drillChange(increment, checkout === undefined ? undefined : resolve(context.folder, checkout)) : increment;
      const own = reviewFiles(reviewed, slice, context, diff === undefined && slice !== "plan" ? await changeCheckout(increment, context, checkout) : context.folder);
      const without = checkout === undefined ? undefined : await changeCheckout(increment, context, undefined).catch(() => undefined);
      const later = [own, ...(without === undefined ? [] : [reviewFiles(reviewed, slice, context, without)])]
        .flatMap((files) => {
          try {
            return [{ files, at: statSync(files.brief).mtimeMs }];
          } catch {
            return [];
          }
        })
        .sort((a, b) => b.at - a.at)[0];
      const back = (later?.files ?? own).back;
      try {
        text = readFileSync(back, "utf8");
      } catch {
        const briefed = briefedReturns(reviewed, slice);
        throw new VerbRefusal(`no return at ${back}: write the review's return there as JSON, or give it with --return${briefed.length === 0 ? "" : `; a brief of this change printed ${briefed.map((path) => `--return @${path}`).join(", ")}`}`);
      }
    }
    let review;
    try {
      review = JSON.parse(text);
    } catch (error) {
      throw new VerbRefusal(`the return is not JSON: ${(error as Error).message}`);
    }
    const reviews = await openReviews(server(context));
    if (slice === "plan") {
      const taken = await reviews.take(context.library.name, sliceChange(increment, slice), review as ReviewReturn);
      return { text: takenText(taken), ...(taken.standing.length === 0 ? {} : { next: [{ command: "quality answer <hit> fixed|rejected --reason …", why: "answer each standing finding" }] }) };
    }
    const folder = diff === undefined ? await changeCheckout(increment, context, checkout) : context.folder;
    const named = (also ?? []).map((other) => resolve(context.folder, other));
    const half = checkout === undefined && diff === undefined && !drill ? factoryHalf((await import("@storytree/project-and-caller")).factoryFolder().folder, increment, [folder, ...named]) : undefined;
    if (half !== undefined) named.push(half);
    const whole = drill ? drillChange(increment, checkout === undefined ? undefined : folder) : increment;
    const change = slice === undefined ? whole : sliceChange(whole, slice);
    const graduated = diff === undefined
      ? await graduatedFindings(context.library, folder, named, heldRef(folder))
      : { ran: false as const, reason: "the change's diff was given by hand, with no checkout to run the graduated checks in" };
    const moved = relocateMiscited(review, graduated, [folder, ...named]);
    const awaiting = slice === "code" ? await reviews.awaiting(context.library.name, change) : undefined;
    const evidence = awaiting === undefined ? undefined : await testEvidence(context.library, awaiting, diff === undefined ? folder : undefined);
    const taken = await takenWithReports(server(context), reviews, context.library.name, change, await reviews.take(context.library.name, change, moved.review, graduated, evidence));
    const ledger = await openLedger(server(context));
    const rejections = (review as ReviewReturn).rejections ?? [];
    const leaks = [
      ...await restartOnLeaks(context.library, ledger, rejections.filter(({ accepted }) => !accepted).map(({ hit }) => hit)),
      ...await undoLeaks(context.library, ledger, rejections.filter(({ accepted }) => accepted).map(({ hit }) => hit)),
    ];
    return {
      text: [takenText(taken), ...evidenceText(evidence ?? []), ...moved.lines, ...leaks].join("\n"),
      ...(taken.standing.length === 0 ? {} : { next: [{ command: "quality answer <hit> fixed|rejected --reason …", why: "answer each standing finding" }] }),
    };
  },
});

const drivesVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "drives", summary: "the drive agent's brief: the increment's title and objective and the latest review's drives (once it is answered, only the open ones), each with its check, the pictures it needs and, once answered on main, main's replay", usage: "quality drives <increment>" },
  tool: servedAs("quality_drives"),
  inputs: { increment: { kind: "text", word: 0, describe: "the increment whose change was reviewed" } },
  async act({ increment }, context: QualityVerbContext) {
    const { drivesPrompt, drivesText, openReviews } = await import("../index.js");
    const drives = await drivesPrompt(context.library, await (await openReviews(server(context))).drives(context.library.name, increment));
    return { text: drivesText(drives), ...(drives.answered && drives.drives.length === 0 ? {} : { next: [{ command: `quality take ${increment} --drives @<file>`, why: "record the drive agent's answers, as JSON" }] }) };
  },
});
const onMainVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "on-main", summary: "answer a drive standing failed as on main: the replay of the same drive at the same step on origin/main, its pictures and action trace, for the next review's drive agent to judge", usage: "quality on-main <increment> <drive> --picture <file> … --trace <file|text>" },
  tool: servedAs("quality_on_main"),
  writes: true,
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change was reviewed" },
    drive: { kind: "text", word: 1, describe: "the drive standing failed, as the brief names it" },
    picture: { kind: "text", many: true, describe: "a picture of the replay on origin/main, at the same step, given once for each" },
    trace: { kind: "text", describe: "the replay's action trace on origin/main" },
  },
  async act({ increment, drive, picture, trace }, context: QualityVerbContext) {
    const { onMainText, openReviews, sliceOf } = await import("../index.js");
    const reviews = await openReviews(server(context));
    await reviews.answerOnMain(context.library.name, increment, { guardrail: drive, pictures: picture, trace });
    const slice = sliceOf((await reviews.drives(context.library.name, increment)).change);
    return { text: onMainText(drive), next: [{ command: `quality brief ${increment}${slice === undefined ? "" : ` --slice ${slice}`}`, why: "review again: its drive agent judges the answer" }] };
  },
});

const falseAlarmVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "false-alarm", summary: "mark a line of the owner's words judged failed as a false alarm, with why: kept with the verdict for the count, clearing nothing", usage: "quality false-alarm <increment> <drive> --reason <why>" },
  tool: servedAs("quality_false_alarm"),
  writes: true,
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change was reviewed" },
    drive: { kind: "text", word: 1, describe: "the drive of his line judged failed, as the brief names it" },
    reason: { kind: "text", describe: "why the failure was a false alarm" },
  },
  async act({ increment, drive, reason }, context: QualityVerbContext) {
    const { falseAlarmText, openReviews } = await import("../index.js");
    await (await openReviews(server(context))).falseAlarm(context.library.name, increment, drive, reason);
    return { text: falseAlarmText(drive) };
  },
});

const hearVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "hear", summary: "ask the voice door the steps of a JSON list, on a copy of the box's library databases and the door's own that ends with the run, and save each answer whole to a file of the increment's pictures folder, printing the files' names and never the text", usage: "quality hear <increment> --ask @file [--factory <folder>]" },
  tool: { absent: "the drive agent runs it from a terminal on the box; no tool part serves it on the MCP server" },
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change is heard" },
    ask: { kind: "text", describe: "the steps, a JSON list: {\"tool\":\"catch_up\",\"arguments\":{…}} for one of the voice door's tools, or {\"storytree\":[\"fyi\",\"new\",…]} for a storytree command run on the copy" },
    factory: { kind: "text", optional: true, describe: "the factory folder whose voice door is started; with none, the checkout's own factory folder when it holds the voice plugin, else the box's configured one" },
  },
  async act(input, context: QualityVerbContext) {
    const { hear } = await import("./hear.js");
    return { text: await hear(input, context.folder) };
  },
});

export const reviewVerbs = [briefVerb, takeVerb, drivesVerb, onMainVerb, falseAlarmVerb, hearVerb];
