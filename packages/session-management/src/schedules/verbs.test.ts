import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as leaseCore from "@storytree/leases";
import { connect, useStoryKinds, type Library } from "@storytree/library";
import { feedbackKinds, routeFeedback, sendFeedback } from "@storytree/surface-feedback/kinds";
import { VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { removeTemp } from "@storytree/test-waits";
import pg from "pg";

import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { withLibrary } from "../friction/testing/pg.js";
import type { SessionVerbContext } from "../sessions/verbs.js";
import type { PrepRun } from "./question-prep.js";
import { Q, SECOND, T0, pidOf, unitOf, withBox, type Box, type PrepLeaseGuard } from "./testing/question-prep.js";
import { SCHEDULE_FAMILIES } from "./verbs.js";

useStoryKinds(feedbackKinds);

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const MINUTE = 60_000;

const verbNamed = (name: string): Verb<VerbInputs, SessionVerbContext> => SCHEDULE_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === name)!;
const due = verbNamed("due");
const ran = verbNamed("ran");
const prepWake = verbNamed("prep-wake");

const NOTE = { text: "The arcs drawer hides the island I clicked", surface: "arcs", version: "0.3.99", window: { width: 1440, height: 960 }, theme: "dark" as const, at: "2026-10-21T12:00:00.000Z" };
const PROCESS = { description: "A routine", statement: "S", trigger: "When due", steps: "1. Do it", surfaces: "The box", failureModes: "None" };

async function withRunner(body: (context: SessionVerbContext & { server: NonNullable<SessionVerbContext["server"]> }, library: Library, log: ActivityLog) => Promise<void>): Promise<void> {
  const server = await connect({ url: testServerUrl() });
  try {
    await withLibrary(async (library) => {
      const log = await openActivityLog(testServerUrl());
      try {
        await body({ library, log, server, project: library.name, session: "runner", harness: "claude-code", folder: process.cwd() }, library, log);
      } finally {
        await log.close();
        const db = await leaseCore.leasesPool(server);
        await db.query("DELETE FROM lease_tickets WHERE key LIKE 'question-prep%'");
      }
    });
  } finally {
    await server.close();
  }
}

function realLeaseGuard(db: pg.Pool, machine: string, beforeRelease?: (ticket: string) => Promise<void>): PrepLeaseGuard {
  return {
    takeLease: (run) => leaseCore.takeLease({
      db,
      key: `question-prep:${run.questions[0]}`,
      capacity: 1,
      policy: "refuse",
      reap: false,
      holder: { reason: run.unit ?? run.name, machine, pid: process.pid, session: `${machine}-prep` },
      alive: () => true,
    }),
    releaseLease: async (ticket) => {
      await beforeRelease?.(ticket);
      await leaseCore.releaseLease(db, ticket);
    },
  };
}

function nextUtcTime(from: Date, ahead: number): { words: string; at: Date } {
  const at = new Date(Math.ceil((from.getTime() + ahead * MINUTE) / MINUTE) * MINUTE);
  return { words: `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`, at };
}

test("18.1 · `schedule due` lists each scheduled process due at the time given, with its id, title and how overdue: never run, an interval once it has passed since the latest run, a daily time once it has come round in its time zone; one with no schedule never, and none due says so", async () => {
  await withRunner(async (context, library) => {
    const hourly = await library.writeKnowledge("process", { ...PROCESS, title: "Read the spend", schedule: "every 2 hours" });
    await library.writeKnowledge("process", { ...PROCESS, title: "Unscheduled" });
    const first = await due.act({}, context, WORDS);
    assert.match(first.text, new RegExp(`^1 scheduled process due:\\n  ${hourly.id}  Read the spend  \\(never run\\)$`));
    assert.deepEqual(first.data?.due, [{ id: hourly.id, title: "Read the spend", overdueMinutes: null }]);

    const done = await ran.act({ process: hourly.id, outcome: "ok" }, context, WORDS);
    const t0 = new Date(String(done.data?.at));
    const { words, at: daily } = nextUtcTime(t0, 10);
    const zoned = await library.writeKnowledge("process", { ...PROCESS, title: "Check the backups", schedule: `daily at ${words}`, timeZone: "UTC" });
    await ran.act({ process: zoned.id, outcome: "ok" }, context, WORDS);

    const at = (time: Date) => due.act({ at: time.toISOString() }, context, WORDS);
    assert.equal((await at(new Date(daily.getTime() - MINUTE))).text, "No scheduled process is due.");
    const early = (await at(new Date(t0.getTime() + 119 * MINUTE))).data?.due as { id: string }[];
    assert.equal(early.some((one) => one.id === hourly.id), false, "not due before its interval has passed");

    const later = await at(new Date(t0.getTime() + 125 * MINUTE));
    const listed = later.data?.due as { id: string; overdueMinutes: number | null }[];
    assert.deepEqual(listed.find((one) => one.id === hourly.id)?.overdueMinutes, 5, "due once two hours have passed since its run, five minutes over");
    const zonedNow = listed.find((one) => one.id === zoned.id);
    assert.ok(zonedNow, "the daily time has come round since its run");
    assert.equal(zonedNow.overdueMinutes, Math.floor((t0.getTime() + 125 * MINUTE - daily.getTime()) / MINUTE));
    assert.match(later.text, /overdue 5m\)/);

    const always = await library.writeKnowledge("process", { ...PROCESS, title: "Route the notes", schedule: "every run" });
    await ran.act({ process: always.id, outcome: "ok" }, context, WORDS);
    assert.match((await due.act({}, context, WORDS)).text, new RegExp(`  ${always.id}  Route the notes  \\(every run\\)`), "every run is due right after it ran");
    await assert.rejects(due.act({ at: "soon" }, context, WORDS), (error: unknown) => error instanceof VerbRefusal && error.misuse);

    const graced = await library.writeKnowledge("process", { ...PROCESS, title: "Check the backups in time", schedule: `daily at ${words}, grace 30 minutes`, timeZone: "UTC" });
    await ran.act({ process: graced.id, outcome: "ok" }, context, WORDS);
    const inGrace = await at(new Date(daily.getTime() + 29 * MINUTE));
    assert.equal((inGrace.data?.due as { id: string }[]).some((one) => one.id === graced.id), true, "due while its slot is within its grace");
    const pastGrace = await at(new Date(daily.getTime() + 31 * MINUTE));
    assert.equal((pastGrace.data?.due as { id: string }[]).some((one) => one.id === graced.id), false, "a slot past its grace is not fired late");
    assert.deepEqual(pastGrace.data?.missed, [{ id: graced.id, title: "Check the backups in time", overdueMinutes: 31, graceMinutes: 30 }]);
    assert.match(pastGrace.text, new RegExp(`\\nMissed, past their grace \\(record each missed; never run it late\\):\\n  ${graced.id}  Check the backups in time  \\(slot 31m ago, grace 30m\\)(\\n|$)`));

    const feedback = await library.writeKnowledge("process", { ...PROCESS, title: "Route the feedback", schedule: "every run", precheck: "feedback-waiting" });
    const idle = await due.act({}, context, WORDS);
    assert.equal((idle.data?.due as { id: string }[]).some((one) => one.id === feedback.id), false, "no subagent is started for a routine with nothing to do");
    assert.deepEqual(idle.data?.skipped, [{ id: feedback.id, title: "Route the feedback", precheck: "feedback-waiting", found: "no feedback note waits to be routed" }]);
    assert.match(idle.text, new RegExp(`\\nNothing to do, by their precheck \\(record each skipped; start no subagent\\):\\n  ${feedback.id}  Route the feedback  \\(no feedback note waits to be routed\\)(\\n|$)`));
    await sendFeedback(library, NOTE);
    const busy = await due.act({}, context, WORDS);
    assert.equal((busy.data?.due as { id: string }[]).some((one) => one.id === feedback.id), true, "a feedback note waiting means there is work, so it runs");
    assert.deepEqual(busy.data?.skipped, []);
  });
});

