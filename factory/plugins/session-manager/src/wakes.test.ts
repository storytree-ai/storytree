import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import * as leases from "@storytree/leases";
import { LeaseOutage } from "@storytree/leases";
import { connect } from "@storytree/library";
import * as manager from "./run.js";
import "./testing/private-home.js";

const now = new Date("2026-12-11T02:15:00.000Z");
const instructions = "---\nname: mint-box-overnight-manager\n---\n\nYou are the SESSION MANAGER.\n";
const wakesModule = (): Promise<any> => import("./wakes.mjs");

function fakeRunLane(dir: string, exit = 0) {
  const script = path.join(dir, "run-lane.sh");
  writeFileSync(script, `printf '%s\\n' "$PWD" "$@" > "${path.join(dir, "called").replace(/\\/g, "/")}"\nexit ${exit}\n`);
  return ["sh", script];
}

async function machine(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-wakes-"));
  const { wakesDir } = await wakesModule();
  const runsDir = path.join(dir, "runs");
  const base = { instructions, runsDir, runLane: fakeRunLane(dir), repoDir: dir, env: process.env, now, wakes: wakesDir(runsDir), say: () => {} };
  return { dir, runsDir, base, called: path.join(dir, "called") };
}

const grant = (released: string[] = []) => async () => ({ release: async () => { released.push("released"); } });

async function leaseCore(t: TestContext) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via pnpm test");
  const { MANAGER_RUN_LEASE } = await wakesModule();
  const server = await connect({ url });
  const db = await leases.leasesPool(server);
  const key = `${MANAGER_RUN_LEASE}:test-${randomBytes(6).toString("hex")}`;
  t.after(async () => {
    await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    await server.close();
  });
  const holder = { reason: "a test's own holder", machine: os.hostname(), pid: process.pid };
  return { db, key, leases, holder, queue: () => leases.queueOf(db, key) };
}

test("2.1 · a second taker of the manager-run lease, woken or scheduled, is refused and starts no engine, and the lease is let go only after the run's engine ended", async (t) => {
  const { base, called } = await machine(t);
  const { db, key, leases, holder, queue } = await leaseCore(t);
  const held = await leases.takeLease({ db, key, capacity: 1, policy: "refuse", holder });
  assert.ok(held, "the test's own hold on the lease was refused");
  for (const kind of ["woken", "scheduled"] as const) {
    const refused = await manager.managedRun({ ...base, kind, take: manager.managerRunLease({ db, key, kind }) });
    assert.equal(refused.refused, true, `a ${kind} run took a lease that is held`);
    assert.equal(existsSync(called), false, `a ${kind} run started an engine while the lease was held`);
    assert.deepEqual((await queue()).map((entry: { ticket: string }) => entry.ticket), [held.ticket], `a refused ${kind} run left a ticket in the queue`);
  }
  await held.release();

  const real = manager.managerRunLease({ db, key, kind: "scheduled" });
  let atRelease: { ticket: string; heldAt: unknown }[] = [];
  let engineRanByRelease = false;
  const observing = async () => {
    const lease = await real();
    assert.ok(lease, "a free lease was refused");
    return { release: async () => {
      engineRanByRelease = existsSync(called);
      atRelease = await queue();
      await lease.release();
    } };
  };
  const ran = await manager.managedRun({ ...base, kind: "scheduled", take: observing });
  assert.equal(ran.code, 0);
  assert.equal(ran.refused, undefined);
  assert.equal(engineRanByRelease, true, "the lease was let go before the engine ran");
  assert.equal(atRelease.length, 1, "the lease was not held while the run ended");
  assert.ok(atRelease[0]!.heldAt, "the run's ticket was queued, not holding the lease");
  assert.deepEqual(await queue(), [], "the run that ended left the lease held");
});

test("2.1 · a run that throws still lets the manager-run lease go", async (t) => {
  const { dir, base } = await machine(t);
  const { db, key, queue } = await leaseCore(t);
  writeFileSync(path.join(dir, "runs"), "not a folder\n");
  await assert.rejects(manager.managedRun({ ...base, kind: "scheduled", take: manager.managerRunLease({ db, key, kind: "scheduled" }) }));
  assert.deepEqual(await queue(), []);
});

test("2.1 · the lease a run takes is the manager-run lease key, which voice and the watcher name too", async () => {
  const { MANAGER_RUN_LEASE } = await wakesModule();
  const inserted: unknown[][] = [];
  const db = { connect: async () => ({
    on: () => {},
    off: () => {},
    release: () => {},
    query: async (sql: string, params: unknown[]) => {
      if (/^INSERT INTO lease_tickets/.test(sql)) {
        inserted.push(params);
        throw new Error("stop after the insert");
      }
      return { rows: [] };
    },
  }) };
  await assert.rejects(manager.managerRunLease({ db, kind: "woken" })(), /stop after the insert/);
  assert.equal(inserted[0]![0], MANAGER_RUN_LEASE);
});

