import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as leaseCore from "@storytree/leases";
import { VerbRefusal } from "@storytree/library/verbs";
import { withLibrary } from "@storytree/library/testing/pg";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { questionsFor } from "./testing/question-prep.js";
import { ASK, PROCESS, WORDS, ran, prepWake, withRunner, withPoolRecord, journalsOf, raiseOpen, NOT_WINDOWS, PREP_PROCESS, withFakeSystemdRun, RECORD_ARGV } from "./testing/wake-door.js";

const Q = questionsFor("01");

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
    await withRunner(async (context, library) => {
      const [question] = await raiseOpen(library, "Provider");
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await prepWake.act({ questions: [question], dir: box.dir }, { ...context, folder: folderOf({ main, linked }) }, WORDS);
        asked = (await box.argv()).find((arg) => arg.startsWith("--working-directory="))!.slice("--working-directory=".length);
      });
    });
    return { asked, main, linked };
  } finally {
    await removeTemp(root);
  }
}

function groupOf(brief: string, place: { project: string; checkout: string }, others: readonly { project: string; checkout: string }[]): string {
  const lines = brief.split("\n");
  const headerOf = (one: { project: string; checkout: string }) => lines.findIndex((line, at) => at > 0 && line.includes(one.project) && line.includes(one.checkout));
  const start = headerOf(place);
  assert.ok(start > 0, `the brief has a group naming ${place.project} and ${place.checkout}:\n${brief}`);
  const end = others.map(headerOf).filter((at) => at > start).sort((a, b) => a - b)[0] ?? lines.length;
  return lines.slice(start, end).join("\n");
}

test("6.1 · `schedule prep-wake` given a held reason still starts an attempt for each question it names: systemd-run runs, the state is started, nothing waits in pending, and the printed line names the reason", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" });
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ids = await raiseOpen(library, "Provider", "Region");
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
      assert.deepEqual(await workRecords(library).unheardFyis(), [], "a held wake that starts cleanly tells nothing");
    });
  });
});

test("6.1 · `schedule prep-wake` with nothing running runs systemd-run for the run's own user unit, with the brief naming the prep process and the questions, and says it started", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ids = await raiseOpen(library, "Provider");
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

test("6.3 · `schedule prep-wake --precheck` adds every question the questions-to-prep precheck selects, those to prep and those to score, to the ids it is given and starts one launcher attempt for each of them: journal, brief, lease ticket and systemd-run, leaving out a prepped question", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ask = { stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
      const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
      const unprepped = (await workRecords(library).raiseQuestion({ ...ask, arc: arc.id, title: "Provider" })).id;
      const prepped = (await workRecords(library).raiseQuestion({ ...ask, arc: arc.id, title: "Sender" })).id;
      await workRecords(library).predictQuestion(prepped, { pick: 1, confidence: "high", why: "Simplest" });
      await workRecords(library).prepQuestion(prepped, { stance: "agrees" });
      const unscored = (await workRecords(library).raiseQuestion({ ...ask, arc: arc.id, title: "Region" })).id;
      await workRecords(library).predictQuestion(unscored, { pick: 1, confidence: "high", why: "Simplest" });
      await workRecords(library).settleQuestion(unscored, { answer: "Mailgun" });
      const Q = [(await workRecords(library).raiseQuestion({ ...ask, arc: arc.id, title: "Domain" })).id] as const;
      await workRecords(library).predictQuestion(Q[0], { pick: 1, confidence: "high", why: "Simplest" });
      await workRecords(library).prepQuestion(Q[0], { stance: "agrees" });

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

test("6.3 · `schedule prep-wake --precheck` with no question selected and none pending starts nothing, says the precheck found nothing and leaves the prep folder untouched", { skip: NOT_WINDOWS }, async () => {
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

test("6.4 · off the box, where ~/storytree-lanes/run-lane.sh does not exist, `schedule prep-wake` refuses before reconciling, taking the lease, journalling or launching, and says to run the same command on the box over ssh", { skip: NOT_WINDOWS }, async () => {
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
      assert.deepEqual((await db.query("SELECT ticket FROM lease_tickets WHERE key LIKE 'question-prep%' AND pid = $1", [process.pid])).rows, [], "no lease ticket of any question is taken by this run");
    }, false);
  });
});

test("6.1 · `schedule prep-wake` from a caller in a linked git worktree, at its root or in a folder below it, gives the unit the repository's main checkout as its working directory, never the worktree", { skip: NOT_WINDOWS }, async () => {
  const atRoot = await workingDirectoryFor(({ linked }) => linked);
  assert.equal(atRoot.asked, atRoot.main);
  const below = await workingDirectoryFor(({ linked }) => path.join(linked, "deep", "er"));
  assert.equal(below.asked, below.main);
});

test("6.1 · `schedule prep-wake` from a caller in the main checkout, at its root or in a folder below it, gives the unit the main checkout as its working directory", { skip: NOT_WINDOWS }, async () => {
  const atRoot = await workingDirectoryFor(({ main }) => main);
  assert.equal(atRoot.asked, atRoot.main);
  const below = await workingDirectoryFor(({ main }) => path.join(main, "pkg"));
  assert.equal(below.asked, below.main);
});

test("6.1 · `schedule prep-wake` whose systemd-run fails durably records and tells the attempt once, leaves none prepped, and keeps the failure Standing through reconciliation and a retry's start-only ok", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library, log) => {
    const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
    await withFakeSystemdRun('echo "Failed to connect to bus" >&2\nexit 1', async (box) => {
      const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
      const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
      const ids = [(await workRecords(library).raiseQuestion({ ...ask, title: "Provider" })).id];
      await workRecords(library).unheardFyis().then(async (before) => assert.deepEqual(before, []));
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
      const fyis = await workRecords(library).unheardFyis();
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
      assert.equal((await workRecords(library).unheardFyis()).length, 1, "reconciliation writes no duplicate FYI");
      assert.equal((await failedLines()).length, 1, "reconciliation writes no duplicate scheduled failure");

      await ran.act({ process: PREP_PROCESS, outcome: "ok", note: `retry ${run} started` }, context, WORDS);
      const afterRetryStart = await prepWake.act({ dir: box.dir }, context, WORDS);
      assert.deepEqual(afterRetryStart.data?.concerns, []);
      assert.deepEqual((afterRetryStart.data?.standing as { run: string }[]).map(({ run: name }) => name), [run], "the retry's start-only ok does not clear journal-backed Standing");
      assert.equal((await workRecords(library).unheardFyis()).length, 1);
      assert.equal((await failedLines()).length, 1);
    });
  });
});