test("18.2 · `schedule ran` records a scheduled process's run with its outcome, refusing anything else, so it is not due until its next time; a concern or failure, with its note, reads back from `schedule due` until a later run is ok", async () => {
  await withRunner(async (context, library, log) => {
    const spend = await library.writeKnowledge("process", { ...PROCESS, title: "Read the spend", schedule: "every day" });
    const plain = await library.writeKnowledge("process", { ...PROCESS, title: "Unscheduled" });
    const decision = await library.recordDecision({ title: "Mail by queue", text: "Send mail from a queue.", status: "proposed" });
    for (const process of [plain.id, decision.id, "process_000000000000"]) {
      await assert.rejects(ran.act({ process, outcome: "ok" }, context, WORDS), VerbRefusal, process);
    }
    await assert.rejects(ran.act({ process: spend.id, outcome: "fine" }, context, WORDS), (error: unknown) => error instanceof VerbRefusal && error.misuse);
    assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), [], "a refused run records nothing");

    const recorded = await ran.act({ process: spend.id, outcome: "concern", note: "spend up 40% on yesterday" }, context, WORDS);
    assert.equal(recorded.text, `Recorded a run of ${spend.id} (Read the spend): concern, spend up 40% on yesterday.`);
    const [line] = await log.lines(context.project, { kinds: ["process-ran"] });
    assert.deepEqual([line?.kind, line?.session, line?.kind === "process-ran" ? [line.process, line.outcome, line.note] : []], ["process-ran", "runner", [spend.id, "concern", "spend up 40% on yesterday"]]);

    const after = await due.act({}, context, WORDS);
    assert.equal((after.data?.due as unknown[]).length, 0, "not due again until a day has passed");
    assert.match(after.text, new RegExp(`^No scheduled process is due\\.\\nLast runs not ok:\\n  ${spend.id}  Read the spend  concern at .+: spend up 40% on yesterday$`));
    assert.deepEqual((after.data?.notOk as { id: string; outcome: string; note?: string }[]).map(({ id, outcome, note }) => ({ id, outcome, note })), [{ id: spend.id, outcome: "concern", note: "spend up 40% on yesterday" }]);

    await ran.act({ process: spend.id, outcome: "failed" }, context, WORDS);
    assert.match((await due.act({}, context, WORDS)).text, new RegExp(`  ${spend.id}  Read the spend  failed at [^:]+:\\d\\d:\\d\\d[^:]*$`), "the latest run is the one read back");
    await ran.act({ process: spend.id, outcome: "ok" }, context, WORDS);
    assert.equal((await due.act({}, context, WORDS)).text, "No scheduled process is due.");

    for (const outcome of ["missed", "skipped"]) {
      await assert.rejects(ran.act({ process: spend.id, outcome }, context, WORDS), VerbRefusal, `${outcome} only when schedule due says so`);
    }
    const slot = new Date(Math.floor((Date.now() - 5 * MINUTE) / MINUTE) * MINUTE);
    const hhmm = `${String(slot.getUTCHours()).padStart(2, "0")}:${String(slot.getUTCMinutes()).padStart(2, "0")}`;
    const inTime = await library.writeKnowledge("process", { ...PROCESS, title: "Read the backups", schedule: `daily at ${hhmm}, grace 2 hours`, timeZone: "UTC" });
    await assert.rejects(ran.act({ process: inTime.id, outcome: "missed" }, context, WORDS), VerbRefusal, "a slot within its grace is not missed");
    const late = await library.writeKnowledge("process", { ...PROCESS, title: "Read the morning spend", schedule: `daily at ${hhmm}, grace 1 minute`, timeZone: "UTC" });
    assert.match((await ran.act({ process: late.id, outcome: "missed" }, context, WORDS)).text, /^Recorded a run of .+: missed\.$/);
    const afterMissed = await due.act({}, context, WORDS);
    const listedIds = [...(afterMissed.data?.due as { id: string }[]), ...(afterMissed.data?.missed as { id: string }[])].map((one) => one.id);
    assert.equal(listedIds.includes(late.id), false, "a recorded miss is not due or missed again until its next slot");
    assert.deepEqual((afterMissed.data?.notOk as { id: string; outcome: string }[]).map(({ id, outcome }) => ({ id, outcome })), [{ id: late.id, outcome: "missed" }], "a miss is reported, never hidden");

    const feedback = await library.writeKnowledge("process", { ...PROCESS, title: "Route the feedback", schedule: "every run", precheck: "feedback-waiting" });
    const note = await sendFeedback(library, NOTE);
    await assert.rejects(ran.act({ process: feedback.id, outcome: "skipped" }, context, WORDS), VerbRefusal, "skipped is refused while its precheck finds work");
    const own = await library.createArc({ title: "Own notes", intent: "An intent", endState: "An end state" });
    await routeFeedback(library, note.id, { route: "closed", arc: own.id, routeReason: "covered" });
    assert.match((await ran.act({ process: feedback.id, outcome: "skipped" }, context, WORDS)).text, /: skipped, no feedback note waits to be routed\.$/);
    const [skippedLine] = await log.lines(context.project, { kinds: ["process-ran"], latestBy: ["process"] }).then((lines) => lines.filter((line) => line.kind === "process-ran" && line.process === feedback.id));
    assert.equal(skippedLine?.kind === "process-ran" ? skippedLine.outcome : undefined, "skipped");
    assert.equal(((await due.act({}, context, WORDS)).data?.notOk as { id: string }[]).some((one) => one.id === feedback.id), false, "a skip is no concern");
  });
});

test("18.3 · `schedule due` lists a plugin librarian's run on its trigger: a scheduled process linked to an agent named librarian-<plugin> is listed due as that plugin's own librarian, to run as the database role its plugin's manifest names, pointing the runner at plugin check, which says it; the core librarian-curator and any other agent are not", async () => {
  await withRunner(async (context, library) => {
    const reading = await library.writeKnowledge("principle", { title: "Edit first", description: "Edit before writing new.", statement: "Edit first.", why: "No near-copies.", howToApply: "Search first." });
    const role = { oneLine: "Curates", role: "R", outcome: "O", context: [reading.id], tools: "T", workflow: "W" };
    const voice = await library.writeKnowledge("agent", { ...role, title: "librarian-voice", description: "Voice's own librarian." });
    const core = await library.writeKnowledge("agent", { ...role, title: "librarian-curator", description: "The core librarian." });
    const tidy = await library.writeKnowledge("process", { ...PROCESS, title: "Tidy voice notes", schedule: "every 2 hours", links: [voice.id] });
    const curate = await library.writeKnowledge("process", { ...PROCESS, title: "Curate the library", schedule: "every 2 hours", links: [core.id] });
    const reviewer = await library.writeKnowledge("agent", { ...role, title: "change-reviewer", description: "Another agent." });
    const review = await library.writeKnowledge("process", { ...PROCESS, title: "Review the week", schedule: "every 2 hours", links: [reviewer.id] });

    const listed = await due.act({}, context, WORDS);
    const byId = (list: unknown) => [...(list as { id: string }[])].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(byId(listed.data?.due), byId([
      { id: tidy.id, title: "Tidy voice notes", overdueMinutes: null, librarian: { agent: voice.id, plugin: "voice" } },
      { id: curate.id, title: "Curate the library", overdueMinutes: null },
      { id: review.id, title: "Review the week", overdueMinutes: null },
    ]));
    assert.match(listed.text, new RegExp(`  ${tidy.id}  Tidy voice notes  \\(never run\\): runs librarian-voice, the voice plugin's own librarian, connected as the database role the voice plugin's manifest names for it \\(\`storytree plugin check voice\` says which\\), never the core librarian's(\\n|$)`));
    assert.deepEqual(listed.next?.map((step) => step.command), ["plugin check voice", "schedule ran <process> --outcome ok|concern|failed"], "it points the runner at where the role is said");
    assert.match(listed.text, new RegExp(`  ${curate.id}  Curate the library  \\(never run\\)(\\n|$)`));

    const done = await ran.act({ process: tidy.id, outcome: "ok" }, context, WORDS);
    const later = await due.act({ at: new Date(Date.parse(String(done.data?.at)) + 121 * MINUTE).toISOString() }, context, WORDS);
    assert.deepEqual((later.data?.due as { id: string; librarian?: unknown }[]).find((one) => one.id === tidy.id)?.librarian, { agent: voice.id, plugin: "voice" }, "listed again once its trigger comes round");
    assert.equal((await due.act({}, context, WORDS)).text.includes(tidy.id), false, "not due before its trigger comes round again");
  });
});

