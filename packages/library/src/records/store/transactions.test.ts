import { after, before, describe, test } from "node:test";

import { connect } from "../../project/index.js";
import {
  createTestRole,
  dropTestDatabases,
  dropTestRoles,
  testRoleUrl,
  testServerUrl,
  uniqueProjectName,
  withTestClient,
} from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";
import { editRefusesAnUndeclaredList, editRefusesAStaleList } from "./behaviour-suite-lists.js";
import {
  historyNarrowsOnServer,
  historyNarrowsToActions,
  historyNarrowsToIds,
  historyNarrowsToWriter,
  historyOrdersAndFilters,
  listNarrowsAndProjects,
  validateSeesMergedResult,
} from "./behaviour-suite-history.js";
import {
  inOneWriteIsAtomic,
  outsideReadIsKept,
  revertBringsRetiredBack,
  revertRefusesStaleOrForeign,
  revertWritesEntryBack,
  revertWritesRefusesLaterWriter,
  revertWritesUndoesWriter,
  saveAllIsAtomic,
} from "./behaviour-suite-reverts.js";
import {
  editAddsAndRemovesEntries,
  editChangesOnlyNamedFields,
  editMergesOntoStored,
  editOfMissingReturnsNull,
  editRefusesListChangesOfNonLists,
  getOfMissingReturnsNull,
  listReturnsCurrentByType,
  retireRemovesAndRecords,
  saveCreatesAndReplaces,
  saveWithoutHistory,
} from "./behaviour-suite-writes.js";
import { MemoryTransactions } from "./memory.js";
import { PgTransactions } from "./pg.js";
import type { Transactions } from "./types.js";

interface OpenedStore {
  readonly store: Transactions;
  cleanup(): Promise<void>;
}

