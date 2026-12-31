import assert from "node:assert/strict";

import { assertTimestamp, changesOf, type ContractEntry } from "./behaviour-suite-helpers.js";
import { LaterWriterError, StaleRevertError } from "./records.js";
import type { Transactions } from "./types.js";

export async function revertWritesEntryBack(store: Transactions): Promise<void> {
  const created = await store.save({ id: "r-1", type: "note", fields: { title: "Good", body: "kept" }, actor: "ann" });
  const [first] = await store.history({ id: "r-1" });
  const bad = await store.edit({ id: "r-1", fields: { title: "Bad", body: undefined, junk: "added" }, actor: "bob" });
  assert.ok(bad);
  const read = (await store.history({ id: "r-1" })).at(-1)!.seq;

  const reverted = await store.revert({ id: "r-1", to: first!.seq, read, actor: "cat", reason: "bob's edit lost the body" });
  assertTimestamp(reverted.updatedAt, "updatedAt");
  assert.deepEqual(
    reverted,
    { ...created, updatedAt: reverted.updatedAt },
    "the whole state comes back: changed fields restored, a removed field put back, an added field gone",
  );
  assert.deepEqual(await store.get("r-1"), reverted);
  const history = await store.history({ id: "r-1" });
  assert.equal(history.length, 3, "nothing in history is rewritten; the revert is one more entry");
  assert.deepEqual(history.slice(0, 2).map((entry) => entry.record), [created, bad]);
  assert.deepEqual(
    changesOf(history.slice(-1)),
    [{ recordId: "r-1", type: "note", action: "updated", record: reverted, reason: `reverted to ${first!.seq}: bob's edit lost the body`, actor: "cat" }],
    "the entry names the entry it reverts to and who reverted",
  );
}

export async function revertBringsRetiredBack(store: Transactions): Promise<void> {
  const created = await store.save({ id: "gone", type: "note", fields: { title: "Gone", links: ["other"] } });
  await store.edit({ id: "gone", fields: { title: "Renamed" } });
  await store.retire({ id: "gone", reason: "thought a duplicate", actor: "bob" });
  const history = await store.history({ id: "gone" });
  const retirement = history.at(-1)!;

  await assert.rejects(store.revert({ id: "gone", to: retirement.seq, read: retirement.seq }), RangeError, "a retirement is not a state to revert to");
  const back = await store.revert({ id: "gone", to: history[0]!.seq, read: retirement.seq, actor: "cat" });
  assert.deepEqual(back, { ...created, updatedAt: back.updatedAt }, "live again under its id, as first written, created when it was");
  assert.deepEqual(await store.get("gone"), back);
  assert.deepEqual((await store.list("note")).map((record) => record.id), ["gone"]);
  assert.deepEqual(
    changesOf((await store.history({ id: "gone" })).slice(-1)),
    [{ recordId: "gone", type: "note", action: "updated", record: back, reason: `reverted to ${history[0]!.seq}`, actor: "cat" }],
  );
}

export async function revertRefusesStaleOrForeign(store: Transactions): Promise<void> {
  await store.save({ id: "s-1", type: "note", fields: { v: 1 } });
  await store.save({ id: "s-2", type: "note", fields: { v: 1 } });
  const [first] = await store.history({ id: "s-1" });
  await store.edit({ id: "s-1", fields: { v: 2 } });
  const read = (await store.history({ id: "s-1" })).at(-1)!.seq;
  await store.edit({ id: "s-1", fields: { v: 3 }, actor: "another curator" });
  const before = { history: await store.history(), record: await store.get("s-1") };

  await assert.rejects(store.revert({ id: "s-1", to: first!.seq, read }), StaleRevertError, "the curator read before another's write");
  const other = (await store.history({ id: "s-2" }))[0]!;
  await assert.rejects(store.revert({ id: "s-1", to: other.seq, read: before.history.at(-1)!.seq }), RangeError, "another record's entry");
  await assert.rejects(store.revert({ id: "never", to: first!.seq, read: first!.seq }), RangeError, "no such record");
  for (const id of ["s-\u00001", "s-1\u0000", "\u0000"]) {
    await assert.rejects(store.revert({ id, to: first!.seq, read }), RangeError, `revert(${JSON.stringify(id)}) is a missing record`);
  }
  await assert.rejects(
    store.revert({ id: "s-1", to: first!.seq, read: (await store.history({ id: "s-1" })).at(-1)!.seq, validate: () => { throw new Error("refused by the check"); } }),
    /refused by the check/,
  );
  assert.deepEqual(await store.history(), before.history, "no history entry was written");
  assert.deepEqual(await store.get("s-1"), before.record);
}

