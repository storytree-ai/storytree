// Capability 18 · Scheduled processes
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, writeFile, chmod, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { withTestClient } from "@storytree/library/testing/pg";
import { fc, propertyCheck } from "@storytree/property-checks";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { withLibrary } from "../friction/testing/pg.js";
import { prepUnitCommand, wakeQuestionPrep, type PrepRun, type PrepWake } from "./question-prep.js";

const PROCESS = "process_04f988e3237f";
const T0 = new Date("2026-12-04T09:30:00.000Z");
const SECOND = 1_000;
const Q = ["question_000000000001", "question_000000000002", "question_000000000003", "question_000000000004", "question_000000000005", "question_000000000006"] as const;

interface Told {
  readonly title: string;
  readonly what: string;
  readonly about: string;
  readonly by: string;
  readonly attempt?: string;
}

type AttemptFiles = PrepRun["files"] & { readonly session: string; readonly report: string; readonly pid: string };

interface AttemptJournal {
  readonly questions: readonly string[];
  readonly startedAt: string;
  readonly unit: string;
  readonly files: AttemptFiles;
  readonly launch?: { readonly state: string; readonly at: string; readonly error?: string };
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
}

interface AttemptSummary {
  readonly run: string;
  readonly sessionId?: string;
  readonly diagnostic?: string;
  readonly questions: readonly string[];
  readonly files: AttemptFiles;
}

interface ScheduledOutcome {
  readonly process: string;
  readonly outcome: "ok" | "failed";
  readonly attempt: string;
  readonly note: string;
}

type Wake = PrepWake & { readonly concerns?: readonly AttemptSummary[]; readonly standing?: readonly AttemptSummary[] };

interface Box {
  readonly dir: string;
  readonly launched: PrepRun[];
  readonly told: Told[];
  readonly recorded: ScheduledOutcome[];
  readonly live: Set<number>;
  readonly units: Map<string, "active" | "terminal">;
  wake(raised: readonly string[], options?: {
    at?: number;
    held?: string;
    launch?: (run: PrepRun) => void | Promise<void>;
    tell?: (fyi: Told) => Promise<unknown>;
    record?: (outcome: ScheduledOutcome) => void | Promise<unknown>;
    unitState?: (unit: string) => "active" | "terminal" | undefined;
    graceMs?: number;
  }): Promise<Wake>;
  pending(): Promise<string[]>;
  journal(run: PrepRun): Promise<AttemptJournal>;
  unitStarts(run: PrepRun, pid: number): Promise<void>;
  unitEnds(run: PrepRun, code: number | undefined, options?: { report?: boolean }): Promise<void>;
  exists(file: string): Promise<boolean>;
}

const reportOf = (run: PrepRun): string => path.join(path.dirname(run.files.brief), `${run.name}.md`);
const sessionOf = (run: PrepRun): string => path.join(path.dirname(run.files.brief), `${run.name}.session`);
const pidOf = (run: PrepRun): string => path.join(path.dirname(run.files.brief), `${run.name}.pid`);
const unitOf = (run: PrepRun): string => (run as PrepRun & { readonly unit: string }).unit;

