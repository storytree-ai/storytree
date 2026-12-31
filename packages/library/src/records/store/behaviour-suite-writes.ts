import assert from "node:assert/strict";

import { assertTimestamp, byN, changesOf, type ContractEntry, RACERS, warmUp } from "./behaviour-suite-helpers.js";
import type { EditInput, Transactions } from "./types.js";

export async function saveCreatesAndReplaces(store: Transactions): Promise<void> {
  const fields = { title: "First light", tags: ["draft"], meta: { stars: 3, done: false, due: null } };
  const created = await store.save({ id: "note-1", type: "note", fields, actor: "agent-a" });

  assertTimestamp(created.createdAt, "createdAt");
  assert.deepEqual(
    created,
    {
      id: "note-1",
      type: "note",
      version: 1,
      fields: { title: "First light", tags: ["draft"], meta: { stars: 3, done: false, due: null } },
      createdAt: created.createdAt,
      updatedAt: created.createdAt,
    },
    "a new record: the fields as given, version 1 by default, and updatedAt equal to createdAt",
  );
  assert.deepEqual(await store.get("note-1"), created, "get returns the record save returned");

  const asSaved = structuredClone(created);
  fields.title = "changed by the caller";
  fields.tags.push("changed by the caller");
  for (const handedOut of [created, await store.get("note-1")]) {
    assert.ok(handedOut);
    handedOut.fields.title = "changed by a reader";
  }
  assert.deepEqual(await store.get("note-1"), asSaved, "the stored record is untouched");

  const replaced = await store.save({ id: "note-1", type: "note", fields: { title: "Second light" }, version: 2 });
  assertTimestamp(replaced.updatedAt, "updatedAt");
  assert.deepEqual(
    replaced,
    {
      id: "note-1",
      type: "note",
      version: 2,
      fields: { title: "Second light" },
      createdAt: asSaved.createdAt,
      updatedAt: replaced.updatedAt,
    },
    "replaced whole (tags and meta are gone, not merged in), and still the record created first",
  );
  assert.ok(Date.parse(replaced.updatedAt) >= Date.parse(asSaved.updatedAt), "updatedAt never goes back");
  assert.deepEqual(await store.get("note-1"), replaced);

  const other = await store.save({ id: "note-2", type: "note", fields: {} });

  assert.deepEqual(
    changesOf(await store.history()),
    [
      { recordId: "note-1", type: "note", action: "created", record: asSaved, actor: "agent-a" },
      { recordId: "note-1", type: "note", action: "updated", record: replaced },
      { recordId: "note-2", type: "note", action: "created", record: other },
    ],
    "one entry per save, each holding the record as that save left it",
  );

  await warmUp(store);
  const racers = await Promise.all(
    Array.from({ length: RACERS }, (_, n) => store.save({ id: "raced", type: "note", fields: { n } })),
  );
  const raced = await store.history({ id: "raced" });
  assert.deepEqual(
    raced.map((entry) => entry.action),
    ["created", ...Array<string>(RACERS - 1).fill("updated")],
    "one creation, then replacements",
  );
  assert.deepEqual(
    byN(raced.map((entry) => entry.record)),
    byN(racers),
    "each save's result is exactly the record its history entry holds",
  );
  assert.equal(new Set(racers.map((record) => record.createdAt)).size, 1, "all of them are the one record, created once");
  assert.deepEqual(await store.get("raced"), raced.at(-1)?.record, "the stored record is the last save's");
}

