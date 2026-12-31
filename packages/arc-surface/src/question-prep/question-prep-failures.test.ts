import assert from "node:assert/strict";
import { readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { withLibrary } from "@storytree/library/testing/pg";
import { workRecords } from "@storytree/work-records";
import type { PrepRun } from "./question-prep.js";
import { PROCESS, Q, SECOND, T0, pidOf, reportOf, sessionOf, unitOf, withBox, type AttemptJournal } from "./testing/question-prep.js";

test("6.1 · a run's nonzero exit, or an end mark with no exit, tells an FYI for its question naming the run and the code and saying why (its fresh report's text, or that it recorded no note and where its log is), once, leaving another question's running attempt untouched, and a question raised meanwhile started its own attempt at once", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], Q[1]]);
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [Q[1]]]);
    const [failing, healthy] = box.launched as [PrepRun, PrepRun];
    await box.unitStarts(failing, 4242);
    await box.unitStarts(healthy, 4343);
    await box.wake([Q[2]], { at: 60 });
    assert.deepEqual(box.launched[2]?.questions, [Q[2]], "the question raised meanwhile starts its own attempt, never carrying a failed question");
    await writeFile(sessionOf(failing), "session-nonzero\n");
    await writeFile(failing.files.err, "engine exited 3\n");
    await box.unitEnds(failing, 3);
    await writeFile(reportOf(failing), "the engine lost its library connection\n");

    await box.wake([], { at: 120 });
    assert.deepEqual(box.told.map(({ about }) => about), [Q[0]], "one FYI for the failed run's question, none for the others");
    for (const fyi of box.told) {
      assert.equal(fyi.title, "Question prep failed");
      assert.equal(fyi.by, "question prep launcher");
      assert.match(fyi.what, new RegExp(`^prep: .*${failing.name}.*\\b3\\b`));
      assert.ok(fyi.what.includes("why: the engine lost its library connection"), fyi.what);
      assert.equal(fyi.what.includes("no note of its own"), false, fyi.what);
    }
    assert.ok(await box.exists(path.join(box.dir, `${failing.name}.handled`)), "the run is marked handled");
    const failed = await box.journal(failing);
    assert.equal(failed.outcome?.state, "failed");
    assert.equal(failed.outcome?.code, 3);
    assert.equal(failed.outcome?.sessionId, "session-nonzero");
    assert.equal(failed.outcome?.diagnostic, "engine exited 3");
    assert.deepEqual(failed.outcome?.questions, [Q[0]]);
    assert.deepEqual(failed.outcome?.files.report, reportOf(failing));
    assert.deepEqual(box.recorded.map(({ process, outcome, attempt }) => ({ process, outcome, attempt })), [{ process: PROCESS, outcome: "failed", attempt: failing.name }]);
    assert.match(box.recorded[0]?.note ?? "", new RegExp(`${failing.name}.*\\b3\\b`));
    assert.equal((await box.journal(healthy)).outcome, undefined, "another question's running attempt is left alone");
    assert.equal(await box.exists(pidOf(failing)), false, "the reconciled attempt's own pid file is cleaned");
    assert.equal(await box.exists(pidOf(healthy)), true, "another attempt's pid file is left alone");
    assert.equal(box.launched.length, 3, "a failed question is told, not retried");

    await box.wake([], { at: 180 });
    assert.equal(box.told.length, 1, "told once");

    const third = box.launched[2]!;
    await box.unitStarts(third, 4444);
    await box.unitEnds(third, undefined);
    await box.wake([], { at: 240 });
    assert.deepEqual(box.told.slice(1).map(({ about, title, by }) => ({ about, title, by })), [{ about: Q[2], title: "Question prep failed", by: "question prep launcher" }]);
    assert.match(box.told[1]!.what, new RegExp(`^prep: .*${third.name}`));
    assert.ok(box.told[1]!.what.includes(`the run recorded no note of its own; its log is ${third.files.log}`), box.told[1]!.what);
    assert.equal(box.told[1]!.what.includes("why: "), false, box.told[1]!.what);
  });
});

