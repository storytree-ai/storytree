import { access, mkdtemp, readFile, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { removeTemp } from "@storytree/test-waits";

import type { PrepSlotWaits } from "../question-prep-slot-wait.js";
import { wakeQuestionPrep, type PrepRun, type PrepWake } from "../question-prep.js";

export const PROCESS = "process_04f988e3237f";
export const T0 = new Date("2026-12-04T09:30:00.000Z");
export const SECOND = 1_000;
export const Q = ["question_000000000001", "question_000000000002", "question_000000000003", "question_000000000004", "question_000000000005", "question_000000000006"] as const;

export const questionsFor = (group: string) => [1, 2, 3, 4, 5, 6].map((at) => `question_${group}${String(at).padStart(10, "0")}`) as unknown as readonly [string, string, string, string, string, string];

export interface Told {
  readonly title: string;
  readonly what: string;
  readonly about: string;
  readonly by: string;
  readonly attempt?: string;
}

export type AttemptFiles = PrepRun["files"] & { readonly session: string; readonly report: string; readonly pid: string };

export interface AttemptJournal {
  readonly questions: readonly string[];
  readonly startedAt: string;
  readonly unit: string;
  readonly files: AttemptFiles;
  readonly launch?: { readonly state: string; readonly at: string; readonly error?: string };
  readonly leaseTicket?: string;
  readonly route?: string;
  readonly cloud?: { readonly session: string; readonly url?: string };
  readonly outcome?: {
    readonly state: "failed" | "succeeded";
    readonly at: string;
    readonly code?: number;
    readonly reason: string;
    readonly sessionId?: string;
    readonly diagnostic?: string;
    readonly questions: readonly string[];
    readonly files: AttemptFiles;
  };
  readonly recordedAt?: string;
  readonly surfacedQuestions?: readonly string[];
  readonly surfacedAt?: string;
  readonly resolvedAt?: string;
  readonly withdrawn?: { readonly at: string; readonly reason: string };
  readonly keepOnBox?: boolean;
}

export interface AttemptSummary {
  readonly run: string;
  readonly sessionId?: string;
  readonly diagnostic?: string;
  readonly questions: readonly string[];
  readonly files: AttemptFiles;
}

export interface ScheduledOutcome {
  readonly process: string;
  readonly outcome: "ok" | "failed";
  readonly attempt: string;
  readonly note: string;
}

export type Wake = PrepWake & { readonly concerns?: readonly AttemptSummary[]; readonly standing?: readonly AttemptSummary[]; readonly runs?: readonly string[]; readonly notNeeded?: readonly string[] };

export interface CloudFired {
  readonly run: PrepRun;
  readonly payload: string;
}

export interface CloudOptions {
  readonly room: number;
  readonly deadlineMs?: number;
  readonly fire?: (run: PrepRun, payload: string) => Promise<{ session: string; url?: string }>;
}

export interface LaneStarted {
  readonly lane: string;
  readonly deadline: string;
}

export interface Box {
  readonly dir: string;
  readonly launched: PrepRun[];
  readonly laneStarts: LaneStarted[];
  readonly told: Told[];
  readonly recorded: ScheduledOutcome[];
  readonly fired: CloudFired[];
  readonly live: Set<number>;
  readonly units: Map<string, "active" | "terminal">;
  wake(raised: readonly string[], options?: {
    at?: number;
    held?: string;
    places?: readonly { readonly project: string; readonly checkout: string }[];
    launch?: (run: PrepRun) => void | Promise<void>;
    tell?: (fyi: Told) => Promise<unknown>;
    record?: (outcome: ScheduledOutcome) => void | Promise<unknown>;
    unitState?: (unit: string) => "active" | "terminal" | undefined;
    graceMs?: number;
    cloud?: CloudOptions;
    reported?: (attempt: string) => "ok" | "failed" | undefined;
    noted?: (attempt: string) => string | undefined;
    stillOpen?: (question: string) => boolean | Promise<boolean>;
    notNeeded?: (questions: readonly string[]) => Promise<readonly string[]>;
    laneStarted?: (lane: LaneStarted) => Promise<unknown> | void;
    slotWaits?: PrepSlotWaits;
  }): Promise<Wake>;
  pending(): Promise<string[]>;
  journal(run: PrepRun): Promise<AttemptJournal>;
  unitStarts(run: PrepRun, pid: number): Promise<void>;
  unitEnds(run: PrepRun, code: number | undefined, options?: { report?: boolean }): Promise<void>;
  exists(file: string): Promise<boolean>;
}

export const reportOf = (run: PrepRun): string => path.join(path.dirname(run.files.brief), `${run.name}.md`);
export const sessionOf = (run: PrepRun): string => path.join(path.dirname(run.files.brief), `${run.name}.session`);
export const pidOf = (run: PrepRun): string => path.join(path.dirname(run.files.brief), `${run.name}.pid`);
export const unitOf = (run: PrepRun): string => (run as PrepRun & { readonly unit: string }).unit;

export interface PrepLease {
  readonly ticket: string;
  readonly inUse: number;
  release(): Promise<void>;
}

export interface PrepLeaseGuard {
  takeLease(run: PrepRun): Promise<PrepLease | undefined>;
  releaseLease(ticket: string): Promise<void>;
}

export function inMemoryLeaseGuard(): PrepLeaseGuard {
  const held = new Map<string, string>();
  let next = 0;
  const releaseLease = async (ticket: string): Promise<void> => {
    for (const [question, one] of held) if (one === ticket) held.delete(question);
  };
  return {
    takeLease: async (run) => {
      const question = run.questions[0]!;
      if (held.has(question)) return undefined;
      const ticket = String(++next);
      held.set(question, ticket);
      return { ticket, inUse: 0, release: () => releaseLease(ticket) };
    },
    releaseLease,
  };
}

export async function withBox(body: (box: Box) => Promise<void>, guard: PrepLeaseGuard = inMemoryLeaseGuard()): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "question-prep-"));
  const launched: PrepRun[] = [];
  const told: Told[] = [];
  const recorded: ScheduledOutcome[] = [];
  const fired: CloudFired[] = [];
  const laneStarts: LaneStarted[] = [];
  const live = new Set<number>();
  const units = new Map<string, "active" | "terminal">();
  const exists = (file: string) => access(file).then(() => true, () => false);
  const journal = async (run: PrepRun) => JSON.parse(await readFile(path.join(dir, `${run.name}.questions.json`), "utf8")) as AttemptJournal;
  const box: Box = {
    dir,
    launched,
    laneStarts,
    told,
    recorded,
    fired,
    live,
    units,
    wake: (raised, { at = 0, held, places, launch, tell, record, unitState, graceMs, cloud, reported, noted, stillOpen, notNeeded, laneStarted, slotWaits } = {}) =>
      wakeQuestionPrep({
        dir,
        raised,
        process: PROCESS,
        now: new Date(T0.getTime() + at * SECOND),
        alive: (pid) => live.has(pid),
        launch: launch ?? ((run) => void launched.push(run)),
        tell: tell ?? (async (fyi) => void told.push(fyi)),
        record: record ?? ((outcome) => void recorded.push(outcome)),
        unitState: unitState ?? ((unit) => units.get(unit)),
        takeLease: guard.takeLease,
        releaseLease: guard.releaseLease,
        ...(held === undefined ? {} : { held }),
        ...(places === undefined ? {} : { places }),
        ...(graceMs === undefined ? {} : { graceMs }),
        ...(cloud === undefined
          ? {}
          : {
              cloud: {
                room: cloud.room,
                ...(cloud.deadlineMs === undefined ? {} : { deadlineMs: cloud.deadlineMs }),
                fire: cloud.fire ?? (async (run, payload) => {
                  fired.push({ run, payload });
                  return { session: `session_${fired.length}`, url: `https://cloud.example/session_${fired.length}` };
                }),
              },
            }),
        ...(reported === undefined ? {} : { reported }),
        ...(noted === undefined ? {} : { noted }),
        ...(stillOpen === undefined ? {} : { stillOpen }), ...(notNeeded === undefined ? {} : { notNeeded }),
        laneStarted: laneStarted ?? ((lane) => void laneStarts.push(lane)), ...(slotWaits === undefined ? {} : { slotWaits }),
      }),
    pending: async () => (await exists(path.join(dir, "pending.json")) ? (JSON.parse(await readFile(path.join(dir, "pending.json"), "utf8")) as string[]) : []),
    journal,
    async unitStarts(run, pid) {
      await writeFile(pidOf(run), `${pid}\n`);
      live.add(pid);
      units.set(unitOf(run), "active");
    },
    async unitEnds(run, code, { report = code === 0 } = {}) {
      if (code !== undefined) await writeFile(run.files.exit, `${code}\n`);
      await writeFile(run.files.ended, code === undefined ? "" : `${code}\n`);
      if (report) {
        await writeFile(reportOf(run), `# ${run.name}\n`);
        const at = new Date(Date.parse((await journal(run)).startedAt) + SECOND);
        await utimes(reportOf(run), at, at);
      }
      const pid = await readFile(pidOf(run), "utf8").catch(() => "");
      live.delete(Number(pid.trim()));
      units.set(unitOf(run), "terminal");
    },
    exists,
  };
  try {
    await body(box);
  } finally {
    await removeTemp(dir);
  }
}

export interface SlotQueue extends PrepSlotWaits {
  readonly queued: Set<string>;
  readonly closed: Set<string>;
  readonly unstoppable: Set<string>;
  readonly left: { readonly run: string; readonly unit: string }[];
  unreadable: boolean;
}

export function slotQueue(box: Box, leaving: (run: PrepRun) => Promise<void> = async () => undefined): SlotQueue {
  const queue: SlotQueue = {
    queued: new Set(),
    closed: new Set(),
    unstoppable: new Set(),
    left: [],
    unreadable: false,
    async waiting(runs) {
      if (queue.unreadable) throw new Error("the engine-slots queue cannot be read");
      const asked = new Set(runs.map(({ name }) => name));
      return [...queue.queued].reverse().filter((name) => asked.has(name));
    },
    async leave(run) {
      queue.left.push({ run: run.name, unit: unitOf(run) });
      await leaving(run);
      if (queue.unstoppable.has(run.name)) throw new Error(`Failed to stop ${unitOf(run)}`);
      box.units.set(unitOf(run), "terminal");
      queue.queued.delete(run.name);
    },
    notNeeded: async (questions) => questions.filter((question) => queue.closed.has(question)),
  };
  return queue;
}