async function withBox(body: (box: Box) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "question-prep-"));
  const launched: PrepRun[] = [];
  const told: Told[] = [];
  const recorded: ScheduledOutcome[] = [];
  const live = new Set<number>();
  const units = new Map<string, "active" | "terminal">();
  const exists = (file: string) => access(file).then(() => true, () => false);
  const journal = async (run: PrepRun) => JSON.parse(await readFile(path.join(dir, `${run.name}.questions.json`), "utf8")) as AttemptJournal;
  const box: Box = {
    dir,
    launched,
    told,
    recorded,
    live,
    units,
    wake: (raised, { at = 0, held, launch, tell, record, unitState, graceMs } = {}) =>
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
        ...(held === undefined ? {} : { held }),
        ...(graceMs === undefined ? {} : { graceMs }),
      }),
    pending: async () => (await exists(path.join(dir, "pending.json")) ? (JSON.parse(await readFile(path.join(dir, "pending.json"), "utf8")) as string[]) : []),
    journal,
    async unitStarts(run, pid) {
      await writeFile(path.join(dir, "prep.pid"), `${pid}\n`);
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

test("18.5 · a committed question creation notifies question_raised with its id; another record kind, an edit and a refused raise do not", async () => {
  await withLibrary(async (library) => {
    await withTestClient(async (client) => {
      const notifications: { channel: string; payload: string }[] = [];
      client.on("notification", ({ channel, payload }) => notifications.push({ channel, payload: payload ?? "" }));
      await client.query("LISTEN question_raised");
      const ask = (arc: string, title: string) => ({ arc, title, stakes: `${title} stakes`, statement: `${title}?`, context: `${title} context`, options: `${title} options` });

      const firstArc = await library.createArc({ title: "First", intent: "Raise one", endState: "Raised" });
      const first = await library.raiseQuestion(ask(firstArc.id, "First question"));
      await waitUntil(() => notifications.length === 1, 1_000, "the first committed question notification");
      assert.deepEqual(notifications, [{ channel: "question_raised", payload: first.id }]);

      await library.editQuestion(first.id, { context: "First context, reworded" });
      const parked = await library.createArc({ title: "Parked", intent: "Wait", endState: "Waited" });
      await library.parkArc(parked.id);
      await assert.rejects(library.raiseQuestion(ask(parked.id, "Parked question")), RangeError);
      const secondArc = await library.createArc({ title: "Second", intent: "Raise another", endState: "Raised" });
      const second = await library.raiseQuestion(ask(secondArc.id, "Second question"));
      await waitUntil(() => notifications.length === 2, 1_000, "the second committed question notification");
      assert.deepEqual(
        notifications,
        [{ channel: "question_raised", payload: first.id }, { channel: "question_raised", payload: second.id }],
        "arc creations, an edit and a refused raise emit no question notification",
      );
    }, `storytree_${library.name}`);
  });
});

test("18.5 · a raise with nothing running atomically journals the whole attempt before one launch, then records its launch outcome, names the process and questions in its brief, and leaves nothing pending", async () => {
  await withBox(async (box) => {
    let observed: AttemptJournal | undefined;
    const woke = await box.wake([Q[0], Q[1]], {
      launch: async (run) => {
        box.launched.push(run);
        observed = await box.journal(run);
      },
    });

    assert.equal(box.launched.length, 1, "launched once");
    const run = box.launched[0]!;
    assert.match(run.name, /^prep-2026-12-04-09-[0-9]+$/);
    assert.deepEqual(run.questions, [Q[0], Q[1]]);
    const files: AttemptFiles = {
      brief: path.join(box.dir, `${run.name}.brief.md`),
      log: path.join(box.dir, `${run.name}.log`),
      err: path.join(box.dir, `${run.name}.err`),
      session: sessionOf(run),
      report: reportOf(run),
      exit: path.join(box.dir, `${run.name}.exit`),
      ended: path.join(box.dir, `${run.name}.ended`),
      pid: pidOf(run),
    };
    assert.deepEqual(run.files, files);
    assert.deepEqual(observed, { questions: [Q[0], Q[1]], startedAt: T0.toISOString(), unit: unitOf(run), files }, "the launcher can observe a complete journal before systemd-run");
    assert.deepEqual(await box.journal(run), { ...observed, launch: { state: "succeeded", at: T0.toISOString() } });
    const brief = await readFile(run.files.brief, "utf8");
    for (const named of [PROCESS, Q[0], Q[1], files.report]) assert.ok(brief.includes(named), `the brief names ${named}`);
    assert.deepEqual(await box.pending(), []);
    assert.deepEqual({ state: woke.state, run: woke.run, pending: woke.pending, failed: woke.failed }, { state: "started", run: run.name, pending: [], failed: [] });
    assert.equal(box.told.length, 0);
  });
});

test("18.5 · raises while a session runs start nothing: their ids are added to pending once each, whether the unit has written its pid or is still within its grace without one", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;

    const early = await box.wake([Q[1]], { at: 30 });
    assert.equal(early.state, "running", "no pid yet, but the run began 30 seconds ago, inside its grace");
    assert.deepEqual(await box.pending(), [Q[1]]);

    await box.unitStarts(run, 4242);
    const queued = await box.wake([Q[1], Q[2]], { at: 600 });
    assert.deepEqual({ state: queued.state, pending: queued.pending }, { state: "running", pending: [Q[1], Q[2]] });
    assert.deepEqual(await box.pending(), [Q[1], Q[2]], "coalesced with no duplicate");
    assert.equal(box.launched.length, 1, "never two runs at once, whatever the run's age while its pid is live");
    assert.equal(box.told.length, 0, "a live run is not a failure");
  });
});

test("18.5 · a run that ends with exit 0 and its own report succeeds without an FYI, then exactly one follow-on run starts with the whole pending set, and a wake after it starts nothing more", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const first = box.launched[0]!;
    await box.unitStarts(first, 4242);
    await box.wake([Q[1]], { at: 60 });
    await box.wake([Q[2]], { at: 120 });
    assert.equal(box.launched.length, 1);

    await box.unitEnds(first, 0);
    const woke = await box.wake([], { at: 180 });
    assert.equal(woke.state, "started");
    assert.equal(box.launched.length, 2);
    const second = box.launched[1]!;
    assert.deepEqual(second.questions, [Q[1], Q[2]]);
    assert.notEqual(second.name, first.name);
    assert.deepEqual(await box.pending(), []);
    assert.equal(box.told.length, 0, "a successful run records no failure");
    const completed = await box.journal(first);
    assert.equal(completed.outcome?.state, "succeeded");
    assert.equal(completed.outcome?.code, 0);
    assert.equal(completed.outcome?.at, new Date(T0.getTime() + 180 * SECOND).toISOString());
    assert.deepEqual(completed.outcome?.questions, [Q[0]]);
    assert.deepEqual(completed.outcome?.files.report, reportOf(first));
    assert.equal(box.told.length, 0);

    assert.equal((await box.wake([], { at: 181 })).state, "running");
    assert.equal(box.launched.length, 2, "the end mark is taken once");

    await box.unitStarts(second, 4343);
    await box.wake([Q[3]], { at: 240 });
    await box.unitEnds(second, 0);
    await box.wake([Q[4]], { at: 300 });
    assert.deepEqual(box.launched[2]?.questions, [Q[3], Q[4]], "pending first, then the question raised with the end mark");
  });
});

test("18.5 · a wake with nothing raised, pending or running is idle and starts nothing", async () => {
  await withBox(async (box) => {
    const woke = await box.wake([]);
    assert.deepEqual({ state: woke.state, pending: woke.pending, failed: woke.failed }, { state: "idle", pending: [], failed: [] });
    assert.equal(box.launched.length, 0);
    assert.equal(box.told.length, 0);
  });
});