test("18.4 · a process with the precheck questions-to-prep is due only while an open question on an active arc has no prep mark or was edited after it, or a settled question that carries a would-be answer is unscored; with none, its run is recorded skipped", async () => {
  await withRunner(async (context, library) => {
    const prep = await library.writeKnowledge("process", { ...PROCESS, title: "Prep the questions", schedule: "every run", precheck: "questions-to-prep" });
    const isDue = async (): Promise<boolean> => ((await due.act({}, context, WORDS)).data?.due as { id: string }[]).some((one) => one.id === prep.id);
    const skippedFor = async (): Promise<string | undefined> => ((await due.act({}, context, WORDS)).data?.skipped as { id: string; found: string }[]).find((one) => one.id === prep.id)?.found;
    assert.equal(await isDue(), false, "nothing waits, so no prep session starts");
    assert.equal(await skippedFor(), "no question waits to be prepped or scored");

    const ask = { stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
    const parkedArc = await library.createArc({ title: "Later", intent: "Some day", endState: "Done" });
    await library.raiseQuestion({ ...ask, arc: parkedArc.id, title: "Parked provider" });
    assert.equal(await isDue(), true, "an open question with no prep mark is work");
    await library.parkArc(parkedArc.id);
    assert.equal(await isDue(), false, "a question on a parked arc waits for no prep");

    const arc = await library.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
    const question = (await library.raiseQuestion({ ...ask, arc: arc.id, title: "Provider" })).id;
    assert.equal(await isDue(), true);
    await assert.rejects(ran.act({ process: prep.id, outcome: "skipped" }, context, WORDS), VerbRefusal, "skipped is refused while a question waits");
    await library.predictQuestion(question, { pick: 1, confidence: "high", why: "Simplest" });
    await library.prepQuestion(question, { stance: "agrees" });
    assert.equal(await isDue(), false, "a prepped question is not work again");
    await library.editQuestion(question, { context: "We send mail, and SES is already set up" });
    assert.equal(await isDue(), true, "a question edited after its mark reads unprepared");
    await library.predictQuestion(question, { pick: 1, confidence: "high", why: "Simplest" });
    await library.prepQuestion(question, { stance: "agrees" });
    assert.equal(await isDue(), false);

    await library.settleQuestion(question, { answer: "Mailgun" });
    assert.equal(await isDue(), true, "a settled question carrying a would-be answer is unscored, so it is work");
    const scoring = await due.act({}, context, WORDS);
    assert.equal((scoring.data?.due as { id: string; found?: string }[]).find((one) => one.id === prep.id)?.found, `1 question to score (${question})`, "it names the questions waiting, for the prep session to take");
    assert.match(scoring.text, new RegExp(`\\n  ${prep.id}  Prep the questions  \\(never run; its precheck found 1 question to score \\(${question}\\)\\)`));
    await library.scoreQuestion(question, { prediction: "match", recommendation: "match", by: "runner" });
    assert.equal(await isDue(), false, "once scored, nothing waits");
    const unpredicted = (await library.raiseQuestion({ ...ask, arc: arc.id, title: "Sender" })).id;
    await library.settleQuestion(unpredicted, { answer: "Mick" });
    assert.equal(await isDue(), false, "a settled question with no would-be answer is left to its raiser's score");
    assert.match((await ran.act({ process: prep.id, outcome: "skipped" }, context, WORDS)).text, /: skipped, no question waits to be prepped or scored\.$/);
  });
});

async function withPoolRecord(projects: readonly { name: string; checkout?: string }[], body: () => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "pool-record-"));
  const file = path.join(dir, "agent-pool.json");
  await writeFile(file, JSON.stringify({ machine: "test", projects }));
  const saved = process.env.AGENT_POOL_CONFIG;
  process.env.AGENT_POOL_CONFIG = file;
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env.AGENT_POOL_CONFIG;
    else process.env.AGENT_POOL_CONFIG = saved;
    await removeTemp(dir);
  }
}

const ASK = { stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };

test("18.4 · a process with the precheck questions-to-prep is due for an open unprepped question on an active arc in another project the pool record names, found as `<project>:<id>`, while the own project's question is found bare and a named project the server lacks breaks nothing", async () => {
  await withRunner(async (context, library) => {
    await withLibrary(async (other) => {
      await withPoolRecord([{ name: library.name }, { name: other.name, checkout: "~/code/other" }, { name: "t-nowhere-ffffffff" }], async () => {
        const prep = await library.writeKnowledge("process", { ...PROCESS, title: "Prep the questions", schedule: "every run", precheck: "questions-to-prep" });
        const found = async (): Promise<string | undefined> => {
          const read = await due.act({}, context, WORDS);
          return (read.data?.due as { id: string; found?: string }[]).find((one) => one.id === prep.id)?.found;
        };
        assert.equal(await found(), undefined, "nothing waits in either project");

        const arc = await other.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
        const question = (await other.raiseQuestion({ ...ASK, arc: arc.id, title: "Provider" })).id;
        assert.equal(await found(), `1 question to prep (${other.name}:${question})`);

        await other.predictQuestion(question, { pick: 1, confidence: "high", why: "Simplest" });
        await other.prepQuestion(question, { stance: "agrees" });
        assert.equal(await found(), undefined, "a prepped question in the other project is not work again");

        const ownArc = await library.createArc({ title: "Own", intent: "Own work", endState: "Done" });
        const own = (await library.raiseQuestion({ ...ASK, arc: ownArc.id, title: "Own provider" })).id;
        assert.equal(await found(), `1 question to prep (${own})`, "the own project's question is named by its id alone");
      });
    });
  });
});

test("18.6 · a live attempt held through real shared Postgres makes another machine's wake keep that question pending with the existing running response and launch nothing for it, while another question there starts its own attempt; exact-unit success records before release, then the other machine starts the one follow-on", async () => {
  await withRunner(async (context) => {
    const db = await leaseCore.leasesPool(context.server);
    let holder: Box | undefined;
    let attempt: PrepRun | undefined;
    const released: string[] = [];
    const at = new Date(T0.getTime() + 180 * SECOND).toISOString();
    const mint = realLeaseGuard(db, "mint", async (ticket) => {
      const journal = await holder!.journal(attempt!);
      assert.equal(journal.leaseTicket, ticket);
      assert.equal(journal.outcome?.state, "succeeded");
      assert.equal(journal.recordedAt, at, "the successful attempt's scheduled outcome is durable before release");
      assert.deepEqual(holder!.recorded.map(({ process, outcome, attempt: name }) => ({ process, outcome, attempt: name })), [{ process: PREP_PROCESS, outcome: "ok", attempt: attempt!.name }]);
      released.push(ticket);
    });

    await withBox(async (box) => {
      holder = box;
      const started = await box.wake([Q[0]]);
      assert.equal(started.state, "started");
      attempt = box.launched[0]!;
      const ticket = (await box.journal(attempt)).leaseTicket;
      assert.ok(ticket, "the successful launch journals its lease ticket");
      const key = `question-prep:${Q[0]}`;
      const held = await db.query<{ ticket: number; key: string; reason: string }>("SELECT ticket, key, reason FROM lease_tickets WHERE key LIKE 'question-prep%'");
      assert.deepEqual(held.rows.map((row) => ({ ticket: String(row.ticket), key: row.key, reason: row.reason })), [{ ticket, key, reason: unitOf(attempt!) }]);
      await box.unitStarts(attempt, 4242);

      await withBox(async (other) => {
        const running = await other.wake([Q[0]], { at: 60 });
        assert.deepEqual({ state: running.state, run: running.run, pending: running.pending, failed: running.failed }, { state: "running", run: undefined, pending: [Q[0]], failed: [] });
        assert.equal(running.said, "question prep: a session is running; 1 question pending for its follow-on.");
        assert.equal(other.launched.length, 0, "the other machine launches nothing for the question whose ticket is held");
        assert.deepEqual(await other.pending(), [Q[0]]);

        const again = await other.wake([Q[0]], { at: 90 });
        assert.deepEqual({ state: again.state, pending: again.pending }, { state: "running", pending: [Q[0]] }, "raised again while its ticket is held, it stays pending once");
        assert.equal(other.launched.length, 0);
        assert.deepEqual(await other.pending(), [Q[0]]);

        const beside = await other.wake([Q[0], Q[1]], { at: 120 });
        assert.deepEqual({ state: beside.state, pending: beside.pending }, { state: "started", pending: [Q[0]] });
        assert.deepEqual(other.launched.map(({ questions }) => questions), [[Q[1]]], "another question starts its own attempt beside the held one");
        assert.deepEqual(await other.pending(), [Q[0]]);
        assert.equal((await leaseCore.queueOf(db, `question-prep:${Q[1]}`)).length, 1);

        await box.unitEnds(attempt!, 0);
        const reconciled = await box.wake([], { at: 180 });
        assert.equal(reconciled.state, "idle");
        assert.equal((await box.journal(attempt!)).outcome?.state, "succeeded");
        assert.deepEqual(released, [ticket]);
        assert.deepEqual(await leaseCore.queueOf(db, key), [], "reconciliation released the holder's ticket");

        const follow = await other.wake([], { at: 240 });
        assert.equal(follow.state, "started");
        assert.deepEqual(other.launched.map(({ questions }) => questions), [[Q[1]], [Q[0]]]);
        assert.deepEqual(await other.pending(), []);
        const followTicket = (await other.journal(other.launched[1]!)).leaseTicket;
        assert.ok(followTicket);
        assert.notEqual(followTicket, ticket);
      }, realLeaseGuard(db, "laptop"));
    }, mint);
  });
});

