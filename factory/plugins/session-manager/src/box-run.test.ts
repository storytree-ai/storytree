import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import * as leases from "@storytree/leases";
import { LeaseOutage } from "@storytree/leases";
import { connect } from "@storytree/library";
import { openLeaseCore, runManagerOnBox } from "./box-run.js";
import { MANAGER_RUN_LEASE, wakesDir } from "./wakes.mjs";
import "./testing/private-home.js";

const now = new Date("2026-12-11T02:15:00.000Z");
const instructions = "---\nname: mint-box-overnight-manager\n---\n\nYou are the SESSION MANAGER.\n";
const unreachable = () => Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" });
const database = { query: async () => ({ rows: [] }), connect: async () => ({}) } as never;

function doors(extra: Record<string, unknown> = {}) {
  const closed: string[] = [];
  const server = { close: async () => { closed.push("server"); } };
  return { closed, server, doors: { locate: () => ({ found: true as const, connect: { url: "postgres://x" } }), connect: async () => server, leasesPool: async () => database, ...extra } };
}

test("2.4 · a library that is not found is a lease outage carrying its message", async () => {
  const { doors: given } = doors({ locate: () => ({ found: false, message: "the app is not running" }) });
  await assert.rejects(openLeaseCore(given as never), (error: Error) => error.name === "LeaseOutage" && /the app is not running/.test(error.message));
});

test("2.4 · a library that cannot be connected to is a lease outage, and any other connection error passes through as it is", async () => {
  await assert.rejects(openLeaseCore(doors({ connect: async () => { throw unreachable(); } }).doors as never), (error: Error) => error.name === "LeaseOutage" && /ECONNREFUSED/.test(error.message));
  const boom = new Error("password authentication failed");
  await assert.rejects(openLeaseCore(doors({ connect: async () => { throw boom; } }).doors as never), (error: unknown) => error === boom);
});

test("2.4 · a lease database that cannot be opened closes the server and rethrows its error, an unreachable one as a lease outage", async () => {
  const boom = new Error("permission denied for database");
  const failed = doors({ leasesPool: async () => { throw boom; } });
  await assert.rejects(openLeaseCore(failed.doors as never), (error: unknown) => error === boom);
  assert.deepEqual(failed.closed, ["server"]);
  const down = doors({ leasesPool: async () => { throw unreachable(); } });
  await assert.rejects(openLeaseCore(down.doors as never), (error: Error) => error.name === "LeaseOutage");
  assert.deepEqual(down.closed, ["server"]);
});

test("2.1 · an opened lease core hands out the lease database and closes the server it opened, once", async () => {
  const opened = doors();
  const core = await openLeaseCore(opened.doors as never);
  assert.equal(core.db, database);
  assert.deepEqual(opened.closed, []);
  await core.close();
  assert.deepEqual(opened.closed, ["server"]);
});

function fakeRunLane(dir: string, exit = 0) {
  const script = path.join(dir, "run-lane.sh");
  writeFileSync(script, `printf '%s\\n' "$PWD" "$@" > "${path.join(dir, "called").replace(/\\/g, "/")}"\nexit ${exit}\n`);
  return ["sh", script];
}

async function onBox(t: TestContext, exit = 0) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via pnpm test");
  const server = await connect({ url });
  const pool = await leases.leasesPool(server);
  const key = `${MANAGER_RUN_LEASE}:test-${randomBytes(6).toString("hex")}`;
  t.after(async () => {
    await pool.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    await server.close();
  });
  const swap = (params?: unknown[]) => params?.map((one) => (one === MANAGER_RUN_LEASE ? key : one));
  const db = {
    connect: async () => {
      const client = await pool.connect();
      return new Proxy(client, { get: (target, name) => (name === "query" ? (sql: string, params?: unknown[]) => target.query(sql, swap(params)) : typeof target[name] === "function" ? target[name].bind(target) : target[name]) });
    },
    query: (sql: string, params?: unknown[]) => pool.query(sql, swap(params)),
  };
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-box-"));
  const closed: string[] = [];
  const open = async () => ({ db, close: async () => { closed.push("closed"); } });
  const base = { instructions, runsDir: path.join(dir, "runs"), runLane: fakeRunLane(dir, exit), repoDir: dir, env: process.env, now, wakes: wakesDir(path.join(dir, "runs")), say: () => {}, open };
  return { leases, pool, key, dir, closed, base, called: path.join(dir, "called"), queue: () => leases.queueOf(pool, key) };
}

test("2.1 · a run that finds the manager-run lease held is told so with exit 0 and starts no engine, its lease core closed", async (t) => {
  const { base, leases, pool, key, called, closed, queue } = await onBox(t);
  const held = await leases.takeLease({ db: pool, key, capacity: 1, policy: "refuse", holder: { reason: "a test's own hold", machine: os.hostname(), pid: process.pid } });
  assert.ok(held);
  for (const kind of ["woken", "scheduled"] as const) {
    const ran = await runManagerOnBox({ ...base, kind });
    assert.equal(ran.code, 0, kind);
    assert.deepEqual(ran.lines, ["session manager run: another run holds the manager-run lease, so none started"], kind);
    assert.equal(existsSync(called), false, kind);
  }
  assert.deepEqual(closed, ["closed", "closed"]);
  assert.deepEqual((await queue()).map((entry: { ticket: string }) => entry.ticket), [held.ticket]);
});

test("2.1 · a run that gets the lease prints how its run ended, exits with the run's own code, lets the lease go and closes its lease core", async (t) => {
  const { base, called, closed, queue } = await onBox(t, 3);
  const ran = await runManagerOnBox({ ...base, kind: "scheduled" });
  assert.equal(ran.code, 3);
  assert.deepEqual(ran.lines, ["session manager run manager-run-2026-12-11T02-15-00-000Z ended 3"]);
  assert.equal(existsSync(called), true);
  assert.deepEqual(closed, ["closed"]);
  assert.deepEqual(await queue(), []);
});

test("2.4 · a woken run whose lease core cannot be opened exits 1 and starts no engine; a scheduled one runs on with its own code", async (t) => {
  const { base, called } = await onBox(t);
  const open = async () => { throw new LeaseOutage(new Error("connect ECONNREFUSED")); };
  const woken = await runManagerOnBox({ ...base, open, kind: "woken" });
  assert.equal(woken.code, 1);
  assert.deepEqual(woken.lines, []);
  assert.equal(existsSync(called), false);
  const scheduled = await runManagerOnBox({ ...base, open, kind: "scheduled" });
  assert.equal(scheduled.code, 0);
  assert.equal(existsSync(called), true);
});

test("2.1 · a run that throws still closes its lease core and lets the lease go", async (t) => {
  const { base, dir, closed, queue } = await onBox(t);
  writeFileSync(path.join(dir, "runs"), "not a folder\n");
  await assert.rejects(runManagerOnBox({ ...base, kind: "scheduled" }));
  assert.deepEqual(closed, ["closed"]);
  assert.deepEqual(await queue(), []);
});
