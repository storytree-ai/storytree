import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

import { changesOf, type ContractEntry, RACERS, warmUp } from "./behaviour-suite-helpers.js";
import type { HistoryEntry, RecordEnvelope, Transactions } from "./types.js";

export async function historyOrdersAndFilters(store: Transactions): Promise<void> {
  const a1 = await store.save({ id: "a", type: "note", fields: { v: 1 }, actor: "ann" });
  const b1 = await store.save({ id: "b", type: "task", fields: { v: 1 } });
  const a2 = await store.edit({ id: "a", fields: { v: 2 } });
  const a3 = await store.save({ id: "a", type: "note", fields: { v: 3 } });
  await store.edit({ id: "missing", fields: { v: 1 } });
  await store.retire({ id: "b", reason: "finished", actor: "bob" });
  await store.retire({ id: "missing", reason: "nothing there" });
  const c1 = await store.save({ id: "c", type: "note", fields: { v: 1 } });

  const all = await store.history();
  assert.deepEqual(
    changesOf(all),
    [
      { recordId: "a", type: "note", action: "created", record: a1, actor: "ann" },
      { recordId: "b", type: "task", action: "created", record: b1 },
      { recordId: "a", type: "note", action: "updated", record: a2 },
      { recordId: "a", type: "note", action: "updated", record: a3 },
      { recordId: "b", type: "task", action: "retired", record: b1, reason: "finished", actor: "bob" },
      { recordId: "c", type: "note", action: "created", record: c1 },
    ],
    "every change, in the order it happened",
  );
  assert.deepEqual(await store.history({}), all);
  assert.deepEqual(await store.history({ since: 0 }), all, "since 0 is everything");

  assert.deepEqual(await store.history({ id: "a" }), [all[0], all[2], all[3]]);
  assert.deepEqual(await store.history({ id: "b" }), [all[1], all[4]]);
  assert.deepEqual(await store.history({ id: "missing" }), []);
  for (const id of ["he\u0000re", "a\u0000", "\u0000"]) {
    assert.deepEqual(await store.history({ id }), [], `history(${JSON.stringify({ id })})`);
  }

  const third = all[2]?.seq ?? assert.fail("no third entry");
  const last = all.at(-1)?.seq ?? assert.fail("no last entry");
  assert.deepEqual(await store.history({ since: third }), all.slice(3));
  assert.deepEqual(await store.history({ id: "a", since: third }), [all[3]]);
  assert.deepEqual(await store.history({ since: last }), []);

  const asStored = structuredClone(all);
  for (const entry of all) entry.record.fields.v = 99;
  assert.deepEqual(await store.history(), asStored, "the stored history is untouched");

  await warmUp(store);
  let writing = true;
  const writes = Promise.all(
    Array.from({ length: RACERS }, (_, n) => store.save({ id: `raced-${n}`, type: "note", fields: { n } })),
  ).finally(() => {
    writing = false;
  });
  writes.catch(() => undefined);
  const followed: HistoryEntry[] = [];
  let cursor = last;
  const follow = async (): Promise<void> => {
    const more = await store.history({ since: cursor });
    followed.push(...more);
    cursor = more.at(-1)?.seq ?? cursor;
  };
  do {
    await follow();
  } while (writing);
  await writes;
  await follow();
  assert.deepEqual(
    followed,
    (await store.history()).slice(all.length),
    "the reader saw every new entry, in order, and nothing twice",
  );
  assert.equal(followed.length, RACERS);
}

