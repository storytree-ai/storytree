import assert from "node:assert/strict";
import { readdir, readFile, writeFile, utimes } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { withLibrary, withTestClient } from "@storytree/library/testing/pg";
import { waitUntil } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import type { PrepRun } from "./question-prep.js";
import { PROCESS, Q, SECOND, T0, pidOf, reportOf, sessionOf, unitOf, withBox, type AttemptFiles, type AttemptJournal, type PrepLeaseGuard } from "./testing/question-prep.js";

test("6.1 · a committed question creation notifies question_raised with its id; another record kind, an edit and a refused raise do not", async () => {
  await withLibrary(async (library) => {
    await withTestClient(async (client) => {
      const notifications: { channel: string; payload: string }[] = [];
      client.on("notification", ({ channel, payload }) => notifications.push({ channel, payload: payload ?? "" }));
      await client.query("LISTEN question_raised");
      const ask = (arc: string, title: string) => ({ arc, title, stakes: `${title} stakes`, statement: `${title}?`, context: `${title} context`, options: `${title} options` });

      const firstArc = await workRecords(library).createArc({ title: "First", intent: "Raise one", endState: "Raised" });
      const first = await workRecords(library).raiseQuestion(ask(firstArc.id, "First question"));
      await waitUntil(() => notifications.length === 1, 1_000, "the first committed question notification");
      assert.deepEqual(notifications, [{ channel: "question_raised", payload: first.id }]);

      await workRecords(library).editQuestion(first.id, { context: "First context, reworded" });
      const parked = await workRecords(library).createArc({ title: "Parked", intent: "Wait", endState: "Waited" });
      await workRecords(library).parkArc(parked.id);
      await assert.rejects(workRecords(library).raiseQuestion(ask(parked.id, "Parked question")), RangeError);
      const secondArc = await workRecords(library).createArc({ title: "Second", intent: "Raise another", endState: "Raised" });
      const second = await workRecords(library).raiseQuestion(ask(secondArc.id, "Second question"));
      await waitUntil(() => notifications.length === 2, 1_000, "the second committed question notification");
      assert.deepEqual(
        notifications,
        [{ channel: "question_raised", payload: first.id }, { channel: "question_raised", payload: second.id }],
        "arc creations, an edit and a refused raise emit no question notification",
      );
    }, `storytree_${library.name}`);
  });
});

test("6.1, 6.2 · a raise with nothing running atomically journals each question's own attempt and its lease ticket before its one launch, then records its launch outcome, names the process and only its question in its brief, numbers the attempts on in the one wake and leaves nothing pending", async () => {
  await withBox(async (box) => {
    const observed: AttemptJournal[] = [];
    const woke = await box.wake([Q[0], Q[1]], {
      launch: async (run) => {
        box.launched.push(run);
        observed.push(await box.journal(run));
      },
    });

    assert.equal(box.launched.length, 2, "one launch for each question");
    assert.deepEqual(box.launched.map(({ name }) => name), ["prep-2026-12-04-09-1", "prep-2026-12-04-09-2"]);
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [Q[1]]]);
    assert.notEqual(unitOf(box.launched[0]!), unitOf(box.launched[1]!));
    for (const [at, run] of box.launched.entries()) {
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
      assert.deepEqual(observed[at], { questions: [Q[at]!], startedAt: T0.toISOString(), unit: unitOf(run), files, leaseTicket: String(at + 1) }, "the launcher can observe a complete journal, including its lease ticket, before systemd-run");
      assert.deepEqual(await box.journal(run), { ...observed[at]!, launch: { state: "succeeded", at: T0.toISOString() } });
      const brief = await readFile(run.files.brief, "utf8");
      for (const named of [PROCESS, Q[at]!, files.report]) assert.ok(brief.includes(named), `the brief names ${named}`);
      assert.equal(brief.includes(Q[1 - at]!), false, "the brief names no other question");
    }
    assert.deepEqual(await box.pending(), []);
    assert.deepEqual(
      { state: woke.state, run: woke.run, runs: woke.runs, pending: woke.pending, failed: woke.failed },
      { state: "started", run: box.launched[0]!.name, runs: box.launched.map(({ name }) => name), pending: [], failed: [] },
    );
    assert.equal(box.told.length, 0);
  });
});