test("18.5 · a run's nonzero exit, or an end mark with no exit, tells an FYI for each of its questions naming the run and the code, once, and the questions raised meanwhile still start their follow-on", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], Q[1]]);
    const failing = box.launched[0]!;
    await box.unitStarts(failing, 4242);
    await box.wake([Q[2]], { at: 60 });
    await writeFile(sessionOf(failing), "session-nonzero\n");
    await writeFile(failing.files.err, "engine exited 3\n");
    await box.unitEnds(failing, 3);

    await box.wake([], { at: 120 });
    assert.deepEqual(
      box.told.map(({ about }) => about),
      [Q[0], Q[1]],
      "one FYI for each question of the failed run, none for the one raised while it ran",
    );
    for (const fyi of box.told) {
      assert.equal(fyi.title, "Question prep failed");
      assert.equal(fyi.by, "question prep launcher");
      assert.match(fyi.what, new RegExp(`^prep: .*${failing.name}.*\\b3\\b`));
    }
    assert.ok(await box.exists(path.join(box.dir, `${failing.name}.handled`)), "the run is marked handled");
    const failed = await box.journal(failing);
    assert.equal(failed.outcome?.state, "failed");
    assert.equal(failed.outcome?.code, 3);
    assert.equal(failed.outcome?.sessionId, "session-nonzero");
    assert.equal(failed.outcome?.diagnostic, "engine exited 3");
    assert.deepEqual(failed.outcome?.questions, [Q[0], Q[1]]);
    assert.deepEqual(failed.outcome?.files.report, reportOf(failing));
    assert.deepEqual(box.recorded.map(({ process, outcome, attempt }) => ({ process, outcome, attempt })), [{ process: PROCESS, outcome: "failed", attempt: failing.name }]);
    assert.match(box.recorded[0]?.note ?? "", new RegExp(`${failing.name}.*\\b3\\b`));
    assert.deepEqual(box.launched[1]?.questions, [Q[2]], "the follow-on carries only what was raised, never the failed questions");

    await box.wake([], { at: 180 });
    assert.equal(box.told.length, 2, "told once");

    const second = box.launched[1]!;
    await box.unitStarts(second, 4343);
    await box.unitEnds(second, undefined);
    await box.wake([], { at: 240 });
    assert.deepEqual(box.told.slice(2).map(({ about, title, by }) => ({ about, title, by })), [{ about: Q[2], title: "Question prep failed", by: "question prep launcher" }]);
    assert.match(box.told[2]!.what, new RegExp(`^prep: .*${second.name}`));
  });
});

test("18.5 · a launch that throws tells \"Question prep failed\" with the launch error for each question, reports them failed, and leaves no prep mark or prediction; the failed run blocks no later start", async () => {
  await withLibrary(async (library) => {
    const arc = await library.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
    const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
    const raised = await Promise.all(["Provider", "Sender", "Region"].map(async (title) => (await library.raiseQuestion({ ...ask, title })).id));
    const [first, second, third] = raised as [string, string, string];

    await withBox(async (box) => {
      const error = "systemd-run: unit question-prep already exists";
      const woke = await box.wake([first, second], {
        launch: async (run) => {
          await writeFile(sessionOf(run), "session-launch-failure\n");
          await writeFile(run.files.err, "launch diagnostic\n");
          throw new Error(error);
        },
        tell: async (fyi) => {
          box.told.push(fyi);
          await library.recordFyi({ title: fyi.title, what: fyi.what, about: fyi.about, by: fyi.by });
        },
      });
      assert.ok(woke.run);
      const launchName = woke.run;
      assert.deepEqual({ state: woke.state, failed: woke.failed }, { state: "failed", failed: [first, second] });
      const launchJournal = JSON.parse(await readFile(path.join(box.dir, `${launchName}.questions.json`), "utf8")) as AttemptJournal;
      assert.deepEqual(launchJournal.launch, { state: "failed", at: T0.toISOString(), error });
      assert.deepEqual(launchJournal.questions, [first, second]);
      assert.equal(launchJournal.outcome?.state, "failed");
      assert.equal(launchJournal.outcome?.at, T0.toISOString());
      assert.match(launchJournal.outcome?.reason ?? "", /launch[\s\S]*systemd-run: unit question-prep already exists/i);
      assert.equal(launchJournal.outcome?.sessionId, "session-launch-failure");
      assert.equal(launchJournal.outcome?.diagnostic, "launch diagnostic");
      assert.deepEqual(launchJournal.outcome?.questions, [first, second]);
      assert.deepEqual(launchJournal.outcome?.files, launchJournal.files);
      assert.equal(launchJournal.recordedAt, T0.toISOString());
      assert.deepEqual(launchJournal.surfacedQuestions, [first, second]);
      assert.equal(launchJournal.surfacedAt, T0.toISOString());
      assert.deepEqual(box.recorded.map(({ process, outcome, attempt }) => ({ process, outcome, attempt })), [{ process: PROCESS, outcome: "failed", attempt: launchName }]);
      assert.match(box.recorded[0]?.note ?? "", new RegExp(`launch[\\s\\S]*systemd-run: unit question-prep already exists[\\s\\S]*\\[attempt=${launchName}\\]`, "i"));
      assert.deepEqual(box.told.map(({ title, about, by, attempt }) => ({ title, about, by, attempt })), [first, second].map((about) => ({ title: "Question prep failed", about, by: "question prep launcher", attempt: launchName })));
      for (const fyi of box.told) assert.match(fyi.what, new RegExp(`^launch: .*systemd-run: unit question-prep already exists; session session-launch-failure; diagnostic launch diagnostic; \\[attempt=${launchName}\\]$`));
      assert.deepEqual(woke.concerns?.map(({ run, questions }) => ({ run, questions })), [{ run: launchName, questions: [first, second] }]);
      assert.deepEqual(woke.standing, []);
      assert.match(woke.said, new RegExp(`Concerns:[\\s\\S]*${launchName}[\\s\\S]*session session-launch-failure[\\s\\S]*diagnostic launch diagnostic`));
      const fyis = await library.unheardFyis();
      assert.deepEqual(
        fyis.map(({ fields }) => ({ title: fields.title, about: fields.about, by: fields.by })).sort((a, b) => a.about.localeCompare(b.about)),
        [first, second].sort().map((about) => ({ title: "Question prep failed", about, by: "question prep launcher" })),
      );
      for (const { fields } of fyis) assert.match(fields.what, new RegExp(`^launch: .*systemd-run: unit question-prep already exists; session session-launch-failure; diagnostic launch diagnostic; \\[attempt=${launchName}\\]$`));
      for (const id of [first, second]) {
        assert.equal(await library.questionPrediction(id), null, "no sealed prediction");
        assert.equal(((await library.get(id))?.fields as { prep?: unknown } | undefined)?.prep, undefined, "no prep mark");
      }
      assert.deepEqual(await box.pending(), [], "a failed start is not kept to be told again");

      const reconciled = await box.wake([], { at: 1 });
      assert.equal(reconciled.state, "idle");
      assert.deepEqual(reconciled.concerns, []);
      assert.deepEqual(reconciled.standing?.map(({ run, questions }) => ({ run, questions })), [{ run: launchName, questions: [first, second] }]);
      assert.match(reconciled.said, new RegExp(`Standing:[\\s\\S]*${launchName}[\\s\\S]*session session-launch-failure[\\s\\S]*diagnostic launch diagnostic`));
      assert.equal(box.told.length, 2, "reconciliation does not repeat either FYI");
      assert.equal(box.recorded.length, 1, "reconciliation does not repeat the scheduled failure");
      box.recorded.push({ process: PROCESS, outcome: "ok", attempt: "retry-start-only", note: "retry started" });

      const later = await box.wake([third], { at: 10 });
      assert.equal(later.state, "started", "the failed run does not count as running");
      assert.deepEqual(box.launched.map(({ questions }) => questions), [[third]]);
      assert.deepEqual(later.standing?.map(({ run }) => run), [launchName], "a retry's start-only ok does not hide the launch failure");
      const duringRetry = await box.wake([], { at: 11 });
      assert.equal(duringRetry.state, "running");
      assert.deepEqual(duringRetry.standing?.map(({ run }) => run), [launchName]);
      assert.equal(box.told.length, 2);
      assert.equal(box.recorded.filter(({ attempt }) => attempt === launchName).length, 1);
    });
  });
});

