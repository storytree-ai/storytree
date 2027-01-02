import assert from "node:assert/strict";

import { RACERS, warmUp } from "./behaviour-suite-helpers.js";
import type { RecordEnvelope, Transactions } from "./types.js";

function naming(id: string, field: string): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof Error, `the refusal of ${id}'s ${field} is an Error`);
    assert.ok(error.message.includes(id) && error.message.includes(field), `the refusal names ${id} and ${field}: ${error.message}`);
    return true;
  };
}

export async function editRefusesAStaleList(store: Transactions): Promise<void> {
  const saved = await store.save({ id: "held-list", type: "note", fields: { title: "Lists", tags: ["a", "b"], steps: [{ at: 1, by: "x" }] } });
  const history = await store.history();
  const mine = { tags: ["mine"] };

  for (const [why, read] of [
    ["an entry was added since", ["a"]],
    ["an entry was removed since", ["a", "b", "c"]],
    ["the order differs", ["b", "a"]],
    ["it held nothing then", []],
  ] as const) {
    await assert.rejects(store.edit({ id: "held-list", fields: mine, read: { tags: read } }), naming("held-list", "tags"), why);
  }
  await assert.rejects(store.edit({ id: "held-list", fields: { tags: undefined }, read: { tags: ["a"] } }), naming("held-list", "tags"), "a removal of the whole list");
  await assert.rejects(store.edit({ id: "held-list", fields: { steps: [] }, read: { steps: [{ at: 2, by: "x" }] } }), naming("held-list", "steps"), "an entry changed since");
  await assert.rejects(
    store.edit({ id: "held-list", fields: { title: "Renamed", tags: ["mine"], steps: [] }, read: { tags: ["a", "b"], steps: [] } }),
    naming("held-list", "steps"),
    "one stale list refuses the whole edit",
  );
  assert.deepEqual(await store.get("held-list"), saved, "nothing was written");
  assert.deepEqual(await store.history(), history, "no history entry was written");

  const byValue = await store.edit({ id: "held-list", fields: { steps: [{ at: 3 }] }, read: { steps: [{ by: "x", at: 1 }] } });
  assert.deepEqual(byValue?.fields, { title: "Lists", tags: ["a", "b"], steps: [{ at: 3 }] }, "read is compared by value, not by key order or identity");
  const replaced = await store.edit({ id: "held-list", fields: mine, read: { tags: ["a", "b"] } });
  assert.deepEqual(replaced?.fields, { title: "Lists", tags: ["mine"], steps: [{ at: 3 }] });
  const removed = await store.edit({ id: "held-list", fields: { tags: undefined }, read: { tags: ["mine"] } });
  assert.deepEqual(removed?.fields, { title: "Lists", steps: [{ at: 3 }] });

  const absent = { id: "held-list", fields: { tags: ["new"] } };
  await assert.rejects(store.edit({ ...absent, read: { tags: ["mine"] } }), naming("held-list", "tags"), "the list read is gone");
  assert.deepEqual((await store.edit({ ...absent, read: { tags: [] } }))?.fields.tags, ["new"], "an absent list reads as an empty one");
  await store.save({ id: "empty-list", type: "note", fields: { tags: [] } });
  await assert.rejects(store.edit({ id: "empty-list", fields: { tags: ["new"] }, read: { tags: ["gone"] } }), naming("empty-list", "tags"), "the list read has since been emptied");
  assert.deepEqual((await store.edit({ id: "empty-list", fields: { tags: ["new"] }, read: { tags: undefined } }))?.fields.tags, ["new"], "an empty list reads as an absent one");

  await store.save({ id: "in-one-write", type: "note", fields: { tags: ["a"] } });
  await assert.rejects(
    store.inOneWrite(async () => {
      await store.get("in-one-write");
      await store.edit({ id: "in-one-write", fields: { tags: ["z"] }, read: { tags: ["a", "gone"] } });
    }),
    naming("in-one-write", "tags"),
    "a declared read is compared inside a write that read the record too",
  );
  assert.deepEqual((await store.get("in-one-write"))?.fields, { tags: ["a"] });

  await store.save({ id: "upgraded", type: "note", fields: { labels: ["a"] } });
  const upgrade = (record: RecordEnvelope): RecordEnvelope => {
    const { labels, ...rest } = record.fields;
    return labels === undefined ? record : { ...record, fields: { ...rest, tags: (labels as string[]).map((label) => label.toUpperCase()) } };
  };
  await assert.rejects(store.edit({ id: "upgraded", fields: { tags: ["b"] }, upgrade, read: { tags: ["a"] } }), naming("upgraded", "tags"), "the stored list, not yet upgraded, is not what is compared");
  assert.deepEqual((await store.edit({ id: "upgraded", fields: { tags: ["b"] }, upgrade, read: { tags: ["A"] } }))?.fields, { tags: ["b"] });

  const twice = await store.save({ id: "saved-over", type: "note", fields: { title: "First", tags: ["a"], links: ["l1"] } });
  const over = { id: "saved-over", type: "note", fields: { title: "Second", tags: ["b"], links: ["l2"] } };
  await assert.rejects(store.save({ ...over, read: { tags: ["a"], links: ["stale"] } }), naming("saved-over", "links"), "a save is held to every list the record holds");
  await assert.rejects(store.save({ ...over, read: { tags: [], links: ["l1"] } }), naming("saved-over", "tags"));
  await assert.rejects(
    store.saveAll([{ id: "saved-beside", type: "note", fields: {} }, { ...over, read: { tags: ["stale"], links: ["l1"] } }]),
    naming("saved-over", "tags"),
    "saveAll is held to it too",
  );
  assert.equal(await store.get("saved-beside"), null, "nothing of a refused saveAll is written");
  assert.deepEqual(await store.get("saved-over"), twice);
  assert.deepEqual((await store.save({ ...over, read: { tags: ["a"], links: ["l1"] } })).fields, over.fields);
  assert.deepEqual((await store.save({ id: "saved-over", type: "note", fields: { title: "Third" }, read: { tags: ["b"], links: ["l2"] } })).fields, { title: "Third" }, "a save that drops the lists it read");

  await store.save({ id: "raced-list", type: "note", fields: { tags: ["first"] } });
  await warmUp(store);
  const racers = await Promise.allSettled(
    Array.from({ length: RACERS }, (_, n) => store.edit({ id: "raced-list", fields: { tags: ["first", `from${n}`] }, read: { tags: ["first"] } })),
  );
  const won = racers.flatMap((racer) => (racer.status === "fulfilled" ? [racer.value!.fields.tags] : []));
  assert.equal(won.length, 1, "of edits made at once from one reading, one lands and the rest are refused");
  for (const racer of racers) if (racer.status === "rejected") naming("raced-list", "tags")(racer.reason);
  assert.deepEqual((await store.get("raced-list"))?.fields.tags, won[0]);
}

