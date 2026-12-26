import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { liveCloudPreps, type PrepRun } from "./question-prep.js";
import { PROCESS, Q, withBox, type AttemptJournal, type PrepLeaseGuard } from "./testing/question-prep.js";

const HOUR = 3_600;

const places = [
  { project: "storytree", checkout: "/srv/checkouts/storytree03" },
  { project: "other", checkout: "/srv/checkouts/other" },
];

function trackedGuard(events: string[]): PrepLeaseGuard {
  const held = new Map<string, string>();
  let next = 0;
  const releaseLease = async (ticket: string): Promise<void> => {
    events.push(`release ${ticket}`);
    for (const [question, one] of held) if (one === ticket) held.delete(question);
  };
  return {
    takeLease: async (run) => {
      const question = run.questions[0]!;
      if (held.has(question)) return undefined;
      const ticket = String(++next);
      held.set(question, ticket);
      events.push(`take ${ticket}`);
      return { ticket, inUse: 0, release: () => releaseLease(ticket) };
    },
    releaseLease,
  };
}

test("6.5 · a question raised with cloud room takes its lease and journals its cloud route and ticket before the one fire, which carries the prep framing, the attempt's name and the question, the run's brief text and the outcome rule, then journals the cloud session and link, and starts nothing on the box", async () => {
  await withBox(async (box) => {
    const observed: AttemptJournal[] = [];
    let brief = "";
    const woke = await box.wake([Q[0]], {
      cloud: {
        room: 1,
        fire: async (run: PrepRun, payload: string) => {
          box.fired.push({ run, payload });
          brief = await readFile(run.files.brief, "utf8");
          observed.push(await box.journal(run));
          return { session: "session_01abc", url: "https://cloud.example/session_01abc" };
        },
      },
    });

    assert.equal(box.fired.length, 1, "one fire");
    const { run, payload } = box.fired[0]!;
    assert.ok(payload.includes(`Question prep ${run.name} for ${Q[0]}`), payload);
    assert.match(brief, /You are the question prep session\. Read process process_04f988e3237f whole/);
    const at = payload.indexOf(brief);
    assert.ok(at >= 0, `the payload holds the brief text written for the run: ${payload}`);
    const opening = payload.slice(0, at);
    assert.match(opening, /question prep session/i, "the payload opens by saying it is a prep session");
    assert.ok(opening.split("\n").includes(`Question prep ${run.name} for ${Q[0]}`), `the attempt line stands as its own line before the brief: ${opening}`);
    assert.match(opening, /not a build lane/i);
    const rule = payload.slice(at + brief.length);
    assert.ok(rule.includes(`schedule ran ${PROCESS} --outcome`), `the closing rule records the outcome of the wake's process: ${rule}`);
    assert.ok(rule.includes(`[attempt=${run.name}]`), "the note carries the attempt's own name");
    assert.match(rule, /failed/);
    assert.match(rule, /owner/i, "a lane that cannot act ends, never asking the owner");
    assert.deepEqual(run.questions, [Q[0]]);
    assert.equal(box.launched.length, 0, "nothing starts on the box");
    assert.equal(observed[0]!.route, "cloud", "the intent is journaled as a cloud route before the fire");
    assert.equal(observed[0]!.leaseTicket, "1", "the lease is taken before the fire");
    assert.equal(observed[0]!.cloud, undefined, "no session is journaled before the fire answers");
    const journal = await box.journal(run);
    assert.deepEqual(journal.cloud, { session: "session_01abc", url: "https://cloud.example/session_01abc" });
    assert.equal(journal.route, "cloud");
    assert.equal(journal.outcome, undefined);
    assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending }, { state: "started", runs: [run.name], pending: [] });
    assert.deepEqual(await box.pending(), []);
  });
});