test("6.1 · a launch that throws tells \"Question prep failed\" with the launch error for its question, reports them failed, and leaves no prep mark or prediction; the failed run blocks no later start of another question", async () => {
  await withLibrary(async (library) => {
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
    const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
    const raised = await Promise.all(["Provider", "Region"].map(async (title) => (await workRecords(library).raiseQuestion({ ...ask, title })).id));
    const [first, third] = raised as [string, string];

    await withBox(async (box) => {
      const error = "systemd-run: unit question-prep already exists";
      const woke = await box.wake([first], {
        launch: async (run) => {
          await writeFile(sessionOf(run), "session-launch-failure\n");
          await writeFile(run.files.err, "launch diagnostic\n");
          throw new Error(error);
        },
        tell: async (fyi) => {
          box.told.push(fyi);
          await workRecords(library).recordFyi({ title: fyi.title, what: fyi.what, about: fyi.about, by: fyi.by });
        },
      });
      assert.ok(woke.run);
      const launchName = woke.run;
      assert.deepEqual({ state: woke.state, failed: woke.failed }, { state: "failed", failed: [first] });
      const launchJournal = JSON.parse(await readFile(path.join(box.dir, `${launchName}.questions.json`), "utf8")) as AttemptJournal;
      assert.deepEqual(launchJournal.launch, { state: "failed", at: T0.toISOString(), error });
      assert.deepEqual(launchJournal.questions, [first]);
      assert.equal(launchJournal.outcome?.state, "failed");
      assert.equal(launchJournal.outcome?.at, T0.toISOString());
      assert.match(launchJournal.outcome?.reason ?? "", /launch[\s\S]*systemd-run: unit question-prep already exists/i);
      assert.equal(launchJournal.outcome?.sessionId, "session-launch-failure");
      assert.equal(launchJournal.outcome?.diagnostic, "launch diagnostic");
      assert.deepEqual(launchJournal.outcome?.questions, [first]);
      assert.deepEqual(launchJournal.outcome?.files, launchJournal.files);
      assert.equal(launchJournal.recordedAt, T0.toISOString());
      assert.deepEqual(launchJournal.surfacedQuestions, [first]);
      assert.equal(launchJournal.surfacedAt, T0.toISOString());
      assert.deepEqual(box.recorded.map(({ process, outcome, attempt }) => ({ process, outcome, attempt })), [{ process: PROCESS, outcome: "failed", attempt: launchName }]);
      assert.match(box.recorded[0]?.note ?? "", new RegExp(`launch[\\s\\S]*systemd-run: unit question-prep already exists[\\s\\S]*\\[attempt=${launchName}\\]`, "i"));
      assert.deepEqual(box.told.map(({ title, about, by, attempt }) => ({ title, about, by, attempt })), [first].map((about) => ({ title: "Question prep failed", about, by: "question prep launcher", attempt: launchName })));
      for (const fyi of box.told) assert.match(fyi.what, new RegExp(`^launch: .*systemd-run: unit question-prep already exists; session session-launch-failure; diagnostic launch diagnostic; \\[attempt=${launchName}\\]$`));
      assert.deepEqual(woke.concerns?.map(({ run, questions }) => ({ run, questions })), [{ run: launchName, questions: [first] }]);
      assert.deepEqual(woke.standing, []);
      assert.match(woke.said, new RegExp(`Concerns:[\\s\\S]*${launchName}[\\s\\S]*session session-launch-failure[\\s\\S]*diagnostic launch diagnostic`));
      const fyis = await workRecords(library).unheardFyis();
      assert.deepEqual(
        fyis.map(({ fields }) => ({ title: fields.title, about: fields.about, by: fields.by })).sort((a, b) => a.about.localeCompare(b.about)),
        [first].sort().map((about) => ({ title: "Question prep failed", about, by: "question prep launcher" })),
      );
      for (const { fields } of fyis) assert.match(fields.what, new RegExp(`^launch: .*systemd-run: unit question-prep already exists; session session-launch-failure; diagnostic launch diagnostic; \\[attempt=${launchName}\\]$`));
      for (const id of [first]) {
        assert.equal(await workRecords(library).questionPrediction(id), null, "no sealed prediction");
        assert.equal(((await library.get(id))?.fields as { prep?: unknown } | undefined)?.prep, undefined, "no prep mark");
      }
      assert.deepEqual(await box.pending(), [], "a failed start is not kept to be told again");

      const reconciled = await box.wake([], { at: 1 });
      assert.equal(reconciled.state, "idle");
      assert.deepEqual(reconciled.concerns, []);
      assert.deepEqual(reconciled.standing?.map(({ run, questions }) => ({ run, questions })), [{ run: launchName, questions: [first] }]);
      assert.match(reconciled.said, new RegExp(`Standing:[\\s\\S]*${launchName}[\\s\\S]*session session-launch-failure[\\s\\S]*diagnostic launch diagnostic`));
      assert.equal(box.told.length, 1, "reconciliation does not repeat the FYI");
      assert.equal(box.recorded.length, 1, "reconciliation does not repeat the scheduled failure");
      box.recorded.push({ process: PROCESS, outcome: "ok", attempt: "retry-start-only", note: "retry started" });

      const later = await box.wake([third], { at: 10 });
      assert.equal(later.state, "started", "the failed run does not count as running");
      assert.deepEqual(box.launched.map(({ questions }) => questions), [[third]]);
      assert.deepEqual(later.standing?.map(({ run }) => run), [launchName], "a retry's start-only ok does not hide the launch failure");
      const duringRetry = await box.wake([], { at: 11 });
      assert.equal(duringRetry.state, "idle");
      assert.deepEqual(duringRetry.standing?.map(({ run }) => run), [launchName]);
      assert.equal(box.told.length, 1);
      assert.equal(box.recorded.filter(({ attempt }) => attempt === launchName).length, 1);
    });
  });
});