test("18.6 · a dead attempt keeps its real lease when record or tell fails once; a later wake finishes its attempt-provenanced outcome and FYI records, then releases before the attempt's own pid file is cleaned, without launching", async () => {
  await withRunner(async (context) => {
    const db = await leaseCore.leasesPool(context.server);
    let holder: Box | undefined;
    let attempt: PrepRun | undefined;
    const released: string[] = [];
    const recordedAt = new Date(T0.getTime() + 120 * SECOND).toISOString();
    const guard = realLeaseGuard(db, "mint", async (ticket) => {
      const journal = await holder!.journal(attempt!);
      assert.equal(journal.leaseTicket, ticket);
      assert.equal(journal.outcome?.state, "failed");
      assert.equal(journal.outcome?.code, 3);
      assert.equal(journal.recordedAt, recordedAt);
      assert.deepEqual(journal.surfacedQuestions, [Q[0]]);
      assert.equal(journal.surfacedAt, new Date(T0.getTime() + 180 * SECOND).toISOString());
      assert.equal(await holder!.exists(pidOf(attempt!)), true, "the attempt pid remains until after lease release");
      assert.match(holder!.recorded[0]?.note ?? "", new RegExp(`\\[attempt=${attempt!.name}\\]$`));
      assert.ok(holder!.told.every((fyi) => fyi.attempt === attempt!.name));
      released.push(ticket);
    });

    await withBox(async (box) => {
      holder = box;
      await box.wake([Q[0]]);
      attempt = box.launched[0]!;
      const ticket = (await box.journal(attempt)).leaseTicket;
      assert.ok(ticket);
      await box.unitStarts(attempt, 4242);
      await box.unitEnds(attempt, 3);

      await assert.rejects(box.wake([], { at: 60, record: async () => { throw new Error("scheduled-process store unavailable"); } }), /scheduled-process store unavailable/);
      assert.equal((await box.journal(attempt)).outcome?.state, "failed");
      assert.equal((await box.journal(attempt)).recordedAt, undefined);
      assert.deepEqual((await leaseCore.queueOf(db, `question-prep:${Q[0]}`)).map(({ ticket: held }) => held), [ticket], "the failed outcome write cannot free the guard");
      assert.equal(box.launched.length, 1);

      await assert.rejects(box.wake([], { at: 120, tell: async () => { throw new Error("FYI store unavailable"); } }), /FYI store unavailable/);
      assert.equal((await box.journal(attempt)).recordedAt, recordedAt);
      assert.equal((await box.journal(attempt)).surfacedQuestions, undefined);
      assert.deepEqual((await leaseCore.queueOf(db, `question-prep:${Q[0]}`)).map(({ ticket: held }) => held), [ticket], "the failed FYI write cannot free the guard");
      assert.equal(box.launched.length, 1);

      const settled = await box.wake([], { at: 180 });
      assert.equal(settled.state, "idle");
      assert.deepEqual(released, [ticket]);
      assert.equal(box.launched.length, 1, "no new launch occurs while records fail or when their retry completes");
      assert.equal(box.recorded.length, 1, "the durable scheduled outcome is not repeated");
      assert.deepEqual(box.told.map(({ title, about, attempt: name }) => ({ title, about, attempt: name })), [Q[0]].map((about) => ({ title: "Question prep failed", about, attempt: attempt!.name })));
      assert.equal(await box.exists(pidOf(attempt)), false, "pid cleanup follows release");
      assert.deepEqual(await leaseCore.queueOf(db, `question-prep:${Q[0]}`), []);
    }, guard);
  });
});

test("18.6 · a real lease outage starts nothing, retains the raised ids pending and names the outage with two questions remaining in the returned said line", async (t) => {
  const db = new pg.Pool({ connectionString: "postgres://127.0.0.1:1/x" });
  db.on("error", () => undefined);
  t.after(() => db.end());
  const guard: PrepLeaseGuard = {
    takeLease: (run) => leaseCore.takeLease({
      db,
      key: `question-prep:${run.questions[0]}`,
      capacity: 1,
      policy: "refuse",
      reap: false,
      holder: { reason: run.unit ?? run.name, machine: "mint", pid: process.pid },
      alive: () => true,
    }),
    releaseLease: (ticket) => leaseCore.releaseLease(db, ticket),
  };

  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1]]);
    assert.equal(woke.state, "failed");
    assert.deepEqual({ run: woke.run, pending: woke.pending, failed: woke.failed }, { run: undefined, pending: [Q[0], Q[1]], failed: [] });
    assert.match(woke.said, /library cannot be reached/i);
    assert.match(woke.said, /lease/i);
    assert.match(woke.said, /; 2 questions remain pending\.$/);
    assert.equal(box.launched.length, 0);
    assert.deepEqual(await box.pending(), [Q[0], Q[1]]);
    assert.deepEqual((await readdir(box.dir)).filter((file) => file.endsWith(".questions.json")), [], "no attempt intent is journalled without its lease");
  }, guard);
});

test("18.6 · a pre-launch attempt-file write failure releases the acquired real lease ticket and launches nothing", async () => {
  await withRunner(async (context) => {
    const db = await leaseCore.leasesPool(context.server);
    const released: string[] = [];
    const guard = realLeaseGuard(db, "mint", async (ticket) => {
      assert.deepEqual((await leaseCore.queueOf(db, `question-prep:${Q[0]}`)).map(({ ticket: held }) => held), [ticket], "the acquired ticket remains held when its cleanup starts");
      released.push(ticket);
    });

    await withBox(async (box) => {
      await mkdir(path.join(box.dir, "prep-2026-12-04-09-1.brief.md"));
      await assert.rejects(box.wake([Q[0]]), { code: "EISDIR" });
      assert.equal(released.length, 1, "the acquired ticket is released after the brief write fails");
      assert.deepEqual(await leaseCore.queueOf(db, `question-prep:${Q[0]}`), []);
      assert.equal(box.launched.length, 0);
    }, guard);
  });
});

