import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { leasesPool } from "@storytree/leases";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { leaseOpener, unreachableLeases, unreachableLibrary } from "./fixtures/leases.mjs";

const testLine = () => import("./test-line.mjs");
const nowhere = { STORYTREE_HOME: "/storytree-home" };

test("30.12 · the line counts the live tickets waiting on the heavy-run lock's own key, heavy-runs:<hostname>:<storytree home>: not its holder, not a waiter whose process has gone, not another machine's or home's, and reading changes no ticket", async (t) => {
  const userHome = await mkdtemp(join(tmpdir(), "test-line-"));
  t.after(() => removeTemp(userHome));
  const home = join(userHome, ".storytree", "0.3");
  const server = await connect({ url: process.env.STORYTREE_TEST_PG_URL });
  const db = await leasesPool(server);
  const key = `heavy-runs:${hostname()}:${home}`;
  const others = [`heavy-runs:another-machine:${home}`, `heavy-runs:${hostname()}:${home}-other`];
  const keys = [key, ...others];
  t.after(async () => {
    await db.query("DELETE FROM lease_tickets WHERE key = ANY($1)", [keys]);
    await server.close();
  });
  const tickets = async () => (await db.query("SELECT ticket, key, reason, machine, pid, held_at FROM lease_tickets WHERE key = ANY($1) ORDER BY ticket", [keys])).rows;
  const add = (to, pid, held = false) => db.query(`INSERT INTO lease_tickets (key, reason, machine, pid, held_at) VALUES ($1, '{}', $2, $3, ${held ? "now()" : "NULL"})`, [to, hostname(), pid]);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  await add(key, process.pid, true);
  await add(key, process.pid);
  await add(key, process.pid);
  await add(key, gone);
  for (const other of others) await add(other, process.pid);
  const before = await tickets();
  assert.equal(before.length, 6);

  const leases = leaseOpener(t);
  const { readTestLine } = await testLine();
  assert.deepEqual(await readTestLine({ limit: 2, env: { STORYTREE_HOME: home }, home: "/another-home", leases }), { waiting: 2, limit: 2, holds: true });
  assert.deepEqual(await readTestLine({ limit: 3, env: {}, home: userHome, leases }), { waiting: 2, limit: 3, holds: false },
    "with no STORYTREE_HOME the home's .storytree/0.3 is the storytree home, and one fewer than the set length holds nothing");
  assert.deepEqual(await tickets(), before);
});

test("30.13 · a lease record that refuses or fails reads as unread with the first line of why, never a throw, and what was opened is closed", async () => {
  const { readTestLine } = await testLine();
  const read = (leases) => readTestLine({ limit: 1, env: nowhere, leases });
  for (const leases of [unreachableLibrary, unreachableLeases]) {
    const line = await read(leases);
    assert.deepEqual(Object.keys(line), ["unread"]);
    assert.match(line.unread, /ECONNREFUSED 127\.0\.0\.1:1/);
  }
  assert.deepEqual(await read(async () => { throw new Error("the lease tables are gone\nat the second line"); }), { unread: "the lease tables are gone" });
  let closed = 0;
  assert.deepEqual(await read(async () => ({ db: { query: async () => { throw new Error("relation lease_tickets does not exist"); } }, close: async () => { closed += 1; } })),
    { unread: "relation lease_tickets does not exist" });
  assert.equal(closed, 1);
});

test("30.13 · a lease record that gives no answer is unread after 10 seconds, and not before", { timeout: 30_000 }, async (t) => {
  const { readTestLine } = await testLine();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let line, asked;
  const opening = new Promise((called) => { asked = called; });
  const reading = readTestLine({ limit: 1, env: nowhere, leases: () => { asked(); return new Promise(() => {}); } }).then((read) => { line = read; });
  await opening;
  t.mock.timers.tick(9_999);
  await new Promise((go) => setImmediate(go));
  assert.equal(line, undefined);
  t.mock.timers.tick(1);
  await reading;
  assert.deepEqual(Object.keys(line), ["unread"]);
  assert.match(line.unread, /\S/);
});

test("30.13 · a lease record that answers its query never, or opens too late, is unread after the time given, and what it opened is closed", { timeout: 30_000 }, async () => {
  const { readTestLine } = await testLine();
  let closed = 0;
  const close = async () => { closed += 1; };
  const silent = await readTestLine({ limit: 1, env: nowhere, timeoutMs: 20, leases: async () => ({ db: { query: () => new Promise(() => {}) }, close }) });
  assert.deepEqual(Object.keys(silent), ["unread"]);
  await waitUntil(() => closed === 1, 5_000, "the handle whose query never answered closed");

  let arrive;
  const late = await readTestLine({ limit: 1, env: nowhere, timeoutMs: 20, leases: () => new Promise((open) => { arrive = open; }) });
  assert.deepEqual(Object.keys(late), ["unread"]);
  arrive({ db: { query: async () => ({ rows: [] }) }, close });
  await waitUntil(() => closed === 2, 5_000, "the late handle closed");
});