export async function editRefusesAnUndeclaredList(store: Transactions): Promise<void> {
  const held = await store.save({ id: "undeclared", type: "note", fields: { title: "Lists", tags: ["a"], steps: [{ at: 1 }] } });
  await store.save({ id: "other", type: "note", fields: { title: "Other" } });
  await store.save({ id: "a-task", type: "task", fields: {} });
  const history = await store.history();
  const edit = { id: "undeclared", fields: { tags: ["a", "b"] } };
  const refused = async (write: Promise<unknown>, why: string): Promise<void> => {
    await assert.rejects(write, naming("undeclared", "tags"), why);
    assert.deepEqual(await store.get("undeclared"), held, `${why}: nothing was written`);
  };

  for (const [why, tags] of [["a longer list", ["a", "b"]], ["the same list", ["a"]], ["an empty list", []], ["null", null], ["a text", "a"], ["the removal of the field", undefined]] as const) {
    await refused(store.edit({ id: "undeclared", fields: { tags } }), why);
  }
  await refused(store.edit({ id: "undeclared", fields: { title: "Renamed", tags: [] } }), "with another field");
  await refused(store.edit({ ...edit, read: { steps: [{ at: 1 }] } }), "naming another list only");
  const over = { id: "undeclared", type: "note", fields: { title: "Over", tags: ["a"], steps: [{ at: 1 }] } };
  await refused(store.save({ ...over, read: { steps: [{ at: 1 }] } }), "a save naming only one of the record's lists");
  const namingAList = /undeclared.*(tags|steps)|(tags|steps).*undeclared/s;
  await assert.rejects(store.save(over), namingAList, "a save naming nothing");
  await assert.rejects(store.save({ ...over, fields: { title: "Over" } }), namingAList, "a save that drops the lists");
  await assert.rejects(store.saveAll([{ id: "beside", type: "note", fields: {} }, over]), namingAList, "saveAll");
  assert.equal(await store.get("beside"), null, "nothing of a refused saveAll is written");
  assert.deepEqual(await store.get("undeclared"), held, "no save was written");

  await refused(store.inOneWrite(() => store.edit(edit)), "inside a write that read nothing");
  await refused(store.inOneWrite(async () => {
    await store.get("other");
    await store.list("task");
    await store.list("note", { ids: ["other"] });
    await store.edit(edit);
  }), "inside a write that read only other records");
  await refused(store.inOneWrite(async () => {
    await store.list("note", { projection: { version: 1, fields: ["title"] } });
    await store.edit(edit);
  }), "inside a write that listed only some of its fields");
  await store.get("undeclared");
  await refused(store.inOneWrite(() => store.edit(edit)), "after a read made before the write");
  await store.inOneWrite(() => store.get("undeclared"));
  await refused(store.inOneWrite(() => store.edit(edit)), "after a read made in an earlier write");
  assert.deepEqual(await store.history(), history, "no history entry was written");

  await writesWithNothingToLose(store);
  await writesBesideARead(store);
}

