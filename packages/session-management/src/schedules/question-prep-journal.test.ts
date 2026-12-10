import assert from "node:assert/strict";
import { readFile, writeFile, utimes } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { withTestClient } from "@storytree/library/testing/pg";
import { waitUntil } from "@storytree/test-waits";

import { withLibrary } from "../friction/testing/pg.js";
import { PROCESS, Q, SECOND, T0, pidOf, reportOf, sessionOf, unitOf, withBox, type AttemptFiles, type AttemptJournal } from "./testing/question-prep.js";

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

test("18.5, 18.6 · a raise with nothing running atomically journals the whole attempt and its lease ticket before one launch, then records its launch outcome, names the process and questions in its brief, and leaves nothing pending", async () => {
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
    assert.deepEqual(observed, { questions: [Q[0], Q[1]], startedAt: T0.toISOString(), unit: unitOf(run), files, leaseTicket: "1" }, "the launcher can observe a complete journal, including its lease ticket, before systemd-run");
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


const PLACES = [{ project: "alpha", checkout: "/work/alpha" }, { project: "docflow", checkout: "/work/docflow" }];

function groupOf(brief: string, project: string): string {
  const lines = brief.split("\n");
  const headers = PLACES.map((place) => lines.findIndex((line, at) => at > 0 && line.includes(place.project) && line.includes(place.checkout)));
  const start = headers[PLACES.findIndex((place) => place.project === project)]!;
  assert.ok(start > 0, `the brief has a group naming ${project} and its checkout:\n${brief}`);
  const end = headers.filter((at) => at > start).sort((a, b) => a - b)[0] ?? lines.length;
  return lines.slice(start, end).join("\n");
}

test("18.5 · with the places given, the brief works in the own project's checkout and groups the run's questions by project, each group naming its project and checkout, the qualified id under its project and the bare id under the own, and tells the session to give --project for the other", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], `docflow:${Q[1]}`], { places: PLACES });
    const run = box.launched[0]!;
    assert.deepEqual(run.questions, [Q[0], `docflow:${Q[1]}`]);
    const brief = await readFile(run.files.brief, "utf8");

    const first = brief.split("\n")[0]!;
    assert.ok(first.includes("/work/alpha"), `the first line names the own checkout: ${first}`);
    assert.equal(first.includes("~/code/storytree03"), false, first);
    const own = groupOf(brief, "alpha");
    const other = groupOf(brief, "docflow");
    assert.ok(own.includes(Q[0]) && !own.includes(Q[1]), own);
    assert.ok(other.includes(Q[1]) && !other.includes(Q[0]), other);
    assert.match(brief, /--project docflow/);
  });
});

test("18.5 · a qualified id raised while an attempt runs stays pending qualified and starts no second run, then reaches the follow-on's brief under its own project", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { places: PLACES });
    const first = box.launched[0]!;
    await box.unitStarts(first, 4242);

    const queued = await box.wake([`docflow:${Q[1]}`], { at: 60, places: PLACES });
    assert.equal(queued.state, "running");
    assert.deepEqual(await box.pending(), [`docflow:${Q[1]}`]);
    assert.equal(box.launched.length, 1, "one lease: a raise in another project starts no second run");

    await box.unitEnds(first, 0);
    await box.wake([], { at: 120, places: PLACES });
    const second = box.launched[1]!;
    assert.deepEqual(second.questions, [`docflow:${Q[1]}`]);
    const other = groupOf(await readFile(second.files.brief, "utf8"), "docflow");
    assert.ok(other.includes(Q[1]), other);
  });
});