test("6.6 · a \"Question prep failed\" FYI names the reason broken, and a later one about a question names in its replaces each earlier one about that question no message yet replaces, so only the newest stays on the arc, while another question's FYIs are left and a question's first failure replaces nothing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
    await withFakeSystemdRun('echo "Failed to connect to bus" >&2\nexit 1', async (box) => {
      const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
      const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
      const a = (await workRecords(library).raiseQuestion({ ...ask, title: "Provider" })).id;
      const b = (await workRecords(library).raiseQuestion({ ...ask, title: "Region" })).id;
      const seen = new Set<string>();
      const failedFyis = async (about: string) => (await workRecords(library).listFyis()).filter(({ fields }) => fields.title === "Question prep failed" && fields.about === about).sort((x, y) => x.id.localeCompare(y.id));
      const live = async () => new Set((await workRecords(library).arcMessages(arc.id)).flatMap((message) => [message.record.id, ...(message.with ?? []).map(({ record }) => record.id)]));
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
      for (const id of [a1, b1, a2, a3]) assert.equal(((await library.get(id!))?.fields as { reason?: string } | undefined)?.reason, "broken", `${id} names the reason broken`);
    });
  });
});

test("6.1 · `schedule prep-wake` with a live pid in the old prep.pid still starts an attempt for each raised question: that file blocks nothing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const ids = await raiseOpen(library, "Provider", "Region");
      await mkdir(box.dir);
      await writeFile(path.join(box.dir, "prep.pid"), `${process.pid}\n`);
      const started = await prepWake.act({ questions: ids, dir: box.dir }, context, WORDS);

      assert.deepEqual({ state: started.data?.state, pending: started.data?.pending }, { state: "started", pending: [] });
      assert.deepEqual((await journalsOf(box.dir)).map(({ questions }) => questions), [[ids[0]], [ids[1]]]);
      assert.ok((await box.argv()).length > 0, "systemd-run ran");
    });
  });
});

test("6.1 · the real prep-wake CLI writes one scheduled failure and one FYI per question with attempt idempotence across a post-write crash, and a retry's start-only ok leaves the unresolved failure Standing", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library, log) => {
    await withFakeSystemdRun("exit 0", async () => {
      const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
      await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
      const dir = await mkdtemp(path.join(tmpdir(), "prep-wake-terminal-"));
      const run = "prep-2026-12-04-09-1";
      const question = Q[0];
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
        const fyis = await workRecords(library).unheardFyis();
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
        assert.equal((await workRecords(library).unheardFyis()).length, 1, "the externally written FYI is not duplicated when its local marker is absent");
        assert.equal((await failedLines()).length, 1, "the externally written activity outcome is not duplicated when its local marker is absent");

        await ran.act({ process: PREP_PROCESS, outcome: "ok", note: `retry ${run} started` }, context, WORDS);
        const standing = await prepWake.act({ dir }, context, WORDS);
        assert.deepEqual(standing.data?.concerns, []);
        assert.deepEqual(standing.data?.standing, [{ run, sessionId: "session-real-sinks", diagnostic: "claude-code: unrecognized_model", questions: [question], files }]);
        assert.match(standing.text, new RegExp(`Standing[\\s\\S]*${run}`));
        assert.equal((await workRecords(library).unheardFyis()).length, 1);
        assert.equal((await failedLines()).length, 1);
      } finally {
        await removeTemp(dir);
      }
    });
  });
});