test("6.1 · a launch that rejects is told the same way, for each question's own attempt, with the rejection's message", async () => {
  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1]], {
      launch: async (run) => {
        await writeFile(sessionOf(run), " \t\n");
        await writeFile(pidOf(run), "4242\n");
        throw new Error("spawn EAGAIN");
      },
    });
    assert.deepEqual({ state: woke.state, failed: woke.failed }, { state: "failed", failed: [Q[0], Q[1]] });
    for (const run of ["prep-2026-12-04-09-1", "prep-2026-12-04-09-2"]) {
      assert.match(woke.said, new RegExp(`${run} failed to start \\(spawn EAGAIN\\)`), "the said line names each failed attempt and its reason");
      assert.equal(await box.exists(path.join(box.dir, `${run}.pid`)), false, "a failed launch's own pid file is cleaned");
    }
    assert.match(woke.said, /2 questions told as failed/);
    const journal = JSON.parse(await readFile(path.join(box.dir, `${woke.run}.questions.json`), "utf8")) as AttemptJournal;
    assert.equal(journal.outcome?.sessionId, undefined, "a whitespace-only launch session is no session id");
    assert.deepEqual(journal.questions, [Q[0]]);
    assert.deepEqual(box.told.map(({ about, attempt }) => ({ about, attempt })), [{ about: Q[0], attempt: "prep-2026-12-04-09-1" }, { about: Q[1], attempt: "prep-2026-12-04-09-2" }]);
    assert.equal(woke.run, "prep-2026-12-04-09-1");
    for (const fyi of box.told) {
      assert.equal(fyi.title, "Question prep failed");
      assert.equal(fyi.by, "question prep launcher");
      assert.match(fyi.what, new RegExp(`^launch: .*spawn EAGAIN; \\[attempt=${fyi.attempt}\\]$`));
    }
  });
});