test("18.5 · a launch that rejects is told the same way, for each question, with the rejection's message", async () => {
  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1]], {
      launch: async (run) => {
        await writeFile(sessionOf(run), " \t\n");
        throw new Error("spawn EAGAIN");
      },
    });
    assert.deepEqual({ state: woke.state, failed: woke.failed }, { state: "failed", failed: [Q[0], Q[1]] });
    const journal = JSON.parse(await readFile(path.join(box.dir, `${woke.run}.questions.json`), "utf8")) as AttemptJournal;
    assert.equal(journal.outcome?.sessionId, undefined, "a whitespace-only launch session is no session id");
    assert.deepEqual(box.told.map(({ about }) => about), [Q[0], Q[1]]);
    for (const fyi of box.told) {
      assert.equal(fyi.title, "Question prep failed");
      assert.equal(fyi.by, "question prep launcher");
      assert.equal(fyi.attempt, woke.run);
      assert.match(fyi.what, new RegExp(`^launch: .*spawn EAGAIN; \\[attempt=${woke.run}\\]$`));
    }
  });
});

test("18.5 · a run with no end mark past its grace and no live pid is told failed once as ending with no end mark, and no longer blocks a start; one with a live pid is not", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const lost = box.launched[0]!;

    const inside = await box.wake([Q[1]], { at: 119 });
    assert.equal(inside.state, "running", "a pid-less run is still starting within its grace");
    assert.equal(box.told.length, 0);

    await box.unitStarts(lost, 4242);
    await writeFile(path.join(box.dir, "prep.pid"), "9999\n");
    const alive = await box.wake([], { at: 3_600, unitState: () => undefined });
    assert.equal(alive.state, "running", "the attempt's own live pid holds it when the global pid is stale");
    assert.equal(box.launched.length, 1);
    assert.equal(box.told.length, 0);
    assert.equal((await box.journal(lost)).outcome, undefined);

    box.live.delete(4242);
    const dead = await box.wake([], { at: 3_601, unitState: () => undefined });
    assert.equal(dead.state, "started", "a dead attempt pid past grace permits reconciliation and the follow-on");
    assert.deepEqual(box.launched[1]?.questions, [Q[1]]);
    assert.deepEqual({ title: box.told[0]?.title, about: box.told[0]?.about, by: box.told[0]?.by }, { title: "Question prep failed", about: Q[0], by: "question prep launcher" });
    assert.match(box.told[0]!.what, new RegExp(`^prep: .*${lost.name}.*no end mark`));
    assert.equal((await box.journal(lost)).outcome?.state, "failed");
    assert.ok(await box.exists(path.join(box.dir, `${lost.name}.handled`)));

    await box.wake([], { at: 3_602 });
    assert.equal(box.told.length, 1, "told once");
  });
});

test("18.5 · an exact-unit terminal reading reconciles a missing end mark as a durable no-report failure instead of waiting for grace or a global pid", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const lost = box.launched[0]!;
    await box.unitStarts(lost, 4242);
    box.live.delete(4242);
    box.units.set(unitOf(lost), "terminal");

    const inside = await box.wake([Q[1]], { at: 30, unitState: (unit) => unit === unitOf(lost) ? "terminal" : undefined });
    assert.equal(inside.state, "started", "the exact unit is terminal even inside the old pid-less grace");
    assert.deepEqual(box.launched[1]?.questions, [Q[1]]);
    assert.equal(box.told.length, 1);
    assert.match(box.told[0]!.what, new RegExp(`^prep: .*${lost.name}.*no (end mark|report)`));
    const journal = await box.journal(lost);
    assert.equal(journal.outcome?.state, "failed");
    assert.match(journal.outcome?.reason ?? "", /terminal|no end mark|no report/);

    await box.wake([], { at: 31 });
    assert.equal(box.told.length, 1, "the exact-unit failure is surfaced once");
  });
});