test("6.1 · questions raised while another question's prep runs each start their own prep at once, beside it and untouched, and the running one's attempt is neither re-launched nor failed", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const running = box.launched[0]!;
    await box.unitStarts(running, 4242);

    const woke = await box.wake([Q[1], Q[2]], { at: 60 });

    assert.equal(woke.state, "started");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [Q[1]], [Q[2]]]);
    assert.deepEqual(woke.runs, [box.launched[1]!.name, box.launched[2]!.name]);
    assert.deepEqual({ run: woke.run, pending: woke.pending }, { run: box.launched[1]!.name, pending: [] });
    assert.deepEqual(await box.pending(), []);
    assert.equal((await box.journal(running)).outcome, undefined);
    assert.equal(box.told.length, 0, "a live attempt is not a failure");
  });
});

test("6.1 · a question raised again while its own attempt runs stays pending once and starts nothing, whether the unit has written its pid or is still within its grace without one, while a different question raised with it starts its own attempt", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;

    const early = await box.wake([Q[0]], { at: 30 });
    assert.equal(early.state, "running", "no pid yet, but the run began 30 seconds ago, inside its grace");
    assert.deepEqual(await box.pending(), [Q[0]]);

    await box.unitStarts(run, 4242);
    const queued = await box.wake([Q[0], Q[0]], { at: 600 });
    assert.deepEqual({ state: queued.state, pending: queued.pending }, { state: "running", pending: [Q[0]] });
    assert.deepEqual(await box.pending(), [Q[0]], "kept once, with no duplicate");
    assert.equal(box.launched.length, 1, "never two attempts for one question at once, whatever the attempt's age while its pid is live");

    const mixed = await box.wake([Q[0], Q[1]], { at: 660 });
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [Q[1]]]);
    assert.deepEqual({ state: mixed.state, pending: mixed.pending, runs: mixed.runs }, { state: "started", pending: [Q[0]], runs: [box.launched[1]!.name] });
    assert.deepEqual(await box.pending(), [Q[0]]);
    assert.equal(box.told.length, 0, "a live run is not a failure");
  });
});

test("6.1 · a run that ends with exit 0 and its own report succeeds without an FYI, then exactly one follow-on attempt starts for the question raised again meanwhile and a wake after it starts nothing more; pending questions start before newly raised ones, each in its own attempt", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const first = box.launched[0]!;
    await box.unitStarts(first, 4242);
    await box.wake([Q[0]], { at: 60 });
    await box.wake([Q[0]], { at: 120 });
    assert.equal(box.launched.length, 1);

    await box.unitEnds(first, 0);
    const woke = await box.wake([], { at: 180 });
    assert.equal(woke.state, "started");
    assert.equal(box.launched.length, 2);
    const second = box.launched[1]!;
    assert.deepEqual(second.questions, [Q[0]]);
    assert.notEqual(second.name, first.name);
    assert.deepEqual(await box.pending(), []);
    assert.equal(box.told.length, 0, "a successful run records no failure");
    const completed = await box.journal(first);
    assert.equal(completed.outcome?.state, "succeeded");
    assert.equal(completed.outcome?.code, 0);
    assert.equal(completed.outcome?.at, new Date(T0.getTime() + 180 * SECOND).toISOString());
    assert.deepEqual(completed.outcome?.questions, [Q[0]]);
    assert.deepEqual(completed.outcome?.files.report, reportOf(first));

    await box.wake([], { at: 181 });
    assert.equal(box.launched.length, 2, "the end mark is taken once");

    await box.unitStarts(second, 4343);
    await box.wake([Q[0]], { at: 240 });
    await box.unitEnds(second, 0);
    const last = await box.wake([Q[1]], { at: 300 });
    assert.deepEqual(box.launched.slice(2).map(({ questions }) => questions), [[Q[0]], [Q[1]]], "pending first, then the question raised with the end mark, each its own attempt");
    assert.deepEqual(last.runs, box.launched.slice(2).map(({ name }) => name));
  });
});

