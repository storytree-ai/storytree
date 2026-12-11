import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Line, Precheck, SchemaRecord, Storytree } from "@storytree/library";
import { leasesPool, releaseLease, takeLease } from "@storytree/leases";
import { verb, VerbRefusal, type DoorWords, type Verb, type VerbFamily, type VerbInputs } from "@storytree/library/verbs";

import type { SessionVerbContext } from "../sessions/verbs.js";
import { dueAt } from "./due.js";
import { homeDir, liveCloudLanes, poolCloud, poolProjects, withNamedLibraries } from "./pool-record.js";
import { questionsToPrep, readPrecheck, type PrecheckReading } from "./prechecks.js";
import { prepUnitCommand, wakeQuestionPrep, type PrepCloud } from "./question-prep.js";

const OUTCOMES = ["ok", "concern", "failed", "missed", "skipped"] as const;
type Outcome = (typeof OUTCOMES)[number];
type Ran = Extract<Line, { kind: "process-ran" }>;

const MINUTE = 60_000;
const PREP_PROCESS_ID = "process_04f988e3237f";
const COMMAND_WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const ATTEMPT_MARK = /\[attempt=([^\]]+)\]/;
const CORE_LIBRARIAN = "librarian-curator";
const PLUGIN_LIBRARIAN = /^librarian-([a-z0-9][a-z0-9-]*)$/;

function librarianOf(process: SchemaRecord<"process">, agents: ReadonlyMap<string, SchemaRecord<"agent">>): { agent: string; plugin: string } | undefined {
  for (const link of process.fields.links ?? []) {
    const title = agents.get(link)?.fields.title;
    const plugin = title === undefined || title === CORE_LIBRARIAN ? undefined : PLUGIN_LIBRARIAN.exec(title)?.[1];
    if (plugin !== undefined) return { agent: link, plugin };
  }
  return undefined;
}

function span(minutes: number): string {
  if (minutes < 1) return "under a minute";
  const parts = [[Math.floor(minutes / 1440), "d"], [Math.floor((minutes % 1440) / 60), "h"], [minutes % 60, "m"]] as const;
  return parts.filter(([count]) => count > 0).map(([count, unit]) => `${count}${unit}`).join(" ");
}

async function latestRuns(context: SessionVerbContext): Promise<Map<string, Ran>> {
  const lines = await context.log.lines(context.project, { kinds: ["process-ran"], latestBy: ["process"] });
  return new Map(lines.filter((line): line is Ran => line.kind === "process-ran").map((line) => [line.process, line]));
}

function precheckOf(precheck: Precheck, context: SessionVerbContext): Promise<PrecheckReading> {
  if (precheck !== "questions-to-prep") return readPrecheck(precheck, context.library);
  return withNamedLibraries(context.server as Storytree | undefined, context.project, (others) => readPrecheck(precheck, context.library, others));
}

async function scheduled(context: SessionVerbContext): Promise<{ processes: SchemaRecord<"process">[]; last: Map<string, Ran> }> {
  const processes = (await context.library.list("process")).filter((one) => one.fields.schedule !== undefined);
  return { processes, last: await latestRuns(context) };
}

