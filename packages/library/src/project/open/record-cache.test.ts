import assert from "node:assert/strict";
import type { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { removeTemp } from "@storytree/test-waits";
import type { Pool, PoolClient } from "pg";

import type { RecordEnvelope } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName, withCountedProject } from "../../testing/pg.js";
import type { Project } from "../index.js";
import { connect } from "./storytree.js";

const BODY = "words ".repeat(170);

async function seed(project: Project, count: number): Promise<void> {
  for (let index = 0; index < count; index++) {
    await project.transactions.save({ id: `note_${String(index).padStart(4, "0")}`, type: "note", fields: { title: `Note ${index}`, body: BODY } });
  }
}

async function reopen(project: Project, recordCache: string | null): Promise<{ again: Project; close: () => Promise<void> }> {
  const server = await connect({ url: project.pool.options.connectionString! }, { recordCache });
  const again = await server.openProject(project.name, { create: false });
  return { again, close: () => server.close() };
}

async function withCacheFolder(body: (file: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), "storytree-records-"));
  try {
    await body(path.join(folder, "records.sqlite"));
  } finally {
    await removeTemp(folder);
  }
}

function notes(from: number, to: number, title: string, history = true) {
  return Array.from({ length: to - from }, (_, index) => ({
    id: `note_${String(from + index).padStart(4, "0")}`, type: "note", fields: { title }, history,
  }));
}

async function keepCopy(project: Project, file: string): Promise<void> {
  const { again, close } = await reopen(project, file);
  try {
    await again.transactions.list("note");
  } finally {
    await close();
  }
}

function rowsByStatement(pool: Pool): number[] {
  const statements: number[] = [];
  const watched = new WeakSet<PoolClient>();
  pool.on("acquire", (client) => {
    if (watched.has(client)) return;
    watched.add(client);
    const { connection } = client as unknown as { connection: EventEmitter };
    let rows = 0;
    connection.on("dataRow", () => { rows += 1; });
    connection.on("commandComplete", () => {
      statements.push(rows);
      rows = 0;
    });
  });
  return statements;
}

function changesIn(statements: readonly number[]): number {
  return statements.filter((rows) => rows > 1).reduce((sum, rows) => sum + rows, 0);
}

function apart(copy: readonly RecordEnvelope[], library: readonly RecordEnvelope[]): string[] {
  const held = new Map(copy.map((record) => [record.id, record]));
  const wanted = new Set(library.map(({ id }) => id));
  return [
    ...library.filter((record) => !isDeepStrictEqual(held.get(record.id), record)).map(({ id }) => id),
    ...copy.filter(({ id }) => !wanted.has(id)).map(({ id }) => id),
  ];
}

type Query = (...args: unknown[]) => Promise<{ rows: unknown[] }>;

function aroundQueries(pool: Pool, around: (run: () => Promise<{ rows: unknown[] }>) => Promise<{ rows: unknown[] }>): () => void {
  const query = (pool.query as unknown as Query).bind(pool);
  (pool as unknown as { query: Query }).query = (...args) => around(() => query(...args));
  return () => { Reflect.deleteProperty(pool, "query"); };
}

async function readOnePartThenFail(project: Project): Promise<number> {
  let part = 0;
  let cut = false;
  const restore = aroundQueries(project.pool, async (run) => {
    if (part > 0) {
      cut = true;
      throw new Error("the server went away");
    }
    const result = await run();
    if (result.rows.length > 1) part = result.rows.length;
    return result;
  });
  try {
    await project.transactions.list("note").catch((error: unknown) => {
      if (!cut) throw error;
    });
  } finally {
    restore();
  }
  assert.ok(cut, `one read brought back ${part} changes and nothing was asked for after it, so there was no finished part to keep`);
  return part;
}