test("6.1 · a wake that raises nothing while an attempt runs starts nothing and leaves nothing pending: it is idle", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    await box.unitStarts(box.launched[0]!, 4242);

    const woke = await box.wake([], { at: 60 });

    assert.deepEqual({ state: woke.state, pending: woke.pending, failed: woke.failed }, { state: "idle", pending: [], failed: [] });
    assert.equal(box.launched.length, 1);
  });
});

test("6.1 · a live pid in the old box-wide prep.pid blocks nothing: a raised question starts its attempt", async () => {
  await withBox(async (box) => {
    await writeFile(path.join(box.dir, "prep.pid"), "9999\n");
    box.live.add(9999);

    const woke = await box.wake([Q[0]]);

    assert.equal(woke.state, "started");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]]]);
  });
});

test("6.1 · one attempt's launch failure does not stop the others starting: the failed question is told and not kept pending, the later one starts, and the wake names the first attempt it tried and only the ones that started", async () => {
  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1]], {
      launch: (run) => {
        box.launched.push(run);
        if (run.questions[0] === Q[0]) throw new Error("spawn EAGAIN");
      },
    });

    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [Q[1]]]);
    const [failing, healthy] = box.launched as [PrepRun, PrepRun];
    assert.deepEqual(
      { state: woke.state, run: woke.run, runs: woke.runs, pending: woke.pending, failed: woke.failed },
      { state: "started", run: failing.name, runs: [healthy.name], pending: [], failed: [Q[0]] },
    );
    assert.match(woke.said, new RegExp(`started ${healthy.name} for ${Q[1]}`), woke.said);
    assert.match(woke.said, new RegExp(`${failing.name} failed to start \\(spawn EAGAIN\\)`), woke.said);
    assert.deepEqual(box.told.map(({ about, attempt }) => ({ about, attempt })), [{ about: Q[0], attempt: failing.name }]);
    assert.equal((await box.journal(failing)).outcome?.state, "failed");
    assert.equal((await box.journal(healthy)).launch?.state, "succeeded");
    assert.deepEqual(await box.pending(), []);
  });
});

test("6.2 · a question whose own lease another machine holds gets no attempt and stays pending while the other questions still start; with every lease held the answer is the existing running response", async () => {
  const everyoneBut = (free: readonly string[]): PrepLeaseGuard => ({
    takeLease: async (run) => (free.includes(run.questions[0]!) ? { ticket: run.name, inUse: 0, release: async () => undefined } : undefined),
    releaseLease: async () => undefined,
  });
  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1], Q[2]]);
    assert.equal(woke.state, "started");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[1]], [Q[2]]]);
    assert.deepEqual({ pending: woke.pending, runs: woke.runs }, { pending: [Q[0]], runs: box.launched.map(({ name }) => name) });
    assert.deepEqual(await box.pending(), [Q[0]]);
    assert.equal((await readdir(box.dir)).filter((file) => file.endsWith(".questions.json")).length, 2, "the held question's attempt is journalled nowhere");
  }, everyoneBut([Q[1], Q[2]]));

  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1]]);
    assert.deepEqual({ state: woke.state, run: woke.run, pending: woke.pending, failed: woke.failed }, { state: "running", run: undefined, pending: [Q[0], Q[1]], failed: [] });
    assert.equal(woke.said, "question prep: a session is running; 2 questions pending for its follow-on.");
    assert.equal(box.launched.length, 0);
    assert.deepEqual(await box.pending(), [Q[0], Q[1]]);
  }, everyoneBut([]));
});

test("6.2 · a lease outage while taking a later question's lease starts nothing more: the attempts already started stay started, every id not yet started stays pending, and the said line names the outage and the remaining count", async () => {
  const outage: PrepLeaseGuard = {
    takeLease: async (run) => {
      if (run.questions[0] !== Q[0]) throw new Error("library cannot be reached");
      return { ticket: run.name, inUse: 0, release: async () => undefined };
    },
    releaseLease: async () => undefined,
  };
  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1], Q[2]]);

    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]]]);
    assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending, failed: woke.failed }, { state: "started", runs: [box.launched[0]!.name], pending: [Q[1], Q[2]], failed: [] });
    assert.match(woke.said, /the lease could not be taken \(library cannot be reached\)[\s\S]*2 questions remain pending\./);
    assert.deepEqual(await box.pending(), [Q[1], Q[2]]);
  }, outage);
});

