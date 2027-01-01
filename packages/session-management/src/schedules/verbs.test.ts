import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as leaseCore from "@storytree/leases";
import { connect, useStoryKinds, type Library, type Storytree } from "@storytree/library";
import { feedbackKinds, routeFeedback, sendFeedback } from "@storytree/surface-feedback/kinds";
import { VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { withLibrary } from "../testing/library.js";
import type { SessionVerbContext } from "../sessions/verbs.js";
import { questionsToPrep } from "./prechecks.js";
import { SCHEDULE_VERBS } from "./verbs.js";

useStoryKinds(feedbackKinds);

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const MINUTE = 60_000;

const verbNamed = (name: string): Verb<VerbInputs, SessionVerbContext> => SCHEDULE_VERBS.find((one) => "name" in one.command && one.command.name === name)!;
const due = verbNamed("due");
const ran = verbNamed("ran");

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
    const own = await workRecords(library).createArc({ title: "Own notes", intent: "An intent", endState: "An end state" });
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
    const parkedArc = await workRecords(library).createArc({ title: "Later", intent: "Some day", endState: "Done" });
    await workRecords(library).raiseQuestion({ ...ask, arc: parkedArc.id, title: "Parked provider" });
    assert.equal(await isDue(), true, "an open question with no prep mark is work");
    await workRecords(library).parkArc(parkedArc.id);
    assert.equal(await isDue(), false, "a question on a parked arc waits for no prep");

    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
    const question = (await workRecords(library).raiseQuestion({ ...ask, arc: arc.id, title: "Provider" })).id;
    assert.equal(await isDue(), true);
    await assert.rejects(ran.act({ process: prep.id, outcome: "skipped" }, context, WORDS), VerbRefusal, "skipped is refused while a question waits");
    await workRecords(library).predictQuestion(question, { pick: 1, confidence: "high", why: "Simplest" });
    await workRecords(library).prepQuestion(question, { stance: "agrees" });
    assert.equal(await isDue(), false, "a prepped question is not work again");
    await workRecords(library).editQuestion(question, { context: "We send mail, and SES is already set up" });
    assert.equal(await isDue(), true, "a question edited after its mark reads unprepared");
    await workRecords(library).predictQuestion(question, { pick: 1, confidence: "high", why: "Simplest" });
    await workRecords(library).prepQuestion(question, { stance: "agrees" });
    assert.equal(await isDue(), false);

    await workRecords(library).settleQuestion(question, { answer: "Mailgun" });
    assert.equal(await isDue(), true, "a settled question carrying a would-be answer is unscored, so it is work");
    const scoring = await due.act({}, context, WORDS);
    assert.equal((scoring.data?.due as { id: string; found?: string }[]).find((one) => one.id === prep.id)?.found, `1 question to score (${question})`, "it names the questions waiting, for the prep session to take");
    assert.match(scoring.text, new RegExp(`\\n  ${prep.id}  Prep the questions  \\(never run; its precheck found 1 question to score \\(${question}\\)\\)`));
    await workRecords(library).scoreQuestion(question, { prediction: "match", recommendation: "match", by: "runner" });
    assert.equal(await isDue(), false, "once scored, nothing waits");
    const unpredicted = (await workRecords(library).raiseQuestion({ ...ask, arc: arc.id, title: "Sender" })).id;
    await workRecords(library).settleQuestion(unpredicted, { answer: "Mick" });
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

        const arc = await workRecords(other).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
        const question = (await workRecords(other).raiseQuestion({ ...ASK, arc: arc.id, title: "Provider" })).id;
        assert.equal(await found(), `1 question to prep (${other.name}:${question})`);

        await workRecords(other).predictQuestion(question, { pick: 1, confidence: "high", why: "Simplest" });
        await workRecords(other).prepQuestion(question, { stance: "agrees" });
        assert.equal(await found(), undefined, "a prepped question in the other project is not work again");

        const ownArc = await workRecords(library).createArc({ title: "Own", intent: "Own work", endState: "Done" });
        const own = (await workRecords(library).raiseQuestion({ ...ASK, arc: ownArc.id, title: "Own provider" })).id;
        assert.equal(await found(), `1 question to prep (${own})`, "the own project's question is named by its id alone");
      });
    });
  });
});