test("6.1 · exit 0 without its attempt report is durably failed with session and diagnostic evidence, recorded and told before its markers (saying it recorded no note of its own, and where its log is, when only an earlier attempt's report stands), with the outcome persisted before only its own pid is cleaned", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    await box.unitStarts(run, 4242);
    await writeFile(sessionOf(run), "session-zero-no-report\n");
    await writeFile(run.files.err, "claude-code: unrecognized_model\n");
    await writeFile(run.files.log, "engine returned successfully without the report\n");
    await box.unitEnds(run, 0, { report: false });
    await writeFile(reportOf(run), "an earlier attempt's note\n");
    const earlier = new Date(T0.getTime() - 3 * 24 * 3_600 * SECOND);
    await utimes(reportOf(run), earlier, earlier);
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
    assert.deepEqual(journal.outcome?.questions, [Q[0]]);
    assert.deepEqual(journal.outcome?.files, { ...journal.files });
    assert.equal(journal.recordedAt, at);
    assert.deepEqual(journal.surfacedQuestions, [Q[0]]);
    assert.equal(journal.surfacedAt, at);
    assert.deepEqual(box.recorded.map(({ process, outcome, attempt }) => ({ process, outcome, attempt })), [{ process: PROCESS, outcome: "failed", attempt: run.name }]);
    assert.equal(box.recorded[0]?.note, `run ${run.name} ended with exit 0 but no report; session session-zero-no-report; diagnostic claude-code: unrecognized_model; [attempt=${run.name}]`);
    assert.deepEqual(box.told.map(({ title, about, by }) => ({ title, about, by })), [Q[0]].map((about) => ({ title: "Question prep failed", about, by: "question prep launcher" })));
    assert.match(box.told[0]!.what, /session-zero-no-report[\s\S]*unrecognized_model|unrecognized_model[\s\S]*session-zero-no-report/);
    assert.ok(box.told[0]!.what.includes(`the run recorded no note of its own; its log is ${run.files.log}`), "a stale report is no note of this attempt: " + box.told[0]!.what);
    assert.equal(box.told[0]!.what.includes("earlier attempt's note"), false, box.told[0]!.what);
    assert.deepEqual(woke.concerns?.map(({ run: name, sessionId, diagnostic, questions }) => ({ run: name, sessionId, diagnostic, questions })), [{ run: run.name, sessionId: "session-zero-no-report", diagnostic: "claude-code: unrecognized_model", questions: [Q[0]] }]);
    assert.deepEqual(woke.standing, []);
    assert.match(woke.said, new RegExp(`Concerns[\\s\\S]*${run.name}`));
    assert.equal(await box.exists(pidOf(run)), false, "the matching attempt pid is removed after its outcome");
    for (const file of [run.files.brief, run.files.log, run.files.err, sessionOf(run), run.files.exit, run.files.ended, path.join(box.dir, `${run.name}.questions.json`)]) {
      assert.equal(await box.exists(file), true, `${path.basename(file)} remains as attempt evidence`);
    }
  });
});

test("6.1 · a failed run whose question is no longer open when its run settles tells no FYI, is neither Concerns nor Standing on that wake or a later one, while a failed run of a still open question is told as before", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], Q[1]]);
    const [retired, open] = box.launched as [PrepRun, PrepRun];
    for (const [at, run] of [retired, open].entries()) {
      await box.unitStarts(run, 4200 + at);
      await writeFile(sessionOf(run), `session-${at}\n`);
      await box.unitEnds(run, 3);
    }

    const woke = await box.wake([], { at: 120, stillOpen: async (question) => question === Q[1] });

    assert.deepEqual(box.told.map(({ about }) => about), [Q[1]], "only the still open question's failure is told");
    assert.deepEqual(woke.concerns.map(({ run }) => run), [open.name]);
    assert.deepEqual(woke.standing, []);
    assert.equal(woke.said.includes(retired.name), false, woke.said);
    assert.equal(box.launched.length, 2, "nothing is retried");

    const later = await box.wake([], { at: 180 });

    assert.deepEqual(box.told.map(({ about }) => about), [Q[1]], "no later wake tells the retired question's failure");
    assert.deepEqual(later.concerns, []);
    assert.deepEqual(later.standing.map(({ run }) => run), [open.name]);
    assert.equal(later.said.includes(retired.name), false, later.said);
  });
});
