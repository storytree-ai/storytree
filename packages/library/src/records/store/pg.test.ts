import assert from "node:assert/strict";
import { test } from "node:test";

import type { Pool } from "pg";

import { connect } from "../../project/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { assertPgWarningStillAudible, warningsDuring } from "../../testing/warnings.js";
import { PgTransactions } from "./pg.js";

test("2.32 [postgres] reads started together inside one inOneWrite each give their own answer, and the process prints no database warning", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const project = await storytree.openProject(name);
    const store = new PgTransactions(project.pool);
    const principle = await store.save({ id: "p-1", type: "principle", fields: { v: 1 } });
    const note = await store.save({ id: "n-1", type: "note", fields: { v: 2 } });
    const answers: unknown[] = [];
    const printed = await warningsDuring(() => store.inOneWrite(async () => {
      const [first, second, listed, history] = await Promise.all([
        store.get("p-1"), store.get("n-1"), store.list("principle"), store.history({ id: "n-1" }),
      ]);
      answers.push(first, second, listed, history.map((entry) => [entry.recordId, entry.action, entry.record.fields]));
    }));
    assert.deepEqual(answers, [principle, note, [principle], [["n-1", "created", { v: 2 }]]]);
    assert.deepEqual(printed, []);
    await assertPgWarningStillAudible();
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});

test("2.33 [postgres] additions to one list made at once from separate library instances are all kept", async () => {
  const name = uniqueProjectName();
  const connections: Awaited<ReturnType<typeof connect>>[] = [];
  try {
    const stores: PgTransactions[] = [];
    while (stores.length < 4) {
      const storytree = await connect({ url: testServerUrl() });
      connections.push(storytree);
      stores.push(new PgTransactions((await storytree.openProject(name)).pool));
    }
    await stores[0]!.save({ id: "raced", type: "note", fields: { tags: ["first"] } });
    await Promise.all(stores.map((store, n) => store.edit({ id: "raced", fields: {}, add: { tags: [`from${n}`] } })));
    const tags = (await stores[0]!.get("raced"))?.fields.tags as string[];
    assert.deepEqual([...tags].sort(), ["first", "from0", "from1", "from2", "from3"]);
  } finally {
    try {
      await Promise.all(connections.map((storytree) => storytree.close()));
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});

test("2.36 [postgres] of edits that set one list whole from one reading, made at once from separate library instances, one lands and the rest are refused as stale, writing nothing", async () => {
  const name = uniqueProjectName();
  const connections: Awaited<ReturnType<typeof connect>>[] = [];
  try {
    const stores: PgTransactions[] = [];
    while (stores.length < 4) {
      const storytree = await connect({ url: testServerUrl() });
      connections.push(storytree);
      stores.push(new PgTransactions((await storytree.openProject(name)).pool));
    }
    await stores[0]!.save({ id: "raced", type: "note", fields: { tags: ["first"] } });
    const edits = await Promise.allSettled(
      stores.map((store, n) => store.edit({ id: "raced", fields: { tags: ["first", `from${n}`] }, read: { tags: ["first"] } })),
    );
    const won = edits.flatMap((edit) => (edit.status === "fulfilled" ? [edit.value!.fields.tags] : []));
    assert.equal(won.length, 1, "one edit lands");
    for (const edit of edits) if (edit.status === "rejected") assert.match((edit.reason as Error).message, /raced.*tags|tags.*raced/);
    assert.deepEqual((await stores[0]!.get("raced"))?.fields.tags, won[0]);
    assert.equal((await stores[0]!.history({ id: "raced" })).length, 2, "the refused edits wrote no history");
  } finally {
    try {
      await Promise.all(connections.map((storytree) => storytree.close()));
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});

test("2.21 [postgres] a library whose history has no place for the outside-text mark yet writes and reads its history as before, leaving the mark off", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const project = await storytree.openProject(name);
    await project.pool.query("ALTER TABLE record_event DROP COLUMN outside_read");
    const store = new PgTransactions(project.pool);
    const outsideRead = () => ["gh pr view 12"];
    await store.save({ id: "p-1", type: "principle", fields: { v: 1 }, actor: "session:one", outsideRead });
    await store.edit({ id: "p-1", fields: { v: 2 }, actor: "session:one", outsideRead });
    await store.retire({ id: "p-1", reason: "overtaken", actor: "session:one", outsideRead });
    await store.save({ id: "n-1", type: "note", fields: { v: 1 }, actor: "session:one" });
    const history = await store.history();
    assert.deepEqual(history.map((entry) => [entry.recordId, entry.action, entry.outsideRead]),
      [["p-1", "created", undefined], ["p-1", "updated", undefined], ["p-1", "retired", undefined], ["n-1", "created", undefined]]);
    assert.equal((await store.revertWrites({ of: "session:one", actor: "session:two" })).length, 1, "revertWrites reads the history too");
    assert.equal((await storytree.snapshot(name)).history.length, 5, "and so does a snapshot");
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});

test("2.22 [postgres] each history entry read back names the account the server saw write it (recordedBy), whatever actor the writer gave", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const project = await storytree.openProject(name);
    const { rows } = await project.pool.query<{ account: string }>("SELECT session_user AS account");
    const store = new PgTransactions(project.pool);
    await store.save({ id: "p-1", type: "principle", fields: { v: 1 }, actor: "storytree_voice" });
    await store.edit({ id: "p-1", fields: { v: 2 }, actor: "session:one" });
    assert.deepEqual((await store.history({ id: "p-1" })).map((entry) => [entry.actor, entry.recordedBy]),
      [["storytree_voice", rows[0]!.account], ["session:one", rows[0]!.account]]);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});

test("2.32 [postgres] when the first of the reads started together inside one inOneWrite fails, the write rejects with that read's own error, the reads already asked reach the database before ROLLBACK and none after the connection is released, and the store answers normally afterwards", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const project = await storytree.openProject(name);
    const sent: string[] = [];
    const dropped: Error[] = [];
    const watched = {
      query: project.pool.query.bind(project.pool),
      connect: async () => {
        const client = await project.pool.connect();
        const hear = (error: Error): void => void dropped.push(error);
        client.on("error", hear);
        return {
          query: (sql: string, params?: unknown[]) => {
            sent.push(params === undefined ? sql : String(params[0]));
            return client.query(sql, params);
          },
          release: (broken?: boolean) => {
            sent.push("release");
            client.off("error", hear);
            client.release(broken);
          },
        };
      },
    } as unknown as Pool;
    const store = new PgTransactions(watched);
    const principle = await store.save({ id: "p-1", type: "principle", fields: { v: 1 } });
    const note = await store.save({ id: "n-1", type: "note", fields: { v: 2 } });
    const unreadable = "principle\u0000";
    sent.length = 0;
    let reads: Promise<unknown>[] = [];
    await assert.rejects(store.inOneWrite(() => {
      reads = [store.list(unreadable), store.get("p-1"), store.get("n-1")];
      return Promise.all(reads);
    }), { code: "22021", message: /invalid byte sequence/ });
    const outcomes = await Promise.allSettled(reads);
    assert.deepEqual(outcomes.map((outcome) => (outcome.status === "rejected" ? (outcome.reason as { code?: string }).code : outcome.value)),
      ["22021", "25P02", "25P02"]);
    assert.deepEqual(sent.slice(sent.indexOf(unreadable)), [unreadable, "p-1", "n-1", "ROLLBACK", "release"]);
    assert.deepEqual(await store.inOneWrite(() => Promise.all([store.get("p-1"), store.get("n-1")])), [principle, note]);
    assert.deepEqual(dropped, []);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