test("18.5 · an active exact attempt is adopted without a duplicate launch even when its global pid reading is stale", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    await box.unitStarts(run, 4242);
    box.live.delete(4242);

    const adopted = await box.wake([Q[1]], { at: 3_600, unitState: (unit) => unit === unitOf(run) ? "active" : undefined });
    assert.equal(adopted.state, "running");
    assert.equal(box.launched.length, 1);
    assert.deepEqual(adopted.pending, [Q[1]]);
    assert.equal(box.told.length, 0);
    assert.equal((await box.journal(run)).outcome, undefined);
  });
});

test("18.5 · a crash after launch but before its launch-outcome update is reconciled from the attempt's terminal unit and evidence", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    const interrupted = JSON.parse(await readFile(path.join(box.dir, `${run.name}.questions.json`), "utf8")) as Record<string, unknown>;
    delete interrupted.launch;
    await writeFile(path.join(box.dir, `${run.name}.questions.json`), JSON.stringify(interrupted));
    box.units.set(unitOf(run), "terminal");
    await writeFile(run.files.exit, "0\n");

    const woke = await box.wake([], { at: 60, unitState: () => "terminal" });
    assert.equal(woke.state, "idle");
    const journal = await box.journal(run);
    assert.equal(journal.outcome?.state, "failed");
    assert.equal(journal.outcome?.code, 0);
    assert.match(journal.outcome?.reason ?? "", /report/);
    assert.deepEqual(box.told.map(({ about }) => about), [Q[0]]);
  });
});

test("18.5 · exit 0 without its attempt report is durably failed with session and diagnostic evidence, recorded and told before its markers, with the outcome persisted before only its own pid is cleaned", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], Q[1]]);
    const run = box.launched[0]!;
    await box.unitStarts(run, 4242);
    await writeFile(sessionOf(run), "session-zero-no-report\n");
    await writeFile(run.files.err, "claude-code: unrecognized_model\n");
    await writeFile(run.files.log, "engine returned successfully without the report\n");
    await box.unitEnds(run, 0, { report: false });
    await writeFile(path.join(box.dir, "prep.pid"), "4343\n");
    const at = new Date(T0.getTime() + 60 * SECOND).toISOString();

    const woke = await box.wake([], {
      at: 60,
      record: async (outcome) => {
        const during = await box.journal(run);
        assert.equal(during.outcome?.state, "failed", "the terminal outcome is durable before the external outcome write");
        assert.equal(during.recordedAt, undefined, "the external-write marker is not written early");
        assert.equal(await box.exists(pidOf(run)), true, "the attempt pid is not cleaned before its outcome");
        box.recorded.push(outcome);
      },
      tell: async (fyi) => {
        const during = await box.journal(run);
        assert.equal(during.recordedAt, at, "the scheduled outcome is marked before briefing");
        assert.equal(during.surfacedQuestions?.includes(fyi.about) ?? false, false, "each FYI precedes its surfaced marker");
        box.told.push(fyi);
      },
    });

    assert.equal(woke.state, "idle");
    const journal = await box.journal(run);
    assert.equal(journal.outcome?.state, "failed");
    assert.equal(journal.outcome?.at, at);
    assert.equal(journal.outcome?.code, 0);
    assert.match(journal.outcome?.reason ?? "", /exit 0.*report|report.*exit 0/);
    assert.equal(journal.outcome?.sessionId, "session-zero-no-report");
    assert.equal(journal.outcome?.diagnostic, "claude-code: unrecognized_model");
    assert.deepEqual(journal.outcome?.questions, [Q[0], Q[1]]);
    assert.deepEqual(journal.outcome?.files, { ...journal.files });
    assert.equal(journal.recordedAt, at);
    assert.deepEqual(journal.surfacedQuestions, [Q[0], Q[1]]);
    assert.equal(journal.surfacedAt, at);
    assert.deepEqual(box.recorded.map(({ process, outcome, attempt }) => ({ process, outcome, attempt })), [{ process: PROCESS, outcome: "failed", attempt: run.name }]);
    assert.equal(box.recorded[0]?.note, `run ${run.name} ended with exit 0 but no report; session session-zero-no-report; diagnostic claude-code: unrecognized_model; [attempt=${run.name}]`);
    assert.deepEqual(box.told.map(({ title, about, by }) => ({ title, about, by })), [Q[0], Q[1]].map((about) => ({ title: "Question prep failed", about, by: "question prep launcher" })));
    assert.match(box.told[0]!.what, /session-zero-no-report[\s\S]*unrecognized_model|unrecognized_model[\s\S]*session-zero-no-report/);
    assert.deepEqual(woke.concerns?.map(({ run: name, sessionId, diagnostic, questions }) => ({ run: name, sessionId, diagnostic, questions })), [{ run: run.name, sessionId: "session-zero-no-report", diagnostic: "claude-code: unrecognized_model", questions: [Q[0], Q[1]] }]);
    assert.deepEqual(woke.standing, []);
    assert.match(woke.said, new RegExp(`Concerns[\\s\\S]*${run.name}`));
    assert.equal(await box.exists(pidOf(run)), false, "the matching attempt pid is removed after its outcome");
    assert.equal((await readFile(path.join(box.dir, "prep.pid"), "utf8")).trim(), "4343", "another attempt's global pid is left alone");
    for (const file of [run.files.brief, run.files.log, run.files.err, sessionOf(run), run.files.exit, run.files.ended, path.join(box.dir, `${run.name}.questions.json`)]) {
      assert.equal(await box.exists(file), true, `${path.basename(file)} remains as attempt evidence`);
    }
  });
});