test("6.5 · a cloud attempt's payload tells the session to record ok once its would-be answer and prep mark are written or once the question is retired under a standing rule (step 7a), with step 10's or step 7a's line as the note, to record ok too, for a settled question still to be scored, once its score is recorded, with the verdicts as the note, and to record failed otherwise", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 1 } });
    assert.equal(box.fired.length, 1, "the question is fired to the cloud");
    const { run, payload } = box.fired[0]!;
    const brief = await readFile(run.files.brief, "utf8");
    assert.ok(payload.includes(brief), payload);
    const rule = payload.slice(payload.indexOf(brief) + brief.length);
    const ok = rule.slice(0, rule.indexOf("--outcome failed"));

    assert.match(ok, /would-be answer/i, rule);
    assert.match(ok, /prep mark/i, rule);
    assert.match(ok, /\bor\b[^\n]*\bretired\b[^\n]*\bstanding rule\b/i, `a retirement under a standing rule is an ok outcome too: ${rule}`);
    const note = new RegExp(`schedule ran ${PROCESS} --outcome ok --note "([^"]*) \\[attempt=${run.name}\\]"`).exec(ok)?.[1];
    assert.ok(note !== undefined, `the ok command carries a note and the attempt's name: ${rule}`);
    assert.match(note, /\bstep 10\b/, `the note is step 10's line: ${note}`);
    assert.match(note, /\b7a\b/, `or step 7a's, for a retirement: ${note}`);
    assert.ok(ok.split("\n").some((line) => /\bsettled\b/i.test(line) && /\b(score|verdicts)\b[^,`]*\b(recorded|written)\b|\brecorded\b[^,`]*\b(score|verdicts)\b/i.test(line)), `a settled question's recorded score is an ok outcome too: ${rule}`);
    const notes = [...ok.matchAll(new RegExp(`--outcome ok --note "([^"]*) \\[attempt=${run.name}\\]"`, "g"))].map((found) => found[1]!);
    assert.ok(notes.some((one) => /\bverdicts?\b/i.test(one)), `the note of a score is its verdicts: ${rule}`);
    assert.match(rule, new RegExp(`^Otherwise\\b[^\\n]*schedule ran ${PROCESS} --outcome failed --note "[^"]*\\[attempt=${run.name}\\]"`, "m"));
  });
});

test("6.5 · only as many questions go to the cloud as its room, the rest starting on the box; a question of another project, or one raised with no room, starts on the box and is never fired", async () => {
  await withBox(async (box) => {
    const woke = await box.wake([Q[0], Q[1], Q[2]], { cloud: { room: 1 } });

    assert.deepEqual(box.fired.map(({ run }) => run.questions), [[Q[0]]], "the first question takes the one room");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[1]], [Q[2]]], "the others start on the box");
    assert.equal(woke.state, "started");
    assert.deepEqual(woke.pending, []);
  });

  await withBox(async (box) => {
    await box.wake([`other:${Q[0]}`, Q[1]], { places, cloud: { room: 2 } });

    assert.deepEqual(box.fired.map(({ run }) => run.questions), [[Q[1]]], "an unqualified id is the launcher's own project's, so it goes");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[`other:${Q[0]}`]], "another project's question is prepped on the box, which holds its checkout");
  });

  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 0 } });

    assert.deepEqual(box.fired, []);
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]]]);
  });
});

test("6.5 · a live cloud attempt of the launcher's own takes a room beside the dispatcher's: with room for one and one attempt live, the next question starts on the box", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 1 } });
    assert.equal(box.fired.length, 1);

    await box.wake([Q[1]], { at: 60, cloud: { room: 1 } });

    assert.equal(box.fired.length, 1, "no second fire: the first attempt is live and holds the one room");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[1]]]);

    await box.wake([Q[2]], { at: 120, cloud: { room: 2 } });
    assert.deepEqual(box.fired.map(({ run }) => run.questions), [[Q[0]], [Q[2]]], "with room for two and one live, one more fires");
  });
});

test("6.5 · a fire that throws starts the same attempt on the box, tells no failure, and the wake's line names the fire's failure", async () => {
  await withBox(async (box) => {
    const fireNames: string[] = [];
    const woke = await box.wake([Q[0]], {
      cloud: { room: 1, fire: async (run) => { fireNames.push(run.name); throw new Error("HTTP 503 from the cloud task"); } },
    });

    assert.equal(box.launched.length, 1, "the box starts it");
    assert.deepEqual(box.launched[0]!.questions, [Q[0]]);
    assert.deepEqual(fireNames, [box.launched[0]!.name], "the same attempt, not a second one");
    assert.equal(woke.state, "started");
    assert.deepEqual(woke.pending, []);
    assert.ok(woke.said.includes("HTTP 503 from the cloud task"), woke.said);
    assert.equal(box.told.length, 0);
    assert.equal(box.recorded.length, 0);
    assert.equal((await box.journal(box.launched[0]!)).launch?.state, "succeeded");
  });
});

