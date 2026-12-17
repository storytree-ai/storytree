import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import type { Client } from "pg";

import { createReader, databaseOf, withStorytree } from "../../testing/project-libraries.js";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl as as, testServerUrl, uniqueProjectName, withTestClient, withTestClientAs } from "../../testing/pg.js";
import { ConnectionError, connect, type Storytree } from "../index.js";
import { SCHEMA_VERSIONS } from "./record-schemas.js";
import { PROJECT_SCHEMA } from "./schema.js";

test("1.10 opening a project whose tables are current runs no table setup, so it needs no owner's rights", async () => {
  const name = uniqueProjectName();
  const reader = `${name}-reader`;
  let opened: Storytree | undefined;
  try {
    await withStorytree([databaseOf(name)], async (storytree) => {
      const owner = await storytree.openProject(name);
      const saved = await owner.transactions.save({ id: "kept", type: "decision", fields: { title: "Kept", text: "Read by anyone let in." } });
      await createReader(reader, databaseOf(name));

      opened = await connect({ url: as(reader) });
      const project = await opened.openProject(name);
      assert.deepEqual(await project.transactions.get("kept"), saved);
    });
  } finally {
    await opened?.close();
    await dropTestRoles([reader]);
  }
});

test("1.11 an account that may not change a project's tables opens it set up, behind, with one warning and no table change; one never set up is refused saying so", async (t) => {
  const name = uniqueProjectName();
  const reader = `${name}-reader`;
  const owner = `${name}-owner`;
  let opened: Storytree | undefined;
  let ownerConnection: Storytree | undefined;
  const tables = async (): Promise<string[]> =>
    withTestClient(
      async (client) => (await client.query<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((row) => row.name),
      databaseOf(name),
    );
  try {
    await createTestRole(owner, { createdb: true });
    ownerConnection = await connect({ url: as(owner) });
    const storytree = ownerConnection;
    await storytree.openProject(name);
    await createReader(reader, databaseOf(name));
    await withTestClient((client) => client.query(`GRANT INSERT, UPDATE ON library_meta, record, record_event TO "${reader}"; GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO "${reader}"`), databaseOf(name));
    await withTestClient((client) => client.query("DROP TABLE embedding"), databaseOf(name));
    await withTestClient((client) => client.query("DELETE FROM library_meta WHERE key <> 'project'"), databaseOf(name));
    const behind = await tables();

    const warn = t.mock.method(console, "warn", () => undefined);
    opened = await connect({ url: as(reader) });
    const project = await opened.openProject(name);
    await project.close();
    const again = await opened.openProject(name);
    const saved = await again.transactions.save({ id: "kept", type: "decision", fields: { title: "Kept", text: "Written by an account let write." } });
    assert.deepEqual(await again.transactions.get("kept"), saved);
    const warnings = warn.mock.calls.map((call) => String(call.arguments[0])).filter((text) => text.includes(name));
    warn.mock.restore();
    assert.equal(warnings.length, 1, `one warning over two opens, not ${JSON.stringify(warnings)}`);
    assert.ok(warnings[0]!.includes(reader), "it names the account");
    assert.deepEqual(await tables(), behind, "no table was made or changed");
    await opened.close();
    opened = undefined;

    await withTestClient((client) => client.query("DROP TABLE library_meta, record_event, record, feedback_screenshot, media, history_repair, health_run, function_description CASCADE"), databaseOf(name));
    opened = await connect({ url: as(reader) });
    await assert.rejects(opened.openProject(name), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, `a ConnectionError, not ${String(error)}`);
      assert.equal(error.problem, "project-owner");
      assert.match(error.message, new RegExp(`"${name}".*set up or upgraded.*owner`, "s"));
      assert.ok(error.message.includes(reader), "it names the account that was refused");
      return true;
    });
    assert.deepEqual(await tables(), [], "no table was made");

    assert.equal((await storytree.openProject(name)).name, name);
    assert.ok((await tables()).includes("embedding"), "its owner sets the tables up");
  } finally {
    await opened?.close();
    await ownerConnection?.close();
    await dropTestDatabases([databaseOf(name)]);
    await dropTestRoles([reader, owner]);
  }
});

