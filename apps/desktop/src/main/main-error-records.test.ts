import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { restartLimit } from "@storytree/app/updates/restart-limit";
import { connect, type Storytree } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { removeTemp } from "@storytree/test-waits";

import { appLog } from "./app-log.js";
import { askToReportErrors, mainErrorRecords, reportBox } from "./main-error-records.js";
import { logMainErrors, type MainProcess } from "./main-errors.js";
import { logPageErrors, type PageContents } from "./page-errors.js";

function testServerUrl(): string {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  return url;
}

function fakeMain(): { main: MainProcess; fire: (event: "uncaughtException" | "unhandledRejection", reason: unknown) => void } {
  const heard = new Map<string, (reason: unknown) => void>();
  return {
    main: { on: (event: string, listener: (reason: unknown) => void) => { heard.set(event, listener); } },
    fire: (event, reason) => heard.get(event)!(reason),
  };
}

function fakePage() {
  const heard = new Map<string, (...args: never[]) => void>();
  const contents = { on: (event: string, listener: (...args: never[]) => void) => { heard.set(event, listener); } } as unknown as PageContents;
  return {
    contents,
    says: (level: string, message: string, lineNumber: number) =>
      (heard.get("console-message") as (details: object) => void)({ level, message, sourceId: "file:///app/renderer.js", lineNumber }),
    gone: (reason: string, exitCode: number) =>
      (heard.get("render-process-gone") as (event: unknown, details: object) => void)({}, { reason, exitCode }),
  };
}

function failure(stack: string): Error {
  const error = new Error(stack.split("\n")[0]!.replace(/^Error: /, ""));
  error.stack = stack;
  return error;
}

test("9.4 each uncaught main-process exception and unhandled rejection becomes one record in the user's own library, with its stack, build, time and count; a repeat adds to its count, and one before the library opens is recorded once it does", async () => {
  const database = `storytree-app-errors-t-${randomBytes(4).toString("hex")}`;
  const storytree: Storytree = await connect({ url: testServerUrl() });
  try {
    const logged: string[] = [];
    let clock = Date.parse("2026-10-22T10:00:00Z");
    const records = mainErrorRecords({ build: () => "0.3.41", log: line => logged.push(line), now: () => new Date((clock += 1000)), database });
    const { main, fire } = fakeMain();
    logMainErrors(main, { log: line => logged.push(line), ask: async () => "keep-going", restart: () => {}, record: records.record });

    const early = "Error: before the library\n    at start (main.cjs:1:1)";
    fire("uncaughtException", failure(early));
    await records.open(storytree);
    const rejected = "Error: connection reset\n    at read (main.cjs:9:9)";
    fire("unhandledRejection", failure(rejected));
    fire("unhandledRejection", failure(rejected));
    await records.settled();
    fire("unhandledRejection", failure(rejected));
    await records.settled();

    const pool = await storytree.ownDatabase(database);
    const { rows } = await pool.query<{ kind: string; build: string; stack: string; count: number; first_at: Date; last_at: Date }>(
      "SELECT kind, build, stack, count, first_at, last_at FROM main_errors ORDER BY first_at",
    );
    assert.deepEqual(rows.map(({ kind, build, stack, count }) => ({ kind, build, stack, count })), [
      { kind: "uncaught-exception", build: "0.3.41", stack: early, count: 1 },
      { kind: "unhandled-rejection", build: "0.3.41", stack: rejected, count: 3 },
    ]);
    assert.ok(rows[1]!.last_at > rows[1]!.first_at);
    assert.equal(logged.length, 4, "the log still has each error, and nothing else");
  } finally {
    await storytree.close();
    await dropTestDatabases([database]);
  }
});

