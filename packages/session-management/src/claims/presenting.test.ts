import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { createTestRole, dropTestRoles, testRoleUrl } from "@storytree/library/testing/pg";
import { LEASES_DATABASE, queueOf } from "@storytree/leases";
import pg from "pg";

import { openActivityLog } from "../activity/index.js";
import { closeOut } from "../sessions/index.js";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { changeSharedTables } from "../testing/shared-tables.js";
import { presentQuestion, presentersOf, stopPresenting } from "./presenting.js";

async function prepped(library: Library, id: string): Promise<string> {
  await workRecords(library).predictQuestion(id, { pick: 1, confidence: "high", why: "Simplest" });
  await workRecords(library).prepQuestion(id, { stance: "agrees" });
  return id;
}

test("5.36 · an open question never prepped, or reworded since its prep, is refused as unprepared and gets no presenting ticket, while a prepped one is presented and stopping clears its mark even once reworded; a settled question is refused as settled and an unknown id as unknown", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const raise = async (title: string) => (await workRecords(library).raiseQuestion({ arc: arc.id, title, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" })).id;
    const unprepared = await raise("Provider");
    const reworded = await prepped(library, await raise("Sender name"));
    await workRecords(library).editQuestion(reworded, { context: "We send a lot of mail" });
    const ready = await prepped(library, await raise("Region"));
    const settled = await raise("Domain");
    await workRecords(library).settleQuestion(settled, { answer: "Storytree" });
    const as = { log, library, project, session: "A", harness: "claude-code" };
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "session-started" });
    const tickets = async (id: string) => (await queueOf(await log.leases(), `presenting:${project}/${id}`)).map((entry) => entry.session);

    for (const waiting of [unprepared, reworded]) {
      assert.deepEqual(await presentQuestion(as, waiting), { ok: false, refused: "unprepared", question: waiting });
      assert.deepEqual(await tickets(waiting), [], "a waiting question gets no presenting mark");
    }

    const presented = await presentQuestion(as, ready);
    assert.ok(presented.ok, JSON.stringify(presented));
    assert.deepEqual(await tickets(ready), ["A"]);
    await workRecords(library).editQuestion(ready, { context: "We send a lot of mail" });
    assert.equal(await stopPresenting(as, ready), true, "a mark is cleared whatever the prep state");
    assert.deepEqual(await tickets(ready), []);

    assert.deepEqual(await presentQuestion(as, settled), { ok: false, refused: "settled", question: settled });
    assert.deepEqual(await presentQuestion(as, "question_000000000000"), { ok: false, refused: "unknown-question", question: "question_000000000000" });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.36 a question one live session is putting to the owner is refused to another, naming it, and listed as presented; it is free again once that session stops, ends or closes out, and settling it clears it", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const ask = { arc: arc.id, stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" };
    const question = await prepped(library, (await workRecords(library).raiseQuestion({ ...ask, title: "Provider" })).id);
    const other = await prepped(library, (await workRecords(library).raiseQuestion({ ...ask, title: "Sender name" })).id);
    const as = (session: "A" | "B") => ({ log, library, project, session, harness: session === "A" ? "claude-code" : "codex" });
    for (const session of ["A", "B"] as const) await log.append(project, { session, harness: as(session).harness, source: "hook", kind: "session-started" });

    assert.equal((await presentQuestion(as("A"), question)).ok, true);
    assert.equal((await presentQuestion(as("A"), question)).ok, true, "presenting it again changes nothing");
    const refused = await presentQuestion(as("B"), question);
    assert.ok(!refused.ok && refused.refused === "presenting");
    assert.deepEqual({ session: refused.presenter.session, label: refused.presenter.label }, { session: "A", label: "Claude Code" });
    assert.deepEqual([...(await presentersOf(log, project, await workRecords(library).listQuestions())).entries()].map(([id, by]) => [id, by.session]), [[question, "A"]]);

    assert.equal(await stopPresenting(as("B"), question), false, "only its presenter stops presenting it");
    assert.equal(await stopPresenting(as("A"), question), true);
    assert.equal((await presentQuestion(as("B"), question)).ok, true, "free once A stops");

    await log.append(project, { session: "B", source: "hook", kind: "session-ended" });
    assert.deepEqual((await presentersOf(log, project, await workRecords(library).listQuestions())).size, 0, "an ended session presents nothing");
    assert.equal((await presentQuestion(as("A"), question)).ok, true, "free once B ends");

    await closeOut(as("A"), { safe: false, why: "done for now" });
    assert.equal((await presentersOf(log, project, await workRecords(library).listQuestions())).size, 0, "a closed-out session presents nothing");
    await log.append(project, { session: "A", source: "hook", kind: "prompt-submitted" });

    assert.equal((await presentQuestion(as("A"), other)).ok, true, "another question is A's to present");
    await workRecords(library).settleQuestion(other, { answer: "Storytree" });
    const settled = await presentQuestion(as("B"), other);
    assert.ok(!settled.ok && settled.refused === "settled", "a settled question is no longer put to him");
    assert.ok(!(await presentQuestion(as("B"), "question_000000000000")).ok);
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.90 · presenting is listed as the one-place lease keyed by project and question, writes no presenting field, and an ended presenter's ticket is dropped when another session presents", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const question = await prepped(library, (await workRecords(library).raiseQuestion({ arc: arc.id, title: "Provider", stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" })).id);
    const as = (session: "A" | "B") => ({ log, library, project, session, harness: session === "A" ? "claude-code" : "codex" });
    for (const session of ["A", "B"] as const) await log.append(project, { session, harness: as(session).harness, source: "hook", kind: "session-started" });

    const first = await presentQuestion(as("A"), question);
    assert.ok(first.ok, JSON.stringify(first));
    assert.equal(((await library.get(question))?.fields as { presenting?: unknown } | undefined)?.presenting, undefined, "presenting writes no field on the question");
    const key = `presenting:${project}/${question}`;
    const standing = await queueOf(await log.leases(), key);
    assert.equal(standing.length, 1, JSON.stringify(standing));
    assert.equal(standing[0]!.key, key);
    assert.equal(standing[0]!.session, "A");
    assert.equal(standing[0]!.machine, "unknown");
    assert.ok(standing[0]!.heldAt instanceof Date, "the presenting session holds the only place");
    const endedTicket = standing[0]!.ticket;

    await log.append(project, { session: "A", source: "hook", kind: "session-ended" });
    const second = await presentQuestion(as("B"), question);
    assert.ok(second.ok, JSON.stringify(second));
    const replaced = await queueOf(await log.leases(), key);
    assert.equal(replaced.length, 1, JSON.stringify(replaced));
    assert.equal(replaced[0]!.session, "B");
    assert.equal(replaced[0]!.machine, "unknown");
    assert.notEqual(replaced[0]!.ticket, endedTicket, "the ended session's ticket was dropped rather than reused");
    assert.equal(((await library.get(question))?.fields as { presenting?: unknown } | undefined)?.presenting, undefined, "the replacement also writes no question field");
    assert.deepEqual([...(await presentersOf(log, project, await workRecords(library).listQuestions())).entries()].map(([id, by]) => [id, by.session, by.label]), [[question, "B", "Codex"]]);
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.90 · when holdLease refuses but presentersOf finds that the presenter ended during its queue read, presentQuestion retries and the other session owns the only ticket", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const question = await prepped(library, (await workRecords(library).raiseQuestion({ arc: arc.id, title: "Provider", stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" })).id);
    const as = (session: "A" | "B") => ({ log, library, project, session, harness: session === "A" ? "claude-code" : "codex" });
    for (const session of ["A", "B"] as const) await log.append(project, { session, harness: as(session).harness, source: "hook", kind: "session-started" });
    assert.ok((await presentQuestion(as("A"), question)).ok);

    const real = await log.leases();
    const pool = Object.assign(Object.create(real) as pg.Pool, { connect: real.connect.bind(real) });
    let endedDuringQueueRead = false;
    pool.query = (async (text: string, values: unknown[]) => {
      if (!endedDuringQueueRead && text.includes("FROM lease_tickets") && text.includes("WHERE ($1::text IS NULL OR key = $1)")) {
        endedDuringQueueRead = true;
        await log.append(project, { session: "A", source: "hook", kind: "session-ended" });
      }
      return real.query(text, values);
    }) as pg.Pool["query"];
    const racingLog = new Proxy(log, {
      get(target, property) {
        if (property === "leases") return async () => pool;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const answer = await presentQuestion({ ...as("B"), log: racingLog }, question);
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(endedDuringQueueRead, true, "the presenter's session ended during presentersOf's queue read");
    const key = `presenting:${project}/${question}`;
    const standing = await queueOf(real, key);
    assert.equal(standing.length, 1, JSON.stringify(standing));
    assert.equal(standing[0]!.session, "B");
    assert.ok(standing[0]!.heldAt instanceof Date);
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.90 · presentQuestion drops a directly inserted sessionless ticket through its liveness check so the caller acquires the only held ticket", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const question = await prepped(library, (await workRecords(library).raiseQuestion({ arc: arc.id, title: "Provider", stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" })).id);
    const key = `presenting:${project}/${question}`;
    const db = await log.leases();
    const inserted = await db.query<{ ticket: number }>(
      "INSERT INTO lease_tickets (key, session, reason, machine, pid, held_at) VALUES ($1, NULL, 'presenting', 'unknown', 0, now()) RETURNING ticket",
      [key],
    );
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "session-started" });
    let fallbackQueueRead = false;
    const pool = Object.assign(Object.create(db) as pg.Pool, { connect: db.connect.bind(db) });
    pool.query = (async (text: string, values: unknown[]) => {
      if (text.includes("FROM lease_tickets") && text.includes("WHERE ($1::text IS NULL OR key = $1)")) fallbackQueueRead = true;
      return db.query(text, values);
    }) as pg.Pool["query"];
    const livenessLog = new Proxy(log, {
      get(target, property) {
        if (property === "leases") return async () => pool;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const answer = await presentQuestion({ log: livenessLog, library, project, session: "A" }, question);
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(fallbackQueueRead, false, "the liveness check dropped the sessionless ticket before any presentersOf fallback");
    const standing = await queueOf(db, key);
    assert.equal(standing.length, 1, JSON.stringify(standing));
    assert.equal(standing[0]!.session, "A");
    assert.ok(standing[0]!.heldAt instanceof Date);
    assert.notEqual(standing[0]!.ticket, String(inserted.rows[0]!.ticket));
    assert.deepEqual(answer, { ok: true, since: standing[0]!.since.toISOString() });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.90 · presentersOf returns no presenter for a directly inserted sessionless presenting ticket and deletes that ticket", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const question = (await workRecords(library).raiseQuestion({ arc: arc.id, title: "Provider", stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" })).id;
    const key = `presenting:${project}/${question}`;
    const db = await log.leases();
    const inserted = await db.query<{ ticket: number }>(
      "INSERT INTO lease_tickets (key, session, reason, machine, pid, held_at) VALUES ($1, NULL, 'presenting', 'unknown', 0, now()) RETURNING ticket",
      [key],
    );
    assert.equal((await queueOf(db, key))[0]?.session, undefined);

    assert.deepEqual([...(await presentersOf(log, project, await workRecords(library).listQuestions())).entries()], []);
    assert.deepEqual(await queueOf(db, key), [], `sessionless ticket ${inserted.rows[0]!.ticket} was deleted`);
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.91 · presentersOf under a role granted only SELECT on lease_tickets lists no presenter for an ended session's stale ticket and leaves that ticket standing", async () => {
  const project = uniqueProjectName();
  const reader = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  let readOnly: pg.Pool | undefined;
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const question = await prepped(library, (await workRecords(library).raiseQuestion({ arc: arc.id, title: "Provider", stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" })).id);
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "session-started" });
    const presented = await presentQuestion({ log, library, project, session: "A" }, question);
    assert.ok(presented.ok, JSON.stringify(presented));
    await log.append(project, { session: "A", source: "hook", kind: "session-ended" });
    const key = `presenting:${project}/${question}`;
    const owner = await log.leases();
    const before = await queueOf(owner, key);
    assert.equal(before.length, 1, JSON.stringify(before));

    await createTestRole(reader, { createdb: false });
    await changeSharedTables(undefined, (client) => client.query(`GRANT CONNECT ON DATABASE "${LEASES_DATABASE}" TO "${reader}"`));
    await changeSharedTables(LEASES_DATABASE, (client) => client.query(`GRANT USAGE ON SCHEMA public TO "${reader}"; GRANT SELECT ON lease_tickets TO "${reader}"`));
    readOnly = new pg.Pool({ connectionString: testRoleUrl(reader, LEASES_DATABASE), max: 1 });
    const pool = readOnly;
    const readingLog = new Proxy(log, {
      get(target, property) {
        if (property === "leases") return async () => pool;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const answer = await presentersOf(readingLog, project, await workRecords(library).listQuestions());
    assert.deepEqual([...answer.entries()], [], "an ended session's ticket is no presenter");
    assert.deepEqual((await queueOf(owner, key)).map((entry) => entry.ticket), before.map((entry) => entry.ticket), "the read left the stale ticket for a writer to drop");
  } finally {
    try {
      await readOnly?.end();
      await changeSharedTables(LEASES_DATABASE, (client) => client.query(`DROP OWNED BY "${reader}"`)).catch(() => undefined);
      await dropTestRoles([reader]);
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.91 · presentersOf rejects with the error when dropping a stale presenting ticket fails for any reason but a refused permission", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor gets mail" });
    const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent", stories: [story.id] });
    const question = await prepped(library, (await workRecords(library).raiseQuestion({ arc: arc.id, title: "Provider", stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "Mailgun or SES" })).id);
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "session-started" });
    assert.ok((await presentQuestion({ log, library, project, session: "A" }, question)).ok);
    await log.append(project, { session: "A", source: "hook", kind: "session-ended" });

    const real = await log.leases();
    const pool = Object.assign(Object.create(real) as pg.Pool, { connect: real.connect.bind(real) });
    pool.query = (async (text: string, values: unknown[]) => {
      if (text.startsWith("DELETE FROM lease_tickets")) throw Object.assign(new Error("the lease database is out of disk"), { code: "53100" });
      return real.query(text, values);
    }) as pg.Pool["query"];
    const failingLog = new Proxy(log, {
      get(target, property) {
        if (property === "leases") return async () => pool;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    await assert.rejects(presentersOf(failingLog, project, await workRecords(library).listQuestions()), { message: "the lease database is out of disk", code: "53100" });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});