test("1.28 · a change to the history goes only through the logged repair switch, for the owner too, and the owner's ordinary writes pass under the row-level security the project forces", async () => {
  const name = uniqueProjectName();
  const owner = `${name}-owner`;
  const database = databaseOf(name);
  const asOwner = <T>(fn: (client: Client) => Promise<T>) => withTestClientAs(owner, fn, database);
  let opened: Storytree | undefined;
  try {
    await createTestRole(owner, { createdb: true });
    opened = await connect({ url: as(owner) });
    const project = await opened.openProject(name);
    await project.transactions.save({ id: "kept", type: "decision", fields: { title: "Kept", text: "Before row security." } });
    const forced = await withTestClient(async (client) => (await client.query<{ relname: string; relforcerowsecurity: boolean }>(
      "SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('record', 'record_event') AND relkind = 'r' ORDER BY relname",
    )).rows.map((row) => [row.relname, row.relforcerowsecurity]), database);
    assert.deepEqual(forced, [["record", true], ["record_event", true]], "the opened project forces row-level security on its owner");
    await withTestClient((client) => client.query(
      "ALTER TABLE record ENABLE ROW LEVEL SECURITY; ALTER TABLE record_event ENABLE ROW LEVEL SECURITY",
    ), database);

    await project.transactions.save({ id: "later", type: "decision", fields: { title: "Later", text: "After." } });
    await project.transactions.edit({ id: "kept", fields: { text: "Edited under forced row security." } });
    await project.transactions.retire({ id: "later", reason: "done with it" });
    assert.deepEqual((await project.transactions.list("decision")).map((record) => [record.id, record.fields.text]), [["kept", "Edited under forced row security."]]);
    assert.equal((await project.transactions.history()).length, 4, "the owner reads and adds history");

    const entries = () => withTestClient(async (client) => (await client.query<{ actor: string | null }>("SELECT actor FROM record_event ORDER BY seq")).rows.map((row) => row.actor), database);
    const before = await entries();
    for (const change of ["UPDATE record_event SET actor = 'rewritten'", "DELETE FROM record_event", "TRUNCATE record_event"]) {
      await assert.rejects(asOwner((client) => client.query(change)), /append-only/, `the owner: ${change}`);
      await assert.rejects(withTestClient((client) => client.query(change), database), /append-only/, `a superuser: ${change}`);
    }
    assert.deepEqual(await entries(), before, "nothing in the history changed");

    await assert.rejects(asOwner((client) => client.query("SELECT record_event_repair('')")), /reason/, "the switch needs a reason");
    const repaired = await asOwner(async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT record_event_repair('contract 13.5: a number the import got wrong')");
      const { rowCount } = await client.query("UPDATE record_event SET actor = 'repaired' WHERE record_id = 'kept' AND action = 'created'");
      await client.query("COMMIT");
      return rowCount;
    });
    assert.equal(repaired, 1, "through the switch, the owner's repair reaches the entry");
    await assert.rejects(asOwner((client) => client.query("DELETE FROM record_event")), /append-only/, "the switch lasted only for its transaction");

    const log = await withTestClient(async (client) => (await client.query<{ operation: string; reason: string; recorded_by: string; recorded_at: Date; now: Date }>(
      "SELECT operation, reason, recorded_by, recorded_at, now() AS now FROM history_repair ORDER BY seq",
    )).rows, database);
    assert.deepEqual(log.map((row) => [row.operation, row.reason, row.recorded_by]), [["UPDATE", "contract 13.5: a number the import got wrong", owner]], "the use is recorded");
    assert.ok(Math.abs(log[0]!.recorded_at.getTime() - log[0]!.now.getTime()) < 60_000, `with the server's time, not ${String(log[0]!.recorded_at)}`);
    await assert.rejects(asOwner((client) => client.query("DELETE FROM history_repair")), /append-only/, "and its record stays");
  } finally {
    await opened?.close();
    await dropTestDatabases([database]);
    await dropTestRoles([owner]);
  }
});