test("18.5 · stale evidence and another attempt's report or session path cannot make an attempt succeed", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    await box.unitStarts(run, 4242);
    await writeFile(reportOf(run), "# an earlier attempt\n");
    await writeFile(sessionOf(run), "stale-session\n");
    await writeFile(run.files.err, "stale diagnostic\n");
    const stale = new Date(Date.parse((await box.journal(run)).startedAt) - SECOND);
    for (const file of [reportOf(run), sessionOf(run), run.files.err]) await utimes(file, stale, stale);
    await box.unitEnds(run, 0, { report: false });

    await box.wake([], { at: 60 });
    const journal = await box.journal(run);
    assert.equal(journal.outcome?.state, "failed", "a report older than startedAt is not this attempt's report");
    assert.equal(journal.outcome?.sessionId, undefined);
    assert.equal(journal.outcome?.diagnostic, undefined);
  });

  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    await box.unitStarts(run, 4242);
    const foreign = JSON.parse(await readFile(path.join(box.dir, `${run.name}.questions.json`), "utf8")) as AttemptJournal & { files: { report: string; session: string } };
    const otherReport = path.join(box.dir, "prep-other.md");
    const otherSession = path.join(box.dir, "prep-other.session");
    await writeFile(otherReport, "# another attempt succeeded\n");
    await writeFile(otherSession, "another-attempt-session\n");
    await writeFile(path.join(box.dir, `${run.name}.questions.json`), JSON.stringify({ ...foreign, files: { ...foreign.files, report: otherReport, session: otherSession } }));
    await box.unitEnds(run, 0, { report: false });

    await box.wake([], { at: 60 });
    const journal = await box.journal(run);
    assert.equal(journal.outcome?.state, "failed", "another attempt's report path is rejected");
    assert.equal(journal.outcome?.sessionId, undefined, "another attempt's session path is rejected");
  });
});

test("18.5 · an unsurfaced failure reads as Concerns, a surfaced unresolved one as Standing through a retry's start-only ok, and only the retry's own successful report resolves it", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const failedRun = box.launched[0]!;
    await box.unitStarts(failedRun, 4242);
    await writeFile(sessionOf(failedRun), "session-standing\n");
    await box.unitEnds(failedRun, 0, { report: false });

    const concern = await box.wake([], { at: 60 });
    assert.deepEqual(concern.concerns?.map(({ run }) => run), [failedRun.name]);
    assert.deepEqual(concern.standing, []);
    assert.deepEqual((await box.journal(failedRun)).surfacedQuestions, [Q[0]]);

    const standing = await box.wake([], { at: 61 });
    assert.deepEqual(standing.concerns, []);
    assert.deepEqual(standing.standing?.map(({ run, sessionId }) => ({ run, sessionId })), [{ run: failedRun.name, sessionId: "session-standing" }]);
    assert.match(standing.said, new RegExp(`Standing[\\s\\S]*${failedRun.name}`));
    assert.equal(box.told.length, 1);

    const retry = await box.wake([Q[1]], { at: 120 });
    assert.equal(retry.state, "started");
    const retryRun = box.launched[1]!;
    assert.notEqual(retryRun.name, failedRun.name);
    box.recorded.push({ process: PROCESS, outcome: "ok", attempt: retryRun.name, note: `retry ${retryRun.name} started` });
    await box.unitStarts(retryRun, 4343);
    const duringRetry = await box.wake([], { at: 121 });
    assert.deepEqual(duringRetry.standing?.map(({ run }) => run), [failedRun.name], "the start-only ok does not erase journal-backed visibility");
    assert.equal((await box.journal(failedRun)).resolvedAt, undefined);

    await box.unitEnds(retryRun, 0);
    const resolved = await box.wake([], { at: 180 });
    assert.deepEqual(resolved.concerns, []);
    assert.deepEqual(resolved.standing, []);
    assert.equal((await box.journal(retryRun)).outcome?.state, "succeeded");
    assert.equal((await box.journal(failedRun)).resolvedAt, new Date(T0.getTime() + 180 * SECOND).toISOString());
    assert.equal(box.told.length, 1, "resolution writes no second failure FYI");
  });
});

test("18.5 · with a reason given that a voice run holds the box, a wake with nothing running still starts one run for every pending id and its said line names the reason; while that run is active a held wake only adds its ids to pending", async () => {
  await withBox(async (box) => {
    const held = await box.wake([Q[0], Q[1]], { held: "voice run 7 holds the box" });
    assert.equal(held.state, "started");
    assert.ok(held.said.includes("voice run 7 holds the box"), held.said);
    assert.deepEqual(held.pending, []);
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0], Q[1]]]);
    assert.deepEqual(await box.pending(), []);

    const during = await box.wake([Q[2]], { at: 30, held: "voice run 8 holds the box" });
    assert.equal(during.state, "running");
    assert.deepEqual(during.pending, [Q[2]]);
    assert.equal(box.launched.length, 1, "a held wake never starts a second run beside the active one");
    assert.deepEqual(await box.pending(), [Q[2]]);
  });
});

const RUN: PrepRun = {
  name: "prep-2026-12-04-09-1",
  questions: [Q[0]],
  files: {
    brief: "/lanes/question-prep/prep-2026-12-04-09-1.brief.md",
    log: "/lanes/question-prep/prep-2026-12-04-09-1.log",
    err: "/lanes/question-prep/prep-2026-12-04-09-1.err",
    session: "/lanes/question-prep/prep-2026-12-04-09-1.session",
    report: "/lanes/question-prep/prep-2026-12-04-09-1.md",
    exit: "/lanes/question-prep/prep-2026-12-04-09-1.exit",
    ended: "/lanes/question-prep/prep-2026-12-04-09-1.ended",
    pid: "/lanes/question-prep/prep-2026-12-04-09-1.pid",
  },
};

test("18.5 · runs are numbered per hour: the first in an hour is prep-<date>-<hour>-1, the next in the same hour -2, and a new hour starts again at 1", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    await box.unitStarts(box.launched[0]!, 4242);
    await box.unitEnds(box.launched[0]!, 0);
    await box.wake([Q[1]], { at: 60 });
    await box.unitStarts(box.launched[1]!, 4343);
    await box.unitEnds(box.launched[1]!, 0);
    await box.wake([Q[2]], { at: 3600 });

    assert.deepEqual(box.launched.map((run) => run.name), ["prep-2026-12-04-09-1", "prep-2026-12-04-09-2", "prep-2026-12-04-10-1"]);
  });
});