export async function editChangesOnlyNamedFields(store: Transactions): Promise<void> {
  const saved = await store.save({
    id: "task-1",
    type: "task",
    version: 3,
    fields: { title: "Plant the seed", status: "open", tags: ["a"], meta: { x: 1, y: 2 }, note: "keep me" },
  });

  const edited = await store.edit({ id: "task-1", fields: { status: "done" }, actor: "agent-b" });
  assert.ok(edited);
  assertTimestamp(edited.updatedAt, "updatedAt");
  assert.deepEqual(
    edited,
    {
      ...saved,
      fields: { title: "Plant the seed", status: "done", tags: ["a"], meta: { x: 1, y: 2 }, note: "keep me" },
      updatedAt: edited.updatedAt,
    },
    "only status changed; every other field, the type, the version and createdAt keep their stored values",
  );
  assert.ok(Date.parse(edited.updatedAt) >= Date.parse(saved.updatedAt), "updatedAt never goes back");
  assert.deepEqual(await store.get("task-1"), edited);

  const added = await store.edit({ id: "task-1", fields: { priority: 2 } });
  assert.deepEqual(added?.fields, {
    title: "Plant the seed",
    status: "done",
    tags: ["a"],
    meta: { x: 1, y: 2 },
    note: "keep me",
    priority: 2,
  });
  const nulled = await store.edit({ id: "task-1", fields: { note: null } });
  assert.deepEqual(nulled?.fields, {
    title: "Plant the seed",
    status: "done",
    tags: ["a"],
    meta: { x: 1, y: 2 },
    note: null,
    priority: 2,
  });
  const meta = { z: 3 };
  const removed = await store.edit({ id: "task-1", fields: { note: undefined, meta } });
  assert.ok(removed);
  assert.deepEqual(removed.fields, {
    title: "Plant the seed",
    status: "done",
    tags: ["a"],
    meta: { z: 3 },
    priority: 2,
  });
  assert.deepEqual(await store.get("task-1"), removed);

  assert.deepEqual(
    changesOf(await store.history()),
    [
      { recordId: "task-1", type: "task", action: "created", record: saved },
      { recordId: "task-1", type: "task", action: "updated", record: edited, actor: "agent-b" },
      { recordId: "task-1", type: "task", action: "updated", record: added },
      { recordId: "task-1", type: "task", action: "updated", record: nulled },
      { recordId: "task-1", type: "task", action: "updated", record: removed },
    ],
    "each edit appends one entry holding the record as that edit left it",
  );

  const asStored = structuredClone(removed);
  meta.z = 4;
  removed.fields.title = "changed by a reader";
  assert.deepEqual(await store.get("task-1"), asStored, "the stored record is untouched");
}

export async function editMergesOntoStored(store: Transactions): Promise<void> {
  await store.save({ id: "plan", type: "note", fields: { a: 0, b: 0, keep: "yes" } });

  const readEarlier = await store.get("plan");
  await store.edit({ id: "plan", fields: { b: 1 } });
  const merged = await store.edit({ id: "plan", fields: { a: 1 } });
  assert.deepEqual(readEarlier?.fields, { a: 0, b: 0, keep: "yes" });
  assert.deepEqual(merged?.fields, { a: 1, b: 1, keep: "yes" });

  await warmUp(store);
  const names = Array.from({ length: RACERS }, (_, n) => `f${n}`);
  await Promise.all(names.map((name, n) => store.edit({ id: "plan", fields: { [name]: n } })));
  const final = await store.get("plan");
  assert.deepEqual(final?.fields, {
    a: 1,
    b: 1,
    keep: "yes",
    ...Object.fromEntries(names.map((name, n) => [name, n])),
  });

  const racing = (await store.history({ id: "plan" })).slice(3);
  assert.equal(racing.length, RACERS, "one entry per raced edit");
  let previous: string[] = [];
  for (const entry of racing) {
    const present = names.filter((name) => name in entry.record.fields);
    assert.equal(present.length, previous.length + 1, "each raced edit adds exactly its own field...");
    assert.ok(
      previous.every((name) => present.includes(name)),
      "...onto everything the edit before it left",
    );
    previous = present;
  }
  assert.deepEqual(racing.at(-1)?.record, final);
}

export async function editOfMissingReturnsNull(store: Transactions): Promise<void> {
  const refuseEverything = (): void => {
    throw new Error("validate should not run: there is no record to validate");
  };
  assert.equal(await store.edit({ id: "ghost", fields: { title: "Boo" }, validate: refuseEverything }), null);
  assert.equal(await store.get("ghost"), null, "no record was created");
  assert.deepEqual(await store.history(), [], "no history entry was written");

  await store.save({ id: "gone", type: "note", fields: { title: "Old" } });
  await store.retire({ id: "gone", reason: "obsolete" });
  const history = await store.history();
  assert.equal(await store.edit({ id: "gone", fields: { title: "Back?" } }), null);
  assert.equal(await store.get("gone"), null);
  assert.deepEqual(await store.list("note"), []);
  assert.deepEqual(await store.history(), history, "no history entry was written");

  const here = await store.save({ id: "here", type: "note", fields: { title: "Here" } });
  const before = await store.history();
  for (const id of ["he\u0000re", "here\u0000", "\u0000"]) {
    assert.equal(
      await store.edit({ id, fields: { title: "Boo" }, validate: refuseEverything }),
      null,
      `edit(${JSON.stringify(id)})`,
    );
  }
  assert.deepEqual(await store.get("here"), here, "the record whose id the NUL-holding ids resemble is untouched");
  assert.deepEqual(await store.list("note"), [here], "nothing was created");
  assert.deepEqual(await store.history(), before, "no history entry was written");
}