test("6.5 · a cloud attempt the library reports ok becomes a success with nothing recorded or told again, resolves an earlier failure of the question, and releases its lease after the outcome", async () => {
  const events: string[] = [];
  await withBox(async (box) => {
    const failedStart = await box.wake([Q[0]], {
      launch: () => { throw new Error("systemd-run refused"); },
    });
    assert.equal(failedStart.state, "failed");
    const earlier = "prep-2026-12-04-09-1";
    box.recorded.length = 0;
    box.told.length = 0;

    await box.wake([Q[0]], { at: 60, cloud: { room: 1 } });
    assert.equal(box.fired.length, 1, "the question is fired to the cloud");
    const run = box.fired[0]!.run;
    assert.equal(events.at(-1), "take 2");

    const running = await box.wake([Q[0]], { at: 120, cloud: { room: 1 }, reported: () => undefined });
    assert.deepEqual({ state: running.state, pending: running.pending }, { state: "running", pending: [Q[0]] }, "an unreported attempt is running; the question stays pending");
    assert.equal(box.fired.length, 1, "no second fire for a live attempt");

    const woke = await box.wake([], {
      at: 180,
      cloud: { room: 1 },
      reported: (attempt) => (attempt === run.name ? "ok" : undefined),
    });

    const journal = await box.journal(run);
    assert.equal(journal.outcome?.state, "succeeded");
    assert.deepEqual(box.recorded, [], "the cloud session recorded it itself");
    assert.deepEqual(box.told, []);
    assert.equal(woke.concerns?.length ?? 0, 0);
    assert.equal(woke.standing?.length ?? 0, 0, "the earlier failure is resolved");
    assert.notEqual((await box.journal({ ...run, name: earlier })).resolvedAt, undefined, "the earlier failed attempt is marked resolved");
    assert.equal(events.filter((event) => event === "release 2").length, 1, "the lease is released");
    assert.equal(box.launched.length, 0);
  }, trackedGuard(events));
});

test("6.5 · a cloud attempt the library reports failed becomes a failure told once for its question, saying why in the session's own note (its attempt mark stripped) or, with none, that it recorded no note and its log is its cloud session, with nothing recorded again", async () => {
  const note = "not prepped: its raiser retired it before this attempt read it";
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 1 } });
    assert.equal(box.fired.length, 1, "the question is fired to the cloud");
    const run = box.fired[0]!.run;

    const woke = await box.wake([], { at: 60, cloud: { room: 1 }, reported: (attempt) => (attempt === run.name ? "failed" : undefined), noted: (attempt) => (attempt === run.name ? note : undefined) });

    assert.equal((await box.journal(run)).outcome?.state, "failed");
    assert.equal(box.told.length, 1);
    assert.deepEqual({ title: box.told[0]!.title, about: box.told[0]!.about, attempt: box.told[0]!.attempt }, { title: "Question prep failed", about: Q[0], attempt: run.name });
    assert.ok(box.told[0]!.what.includes(`why: ${note}`), box.told[0]!.what);
    assert.equal(box.told[0]!.what.includes("no note of its own"), false, box.told[0]!.what);
    assert.deepEqual(box.recorded, [], "the cloud session recorded its failure itself");
    assert.equal(woke.concerns?.length, 1);

    await box.wake([], { at: 120, cloud: { room: 1 }, reported: () => "failed" });
    assert.equal(box.told.length, 1, "told once");
  });

  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 1 } });
    const run = box.fired[0]!.run;

    await box.wake([], { at: 60, cloud: { room: 1 }, reported: (attempt) => (attempt === run.name ? "failed" : undefined) });

    assert.equal(box.told.length, 1);
    assert.match(box.told[0]!.what, /the run recorded no note of its own; its log is [^;]*session_1/);
    assert.equal(box.told[0]!.what.includes("why: "), false, box.told[0]!.what);
  });
});