test("18.5 · questions-to-prep selects no open question a later question, open or settled, replaces, so the replacing question alone waits to be prepped", async () => {
  await withLibrary(async (library) => {
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
    const replaced = (await workRecords(library).raiseQuestion({ ...ASK, arc: arc.id, title: "Which mailer first?" })).id;
    const kept = (await workRecords(library).raiseQuestion({ ...ASK, arc: arc.id, title: "Which sender?" })).id;
    const later = (await workRecords(library).raiseQuestion({ ...ASK, arc: arc.id, title: "Which mailer now?", replaces: [replaced] } as Parameters<ReturnType<typeof workRecords<Library>>["raiseQuestion"]>[0])).id;

    assert.deepEqual([...(await questionsToPrep(library)).toPrep].sort(), [kept, later].sort(), "the replaced question is not prepped");
    assert.equal((await workRecords(library).listQuestions()).find(({ id }) => id === replaced)?.fields.lifecycle, "open", "the replaced question's record is not edited");

    await workRecords(library).settleQuestion(later, { answer: "Mailgun" });
    assert.deepEqual((await questionsToPrep(library)).toPrep, [kept], "a settled replacing question still hides the one it replaced");
  });
});

test("18.6 · `schedule ran` of an id the library does not hold, never there or retired, is refused naming the project searched and records nothing; an id of another kind keeps its words", async () => {
  await withRunner(async (context, library, log) => {
    const searched = { ...context, project: `${library.name}-log` };
    const retired = await library.writeKnowledge("process", { ...PROCESS, title: "Read the spend", schedule: "every day" });
    await library.retire(retired.id, "no longer run");
    const decision = await library.recordDecision({ title: "Mail by queue", text: "Send mail from a queue.", status: "proposed" });
    const refused = async (process: string): Promise<string> => {
      const error = await ran.act({ process, outcome: "ok" }, searched, WORDS).then((answer) => answer.text, (thrown: unknown) => thrown);
      assert.ok(error instanceof VerbRefusal, String(error));
      return error.message;
    };

    for (const id of ["process_000000000000", retired.id]) {
      assert.equal(await refused(id), `${id} is no process record in project "${library.name}": give a scheduled process's id, as schedule due lists it.`);
    }
    assert.equal(await refused(decision.id), `${decision.id} is no process record: give a scheduled process's id, as schedule due lists it.`);
    assert.deepEqual(await log.lines(searched.project, { kinds: ["process-ran"] }), []);
    assert.deepEqual(await log.lines(library.name, { kinds: ["process-ran"] }), []);
  });
});

const OLDER_ERRORS_TABLE = `CREATE TABLE main_errors (
  key text PRIMARY KEY, kind text NOT NULL, build text NOT NULL, stack text NOT NULL, source text, count integer NOT NULL,
  first_at timestamptz NOT NULL, last_at timestamptz NOT NULL, submitted_at timestamptz)`;

const OUTCOME_COLUMNS = `ALTER TABLE main_errors ADD COLUMN outcome_fix text, ADD COLUMN outcome_dismissed text, ADD COLUMN outcome_at timestamptz, ADD COLUMN outcome_count integer,
  ADD COLUMN waiting boolean GENERATED ALWAYS AS (outcome_at IS NULL OR count > outcome_count) STORED`;