export async function historyNarrowsOnServer(store: Transactions): Promise<void> {
  await store.save({ id: "a", type: "note", fields: { v: 1 } });
  await store.save({ id: "h", type: "health", fields: { v: 1 } });
  await sleep(5);
  await store.save({ id: "h", type: "health", fields: { v: 2 } });
  await store.save({ id: "b", type: "task", fields: { v: 1 } });
  await store.edit({ id: "a", fields: { v: 2 } });
  await store.retire({ id: "b", reason: "finished" });
  const all = await store.history();
  const from = all[2]?.at ?? assert.fail("no third entry");
  const fromOn = all.filter((entry) => entry.at >= from);
  assert.ok(fromOn.length < all.length, "some changes were made before `from`");

  assert.deepEqual(await store.history({ from }), fromOn);
  const elevenHoursAhead = new Date(Date.parse(from) + 11 * 3_600_000).toISOString().replace("Z", "+11:00");
  assert.deepEqual(await store.history({ from: elevenHoursAhead }), fromOn, "the same instant in another zone");
  assert.deepEqual(await store.history({ from: new Date(Date.parse(all.at(-1)!.at) + 1).toISOString() }), []);

  assert.deepEqual(await store.history({ types: ["note", "task"] }), all.filter((entry) => entry.type === "note" || entry.type === "task"));
  assert.deepEqual(await store.history({ types: [] }), []);

  assert.deepEqual(await store.history({ oldest: 2 }), all.slice(0, 2));
  assert.deepEqual(await store.history({ newest: 2 }), all.slice(-2));
  assert.deepEqual(await store.history({ newest: 100 }), all);

  assert.deepEqual(await store.history({ from, types: ["note"], oldest: 1 }), fromOn.filter((entry) => entry.type === "note").slice(0, 1));
  assert.deepEqual(await store.history({ id: "h", newest: 1 }), all.filter((entry) => entry.recordId === "h").slice(-1));
  assert.deepEqual(await store.history({ since: all[0]!.seq, types: ["health"] }), all.filter((entry) => entry.type === "health"));

  assert.deepEqual(await store.history({ upTo: all[1]!.seq }), all.slice(0, 2));
  await store.save({ id: "r", type: "health", fields: { column: "reported", v: 1 } });
  await store.save({ id: "v", type: "health", fields: { column: "verified", v: 1 } });
  const columns = await store.history({ healthColumns: ["reported"] });
  assert.deepEqual(columns.map((entry) => entry.recordId), ["a", "b", "a", "b", "r"], "every other type's changes, and only the reported column's of health");
  const slim = await store.history({ fields: ["column"], since: all.at(-1)!.seq });
  assert.deepEqual(slim.map((entry) => entry.record.fields), [{ column: "reported" }, { column: "verified" }], "only the fields asked");
  assert.deepEqual(slim.map((entry) => ({ ...entry, record: { ...entry.record, fields: {} } })), (await store.history({ since: all.at(-1)!.seq })).map((entry) => ({ ...entry, record: { ...entry.record, fields: {} } })), "the rest as it was");

  for (const filter of [{ oldest: 0 }, { newest: -1 }, { oldest: 1.5 }, { oldest: 1, newest: 1 }, { from: "yesterday" }]) {
    await assert.rejects(store.history(filter), RangeError, JSON.stringify(filter));
  }
}