export async function getOfMissingReturnsNull(store: Transactions): Promise<void> {
  assert.equal(await store.get("anything"), null, "an empty store");

  await store.save({ id: "Present", type: "note", fields: {} });
  const missing = [
    "",
    " ",
    "present",
    "PRESENT",
    "Present ",
    " Present",
    "Pres%",
    "Pres_nt",
    "%",
    "*",
    '"Present"',
    "'; DROP TABLE record; --",
    "\\",
    "null",
    "ünïcödé",
    "🌲",
    "a".repeat(2000),
    "\u0000",
    "Pres\u0000ent",
    "Present\u0000",
    "\u0000Present",
  ];
  for (const id of missing) {
    const shown = id.length > 40 ? `${id.slice(0, 40)}... (${id.length} characters)` : id;
    assert.equal(await store.get(id), null, `get(${JSON.stringify(shown)})`);
  }
  assert.equal((await store.get("Present"))?.id, "Present", "control: the stored record is found by its exact id");
}

export async function listReturnsCurrentByType(store: Transactions): Promise<void> {
  assert.deepEqual(await store.list("note"), [], "an empty store");

  for (const id of ["note-b", "🌲-tree", "Note-a", "étude", "_draft", "note-a", "Ｆull"]) {
    await store.save({ id, type: "note", fields: { label: id } });
  }
  await store.edit({ id: "note-a", fields: { edited: true } });
  await store.save({ id: "task-1", type: "task", fields: {} });
  await store.save({ id: "note-c", type: "note", fields: {} });
  await store.retire({ id: "note-c", reason: "dropped" });
  await store.save({ id: "was-a-note", type: "note", fields: {} });
  await store.save({ id: "was-a-note", type: "task", fields: {} });

  const notes = await store.list("note");
  assert.deepEqual(
    notes.map((record) => record.id),
    ["Note-a", "_draft", "note-a", "note-b", "étude", "Ｆull", "🌲-tree"],
    "exactly the current notes, in code-point order of id (the order of Postgres's C collation): " +
      "not case-folded, not dictionary order, not UTF-16 code-unit order",
  );
  for (const record of notes) {
    assert.deepEqual(record, await store.get(record.id), `${record.id} is listed as it is stored now`);
  }
  assert.equal(notes.find((record) => record.id === "note-a")?.fields.edited, true);
  assert.deepEqual((await store.list("task")).map((record) => record.id), ["task-1", "was-a-note"]);
  assert.deepEqual(await store.list("Note"), [], "a type matches exactly");
  assert.deepEqual(await store.list("nothing"), [], "a type with no records");

  const asStored = structuredClone(notes);
  for (const record of notes) record.fields.label = "changed by a reader";
  assert.deepEqual(await store.list("note"), asStored, "the stored records are untouched");
}

export async function retireRemovesAndRecords(store: Transactions): Promise<void> {
  const keep = await store.save({ id: "keep", type: "note", fields: { title: "Keep" } });
  const created = await store.save({ id: "drop", type: "note", fields: { title: "Drop", body: "v1" } });
  const last = await store.edit({ id: "drop", fields: { body: "v2" } });

  assert.equal(await store.retire({ id: "drop", reason: "a duplicate of keep", actor: "agent-c" }), undefined);
  assert.equal(await store.get("drop"), null, "gone from get");
  assert.deepEqual(await store.list("note"), [keep], "gone from list; the other record is untouched");
  assert.deepEqual(
    changesOf(await store.history({ id: "drop" })),
    [
      { recordId: "drop", type: "note", action: "created", record: created },
      { recordId: "drop", type: "note", action: "updated", record: last },
      { recordId: "drop", type: "note", action: "retired", record: last, reason: "a duplicate of keep", actor: "agent-c" },
    ],
    "the history keeps the record, the reason, who retired it, and the record's last state",
  );

  const history = await store.history();
  assert.equal(await store.retire({ id: "drop", reason: "again" }), undefined);
  assert.equal(await store.retire({ id: "never-existed", reason: "nothing to retire" }), undefined);
  for (const id of ["ke\u0000ep", "keep\u0000", "\u0000"]) {
    assert.equal(await store.retire({ id, reason: "nothing to retire" }), undefined, `retire(${JSON.stringify(id)})`);
  }
  assert.deepEqual(await store.history(), history, "no history entry was written");
  assert.equal(await store.get("drop"), null);
  assert.equal(await store.get("never-existed"), null);
  assert.deepEqual(await store.list("note"), [keep]);
}