test("1.31 · a second identical read with nothing changed takes under 4 KB from the server, from the machine's own copy", async () => {
  await withCacheFolder(async (file) => {
    await withCountedProject(async (project, received) => {
      await seed(project, 150);
      const { again, close } = await reopen(project, file);
      try {
        const first = await again.transactions.list("note");
        assert.equal(first.length, 150);
        const before = received();
        const second = await again.transactions.list("note");
        const one = await again.transactions.get("note_0042");
        const taken = received() - before;
        assert.deepEqual(second, first);
        assert.deepEqual(one, await project.transactions.get("note_0042"));
        assert.ok(taken < 4096, `the second read took ${taken} bytes from the server`);
      } finally {
        await close();
      }
      const { again: later, close: closeLater } = await reopen(project, file);
      try {
        const before = received();
        assert.equal((await later.transactions.list("note")).length, 150);
        const taken = received() - before;
        assert.ok(taken < 4096, `a later process's first read took ${taken} bytes from the server`);
      } finally {
        await closeLater();
      }
    });
  });
});

test("1.32 · a cached read sees every change committed before it, by this connection or any other, retirements included", async () => {
  await withCacheFolder(async (file) => {
    await withCountedProject(async (project) => {
      await seed(project, 3);
      const { again, close } = await reopen(project, file);
      try {
        assert.equal((await again.transactions.list("note")).length, 3);
        await project.transactions.edit({ id: "note_0000", fields: { title: "Edited elsewhere" } });
        await project.transactions.retire({ id: "note_0001", reason: "gone" });
        await project.transactions.save({ id: "note_0009", type: "note", fields: { title: "Made elsewhere" } });
        assert.equal((await again.transactions.get("note_0000"))?.fields.title, "Edited elsewhere");
        assert.equal(await again.transactions.get("note_0001"), null);
        assert.deepEqual((await again.transactions.list("note")).map(({ id }) => id), ["note_0000", "note_0002", "note_0009"]);
        await again.transactions.edit({ id: "note_0002", fields: { title: "Edited here" } });
        assert.equal((await again.transactions.get("note_0002"))?.fields.title, "Edited here");
        assert.deepEqual(
          await again.transactions.list("note", { where: { title: "Edited here" }, projection: { version: 1, fields: ["title"] } }),
          await project.transactions.list("note", { where: { title: "Edited here" }, projection: { version: 1, fields: ["title"] } }),
        );
      } finally {
        await close();
      }
    });
  });
});

for (const way of ["save", "saveAll"] as const) {
  test(`1.32 · a cached read sees a record re-written by ${way} with history: false, the latest fields and the same updatedAt as a direct read, by the other connection or this one`, async () => {
    await withCacheFolder(async (file) => {
      await withCountedProject(async (project) => {
        await seed(project, 2);
        const { again, close } = await reopen(project, file);
        try {
          const quietly = (writer: Project, title: string) => way === "save"
            ? writer.transactions.save({ id: "note_0001", type: "note", fields: { title }, history: false })
            : writer.transactions.saveAll([{ id: "note_0001", type: "note", fields: { title }, history: false }]);
          assert.equal((await again.transactions.list("note")).length, 2);
          for (const [writer, title] of [[project, "Quiet one"], [project, "Quiet two"], [again, "Quiet three"], [project, "Quiet four"]] as const) {
            await quietly(writer, title);
            const direct = await project.transactions.get("note_0001");
            assert.equal(direct?.fields.title, title);
            const got = await again.transactions.get("note_0001");
            assert.equal(got?.fields.title, title, `get saw ${JSON.stringify(got?.fields.title)} after a quiet ${way} of ${title}`);
            assert.equal(got?.updatedAt, direct?.updatedAt);
            const listed = (await again.transactions.list("note")).find(({ id }) => id === "note_0001");
            assert.equal(listed?.fields.title, title, `list saw ${JSON.stringify(listed?.fields.title)} after a quiet ${way} of ${title}`);
            assert.equal(listed?.updatedAt, direct?.updatedAt);
          }
        } finally {
          await close();
        }
      });
    });
  });
}