test("6.1 · a wake with nothing raised, pending or running is idle and starts nothing", async () => {
  await withBox(async (box) => {
    const woke = await box.wake([]);
    assert.deepEqual({ state: woke.state, pending: woke.pending, failed: woke.failed }, { state: "idle", pending: [], failed: [] });
    assert.equal(box.launched.length, 0);
    assert.equal(box.told.length, 0);
  });
});


test("6.1 · a run with no end mark past its grace and no live pid is told failed once as ending with no end mark, and no longer blocks its question's start; one with a live pid is not", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const lost = box.launched[0]!;

    const inside = await box.wake([Q[0]], { at: 119 });
    assert.equal(inside.state, "running", "a pid-less run is still starting within its grace");
    assert.equal(box.told.length, 0);

    await box.unitStarts(lost, 4242);
    const alive = await box.wake([], { at: 3_600, unitState: () => undefined });
    assert.equal(alive.state, "running", "the attempt's own live pid holds its question pending");
    assert.equal(box.launched.length, 1);
    assert.equal(box.told.length, 0);
    assert.equal((await box.journal(lost)).outcome, undefined);

    box.live.delete(4242);
    const dead = await box.wake([], { at: 3_601, unitState: () => undefined });
    assert.equal(dead.state, "started", "a dead attempt pid past grace permits reconciliation and the follow-on");
    assert.deepEqual(box.launched[1]?.questions, [Q[0]]);
    assert.deepEqual({ title: box.told[0]?.title, about: box.told[0]?.about, by: box.told[0]?.by }, { title: "Question prep failed", about: Q[0], by: "question prep launcher" });
    assert.match(box.told[0]!.what, new RegExp(`^prep: .*${lost.name}.*no end mark`));
    assert.equal((await box.journal(lost)).outcome?.state, "failed");
    assert.ok(await box.exists(path.join(box.dir, `${lost.name}.handled`)));

    await box.wake([], { at: 3_602 });
    assert.equal(box.told.length, 1, "told once");
  });
});

test("6.1 · an exact-unit terminal reading reconciles a missing end mark as a durable no-report failure instead of waiting for its grace", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const lost = box.launched[0]!;
    await box.unitStarts(lost, 4242);
    box.live.delete(4242);
    box.units.set(unitOf(lost), "terminal");

    const inside = await box.wake([Q[0]], { at: 30, unitState: (unit) => unit === unitOf(lost) ? "terminal" : undefined });
    assert.equal(inside.state, "started", "the exact unit is terminal even inside the old pid-less grace");
    assert.deepEqual(box.launched[1]?.questions, [Q[0]]);
    assert.equal(box.told.length, 1);
    assert.match(box.told[0]!.what, new RegExp(`^prep: .*${lost.name}.*no (end mark|report)`));
    const journal = await box.journal(lost);
    assert.equal(journal.outcome?.state, "failed");
    assert.match(journal.outcome?.reason ?? "", /terminal|no end mark|no report/);

    await box.wake([], { at: 31 });
    assert.equal(box.told.length, 1, "the exact-unit failure is surfaced once");
  });
});

test("6.1 · an active exact attempt is adopted without a duplicate launch even when its pid reading is stale", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    await box.unitStarts(run, 4242);
    box.live.delete(4242);

    const adopted = await box.wake([Q[0]], { at: 3_600, unitState: (unit) => unit === unitOf(run) ? "active" : undefined });
    assert.equal(adopted.state, "running");
    assert.equal(box.launched.length, 1);
    assert.deepEqual(adopted.pending, [Q[0]]);
    assert.equal(box.told.length, 0);
    assert.equal((await box.journal(run)).outcome, undefined);
  });
});