test("18.6 · a launch failure keeps its real ticket through the durable failed outcome and attempt-provenanced FYI, then releases it", async () => {
  await withRunner(async (context) => {
    const db = await leaseCore.leasesPool(context.server);
    let holder: Box | undefined;
    let attempt: PrepRun | undefined;
    const released: string[] = [];
    const guard = realLeaseGuard(db, "mint", async (ticket) => {
      const journal = await holder!.journal(attempt!);
      assert.equal(journal.leaseTicket, ticket);
      assert.equal(journal.outcome?.state, "failed");
      assert.equal(journal.outcome?.reason, "launch: spawn EAGAIN");
      assert.equal(journal.recordedAt, T0.toISOString());
      assert.deepEqual(journal.surfacedQuestions, [Q[0]]);
      assert.equal(holder!.recorded[0]?.attempt, attempt!.name);
      assert.equal(holder!.told[0]?.attempt, attempt!.name);
      released.push(ticket);
    });

    await withBox(async (box) => {
      holder = box;
      const woke = await box.wake([Q[0]], {
        launch: (run) => {
          box.launched.push(run);
          attempt = run;
          throw new Error("spawn EAGAIN");
        },
      });
      assert.equal(woke.state, "failed");
      assert.deepEqual(woke.failed, [Q[0]]);
      assert.ok((await box.journal(attempt!)).leaseTicket);
      assert.deepEqual(released, [(await box.journal(attempt!)).leaseTicket]);
      assert.deepEqual(await leaseCore.queueOf(db, `question-prep:${Q[0]}`), []);
      assert.deepEqual(box.recorded.map(({ outcome, attempt: name }) => ({ outcome, attempt: name })), [{ outcome: "failed", attempt: attempt!.name }]);
      assert.deepEqual(box.told.map(({ about, attempt: name }) => ({ about, attempt: name })), [{ about: Q[0], attempt: attempt!.name }]);
    }, guard);
  });
});

const journalsOf = async (dir: string): Promise<{ name: string; questions: string[]; unit: string; leaseTicket?: string }[]> => Promise.all((await readdir(dir)).filter((file) => file.endsWith(".questions.json")).sort().map(async (file) => ({ name: file.replace(/\.questions\.json$/, ""), ...(JSON.parse(await readFile(path.join(dir, file), "utf8")) as { questions: string[]; unit: string; leaseTicket?: string }) })));

const NOT_WINDOWS = process.platform === "win32" ? "platform:win32: the prep launcher runs a shell script as systemd-run on the Mint box" : false;
const PREP_PROCESS = "process_04f988e3237f";