export async function revertWritesUndoesWriter(store: Transactions): Promise<void> {
  const kept = await store.save({ id: "w-kept", type: "note", fields: { title: "Kept", body: "good" }, actor: "ann" });
  const gone = await store.save({ id: "w-gone", type: "note", fields: { title: "Gone" }, actor: "ann" });
  await store.save({ id: "w-health", type: "health", fields: { state: "red" }, actor: "ann" });
  const [keptFirst] = await store.history({ id: "w-kept" });
  const [goneFirst] = await store.history({ id: "w-gone" });
  await store.edit({ id: "w-kept", fields: { title: "Bad", body: undefined }, actor: "bob" });
  await store.edit({ id: "w-kept", fields: { junk: "added" }, actor: "bob" });
  await store.retire({ id: "w-gone", reason: "thought a duplicate", actor: "bob" });
  await store.save({ id: "w-new", type: "note", fields: { title: "Bob's" }, actor: "bob" });
  await store.edit({ id: "w-health", fields: { state: "green" }, actor: "bob" });
  await store.edit({ id: "w-health", fields: { state: "amber" }, actor: "cat" });
  await store.save({ id: "w-own", type: "note", fields: { title: "Bob's, retired" }, actor: "bob" });
  await store.retire({ id: "w-own", reason: "done with it", actor: "bob" });

  const reverted = await store.revertWrites({ of: "bob", actor: "cat", reason: "bob was misled" });
  assert.deepEqual(
    reverted,
    [{ id: "w-gone", action: "updated", to: goneFirst!.seq }, { id: "w-kept", action: "updated", to: keptFirst!.seq }, { id: "w-new", action: "retired" }],
    "each record bob wrote, by id; one bob made and retired himself is already as it was, and health is left out",
  );
  const back = await store.get("w-kept");
  assert.deepEqual(back, { ...kept, updatedAt: back!.updatedAt }, "the whole state from before bob's first write");
  const live = await store.get("w-gone");
  assert.deepEqual(live, { ...gone, updatedAt: live!.updatedAt }, "a record bob retired is live again");
  assert.equal(await store.get("w-new"), null, "a record bob created is retired");
  assert.equal(await store.get("w-own"), null);
  assert.equal((await store.get("w-health"))?.fields.state, "amber", "health is not a writer's work to undo");
  const entries = changesOf((await store.history()).slice(-3));
  assert.deepEqual(
    entries.map(({ recordId, action, reason, actor }) => ({ recordId, action, reason, actor })),
    [
      { recordId: "w-gone", action: "updated", reason: `reverted bob's writes, to ${goneFirst!.seq}: bob was misled`, actor: "cat" },
      { recordId: "w-kept", action: "updated", reason: `reverted bob's writes, to ${keptFirst!.seq}: bob was misled`, actor: "cat" },
      { recordId: "w-new", action: "retired", reason: "reverted bob's writes, which created it: bob was misled", actor: "cat" },
    ],
  );
  assert.deepEqual(await store.revertWrites({ of: "nobody" }), [], "a writer who wrote nothing reverts nothing");
}

export async function revertWritesRefusesLaterWriter(store: Transactions): Promise<void> {
  await store.save({ id: "x-1", type: "note", fields: { v: 1 } });
  await store.save({ id: "x-2", type: "note", fields: { v: 1 } });
  await store.save({ id: "x-3", type: "note", fields: { v: 1 } });
  await store.edit({ id: "x-1", fields: { v: 2 }, actor: "bob" });
  await store.edit({ id: "x-2", fields: { v: 2 }, actor: "bob" });
  await store.edit({ id: "x-3", fields: { v: 2 }, actor: "bob" });
  await store.edit({ id: "x-1", fields: { v: 3 }, actor: "cat" });
  await store.edit({ id: "x-3", fields: { v: 3 } });
  await store.edit({ id: "x-3", fields: { v: 4 }, actor: "bob" });
  const before = { history: await store.history(), records: await store.list("note") };
  const [catSeq, unsignedSeq] = before.history.slice(-3, -1).map((entry) => entry.seq);

  await assert.rejects(store.revertWrites({ of: "bob", actor: "ann" }), (error: unknown) => {
    assert.ok(error instanceof LaterWriterError);
    assert.deepEqual(error.records, [{ id: "x-1", seq: catSeq, actor: "cat" }, { id: "x-3", seq: unsignedSeq }], "one written after, one between bob's writes, by a writer who gave no name");
    assert.match(error.message, /x-1.*x-3/s);
    return true;
  });
  await assert.rejects(store.revertWrites({ of: "cat", validate: () => { throw new Error("refused by the check"); } }), /refused by the check/);
  assert.deepEqual(await store.history(), before.history, "no history entry was written");
  assert.deepEqual(await store.list("note"), before.records);
}