test("1.33 · a cached read inside inOneWrite sees that write's own changes, and an unusable cache leaves reads to the server", async () => {
  await withCacheFolder(async (file) => {
    await withCountedProject(async (project) => {
      await seed(project, 2);
      const { again, close } = await reopen(project, file);
      try {
        await again.transactions.list("note");
        const seen = await again.transactions.inOneWrite(async () => {
          await again.transactions.save({ id: "note_0005", type: "note", fields: { title: "Not yet committed" } });
          return [await again.transactions.get("note_0005"), (await again.transactions.list("note")).length] as const;
        });
        assert.equal(seen[0]?.fields.title, "Not yet committed");
        assert.equal(seen[1], 3);
      } finally {
        await close();
      }
    });
  });
  await withCacheFolder(async (file) => {
    await withCountedProject(async (project) => {
      await seed(project, 2);
      const { again, close } = await reopen(project, file);
      try {
        await again.transactions.list("note");
        const broken = new DatabaseSync(file);
        broken.exec("DROP TABLE record_v1");
        broken.close();
        assert.deepEqual(await again.transactions.get("note_0001"), await project.transactions.get("note_0001"));
        assert.deepEqual(await again.transactions.list("note"), await project.transactions.list("note"));
      } finally {
        await close();
      }
    });
  });
  await withCacheFolder(async (file) => {
    await mkdir(file, { recursive: true });
    await withCountedProject(async (project) => {
      await seed(project, 2);
      const { again, close } = await reopen(project, file);
      try {
        assert.deepEqual(await again.transactions.list("note"), await project.transactions.list("note"));
        assert.deepEqual(await again.transactions.get("note_0001"), await project.transactions.get("note_0001"));
      } finally {
        await close();
      }
    });
  });
});

test("1.31 · by default a shared library keeps the copy in the storytree home, and a throwaway one, or one under a test run, keeps none", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "storytree-home-"));
  const saved = { home: process.env.STORYTREE_HOME, test: process.env.STORYTREE_TEST_PG_URL };
  const url = testServerUrl();
  const name = uniqueProjectName();
  const file = path.join(home, "records.sqlite");
  const readOnce = async (seams: { sharedLibrary?: boolean }) => {
    const server = await connect({ url }, { ...seams, schemaMerged: () => ({ merged: true }) });
    try {
      await (await server.openProject(name)).transactions.list("note");
    } finally {
      await server.close();
    }
  };
  try {
    process.env.STORYTREE_HOME = home;
    await readOnce({});
    assert.equal(existsSync(file), false, "a throwaway library kept a copy");
    await readOnce({ sharedLibrary: true });
    assert.equal(existsSync(file), false, "a shared library under a test run kept a copy");
    delete process.env.STORYTREE_TEST_PG_URL;
    await readOnce({ sharedLibrary: true });
    assert.equal(existsSync(file), true, "a shared library kept no copy in the storytree home");
  } finally {
    for (const [key, value] of [["STORYTREE_HOME", saved.home], ["STORYTREE_TEST_PG_URL", saved.test]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await dropTestDatabases([`storytree_${name}`]);
    await removeTemp(home);
  }
});

for (const marksQuiet of [true, false]) {
  const library = marksQuiet ? "re-writes with history: false among them" : "in a library that cannot mark a quiet re-write";
  test(`1.57 · a copy over 1,200 changes behind, ${library}, is brought up to date in reads of at most 500 changes each and ends with the library's own records`, async () => {
    await withCacheFolder(async (file) => {
      await withCountedProject(async (project) => {
        if (!marksQuiet) await project.pool.query("ALTER TABLE record DROP COLUMN quiet_seq");
        await project.transactions.saveAll(notes(0, 1300, "seeded"));
        await keepCopy(project, file);

        await project.transactions.saveAll(notes(0, 600, "edited"));
        await project.transactions.saveAll(notes(600, 601, "edited before a quiet re-write"));
        await project.transactions.saveAll(notes(600, 601, "re-written quietly after its edit", !marksQuiet));
        for (let start = 1200; start >= 700; start -= 100) {
          await project.transactions.saveAll(notes(start, start + 100, "re-written quietly", !marksQuiet));
        }
        for (const index of [0, 250, 499, 500, 599, 601, 700, 1299]) {
          await project.transactions.retire({ id: `note_${String(index).padStart(4, "0")}`, reason: "gone" });
        }
        await project.transactions.saveAll(notes(1300, 1310, "made while away"));

        const { again, close } = await reopen(project, file);
        try {
          const statements = rowsByStatement(again.pool);
          const copy = await again.transactions.list("note");
          const direct = await project.transactions.list("note");
          assert.equal(direct.length, 1302);
          assert.deepEqual(apart(copy, direct), []);
          const most = Math.max(...statements);
          assert.ok(most <= 500, `one read brought back ${most} changes`);
          assert.ok(changesIn(statements) >= 1200, `the reads seen brought back ${changesIn(statements)} rows, too few to hold every change`);
        } finally {
          await close();
        }
      });
    });
  });
}