export async function listNarrowsAndProjects(store: Transactions): Promise<void> {
  const a = await store.save({ id: "a", type: "note", fields: { status: "closed", arc: "one", outcome: { disposition: "landed", note: "long" }, body: "heavy", flag: false, count: 2, nullable: null } });
  const b = await store.save({ id: "b", type: "note", fields: { status: "active", arc: "one", body: "heavy" } });
  const c = await store.save({ id: "c", type: "note", version: 2, fields: { status: "closed", arc: "two", body: "upgrade needs this" } });
  await store.save({ id: "d", type: "other", fields: a.fields });
  await store.save({ id: "gone", type: "note", fields: a.fields });
  await store.retire({ id: "gone", reason: "retired" });
  assert.deepEqual(await store.list("note", { where: { arc: "one" } }), [a, b]);
  assert.deepEqual(await store.list("note", { where: { "outcome.disposition": "landed" } }), [a]);
  assert.deepEqual(await store.list("note", { where: { flag: false, count: 2, nullable: null } }), [a]);
  assert.deepEqual(await store.list("note", { where: { status: "CLOSED" } }), []);
  assert.deepEqual(await store.list("note", { not: { status: "closed" } }), [b]);
  assert.deepEqual(await store.list("note", { not: { missing: "anything" } }), [a, b, c]);
  assert.deepEqual(await store.list("note", { ids: ["c", "b", "b", "d", "gone"], where: { status: "closed" } }), [c]);
  assert.deepEqual(await store.list("note", { ids: [] }), []);
  for (const ids of [["c\u0000"], ["\u0000"], ["c\u0000", "\u0000b"]]) {
    assert.deepEqual(await store.list("note", { ids }), [], `list ids ${JSON.stringify(ids)}`);
  }
  assert.deepEqual(await store.list("note", { ids: ["c\u0000", "b", "\u0000"] }), [b], "a real id among NUL-holding ones is still answered");
  for (const names of ["a\u0000", "\u0000", "on\u0000e"]) {
    assert.deepEqual(await store.list("note", { names }), [], `list names ${JSON.stringify(names)}`);
  }
  assert.deepEqual(await store.list("note", { where: { status: "closed" }, limit: 1 }), [a]);
  const projected = await store.list("note", { projection: { version: 1, fields: ["arc", "missing"] } });
  assert.deepEqual(projected, [{ ...a, fields: { arc: "one" } }, { ...b, fields: { arc: "one" } }, c], "other versions stay whole for upgrade/refusal");
  assert.deepEqual(await store.list("note", { ids: ["a"], projection: { version: 1, fields: [] } }), [{ ...a, fields: {} }]);
  assert.deepEqual(await store.list("note", { projection: { version: 3, fields: ["arc"], older: [{ version: 2, fields: ["arc", "body"] }, { version: 1, fields: ["status"] }] } }),
    [{ ...a, fields: { status: "closed" } }, { ...b, fields: { status: "active" } }, { ...c, fields: { arc: "two", body: "upgrade needs this" } }], "an older version named keeps its own fields");
  await assert.rejects(store.list("note", { projection: { version: 3, fields: [], older: [{ version: 0, fields: [] }] } }), RangeError);
  projected[0]!.fields["arc"] = "changed";
  assert.deepEqual(await store.get("a"), a);
  for (const limit of [0, -1, 1.5, Infinity]) await assert.rejects(store.list("note", { limit }), RangeError);
  for (const value of [undefined, {}, [], NaN]) await assert.rejects(store.list("note", { where: { status: value } } as never), RangeError);
  const odd = await store.save({ id: "odd", type: "note", fields: { "quote'--": "yes", "__proto__": null } });
  assert.deepEqual(await store.list("note", { where: { "quote'--": "yes" }, projection: { version: 1, fields: ["quote'--"] } }), [{ ...odd, fields: { "quote'--": "yes" } }]);
}

export async function validateSeesMergedResult(store: Transactions): Promise<void> {
  const seen: RecordEnvelope[] = [];
  const witness = (candidate: RecordEnvelope): void => {
    seen.push(structuredClone(candidate));
  };

  const created = await store.save({
    id: "v-1",
    type: "note",
    version: 2,
    fields: { title: "Draft", body: "text" },
    validate: witness,
  });
  assert.deepEqual(seen, [created], "save's validate saw the record exactly as it was then stored");

  const edited = await store.edit({ id: "v-1", fields: { title: "Final", body: undefined, tags: ["x"] }, validate: witness });
  assert.ok(edited);
  assert.deepEqual(seen, [created, edited], "edit's validate saw the record exactly as it was then stored");
  assert.deepEqual(edited.fields, { title: "Final", tags: ["x"] }, "that is the merged result, not the edit alone");

  const refusal = new Error("a note needs a title");
  const needsTitle = (candidate: RecordEnvelope): void => {
    if (typeof candidate.fields.title !== "string" || candidate.fields.title === "") throw refusal;
  };
  const tagged = await store.edit({ id: "v-1", fields: { tags: ["x", "y"] }, validate: needsTitle });
  assert.deepEqual(tagged?.fields, { title: "Final", tags: ["x", "y"] });

  const before = { record: await store.get("v-1"), history: await store.history() };
  const refusedWrites = [
    () => store.edit({ id: "v-1", fields: { title: undefined }, validate: needsTitle }),
    () => store.edit({ id: "v-1", fields: { title: "" }, validate: needsTitle }),
    () => store.save({ id: "v-1", type: "note", fields: { body: "no title" }, validate: needsTitle }),
    () => store.save({ id: "v-2", type: "note", fields: { body: "no title" }, validate: needsTitle }),
  ];
  for (const write of refusedWrites) {
    await assert.rejects(write(), (error: unknown) => {
      assert.equal(error, refusal, "rejected with the error validate threw");
      return true;
    });
  }
  assert.deepEqual(await store.get("v-1"), before.record, "no record change");
  assert.equal(await store.get("v-2"), null, "no record created");
  assert.deepEqual(await store.history(), before.history, "no history entry");

  const after = await store.edit({ id: "v-1", fields: { body: "back" }, validate: needsTitle });
  assert.deepEqual(after?.fields, { title: "Final", tags: ["x", "y"], body: "back" });
  const history = await store.history();
  assert.deepEqual(history.slice(0, -1), before.history);
  assert.deepEqual(changesOf(history.slice(-1)), [{ recordId: "v-1", type: "note", action: "updated", record: after }]);
}