const due = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  consumers: ["agent"],
  command: { family: "schedule", name: "due", summary: "the scheduled processes due now (or --at a time), each with how overdue, those missed past their grace or with nothing to do by their precheck, and the last runs that were not ok", usage: "schedule due [--at <time>]" },
  tool: {
    name: "schedule_due",
    description: "The scheduled process records due now: each one's id, title and how overdue, with what its precheck found if it has one, its schedule having come round since its latest recorded run (or it never ran). Run each due one through a subagent (one listed with a librarian runs that plugin's librarian-<plugin>, connected as the database role its manifest names, which check_plugin says), then record it with schedule_ran. Listed apart, and never run: those whose time is past their schedule's grace (record each missed) and those whose precheck found nothing to do (record each skipped). Also lists the scheduled processes whose latest run was a concern, a failure or a miss, with its note, for the report.",
  },
  inputs: { at: { kind: "text", optional: true, describe: "the time to judge at, as ISO 8601; now unless given" } },
  async act({ at: given }, context: SessionVerbContext) {
    const at = given === undefined ? new Date() : new Date(given);
    if (Number.isNaN(at.getTime())) throw new VerbRefusal(`"${given}" is no time: give one as ISO 8601, such as 2026-10-22T09:15:00+11:00.`, { misuse: true });
    const { processes, last } = await scheduled(context);
    const linked = processes.some((one) => (one.fields.links ?? []).some((link) => link.startsWith("agent_")));
    const agents = new Map(linked ? (await context.library.list("agent")).map((one) => [one.id, one] as const) : []);
    const listed: { id: string; title: string; overdueMinutes: number | null; how: string; found?: string; librarian?: { agent: string; plugin: string } }[] = [];
    const missed: { id: string; title: string; overdueMinutes: number; graceMinutes: number }[] = [];
    const skipped: { id: string; title: string; precheck: string; found: string }[] = [];
    for (const one of processes) {
      const ran = last.get(one.id);
      const reading = dueAt(one.fields.schedule!, one.fields.timeZone, ran === undefined ? undefined : new Date(ran.at), at);
      if (!reading.due) continue;
      const overdueMinutes = reading.since === undefined ? null : Math.floor((at.getTime() - reading.since.getTime()) / MINUTE);
      if (reading.missed !== undefined) {
        missed.push({ id: one.id, title: one.fields.title, overdueMinutes: overdueMinutes ?? 0, graceMinutes: reading.missed.graceMinutes });
        continue;
      }
      const { precheck } = one.fields;
      const check = precheck === undefined ? undefined : await precheckOf(precheck, context);
      if (precheck !== undefined && check?.work === false) {
        skipped.push({ id: one.id, title: one.fields.title, precheck, found: check.found });
        continue;
      }
      const how = ran === undefined ? "never run" : overdueMinutes === null ? "every run" : `overdue ${span(overdueMinutes)}`;
      const librarian = librarianOf(one, agents);
      listed.push({ id: one.id, title: one.fields.title, overdueMinutes, how, ...(check === undefined ? {} : { found: check.found }), ...(librarian === undefined ? {} : { librarian }) });
    }
    const notOk = processes.flatMap((one) => {
      const ran = last.get(one.id);
      return ran === undefined || ran.outcome === "ok" || ran.outcome === "skipped" ? [] : [{ id: one.id, title: one.fields.title, outcome: ran.outcome, at: ran.at, ...(ran.note === undefined ? {} : { note: ran.note }) }];
    });
    const head = listed.length === 0 ? ["No scheduled process is due."] : [`${listed.length} scheduled process${listed.length === 1 ? "" : "es"} due:`, ...listed.map((one) => `  ${one.id}  ${one.title}  (${one.how}${one.found === undefined ? "" : `; its precheck found ${one.found}`})${one.librarian === undefined ? "" : `: runs librarian-${one.librarian.plugin}, the ${one.librarian.plugin} plugin's own librarian, connected as the database role the ${one.librarian.plugin} plugin's manifest names for it (\`storytree plugin check ${one.librarian.plugin}\` says which), never the core librarian's`}`)];
    const late = missed.length === 0 ? [] : ["Missed, past their grace (record each missed; never run it late):", ...missed.map((one) => `  ${one.id}  ${one.title}  (slot ${span(one.overdueMinutes)} ago, grace ${span(one.graceMinutes)})`)];
    const idle = skipped.length === 0 ? [] : ["Nothing to do, by their precheck (record each skipped; start no subagent):", ...skipped.map((one) => `  ${one.id}  ${one.title}  (${one.found})`)];
    const tail = notOk.length === 0 ? [] : ["Last runs not ok:", ...notOk.map((one) => `  ${one.id}  ${one.title}  ${one.outcome} at ${one.at}${one.note === undefined ? "" : `: ${one.note}`}`)];
    const next = [
      ...[...new Set(listed.flatMap((one) => one.librarian === undefined ? [] : [one.librarian.plugin]))].map((plugin) => ({ tool: "check_plugin", command: `plugin check ${plugin}`, why: `the database role librarian-${plugin} connects as` })),
      ...(listed.length === 0 ? [] : [{ tool: "schedule_ran", command: "schedule ran <process> --outcome ok|concern|failed", why: "record each once it has run" }]),
      ...(missed.length === 0 ? [] : [{ tool: "schedule_ran", command: "schedule ran <process> --outcome missed", why: "record each missed time, so it is not listed again" }]),
      ...(skipped.length === 0 ? [] : [{ tool: "schedule_ran", command: "schedule ran <process> --outcome skipped", why: "record each run with nothing to do" }]),
    ];
    return {
      text: [...head, ...late, ...idle, ...tail].join("\n"),
      data: { due: listed.map(({ how: _how, ...one }) => one), missed, skipped, notOk },
      ...(next.length === 0 ? {} : { next }),
    };
  },
});

const ran = verb({
  baseSet: "process_0ebec3174f61 · Recording contract 2.5's live reading",
  consumers: ["agent"],
  command: { family: "schedule", name: "ran", summary: "record that a scheduled process ran, with its outcome, so it is not due until its next time", usage: "schedule ran <process> --outcome ok|concern|failed|missed|skipped [--note …]" },
  tool: {
    name: "schedule_ran",
    description: "Record that a scheduled process record ran, with its outcome (ok, concern or failed) and an optional note saying what was found: it is then not due until its schedule next comes round, and a concern, failure or miss stays listed by schedule_due until a later run is ok. Record missed for one schedule_due lists past its grace, and skipped for one whose precheck found nothing to do; each is refused unless that is still so.",
  },
  inputs: {
    process: { kind: "text", word: 0, describe: "the process record's id" },
    outcome: { kind: "text", describe: "ok, concern, failed, missed or skipped" },
    note: { kind: "text", optional: true, describe: "what the run found, in a line" },
  },
  agentOnly: "it records a run by the agent session that ran it",
  async act({ process, outcome, note }, context: SessionVerbContext) {
    if (!(OUTCOMES as readonly string[]).includes(outcome)) throw new VerbRefusal(`A run's outcome is ok, concern, failed, missed or skipped, not "${outcome}".`, { misuse: true });
    const record = await context.library.get(process);
    if (record === null || record === undefined || record.type !== "process") throw new VerbRefusal(`${process} is no process record: give a scheduled process's id, as schedule due lists it.`);
    const fields = record.fields as SchemaRecord<"process">["fields"];
    if (fields.schedule === undefined) throw new VerbRefusal(`${process} (${fields.title}) has no schedule, so no run of it is recorded: an agent runs it when its trigger applies.`);
    let found: string | undefined;
    if (outcome === "missed") {
      const latest = (await latestRuns(context)).get(process);
      const reading = dueAt(fields.schedule, fields.timeZone, latest === undefined ? undefined : new Date(latest.at), new Date());
      if (!reading.due || reading.missed === undefined) throw new VerbRefusal(`${process} (${fields.title}) is not missed: only a time past its schedule's grace is (its schedule: "${fields.schedule}"), as schedule due lists it.`, { next: [{ tool: "schedule_due", command: "schedule due", why: "see what is due and what is missed" }] });
    }
    if (outcome === "skipped") {
      if (fields.precheck === undefined) throw new VerbRefusal(`${process} (${fields.title}) has no precheck, so no run of it is skipped: run it, then record what it found.`);
      const check = await precheckOf(fields.precheck, context);
      if (check.work) throw new VerbRefusal(`${process} (${fields.title}) is not skipped: its precheck finds work (${check.found}), so run it.`);
      found = check.found;
    }
    const said = note ?? found;
    const line = await context.log.append(context.project, {
      session: context.session,
      ...(context.harness === undefined ? {} : { harness: context.harness }),
      source: "tool",
      ...(context.folder === undefined ? {} : { folder: context.folder }),
      ...(context.branch === undefined ? {} : { branch: context.branch }),
      kind: "process-ran",
      process,
      outcome: outcome as Outcome,
      ...(said === undefined ? {} : { note: said }),
    });
    return { text: `Recorded a run of ${process} (${fields.title}): ${outcome}${said === undefined ? "" : `, ${said}`}.`, data: { process, outcome, at: line.at } };
  },
});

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