export async function outsideReadIsKept(store: Transactions): Promise<void> {
  const read = ["WebFetch https://example.com/issue", "gh pr view 12"];
  const outsideRead = (type: string) => (type === "principle" ? read : undefined);
  await store.save({ id: "p-1", type: "principle", fields: { v: 1 }, actor: "session:one", outsideRead });
  await store.save({ id: "n-1", type: "note", fields: { v: 1 }, actor: "session:one", outsideRead });
  await store.edit({ id: "p-1", fields: { v: 2 }, actor: "session:one", outsideRead });
  await store.edit({ id: "p-1", fields: { v: 3 }, actor: "session:two" });
  const [first] = await store.history({ id: "p-1" });
  await store.revert({ id: "p-1", to: first!.seq, read: (await store.history({ id: "p-1" })).at(-1)!.seq, actor: "session:one", outsideRead });
  await store.save({ id: "p-2", type: "principle", fields: { v: 1 }, actor: "session:one", outsideRead: () => [] });
  await store.retire({ id: "p-1", reason: "overtaken", actor: "session:one", outsideRead });

  const marks = (await store.history()).map((entry) => [entry.recordId, entry.action, entry.outsideRead]);
  assert.deepEqual(marks, [
    ["p-1", "created", read],
    ["n-1", "created", undefined],
    ["p-1", "updated", read],
    ["p-1", "updated", undefined],
    ["p-1", "updated", read],
    ["p-2", "created", undefined],
    ["p-1", "retired", read],
  ], "marked where the writer named reads for the record's type, and nowhere else: no other type, no other writer, no empty list");
  assert.equal((await store.history({ id: "n-1" }))[0]!.outsideRead, undefined);
  assert.ok(!("outsideRead" in (await store.history({ id: "p-2" }))[0]!), "an unmarked entry has no mark at all");
}

export async function inOneWriteIsAtomic(store: Transactions): Promise<void> {
  await store.save({ id: "o-1", type: "note", fields: { v: 1 } });
  await store.save({ id: "o-2", type: "note", fields: { v: 1 } });
  const before = { history: await store.history(), records: await store.list("note") };

  await assert.rejects(store.inOneWrite(async () => {
    await store.edit({ id: "o-1", fields: { v: 2 } });
    assert.equal((await store.get("o-1"))?.fields.v, 2, "a read inside the work sees its own write");
    await store.save({ id: "o-3", type: "note", fields: { v: 1 } });
    await store.retire({ id: "o-2", reason: "gone" });
    throw new Error("part-way");
  }), /part-way/);
  assert.deepEqual(await store.list("note"), before.records, "no write the work made stands");
  assert.deepEqual(await store.history(), before.history, "and no history entry was written");

  let entered!: () => void;
  const inside = new Promise<void>((resolve) => { entered = resolve; });
  const work = store.inOneWrite(async () => {
    await store.edit({ id: "o-1", fields: { v: 2 } });
    await assert.rejects(store.edit({ id: "o-2", fields: { v: 2 }, validate: () => { throw new Error("refused"); } }), /refused/);
    entered();
    await inside;
    await store.inOneWrite(() => store.edit({ id: "o-2", fields: { v: 3 } }));
    assert.equal((await store.get("o-1"))?.fields.v, 2, "another writer waits for the work to finish");
    return "done";
  });
  await inside;
  const outsider = store.edit({ id: "o-1", fields: { v: 9 } });
  const done = await work;
  assert.equal(done, "done", "the work's result comes back");
  assert.equal((await store.get("o-2"))?.fields.v, 3, "a nested one joins it, and a refused write inside it writes nothing while the work goes on");
  await outsider;
  assert.deepEqual((await store.history({ id: "o-1" })).map((entry) => entry.record.fields.v), [1, 2, 9], "the other writer's write comes after");

  const retiring = await store.get("o-2");
  const ids = async () => (await store.list("note")).map((record) => record.id);
  const entries = await store.history();
  const unseen = async (when: string) => {
    assert.deepEqual(await store.history(), entries, `${when}: history read outside the work has no entry it wrote`);
    assert.equal(await store.get("o-4"), null, `${when}: a reader outside the work does not see a record it saved`);
    assert.deepEqual(await store.get("o-2"), retiring, `${when}: a reader outside the work still gets a record it retired`);
    assert.deepEqual(await ids(), ["o-1", "o-2"], `${when}: a list outside the work shows neither write`);
  };
  const failing = holdOpen(store, true);
  await failing.written;
  await unseen("while a work that will throw is open");
  failing.release();
  await assert.rejects(failing.settled, /thrown while held/);
  await unseen("after it throws");
  const committing = holdOpen(store, false);
  await committing.written;
  await unseen("while a work that will commit is open");
  committing.release();
  await committing.settled;
  assert.equal((await store.get("o-4"))?.fields.v, 1, "once it commits, a reader outside sees the saved record");
  assert.equal(await store.get("o-2"), null, "and not the retired one");
  assert.deepEqual(await ids(), ["o-1", "o-4"]);
  assert.deepEqual(
    changesOf(await store.history({ since: entries.at(-1)!.seq })).map(({ recordId, action, reason }) => [recordId, action, reason]),
    [["o-4", "created", undefined], ["o-2", "retired", "held"]],
    "and history outside shows the work's entries, in the order written, once it commits",
  );
}

