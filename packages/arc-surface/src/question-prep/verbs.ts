import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Library, Storytree } from "@storytree/library";
import { leasesPool, releaseLease, takeLease } from "@storytree/leases";
import { verb, VerbRefusal, type DoorWords, type Verb, type VerbFamily, type VerbInputs } from "@storytree/library/verbs";
import { questionsToPrep } from "@storytree/session-management/schedules/prechecks";
import { homeDir, poolLanes, poolMachineUser, poolProjects, withNamedLibraries } from "@storytree/session-management/schedules/pool-record";
import { scheduleRan as ran } from "@storytree/session-management/schedules/verbs";
import { workRecords } from "@storytree/work-records";

import type { Question } from "../work-states/work-reads.js";
import { boxSlotWaits } from "./question-prep-box-slots.js";
import { cloudRoute } from "./question-prep-cloud.js";
import { prepUnitCommand, wakeQuestionPrep, type PrepWakeInput } from "./question-prep.js";

type PrepContext = Parameters<typeof ran.act>[1];

const PREP_PROCESS_ID = "process_04f988e3237f";
const COMMAND_WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const ATTEMPT_MARK = /\[attempt=([^\]]+)\]/;
const QUESTION_WORD = /^(?:[a-z0-9-]{1,40}:)?question_[0-9a-f]{12}$/;

function refuseMisshapen(given: readonly string[]): void {
  const bad = given.findIndex((word) => !QUESTION_WORD.test(word));
  if (bad >= 0) throw new VerbRefusal(`word ${bad + 1} of ${given.length} is not a question id: give question_ and 12 lower-case hex digits, with <project>: before it for a question in another project.`, { misuse: true });
}

async function openAmong(context: PrepContext, server: Storytree, words: readonly string[]) {
  const openIn = async (library: Library) => (await workRecords(library).listQuestions()).filter(({ fields }) => fields.lifecycle === "open").map(({ id }) => id);
  const open = new Set(await openIn(context.library));
  if (words.some((word) => word.includes(":"))) {
    await withNamedLibraries(server, context.project, async (others) => {
      for (const { project, library } of others) for (const id of await openIn(library)) open.add(`${project}:${id}`);
    });
  }
  return words.filter((word) => open.has(word));
}

function mainCheckout(folder: string | undefined): string {
  const fallback = folder ?? process.cwd();
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: fallback, encoding: "utf8" });
  if (common.error !== undefined || common.status !== 0) return fallback;
  const gitDir = common.stdout.trim();
  return path.basename(gitDir) === ".git" ? path.dirname(gitDir) : fallback;
}

function prepWords(given: readonly string[], record: Awaited<ReturnType<typeof poolProjects>>, own: string, folder: string | undefined) {
  const named = record.map(({ name }) => name);
  const words = given.map((word) => (word.startsWith(`${own}:`) ? word.slice(own.length + 1) : word));
  for (const word of words) {
    const colon = word.indexOf(":");
    if (colon >= 0 && !named.includes(word.slice(0, colon))) {
      throw new VerbRefusal(`"${word}" names the project "${word.slice(0, colon)}", which the pool record does not name: give <project>:<question> for one of ${named.length === 0 ? "no project (the pool record names none)" : named.join(", ")}, or the question's id alone for this project (${own}).`, { misuse: true });
    }
  }
  const places = record.length === 0 ? undefined : [{ project: own, checkout: mainCheckout(folder) }, ...record.flatMap(({ name, checkout }) => (name === own || checkout === undefined ? [] : [{ project: name, checkout }]))];
  return { words, places };
}

async function priorAttempts(context: PrepContext) {
  const runs = await context.log.lines(context.project, { kinds: ["process-ran"] });
  const notes = new Map<string, string>();
  const recorded = new Set(runs.flatMap((line) => {
    if (line.kind !== "process-ran" || line.process !== PREP_PROCESS_ID || line.note === undefined) return [];
    const attempt = ATTEMPT_MARK.exec(line.note)?.[1];
    if (attempt === undefined) return [];
    const own = line.note.replace(ATTEMPT_MARK, "").trim();
    if (own !== "" && !notes.has(attempt)) notes.set(attempt, own);
    return [`${attempt}:${line.outcome}`];
  }));
  const fyis = await workRecords(context.library).listFyis();
  const told = new Set(fyis.flatMap(({ fields }) => {
    if (fields.title !== "Question prep failed" || fields.by !== "question prep launcher") return [];
    const attempt = ATTEMPT_MARK.exec(fields.what)?.[1];
    return attempt === undefined ? [] : [`${attempt}:${fields.about}`];
  }));
  return { recorded, told, notes };
}

async function unreplacedFailures(context: PrepContext, about: string) {
  const [fyis, questions] = await Promise.all([workRecords(context.library).listFyis(), workRecords(context.library).listQuestions()]);
  const replaced = new Set([...fyis, ...questions].flatMap(({ fields }) => fields.replaces ?? []));
  return fyis.filter(({ id, fields }) => fields.title === "Question prep failed" && fields.about === about && !replaced.has(id)).map(({ id }) => id);
}