async function writesWithNothingToLose(store: Transactions): Promise<void> {
  for (const [id, fields] of [["bare", {}], ["emptied", { tags: [] }], ["worded", { tags: "a" }], ["shaped", { tags: { a: 1 } }]] as const) {
    await store.save({ id, type: "note", fields });
    assert.deepEqual((await store.edit({ id, fields: { tags: ["new"] } }))?.fields, { tags: ["new"] }, `${id}: there is no entry to lose`);
  }
  for (const id of ["plain", "cleared"]) {
    await store.save({ id, type: "note", fields: id === "plain" ? { title: "Plain" } : { tags: [] } });
    assert.deepEqual((await store.save({ id, type: "note", fields: { title: "Over" } })).fields, { title: "Over" }, `a save over ${id} has no entry to lose`);
  }
  await store.save({ id: "gone", type: "note", fields: { tags: ["a"] } });
  await store.retire({ id: "gone", reason: "dropped" });
  assert.deepEqual((await store.save({ id: "gone", type: "note", fields: {} })).fields, {}, "a retired record is not a live one");
  assert.deepEqual((await store.edit({ id: "undeclared", fields: { title: "Renamed" } }))?.fields, { title: "Renamed", tags: ["a"], steps: [{ at: 1 }] }, "an edit of another field");

  const reading = { id: "reading", type: "note", fields: { tags: ["old"] } };
  await store.save(reading);
  assert.deepEqual((await store.save({ ...reading, fields: { tags: ["new"] }, replaces: true })).fields, { tags: ["new"] }, "a save that says it replaces a reading whole");
  assert.deepEqual((await store.saveAll([{ ...reading, fields: { tags: ["newer"] }, replaces: true }]))[0]!.fields, { tags: ["newer"] });
}

async function writesBesideARead(store: Transactions): Promise<void> {
  for (const [why, read] of [
    ["get", () => store.get("read-first")],
    ["a list of the whole records", () => store.list("note")],
  ] as const) {
    await store.save({ id: "read-first", type: "note", fields: {}, replaces: true });
    await store.edit({ id: "read-first", fields: { tags: ["a"] } });
    await store.inOneWrite(async () => {
      await read();
      await store.inOneWrite(() => store.edit({ id: "read-first", fields: { tags: ["b"] } }));
    });
    assert.deepEqual((await store.get("read-first"))?.fields.tags, ["b"], `one write holding the edit and ${why}`);
    await store.inOneWrite(async () => {
      await read();
      await store.save({ id: "read-first", type: "note", fields: { tags: ["c"] } });
    });
    assert.deepEqual((await store.get("read-first"))?.fields.tags, ["c"], `one write holding a save over it and ${why}`);
  }

  assert.equal(store.hasRead("read-first"), false, "outside a write nothing counts as read");
  await store.inOneWrite(async () => {
    assert.equal(store.hasRead("read-first"), false);
    await store.get("read-first");
    assert.equal(store.hasRead("read-first"), true);
    assert.equal(store.hasRead("other"), false);
  });
  assert.equal(store.hasRead("read-first"), false);
}