test("18.7 · a process with the precheck app-errors-waiting is due only while the app's error table holds a row waiting for an outcome, saying how many; a missing or empty table is nothing to do, and one that cannot be read leaves it due saying why, the other processes still listed", async () => {
  const database = `storytree-app-errors-t-${randomBytes(4).toString("hex")}`;
  try {
    await withRunner(async (context, library) => {
      const errors = await library.writeKnowledge("process", { ...PROCESS, title: "Check the app errors", schedule: "every run", precheck: "app-errors-waiting" });
      const other = await library.writeKnowledge("process", { ...PROCESS, title: "Read the spend", schedule: "every run" });
      const throwaway: typeof context.server = { ownDatabase: (name, options) => context.server.ownDatabase(name === "storytree-app-errors" ? database : name, options) };
      const runner = { ...context, server: throwaway };

      const listed = async (place: SessionVerbContext) => {
        const answer = await due.act({}, place, WORDS);
        assert.ok(answer.data !== undefined, answer.text);
        const dueNow = answer.data.due as { id: string; found?: string }[];
        assert.ok(dueNow.some((one) => one.id === other.id), `the other process is still listed: ${answer.text}`);
        return { due: dueNow.find((one) => one.id === errors.id), skipped: (answer.data.skipped as { id: string; found: string }[]).find((one) => one.id === errors.id) };
      };
      const nothingToDo = async (why: string) => {
        const read = await listed(runner);
        assert.equal(read.due, undefined, `${why}: ${read.due?.found}`);
        assert.ok(read.skipped, why);
        const recorded = await ran.act({ process: errors.id, outcome: "skipped" }, runner, WORDS);
        assert.match(recorded.text, /: skipped, /, why);
      };
      const waiting = async (count: number, why: string) => {
        const read = await listed(runner);
        assert.ok(read.due, why);
        assert.match(read.due.found ?? "", new RegExp(`(^|\\D)${count}(\\D|$)`), why);
        assert.doesNotMatch(read.due.found ?? "", /could not be read|cannot be read/i, why);
        await assert.rejects(ran.act({ process: errors.id, outcome: "skipped" }, runner, WORDS), VerbRefusal, why);
      };

      await nothingToDo("no table yet");

      const pool = await context.server.ownDatabase(database);
      await pool.query(OLDER_ERRORS_TABLE);
      await nothingToDo("an older table, empty");
      const add = (key: string) => pool.query(
        "INSERT INTO main_errors (key, kind, build, stack, count, first_at, last_at) VALUES ($1, 'uncaught-exception', '0.3.41', 'Error: x', 3, now(), now())",
        [key],
      );
      await add("first");
      await waiting(1, "an older table with a row, which can have no outcome");

      await pool.query(OUTCOME_COLUMNS);
      await waiting(1, "a row with no outcome");
      await add("second");
      await add("third");
      await pool.query("UPDATE main_errors SET outcome_dismissed = 'noise', outcome_at = now(), outcome_count = count WHERE key <> 'first'");
      await pool.query("UPDATE main_errors SET count = count + 1 WHERE key = 'second'");
      await waiting(2, "one new, one counted again since its outcome, one answered");
      await pool.query("UPDATE main_errors SET outcome_dismissed = 'noise', outcome_at = now(), outcome_count = count");
      await nothingToDo("every row answered");

      const failing = (message: string, code?: string) => Object.assign(new Error(message), code === undefined ? {} : { code });
      const unreadable: [string, Pick<Storytree, "ownDatabase"> | undefined, RegExp][] = [
        ["a server that cannot be reached", { ownDatabase: async () => { throw failing("connect ECONNREFUSED 127.0.0.1:5432", "ECONNREFUSED"); } }, /connect ECONNREFUSED 127\.0\.0\.1:5432/],
        ["a refused permission", { ownDatabase: async () => ({ query: async () => { throw failing("permission denied for table main_errors", "42501"); } }) as never }, /permission denied for table main_errors/],
        ["no server", undefined, /server/i],
      ];
      for (const [why, server, reason] of unreadable) {
        const { server: _own, ...without } = runner;
        const place: SessionVerbContext = server === undefined ? without : { ...without, server };
        const read = await listed(place);
        assert.ok(read.due, `${why} never passes as nothing to do`);
        assert.equal(read.skipped, undefined, why);
        assert.match(read.due.found ?? "", /could not be read|cannot be read/i, why);
        assert.match(read.due.found ?? "", reason, why);
        await assert.rejects(ran.act({ process: errors.id, outcome: "skipped" }, place, WORDS), VerbRefusal, why);
      }
    });
  } finally {
    await dropTestDatabases([database]);
  }
});