export async function historyNarrowsToWriter(store: Transactions): Promise<void> {
  await store.save({ id: "a-1", type: "note", fields: { v: 1 }, actor: "session:one" });
  await store.save({ id: "a-2", type: "note", fields: { v: 1 } });
  await store.edit({ id: "a-2", fields: { v: 2 }, actor: "session:one" });
  await store.edit({ id: "a-1", fields: { v: 2 }, actor: "session:two" });

  const own = await store.history({ actor: "session:one" });
  assert.deepEqual(own.map((entry) => [entry.recordId, entry.record.fields.v]), [["a-1", 1], ["a-2", 2]]);
  assert.deepEqual((await store.history({ actor: "session:one", id: "a-1" })).length, 1, "combined with the other filters");
  assert.deepEqual(await store.history({ actor: "nobody" }), []);
}

export async function historyNarrowsToActions(store: Transactions): Promise<void> {
  await store.save({ id: "s-1", type: "story", fields: { v: 1 } });
  await store.edit({ id: "s-1", fields: { v: 2 } });
  await store.save({ id: "n-1", type: "note", fields: { v: 1 } });
  await store.retire({ id: "n-1", reason: "overtaken" });
  await store.save({ id: "s-2", type: "story", fields: { v: 1 } });

  const all = await store.history();
  assert.deepEqual((await store.history({ actions: ["created"] })).map((entry) => entry.recordId), ["s-1", "n-1", "s-2"]);
  assert.deepEqual(await store.history({ actions: ["updated", "retired"] }), all.filter((entry) => entry.action !== "created"));
  assert.deepEqual(await store.history({ actions: [] }), [], "none for no actions");
  assert.deepEqual((await store.history({ types: ["story"], actions: ["created"], since: all[0]!.seq })).map((entry) => entry.recordId), ["s-2"], "combined with types and since");
  await assert.rejects(store.history({ actions: ["deleted" as "created"] }), RangeError, "an action no change has is refused before anything is read");
}

export async function historyNarrowsToIds(store: Transactions): Promise<void> {
  await store.save({ id: "a", type: "note", fields: { v: 1 } });
  await store.save({ id: "b", type: "task", fields: { v: 1 } });
  await store.save({ id: "c", type: "note", fields: { v: 1 } });
  await store.edit({ id: "a", fields: { v: 2 } });
  await store.retire({ id: "b", reason: "finished" });
  await store.edit({ id: "c", fields: { v: 2 } });
  const all = await store.history();

  assert.deepEqual(await store.history({ ids: ["c", "a", "missing"] }), [all[0], all[2], all[3], all[5]], "those records' entries, oldest first, and no other record's");
  assert.deepEqual(await store.history({ ids: ["b"] }), [all[1], all[4]]);
  assert.deepEqual(await store.history({ ids: [] }), [], "none for no ids");
  assert.deepEqual(await store.history({ ids: ["a\u0000", "b"] }), [all[1], all[4]], "an id holding a NUL names no record, and the ids beside it still answer");
}

export const HISTORY: readonly ContractEntry[] = [
  ["2.8", "history returns every change in order with strictly increasing seq; it filters by id and by since", historyOrdersAndFilters],
  ["2.12", "history narrows on the server: from a time, to some types, up to a change, to some health columns, to some fields, to the oldest or newest few, and all of them combined", historyNarrowsOnServer],
  ["2.13", "list narrows by ids and stored fields, limits in id order and projects only the versions it names, each on its own fields", listNarrowsAndProjects],
  ["2.9", "a validate check sees the merged result, and if it throws nothing is written", validateSeesMergedResult],
  ["2.17", "history narrows to one writer's changes, on the server", historyNarrowsToWriter],
  ["2.23", "history narrows to some actions, on the server, combined with the other filters", historyNarrowsToActions],
  ["2.31", "history given ids returns those records' entries, oldest first, and no other record's; an empty list returns none", historyNarrowsToIds],
];