for (const cutShort of [false, true]) {
  const outcome = cutShort
    ? "kept only one part of the catch-up leaves the slow read to go on and end with the library's own records"
    : "brought the shared copy up to date does not put an older record back over a newer one";
  test(`1.57 · a part that arrives after another connection has ${outcome}`, async () => {
    await withCacheFolder(async (file) => {
      await withCountedProject(async (project) => {
        await project.transactions.saveAll(notes(0, 10, "seeded"));
        const slow = await reopen(project, file);
        const other = await reopen(project, file);
        try {
          await slow.again.transactions.list("note");
          await other.again.transactions.list("note");
          await project.transactions.saveAll(notes(0, 1, "older"));
          await project.transactions.saveAll(notes(10, 610, "made while away"));

          let arrived!: () => void;
          let deliver!: () => void;
          const held = new Promise<void>((resolve) => { arrived = resolve; });
          const released = new Promise<void>((resolve) => { deliver = resolve; });
          let holding = true;
          const restore = aroundQueries(slow.again.pool, async (run) => {
            const result = await run();
            if (holding && result.rows.length > 1) {
              holding = false;
              arrived();
              await released;
            }
            return result;
          });
          try {
            const late = slow.again.transactions.list("note");
            await Promise.race([held, late.then(() => assert.fail("the slow read finished without reading any changes"))]);
            await project.transactions.saveAll(notes(0, 1, "newer"));
            if (cutShort) {
              const kept = await readOnePartThenFail(other.again);
              assert.ok(kept < 602, `the other connection's one part held all ${kept} changes, so nothing was left to go on with`);
            } else {
              assert.equal((await other.again.transactions.get("note_0000"))?.fields.title, "newer");
            }
            deliver();
            const direct = await project.transactions.list("note");
            assert.deepEqual(apart(await late, direct), []);
            assert.deepEqual(apart(await other.again.transactions.list("note"), direct), []);
          } finally {
            deliver();
            restore();
          }
        } finally {
          await slow.close();
          await other.close();
        }
      });
    });
  });
}

test("1.58 · a catch-up cut short keeps the parts it finished: the next read in the same process goes on from there, and a later process reads only the changes left", async () => {
  await withCacheFolder(async (file) => {
    await withCountedProject(async (project) => {
      await project.transactions.saveAll(notes(0, 1200, "seeded"));
      await keepCopy(project, file);
      await project.transactions.saveAll(notes(0, 1200, "edited"));

      let first = 0;
      let second = 0;
      const { again, close } = await reopen(project, file);
      try {
        first = await readOnePartThenFail(again);
        second = await readOnePartThenFail(again);
      } finally {
        await close();
      }

      const { again: later, close: closeLater } = await reopen(project, file);
      try {
        const statements = rowsByStatement(later.pool);
        const copy = await later.transactions.list("note");
        assert.deepEqual(apart(copy, await project.transactions.list("note")), []);
        assert.equal(changesIn(statements), 1200 - first - second, `after parts of ${first} and ${second}, a later process read ${changesIn(statements)} changes`);
      } finally {
        await closeLater();
      }
    });
  });
});
