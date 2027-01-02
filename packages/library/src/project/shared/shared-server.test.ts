import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { localServer } from "@storytree/database-connection";
import { connect, type Storytree } from "@storytree/library";
import pg from "pg";

import { WRITE_LOCK } from "../../records/index.js";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl as as, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";

test("28.1 two accounts sharing the creator role both open, write and read one project, and one's own database, on one server", async () => {
  const run = uniqueProjectName();
  const [laptop, mint, creator] = [`${run}-laptop@storytree.test`, `${run}-mint@storytree.test`, `${run}-creator`];
  const project = `${run}-shared`;
  const own = `${run}-own`;
  const opened: Storytree[] = [];
  try {
    await createTestRole(laptop, { createdb: false });
    await createTestRole(mint, { createdb: false });
    await createTestRole(creator, { createdb: true, login: false });
    await withTestClient(async (client) => {
      await client.query(`GRANT "${creator}" TO "${laptop}"`);
      await client.query(`GRANT "${creator}" TO "${mint}"`);
    });
    const borrowed = new URL(as(laptop));
    borrowed.password = new URL(as(mint)).password;
    const refused = new pg.Client({ connectionString: borrowed.href });
    await assert.rejects(refused.connect(), (error: unknown) => (error as { code?: unknown }).code === "28P01");
    await refused.end().catch(() => {});
    const first = await connect({ url: as(laptop) });
    opened.push(first);
    const onLaptop = await first.openProject(project);
    await onLaptop.addStory({ title: "From the laptop", description: "Written first." });
    const log = await first.ownDatabase(own);
    await log.query("CREATE TABLE IF NOT EXISTS line (n int)");
    await log.query("CREATE INDEX IF NOT EXISTS line_n ON line (n)");

    const second = await connect({ url: as(mint) });
    opened.push(second);
    const onMint = await second.openProject(project);
    await onMint.addStory({ title: "From the Mint box", description: "Written second." });
    const mintLog = await second.ownDatabase(own);
    await mintLog.query("CREATE INDEX IF NOT EXISTS line_n ON line (n)");
    await mintLog.query("INSERT INTO line VALUES (1)");

    for (const library of [onLaptop, onMint]) {
      assert.deepEqual((await library.projectTree()).stories.map((story) => story.title).sort(), ["From the Mint box", "From the laptop"]);
    }
    assert.equal((await log.query<{ n: number }>("SELECT count(*)::int AS n FROM line")).rows[0]?.n, 1);
  } finally {
    await Promise.allSettled(opened.map((storytree) => storytree.close()));
    await dropTestDatabases([`storytree_${project}`, own]);
    await dropTestRoles([laptop, mint, creator]);
  }
});

async function withWriteLockHeld<T>(project: string, during: () => Promise<T>): Promise<T> {
  return withTestClient(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
    try {
      return await during();
    } finally {
      await client.query("COMMIT");
    }
  }, `storytree_${project}`);
}

test("28.5 a write kept waiting for another session's write says what it waits for, then is written when that ends", async () => {
  const project = `${uniqueProjectName()}-turns`;
  const said: string[] = [];
  const storytree = await connect({ url: testServerUrl(), onWait: (what) => said.push(what) });
  try {
    const library = await storytree.openProject(project);
    let writing: Promise<unknown> | undefined;
    await withWriteLockHeld(project, async () => {
      writing = library.addStory({ title: "Written after its turn", description: "Waited for another write." });
      writing.catch(() => {});
      await waitUntil(() => said.length > 0, 5_000, "the write to say it waits for its turn");
    });
    await writing;

    assert.deepEqual((await library.projectTree()).stories.map((story) => story.title), ["Written after its turn"]);
    assert.equal(said.length, 1, `said once: ${JSON.stringify(said)}`);
    assert.match(said[0] ?? "", /another session is writing/);
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
  }
});

test("28.5 a write still kept waiting for another session's write at its wait bound fails with the reason and writes nothing", async () => {
  const project = `${uniqueProjectName()}-stuck`;
  const storytree = await connect({ url: testServerUrl(), waitMs: 300, onWait: () => {} });
  try {
    const library = await storytree.openProject(project);
    await withWriteLockHeld(project, async () => {
      const started = Date.now();
      await assert.rejects(library.addStory({ title: "Never written", description: "Its turn never came." }), /writing.*lock timeout/s);
      assert.ok(Date.now() - started < 3_000, "given up at the bound");
    });
    assert.deepEqual((await library.projectTree()).stories, []);
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
  }
});

test("28.6 a writer cut off holding the project's write lock holds it at most 10 s: the server ends its idle transaction, and another session's waiting write is written", async () => {
  const project = `${uniqueProjectName()}-orphan`;
  const storytree = await connect({ url: testServerUrl(), onWait: () => {} });
  const cutOff = localServer(new URL(testServerUrl())).pool(`storytree_${project}`);
  let silent: pg.PoolClient | undefined;
  try {
    const library = await storytree.openProject(project);
    silent = await cutOff.connect();
    silent.on("error", () => {});
    await silent.query("BEGIN");
    await silent.query(WRITE_LOCK);

    await library.addStory({ title: "Written past the cut-off writer", description: "Its lock was let go." });
    assert.deepEqual((await library.projectTree()).stories.map((story) => story.title), ["Written past the cut-off writer"]);
  } finally {
    silent?.release(true);
    await cutOff.end().catch(() => {});
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
  }
});