test("2.2 · wakes are written down, taken in time order once, and two written in the same millisecond are both kept", async (t) => {
  const { dir } = await machine(t);
  const { wakesDir, recordWake, takeWakes } = await wakesModule();
  assert.equal(wakesDir(path.join(dir, "runs")), path.join(dir, "runs", "wakes"));
  const wakes = wakesDir(path.join(dir, "runs"));
  recordWake(wakes, { reason: "PR #2 holds b", at: "2026-12-11T01:00:05.000Z" });
  recordWake(wakes, { reason: "PR #1 holds a", at: "2026-12-11T01:00:00.000Z" });
  recordWake(wakes, { reason: "PR #3 holds c", at: "2026-12-11T01:00:05.000Z" });
  const taken = await takeWakes(wakes);
  assert.equal(taken[0].reason, "PR #1 holds a");
  assert.deepEqual(taken.slice(1).map((wake: { reason: string }) => wake.reason).sort(), ["PR #2 holds b", "PR #3 holds c"]);
  assert.deepEqual(taken.map((wake: { at: string }) => new Date(wake.at).toISOString()), ["2026-12-11T01:00:00.000Z", "2026-12-11T01:00:05.000Z", "2026-12-11T01:00:05.000Z"]);
  assert.deepEqual(await takeWakes(wakes), [], "a wake was taken twice");
});

test("2.2 · a wake refused the lease stays written down, the next run's brief carries every wake with its time and reason in time order, and the run after it carries none", async (t) => {
  const { base, called } = await machine(t);
  const { recordWake } = await wakesModule();
  recordWake(base.wakes, { reason: "PR #1720 holds capability_x; waiting: increment_a", at: "2026-12-11T01:30:00.000Z" });
  recordWake(base.wakes, { reason: "PR #1699 holds capability_y; waiting: increment_b", at: "2026-12-11T01:10:00.000Z" });

  const refused = await manager.managedRun({ ...base, kind: "woken", take: async () => undefined });
  assert.equal(refused.refused, true);
  assert.equal(existsSync(called), false);

  const next = await manager.managedRun({ ...base, kind: "scheduled", take: grant() });
  const brief = readFileSync(next.files!.brief, "utf8");
  const start = brief.search(/^[^\w\n\r\u2028\u2029]*WAKES\b/m);
  assert.notEqual(start, -1, `the brief has no WAKES section:\n${brief}`);
  const section = brief.slice(start);
  const order = ["2026-12-11T01:10:00.000Z", "PR #1699 holds capability_y; waiting: increment_b", "2026-12-11T01:30:00.000Z", "PR #1720 holds capability_x; waiting: increment_a"].map((text) => section.indexOf(text));
  assert.ok(order.every((at) => at >= 0), `a wake's time or reason is missing from the section:\n${section}`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the wakes are not in time order, each time before its reason");

  const after = await manager.managedRun({ ...base, kind: "scheduled", now: new Date(now.getTime() + 3_600_000), take: grant() });
  const later = readFileSync(after.files!.brief, "utf8");
  assert.doesNotMatch(later, /^[^\w\n\r\u2028\u2029]*WAKES\b/m);
  assert.doesNotMatch(later, /PR #1720|PR #1699/);
});

test("2.3 · a woken run's brief opens saying the watcher woke it, a scheduled run's saying it is scheduled", async (t) => {
  const { base } = await machine(t);
  const woken = await manager.managedRun({ ...base, kind: "woken", take: grant() });
  assert.ok(readFileSync(woken.files!.brief, "utf8").startsWith("# A session manager run on the Mint box, woken by the watcher (2026-12-11T02:15:00.000Z)\n"));
  const scheduled = await manager.managedRun({ ...base, kind: "scheduled", now: new Date(now.getTime() + 60_000), take: grant() });
  assert.ok(readFileSync(scheduled.files!.brief, "utf8").startsWith("# A scheduled session manager run on the Mint box (2026-12-11T02:16:00.000Z)\n"));
});

test("2.4 · a scheduled run whose lease core cannot be reached still runs, saying so in its log and through say", async (t) => {
  const { base, called } = await machine(t);
  const said: string[] = [];
  const unreachable = { connect: async () => { throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }); } };
  const ran = await manager.managedRun({ ...base, kind: "scheduled", say: (line: string) => said.push(line), take: manager.managerRunLease({ db: unreachable, kind: "scheduled" }) });
  assert.equal(ran.code, 0);
  assert.equal(existsSync(called), true, "the scheduled run did not start its engine with the lease core down");
  assert.ok(said.some((line) => /lease/i.test(line)), `nothing said about the lease: ${JSON.stringify(said)}`);
  assert.match(readFileSync(ran.files!.log, "utf8"), /lease/i);
});

test("2.4 · a woken run whose lease core cannot be reached starts no engine and leaves its wake written down for the next run", async (t) => {
  const { base, called } = await machine(t);
  const { recordWake, takeWakes } = await wakesModule();
  recordWake(base.wakes, { reason: "PR #1720 holds capability_x", at: "2026-12-11T01:30:00.000Z" });
  const ran = await manager.managedRun({ ...base, kind: "woken", take: async () => { throw new LeaseOutage(new Error("connect ECONNREFUSED")); } });
  assert.equal(ran.outage, true);
  assert.equal(existsSync(called), false, "a woken run started an engine with no lease core");
  assert.deepEqual((await takeWakes(base.wakes)).map((wake: { reason: string }) => wake.reason), ["PR #1720 holds capability_x"]);
});
