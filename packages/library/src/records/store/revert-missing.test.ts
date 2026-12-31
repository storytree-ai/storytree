import assert from "node:assert/strict";
import { test } from "node:test";

import { LIBRARY_SCHEMA } from "../../project/index.js";
import { withStorytree } from "../../testing/library-api.js";
import { uniqueProjectName } from "../../testing/pg.js";
import { MemoryTransactions, SchemaRecords, type HistoryEntry } from "../index.js";

interface Reverting {
  write(title: string): Promise<string>;
  retire(id: string): Promise<void>;
  revert(id: string, to: number, read: number): Promise<unknown>;
  history(): Promise<HistoryEntry[]>;
}

async function assertNamesTheProjectOnlyWithoutHistory(records: Reverting, project: string): Promise<void> {
  const live = await records.write("Visitor can sign up");
  const gone = await records.write("Visitor can leave");
  await records.retire(gone);
  const history = await records.history();
  const seqOf = (id: string): number => history.find(({ recordId }) => recordId === id)!.seq;
  const never = "story_000000000000";

  for (const [id, to] of [[live, seqOf(gone)], [live, 999_999], [gone, seqOf(live)]] as const) {
    await assert.rejects(records.revert(id, to, seqOf(id)), { name: "RangeError", message: `${id} has no history entry ${to}` });
  }
  for (const to of [seqOf(live), 999_999]) {
    await assert.rejects(records.revert(never, to, to), { name: "RangeError", message: `${never} has no history entry ${to} in project "${project}"` });
  }
  assert.deepEqual(await records.history(), history, "a refused revert writes nothing");
}

test("2.35 · [memory] reverting an id that has no history is refused naming the project whose library was searched; an id with history but not that entry, live or retired, is refused without it", async () => {
  const name = uniqueProjectName();
  const records = new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA, name);

  await assertNamesTheProjectOnlyWithoutHistory({
    write: async (title) => (await records.create("story", { title })).id,
    retire: (id) => records.retire(id, "overtaken"),
    revert: (id, to, read) => records.revert(id, to, read),
    history: () => records.history(),
  }, name);
});

test("2.35 · [postgres] reverting an id that has no history is refused naming the project whose library was searched; an id with history but not that entry, live or retired, is refused without it", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);

    await assertNamesTheProjectOnlyWithoutHistory({
      write: async (title) => (await lib.addStory({ title })).id,
      retire: (id) => lib.retire(id, "overtaken"),
      revert: (id, to, read) => lib.revert(id, to, read),
      history: () => lib.history(),
    }, name);
  });
});