test("18.5 · each attempt's unit is question-<name>-<8 lowercase hex> and is the unit its journal records, so two attempts with the same name in two prep folders (same hour, both n=1) get different units while names stay prep-<date>-<hour>-<n>", async () => {
  await withBox(async (first) => {
    await withBox(async (second) => {
      await first.wake([Q[0]]);
      await second.wake([Q[0]]);
      const a = first.launched[0]!;
      const b = second.launched[0]!;

      assert.deepEqual([a.name, b.name], ["prep-2026-12-04-09-1", "prep-2026-12-04-09-1"]);
      assert.match(unitOf(a), /^question-prep-2026-12-04-09-1-[0-9a-f]{8}$/);
      assert.match(unitOf(b), /^question-prep-2026-12-04-09-1-[0-9a-f]{8}$/);
      assert.notEqual(unitOf(a), unitOf(b), "the same name in another folder is another unit");
      assert.equal((await first.journal(a)).unit, unitOf(a));
      assert.equal((await second.journal(b)).unit, unitOf(b));

      await first.unitStarts(a, 4242);
      await first.unitEnds(a, 0);
      await first.wake([Q[1]], { at: 60 });
      const next = first.launched[1]!;
      assert.equal(next.name, "prep-2026-12-04-09-2");
      assert.match(unitOf(next), /^question-prep-2026-12-04-09-2-[0-9a-f]{8}$/);
      assert.equal((await first.journal(next)).unit, unitOf(next));
    });
  });
});

test("18.5 · a journal written before per-attempt units, whose unit is exactly question-<name>, still reconciles as its exact unit: active keeps the attempt running without a relaunch, terminal with exit 0 and its report succeeds it", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    const legacy = `question-${run.name}`;
    const journalFile = path.join(box.dir, `${run.name}.questions.json`);
    await writeFile(journalFile, JSON.stringify({ ...(await box.journal(run)), unit: legacy }));
    await box.unitStarts(run, 4242);
    box.live.delete(4242);

    const adopted = await box.wake([Q[1]], { at: 3_600, unitState: (unit) => unit === legacy ? "active" : undefined });
    assert.equal(adopted.state, "running");
    assert.equal(box.launched.length, 1, "no duplicate launch");
    assert.equal((await box.journal(run)).outcome, undefined);

    await box.unitEnds(run, 0);
    const settled = await box.wake([], { at: 3_601, unitState: (unit) => unit === legacy ? "terminal" : undefined });
    assert.equal((await box.journal(run)).outcome?.state, "succeeded");
    assert.equal(box.told.length, 0);
    assert.equal(settled.state, "started", "the follow-on for the pending question starts");
    assert.deepEqual(box.launched[1]?.questions, [Q[1]]);
  });
});

test("18.5 · a journal whose unit is not this attempt's own (another name's unit, a non-hex suffix) or whose files are not this attempt's is not adopted though its unit reads active: past its grace with no pid it is failed with no end mark and nothing runs on its word", async () => {
  const cases: readonly [string, (run: PrepRun) => { unit?: string; files?: unknown }][] = [
    ["a suffix that is not eight lowercase hex", (run) => ({ unit: `question-${run.name}-zzzzzzzz` })],
    ["a suffix of nine hex characters", (run) => ({ unit: `question-${run.name}-0123abcd4` })],
    ["a unit named for another attempt", () => ({ unit: "question-prep-2026-12-04-08-1-0123abcd" })],
    ["files that are another attempt's", (run) => ({ files: { ...run.files, brief: path.join(path.dirname(run.files.brief), "prep-other.brief.md") } })],
  ];
  for (const [what, tamper] of cases) {
    await withBox(async (box) => {
      await box.wake([Q[0]]);
      const run = box.launched[0]!;
      const changed = { ...(await box.journal(run)), ...tamper(run) };
      await writeFile(path.join(box.dir, `${run.name}.questions.json`), JSON.stringify(changed));

      const woke = await box.wake([], { at: 3_600, unitState: (unit) => unit === changed.unit ? "active" : undefined });

      assert.equal(woke.state, "idle", `${what}: the unit is not adopted as running`);
      assert.equal((await box.journal(run)).outcome?.state, "failed", what);
      assert.match((await box.journal(run)).outcome?.reason ?? "", /no end mark/, what);
      assert.deepEqual(box.told.map(({ about }) => about), [Q[0]], what);
    });
  }
});

const UNIT_RUN = { ...RUN, unit: "question-prep-2026-12-04-09-1-0badf00d" } as PrepRun;

test("18.5 · the prep unit's command is systemd-run for its own user unit, named by the run's unit, with the box's PATH and HOME and the repository as its working directory, running one shell script", () => {
  const argv = prepUnitCommand(UNIT_RUN, { home: "/home/owner", path: "/usr/local/bin:/home/owner/.local/bin:/usr/bin", repoDir: "/home/owner/code/storytree03", runLane: "/home/owner/storytree-lanes/run-lane.sh" });
  assert.deepEqual(argv.slice(0, 9), [
    "systemd-run",
    "--user",
    "--collect",
    "--unit=question-prep-2026-12-04-09-1-0badf00d",
    "--setenv=PATH=/usr/local/bin:/home/owner/.local/bin:/usr/bin",
    "--setenv=HOME=/home/owner",
    "--working-directory=/home/owner/code/storytree03",
    "bash",
    "-c",
  ]);
  assert.equal(argv.length, 10);
});