async function openStore(url: string, name: string): Promise<OpenedStore> {
  const storytree = await connect({ url });
  const cleanup = async (): Promise<void> => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  };
  try {
    const project = await storytree.openProject(name);
    return { store: new PgTransactions(project.pool), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const run = uniqueProjectName();
const user = `${run}@storytree.test`;
const creator = `${run}-creator`;
const made: string[] = [];

const STORES = [
  {
    suite: (tests: () => void) => describe("memory", tests),
    open: async (): Promise<OpenedStore> => ({ store: new MemoryTransactions(), cleanup: async () => {} }),
  },
  {
    suite: (tests: () => void) => describe("postgres", tests),
    open: (): Promise<OpenedStore> => openStore(testServerUrl(), uniqueProjectName()),
  },
  {
    suite: (tests: () => void) =>
      describe("28.15 capability 2's behaviour suite, unchanged, in projects a user that may not create databases opened by borrowing a role that may", () => {
        before(async () => {
          await createTestRole(user, { createdb: false });
          await createTestRole(creator, { createdb: true, login: false });
          await withTestClient((client) => client.query(`GRANT "${creator}" TO "${user}"`));
        });
        after(async () => {
          await dropTestDatabases(made);
          await dropTestRoles([user, creator]);
        });
        tests();
      }),
    open: (): Promise<OpenedStore> => {
      const name = `${run}-${made.length + 1}`;
      made.push(`storytree_${name}`);
      return openStore(testRoleUrl(user), name);
    },
  },
];

for (const { suite, open } of STORES) {
  suite(() => {
    test("2.1 save creates a record; saving the same id again replaces it; by default each save appends one history entry", () =>
      withLibrary({ open }, ({ store }) => saveCreatesAndReplaces(store)));
    test("2.2 edit changes only the fields it names; every other field keeps its stored value", () =>
      withLibrary({ open }, ({ store }) => editChangesOnlyNamedFields(store)));
    test("2.3 edit merges onto what is stored now, so racing edits of different fields all survive", () =>
      withLibrary({ open }, ({ store }) => editMergesOntoStored(store)));
    test("2.4 edit of a missing record returns null and creates nothing", () =>
      withLibrary({ open }, ({ store }) => editOfMissingReturnsNull(store)));
    test("2.5 get of a missing record returns null and never throws", () =>
      withLibrary({ open }, ({ store }) => getOfMissingReturnsNull(store)));
    test("2.6 list(type) returns only that type's current records, ordered by id, and [] when there are none", () =>
      withLibrary({ open }, ({ store }) => listReturnsCurrentByType(store)));
    test("2.7 retire removes the record from get and list, keeps the reason in history, and is a harmless no-op when repeated or missing", () =>
      withLibrary({ open }, ({ store }) => retireRemovesAndRecords(store)));
    test("2.8 history returns every change in order with strictly increasing seq; it filters by id and by since", () =>
      withLibrary({ open }, ({ store }) => historyOrdersAndFilters(store)));
    test("2.12 history narrows on the server: from a time, to some types, up to a change, to some health columns, to some fields, to the oldest or newest few, and all of them combined", () =>
      withLibrary({ open }, ({ store }) => historyNarrowsOnServer(store)));
    test("2.13 list narrows by ids and stored fields, limits in id order and projects only the versions it names, each on its own fields", () =>
      withLibrary({ open }, ({ store }) => listNarrowsAndProjects(store)));
    test("2.9 a validate check sees the merged result, and if it throws nothing is written", () =>
      withLibrary({ open }, ({ store }) => validateSeesMergedResult(store)));
    test("2.14 revert writes a record back to one of its own history entries whole, as a new update naming the entry and its writer", () =>
      withLibrary({ open }, ({ store }) => revertWritesEntryBack(store)));
    test("2.15 revert brings a retired record back under its own id, from an entry before its retirement", () =>
      withLibrary({ open }, ({ store }) => revertBringsRetiredBack(store)));
    test("2.16 revert is refused, writing nothing, when the record changed since the writer read it or the entry is not its own", () =>
      withLibrary({ open }, ({ store }) => revertRefusesStaleOrForeign(store)));
    test("2.17 history narrows to one writer's changes, on the server", () =>
      withLibrary({ open }, ({ store }) => historyNarrowsToWriter(store)));
    test("2.18 revertWrites writes every record one writer wrote back to its state before that writer's first write, in one write", () =>
      withLibrary({ open }, ({ store }) => revertWritesUndoesWriter(store)));
    test("2.19 revertWrites is refused, writing nothing, naming each record another writer wrote to after that writer's first write", () =>
      withLibrary({ open }, ({ store }) => revertWritesRefusesLaterWriter(store)));
    test("2.20 a write made for a writer who had read outside text keeps what it read in its history entry; a write without one carries no mark", () =>
      withLibrary({ open }, ({ store }) => outsideReadIsKept(store)));
    test("2.23 history narrows to some actions, on the server, combined with the other filters", () =>
      withLibrary({ open }, ({ store }) => historyNarrowsToActions(store)));
    test("2.24 inOneWrite commits every write its work makes together, or none when the work throws", () =>
      withLibrary({ open }, ({ store }) => inOneWriteIsAtomic(store)));
    test("2.25 saveAll saves every record given in one write, by default each with its history entry in the order given, or none when one is refused", () =>
      withLibrary({ open }, ({ store }) => saveAllIsAtomic(store)));
    test("2.30 history:false keeps the created entry while later save and saveAll writes replace current state without appending history", () =>
      withLibrary({ open }, ({ store }) => saveWithoutHistory(store)));
    test("2.31 history given ids returns those records' entries, oldest first, and no other record's; an empty list returns none", () =>
      withLibrary({ open }, ({ store }) => historyNarrowsToIds(store)));
    test("2.33 edit applies entries to add to and remove from a list field to the latest stored record: racing additions and removals are all kept, an entry is held once and matched by value, and an absent list is started", () =>
      withLibrary({ open }, ({ store }) => editAddsAndRemovesEntries(store)));
    test("2.34 adding to or removing from a field holding something other than a list, or one the same edit also sets whole, is refused naming the field, with nothing written", () =>
      withLibrary({ open }, ({ store }) => editRefusesListChangesOfNonLists(store)));
    test("2.36 an edit that sets a list whole, or a save over a live record, naming the lists read, is refused naming the record and field, writing nothing, when a stored list differs by value from what was read; when all are the same the lists are replaced", () =>
      withLibrary({ open }, ({ store }) => editRefusesAStaleList(store)));
    test("2.37 an edit that sets or removes whole a stored list holding entries, or a save over a live record holding one, is refused naming the record and field, writing nothing, when it does not name what was read, unless one write holds both it and a read of that record, or the save says it replaces a reading whole", () =>
      withLibrary({ open }, ({ store }) => editRefusesAnUndeclaredList(store)));
  });
}
