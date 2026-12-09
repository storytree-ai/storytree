import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "../../index.js";
import { withLibrary, withTestClient } from "../../testing/pg.js";
import { healthId } from "./index.js";

const HOUR = 60 * 60 * 1000;
const BULK_RUNS = 60;

interface Row {
  seq: string;
  record_id: string;
  type: string;
  action: string;
  at: Date;
  note: string | null;
}

interface Contracts {
  pruned: string;
  kept: string;
  bulk: string;
}

const database = (library: Library): string => `storytree_${library.name}`;

async function rows(library: Library): Promise<Row[]> {
  return withTestClient(async (client) => (await client.query<Row>(
    "SELECT seq, record_id, type, action, at, record->'fields'->>'note' AS note FROM record_event ORDER BY seq",
  )).rows, database(library));
}

async function repairs(library: Library): Promise<{ operation: string; reason: string }[]> {
  return withTestClient(async (client) => (await client.query<{ operation: string; reason: string }>("SELECT operation, reason FROM history_repair ORDER BY seq")).rows, database(library));
}

const notesOf = (all: readonly Row[], contract: string): (string | null)[] =>
  all.filter((row) => row.type === "health" && row.record_id.startsWith(`health_${contract}_`)).map((row) => row.note);

type VerifiedOptions = NonNullable<Parameters<Library["recordVerified"]>[2]>;

async function legacy(library: Library, id: string, note: string, write: () => Promise<unknown>): Promise<void> {
  const count = async (): Promise<number> => withTestClient(async (client) => Number((await client.query<{ n: string }>("SELECT count(*) AS n FROM record_event WHERE record_id = $1", [id])).rows[0]!.n), database(library));
  const before = await count();
  await write();
  if (before === 0 || (await count()) > before) return;
  await withTestClient((client) => client.query(
    `INSERT INTO record_event (record_id, type, action, record, at)
     SELECT record_id, type, 'updated', jsonb_set(record, '{fields,note}', to_jsonb($2::text)), now()
       FROM record_event WHERE record_id = $1 ORDER BY seq DESC LIMIT 1`,
    [id, note],
  ), database(library));
}

const verify = (library: Library, contract: string, state: "passing" | "failing", options: VerifiedOptions & { note: string }): Promise<void> =>
  legacy(library, healthId(contract, "verified"), options.note, () => library.recordVerified(contract, state, options));

const report = (library: Library, contract: string, state: "failing", options: { note: string }): Promise<void> =>
  legacy(library, healthId(contract, "reported"), options.note, () => library.reportHealth(contract, state, options));

async function sequence(library: Library, contract: string): Promise<void> {
  await verify(library, contract, "failing", { note: "run 1", source: "local" });
  await verify(library, contract, "failing", { note: "run 2", source: "local" });
  await verify(library, contract, "failing", { note: "run 3", source: "local" });
  await verify(library, contract, "passing", { note: "run 4", source: "local" });
  await verify(library, contract, "failing", { note: "run 5", source: "local" });
  await verify(library, contract, "failing", { note: "run 6", source: "local" });
  await verify(library, contract, "failing", { note: "run 7", source: "ci" });
  await verify(library, contract, "failing", { note: "run 8", source: "ci", tests: ["a"] });
  await verify(library, contract, "failing", { note: "run 9", source: "ci", tests: ["a"] });
  await report(library, contract, "failing", { note: "report 1" });
  await report(library, contract, "failing", { note: "report 2" });
}

const KEPT_NOTES = ["run 1", "run 4", "run 5", "run 7", "run 7", "run 8", "report 1"];
const PRUNED_ROWS = 5 + (BULK_RUNS - 1);

async function fixture(library: Library): Promise<Contracts> {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  const pruned = await library.addContract({ title: "1.1 · Rejects a bad email", capability: capability.id });
  const kept = await library.addContract({ title: "1.2 · Accepts a plus address", capability: capability.id });
  const bulk = await library.addContract({ title: "1.3 · Trims the email", capability: capability.id });
  await sequence(library, pruned.id);
  await sequence(library, kept.id);
  for (let run = 1; run <= BULK_RUNS; run++) await verify(library, bulk.id, "failing", { note: `bulk ${run}`, source: "local" });
  return { pruned: pruned.id, kept: kept.id, bulk: bulk.id };
}