test("9.5 when the library cannot take the errors, app.log keeps writing them as before, says the library missed them, and nothing more is thrown or rejected", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "main-error-records-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    for (const server of [
      { ownDatabase: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); } },
      { ownDatabase: async () => ({ query: async () => { throw new Error("terminating connection due to administrator command"); } }) },
    ] as unknown as Pick<Storytree, "ownDatabase">[]) {
      const file = path.join(mkdtempSync(path.join(dir, "home-")), "app.log");
      const log = appLog(file);
      const records = mainErrorRecords({ build: () => "0.3.41", log: line => log.write(line) });
      const { main, fire } = fakeMain();
      logMainErrors(main, { log: line => log.write(line), ask: async () => "keep-going", restart: () => {}, record: records.record });

      await records.open(server);
      fire("uncaughtException", new Error("first"));
      await records.settled();
      fire("unhandledRejection", new Error("second"));
      await records.settled();
      await new Promise(resolve => setImmediate(resolve));

      const logged = readFileSync(file, "utf8").split(/^\d{4}-\d\d-\d\dT\S+Z /m).slice(1);
      assert.ok(logged.some(line => /^main process uncaught exception: Error: first\n/.test(line)));
      assert.ok(logged.some(line => /^main process unhandled rejection: Error: second\n/.test(line)));
      assert.ok(logged.some(line => /not (be )?recorded in the library/.test(line)), logged.join("\n"));
    }
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("9.6 while the user's library holds an app error not yet marked submitted, opening the app asks to have their agent submit a GitHub issue; \"It's been submitted\" marks it so and the box stops, and Keep going leaves it asking", async () => {
  const database = `storytree-app-errors-t-${randomBytes(4).toString("hex")}`;
  const storytree: Storytree = await connect({ url: testServerUrl() });
  try {
    const opening = async (answer: "keep-going" | "submitted") => {
      const records = mainErrorRecords({ build: () => "0.3.41", log: () => {}, database });
      await records.open(storytree);
      const asked: { detail: string; buttons: readonly string[]; defaultId: number; cancelId: number }[] = [];
      await askToReportErrors(records, { ask: reportBox(async options => { asked.push(options); return { response: answer === "submitted" ? 1 : 0 }; }) });
      return { records, asked };
    };

    assert.deepEqual((await opening("submitted")).asked, [], "no error, no box");

    const first = await opening("keep-going");
    first.records.record("uncaught-exception", "TypeError: Object has been destroyed\n    at titleWindow (main.cjs:12:3)");
    first.records.record("unhandled-rejection", "Error: connection reset\n    at read (main.cjs:9:9)");
    await first.records.settled();

    const kept = await opening("keep-going");
    assert.equal(kept.asked.length, 1);
    assert.deepEqual(kept.asked[0]!.buttons, ["Keep going", "It's been submitted"]);
    assert.equal(kept.asked[0]!.defaultId, 0);
    assert.equal(kept.asked[0]!.cancelId, 0);
    assert.match(kept.asked[0]!.detail, /ask your agent to submit a GitHub issue on github\.com\/storytree-ai\/storytree/);
    assert.match(kept.asked[0]!.detail, /we'll work on it/);
    assert.match(kept.asked[0]!.detail, /TypeError: Object has been destroyed/);
    assert.match(kept.asked[0]!.detail, /Error: connection reset/);
    assert.doesNotMatch(kept.asked[0]!.detail, /titleWindow/, "only each error's first line");

    assert.equal((await opening("submitted")).asked.length, 1, "Keep going leaves it asking");
    assert.deepEqual((await opening("keep-going")).asked, [], "once submitted, the box stops");

    const pool = await storytree.ownDatabase(database);
    const { rows } = await pool.query<{ submitted: boolean }>("SELECT submitted_at IS NOT NULL AS submitted FROM main_errors");
    assert.deepEqual(rows.map(row => row.submitted), [true, true]);
  } finally {
    await storytree.close();
    await dropTestDatabases([database]);
  }
});

test("1.49 when the app stops restarting itself after five restarts in a row, the stop is recorded as an error in the user's own library and asks to be reported, on an install whose records predate it too", async (t) => {
  const database = `storytree-app-errors-t-${randomBytes(4).toString("hex")}`;
  const dir = mkdtempSync(path.join(tmpdir(), "restart-limit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storytree: Storytree = await connect({ url: testServerUrl() });
  try {
    await storytree.ownDatabase(database, { tables: [
      `CREATE TABLE main_errors (key text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('uncaught-exception', 'unhandled-rejection')),
        build text NOT NULL, stack text NOT NULL, count integer NOT NULL, first_at timestamptz NOT NULL, last_at timestamptz NOT NULL)`,
    ] });
    const logged: string[] = [];
    const records = mainErrorRecords({ build: () => "0.3.41", log: line => logged.push(line), database });
    await records.open(storytree);
    const limit = restartLimit({ file: path.join(dir, "restarts.json"), stopped: message => records.record("restarts-stopped", message) });
    let restarts = 0;
    for (let start = 0; start < 7; start++) if (limit.mayRestart()) restarts++;
    await records.settled();

    assert.equal(restarts, 5);
    assert.deepEqual(logged, [], "the stop is recorded, not dropped");
    const pool = await storytree.ownDatabase(database);
    const { rows } = await pool.query<{ kind: string; count: number }>("SELECT kind, count FROM main_errors");
    assert.deepEqual(rows, [{ kind: "restarts-stopped", count: 2 }], "each refused restart adds to one record");
    const asked = await records.unsubmitted();
    assert.equal(asked.length, 1);
    assert.match(asked[0]!.stack, /stopped restarting itself after 5 restarts in a row/);
  } finally {
    await storytree.close();
    await dropTestDatabases([database]);
  }
});

test("9.8 · each console error of the window's page, and its renderer going away, is one row per kind, build, message and source with its first and last time and count; one before the library opens is written once it does, and the page's ordinary logging makes no row", async () => {
  const database = `storytree-app-errors-t-${randomBytes(4).toString("hex")}`;
  const storytree: Storytree = await connect({ url: testServerUrl() });
  try {
    const logged: string[] = [];
    const time = (second: number) => new Date(Date.UTC(2026, 11, 31, 10, 0, second));
    let second = 0;
    let build = "0.3.41";
    const records = mainErrorRecords({ build: () => build, log: line => logged.push(line), now: () => time(second), database });
    const page = fakePage();
    logPageErrors(page.contents, line => logged.push(line), records.record);
    const failed = "Uncaught TypeError: Cannot read properties of undefined (reading 'id')";
    const refused = "storytree sessions list: reading the arcs failed: Error: connection reset";

    second = 1;
    page.says("error", failed, 812);
    await records.open(storytree);
    second = 2;
    page.says("error", failed, 812);
    second = 3;
    page.says("error", failed, 812);
    await records.settled();
    second = 4;
    page.says("error", failed, 812);
    second = 5;
    page.says("error", failed, 900);
    second = 6;
    page.says("error", refused, 812);
    second = 7;
    page.says("verbose", "tick", 1);
    page.says("info", "drawn", 2);
    page.says("warning", "slow", 3);
    second = 8;
    page.gone("oom", 9);
    await records.settled();
    second = 9;
    page.gone("oom", 9);
    second = 10;
    page.gone("crashed", 133);
    await records.settled();
    build = "0.3.42";
    second = 11;
    page.says("error", failed, 812);
    await records.settled();

    const pool = await storytree.ownDatabase(database);
    const { rows } = await pool.query<{ kind: string; build: string; stack: string; source: string | null; count: number; first_at: Date; last_at: Date }>(
      "SELECT * FROM main_errors ORDER BY first_at",
    );
    const row = (kind: string, running: string, source: string | null, count: number, first: number, last: number) =>
      ({ kind, build: running, source, count, first_at: time(first), last_at: time(last) });
    assert.deepEqual(rows.map(({ kind, build, source, count, first_at, last_at }) => ({ kind, build, source, count, first_at, last_at })), [
      row("page-error", "0.3.41", "file:///app/renderer.js:812", 4, 1, 4),
      row("page-error", "0.3.41", "file:///app/renderer.js:900", 1, 5, 5),
      row("page-error", "0.3.41", "file:///app/renderer.js:812", 1, 6, 6),
      row("renderer-gone", "0.3.41", null, 2, 8, 9),
      row("renderer-gone", "0.3.41", null, 1, 10, 10),
      row("page-error", "0.3.42", "file:///app/renderer.js:812", 1, 11, 11),
    ], logged.join("\n"));
    assert.deepEqual([rows[0]!.stack, rows[1]!.stack, rows[2]!.stack, rows[5]!.stack], [failed, failed, refused, failed]);
    assert.match(rows[3]!.stack, /\boom\b.*\b9\b/);
    assert.match(rows[4]!.stack, /\bcrashed\b.*\b133\b/);
    assert.equal(logged.length, 10, "app.log still has each error, and nothing else");
  } finally {
    await storytree.close();
    await dropTestDatabases([database]);
  }
});

test("9.8 · on a table the earlier release made, window errors are rows too, and the main-process row already there keeps its key and goes on counting", async () => {
  const database = `storytree-app-errors-t-${randomBytes(4).toString("hex")}`;
  const storytree: Storytree = await connect({ url: testServerUrl() });
  try {
    const earlier = await storytree.ownDatabase(database, { tables: [
      `CREATE TABLE IF NOT EXISTS main_errors (
        key      text PRIMARY KEY,
        kind     text NOT NULL CHECK (kind IN ('uncaught-exception', 'unhandled-rejection')),
        build    text NOT NULL,
        stack    text NOT NULL,
        count    integer NOT NULL,
        first_at timestamptz NOT NULL,
        last_at  timestamptz NOT NULL
      )`,
      "ALTER TABLE main_errors ADD COLUMN IF NOT EXISTS submitted_at timestamptz",
      "ALTER TABLE main_errors DROP CONSTRAINT IF EXISTS main_errors_kind_check",
      "ALTER TABLE main_errors ADD CONSTRAINT main_errors_kind_check CHECK (kind IN ('uncaught-exception', 'unhandled-rejection', 'restarts-stopped'))",
    ] });
    const stack = "TypeError: Object has been destroyed\n    at titleWindow (main.cjs:12:3)";
    const key = "433143e98433a10e210314b68b90234d892c9b8ad027214ebcf55fd4637bcb24";
    await earlier.query(
      "INSERT INTO main_errors (key, kind, build, stack, count, first_at, last_at) VALUES ($1, 'uncaught-exception', '0.3.41', $2, 4, '2026-11-01T10:00:00Z', '2026-11-02T10:00:00Z')",
      [key, stack],
    );
    const logged: string[] = [];
    const records = mainErrorRecords({ build: () => "0.3.41", log: line => logged.push(line), database });
    await records.open(storytree);
    records.record("uncaught-exception", stack);
    await records.settled();
    const page = fakePage();
    logPageErrors(page.contents, () => {}, records.record);
    page.says("error", "Uncaught ReferenceError: globe is not defined", 40);
    await records.settled();

    const { rows } = await earlier.query<{ key: string; kind: string; source: string | null; count: number }>(
      "SELECT * FROM main_errors ORDER BY first_at",
    );
    assert.deepEqual(rows.map(({ kind, source, count }) => ({ kind, source, count })), [
      { kind: "uncaught-exception", source: null, count: 5 },
      { kind: "page-error", source: "file:///app/renderer.js:40", count: 1 },
    ], logged.join("\n"));
    assert.equal(rows[0]!.key, key);
  } finally {
    await storytree.close();
    await dropTestDatabases([database]);
  }
});

test("9.5 · when the library cannot take a window error, app.log keeps it, says the library missed it, and nothing more is thrown or rejected", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "page-error-records-"));
  t.after(() => removeTemp(dir));
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    for (const { server, missed } of [
      {
        server: { ownDatabase: async () => ({ query: async () => { throw new Error("terminating connection due to administrator command"); } }) },
        missed: [/^app errors not recorded in the library \(1\): terminating connection/, /^app errors not recorded in the library \(1\): terminating connection/],
      },
      {
        server: { ownDatabase: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); } },
        missed: [/^app errors will not be recorded in the library: connect ECONNREFUSED/],
      },
    ] as unknown as { server: Pick<Storytree, "ownDatabase">; missed: RegExp[] }[]) {
      const file = path.join(mkdtempSync(path.join(dir, "home-")), "app.log");
      const log = appLog(file);
      const records = mainErrorRecords({ build: () => "0.3.41", log: line => log.write(line) });
      const page = fakePage();
      logPageErrors(page.contents, line => log.write(line), records.record);

      await records.open(server);
      page.says("error", "Uncaught Error: first", 812);
      await records.settled();
      page.gone("oom", 9);
      await records.settled();
      await new Promise(resolve => setImmediate(resolve));

      const logged = readFileSync(file, "utf8").split(/^\d{4}-\d\d-\d\dT\S+Z /m).slice(1).map(line => line.replace(/\n$/, ""));
      assert.ok(logged.includes("page error (file:///app/renderer.js:812): Uncaught Error: first"), logged.join("\n"));
      assert.ok(logged.includes("page's renderer gone: oom (exit code 9)"), logged.join("\n"));
      const said = logged.filter(line => !line.startsWith("page"));
      assert.equal(said.length, missed.length, logged.join("\n"));
      missed.forEach((line, index) => assert.match(said[index]!, line));
    }
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("9.6 · window errors waiting in the table never make the box appear; beside main-process errors, only those are listed and marked submitted", async () => {
  const database = `storytree-app-errors-t-${randomBytes(4).toString("hex")}`;
  const storytree: Storytree = await connect({ url: testServerUrl() });
  try {
    const logged: string[] = [];
    const opening = async () => {
      const records = mainErrorRecords({ build: () => "0.3.41", log: line => logged.push(line), database });
      await records.open(storytree);
      const asked: { message: string; detail: string }[] = [];
      await askToReportErrors(records, { ask: async message => { asked.push(message); return "submitted"; } });
      return { records, asked };
    };

    const first = await opening();
    first.records.record("page-error", "Uncaught ReferenceError: globe is not defined", "file:///app/renderer.js:40");
    first.records.record("renderer-gone", "oom (exit code 9)");
    await first.records.settled();
    const pool = await storytree.ownDatabase(database);
    const state = async () => (await pool.query<{ kind: string; submitted: boolean }>(
      'SELECT kind, submitted_at IS NOT NULL AS submitted FROM main_errors ORDER BY kind COLLATE "C"',
    )).rows;
    assert.deepEqual(await state(), [
      { kind: "page-error", submitted: false },
      { kind: "renderer-gone", submitted: false },
    ], logged.join("\n"));

    const second = await opening();
    assert.deepEqual(second.asked, [], "only window errors wait, so no box");

    second.records.record("uncaught-exception", "TypeError: Object has been destroyed\n    at titleWindow (main.cjs:12:3)");
    second.records.record("unhandled-rejection", "Error: connection reset\n    at read (main.cjs:9:9)");
    second.records.record("restarts-stopped", "storytree stopped restarting itself after 5 restarts in a row");
    await second.records.settled();

    const third = await opening();
    assert.equal(third.asked.length, 1);
    assert.match(third.asked[0]!.message, /^3 things went wrong/);
    assert.deepEqual(third.asked[0]!.detail.split("What went wrong:\n")[1]!.split("\n").sort(), [
      "- Error: connection reset",
      "- TypeError: Object has been destroyed",
      "- storytree stopped restarting itself after 5 restarts in a row",
    ]);
    assert.deepEqual(await state(), [
      { kind: "page-error", submitted: false },
      { kind: "renderer-gone", submitted: false },
      { kind: "restarts-stopped", submitted: true },
      { kind: "uncaught-exception", submitted: true },
      { kind: "unhandled-rejection", submitted: true },
    ]);
    assert.deepEqual((await opening()).asked, [], "the window errors left unmarked still do not ask");
  } finally {
    await storytree.close();
    await dropTestDatabases([database]);
  }
});