async function questionStillOpen(library: Library, questions: readonly Question[], question: string): Promise<boolean> {
  const found = questions.find(({ id }) => id === question);
  if (found !== undefined) return found.fields.lifecycle === "open";
  return (await library.history({ id: question, actions: ["retired"] })).length === 0;
}

async function noLongerNeededIn(library: Library, ids: readonly string[], keepToScore: boolean): Promise<string[]> {
  const [questions, predictions] = await Promise.all([workRecords(library).listQuestions(), workRecords(library).listPredictions()]);
  const predicted = new Set(predictions.map(({ fields }) => fields.question));
  const done: string[] = [];
  for (const id of ids) {
    const fields = questions.find((one) => one.id === id)?.fields;
    if (keepToScore && fields?.lifecycle === "settled" && fields.score === undefined && predicted.has(id)) continue;
    const mark = fields?.prep;
    const prepped = mark !== undefined && mark.editedAt === undefined && predicted.has(id);
    if (prepped || !await questionStillOpen(library, questions, id)) done.push(id);
  }
  return done;
}

async function noLongerNeeded(context: PrepContext, server: Storytree, ids: readonly string[], keepToScore = false): Promise<string[]> {
  const done = await noLongerNeededIn(context.library, ids.filter((id) => !id.includes(":")), keepToScore);
  if (ids.some((id) => id.includes(":"))) {
    await withNamedLibraries(server, context.project, async (others) => {
      for (const { project, library } of others) {
        const theirs = ids.flatMap((id) => (id.startsWith(`${project}:`) ? [id.slice(project.length + 1)] : []));
        if (theirs.length > 0) done.push(...(await noLongerNeededIn(library, theirs, keepToScore)).map((id) => `${project}:${id}`));
      }
    });
  }
  return done;
}

async function librarySinks(context: PrepContext): Promise<Pick<PrepWakeInput, "record" | "tell" | "reported" | "noted" | "stillOpen" | "laneStarted">> {
  const { recorded, told, notes } = await priorAttempts(context);
  return {
    async record(outcome) {
      const key = `${outcome.attempt}:${outcome.outcome}`;
      if (recorded.has(key)) return;
      await ran.act({ process: outcome.process, outcome: outcome.outcome, note: outcome.note }, context, COMMAND_WORDS);
      recorded.add(key);
    },
    async tell(fyi) {
      const { attempt, ...fields } = fyi;
      const earlier = await unreplacedFailures(context, fyi.about);
      const withReplaces = earlier.length === 0 ? fields : { ...fields, replaces: earlier };
      if (attempt === undefined) {
        await workRecords(context.library).recordFyi(withReplaces);
        return;
      }
      const key = `${attempt}:${fyi.about}`;
      if (told.has(key)) return;
      await workRecords(context.library).recordFyi(withReplaces);
      told.add(key);
    },
    reported: (attempt) => (recorded.has(`${attempt}:ok`) ? "ok" : recorded.has(`${attempt}:failed`) ? "failed" : undefined),
    noted: (attempt) => notes.get(attempt),
    stillOpen: async (question) => questionStillOpen(context.library, await workRecords(context.library).listQuestions(), question),
    async laneStarted({ lane, deadline }) {
      await context.log.append(context.project, { session: "question-prep", harness: "question-prep", source: "tool", kind: "cloud-lane-started", lane, deadline });
    },
  };
}