function holdOpen(store: Transactions, throws: boolean): { written: Promise<void>; release: () => void; settled: Promise<void> } {
  let wrote!: () => void;
  const written = new Promise<void>((resolve) => { wrote = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const settled = store.inOneWrite(async () => {
    await store.save({ id: "o-4", type: "note", fields: { v: 1 } });
    await store.retire({ id: "o-2", reason: "held" });
    assert.equal((await store.get("o-4"))?.fields.v, 1, "a read inside the held work sees its own save");
    wrote();
    await released;
    if (throws) throw new Error("thrown while held");
  });
  return { written: Promise.race([written, settled]), release, settled };
}

export async function saveAllIsAtomic(store: Transactions): Promise<void> {
  await store.save({ id: "b-2", type: "note", fields: { v: 1 } });
  const before = await store.history();
  const saved = await store.saveAll([
    { id: "b-3", type: "note", fields: { v: 1 }, actor: "ci" },
    { id: "b-2", type: "note", fields: { v: 2 }, actor: "ci" },
    { id: "b-1", type: "note", fields: { v: 1 } },
  ]);
  assert.deepEqual(saved.map(({ id, fields }) => [id, fields.v]), [["b-3", 1], ["b-2", 2], ["b-1", 1]], "each record as saved, in the order given");
  assert.deepEqual(await store.get("b-2"), saved[1], "get reads what it saved");
  assert.equal(saved[1]!.createdAt, (await store.history({ id: "b-2" }))[0]!.at, "a replaced record keeps when it was made");
  assert.deepEqual(changesOf((await store.history({ since: before.at(-1)!.seq }))).map(({ recordId, action, actor }) => [recordId, action, actor]),
    [["b-3", "created", "ci"], ["b-2", "updated", "ci"], ["b-1", "created", undefined]], "one history entry each, in the order given");

  const after = await store.history();
  await assert.rejects(store.saveAll([
    { id: "b-4", type: "note", fields: { v: 1 } },
    { id: "b-1", type: "note", fields: { v: 9 }, validate: () => { throw new Error("refused"); } },
  ]), /refused/);
  await assert.rejects(store.saveAll([{ id: "b-5", type: "note", fields: {} }, { id: "b-5", type: "note", fields: {} }]), RangeError, "two of one id");
  await assert.rejects(store.saveAll([{ id: "b-6", type: "note", fields: {}, sequence: "n" }]), RangeError, "a numbered record");
  await assert.rejects(store.saveAll([{ id: "b-7", type: "note", fields: {}, onlyIfNew: true }]), RangeError, "an only-if-new record");
  assert.deepEqual(await store.history(), after, "a refused batch writes nothing");
  assert.equal(await store.get("b-4"), null);
  assert.deepEqual(await store.saveAll([]), [], "an empty batch writes nothing");

  const last = (await store.history()).at(-1)!.seq;
  const many = Array.from({ length: 2501 }, (_, n) => ({ id: `m-${2501 - n}`, type: "note", fields: { n } }));
  await store.saveAll(many);
  assert.deepEqual((await store.history({ since: last })).map(({ recordId }) => recordId), many.map(({ id }) => id), "a big batch's entries in the order given");
  assert.equal((await store.list("note", { ids: many.map(({ id }) => id) })).length, 2501);
}

export const REVERTS: readonly ContractEntry[] = [
  ["2.14", "revert writes a record back to one of its own history entries whole, as a new update naming the entry and its writer", revertWritesEntryBack],
  ["2.15", "revert brings a retired record back under its own id, from an entry before its retirement", revertBringsRetiredBack],
  ["2.16", "revert is refused, writing nothing, when the record changed since the writer read it or the entry is not its own", revertRefusesStaleOrForeign],
  ["2.18", "revertWrites writes every record one writer wrote back to its state before that writer's first write, in one write", revertWritesUndoesWriter],
  ["2.19", "revertWrites is refused, writing nothing, naming each record another writer wrote to after that writer's first write", revertWritesRefusesLaterWriter],
  ["2.20", "a write made for a writer who had read outside text keeps what it read in its history entry; a write without one carries no mark", outsideReadIsKept],
  ["2.24", "inOneWrite commits every write its work makes together, or none when the work throws", inOneWriteIsAtomic],
  ["2.25", "saveAll saves every record given in one write, by default each with its history entry in the order given, or none when one is refused", saveAllIsAtomic],
];