test("1.29 · a shared library gets schema statements only from merged code: a branch-only statement is not applied there, and is applied to a throwaway library", async (t) => {
  const name = uniqueProjectName();
  const database = databaseOf(name);
  const unmerged = { sharedLibrary: true, schemaMerged: () => ({ merged: false as const, why: "schema.ts's last change is a test branch's" }) };
  const standing = () => withTestClient(async (client) => {
    const version = (await client.query<{ value: string }>("SELECT value FROM library_meta WHERE key = 'schema'")).rows[0]?.value;
    const forced = (await client.query<{ forced: boolean }>("SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = 'record_event'::regclass")).rows[0]?.forced;
    return { version, forced };
  }, database);
  const full = String(PROJECT_SCHEMA.length);
  let shared: Storytree | undefined;
  try {
    shared = await connect({ url: testServerUrl() }, unmerged);
    await assert.rejects(shared.openProject(name), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, `a ConnectionError, not ${String(error)}`);
      assert.match(error.message, /not merged.*test branch's/s);
      return true;
    });
    assert.equal(await withTestClient(async (client) => (await client.query("SELECT to_regclass('public.library_meta') AS t")).rows[0]?.t, database), null, "no table was made");
    await shared.close();
    shared = undefined;

    await withStorytree([database], async (storytree) => {
      await (await storytree.openProject(name)).close();
      await withTestClient((client) => client.query(`UPDATE library_meta SET value = '${PROJECT_SCHEMA.length - 1}' WHERE key = 'schema'; ALTER TABLE record_event NO FORCE ROW LEVEL SECURITY`), database);

      const warn = t.mock.method(console, "warn", () => undefined);
      shared = await connect({ url: testServerUrl() }, unmerged);
      await (await shared.openProject(name)).close();
      await (await shared.openProject(name)).close();
      const warnings = warn.mock.calls.map((call) => String(call.arguments[0])).filter((text) => text.includes(name));
      warn.mock.restore();
      assert.deepEqual(await standing(), { version: String(PROJECT_SCHEMA.length - 1), forced: false }, "the shared library is left as it stood");
      assert.equal(warnings.length, 1, `one warning over two opens, not ${JSON.stringify(warnings)}`);
      assert.match(warnings[0]!, /not merged.*test branch's/s, "saying why");
      await shared.close();
      shared = undefined;

      shared = await connect({ url: testServerUrl() }, { sharedLibrary: true, schemaMerged: () => ({ merged: true }) });
      await (await shared.openProject(name)).close();
      assert.deepEqual(await standing(), { version: full, forced: true }, "merged code brings the shared library up to date");
      await shared.close();
      shared = undefined;

      await withTestClient((client) => client.query(`UPDATE library_meta SET value = '${PROJECT_SCHEMA.length - 1}' WHERE key = 'schema'; ALTER TABLE record_event NO FORCE ROW LEVEL SECURITY`), database);
      const throwaway = await connect({ url: testServerUrl() }, { schemaMerged: unmerged.schemaMerged });
      await (await throwaway.openProject(name)).close();
      await throwaway.close();
      assert.deepEqual(await standing(), { version: full, forced: true }, "a throwaway library takes the branch's schema");
    });
  } finally {
    await shared?.close();
    await dropTestDatabases([database]);
  }
});

const CODE_DECISION = SCHEMA_VERSIONS.decision;
const mergedSeams = { sharedLibrary: true, schemaMerged: () => ({ merged: true as const }) };
const unmergedSeams = { sharedLibrary: true, schemaMerged: () => ({ merged: false as const, why: "a record-version file is a test branch's" }) };
const decisionFields = (text: string) => ({ title: "A decision", text });

async function recordVersionsOf(database: string): Promise<string | undefined> {
  return withTestClient(async (client) => (await client.query<{ value: string }>("SELECT value FROM library_meta WHERE key = 'record-versions'")).rows[0]?.value, database);
}

function parsedVersions(row: string | undefined): Record<string, number> {
  assert.notEqual(row, undefined, "record-versions is published in library_meta");
  return JSON.parse(row!) as Record<string, number>;
}

function codeVersions(published: Record<string, number>): Record<string, number | undefined> {
  return Object.fromEntries(Object.keys(SCHEMA_VERSIONS).map((kind) => [kind, published[kind]]));
}

async function withRaisedKind(body: (name: string, database: string, opened: Storytree[]) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const database = databaseOf(name);
  const opened: Storytree[] = [];
  assert.ok(CODE_DECISION !== undefined && CODE_DECISION > 1, "the decision kind has been raised above 1, so a write at its version can sit above a lowered published one");
  try {
    await withStorytree([database], async (storytree) => {
      await (await storytree.openProject(name)).close();
      await body(name, database, opened);
    });
  } finally {
    await Promise.all(opened.map((storytree) => storytree.close()));
  }
}

