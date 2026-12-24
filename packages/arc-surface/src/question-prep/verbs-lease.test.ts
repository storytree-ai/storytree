import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import * as leaseCore from "@storytree/leases";
import { VerbRefusal } from "@storytree/library/verbs";
import pg from "pg";

import type { PrepRun } from "./question-prep.js";
import { questionsFor, SECOND, T0, pidOf, unitOf, withBox, type Box, type PrepLeaseGuard } from "./testing/question-prep.js";
import { WORDS, prepWake, withRunner, realLeaseGuard, raiseOpen, NOT_WINDOWS, PREP_PROCESS, withFakeSystemdRun, RECORD_ARGV } from "./testing/wake-door.js";

const Q = questionsFor("02");

test("6.2 · a live attempt held through real shared Postgres makes another machine's wake keep that question pending with the existing running response and launch nothing for it, while another question there starts its own attempt; exact-unit success records before release, then the other machine starts the one follow-on", async () => {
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
      const held = await db.query<{ ticket: number; key: string; reason: string }>("SELECT ticket, key, reason FROM lease_tickets WHERE key LIKE 'question-prep%question_02%'");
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

test("6.2 · a dead attempt keeps its real lease when record or tell fails once; a later wake finishes its attempt-provenanced outcome and FYI records, then releases before the attempt's own pid file is cleaned, without launching", async () => {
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

test("6.2 · a real lease outage starts nothing, retains the raised ids pending and names the outage with two questions remaining in the returned said line", async (t) => {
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

test("6.2 · a pre-launch attempt-file write failure releases the acquired real lease ticket and launches nothing", async () => {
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

test("6.2 · a launch failure keeps its real ticket through the durable failed outcome and attempt-provenanced FYI, then releases it", async () => {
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

test("6.2 · the production prep-wake door takes each question's own capacity-1 refusal lease, keyed question-prep:<question> without process reaping, journals its exact-unit ticket, refuses another prep directory's attempt for the same question while starting a different question there, and leaves the tickets held after launch", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const Q = (await raiseOpen(library, "Provider", "Region")).sort();
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      const first = await prepWake.act({ questions: [Q[0]], dir: box.dir }, context, WORDS);
      assert.equal(first.data?.state, "started");
      const run = first.data?.run as string;
      const journal = JSON.parse(await readFile(path.join(box.dir, `${run}.questions.json`), "utf8")) as { unit: string; leaseTicket?: string };
      assert.ok(journal.leaseTicket, "the production attempt journals its lease ticket");
      const db = await leaseCore.leasesPool(context.server);
      const held = await db.query<{ ticket: number; key: string; reason: string; held_at: Date | null }>("SELECT ticket, key, reason, held_at FROM lease_tickets WHERE key LIKE 'question-prep%' AND (key LIKE $1 OR key LIKE $2)", Q.map((question) => `%${question}%`));
      assert.equal(held.rows.length, 1);
      assert.equal(held.rows[0]!.key, `question-prep:${Q[0]}`);
      assert.equal(String(held.rows[0]!.ticket), journal.leaseTicket);
      assert.ok(held.rows[0]!.reason.includes(journal.unit), "the lease holder is keyed by the attempt's exact systemd unit");
      assert.ok(held.rows[0]!.held_at instanceof Date);

      const exited = spawnSync(process.execPath, ["-e", ""]).pid!;
      await db.query("UPDATE lease_tickets SET pid = $1 WHERE ticket = $2", [exited, journal.leaseTicket]);
      try {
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
        const keys = await db.query<{ key: string }>("SELECT key FROM lease_tickets WHERE key LIKE 'question-prep%' AND (key LIKE $1 OR key LIKE $2) ORDER BY key", Q.map((question) => `%${question}%`));
        assert.deepEqual(keys.rows.map(({ key }) => key), [`question-prep:${Q[0]}`, `question-prep:${Q[1]}`]);
      } finally {
        await db.query("DELETE FROM lease_tickets WHERE ticket = $1", [journal.leaseTicket]);
      }
    });
  });
});

test("6.2 · `schedule prep-wake` without a shared library server refuses with its missing-server message and launches and journals nothing", { skip: NOT_WINDOWS }, async () => {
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