async function withFakeSystemdRun(script: string, body: (box: { dir: string; argv: () => Promise<string[]>; home: string; path: string }) => Promise<void>, onTheBox = true): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "prep-wake-fake-"));
  const bin = path.join(root, "bin");
  const dir = path.join(root, "prep");
  await mkdir(bin);
  if (onTheBox) {
    await mkdir(path.join(root, "storytree-lanes"));
    await writeFile(path.join(root, "storytree-lanes", "run-lane.sh"), "#!/bin/sh\n");
  }
  await writeFile(path.join(bin, "systemd-run"), `#!/bin/sh\n${script}\n`);
  await chmod(path.join(bin, "systemd-run"), 0o755);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ""}`;
  process.env.HOME = root;
  try {
    await body({ dir, home: root, path: process.env.PATH, argv: () => readFile(path.join(root, "argv"), "utf8").then((text) => text.split("\n").slice(0, -1), () => []) });
  } finally {
    if (saved.PATH === undefined) delete process.env.PATH;
    else process.env.PATH = saved.PATH;
    if (saved.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = saved.HOME;
    await removeTemp(root);
  }
}

const RECORD_ARGV = 'printf \'%s\\n\' "$@" > "$HOME/argv"';

test("18.6 · the production prep-wake door takes each question's own capacity-1 refusal lease, keyed question-prep:<question> without process reaping, journals its exact-unit ticket, refuses another prep directory's attempt for the same question while starting a different question there, and leaves the tickets held after launch", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const first = await prepWake.act({ questions: [Q[0]], dir: box.dir }, context, WORDS);
      assert.equal(first.data?.state, "started");
      const run = first.data?.run as string;
      const journal = JSON.parse(await readFile(path.join(box.dir, `${run}.questions.json`), "utf8")) as { unit: string; leaseTicket?: string };
      assert.ok(journal.leaseTicket, "the production attempt journals its lease ticket");
      const db = await leaseCore.leasesPool(context.server);
      const held = await db.query<{ ticket: number; key: string; reason: string; held_at: Date | null }>("SELECT ticket, key, reason, held_at FROM lease_tickets WHERE key LIKE 'question-prep%'");
      assert.equal(held.rows.length, 1);
      assert.equal(held.rows[0]!.key, `question-prep:${Q[0]}`);
      assert.equal(String(held.rows[0]!.ticket), journal.leaseTicket);
      assert.ok(held.rows[0]!.reason.includes(journal.unit), "the lease holder is keyed by the attempt's exact systemd unit");
      assert.ok(held.rows[0]!.held_at instanceof Date);

      const exited = spawnSync(process.execPath, ["-e", ""]).pid!;
      await db.query("UPDATE lease_tickets SET pid = $1 WHERE ticket = $2", [exited, journal.leaseTicket]);
      const otherDir = path.join(box.home, "other-prep");
      const second = await prepWake.act({ questions: [Q[0]], dir: otherDir }, { ...context, session: "laptop" }, WORDS);

      assert.deepEqual({ state: second.data?.state, run: second.data?.run, pending: second.data?.pending, failed: second.data?.failed }, { state: "running", run: undefined, pending: [Q[0]], failed: [] });
      assert.deepEqual(JSON.parse(await readFile(path.join(otherDir, "pending.json"), "utf8")), [Q[0]]);
      assert.deepEqual((await readdir(otherDir)).filter((file) => file.endsWith(".questions.json")), [], "the refused directory journals and launches no attempt for the held question");
      const remaining = await db.query<{ pid: number }>("SELECT pid FROM lease_tickets WHERE key = $1", [`question-prep:${Q[0]}`]);
      assert.deepEqual(remaining.rows.map(({ pid }) => pid), [exited], "production's reap:false keeps the ticket though its process reads dead");

      const beside = await prepWake.act({ questions: [Q[0], Q[1]], dir: otherDir }, { ...context, session: "laptop" }, WORDS);
      assert.deepEqual({ state: beside.data?.state, pending: beside.data?.pending }, { state: "started", pending: [Q[0]] });
      const journals = (await readdir(otherDir)).filter((file) => file.endsWith(".questions.json"));
      assert.equal(journals.length, 1, "only the free question starts its attempt");
      assert.deepEqual((JSON.parse(await readFile(path.join(otherDir, journals[0]!), "utf8")) as { questions: string[] }).questions, [Q[1]]);
      const keys = await db.query<{ key: string }>("SELECT key FROM lease_tickets WHERE key LIKE 'question-prep%' ORDER BY key");
      assert.deepEqual(keys.rows.map(({ key }) => key), [`question-prep:${Q[0]}`, `question-prep:${Q[1]}`]);
    });
  });
});

test("18.6 · `schedule prep-wake` without a shared library server refuses with its missing-server message and launches and journals nothing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, _library, log) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await mkdir(box.dir);
      const { server: _server, ...withoutServer } = context;
      await assert.rejects(prepWake.act({ questions: [Q[0]], dir: box.dir }, withoutServer, WORDS), (error: unknown) => {
        assert.ok(error instanceof VerbRefusal);
        assert.equal(error.message, "question prep needs the shared library server: without it no question-prep lease can be taken and no attempt can start.");
        return true;
      });
      assert.deepEqual(await box.argv(), [], "systemd-run is never invoked");
      assert.deepEqual(await readdir(box.dir), [], "no attempt intent or other attempt journal is written");
      assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), [], "no scheduled-process outcome is journalled");
    });
  });
});

test("18.5 · `schedule prep-wake` given a held reason still starts an attempt for each question it names: systemd-run runs, the state is started, nothing waits in pending, and the printed line names the reason", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" });
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ids = ["question_000000000001", "question_000000000002"];
      const woke = await prepWake.act({ questions: ids, held: "voice run 7 holds the box", dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: woke.data?.state, pending: woke.data?.pending }, { state: "started", pending: [] });
      assert.ok(woke.text.includes("voice run 7 holds the box"), woke.text);
      const runs = await journalsOf(box.dir);
      assert.deepEqual(runs.map(({ questions }) => questions), [[ids[0]], [ids[1]]]);
      assert.equal(woke.data?.run, runs[0]!.name);
      assert.match(runs[0]!.name, /^prep-\d{4}-\d\d-\d\d-\d\d-1$/);
      assert.match(runs[1]!.name, /^prep-\d{4}-\d\d-\d\d-\d\d-2$/);
      for (const run of runs) assert.match(run.unit, new RegExp(`^question-${run.name}-[0-9a-f]{8}$`));
      const argv = await box.argv();
      assert.deepEqual(argv.slice(0, 3), ["--user", "--collect", `--unit=${runs[1]!.unit}`], "the last unit started is the second attempt's");
      assert.ok(argv.at(-1)!.includes(path.join(box.dir, `${runs[1]!.name}.brief.md`)), "the script hands the lane the run's brief");
      for (const [at, run] of runs.entries()) {
        const brief = await readFile(path.join(box.dir, `${run.name}.brief.md`), "utf8");
        for (const named of [PREP_PROCESS, ids[at]!]) assert.ok(brief.includes(named), `the brief names ${named}`);
        assert.equal(brief.includes(ids[1 - at]!), false, "the brief names no other question");
      }
      assert.deepEqual(await library.unheardFyis(), [], "a held wake that starts cleanly tells nothing");
    });
  });
});

test("18.5 · `schedule prep-wake` with nothing running runs systemd-run for the run's own user unit, with the brief naming the prep process and the questions, and says it started", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ids = ["question_000000000001"];
      const folder = await mkdtemp(path.join(box.home, "not-a-repository-"));
      const woke = await prepWake.act({ questions: ids, dir: box.dir }, { ...context, folder }, WORDS);

      const run = woke.data?.run as string;
      assert.match(run, /^prep-\d{4}-\d\d-\d\d-\d\d-1$/);
      assert.deepEqual({ state: woke.data?.state, pending: woke.data?.pending, failed: woke.data?.failed }, { state: "started", pending: [], failed: [] });
      const argv = await box.argv();
      const unit = (JSON.parse(await readFile(path.join(box.dir, `${run}.questions.json`), "utf8")) as { unit?: string }).unit;
      assert.match(unit ?? "", new RegExp(`^question-${run}-[0-9a-f]{8}$`));
      assert.deepEqual(argv.slice(0, 8), ["--user", "--collect", `--unit=${unit}`, `--setenv=PATH=${box.path}:${box.home}/.local/bin`, `--setenv=HOME=${box.home}`, `--working-directory=${folder}`, "bash", "-c"], "the unit is the one the journal records, and a folder in no git repository stays its working directory");
      assert.equal(argv.length, 9);
      assert.ok(argv[8]!.includes(path.join(box.home, "storytree-lanes", "run-lane.sh")), "the script runs the box's lane runner");
      assert.ok(argv[8]!.includes(path.join(box.dir, `${run}.brief.md`)), "the script hands the lane the run's brief");
      const brief = await readFile(path.join(box.dir, `${run}.brief.md`), "utf8");
      for (const named of [PREP_PROCESS, ...ids]) assert.ok(brief.includes(named), `the brief names ${named}`);
    });
  });
});

test("18.7 · `schedule prep-wake --precheck` adds every question the questions-to-prep precheck selects, those to prep and those to score, to the ids it is given and starts one launcher attempt for each of them: journal, brief, lease ticket and systemd-run, leaving out a prepped question", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ask = { stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
      const arc = await library.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
      const unprepped = (await library.raiseQuestion({ ...ask, arc: arc.id, title: "Provider" })).id;
      const prepped = (await library.raiseQuestion({ ...ask, arc: arc.id, title: "Sender" })).id;
      await library.predictQuestion(prepped, { pick: 1, confidence: "high", why: "Simplest" });
      await library.prepQuestion(prepped, { stance: "agrees" });
      const unscored = (await library.raiseQuestion({ ...ask, arc: arc.id, title: "Region" })).id;
      await library.predictQuestion(unscored, { pick: 1, confidence: "high", why: "Simplest" });
      await library.settleQuestion(unscored, { answer: "Mailgun" });

      const woke = await prepWake.act({ questions: [Q[0]], precheck: true, dir: box.dir }, context, WORDS);

      assert.equal(woke.data?.state, "started", woke.text);
      const journals = await journalsOf(box.dir);
      assert.deepEqual(journals.map(({ questions }) => questions.length), [1, 1, 1], "one attempt for each question");
      assert.deepEqual(journals.flatMap(({ questions }) => questions).sort(), [Q[0], unprepped, unscored].sort(), "the given id and each id the precheck selects, and no prepped question");
      for (const journal of journals) {
        assert.ok(journal.leaseTicket, "each attempt takes its own lease as an on-raise prep does");
        const brief = await readFile(path.join(box.dir, `${journal.name}.brief.md`), "utf8");
        for (const named of [PREP_PROCESS, journal.questions[0]!]) assert.ok(brief.includes(named), `the brief names ${named}`);
        assert.equal(brief.includes(prepped), false, "the brief leaves out the prepped question");
      }
      const argv = await box.argv();
      assert.deepEqual(argv.slice(0, 3), ["--user", "--collect", `--unit=${journals.at(-1)!.unit}`]);
    });
  });
});

test("18.7 · `schedule prep-wake --precheck` with no question selected and none pending starts nothing, says the precheck found nothing and leaves the prep folder untouched", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, _library, log) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await mkdir(box.dir);
      const woke = await prepWake.act({ precheck: true, dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: woke.data?.state, run: woke.data?.run, pending: woke.data?.pending }, { state: "idle", run: undefined, pending: [] }, woke.text);
      assert.match(woke.text, /precheck found nothing/i);
      assert.deepEqual(await box.argv(), [], "systemd-run is never invoked");
      assert.deepEqual(await readdir(box.dir), [], "no attempt, journal or pending file is written");
      assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), []);
    });
  });
});

test("18.8 · off the box, where ~/storytree-lanes/run-lane.sh does not exist, `schedule prep-wake` refuses before reconciling, taking the lease, journalling or launching, and says to run the same command on the box over ssh", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, _library, log) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await mkdir(box.dir);
      await writeFile(path.join(box.dir, "pending.json"), JSON.stringify([Q[1]]));
      const refusal = async (inputs: Record<string, unknown>): Promise<string> => {
        let said = "";
        await assert.rejects(prepWake.act({ ...inputs, dir: box.dir }, context, WORDS), (error: unknown) => {
          assert.ok(error instanceof VerbRefusal);
          said = error.message;
          return true;
        });
        return said;
      };

      const named = await refusal({ questions: [Q[0]] });
      assert.match(named, /ssh/);
      assert.ok(named.includes(`storytree schedule prep-wake ${Q[0]}`), named);
      const prechecked = await refusal({ precheck: true });
      assert.match(prechecked, /ssh/);
      assert.ok(prechecked.includes("storytree schedule prep-wake --precheck"), prechecked);

      assert.deepEqual(await box.argv(), [], "systemd-run is never invoked");
      assert.deepEqual(await readdir(box.dir), ["pending.json"], "no attempt journal or other file is written");
      assert.deepEqual(JSON.parse(await readFile(path.join(box.dir, "pending.json"), "utf8")), [Q[1]], "the pending ids are untouched");
      assert.deepEqual(await log.lines(context.project, { kinds: ["process-ran"] }), [], "no scheduled-process outcome is journalled");
      const db = await leaseCore.leasesPool(context.server);
      assert.deepEqual((await db.query("SELECT ticket FROM lease_tickets WHERE key LIKE 'question-prep%'")).rows, [], "no lease ticket of any question is taken");
    }, false);
  });
});

function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env, encoding: "utf8" });
  assert.equal(done.status, 0, `git ${args.join(" ")}: ${done.stderr}`);
  return done.stdout.trim();
}

async function workingDirectoryFor(folderOf: (checkouts: { main: string; linked: string }) => string): Promise<{ asked: string; main: string; linked: string }> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "prep-wake-repo-")));
  try {
    const main = path.join(root, "main");
    const linked = path.join(root, "linked");
    await mkdir(main);
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    git(main, "worktree", "add", "-q", "-b", "lane", linked);
    await mkdir(path.join(linked, "deep", "er"), { recursive: true });
    await mkdir(path.join(main, "pkg"));
    let asked = "";
    await withRunner(async (context) => {
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await prepWake.act({ questions: ["question_000000000001"], dir: box.dir }, { ...context, folder: folderOf({ main, linked }) }, WORDS);
        asked = (await box.argv()).find((arg) => arg.startsWith("--working-directory="))!.slice("--working-directory=".length);
      });
    });
    return { asked, main, linked };
  } finally {
    await removeTemp(root);
  }
}

test("18.5 · `schedule prep-wake` from a caller in a linked git worktree, at its root or in a folder below it, gives the unit the repository's main checkout as its working directory, never the worktree", { skip: NOT_WINDOWS }, async () => {
  const atRoot = await workingDirectoryFor(({ linked }) => linked);
  assert.equal(atRoot.asked, atRoot.main);
  const below = await workingDirectoryFor(({ linked }) => path.join(linked, "deep", "er"));
  assert.equal(below.asked, below.main);
});

test("18.5 · `schedule prep-wake` from a caller in the main checkout, at its root or in a folder below it, gives the unit the main checkout as its working directory", { skip: NOT_WINDOWS }, async () => {
  const atRoot = await workingDirectoryFor(({ main }) => main);
  assert.equal(atRoot.asked, atRoot.main);
  const below = await workingDirectoryFor(({ main }) => path.join(main, "pkg"));
  assert.equal(below.asked, below.main);
});

test("18.5 · `schedule prep-wake` whose systemd-run fails durably records and tells the attempt once, leaves none prepped, and keeps the failure Standing through reconciliation and a retry's start-only ok", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library, log) => {
    const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
    await withFakeSystemdRun('echo "Failed to connect to bus" >&2\nexit 1', async (box) => {
      const arc = await library.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
      const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
      const ids = [(await library.raiseQuestion({ ...ask, title: "Provider" })).id];
      await library.unheardFyis().then(async (before) => assert.deepEqual(before, []));
      const woke = await prepWake.act({ questions: ids, dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: woke.data?.state, failed: woke.data?.failed, pending: woke.data?.pending }, { state: "failed", failed: ids, pending: [] });
      const run = woke.data?.run as string;
      assert.match(run, /^prep-\d{4}-\d\d-\d\d-\d\d-1$/);
      const journal = JSON.parse(await readFile(path.join(box.dir, `${run}.questions.json`), "utf8")) as { launch?: { state?: string; error?: string }; outcome?: { state?: string; reason?: string; at?: string; questions?: string[] }; recordedAt?: string; surfacedQuestions?: string[] };
      assert.equal(journal.launch?.state, "failed");
      assert.equal(journal.launch?.error, "Failed to connect to bus");
      assert.equal(journal.outcome?.state, "failed");
      assert.match(journal.outcome?.reason ?? "", /launch[\s\S]*Failed to connect to bus/i);
      assert.deepEqual(journal.outcome?.questions, ids);
      assert.equal(journal.recordedAt, journal.outcome?.at);
      assert.deepEqual(journal.surfacedQuestions, ids);
      assert.deepEqual((woke.data?.concerns as { run: string }[]).map(({ run: name }) => name), [run]);
      assert.deepEqual(woke.data?.standing, []);
      const expectedWhat = `launch: Failed to connect to bus; [attempt=${run}]`;
      const fyis = await library.unheardFyis();
      assert.deepEqual(
        fyis.map(({ fields }) => ({ title: fields.title, what: fields.what, about: fields.about, by: fields.by })).sort((a, b) => a.about.localeCompare(b.about)),
        [...ids].sort().map((about) => ({ title: "Question prep failed", what: expectedWhat, about, by: "question prep launcher" })),
      );
      for (const id of ids) assert.equal(((await library.get(id))?.fields as { prep?: unknown } | undefined)?.prep, undefined, "no prep mark");
      const failedLines = async () => (await log.lines(context.project, { kinds: ["process-ran"] })).filter((line) => line.kind === "process-ran" && line.process === PREP_PROCESS && line.outcome === "failed");
      const [failedLine] = await failedLines();
      assert.equal((await failedLines()).length, 1);
      assert.match(failedLine?.kind === "process-ran" ? failedLine.note ?? "" : "", new RegExp(`launch[\\s\\S]*Failed to connect to bus[\\s\\S]*\\[attempt=${run}\\]`, "i"));

      const reconciled = await prepWake.act({ dir: box.dir }, context, WORDS);
      assert.deepEqual(reconciled.data?.concerns, []);
      assert.deepEqual((reconciled.data?.standing as { run: string }[]).map(({ run: name }) => name), [run]);
      assert.match(reconciled.text, new RegExp(`Standing[\\s\\S]*${run}`));
      assert.equal((await library.unheardFyis()).length, 1, "reconciliation writes no duplicate FYI");
      assert.equal((await failedLines()).length, 1, "reconciliation writes no duplicate scheduled failure");

      await ran.act({ process: PREP_PROCESS, outcome: "ok", note: `retry ${run} started` }, context, WORDS);
      const afterRetryStart = await prepWake.act({ dir: box.dir }, context, WORDS);
      assert.deepEqual(afterRetryStart.data?.concerns, []);
      assert.deepEqual((afterRetryStart.data?.standing as { run: string }[]).map(({ run: name }) => name), [run], "the retry's start-only ok does not clear journal-backed Standing");
      assert.equal((await library.unheardFyis()).length, 1);
      assert.equal((await failedLines()).length, 1);
    });
  });
});

test("18.10 · a later \"Question prep failed\" FYI about a question names in its replaces each earlier one about that question no message yet replaces, so only the newest stays on the arc, while another question's FYIs are left and a question's first failure replaces nothing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
    await withFakeSystemdRun('echo "Failed to connect to bus" >&2\nexit 1', async (box) => {
      const arc = await library.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
      const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
      const a = (await library.raiseQuestion({ ...ask, title: "Provider" })).id;
      const b = (await library.raiseQuestion({ ...ask, title: "Region" })).id;
      const seen = new Set<string>();
      const failedFyis = async (about: string) => (await library.list("fyi")).filter(({ fields }) => fields.title === "Question prep failed" && fields.about === about).sort((x, y) => x.id.localeCompare(y.id));
      const live = async () => new Set((await library.arcMessages(arc.id)).map(({ record }) => record.id));
      const wake = async (question: string) => {
        const woke = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);
        assert.equal(woke.data?.state, "failed", woke.text);
        return (await failedFyis(question)).filter(({ id }) => !seen.has(id)).map(({ id }) => { seen.add(id); return id; });
      };
      const replacesOf = async (id: string) => ((await library.get(id))?.fields as { replaces?: string[] } | undefined)?.replaces;

      const [a1] = await wake(a);
      const [b1] = await wake(b);
      assert.equal(await replacesOf(a1!), undefined, "the first failure about a question replaces nothing");
      assert.equal(await replacesOf(b1!), undefined, "another question's first failure replaces nothing, and names no FYI about the first question");

      const [a2] = await wake(a);
      assert.deepEqual(await replacesOf(a2!), [a1], "the second failure about a replaces the first about a only");

      const [a3] = await wake(a);
      assert.deepEqual(await replacesOf(a3!), [a2], "the third failure replaces only the one no message yet replaces");

      assert.deepEqual([...await live()].filter((id) => [a1, a2, a3, b1].includes(id)).sort(), [a3, b1].sort(), "on the arc, a's newest and b's only failure stay live");
    });
  });
});

test("18.5 · `schedule prep-wake` with a live pid in the old prep.pid still starts an attempt for each raised question: that file blocks nothing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ids = ["question_000000000001", "question_000000000002"];
      await mkdir(box.dir);
      await writeFile(path.join(box.dir, "prep.pid"), `${process.pid}\n`);
      const started = await prepWake.act({ questions: ids, dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: started.data?.state, pending: started.data?.pending }, { state: "started", pending: [] });
      assert.deepEqual((await journalsOf(box.dir)).map(({ questions }) => questions), [[ids[0]], [ids[1]]]);
      assert.ok((await box.argv()).length > 0, "systemd-run ran");
    });
  });
});

test("18.5 · the real prep-wake CLI writes one scheduled failure and one FYI per question with attempt idempotence across a post-write crash, and a retry's start-only ok leaves the unresolved failure Standing", async () => {
  await withRunner(async (context, library, log) => {
    await withFakeSystemdRun("exit 0", async () => {
      const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
      await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
      const dir = await mkdtemp(path.join(tmpdir(), "prep-wake-terminal-"));
      const run = "prep-2026-12-04-09-1";
      const question = "question_000000000001";
      const at = (extension: string) => path.join(dir, `${run}.${extension}`);
      const files = { brief: at("brief.md"), log: at("log"), err: at("err"), session: at("session"), report: at("md"), exit: at("exit"), ended: at("ended"), pid: at("pid") };
      const journalFile = at("questions.json");
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(files.brief, "prep brief\n");
        await writeFile(files.log, "runner returned\n");
        await writeFile(files.err, "claude-code: unrecognized_model\n");
        await writeFile(files.session, "session-real-sinks\n");
        await writeFile(files.exit, "0\n");
        await writeFile(files.ended, "0\n");
        await writeFile(journalFile, JSON.stringify({ questions: [question], startedAt: new Date(Date.now() - 60_000).toISOString(), unit: `question-${run}`, files, launch: { state: "succeeded", at: new Date(Date.now() - 60_000).toISOString() } }));

        const first = await prepWake.act({ dir }, context, WORDS);
        const failed = JSON.parse(await readFile(journalFile, "utf8")) as { outcome?: { state?: string; code?: number; sessionId?: string; diagnostic?: string; at?: string }; recordedAt?: string; surfacedQuestions?: string[]; surfacedAt?: string; resolvedAt?: string; handled?: string };
        assert.deepEqual([failed.outcome?.state, failed.outcome?.code, failed.outcome?.sessionId, failed.outcome?.diagnostic], ["failed", 0, "session-real-sinks", "claude-code: unrecognized_model"]);
        assert.equal(failed.recordedAt, failed.outcome?.at);
        assert.deepEqual(failed.surfacedQuestions, [question]);
        assert.deepEqual(first.data?.concerns, [{ run, sessionId: "session-real-sinks", diagnostic: "claude-code: unrecognized_model", questions: [question], files }]);
        const fyis = await library.unheardFyis();
        assert.deepEqual(fyis.map(({ fields }) => ({ title: fields.title, about: fields.about, by: fields.by })), [{ title: "Question prep failed", about: question, by: "question prep launcher" }]);
        assert.match(fyis[0]!.fields.what, new RegExp(`${run}[\\s\\S]*session-real-sinks[\\s\\S]*unrecognized_model|${run}[\\s\\S]*unrecognized_model[\\s\\S]*session-real-sinks`));
        const failedLines = async () => (await log.lines(context.project, { kinds: ["process-ran"] })).filter((line) => line.kind === "process-ran" && line.process === PREP_PROCESS && line.outcome === "failed");
        const [failedLine] = await failedLines();
        assert.equal((await failedLines()).length, 1);
        assert.match(failedLine?.kind === "process-ran" ? failedLine.note ?? "" : "", new RegExp(`${run}.*unrecognized_model|${run}.*exit 0`));

        const interrupted = JSON.parse(await readFile(journalFile, "utf8")) as Record<string, unknown>;
        delete interrupted.recordedAt;
        delete interrupted.surfacedQuestions;
        delete interrupted.surfacedAt;
        await writeFile(journalFile, JSON.stringify(interrupted));
        await rm(at("handled"), { force: true });
        await prepWake.act({ dir }, context, WORDS);
        assert.equal((await library.unheardFyis()).length, 1, "the externally written FYI is not duplicated when its local marker is absent");
        assert.equal((await failedLines()).length, 1, "the externally written activity outcome is not duplicated when its local marker is absent");

        await ran.act({ process: PREP_PROCESS, outcome: "ok", note: `retry ${run} started` }, context, WORDS);
        const standing = await prepWake.act({ dir }, context, WORDS);
        assert.deepEqual(standing.data?.concerns, []);
        assert.deepEqual(standing.data?.standing, [{ run, sessionId: "session-real-sinks", diagnostic: "claude-code: unrecognized_model", questions: [question], files }]);
        assert.match(standing.text, new RegExp(`Standing[\\s\\S]*${run}`));
        assert.equal((await library.unheardFyis()).length, 1);
        assert.equal((await failedLines()).length, 1);
      } finally {
        await removeTemp(dir);
      }
    });
  });
});

function groupOf(brief: string, place: { project: string; checkout: string }, others: readonly { project: string; checkout: string }[]): string {
  const lines = brief.split("\n");
  const headerOf = (one: { project: string; checkout: string }) => lines.findIndex((line, at) => at > 0 && line.includes(one.project) && line.includes(one.checkout));
  const start = headerOf(place);
  assert.ok(start > 0, `the brief has a group naming ${place.project} and ${place.checkout}:\n${brief}`);
  const end = others.map(headerOf).filter((at) => at > start).sort((a, b) => a - b)[0] ?? lines.length;
  return lines.slice(start, end).join("\n");
}

test("18.7 · `schedule prep-wake docflow:<id>` with a pool record naming docflow starts one attempt per question, the id qualified in its journal and its lease key, its brief grouping it under docflow and docflow's checkout, the bare id staying the own project's", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await withPoolRecord([{ name: context.project }, { name: "docflow", checkout: "~/code/docflow" }], async () => {
        const woke = await prepWake.act({ questions: [`docflow:${Q[0]}`, Q[1]], dir: box.dir }, context, WORDS);

        assert.equal(woke.data?.state, "started", woke.text);
        const journals = await journalsOf(box.dir);
        assert.deepEqual(journals.map(({ questions }) => questions), [[`docflow:${Q[0]}`], [Q[1]]]);
        const db = await leaseCore.leasesPool(context.server);
        const keys = await db.query<{ key: string }>("SELECT key FROM lease_tickets WHERE key LIKE 'question-prep%' ORDER BY key");
        assert.deepEqual(keys.rows.map(({ key }) => key), [`question-prep:docflow:${Q[0]}`, `question-prep:${Q[1]}`]);
        const checkout = path.join(box.home, "code", "docflow");
        const docflow = await readFile(path.join(box.dir, `${journals[0]!.name}.brief.md`), "utf8");
        const group = groupOf(docflow, { project: "docflow", checkout }, [{ project: context.project, checkout: "/" }]);
        assert.ok(group.includes(Q[0]), group);
        assert.equal(docflow.includes(Q[1]), false, "the bare id is not docflow's");
        assert.match(docflow, /--project docflow/);
        const own = await readFile(path.join(box.dir, `${journals[1]!.name}.brief.md`), "utf8");
        assert.equal(own.includes("--project docflow"), false, "the own project's question is not docflow's");
        assert.ok(own.includes(Q[1]));
        assert.equal(own.includes(Q[0]), false, "docflow's question is not the own project's");
      });
    });
  });
});

test("18.7 · `schedule prep-wake nowhere:<id>`, a project the pool record does not name, is refused as misuse naming the projects it does name, and starts nothing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await withPoolRecord([{ name: "docflow", checkout: "~/code/docflow" }], async () => {
        await assert.rejects(
          prepWake.act({ questions: [`nowhere:${Q[0]}`], dir: box.dir }, context, WORDS),
          (error: unknown) => error instanceof VerbRefusal && error.misuse && error.message.includes("nowhere") && error.message.includes("docflow"),
        );
        assert.deepEqual(await box.argv(), [], "systemd-run is never invoked");
        assert.deepEqual(await readdir(box.dir).catch(() => []), [], "no attempt, journal or pending file is written");
      });
    });
  });
});

test("18.7 · `schedule prep-wake --precheck` hands the launcher an unprepped question in another named project qualified, and its brief lists it under that project and its checkout", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context) => {
    await withLibrary(async (other) => {
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await withPoolRecord([{ name: context.project }, { name: other.name, checkout: "~/code/other" }], async () => {
          const arc = await other.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
          const question = (await other.raiseQuestion({ ...ASK, arc: arc.id, title: "Provider" })).id;

          const woke = await prepWake.act({ precheck: true, dir: box.dir }, context, WORDS);

          assert.equal(woke.data?.state, "started", woke.text);
          const run = woke.data?.run as string;
          const journal = JSON.parse(await readFile(path.join(box.dir, `${run}.questions.json`), "utf8")) as { questions: string[] };
          assert.deepEqual(journal.questions, [`${other.name}:${question}`]);
          const brief = await readFile(path.join(box.dir, `${run}.brief.md`), "utf8");
          const group = groupOf(brief, { project: other.name, checkout: path.join(box.home, "code", "other") }, []);
          assert.ok(group.includes(question), group);
        });
      });
    });
  });
});
