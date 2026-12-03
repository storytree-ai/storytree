import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const FAILED_TITLE = "Question prep failed";
const LAUNCHER = "question prep launcher";
const DEFAULT_GRACE_MS = 120_000;

export interface PrepRun {
  readonly name: string;
  readonly questions: readonly string[];
  readonly files: {
    readonly brief: string;
    readonly log: string;
    readonly err: string;
    readonly exit: string;
    readonly ended: string;
  };
}

export interface PrepFailure {
  readonly title: string;
  readonly what: string;
  readonly about: string;
  readonly by: string;
}

export interface PrepWake {
  readonly state: "started" | "running" | "held" | "idle" | "failed";
  readonly run?: string;
  readonly pending: readonly string[];
  readonly failed: readonly string[];
  readonly said: string;
}

export interface PrepWakeInput {
  readonly dir: string;
  readonly raised: readonly string[];
  readonly process: string;
  readonly now: Date;
  readonly alive: (pid: number) => boolean;
  readonly launch: (run: PrepRun) => void | Promise<void>;
  readonly tell: (failure: PrepFailure) => Promise<unknown>;
  readonly held?: string;
  readonly graceMs?: number;
}

interface Started {
  readonly questions: readonly string[];
  readonly startedAt: string;
}

const present = (file: string): Promise<boolean> => readFile(file).then(() => true, () => false);
const readText = (file: string): Promise<string | undefined> => readFile(file, "utf8").then((text) => text, () => undefined);
const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

async function readPending(dir: string): Promise<string[]> {
  const text = await readText(path.join(dir, "pending.json"));
  return text === undefined ? [] : (JSON.parse(text) as string[]);
}

const writePending = (dir: string, ids: readonly string[]): Promise<void> => writeFile(path.join(dir, "pending.json"), `${JSON.stringify(ids)}\n`);

function runOf(dir: string, name: string, questions: readonly string[]): PrepRun {
  const at = (extension: string) => path.join(dir, `${name}.${extension}`);
  return { name, questions, files: { brief: at("brief.md"), log: at("log"), err: at("err"), exit: at("exit"), ended: at("ended") } };
}

function briefOf(run: PrepRun, process: string, report: string): string {
  return [
    "Working dir ~/code/storytree03 on the Mint box (follow its CLAUDE.md, but you change only the library, never code, and you open no worktree).",
    `You are the question prep session. Read process ${process} whole (\`pnpm -s storytree library read ${process}\`) and follow PREP SESSION, steps 4 to 12.`,
    `This run names: ${run.questions.join(", ")}.`,
    "Re-read the current precheck before choosing work, and score what it names to score.",
    `Write your report to ${report}.`,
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

async function settleEarlierRuns(input: PrepWakeInput, pidAlive: boolean): Promise<{ running: boolean }> {
  const { dir, now, tell } = input;
  const grace = input.graceMs ?? DEFAULT_GRACE_MS;
  let running = pidAlive;
  const names = (await readdir(dir)).flatMap((file) => /^(.*)\.questions\.json$/.exec(file)?.[1] ?? []).sort();
  for (const name of names) {
    const mark = (extension: string) => path.join(dir, `${name}.${extension}`);
    if (await present(mark("handled"))) continue;
    const started = JSON.parse((await readText(mark("questions.json"))) ?? "{}") as Started;
    const code = (await readText(mark("exit")))?.trim();
    let reason: string | undefined;
    if (await present(mark("ended"))) {
      if (code !== "0") reason = code === undefined || code === "" ? `run ${name} ended with no exit status` : `run ${name} ended with exit code ${code}`;
    } else if (!pidAlive && now.getTime() - Date.parse(started.startedAt) >= grace) {
      reason = `run ${name} ended with no end mark: no process holds prep.pid and ${Math.round(grace / 1000)} seconds have passed`;
    } else {
      running = true;
      continue;
    }
    if (reason !== undefined) {
      for (const about of started.questions) await tell({ title: FAILED_TITLE, what: `prep: ${reason}`, about, by: LAUNCHER });
    }
    await writeFile(mark("handled"), "");
  }
  return { running };
}

async function pidLive(input: PrepWakeInput): Promise<boolean> {
  const pid = Number((await readText(path.join(input.dir, "prep.pid")))?.trim());
  return Number.isInteger(pid) && pid > 0 && input.alive(pid);
}

export async function wakeQuestionPrep(input: PrepWakeInput): Promise<PrepWake> {
  const { dir, process, now } = input;
  await mkdir(dir, { recursive: true });
  const { running } = await settleEarlierRuns(input, await pidLive(input));
  const pending = unique([...(await readPending(dir)), ...input.raised]);
  if (input.held !== undefined) {
    await writePending(dir, pending);
    return { state: "held", pending, failed: [], said: `question prep waits: ${input.held}; ${pending.length} question${pending.length === 1 ? "" : "s"} pending.` };
  }
  if (running) {
    await writePending(dir, pending);
    return { state: "running", pending, failed: [], said: `question prep: a session is running; ${pending.length} question${pending.length === 1 ? "" : "s"} pending for its follow-on.` };
  }
  if (pending.length === 0) return { state: "idle", pending, failed: [], said: "question prep: nothing to start." };

  const run = runOf(dir, await nextName(dir, now), pending);
  const started: Started = { questions: pending, startedAt: now.toISOString() };
  await writeFile(run.files.brief, briefOf(run, process, path.join(dir, `${run.name}.md`)));
  await writeFile(path.join(dir, `${run.name}.questions.json`), JSON.stringify(started));
  try {
    await input.launch(run);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await writeFile(path.join(dir, `${run.name}.handled`), "");
    for (const about of pending) await input.tell({ title: FAILED_TITLE, what: `launch: ${reason}`, about, by: LAUNCHER });
    await writePending(dir, []);
    return { state: "failed", run: run.name, pending: [], failed: pending, said: `question prep: the start failed (${reason}); ${pending.length} question${pending.length === 1 ? "" : "s"} told as failed.` };
  }
  await writePending(dir, []);
  return { state: "started", run: run.name, pending: [], failed: [], said: `question prep: started ${run.name} for ${pending.join(", ")}.` };
}

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

export function prepUnitCommand(run: PrepRun, env: { readonly home: string; readonly path: string; readonly repoDir: string; readonly runLane: string }): string[] {
  const pidFile = path.join(path.dirname(run.files.brief), "prep.pid");
  const script = [
    `echo $$ > ${quoted(pidFile)}`,
    `bash ${quoted(env.runLane)} ${quoted(run.files.brief)} ${quoted(run.files.log)} ${quoted(run.files.err)}`,
    "status=$?",
    `echo $status > ${quoted(run.files.exit)}`,
    `rm -f ${quoted(pidFile)}`,
    `: > ${quoted(run.files.ended)}`,
    "exit $status",
  ].join("; ");
  const forUnit = script.replaceAll("$", () => "$$").replaceAll("%", () => "%%");
  return [
    "systemd-run",
    "--user",
    "--collect",
    `--unit=question-${run.name}`,
    `--setenv=PATH=${env.path}`,
    `--setenv=HOME=${env.home}`,
    `--working-directory=${env.repoDir}`,
    "bash",
    "-c",
    forUnit,
  ];
}
