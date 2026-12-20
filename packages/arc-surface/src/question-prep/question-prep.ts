import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { cloudQuestion, DEFAULT_CLOUD_DEADLINE_MS, cloudSettlement, liveCloudPreps } from "./question-prep-cloud.js";

export { liveCloudPreps };
export { prepUnitCommand } from "./question-prep-unit-command.js";

const FAILED_TITLE = "Question prep failed";
const LAUNCHER = "question prep launcher";
const DEFAULT_GRACE_MS = 120_000;

export type PrepFiles = {
  readonly brief: string;
  readonly log: string;
  readonly err: string;
  readonly session: string;
  readonly report: string;
  readonly exit: string;
  readonly ended: string;
  readonly pid: string;
};

export interface PrepRun {
  readonly name: string;
  readonly unit?: string;
  readonly questions: readonly string[];
  readonly files: PrepFiles;
}

export interface PrepFailure {
  readonly title: string;
  readonly what: string;
  readonly about: string;
  readonly by: string;
  readonly attempt?: string;
}

export interface PrepSummary {
  readonly run: string;
  readonly sessionId?: string;
  readonly diagnostic?: string;
  readonly questions: readonly string[];
  readonly files: PrepFiles;
}

export interface PrepWake {
  readonly state: "started" | "running" | "idle" | "failed";
  readonly run?: string;
  readonly runs: readonly string[];
  readonly pending: readonly string[];
  readonly failed: readonly string[];
  readonly concerns: readonly PrepSummary[];
  readonly standing: readonly PrepSummary[];
  readonly said: string;
}

export interface ScheduledPrepOutcome {
  readonly process: string;
  readonly outcome: "ok" | "failed";
  readonly attempt: string;
  readonly note: string;
}

export interface PrepPlace {
  readonly project: string;
  readonly checkout: string;
}

export interface PrepCloud {
  readonly room: number;
  readonly deadlineMs?: number;
  readonly fire: (run: PrepRun, payload: string) => Promise<{ readonly session: string; readonly url?: string }>;
}

export interface PrepWakeInput {
  readonly dir: string;
  readonly raised: readonly string[];
  readonly process: string;
  readonly now: Date;
  readonly alive: (pid: number) => boolean;
  readonly launch: (run: PrepRun) => void | Promise<void>;
  readonly tell: (failure: PrepFailure) => Promise<unknown>;
  readonly record: (outcome: ScheduledPrepOutcome) => void | Promise<unknown>;
  readonly unitState?: (unit: string) => "active" | "terminal" | undefined;
  readonly takeLease: (run: PrepRun) => Promise<{ readonly ticket: string } | undefined>;
  readonly releaseLease: (ticket: string) => Promise<void>;
  readonly held?: string;
  readonly graceMs?: number;
  readonly places?: readonly PrepPlace[];
  readonly cloud?: PrepCloud;
  readonly reported?: (attempt: string) => "ok" | "failed" | undefined;
  readonly noted?: (attempt: string) => string | undefined;
  readonly stillOpen?: (question: string) => boolean | Promise<boolean>;
  readonly laneStarted?: (lane: { readonly lane: string; readonly deadline: string }) => Promise<unknown> | void;
}

export interface AttemptOutcome {
  readonly state: "failed" | "succeeded";
  readonly at: string;
  readonly code?: number;
  readonly reason: string;
  readonly note?: string;
  readonly sessionId?: string;
  readonly diagnostic?: string;
  readonly questions: readonly string[];
  readonly files: PrepFiles;
}

export interface Attempt {
  readonly questions: readonly string[];
  readonly startedAt: string;
  readonly unit?: string;
  readonly files?: PrepFiles;
  readonly launch?: { readonly state: string; readonly at: string; readonly error?: string };
  readonly leaseTicket?: string;
  readonly route?: "cloud";
  readonly cloud?: { readonly session: string; readonly url?: string };
  readonly outcome?: AttemptOutcome;
  readonly recordedAt?: string;
  readonly surfacedQuestions?: readonly string[];
  readonly surfacedAt?: string;
  readonly resolvedAt?: string;
}