test("6.5 · `schedule prep-wake` settling cloud attempts the library reports failed tells a failure FYI whose why is the session's own process-ran note without its attempt mark, and tells none for a question that was retired or settled", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withFakeSystemdRun("exit 0", async () => {
      const fixedProcess = { id: PREP_PROCESS, actor: "test-writer" };
      await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" }, fixedProcess);
      const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
      const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
      const [open, retired, settled] = await Promise.all(["Provider", "Region", "Sender"].map(async (title) => (await workRecords(library).raiseQuestion({ ...ask, title })).id)) as [string, string, string];
      await workRecords(library).retireQuestion(retired, "wrong to ask");
      await workRecords(library).settleQuestion(settled, { answer: "Mailgun" });
      const dir = await mkdtemp(path.join(tmpdir(), "prep-wake-cloud-note-"));
      try {
        const names = new Map<string, string>();
        for (const [at, question] of [open, retired, settled].entries()) {
          const run = `prep-2026-12-04-09-${at + 1}`;
          names.set(question, run);
          const file = (extension: string) => path.join(dir, `${run}.${extension}`);
          const files = { brief: file("brief.md"), log: file("log"), err: file("err"), session: file("session"), report: file("md"), exit: file("exit"), ended: file("ended"), pid: file("pid") };
          const startedAt = new Date(Date.now() - 60_000).toISOString();
          await writeFile(files.brief, "prep brief\n");
          await writeFile(file("questions.json"), JSON.stringify({ questions: [question], startedAt, unit: `question-${run}-0123abcd`, files, route: "cloud", cloud: { session: `session_${at + 1}` } }));
          await ran.act({ process: PREP_PROCESS, outcome: "failed", note: `${question}: not prepped, its raiser retired it before this attempt read it [attempt=${run}]` }, context, WORDS);
        }

        const woke = await prepWake.act({ dir }, context, WORDS);

        const fyis = (await workRecords(library).unheardFyis()).filter(({ fields }) => fields.title === "Question prep failed");
        assert.deepEqual(fyis.map(({ fields }) => fields.about), [open], `only the open question's failure is told: ${woke.text}`);
        const what = fyis[0]!.fields.what;
        assert.ok(what.includes(`why: ${open}: not prepped, its raiser retired it before this attempt read it`), what);
        assert.equal(what.split("[attempt=").length, 2, `the attempt mark stands once, at the FYI's own end: ${what}`);
        assert.deepEqual((woke.data?.concerns as { run: string }[]).map(({ run }) => run), [names.get(open)]);
        assert.deepEqual(woke.data?.standing, []);
        assert.equal((woke.data?.runs as string[]).length, 1, "only the open question is retried");
      } finally {
        await removeTemp(dir);
      }
    });
  });
});

test("6.3 · `schedule prep-wake <project>:<id>` with a pool record naming that project starts one attempt per question, the id qualified in its journal and its lease key, its brief grouping it under that project and its checkout, the bare id staying the own project's", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    await withLibrary(async (other) => {
      const Q = [...(await raiseOpen(other, "Provider")), ...(await raiseOpen(library, "Region"))] as const;
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await withPoolRecord([{ name: context.project }, { name: other.name, checkout: "~/code/docflow" }], async () => {
          const woke = await prepWake.act({ questions: [`${other.name}:${Q[0]}`, Q[1]], dir: box.dir }, context, WORDS);

          assert.equal(woke.data?.state, "started", woke.text);
          const journals = await journalsOf(box.dir);
          assert.deepEqual(journals.map(({ questions }) => questions), [[`${other.name}:${Q[0]}`], [Q[1]]]);
          const db = await leaseCore.leasesPool(context.server);
          const keys = await db.query<{ key: string }>("SELECT key FROM lease_tickets WHERE key LIKE 'question-prep%' AND (key LIKE $1 OR key LIKE $2) ORDER BY key DESC", Q.map((question) => `%${question}%`));
          assert.deepEqual(keys.rows.map(({ key }) => key), [`question-prep:${other.name}:${Q[0]}`, `question-prep:${Q[1]}`]);
          const checkout = path.join(box.home, "code", "docflow");
          const docflow = await readFile(path.join(box.dir, `${journals[0]!.name}.brief.md`), "utf8");
          const group = groupOf(docflow, { project: other.name, checkout }, [{ project: context.project, checkout: "/" }]);
          assert.ok(group.includes(Q[0]), group);
          assert.equal(docflow.includes(Q[1]), false, "the bare id is not docflow's");
          assert.match(docflow, new RegExp(`--project ${other.name}`));
          const own = await readFile(path.join(box.dir, `${journals[1]!.name}.brief.md`), "utf8");
          assert.equal(own.includes(`--project ${other.name}`), false, "the own project's question is not docflow's");
          assert.ok(own.includes(Q[1]));
          assert.equal(own.includes(Q[0]), false, "docflow's question is not the own project's");
        });
      });
    });
  });
});