async function priorAttempts(context: SessionVerbContext) {
  const runs = await context.log.lines(context.project, { kinds: ["process-ran"] });
  const recorded = new Set(runs.flatMap((line) => {
    if (line.kind !== "process-ran" || line.process !== PREP_PROCESS_ID || line.note === undefined) return [];
    const attempt = ATTEMPT_MARK.exec(line.note)?.[1];
    return attempt === undefined ? [] : [`${attempt}:${line.outcome}`];
  }));
  const fyis = await context.library.list("fyi");
  const told = new Set(fyis.flatMap(({ fields }) => {
    if (fields.title !== "Question prep failed" || fields.by !== "question prep launcher") return [];
    const attempt = ATTEMPT_MARK.exec(fields.what)?.[1];
    return attempt === undefined ? [] : [`${attempt}:${fields.about}`];
  }));
  return { recorded, told };
}

async function cloudRoute(home: string): Promise<PrepCloud | undefined> {
  const pool = await poolCloud(home);
  if (pool === undefined) return undefined;
  return {
    room: pool.cap - await liveCloudLanes(home),
    async fire(_run, payload) {
      const response = await fetch(`https://api.anthropic.com/v1/claude_code/routines/${encodeURIComponent(pool.trigger)}/fire`, {
        method: "POST",
        body: JSON.stringify({ text: payload }),
        signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${pool.token}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { claude_code_session_id?: string; claude_code_session_url?: string };
      if (!body.claude_code_session_id) throw new Error("the fire answered with no session");
      return { session: body.claude_code_session_id, ...(body.claude_code_session_url === undefined ? {} : { url: body.claude_code_session_url }) };
    },
  };
}

const prepWake = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  consumers: ["agent"],
  command: {
    family: "schedule",
    name: "prep-wake",
    summary: "hand the questions given (and any waiting, and with --precheck every question the questions-to-prep precheck selects) to the question prep launcher: it starts one detached prep session per question on the Mint box, beside any running, and keeps a question pending only while its own session runs or another machine holds its lease",
    usage: "schedule prep-wake [<question>|<project>:<question>…] [--precheck] [--held <why>] [--dir <folder>]",
  },
  tool: {
    name: "prep_questions",
    description: "The one front door to question prep, by hand or automatic: hands the named question ids (a question in another project the box names is `<project>:<question>`), or with precheck every question the questions-to-prep precheck selects (those to prep and those to score), to the question prep launcher, which starts one detached prep session for each question (a question whose own prep is running, or whose lease another machine holds, stays pending) as the same attempt an on-raise or scheduled prep is: the per-question lease, attempt journal, brief, systemd unit, scheduled-process outcome and failure FYI. With precheck and nothing selected it starts nothing. Refused off the Mint box, where it names the ssh command to run there.",
  },
  inputs: {
    questions: { kind: "text", word: 0, many: true, optional: true, describe: "the ids of questions just raised, each `<project>:<question>` when in another project the pool record names; none for an end-mark wake" },
    precheck: { kind: "switch", describe: "also prep and score every question the questions-to-prep precheck selects" },
    held: { kind: "text", optional: true, describe: "why the box is held, named in the line; prep still starts" },
    dir: { kind: "text", optional: true, describe: "the prep folder; ~/storytree-lanes/question-prep unless given" },
  },
  async act({ questions: given = [], precheck, held, dir }, context: SessionVerbContext) {
    const home = homeDir();
    const lanes = path.join(home, "storytree-lanes");
    if (!existsSync(path.join(lanes, "run-lane.sh"))) {
      const asked = [...given, ...(precheck === true ? ["--precheck"] : [])].join(" ");
      throw new VerbRefusal(`Question prep starts only on the Mint box, whose lane runner (${path.join(lanes, "run-lane.sh")}) starts its session, and this computer has none. Run it there over ssh: ssh mint 'cd ~/code/storytree03 && pnpm -s storytree schedule prep-wake ${asked}'`);
    }
    const server = context.server as Storytree | undefined;
    if (server === undefined) throw new VerbRefusal("question prep needs the shared library server: without it no question-prep lease can be taken and no attempt can start.");
    const record = await poolProjects(home);
    const own = context.project;
    const { words, places } = prepWords(given, record, own, context.folder);
    const selected = precheck === true ? await withNamedLibraries(server, own, (others) => questionsToPrep(context.library, others)) : undefined;
    const questions = [...new Set([...words, ...(selected?.toPrep ?? []), ...(selected?.toScore ?? [])])];
    const { recorded, told } = await priorAttempts(context);
    const cloud = await cloudRoute(home);
    const woke = await wakeQuestionPrep({
      dir: dir ?? path.join(lanes, "question-prep"),
      raised: questions,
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
      async record(outcome) {
        const key = `${outcome.attempt}:${outcome.outcome}`;
        if (recorded.has(key)) return;
        await ran.act({ process: outcome.process, outcome: outcome.outcome, note: outcome.note }, context, COMMAND_WORDS);
        recorded.add(key);
      },
      async tell(fyi) {
        const { attempt, ...fields } = fyi;
        if (attempt === undefined) {
          await context.library.recordFyi(fields);
          return;
        }
        const key = `${attempt}:${fyi.about}`;
        if (told.has(key)) return;
        await context.library.recordFyi(fields);
        told.add(key);
      },
      reported: (attempt) => (recorded.has(`${attempt}:ok`) ? "ok" : recorded.has(`${attempt}:failed`) ? "failed" : undefined),
      ...(cloud === undefined ? {} : { cloud }),
      ...(held === undefined ? {} : { held }),
      ...(places === undefined ? {} : { places }),
    });
    const text = precheck === true && woke.state === "idle" ? "question prep: the precheck found nothing to prep or score; nothing to start." : woke.said;
    return { text, data: { state: woke.state, run: woke.run, runs: woke.runs, pending: woke.pending, failed: woke.failed, concerns: woke.concerns, standing: woke.standing } };
  },
});

export const scheduleGuidance: readonly string[] = [
  "Asked to run the factory's routines, `schedule_due` lists the scheduled processes due now: run each through a subagent, then record it with `schedule_ran` and its outcome.",
  "`prep_questions` preps the owner's open questions on the Mint box: name their ids, or pass precheck for whatever waits.",
];

export const SCHEDULE_VERBS: readonly Verb<VerbInputs, SessionVerbContext>[] = [due, ran, prepWake];

export const SCHEDULE_FAMILIES: readonly VerbFamily<SessionVerbContext>[] = [
  { name: "schedule", summary: "the scheduled processes due now, and recording that one ran (a factory's runner's)", order: 24.5, verbs: SCHEDULE_VERBS },
];