async function openAs(opened: Storytree[], name: string, seams: { readonly sharedLibrary?: boolean; readonly schemaMerged: () => { readonly merged: true } | { readonly merged: false; readonly why: string } }, url = testServerUrl()) {
  const storytree = await connect({ url }, seams);
  opened.push(storytree);
  return storytree.openProject(name);
}

test("1.52 · merged code on a shared library publishes its record versions just before its first write of any kind, never lowers one, and a merged open alone publishes nothing", async () => {
  await withRaisedKind(async (name, database, opened) => {
    const owner = await openAs(opened, name, { schemaMerged: () => ({ merged: true }) });
    await owner.transactions.save({ id: "seed", type: "decision", version: CODE_DECISION!, fields: decisionFields("Seed.") });
    await owner.transactions.save({ id: "gone", type: "decision", version: CODE_DECISION!, fields: decisionFields("Gone.") });
    await owner.transactions.save({ id: "made-by-w", type: "decision", version: CODE_DECISION!, actor: "w", fields: decisionFields("W's.") });
    await owner.transactions.edit({ id: "seed", fields: { text: "Seed, edited." } });
    assert.equal(await recordVersionsOf(database), undefined, "a throwaway library publishes nothing");

    const writes: [string, (project: Awaited<ReturnType<typeof openAs>>) => Promise<unknown>][] = [
      ["save", (project) => project.transactions.save({ id: "saved", type: "decision", version: CODE_DECISION!, fields: decisionFields("Saved.") })],
      ["saveAll", (project) => project.transactions.saveAll([{ id: "saved-all", type: "decision", version: CODE_DECISION!, fields: decisionFields("Saved all.") }])],
      ["edit", (project) => project.transactions.edit({ id: "seed", fields: { text: "Edited." } })],
      ["revert", async (project) => {
        const seqs = (await project.transactions.history({ id: "seed" })).map((entry) => entry.seq);
        return project.transactions.revert({ id: "seed", to: seqs[0]!, read: seqs[seqs.length - 1]! });
      }],
      ["retire", (project) => project.transactions.retire({ id: "gone", reason: "no longer" })],
      ["revertWrites", (project) => project.transactions.revertWrites({ of: "w" })],
    ];
    for (const [write, act] of writes) {
      await withTestClient((client) => client.query("DELETE FROM library_meta WHERE key = 'record-versions'"), database);
      const project = await openAs(opened, name, mergedSeams);
      assert.equal(await recordVersionsOf(database), undefined, `a merged open alone publishes nothing, before the ${write}`);
      await act(project);
      assert.deepEqual(codeVersions(parsedVersions(await recordVersionsOf(database))), { ...SCHEMA_VERSIONS }, `the ${write} publishes every kind's version`);
      await project.close();
    }

    const before = parsedVersions(await recordVersionsOf(database));
    await withTestClient((client) => client.query("UPDATE library_meta SET value = $1 WHERE key = 'record-versions'", [JSON.stringify({ ...before, decision: CODE_DECISION! + 40, ghost: 7 })]), database);
    const project = await openAs(opened, name, mergedSeams);
    await project.transactions.save({ id: "again", type: "decision", version: CODE_DECISION!, fields: decisionFields("Again.") });
    const kept = parsedVersions(await recordVersionsOf(database));
    assert.deepEqual({ decision: kept.decision, ghost: kept.ghost }, { decision: CODE_DECISION! + 40, ghost: 7 }, "a merged write never lowers a published version");
    assert.deepEqual(codeVersions({ ...kept, decision: CODE_DECISION! }), { ...SCHEMA_VERSIONS }, "and the other kinds stay at the code's versions");
  });
});