export async function saveWithoutHistory(store: Transactions): Promise<void> {
  const created = await store.save({ id: "without-history-save", type: "note", fields: { value: "first" }, actor: "creator", history: false });
  const replaced = await store.save({ id: "without-history-save", type: "note", fields: { value: "second" }, actor: "replacer", history: false });
  assert.deepEqual(await store.get("without-history-save"), replaced, "save replaces the current record");

  const batchCreated = (await store.saveAll([{ id: "without-history-all", type: "note", fields: { value: "first" }, actor: "batch creator", history: false }]))[0]!;
  const batchReplaced = (await store.saveAll([{ id: "without-history-all", type: "note", fields: { value: "second" }, actor: "batch replacer", history: false }]))[0]!;
  assert.deepEqual(await store.get("without-history-all"), batchReplaced, "saveAll replaces the current record");

  assert.deepEqual(
    changesOf(await store.history()),
    [
      { recordId: "without-history-save", type: "note", action: "created", record: created, actor: "creator" },
      { recordId: "without-history-all", type: "note", action: "created", record: batchCreated, actor: "batch creator" },
    ],
    "each first save keeps its created entry and neither replacement appends one",
  );
}

export async function editAddsAndRemovesEntries(store: Transactions): Promise<void> {
  await store.save({ id: "list", type: "note", fields: { title: "Shelves", tags: ["a", "b"], refs: [{ decision: "d1", clauses: ["D1"] }] } });

  const added = await store.edit({ id: "list", fields: { title: "Shelved" }, add: { tags: ["c", "a", "d", "d"], owners: ["x"] } });
  assert.deepEqual(
    added?.fields,
    { title: "Shelved", tags: ["a", "b", "c", "d"], refs: [{ decision: "d1", clauses: ["D1"] }], owners: ["x"] },
    "new entries go after the stored ones, an entry already there or given twice is held once, an absent list is started, and the whole field beside them is set",
  );
  assert.deepEqual(await store.get("list"), added);

  const byValue = await store.edit({ id: "list", fields: {}, add: { refs: [{ clauses: ["D1"], decision: "d1" }, { decision: "d1", clauses: ["D2"] }] } });
  assert.deepEqual(
    byValue?.fields.refs,
    [{ decision: "d1", clauses: ["D1"] }, { decision: "d1", clauses: ["D2"] }],
    "an equal object with its keys in another order is already there; one differing inside is added",
  );

  const removed = await store.edit({ id: "list", fields: {}, remove: { refs: [{ clauses: ["D1"], decision: "d1" }], tags: ["b", "never there"] } });
  assert.deepEqual(removed?.fields.refs, [{ decision: "d1", clauses: ["D2"] }], "an entry is removed by its value");
  assert.deepEqual(removed?.fields.tags, ["a", "c", "d"], "removing an entry that is not there changes nothing else");

  const movedToEnd = await store.edit({ id: "list", fields: {}, remove: { tags: ["a"] }, add: { tags: ["a"] } });
  assert.deepEqual(movedToEnd?.fields.tags, ["c", "d", "a"], "removals are applied first, then additions");

  await store.save({ id: "twice", type: "note", fields: { tags: ["a", "b", "a"] } });
  const both = await store.edit({ id: "twice", fields: {}, remove: { tags: ["a"] } });
  assert.deepEqual(both?.fields.tags, ["b"], "every entry equal to a removed one goes");
  assert.deepEqual(await store.get("twice"), both);

  await store.save({ id: "old", type: "note", fields: { tags: ["kept"] } });
  const upgraded = await store.edit({
    id: "old",
    fields: {},
    add: { labels: ["new"] },
    upgrade: (record) => ({ ...record, version: 2, fields: { labels: record.fields.tags } }),
  });
  assert.deepEqual(upgraded?.fields, { labels: ["kept", "new"] }, "the addition is applied to the stored record as upgraded");

  const old = Array.from({ length: RACERS }, (_, n) => `old${n}`);
  await store.save({ id: "raced", type: "note", fields: { tags: old } });
  await warmUp(store);
  await Promise.all(old.map((entry, n) => store.edit({ id: "raced", fields: {}, remove: { tags: [entry] }, add: { tags: [`new${n}`], owners: [`owner${n}`, "everyone"] } })));
  const raced = await store.get("raced");
  assert.deepEqual(
    [...(raced?.fields.tags as string[])].sort(),
    Array.from({ length: RACERS }, (_, n) => `new${n}`),
    "every racing removal and every racing addition is kept",
  );
  assert.deepEqual(
    [...(raced?.fields.owners as string[])].sort(),
    ["everyone", ...Array.from({ length: RACERS }, (_, n) => `owner${n}`)],
    "an entry racing edits all add is held once",
  );
  const history = await store.history({ id: "raced" });
  assert.equal(history.length, RACERS + 1, "one history entry per edit");
  assert.deepEqual(history.at(-1)?.record, raced);
}