test("6.5 · a cloud attempt the library reports failed for a question no longer open tells no FYI, stands in neither Concerns nor Standing, and starts no retry on the box or in the cloud, on that wake or a later one", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    assert.equal(box.fired.length, 1, "the question is fired to the cloud");
    const run = box.fired[0]!.run;
    const failed = { cloud: { room: 2 }, reported: (attempt: string) => (attempt === run.name ? ("failed" as const) : undefined) };

    const woke = await box.wake([], { ...failed, at: 60, stillOpen: () => false });

    assert.equal((await box.journal(run)).outcome?.state, "failed", "the run still settles failed");
    assert.deepEqual(box.told, []);
    assert.deepEqual(woke.concerns, []);
    assert.deepEqual(woke.standing, []);
    assert.equal(box.launched.length, 0, "no retry on the box");
    assert.equal(box.fired.length, 1, "no second fire");
    assert.deepEqual({ state: woke.state, pending: woke.pending }, { state: "idle", pending: [] });

    const later = await box.wake([], { ...failed, at: 120 });

    assert.deepEqual(box.told, [], "no later wake tells it");
    assert.deepEqual(later.standing, []);
    assert.equal(box.launched.length, 0);
    assert.equal(box.fired.length, 1);
  });

  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    const run = box.fired[0]!.run;

    await box.wake([], { at: 60, cloud: { room: 2 }, reported: (attempt) => (attempt === run.name ? "failed" : undefined), stillOpen: () => true });

    assert.equal(box.told.length, 1, "an open question's failure is still told");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]]], "and retried on the box");
  });
});

test("6.5 · a cloud attempt with no report fails once the cloud deadline passes (two hours unless given), naming the cloud session, recorded failed and told, and releases its lease only after both", async () => {
  const events: string[] = [];
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 1 } });
    assert.equal(box.fired.length, 1, "the question is fired to the cloud");
    const run = box.fired[0]!.run;
    const quiet = { cloud: { room: 1 }, reported: () => undefined };

    const early = await box.wake([], { ...quiet, at: 2 * HOUR - 1 });
    assert.equal(early.state, "idle");
    assert.equal((await box.journal(run)).outcome, undefined, "inside the two hours it is still running");

    await box.wake([], {
      ...quiet,
      at: 2 * HOUR + 1,
      record: (outcome) => {
        events.push(`record ${outcome.outcome}`);
        box.recorded.push(outcome);
      },
      tell: async (fyi) => {
        events.push("tell");
        box.told.push(fyi);
      },
    });

    const outcome = (await box.journal(run)).outcome;
    assert.equal(outcome?.state, "failed");
    assert.ok(outcome?.reason.includes("session_1"), `the reason names the cloud session: ${outcome?.reason}`);
    assert.equal(box.recorded.length, 1);
    assert.deepEqual({ process: box.recorded[0]!.process, outcome: box.recorded[0]!.outcome, attempt: box.recorded[0]!.attempt }, { process: PROCESS, outcome: "failed", attempt: run.name });
    assert.ok(box.recorded[0]!.note.includes(`[attempt=${run.name}]`));
    assert.equal(box.told.length, 1);
    assert.equal(box.told[0]!.about, Q[0]);
    const release = events.indexOf("release 1");
    assert.ok(events.indexOf("record failed") !== -1 && events.indexOf("record failed") < release, events.join(" | "));
    assert.ok(events.indexOf("tell") !== -1 && events.indexOf("tell") < release, events.join(" | "));
  }, trackedGuard(events));
});

test("6.5 · a given cloud deadline replaces the two hours: unreported after it fails, and before it still runs", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 1, deadlineMs: 600_000 } });
    assert.equal(box.fired.length, 1, "the question is fired to the cloud");
    const run = box.fired[0]!.run;
    const quiet = { cloud: { room: 1, deadlineMs: 600_000 }, reported: () => undefined };

    await box.wake([], { ...quiet, at: 599 });
    assert.equal((await box.journal(run)).outcome, undefined);

    await box.wake([], { ...quiet, at: 601 });
    assert.equal((await box.journal(run)).outcome?.state, "failed");
  });
});