test("5.41 · a dry run counts the repeated health rows older than 24 hours, leaving out the kept contracts', and deletes nothing and logs no repair", async () => {
  await withLibrary(async (library) => {
    const { kept } = await fixture(library);
    const before = await rows(library);
    const later = new Date(Date.now() + 48 * HOUR);

    const dry = await library.pruneHealthRepeats({ keep: [kept], apply: false, now: later });

    assert.equal(dry.rows, PRUNED_ROWS, "four repeats and one reported repeat in the first contract, the bulk contract's runs after its first");
    assert.ok(dry.bytes > 0, `${dry.bytes} bytes`);
    assert.deepEqual(await rows(library), before, "no row was deleted");
    assert.deepEqual(await repairs(library), [], "no repair was logged");
  });
});

test("5.41 · an applied run deletes exactly the rows the dry run counted and reports the same rows and bytes, leaving every created row, changed row, kept contract row and non-health row, and logs its repair", async () => {
  await withLibrary(async (library) => {
    const { pruned, kept, bulk } = await fixture(library);
    const before = await rows(library);
    const keptHistory = await library.healthHistory(kept);
    const later = new Date(Date.now() + 48 * HOUR);

    const dry = await library.pruneHealthRepeats({ keep: [kept], apply: false, now: later });
    const applied = await library.pruneHealthRepeats({ keep: [kept], apply: true, now: later });

    assert.deepEqual(applied, dry, "the applied run reports what the dry run counted");
    const after = await rows(library);
    assert.equal(after.length, before.length - PRUNED_ROWS);
    assert.deepEqual(notesOf(after, pruned), KEPT_NOTES, "the first run, each run whose state, source or tests changed (a first CI run also creates the ci column), and the first report");
    assert.deepEqual(notesOf(after, bulk), ["bulk 1"], "the bulk contract keeps its created row");
    assert.deepEqual(notesOf(after, kept), notesOf(before, kept), "a kept contract's rows stay");
    assert.deepEqual(await library.healthHistory(kept), keptHistory, "and so does its history");
    assert.deepEqual(after.filter((row) => row.type !== "health"), before.filter((row) => row.type !== "health"), "rows of other record types stay");
    assert.deepEqual(after.filter((row) => row.action === "created").map((row) => row.seq), before.filter((row) => row.action === "created").map((row) => row.seq), "every created row stays");

    const log = await repairs(library);
    assert.ok(log.length >= 1, "the repair is logged");
    for (const entry of log) {
      assert.equal(entry.operation, "DELETE");
      assert.notEqual(entry.reason.trim(), "", "with its reason");
    }
    assert.deepEqual(await library.pruneHealthRepeats({ keep: [kept], apply: true, now: later }), { rows: 0, bytes: 0 }, "nothing is left to prune");
  });
});

test("5.41 · a repeat is pruned only when it is older than 24 hours before now: an applied run at the time of writing, or 23 hours on, deletes nothing, and one 25 hours on counts them all", async () => {
  await withLibrary(async (library) => {
    const { kept } = await fixture(library);
    const before = await rows(library);

    assert.deepEqual(await library.pruneHealthRepeats({ keep: [kept], apply: true }), { rows: 0, bytes: 0 }, "now defaults to the time of the run");
    assert.deepEqual(await library.pruneHealthRepeats({ keep: [kept], apply: true, now: new Date(Date.now() + 23 * HOUR) }), { rows: 0, bytes: 0 });
    assert.deepEqual(await rows(library), before, "every row stays");
    assert.equal((await library.pruneHealthRepeats({ keep: [kept], apply: false, now: new Date(Date.now() + 25 * HOUR) })).rows, PRUNED_ROWS);
  });
});

test("5.41 · with now left out, a repeat written 49 hours ago is pruned and a repeat written two hours ago, and a changed row, stay", async () => {
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "Email form", story: story.id });
    const contract = await library.addContract({ title: "1.1 · Rejects a bad email", capability: capability.id });
    const id = healthId(contract.id, "verified");
    const write = async (hoursAgo: number, action: string, state: string, note: string): Promise<void> => {
      const fields = { node: contract.id, column: "verified", state, note, source: "local" };
      await withTestClient((client) => client.query(
        `INSERT INTO record_event (record_id, type, action, record, at) VALUES ($1, 'health', $2, $3::jsonb, now() - $4 * interval '1 hour')`,
        [id, action, JSON.stringify({ id, type: "health", fields, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }), hoursAgo],
      ), database(library));
    };
    await write(50, "created", "failing", "first");
    await write(49, "updated", "failing", "old repeat");
    await write(2, "updated", "failing", "recent repeat");
    await write(1, "updated", "passing", "changed");

    const dry = await library.pruneHealthRepeats({ keep: [], apply: false });
    assert.equal(dry.rows, 1);
    const applied = await library.pruneHealthRepeats({ keep: [], apply: true });
    assert.deepEqual(applied, dry);

    assert.deepEqual(notesOf(await rows(library), contract.id), ["first", "recent repeat", "changed"]);
  });
});