test("1.52 · unmerged code on a shared library is refused a write above a kind's published version, with the record's id, both versions and the way out, and nothing stored or published", async () => {
  await withRaisedKind(async (name, database, opened) => {
    const code = CODE_DECISION!;
    const published = { ...SCHEMA_VERSIONS, decision: code - 1 };
    const publish = () => withTestClient((client) => client.query("INSERT INTO library_meta (key, value) VALUES ('record-versions', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [JSON.stringify(published)]), database);
    await publish();
    const standing = await recordVersionsOf(database);
    const branch = await openAs(opened, name, unmergedSeams);
    const refused = (action: Promise<unknown>, id: string) => assert.rejects(action, (error: unknown) => {
      const message = String((error as Error).message);
      assert.match(message, new RegExp(id), "naming the record");
      assert.match(message, new RegExp(`\\b${code}\\b`), "naming the record's version");
      assert.match(message, new RegExp(`\\b${code - 1}\\b`), "naming the published version");
      assert.match(message, /origin\/main/, "and the way out");
      assert.match(message, /throwaway library/, "and the other way out");
      return true;
    });

    const old = await branch.transactions.save({ id: "old", type: "decision", version: code - 1, fields: decisionFields("As it was.") });
    await refused(branch.transactions.save({ id: "raised", type: "decision", version: code, fields: decisionFields("Raised.") }), "raised");
    assert.equal(await branch.transactions.get("raised"), null, "the refused save stored nothing");

    await assert.rejects(branch.transactions.save({ id: "checked", type: "decision", version: code - 1, fields: decisionFields("Checked."), validate: () => { throw new Error("the caller's own validator said no"); } }), /the caller's own validator said no/);
    assert.equal(await branch.transactions.get("checked"), null, "the caller's validate still runs under the fence");

    await refused(branch.transactions.saveAll([
      { id: "fits", type: "decision", version: code - 1, fields: decisionFields("Fits.") },
      { id: "raised-all", type: "decision", version: code, fields: decisionFields("Raised all.") },
    ]), "raised-all");
    assert.deepEqual([await branch.transactions.get("fits"), await branch.transactions.get("raised-all")], [null, null], "the refused saveAll stored nothing");

    const raise = (current: { version: number }) => ({ ...current, version: code }) as never;
    await refused(branch.transactions.edit({ id: "old", fields: { text: "Edited." }, upgrade: raise }), "old");
    assert.deepEqual(await branch.transactions.get("old"), old, "the refused edit left the stored record as it was");

    await branch.transactions.edit({ id: "old", fields: { text: "Edited." }, actor: "second" });
    const [created, edited] = (await branch.transactions.history({ id: "old" })).map((entry) => entry.seq);
    const stored = await branch.transactions.get("old");
    await refused(branch.transactions.revert({ id: "old", to: created!, read: edited!, upgrade: raise }), "old");
    await refused(branch.transactions.revertWrites({ of: "second", upgrade: raise }), "old");
    assert.deepEqual(await branch.transactions.get("old"), stored, "the refused reverts left the stored record as it was");
    assert.equal(await recordVersionsOf(database), standing, "unmerged code leaves the published versions as they were, though it wrote");

    await withTestClient((client) => client.query("DELETE FROM library_meta WHERE key = 'record-versions'"), database);
    const unpublished = await openAs(opened, name, unmergedSeams);
    await unpublished.transactions.save({ id: "unpublished", type: "decision", version: code, fields: decisionFields("Nothing published to exceed.") });
    assert.equal(await recordVersionsOf(database), undefined, "unmerged code publishes nothing, even when it writes");
  });
});

test("1.52 · a throwaway library takes a write above a kind's published version and publishes nothing", async () => {
  await withRaisedKind(async (name, database, opened) => {
    const code = CODE_DECISION!;
    const standing = JSON.stringify({ ...SCHEMA_VERSIONS, decision: code - 1 });
    await withTestClient((client) => client.query("INSERT INTO library_meta (key, value) VALUES ('record-versions', $1)", [standing]), database);
    const throwaway = await openAs(opened, name, { schemaMerged: unmergedSeams.schemaMerged });
    const taken = await throwaway.transactions.save({ id: "raised", type: "decision", version: code, fields: decisionFields("Raised.") });
    assert.equal(taken.version, code, "a throwaway library takes the write");
    assert.deepEqual(await throwaway.transactions.get("raised"), taken);
    assert.equal(await recordVersionsOf(database), standing, "and publishes nothing");
  });
});

test("1.52 · merged code opened as an account that may write records but only read library_meta writes its record and publishes nothing", async () => {
  const writer = `${uniqueProjectName()}-writer`;
  try {
    await withRaisedKind(async (name, database, opened) => {
      await createReader(writer, database);
      await withTestClient((client) => client.query(`GRANT INSERT, UPDATE ON record, record_event TO "${writer}"; GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO "${writer}"`), database);
      const standing = JSON.stringify({ ...SCHEMA_VERSIONS, decision: CODE_DECISION! - 1 });
      await withTestClient((client) => client.query("INSERT INTO library_meta (key, value) VALUES ('record-versions', $1)", [standing]), database);
      const project = await openAs(opened, name, mergedSeams, as(writer));
      const saved = await project.transactions.save({ id: "by-writer", type: "decision", version: CODE_DECISION!, fields: decisionFields("Written by an account that cannot publish.") });
      assert.deepEqual(await project.transactions.get("by-writer"), saved, "the record is written");
      assert.equal(await recordVersionsOf(database), standing, "and nothing is published");
    });
  } finally {
    await dropTestRoles([writer]);
  }
});

test("1.52 · when settling a shared library's record versions fails, that write fails and the next write through the same open project settles again", async () => {
  const writer = `${uniqueProjectName()}-writer`;
  try {
    await withRaisedKind(async (name, database, opened) => {
      await createReader(writer, database);
      await withTestClient((client) => client.query(`GRANT INSERT, UPDATE ON record, record_event TO "${writer}"; GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO "${writer}"`), database);
      const project = await openAs(opened, name, mergedSeams, as(writer));
      const stored = (id: string) => withTestClient(async (client) => (await client.query("SELECT 1 FROM record WHERE id = $1", [id])).rowCount, database);

      await withTestClient((client) => client.query(`REVOKE SELECT ON library_meta FROM "${writer}"`), database);
      await assert.rejects(project.transactions.save({ id: "first", type: "decision", version: CODE_DECISION!, fields: decisionFields("Refused while it cannot read.") }), /permission denied/);
      assert.equal(await stored("first"), 0, "the failed write stored nothing");

      await withTestClient((client) => client.query(`GRANT SELECT ON library_meta TO "${writer}"`), database);
      const second = await project.transactions.save({ id: "second", type: "decision", version: CODE_DECISION!, fields: decisionFields("Written once it can.") });
      assert.deepEqual(await project.transactions.get("second"), second, "the next write through the same project settles again and is stored");
    });
  } finally {
    await dropTestRoles([writer]);
  }
});

test("1.29 · a shared library gets an own database's table statements only from merged code: a branch-only statement is not applied there, and is applied to a throwaway one", async (t) => {
  const own = `storytree-own-${uniqueProjectName()}`;
  const fresh = `storytree-own-${uniqueProjectName()}`;
  const declaredIn = "/checkout/packages/caller/src/tables.ts";
  const merged = { "/checkout/packages/caller/src/tables.ts": true };
  const asked: string[] = [];
  const probe = (file: string) => {
    asked.push(file);
    return file in merged && merged[file as keyof typeof merged] ? { merged: true as const } : { merged: false as const, why: `${path.basename(file)}'s last change is a test branch's` };
  };
  const first = "CREATE TABLE IF NOT EXISTS entries (id serial PRIMARY KEY)";
  const branch = "CREATE TABLE IF NOT EXISTS branch_only (id serial PRIMARY KEY)";
  const has = (database: string, table: string) => withTestClient(async (client) => (await client.query("SELECT to_regclass($1) AS t", [table])).rows[0]?.t !== null, database);
  const opened: Storytree[] = [];
  const open = async (seams: Parameters<typeof connect>[1]) => {
    const storytree = await connect({ url: testServerUrl() }, seams);
    opened.push(storytree);
    return storytree;
  };
  try {
    await (await open({ sharedLibrary: true, schemaMerged: probe })).ownDatabase(own, { tables: [first], declaredIn: [declaredIn, undefined] });
    assert.deepEqual(asked, [declaredIn], "the probe reads the file that declares the tables, and a bundled one with no URL reads as released");
    assert.equal(await has(own, "entries"), true);

    const warn = t.mock.method(console, "warn", () => undefined);
    const branchFile = path.resolve("/checkout/packages/caller/src/branch-tables.ts");
    const shared = await open({ sharedLibrary: true, schemaMerged: probe });
    const pool = await shared.ownDatabase(own, { tables: [first, branch], declaredIn: [declaredIn, pathToFileURL(branchFile).href] });
    await pool.query("INSERT INTO entries DEFAULT VALUES");
    await (await open({ sharedLibrary: true, schemaMerged: probe })).ownDatabase(own, { tables: [first, branch], declaredIn: [branchFile] });
    const warnings = warn.mock.calls.map((call) => String(call.arguments[0])).filter((text) => text.includes(own));
    warn.mock.restore();
    assert.equal(await has(own, "branch_only"), false, "the branch's statement is not applied to the shared library");
    assert.equal(warnings.length, 1, `one warning over two connections, not ${JSON.stringify(warnings)}`);
    assert.match(warnings[0]!, /not merged.*branch-tables\.ts's last change is a test branch's/s, "saying why");

    const quiet = t.mock.method(console, "warn", () => undefined);
    await (await open({ sharedLibrary: true, schemaMerged: probe })).ownDatabase(own, { tables: [first, branch] });
    quiet.mock.restore();
    assert.equal(await has(own, "branch_only"), false, "statements naming no declaring file are not applied");

    await assert.rejects((await open({ sharedLibrary: true, schemaMerged: probe })).ownDatabase(fresh, { tables: [branch], declaredIn: [branchFile] }), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, `a ConnectionError, not ${String(error)}`);
      assert.match(error.message, /not merged.*test branch's/s);
      return true;
    });
    assert.equal(await has(fresh, "branch_only"), false, "no table was made");

    await (await open({ schemaMerged: probe })).ownDatabase(own, { tables: [first, branch], declaredIn: [branchFile] });
    assert.equal(await has(own, "branch_only"), true, "a throwaway library takes the branch's tables");
  } finally {
    await Promise.all(opened.map((storytree) => storytree.close()));
    await dropTestDatabases([own, fresh]);
  }
});

test("1.22 each history entry carries the server's own time and the account that wrote it, whatever the writer sends, and no writer may change or remove an entry", async () => {
  const name = uniqueProjectName();
  const writer = `${name}-writer`;
  const database = databaseOf(name);
  const history = (where: string) =>
    withTestClient(async (client) => (await client.query<{ actor: string | null; at: Date; recorded_by: string | null; recorded_at: Date | null; now: Date }>(
      `SELECT actor, at, recorded_by, recorded_at, now() AS now FROM record_event WHERE ${where} ORDER BY seq`,
    )).rows, database);
  try {
    await withStorytree([database], async (storytree) => {
      const project = await storytree.openProject(name);
      await withTestClient((client) => client.query(
        `DROP TRIGGER record_event_recorded ON record_event; DROP TRIGGER record_event_append_only ON record_event;
         ALTER TABLE record_event DROP COLUMN recorded_at, DROP COLUMN recorded_by; DELETE FROM library_meta WHERE key = 'schema';
         INSERT INTO record_event (record_id, type, action, record) VALUES ('older', 'decision', 'created', '{}')`,
      ), database);
      await project.close();
      await storytree.openProject(name);
      assert.deepEqual((await history("record_id = 'older'")).map((row) => [row.recorded_by, row.recorded_at]), [[null, null]]);

      await createReader(writer, database);
      await withTestClient((client) => client.query(`GRANT INSERT, UPDATE, DELETE, TRUNCATE ON record_event TO "${writer}"; GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO "${writer}"`), database);
      await withTestClientAs(writer, (client) => client.query(
        `INSERT INTO record_event (record_id, type, action, record, actor, at, recorded_by, recorded_at)
         VALUES ('sent', 'decision', 'created', '{}', 'someone else', '2000-01-01T00:00:00Z', 'someone else', '2000-01-01T00:00:00Z')`,
      ), database);
      const [sent] = await history("record_id = 'sent'");
      assert.equal(sent!.actor, "someone else", "the writer's own account of who is kept");
      assert.equal(sent!.at.toISOString(), "2000-01-01T00:00:00.000Z", "and of when");
      assert.equal(sent!.recorded_by, writer, "beside the account the server saw");
      assert.ok(sent!.recorded_at !== null && Math.abs(sent!.recorded_at.getTime() - sent!.now.getTime()) < 60_000, `and the server's time, not ${String(sent!.recorded_at)}`);

      for (const change of ["UPDATE record_event SET actor = 'rewritten'", "DELETE FROM record_event", "TRUNCATE record_event"]) {
        await assert.rejects(withTestClientAs(writer, (client) => client.query(change), database), /append-only/, change);
      }
      assert.deepEqual((await history("true")).map((row) => row.actor), [null, "someone else"], "every entry is still there, unchanged");

      await assert.rejects(withTestClient((client) => client.query("DELETE FROM record_event WHERE record_id = 'older'"), database), /append-only/, "nor may the owner");
      assert.deepEqual((await history("true")).map((row) => row.actor), [null, "someone else"], "the owner removed nothing");
    });
  } finally {
    await dropTestRoles([writer]);
  }
});