test("6.5 · a question whose cloud attempt was marked failed starts its next attempt on the box, never fired to the cloud, even with cloud room", async () => {
  const events: string[] = [];
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    assert.equal(box.fired.length, 1, "the first attempt is fired to the cloud");
    const old = box.fired[0]!.run;

    const woke = await box.wake([Q[0]], { at: 2 * HOUR + 1, cloud: { room: 2 }, reported: () => undefined });

    assert.equal((await box.journal(old)).outcome?.state, "failed", "the old attempt settles failed at the deadline");
    assert.equal(box.fired.length, 1, "no further fire, though the cloud has room");
    assert.equal(box.launched.length, 1, "the next attempt starts on the box in the same wake");
    const next = box.launched[0]!;
    assert.deepEqual(next.questions, [Q[0]]);
    assert.notEqual(next.name, old.name, "a new attempt, not the old one again");
    const journal = await box.journal(next);
    assert.equal(journal.route, undefined, "the new attempt is journaled without the cloud route");
    assert.equal(journal.launch?.state, "succeeded");
    assert.equal(journal.leaseTicket, "2", "it runs under its own lease");
    assert.ok(events.indexOf("release 1") !== -1 && events.indexOf("release 1") < events.indexOf("take 2"), events.join(" | "));
    assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending }, { state: "started", runs: [next.name], pending: [] });
  }, trackedGuard(events));
});

test("6.5 · a question whose cloud attempt the library reports failed starts its next attempt on the box, never fired to the cloud, even with cloud room", async () => {
  const events: string[] = [];
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    assert.equal(box.fired.length, 1, "the first attempt is fired to the cloud");
    const old = box.fired[0]!.run;

    const woke = await box.wake([Q[0]], { at: 60, cloud: { room: 2 }, reported: (attempt) => (attempt === old.name ? "failed" : undefined) });

    assert.equal((await box.journal(old)).outcome?.state, "failed", "the old attempt settles failed from the recorded outcome");
    assert.equal(box.fired.length, 1, "no further fire, though the cloud has room");
    assert.equal(box.launched.length, 1, "the next attempt starts on the box in the same wake");
    const next = box.launched[0]!;
    assert.deepEqual(next.questions, [Q[0]]);
    assert.notEqual(next.name, old.name, "a new attempt, not the old one again");
    const journal = await box.journal(next);
    assert.equal(journal.route, undefined, "the new attempt is journaled without the cloud route");
    assert.equal(journal.leaseTicket, "2", "it runs under its own lease");
    assert.ok(events.indexOf("release 1") !== -1 && events.indexOf("release 1") < events.indexOf("take 2"), events.join(" | "));
    assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending }, { state: "started", runs: [next.name], pending: [] });
    assert.equal(box.told.length, 1, "the failure is still told once");
  }, trackedGuard(events));
});

test("6.5 · a question whose cloud attempt a wake settles failed starts its next attempt on the box in that wake even when the wake raises nothing", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 2 } });
    assert.equal(box.fired.length, 1);
    const old = box.fired[0]!.run;

    await box.wake([], { at: 2 * HOUR + 1, cloud: { room: 2 }, reported: () => undefined });

    assert.equal((await box.journal(old)).outcome?.state, "failed");
    assert.equal(box.fired.length, 1, "no further fire");
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[0]]], "the next attempt starts on the box");
  });
});

test("agent-pool 3.58 · the live cloud preps are the journals with a cloud route and no outcome: a box attempt, a finished cloud attempt, an unreadable journal and a missing folder count none", async () => {
  await withBox(async (box) => {
    assert.equal(await liveCloudPreps(path.join(box.dir, "absent")), 0, "a folder it cannot read counts as no prep");
    assert.equal(await liveCloudPreps(box.dir), 0);

    await box.wake([Q[0]], { cloud: { room: 1 } });
    await box.wake([Q[1]], { at: 60, cloud: { room: 1 } });
    assert.equal(box.fired.length, 1);
    assert.equal(box.launched.length, 1, "the second question is a box attempt");
    assert.equal(await liveCloudPreps(box.dir), 1, "the live cloud attempt only");

    await writeFile(path.join(box.dir, "prep-garbled.questions.json"), "{not json");
    assert.equal(await liveCloudPreps(box.dir), 1, "an unreadable journal counts as no prep");

    await box.wake([], { at: 120, cloud: { room: 1 }, reported: () => "ok" });
    assert.equal((await box.journal(box.fired[0]!.run)).outcome?.state, "succeeded");
    assert.equal(await liveCloudPreps(box.dir), 0, "a cloud attempt with an outcome is no longer live");
  });
});