test("6.3 · `schedule prep-wake nowhere:<id>`, a project the pool record does not name, is refused as misuse naming the projects it does name, and starts nothing", { skip: NOT_WINDOWS }, async () => {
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

test("6.3 · `schedule prep-wake --precheck` hands the launcher an unprepped question in another named project qualified, and its brief lists it under that project and its checkout", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context) => {
    await withLibrary(async (other) => {
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await withPoolRecord([{ name: context.project }, { name: other.name, checkout: "~/code/other" }], async () => {
          const arc = await workRecords(other).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
          const question = (await workRecords(other).raiseQuestion({ ...ASK, arc: arc.id, title: "Provider" })).id;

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

async function withCloudHome(box: { home: string }, fetchStub: typeof fetch, body: () => Promise<void>): Promise<void> {
  await mkdir(path.join(box.home, ".storytree"), { recursive: true });
  await writeFile(path.join(box.home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/storytree-lanes", cloud: { enabled: true, cap: 3, trigger: "trig_01abc" }, engines: { claude: { active: true } } }));
  await writeFile(path.join(box.home, ".storytree", "secrets.json"), JSON.stringify({ CLOUD_TRIGGER_TOKEN: "sk-ant-oat01-x" }));
  const saved = { config: process.env.AGENT_POOL_CONFIG, fetch: globalThis.fetch };
  delete process.env.AGENT_POOL_CONFIG;
  globalThis.fetch = fetchStub;
  try {
    await body();
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.config === undefined) delete process.env.AGENT_POOL_CONFIG;
    else process.env.AGENT_POOL_CONFIG = saved.config;
  }
}

test("6.7 · `schedule prep-wake` that fires an attempt to a cloud lane writes one cloud-lane-started activity line, on the question-prep session, naming the attempt and its deadline two hours after the attempt's start; a fire that fails writes none", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library, log) => {
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" });
    const answered = (async () => new Response(JSON.stringify({ claude_code_session_id: "session_01abc", claude_code_session_url: "https://cloud.example/session_01abc" }), { status: 200 })) as unknown as typeof fetch;
    await withFakeSystemdRun("exit 0", async (box) => {
      await withCloudHome(box, answered, async () => {
        const [question] = await raiseOpen(library, "Provider");
        const woke = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);

        const run = woke.data?.run as string;
        const journal = JSON.parse(await readFile(path.join(box.dir, `${run}.questions.json`), "utf8")) as { route?: string; startedAt: string };
        assert.equal(journal.route, "cloud", woke.text);
        const lines = (await log.lines(context.project, { kinds: ["cloud-lane-started"] })).filter((line) => line.session === "question-prep");
        assert.equal(lines.length, 1);
        assert.deepEqual(
          { session: lines[0]!.session, harness: lines[0]!.harness, source: lines[0]!.source, kind: lines[0]!.kind, lane: (lines[0] as { lane?: string }).lane, deadline: (lines[0] as { deadline?: string }).deadline },
          { session: "question-prep", harness: "question-prep", source: "tool", kind: "cloud-lane-started", lane: run, deadline: new Date(Date.parse(journal.startedAt) + 2 * 60 * 60_000).toISOString() },
        );
      });
    });
  });

  await withRunner(async (context, library, log) => {
    await library.writeKnowledge("process", { ...PROCESS, title: "Preparing the owner's open questions", schedule: "every run", precheck: "questions-to-prep" });
    const refused = (async () => new Response("unavailable", { status: 503 })) as unknown as typeof fetch;
    await withFakeSystemdRun("exit 0", async (box) => {
      await withCloudHome(box, refused, async () => {
        const [question] = await raiseOpen(library, "Provider");
        const woke = await prepWake.act({ questions: [question], dir: box.dir }, context, WORDS);

        assert.equal(woke.data?.state, "started", woke.text);
        assert.deepEqual(await log.lines(context.project, { kinds: ["cloud-lane-started"] }), [], "the failed fire's attempt started on the box and wrote no cloud line");
      });
    });
  });
});