test("18.5 · a caller PATH lacking the home's .local/bin gains it, keeping every caller entry, so a prep started by a service still finds the claude engine; a PATH already holding it gains no second copy", () => {
  const env = { home: "/home/owner", repoDir: "/home/owner/code/storytree03", runLane: "/home/owner/storytree-lanes/run-lane.sh" };
  const entriesOf = (path: string): string[] => {
    const setenv = prepUnitCommand(RUN, { ...env, path }).find((arg) => arg.startsWith("--setenv=PATH="));
    assert.notEqual(setenv, undefined, "the unit command sets PATH");
    return (setenv as string).slice("--setenv=PATH=".length).split(":");
  };
  const service = ["/home/owner/.nvm/versions/node/v24.19.0/bin", "/usr/local/bin", "/usr/bin", "/bin"];

  const lacking = entriesOf(service.join(":"));
  assert.equal(lacking.filter((entry) => entry === "/home/owner/.local/bin").length, 1);
  assert.deepEqual(lacking.filter((entry) => entry !== "/home/owner/.local/bin"), service);

  const holding = entriesOf(["/usr/bin", "/home/owner/.local/bin", "/bin"].join(":"));
  assert.deepEqual([...holding].sort(), ["/bin", "/home/owner/.local/bin", "/usr/bin"]);
});

test("18.5 · for any service-shaped caller PATH over any home, in any order and with empty entries, the unit's PATH holds the home's .local/bin exactly once and every non-empty caller entry in order (escape_ffbe4eb3b781)", async (t) => {
  const servicePaths = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/).chain((user) => {
    const home = `/home/${user}`;
    const folders = ["/usr/local/bin", "/usr/bin", "/bin", "/snap/bin", `${home}/.nvm/versions/node/v24.19.0/bin`, `${home}/.local/bin`];
    return fc.record({
      kept: fc.uniqueArray(fc.constantFrom(...folders), { maxLength: folders.length }),
      gaps: fc.array(fc.boolean(), { minLength: folders.length + 1, maxLength: folders.length + 1 }),
    }).map(({ kept, gaps }) => ({ home, kept, path: [...kept.flatMap((entry, i) => (gaps[i] ? ["", entry] : [entry])), ...(gaps[kept.length] ? [""] : [])].join(":") }));
  });
  await propertyCheck(t, { why: { pattern: "escape_ffbe4eb3b781" } }, fc.property(servicePaths, ({ home, kept, path: callerPath }) => {
    const argv = prepUnitCommand(RUN, { home, path: callerPath, repoDir: `${home}/code/storytree03`, runLane: `${home}/storytree-lanes/run-lane.sh` });
    const setenv = argv.find((arg) => arg.startsWith("--setenv=PATH="));
    assert.notEqual(setenv, undefined, "the unit command sets PATH");
    const entries = (setenv as string).slice("--setenv=PATH=".length).split(":");
    const localBin = `${home}/.local/bin`;
    assert.equal(entries.filter((entry) => entry === localBin).length, 1, `${localBin} is on the unit's PATH once: ${entries.join(":")}`);
    assert.deepEqual(entries.filter((entry) => entry !== localBin), kept.filter((entry) => entry !== localBin), "every non-empty caller entry stays, in order");
    assert.ok(!entries.includes(""), "no empty entry");
  }));
});

test("18.5 · the prep unit's script writes its own global and attempt pids, runs the lane with the brief, log and err files, writes an exit-bearing end mark on every normal exit and leaves both pids for reconciliation, exiting with the lane's status", { skip: process.platform === "win32" ? "platform:win32: the unit's shell script runs under systemd on the Mint box, which Windows has not" : false }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "question-prep-unit-"));
  try {
    const run: PrepRun = {
      name: "prep-2026-12-04-09-2",
      questions: [Q[0]],
      files: {
        brief: path.join(dir, "prep-2026-12-04-09-2.brief.md"),
        log: path.join(dir, "prep-2026-12-04-09-2.log"),
        err: path.join(dir, "prep-2026-12-04-09-2.err"),
        session: path.join(dir, "prep-2026-12-04-09-2.session"),
        report: path.join(dir, "prep-2026-12-04-09-2.md"),
        exit: path.join(dir, "prep-2026-12-04-09-2.exit"),
        ended: path.join(dir, "prep-2026-12-04-09-2.ended"),
        pid: path.join(dir, "prep-2026-12-04-09-2.pid"),
      },
    };
    const runLane = path.join(dir, "run-lane.sh");
    await writeFile(runLane, `printf '%s\\n' "$1" "$2" "$3" > "${dir}/lane.args"\ncat "${dir}/prep.pid" > "${dir}/lane.pid"\nprintf '%s\\n' "$PPID" > "${dir}/lane.ppid"\nexit 7\n`);
    await chmod(runLane, 0o755);
    const argv = prepUnitCommand(run, { home: dir, path: process.env.PATH ?? "", repoDir: dir, runLane });
    const script = argv.at(-1)!.replaceAll("$$", () => "$");

    const result = spawnSync("bash", ["-c", script], { cwd: dir, env: { ...process.env, HOME: dir } });

    assert.equal(result.status, 7, "the unit exits with the lane's status");
    assert.deepEqual((await readFile(path.join(dir, "lane.args"), "utf8")).split("\n").slice(0, 3), [run.files.brief, run.files.log, run.files.err]);
    assert.equal((await readFile(path.join(dir, "lane.pid"), "utf8")).trim(), (await readFile(path.join(dir, "lane.ppid"), "utf8")).trim(), "prep.pid held the starting shell's own pid while the lane ran");
    assert.equal((await readFile(run.files.exit, "utf8")).trim(), "7");
    assert.equal(await readFile(run.files.ended, "utf8"), "7\n");
    const pid = (await readFile(path.join(dir, "prep.pid"), "utf8")).trim();
    assert.equal(pid, (await readFile(path.join(dir, "lane.pid"), "utf8")).trim(), "the global pid remains for reconciliation");
    assert.equal((await readFile(run.files.pid, "utf8")).trim(), pid, "the attempt pid remains for outcome-first cleanup");
  } finally {
    await removeTemp(dir);
  }
});