test("6.7 · a prep attempt fired to a cloud lane hands the launcher one lane line naming the attempt and its deadline, two hours after the wake's start unless the cloud route names another", async () => {
  const startedAt = (seconds: number) => new Date(Date.parse("2026-12-04T09:30:00.000Z") + seconds * 1_000);
  await withBox(async (box) => {
    await box.wake([Q[0]], { at: 90, cloud: { room: 1 } });

    assert.equal(box.fired.length, 1, "the attempt was fired");
    assert.deepEqual(box.laneStarts, [{ lane: box.fired[0]!.run.name, deadline: new Date(startedAt(90).getTime() + 2 * HOUR * 1_000).toISOString() }]);
  });

  await withBox(async (box) => {
    await box.wake([Q[0]], { at: 30, cloud: { room: 1, deadlineMs: 45 * 60_000 } });

    assert.deepEqual(box.laneStarts, [{ lane: box.fired[0]!.run.name, deadline: new Date(startedAt(30).getTime() + 45 * 60_000).toISOString() }]);
  });
});

test("6.7 · two attempts fired in one wake each hand the launcher their own lane line, in the order they were fired", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0], Q[1]], { cloud: { room: 2 } });

    assert.deepEqual(box.fired.map(({ run }) => run.questions), [[Q[0]], [Q[1]]]);
    assert.deepEqual(box.laneStarts.map(({ lane }) => lane), box.fired.map(({ run }) => run.name));
    assert.equal(new Set(box.laneStarts.map(({ lane }) => lane)).size, 2, "two different attempts");
  });
});

test("6.7 · a fire that throws, so the attempt starts on the box, and a box attempt with no cloud room or no cloud route hand the launcher no lane line, while the one attempt that did fire does", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 1, fire: async () => { throw new Error("HTTP 503 from the cloud task"); } } });

    assert.equal(box.launched.length, 1, "the box starts the attempt the fire failed");
    assert.deepEqual(box.laneStarts, []);
  });

  await withBox(async (box) => {
    await box.wake([Q[0]], { cloud: { room: 0 } });

    assert.equal(box.launched.length, 1);
    assert.deepEqual(box.laneStarts, [], "no room for the cloud");
  });

  await withBox(async (box) => {
    await box.wake([Q[0]]);

    assert.equal(box.launched.length, 1);
    assert.deepEqual(box.laneStarts, [], "no cloud route");
  });

  await withBox(async (box) => {
    await box.wake([Q[0], Q[1], Q[2]], { cloud: { room: 1 } });

    assert.deepEqual(box.fired.map(({ run }) => run.questions), [[Q[0]]]);
    assert.deepEqual(box.launched.map(({ questions }) => questions), [[Q[1]], [Q[2]]]);
    assert.deepEqual(box.laneStarts.map(({ lane }) => lane), [box.fired[0]!.run.name], "only the fired attempt, not the two on the box");
  });
});

for (const [how, laneStarted] of [
  ["throws", () => { throw new Error("activity log is unwritable"); }],
  ["rejects", () => Promise.reject(new Error("activity log is unwritable"))],
] as const) {
  test(`6.7 · a lane line that ${how} after the fire answers leaves the wake started with the attempt in its runs, its cloud session journaled and the question dropped from pending, with nothing launched on the box and no second fire on a later wake`, async () => {
    await withBox(async (box) => {
      await writeFile(path.join(box.dir, "pending.json"), JSON.stringify([Q[0]]));

      const woke = await box.wake([], { cloud: { room: 1 }, laneStarted });

      assert.equal(box.fired.length, 1, "the one fire");
      const run = box.fired[0]!.run;
      assert.deepEqual({ state: woke.state, runs: woke.runs, pending: woke.pending }, { state: "started", runs: [run.name], pending: [] });
      assert.deepEqual(await box.pending(), [], "the question is no longer pending");
      assert.deepEqual((await box.journal(run)).cloud, { session: "session_1", url: "https://cloud.example/session_1" });
      assert.equal(box.launched.length, 0, "nothing starts on the box");

      const later = await box.wake([Q[0]], { at: 60, cloud: { room: 1 }, reported: () => undefined });

      assert.equal(box.fired.length, 1, "no second fire for the question");
      assert.equal(box.launched.length, 0);
      assert.equal(later.state, "running");
    });
  });
}