interface NamedAttempt {
  readonly name: string;
  attempt: Attempt;
}

interface Settlement {
  running: Set<string>;
  retried: Set<string>;
  concerns: PrepSummary[];
  standing: PrepSummary[];
  said: string;
}

const present = (file: string): Promise<boolean> => readFile(file).then(() => true, () => false);
const readText = (file: string): Promise<string | undefined> => readFile(file, "utf8").then((text) => text, () => undefined);
const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

async function atomicWrite(file: string, text: string): Promise<void> {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

const writeJson = (file: string, value: unknown): Promise<void> => atomicWrite(file, `${JSON.stringify(value)}\n`);
const journalOf = (dir: string, name: string): string => path.join(dir, `${name}.questions.json`);
const saveAttempt = (dir: string, named: NamedAttempt): Promise<void> => writeJson(journalOf(dir, named.name), named.attempt);

async function readPending(dir: string): Promise<string[]> {
  const text = await readText(path.join(dir, "pending.json"));
  return text === undefined ? [] : (JSON.parse(text) as string[]);
}

const writePending = (dir: string, ids: readonly string[]): Promise<void> => writeJson(path.join(dir, "pending.json"), ids);

const attemptUnit = (name: string): string => `question-${name}-${randomBytes(4).toString("hex")}`;

function runOf(dir: string, name: string, unit: string, questions: readonly string[]): PrepRun {
  const at = (extension: string) => path.join(dir, `${name}.${extension}`);
  return {
    name,
    unit,
    questions,
    files: { brief: at("brief.md"), log: at("log"), err: at("err"), session: at("session"), report: at("md"), exit: at("exit"), ended: at("ended"), pid: at("pid") },
  };
}

interface PrepGroup {
  readonly project: string;
  readonly checkout?: string;
  readonly ids: string[];
}

function groupsOf(questions: readonly string[], places: readonly PrepPlace[]): PrepGroup[] {
  const own = places[0]!.project;
  const groups: PrepGroup[] = places.map((place) => ({ project: place.project, checkout: place.checkout, ids: [] }));
  for (const word of questions) {
    const colon = word.indexOf(":");
    const project = colon < 0 ? own : word.slice(0, colon);
    let group = groups.find((one) => one.project === project);
    if (group === undefined) groups.push((group = { project, ids: [] }));
    group.ids.push(colon < 0 ? word : word.slice(colon + 1));
  }
  return groups.filter((group) => group.ids.length > 0);
}

function briefOf(run: PrepRun, process: string, places: readonly PrepPlace[] = []): string {
  const own = places[0];
  const groups = own === undefined ? [] : groupsOf(run.questions, places);
  const others = groups.filter((group) => group.project !== own?.project);
  return [
    `Working dir ${own === undefined ? "~/code/storytree03" : own.checkout} on the Mint box (follow its CLAUDE.md, but you change only the library, never code, and you open no worktree).`,
    `You are the question prep session. Read process ${process} whole (\`pnpm -s storytree library read ${process}\`) and follow PREP SESSION, steps 4 to 12.`,
    ...(own === undefined
      ? [`This run names: ${run.questions.join(", ")}.`]
      : [
          "This run names these questions, by project:",
          ...groups.map((group) => `- ${group.project} (checkout ${group.checkout ?? "not named in the pool record"}): ${group.ids.join(", ")}`),
        ]),
    ...others.map((group) => `A question in ${group.project}, a project other than ${own!.project}, lives in ${group.project}'s library: read its code in ${group.project}'s checkout and give \`--project ${group.project}\` to every storytree command (or \`project\` to every tool) that reads or writes it.`),
    "Re-read the current precheck before choosing work, and score what it names to score.",
    `Write your report to ${run.files.report}.`,
    "",
  ].join("\n");
}

function cloudPayloadOf(run: PrepRun, process: string, question: string, brief: string): string {
  return [
    "This is a question prep session, not a build lane: there is no increment to build, and it takes no claim, makes no worktree and opens no pull request.",
    `Question prep ${run.name} for ${question}`,
    "",
    brief,
    "",
    "You are running in the cloud, so there is no report file on the box: in place of writing one, you end by recording this attempt's outcome in the library.",
    `Once the would-be answer and the prep mark are written, run \`pnpm -s storytree schedule ran ${process} --outcome ok --note "<the line step 10 asks for> [attempt=${run.name}]"\`, then end.`,
    `Otherwise run \`pnpm -s storytree schedule ran ${process} --outcome failed --note "<why> [attempt=${run.name}]"\`, then end.`,
    "A session that cannot act on this payload records failed with why and ends, and never stops to ask the owner.",
    "",
  ].join("\n");
}

async function nextName(dir: string, now: Date): Promise<string> {
  const stamp = now.toISOString();
  const prefix = `prep-${stamp.slice(0, 10)}-${stamp.slice(11, 13)}-`;
  const taken = (await readdir(dir)).flatMap((file) => {
    const match = /^(.*)\.questions\.json$/.exec(file);
    const number = match?.[1]?.startsWith(prefix) === true ? Number(match[1].slice(prefix.length)) : Number.NaN;
    return Number.isInteger(number) ? [number] : [];
  });
  return `${prefix}${Math.max(0, ...taken) + 1}`;
}

async function fileTime(file: string): Promise<number | undefined> {
  try {
    const info = await stat(file);
    return info.isFile() ? info.mtimeMs : undefined;
  } catch {
    return undefined;
  }
}

async function freshFile(file: string, startedAt: string, intentAt: number, beforeAt: number): Promise<boolean> {
  const modified = await fileTime(file);
  return modified !== undefined && (modified >= Date.parse(startedAt) || (modified >= intentAt && modified <= beforeAt));
}

async function freshText(file: string, startedAt: string, intentAt: number, beforeAt: number): Promise<string | undefined> {
  return await freshFile(file, startedAt, intentAt, beforeAt) ? readText(file) : undefined;
}

function filesMatch(actual: PrepFiles | undefined, expected: PrepFiles): boolean {
  return actual !== undefined && (Object.keys(expected) as (keyof PrepFiles)[]).every((key) => actual[key] === expected[key]);
}

function exactAttempt(name: string, attempt: Attempt, files: PrepFiles): boolean {
  const legacy = `question-${name}`;
  const own = attempt.unit === legacy || (attempt.unit?.startsWith(`${legacy}-`) === true && /^[0-9a-f]{8}$/.test(attempt.unit.slice(legacy.length + 1)));
  return own && filesMatch(attempt.files, files);
}

function outcomeOf(name: string, attempt: Attempt, files: PrepFiles, at: string, code: number | undefined, report: boolean, terminal: boolean, ended: boolean, sessionId?: string, diagnostic?: string, note?: string): AttemptOutcome {
  let reason: string;
  let state: "failed" | "succeeded" = "failed";
  if (code === 0 && report) {
    state = "succeeded";
    reason = `run ${name} wrote its report`;
  } else if (code === 0) {
    reason = ended ? `run ${name} ended with exit 0 but no report` : `run ${name} is terminal with no end mark and no report`;
  } else if (!ended && terminal) {
    reason = `run ${name} is terminal with no end mark${code === undefined ? "" : ` and exit code ${code}`}`;
  } else if (code === undefined) {
    reason = `run ${name} ended with no exit status`;
  } else {
    reason = `run ${name} ended with exit code ${code}`;
  }
  return {
    state,
    at,
    ...(code === undefined ? {} : { code }),
    reason,
    ...(note === undefined ? {} : { note }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(diagnostic === undefined ? {} : { diagnostic }),
    questions: attempt.questions,
    files,
  };
}

function summaryOf(named: NamedAttempt): PrepSummary {
  const outcome = named.attempt.outcome!;
  return {
    run: named.name,
    ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
    ...(outcome.diagnostic === undefined ? {} : { diagnostic: outcome.diagnostic }),
    questions: outcome.questions,
    files: outcome.files,
  };
}

function outcomeNote(name: string, outcome: AttemptOutcome): string {
  return [
    `${outcome.reason}`,
    ...(outcome.sessionId === undefined ? [] : [`session ${outcome.sessionId}`]),
    ...(outcome.diagnostic === undefined ? [] : [`diagnostic ${outcome.diagnostic}`]),
    `[attempt=${name}]`,
  ].join("; ");
}

const cleanPid = (files: PrepFiles): Promise<void> => rm(files.pid, { force: true });

async function publishOutcome(input: PrepWakeInput, named: NamedAttempt, at: string): Promise<void> {
  const outcome = named.attempt.outcome!;
  if (named.attempt.recordedAt === undefined) {
    await input.record({ process: input.process, outcome: outcome.state === "failed" ? "failed" : "ok", attempt: named.name, note: outcomeNote(named.name, outcome) });
    named.attempt = { ...named.attempt, recordedAt: at };
    await saveAttempt(input.dir, named);
  }
  if (outcome.state !== "failed") return;
  for (const about of outcome.questions) {
    if ((named.attempt.surfacedQuestions ?? []).includes(about)) continue;
    const launchFailed = named.attempt.launch?.state === "failed";
    const where = named.attempt.route === "cloud" ? `the cloud session${outcome.sessionId === undefined ? "" : ` ${outcome.sessionId}`}` : outcome.files.log;
    const evidence = [
      `${launchFailed ? "" : "prep: "}${outcome.reason}`,
      ...(launchFailed ? [] : [outcome.note === undefined ? `the run recorded no note of its own; its log is ${where}` : `why: ${outcome.note}`]),
      ...(outcome.sessionId === undefined ? [] : [`session ${outcome.sessionId}`]),
      ...(outcome.diagnostic === undefined ? [] : [`diagnostic ${outcome.diagnostic}`]),
      `[attempt=${named.name}]`,
    ].join("; ");
    await input.tell({ title: FAILED_TITLE, what: evidence, about, by: LAUNCHER, attempt: named.name });
    named.attempt = { ...named.attempt, surfacedQuestions: [...(named.attempt.surfacedQuestions ?? []), about], surfacedAt: at };
    await saveAttempt(input.dir, named);
  }
}

async function resolveEarlierFailures(dir: string, attempts: readonly NamedAttempt[], at: string): Promise<void> {
  for (const success of attempts.filter((named) => named.attempt.outcome?.state === "succeeded")) {
    for (const failed of attempts) {
      if (failed.attempt.outcome?.state !== "failed" || failed.attempt.resolvedAt !== undefined) continue;
      if (Date.parse(failed.attempt.startedAt) >= Date.parse(success.attempt.startedAt)) continue;
      failed.attempt = { ...failed.attempt, resolvedAt: at };
      await saveAttempt(dir, failed);
    }
  }
}

function outcomeLine(named: NamedAttempt): string {
  const outcome = named.attempt.outcome!;
  const attempt = named.attempt.launch?.state === "failed" ? `; [attempt=${named.name}]` : "";
  return `- ${outcome.reason}${attempt}${outcome.sessionId === undefined ? "" : `; session ${outcome.sessionId}`}${outcome.diagnostic === undefined ? "" : `; diagnostic ${outcome.diagnostic}`}`;
}

function visibilityOf(attempts: readonly NamedAttempt[], current: ReadonlySet<string>): Omit<Settlement, "running" | "retried"> {
  const unresolved = attempts.filter((named) => named.attempt.outcome?.state === "failed" && named.attempt.resolvedAt === undefined);
  const concerns = unresolved.filter((named) => current.has(named.name));
  const standing = unresolved.filter((named) => !current.has(named.name));
  const lines = [
    ...(concerns.length === 0 ? [] : ["Concerns:", ...concerns.map(outcomeLine)]),
    ...(standing.length === 0 ? [] : ["Standing:", ...standing.map(outcomeLine)]),
  ];
  return { concerns: concerns.map(summaryOf), standing: standing.map(summaryOf), said: lines.length === 0 ? "" : `\n${lines.join("\n")}` };
}

function withConcern(settled: Settlement, named: NamedAttempt): Settlement {
  const said = settled.said.startsWith("\nConcerns:\n")
    ? settled.said.replace("\nConcerns:\n", `\nConcerns:\n${outcomeLine(named)}\n`)
    : `\nConcerns:\n${outcomeLine(named)}${settled.said}`;
  return { ...settled, concerns: [summaryOf(named), ...settled.concerns], said };
}

async function dropClosedQuestions(input: PrepWakeInput, named: NamedAttempt, at: string): Promise<string[]> {
  const outcome = named.attempt.outcome!;
  const gone: string[] = [];
  for (const question of outcome.questions.filter((one) => !(named.attempt.surfacedQuestions ?? []).includes(one))) {
    if (input.stillOpen !== undefined && !await input.stillOpen(question)) gone.push(question);
  }
  if (gone.length === 0) return gone;
  named.attempt = {
    ...named.attempt,
    surfacedQuestions: [...(named.attempt.surfacedQuestions ?? []), ...gone],
    surfacedAt: at,
    ...(gone.length === outcome.questions.length ? { resolvedAt: at } : {}),
  };
  await saveAttempt(input.dir, named);
  return gone;
}

async function settleEarlierRuns(input: PrepWakeInput): Promise<Settlement> {
  const { dir, now } = input;
  const at = now.toISOString();
  const grace = input.graceMs ?? DEFAULT_GRACE_MS;
  const names = (await readdir(dir)).flatMap((file) => /^(.*)\.questions\.json$/.exec(file)?.[1] ?? []).sort();
  const attempts: NamedAttempt[] = [];
  const current = new Set<string>();
  const running = new Set<string>();
  const retried = new Set<string>();
  for (const name of names) {
    let attempt: Attempt;
    try {
      attempt = JSON.parse((await readText(journalOf(dir, name))) ?? "{}") as Attempt;
      if (!Array.isArray(attempt.questions) || Number.isNaN(Date.parse(attempt.startedAt))) continue;
    } catch {
      continue;
    }
    const named: NamedAttempt = { name, attempt };
    attempts.push(named);
    const run = runOf(dir, name, attempt.unit ?? `question-${name}`, attempt.questions);
    const files = run.files;
    if (attempt.outcome === undefined && await present(path.join(dir, `${name}.handled`))) continue;
    if (attempt.launch?.state === "failed" && attempt.outcome === undefined) continue;
    if (attempt.outcome === undefined && attempt.route === "cloud") {
      const settledCloud = cloudSettlement(name, attempt, files, input, at);
      if (settledCloud === undefined) {
        for (const question of attempt.questions) running.add(question);
        continue;
      }
      attempt = named.attempt = settledCloud;
      if (settledCloud.outcome?.state === "failed") for (const question of settledCloud.questions) retried.add(question);
      await saveAttempt(dir, named);
    }
    const exact = exactAttempt(name, attempt, files);
    const unit = exact ? input.unitState?.(attempt.unit!) : undefined;
    if (attempt.outcome === undefined && unit === "active") {
      for (const question of attempt.questions) running.add(question);
      continue;
    }
    if (attempt.outcome === undefined) {
      const intentAt = await fileTime(files.brief) ?? Date.parse(attempt.startedAt);
      const readingAt = Date.now() + 1_000;
      const endedAt = await fileTime(files.ended);
      const ended = endedAt !== undefined && (endedAt >= Date.parse(attempt.startedAt) || (endedAt >= intentAt && endedAt <= readingAt));
      const beforeAt = ended && endedAt !== undefined ? endedAt : readingAt;
      const exit = (await freshText(files.exit, attempt.startedAt, intentAt, beforeAt))?.trim();
      const code = exit !== undefined && exit !== "" && Number.isInteger(Number(exit)) ? Number(exit) : undefined;
      const terminal = unit === "terminal";
      if (!terminal && !ended) {
        const age = now.getTime() - Date.parse(attempt.startedAt);
        const ownPid = Number((await readText(files.pid))?.trim());
        const ownAlive = Number.isInteger(ownPid) && ownPid > 0 && input.alive(ownPid);
        if (ownAlive || age <= grace) {
          for (const question of attempt.questions) running.add(question);
          continue;
        }
      }
      const canonicalEvidence = exact || (attempt.unit === undefined && attempt.files === undefined);
      const report = canonicalEvidence && await freshFile(files.report, attempt.startedAt, intentAt, beforeAt);
      const sessionId = canonicalEvidence ? (await freshText(files.session, attempt.startedAt, intentAt, beforeAt))?.trim() || undefined : undefined;
      const diagnostic = canonicalEvidence ? (await freshText(files.err, attempt.startedAt, intentAt, beforeAt))?.trim() || undefined : undefined;
      const base = outcomeOf(name, attempt, files, at, code, report, terminal, ended, sessionId, diagnostic, canonicalEvidence && report ? (await readText(files.report))?.trim() || undefined : undefined);
      const reason = !terminal && !ended && code === undefined
        ? `run ${name} ended with no end mark: its pid is not live and ${Math.round(grace / 1000)} seconds have passed`
        : base.reason;
      named.attempt = { ...attempt, outcome: { ...base, reason } };
      attempt = named.attempt;
      await saveAttempt(dir, named);
    }
    const outcome = named.attempt.outcome!;
    if (outcome.state === "failed" && named.attempt.resolvedAt === undefined) for (const question of await dropClosedQuestions(input, named, at)) retried.delete(question);
    if (outcome.state === "failed" && named.attempt.resolvedAt === undefined && outcome.questions.some((question) => !(named.attempt.surfacedQuestions ?? []).includes(question))) current.add(name);
    await publishOutcome(input, named, at);
    if (named.attempt.leaseTicket !== undefined) await input.releaseLease(named.attempt.leaseTicket);
    await cleanPid(files);
    await atomicWrite(path.join(dir, `${name}.handled`), "");
  }
  await resolveEarlierFailures(dir, attempts, at);
  return { running, retried, ...visibilityOf(attempts, current) };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

type QuestionStart =
  | { readonly kind: "outage"; readonly reason: string }
  | { readonly kind: "held" }
  | { readonly kind: "started"; readonly run: PrepRun; readonly fellBack?: string }
  | { readonly kind: "failed"; readonly run: PrepRun; readonly reason: string; readonly named: NamedAttempt };

async function startQuestion(input: PrepWakeInput, question: string, cloud: string | undefined): Promise<QuestionStart> {
  const { dir, now } = input;
  const name = await nextName(dir, now);
  const unit = attemptUnit(name);
  const run = runOf(dir, name, unit, [question]);
  let lease: { readonly ticket: string } | undefined;
  try {
    lease = await input.takeLease(run);
  } catch (error) {
    return { kind: "outage", reason: error instanceof Error ? error.message : String(error) };
  }
  if (lease === undefined) return { kind: "held" };
  const attempt: Attempt = { questions: [question], startedAt: now.toISOString(), unit, files: run.files, leaseTicket: lease.ticket };
  const brief = briefOf(run, input.process, input.places);
  try {
    await writeFile(run.files.brief, brief);
    await writeJson(journalOf(dir, run.name), cloud === undefined ? attempt : { ...attempt, route: "cloud" });
  } catch (error) {
    await input.releaseLease(lease.ticket);
    throw error;
  }
  let fellBack: string | undefined;
  let cloudFired = false;
  if (cloud !== undefined) {
    try {
      const fired = await input.cloud!.fire(run, cloudPayloadOf(run, input.process, cloud, brief));
      await writeJson(journalOf(dir, run.name), { ...attempt, route: "cloud", cloud: { session: fired.session, ...(fired.url === undefined ? {} : { url: fired.url }) } });
      cloudFired = true;
    } catch (error) {
      fellBack = error instanceof Error ? error.message : String(error);
      await writeJson(journalOf(dir, run.name), attempt);
    }
    if (cloudFired) {
      try {
        await input.laneStarted?.({ lane: run.name, deadline: new Date(now.getTime() + (input.cloud!.deadlineMs ?? DEFAULT_CLOUD_DEADLINE_MS)).toISOString() });
      } catch {
        void 0;
      }
      return { kind: "started", run };
    }
  }
  try {
    await input.launch(run);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const at = now.toISOString();
    const sessionId = (await readText(run.files.session))?.trim() || undefined;
    const diagnostic = (await readText(run.files.err))?.trim() || undefined;
    const outcome: AttemptOutcome = {
      state: "failed",
      at,
      reason: `launch: ${reason}`,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(diagnostic === undefined ? {} : { diagnostic }),
      questions: [question],
      files: run.files,
    };
    const named: NamedAttempt = { name: run.name, attempt: { ...attempt, launch: { state: "failed", at, error: reason }, outcome } };
    await saveAttempt(dir, named);
    await publishOutcome(input, named, at);
    await input.releaseLease(lease.ticket);
    await cleanPid(run.files);
    await atomicWrite(path.join(dir, `${run.name}.handled`), "");
    return { kind: "failed", run, reason, named };
  }
  await writeJson(journalOf(dir, run.name), { ...attempt, launch: { state: "succeeded", at: now.toISOString() } });
  return { kind: "started", run, ...(fellBack === undefined ? {} : { fellBack }) };
}

export async function wakeQuestionPrep(input: PrepWakeInput): Promise<PrepWake> {
  const { dir } = input;
  await mkdir(dir, { recursive: true });
  let settled = await settleEarlierRuns(input);
  const pending = unique([...(await readPending(dir)), ...input.raised, ...settled.retried]);
  const remaining: string[] = [];
  const started: PrepRun[] = [];
  const failed: string[] = [];
  const attempted: string[] = [];
  const failures: string[] = [];
  const fellBack: string[] = [];
  let outage: string | undefined;
  let room = input.cloud === undefined ? 0 : input.cloud.room - await liveCloudPreps(dir);
  for (const question of pending) {
    if (outage !== undefined || settled.running.has(question)) {
      remaining.push(question);
      continue;
    }
    const cloud = room > 0 && !settled.retried.has(question) ? cloudQuestion(question, input.places) : undefined;
    const start = await startQuestion(input, question, cloud);
    if (start.kind === "outage") outage = start.reason;
    if (start.kind === "outage" || start.kind === "held") {
      remaining.push(question);
      continue;
    }
    attempted.push(start.run.name);
    if (cloud !== undefined) room = start.kind === "started" && start.fellBack === undefined ? room - 1 : 0;
    if (start.kind === "started") {
      started.push(start.run);
      if (start.fellBack !== undefined) fellBack.push(`${start.run.name} started on the box: its cloud fire failed (${start.fellBack})`);
      continue;
    }
    settled = withConcern(settled, start.named);
    failed.push(question);
    failures.push(`${start.run.name} failed to start (${start.reason})`);
  }
  if (pending.length > 0) await writePending(dir, remaining);
  const state: PrepWake["state"] = started.length > 0 ? "started" : failed.length > 0 || outage !== undefined ? "failed" : remaining.length > 0 ? "running" : "idle";
  const parts = [
    ...(started.length === 0 ? [] : [`started ${started.map((run) => `${run.name} for ${run.questions.join(", ")}`).join("; ")}`]),
    ...fellBack,
    ...failures,
    ...(failed.length === 0 ? [] : [`${plural(failed.length, "question")} told as failed`]),
    ...(outage === undefined ? [] : [`the lease could not be taken (${outage}); ${plural(remaining.length, "question")} remain pending`]),
  ];
  const said = state === "idle"
    ? "question prep: nothing to start."
    : state === "running"
      ? `question prep: a session is running; ${plural(remaining.length, "question")} pending for its follow-on.`
      : `question prep: ${parts.join("; ")}.`;
  return {
    state,
    ...(attempted[0] === undefined ? {} : { run: attempted[0] }),
    runs: started.map((run) => run.name),
    pending: remaining,
    failed,
    concerns: settled.concerns,
    standing: settled.standing,
    said: `${said}${input.held === undefined ? "" : ` (${input.held})`}${settled.said}`,
  };
}