const prepWake = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  consumers: ["agent"],
  command: {
    family: "schedule",
    name: "prep-wake",
    summary: "hand the open questions given (and any waiting, and with --precheck every question the questions-to-prep precheck selects) to the question prep launcher: it starts one detached prep session per question on the Mint box, beside any running, and keeps a question pending only while its own session runs or another machine holds its lease; a question an earlier wake left pending that no longer needs prep (settled, retired or already prepped) starts none, and is dropped and named; an attempt still waiting for a box slot moves to a free cloud lane, or is dropped once its question needs no prep; an id that names no open question is left out and named, and a word that is not a question id refuses the call",
    usage: "schedule prep-wake [<question>|<project>:<question>…] [--precheck] [--held <why>] [--dir <folder>]",
  },
  tool: {
    name: "prep_questions",
    description: "The one front door to question prep, by hand or automatic: hands the named question ids that are open (a question in another project the box names is `<project>:<question>`; an id that names no open question is left out and named, and a word that is not a question id refuses the call), or with precheck every question the questions-to-prep precheck selects (those to prep and those to score), to the question prep launcher, which starts one detached prep session for each question (a question whose own prep is running, or whose lease another machine holds, stays pending; a question an earlier wake left pending that no longer needs prep, being settled, retired or already prepped, and that this call does not hand over itself, starts none and is dropped and named; an attempt still waiting for a box slot moves to a free cloud lane, or is dropped once its question needs no prep) as the same attempt an on-raise or scheduled prep is: the per-question lease, attempt journal, brief, systemd unit, scheduled-process outcome and failure FYI. With precheck and nothing selected it starts nothing. Refused off the Mint box, where it names the ssh command to run there.",
  },
  inputs: {
    questions: { kind: "text", word: 0, many: true, optional: true, describe: "the ids of questions just raised, each `<project>:<question>` when in another project the pool record names; none for an end-mark wake" },
    precheck: { kind: "switch", describe: "also prep and score every question the questions-to-prep precheck selects" },
    held: { kind: "text", optional: true, describe: "why the box is held, named in the line; prep still starts" },
    dir: { kind: "text", optional: true, describe: "the prep folder; question-prep in the pool's lanes folder unless given" },
  },
  async act({ questions: given = [], precheck, held, dir }, context: PrepContext) {
    refuseMisshapen(given);
    const home = homeDir();
    const lanes = await poolLanes(home);
    if (!existsSync(path.join(lanes, "run-lane.sh"))) {
      const asked = [...given, ...(precheck === true ? ["--precheck"] : [])].join(" ");
      const user = await poolMachineUser(home);
      const host = user === undefined ? "mint" : `${user}@mint`;
      throw new VerbRefusal(`Question prep starts only on the Mint box, whose lane runner (${path.join(lanes, "run-lane.sh")}) starts its session, and this computer has none. Run it there over ssh: ssh ${host} 'cd ~/code/storytree03 && pnpm -s storytree schedule prep-wake ${asked}'`);
    }
    const server = context.server as Storytree | undefined;
    if (server === undefined) throw new VerbRefusal("question prep needs the shared library server: without it no question-prep lease can be taken and no attempt can start.");
    const record = await poolProjects(home);
    const own = context.project;
    const { words, places } = prepWords(given, record, own, context.folder);
    const selected = precheck === true ? await withNamedLibraries(server, own, (others) => questionsToPrep(context.library, others)) : undefined;
    const questions = [...new Set([...(await openAmong(context, server, words)), ...(selected?.toPrep ?? []), ...(selected?.toScore ?? [])])];
    const notOpen = given.filter((_, at) => !questions.includes(words[at]!));
    const sinks = await librarySinks(context);
    const cloud = await cloudRoute(home);
    const woke = await wakeQuestionPrep({
      dir: dir ?? path.join(lanes, "question-prep"),
      raised: questions,
      leftOut: words.filter((word) => !questions.includes(word)),
      process: PREP_PROCESS_ID,
      now: new Date(),
      alive: (pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      },
      launch(run) {
        const [command, ...args] = prepUnitCommand(run, { home, path: process.env.PATH ?? "", repoDir: mainCheckout(context.folder), runLane: path.join(lanes, "run-lane.sh") });
        const started = spawnSync(command!, args, { encoding: "utf8" });
        if (started.error !== undefined) throw started.error;
        if (started.status !== 0) throw new Error(started.stderr.trim() || `${command} exited ${started.status}`);
      },
      unitState(unit) {
        const state = spawnSync("systemctl", ["--user", "is-active", unit], { encoding: "utf8" });
        if (state.error !== undefined) return undefined;
        const reading = state.stdout.trim();
        if (reading === "active" || reading === "activating" || reading === "reloading") return "active";
        if (reading === "inactive" || reading === "failed") return "terminal";
        return undefined;
      },
      takeLease: async (run) => takeLease({
        db: await leasesPool(server),
        key: `question-prep:${run.questions[0]}`,
        capacity: 1,
        policy: "refuse",
        reap: false,
        holder: { reason: run.unit ?? run.name, machine: os.hostname(), pid: process.pid, session: context.session },
      }),
      releaseLease: async (ticket) => releaseLease(await leasesPool(server), ticket),
      ...sinks,
      notNeeded: (ids) => noLongerNeeded(context, server, ids),
      slotWaits: boxSlotWaits(server, (ids) => noLongerNeeded(context, server, ids, true)),
      ...(cloud === undefined ? {} : { cloud }),
      ...(held === undefined ? {} : { held }),
      ...(places === undefined ? {} : { places }),
    });
    const said = precheck === true && woke.state === "idle" && woke.notNeeded.length === 0 ? "question prep: the precheck found nothing to prep or score; nothing to start." : woke.said;
    const text = notOpen.length === 0 ? said : `${said}\nLeft out, naming no open question: ${notOpen.join(", ")}.`;
    return { text, data: { state: woke.state, run: woke.run, runs: woke.runs, pending: woke.pending, failed: woke.failed, notNeeded: woke.notNeeded, concerns: woke.concerns, standing: woke.standing, notOpen } };
  },
});

export const prepGuidance: readonly string[] = [
  "`prep_questions` preps the owner's open questions on the Mint box: name their ids, or pass precheck for whatever waits.",
];

export const PREP_FAMILIES: readonly VerbFamily<PrepContext>[] = [
  { name: "schedule", summary: "the scheduled processes due now, and recording that one ran (a factory's runner's)", order: 24.5, verbs: [prepWake] },
];