test("6.1 · a crash after launch but before its launch-outcome update is reconciled from the attempt's terminal unit and evidence", async () => {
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


test("6.1 · stale evidence and another attempt's report or session path cannot make an attempt succeed", async () => {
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

test("6.1 · an unsurfaced failure reads as Concerns, a surfaced unresolved one as Standing through a retry's start-only ok, and only the retry's own successful report resolves it", async () => {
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

test("6.1 · with a reason given that a voice run holds the box, a wake with nothing running still starts one attempt for every pending id and its said line names the reason; while those attempts are active a held wake only keeps a raised-again id pending", async () => {
  await withBox(async (box) => {
    const held = await box.wake([Q[0], Q[1]], { held: "voice run 7 holds the box" });
    assert.equal(held.state, "started");
    assert.ok(held.said.includes("voice run 7 holds the box"), held.said);
    assert.deepEqual(held.pending, []);
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [Q[1]]]);
    assert.deepEqual(await box.pending(), []);

    const during = await box.wake([Q[0]], { at: 30, held: "voice run 8 holds the box" });
    assert.equal(during.state, "running");
    assert.deepEqual(during.pending, [Q[0]]);
    assert.equal(box.launched.length, 2, "a held wake never starts a second attempt for a question beside its active one");
    assert.deepEqual(await box.pending(), [Q[0]]);
  });
});


const PLACES = [{ project: "alpha", checkout: "/work/alpha" }, { project: "docflow", checkout: "/work/docflow" }];

function groupOf(brief: string, project: string): string {
  const lines = brief.split("\n");
  const headers = PLACES.map((place) => lines.findIndex((line, at) => at > 0 && line.includes(place.project) && line.includes(place.checkout)));
  const start = headers[PLACES.findIndex((place) => place.project === project)]!;
  assert.ok(start > 0, `the brief has a group naming ${project} and its checkout:\n${brief}`);
  const end = headers.filter((at) => at > start).sort((a, b) => a - b)[0] ?? lines.length;
  return lines.slice(start, end).join("\n");
}

test("6.1 · with the places given, each attempt's brief works in the own project's checkout and groups its one question under its project and checkout, the qualified id under its project and the bare id under the own, and tells the session to give --project for another project only when its question is there", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], `docflow:${Q[1]}`], { places: PLACES });
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]], [`docflow:${Q[1]}`]]);
    const own = await readFile(box.launched[0]!.files.brief, "utf8");
    const other = await readFile(box.launched[1]!.files.brief, "utf8");

    for (const brief of [own, other]) {
      const first = brief.split("\n")[0]!;
      assert.ok(first.includes("/work/alpha"), `the first line names the own checkout: ${first}`);
      assert.equal(first.includes("~/code/storytree03"), false, first);
    }
    const ownGroup = groupOf(own, "alpha");
    assert.ok(ownGroup.includes(Q[0]) && !own.includes(Q[1]), ownGroup);
    assert.doesNotMatch(own, /--project docflow/);
    const otherGroup = groupOf(other, "docflow");
    assert.ok(otherGroup.includes(Q[1]) && !other.includes(Q[0]), otherGroup);
    assert.match(other, /--project docflow/);
  });
});

test("6.1 · a qualified id raised while another question's attempt runs starts its own attempt under its project at once, and raised again while that runs stays pending qualified until the follow-on's brief names it under its own project", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { places: PLACES });
    await box.unitStarts(box.launched[0]!, 4242);

    const started = await box.wake([`docflow:${Q[1]}`], { at: 60, places: PLACES });
    assert.equal(started.state, "started");
    const other = box.launched[1]!;
    assert.deepEqual(other.questions, [`docflow:${Q[1]}`]);
    assert.ok(groupOf(await readFile(other.files.brief, "utf8"), "docflow").includes(Q[1]));
    await box.unitStarts(other, 4343);

    const queued = await box.wake([`docflow:${Q[1]}`], { at: 120, places: PLACES });
    assert.equal(queued.state, "running");
    assert.deepEqual(await box.pending(), [`docflow:${Q[1]}`]);
    assert.equal(box.launched.length, 2, "a qualified id is the same question as its own running attempt's");

    await box.unitEnds(other, 0);
    await box.wake([], { at: 180, places: PLACES });
    const follow = box.launched[2]!;
    assert.deepEqual(follow.questions, [`docflow:${Q[1]}`]);
    assert.ok(groupOf(await readFile(follow.files.brief, "utf8"), "docflow").includes(Q[1]));
  });
});