export async function editRefusesListChangesOfNonLists(store: Transactions): Promise<void> {
  const saved = await store.save({ id: "thing", type: "note", fields: { headline: "one", tally: 3, shape: { a: 1 }, vacant: null, flag: false, tags: ["a"] } });
  const history = await store.history();

  const refused: [what: string, change: Pick<EditInput, "fields" | "add" | "remove">, field: string][] = [
    ["adding to a string", { fields: {}, add: { headline: ["two"] } }, "headline"],
    ["removing from a string", { fields: {}, remove: { headline: ["one"] } }, "headline"],
    ["adding to a number", { fields: {}, add: { tally: [4] } }, "tally"],
    ["adding to an object", { fields: {}, add: { shape: ["b"] } }, "shape"],
    ["adding to null", { fields: {}, add: { vacant: ["b"] } }, "vacant"],
    ["adding to false", { fields: {}, add: { flag: ["b"] } }, "flag"],
    ["a list set whole and added to", { fields: { tags: ["z"] }, add: { tags: ["y"] } }, "tags"],
    ["a list set whole and removed from", { fields: { tags: ["z"] }, remove: { tags: ["a"] } }, "tags"],
    ["a list unset whole and added to", { fields: { tags: undefined }, add: { tags: ["y"] } }, "tags"],
    ["a good change beside a bad one", { fields: { tally: 4 }, add: { tags: ["y"], headline: ["two"] } }, "headline"],
  ];
  for (const [what, change, field] of refused) {
    await assert.rejects(
      store.edit({ id: "thing", ...change }),
      (error: unknown) => {
        assert.ok(error instanceof Error && error.message.includes(field), `${what}: the refusal names ${field}: ${String(error)}`);
        return true;
      },
      `${what} is refused`,
    );
    assert.deepEqual(await store.get("thing"), saved, `${what}: the record is unchanged`);
    assert.deepEqual(await store.history(), history, `${what}: no history entry was written`);
  }
}

export const WRITES: readonly ContractEntry[] = [
  ["2.1", "save creates a record; saving the same id again replaces it; by default each save appends one history entry", saveCreatesAndReplaces],
  ["2.2", "edit changes only the fields it names; every other field keeps its stored value", editChangesOnlyNamedFields],
  ["2.3", "edit merges onto what is stored now, so racing edits of different fields all survive", editMergesOntoStored],
  ["2.4", "edit of a missing record returns null and creates nothing", editOfMissingReturnsNull],
  ["2.5", "get of a missing record returns null and never throws", getOfMissingReturnsNull],
  ["2.6", "list(type) returns only that type's current records, ordered by id, and [] when there are none", listReturnsCurrentByType],
  ["2.7", "retire removes the record from get and list, keeps the reason in history, and is a harmless no-op when repeated or missing", retireRemovesAndRecords],
  ["2.30", "history:false keeps the created entry while later save and saveAll writes replace current state without appending history", saveWithoutHistory],
  ["2.33", "edit applies entries to add to and remove from a list field to the latest stored record: racing additions and removals are all kept, an entry is held once and matched by value, and an absent list is started", editAddsAndRemovesEntries],
  ["2.34", "adding to or removing from a field holding something other than a list, or one the same edit also sets whole, is refused naming the field, with nothing written", editRefusesListChangesOfNonLists],
];
