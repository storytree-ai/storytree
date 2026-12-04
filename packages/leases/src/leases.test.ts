// Capability 1 · A first-come, first-served queue for a counted lease
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { quietFor, waitUntil } from "@storytree/test-waits";
import pg from "pg";

import * as leases from "./index.js";

interface Holder {
  reason: string;
  machine: string;
  pid: number;
  session?: string;
}

interface Lease {
  ticket: string;
  inUse: number;
  release(): Promise<void>;
}

interface TakeOptions {
  db: pg.Pool;
  key: string;
  capacity: number | (() => number | Promise<number>);
  outside?: () => Promise<number>;
  holder: Holder;
  alive?: (pid: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  onWait?: (inUse: number) => void;
}

interface LeasesSeam {
  LEASES_DATABASE: string;
  LeaseOutage: new (...args: never[]) => Error;
  leasesPool(server: Pick<Storytree, "ownDatabase">): Promise<pg.Pool>;
  takeLease(options: TakeOptions): Promise<Lease>;
}

const seam = leases as unknown as LeasesSeam;

async function server(t: TestContext): Promise<Storytree> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  t.after(() => storytree.close().catch(() => undefined));
  return storytree;
}

function gate() {
  const pending: Array<() => void> = [];
  let calls = 0;
  return {
    sleep: (): Promise<void> => {
      calls += 1;
      return new Promise<void>((resolve) => pending.push(resolve));
    },
    calls: (): number => calls,
    open: (): void => {
      for (const resolve of pending.splice(0)) resolve();
    },
  };
}

const MACHINE = "mint";
const newKey = (): string => `k-${randomBytes(6).toString("hex")}`;
const holder = (pid: number, machine = MACHINE): Holder => ({ reason: "test", machine, pid });
const pidsOf = async (db: pg.Pool, key: string): Promise<number[]> =>
  (await db.query<{ pid: number }>("SELECT pid FROM lease_tickets WHERE key = $1 ORDER BY ticket", [key])).rows.map(({ pid }) => pid);
const looks = (g: ReturnType<typeof gate>, n: number) => waitUntil(() => g.calls() >= n, 10_000, `${n} look(s) that slept`);

test("1.1 · the oldest live ticket gets the next freed place, a later ticket is not granted while an older one waits, and each waiter says it waits once", async (t) => {
  assert.equal(seam.LEASES_DATABASE, "storytree-leases", "the tickets are kept in a database of their own");
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const alive = (): boolean => true;
  const first = await seam.takeLease({ db, key, capacity: 1, holder: holder(1), alive });

  const gateB = gate();
  const waitsB: number[] = [];
  const b = seam.takeLease({ db, key, capacity: 1, holder: holder(2), alive, sleep: gateB.sleep, onWait: (inUse) => waitsB.push(inUse) });
  await looks(gateB, 1);
  const gateC = gate();
  const waitsC: number[] = [];
  let grantedC = false;
  const c = seam.takeLease({ db, key, capacity: 1, holder: holder(3), alive, sleep: gateC.sleep, onWait: (inUse) => waitsC.push(inUse) }).then((lease) => {
    grantedC = true;
    return lease;
  });
  await looks(gateC, 1);

  await first.release();
  gateC.open();
  await looks(gateC, 2);
  assert.equal(grantedC, false, "the later ticket looked first at the freed place and was not granted, the older one waiting");

  gateB.open();
  const leaseB = await b;
  assert.equal(grantedC, false, "the freed place went to the older ticket");

  gateC.open();
  await looks(gateC, 3);
  assert.equal(grantedC, false, "the later ticket still waits while the older one holds the only place");

  await leaseB.release();
  gateC.open();
  await (await c).release();
  assert.deepEqual(waitsB, [1], "the older waiter said it waits once, with the one place in use");
  assert.deepEqual(waitsC, [1], "the later waiter said it waits once, though it looked three times");
});

test("1.2 · a ticket whose holder's process on this machine is dead is dropped: a dead holder's place is free and a dead waiter no longer holds a later ticket back", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const dead = new Set<number>();
  const alive = (pid: number): boolean => !dead.has(pid);

  const holderKey = newKey();
  await seam.takeLease({ db, key: holderKey, capacity: 1, holder: holder(1001), alive });
  const gateB = gate();
  const b = seam.takeLease({ db, key: holderKey, capacity: 1, holder: holder(1002), alive, sleep: gateB.sleep });
  await looks(gateB, 1);
  dead.add(1001);
  gateB.open();
  const leaseB = await b;
  assert.deepEqual(await pidsOf(db, holderKey), [1002], "the dead holder's ticket is gone from the table");
  await leaseB.release();

  const waiterKey = newKey();
  const owner = await seam.takeLease({ db, key: waiterKey, capacity: 1, holder: holder(2001), alive });
  const gateWaiter = gate();
  void seam.takeLease({ db, key: waiterKey, capacity: 1, holder: holder(2002), alive, sleep: gateWaiter.sleep });
  await looks(gateWaiter, 1);
  const gateLater = gate();
  const later = seam.takeLease({ db, key: waiterKey, capacity: 1, holder: holder(2003), alive, sleep: gateLater.sleep });
  await looks(gateLater, 1);
  dead.add(2002);
  await owner.release();
  gateLater.open();
  const leaseLater = await later;
  assert.deepEqual(await pidsOf(db, waiterKey), [2003], "the dead waiter's ticket is gone from the table");
  await leaseLater.release();

  const notForeign = (pid: number): boolean => pid !== 3001;
  const foreignKey = newKey();
  await seam.takeLease({ db, key: foreignKey, capacity: 1, holder: holder(3001, "another-machine"), alive: notForeign });
  const gateForeign = gate();
  let grantedForeign = false;
  void seam.takeLease({ db, key: foreignKey, capacity: 1, holder: holder(3002), alive: notForeign, sleep: gateForeign.sleep }).then(() => {
    grantedForeign = true;
  });
  await looks(gateForeign, 1);
  gateForeign.open();
  await looks(gateForeign, 2);
  assert.equal(grantedForeign, false, "a ticket of another machine is never judged by this machine's liveness, so it keeps its place");
});

test("1.2 · with no liveness reader given, a ticket on this machine whose process has exited is dropped and one whose process is running keeps its place", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const exited = spawnSync(process.execPath, ["-e", ""]).pid!;

  const deadKey = newKey();
  await seam.takeLease({ db, key: deadKey, capacity: 1, holder: holder(exited), alive: () => true });
  await seam.takeLease({ db, key: deadKey, capacity: 1, holder: holder(process.pid) });
  assert.deepEqual(await pidsOf(db, deadKey), [process.pid], "the exited process's ticket was dropped, so the next taker was granted at once");

  const runningKey = newKey();
  await seam.takeLease({ db, key: runningKey, capacity: 1, holder: holder(process.pid), alive: () => true });
  const g = gate();
  let granted = false;
  void seam.takeLease({ db, key: runningKey, capacity: 1, holder: holder(process.pid), sleep: g.sleep }).then(() => {
    granted = true;
  });
  await looks(g, 1);
  g.open();
  await looks(g, 2);
  assert.equal(granted, false, "a running process's ticket is never dropped");
});

test("1.2 · with no liveness reader given, a ticket whose process exists but may not be signalled keeps its place", { skip: process.platform === "win32" ? "platform: Windows has no process that exists yet refuses a signal" : process.getuid?.() === 0 ? "privilege: root may signal any process, so no pid refuses it" : false }, async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  await seam.takeLease({ db, key, capacity: 1, holder: holder(1), alive: () => true });
  const g = gate();
  let granted = false;
  void seam.takeLease({ db, key, capacity: 1, holder: holder(process.pid), sleep: g.sleep }).then(() => {
    granted = true;
  });
  await looks(g, 1);
  g.open();
  await looks(g, 2);
  assert.equal(granted, false, "a process that refuses the liveness signal is alive, so its ticket keeps its place");
});

test("1.3 · takers racing for the last places never exceed the capacity, and the rest wait until a place is freed", async (t) => {
  const db = await seam.leasesPool(await server(t));
  for (let round = 0; round < 4; round += 1) {
    const key = newKey();
    const gates = Array.from({ length: 6 }, () => gate());
    const granted: Lease[] = [];
    let waiting = 0;
    for (const [index, g] of gates.entries()) {
      void seam
        .takeLease({ db, key, capacity: 3, outside: async () => 1, holder: holder(100 + index), alive: () => true, sleep: g.sleep, onWait: () => { waiting += 1; } })
        .then((lease) => granted.push(lease));
    }
    await waitUntil(() => waiting === 4, 10_000, "four takers waiting");
    await waitUntil(() => granted.length === 2, 10_000, "two takers granted");
    await waitUntil(() => gates.reduce((sum, g) => sum + g.calls(), 0) === 4, 10_000, "four waiters asleep");
    assert.equal(granted.length, 2, "one user counted outside and three places: two takers hold, four wait");

    await granted[0]!.release();
    for (const g of gates) g.open();
    await waitUntil(() => gates.reduce((sum, g) => sum + g.calls(), 0) >= 7 && granted.length === 3, 10_000, "one more granted, three still waiting");
    assert.equal(granted.length, 3, "one place freed, one more taker granted");
  }
});

test("1.4 · a library that cannot be reached at the take refuses with an error naming the outage", async (t) => {
  const db = new pg.Pool({ connectionString: "postgres://127.0.0.1:1/x" });
  db.on("error", () => undefined);
  t.after(() => db.end());
  let granted = false;
  await assert.rejects(
    seam.takeLease({ db, key: newKey(), capacity: 1, holder: holder(1), alive: () => true }).then((lease) => {
      granted = true;
      return lease;
    }),
    (error: unknown) => error instanceof seam.LeaseOutage && /library cannot be reached/.test(error.message),
  );
  assert.equal(granted, false);
});

test("1.4 · a library that cannot be reached at a later look while waiting refuses with an error naming the outage, never granting", async (t) => {
  const holding = await seam.leasesPool(await server(t));
  const waiting = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.takeLease({ db: holding, key, capacity: 1, holder: holder(1), alive: () => true });
  let granted = false;
  const second = seam
    .takeLease({
      db: waiting,
      key,
      capacity: 1,
      holder: holder(2),
      alive: () => true,
      sleep: async () => {
        await waiting.end();
      },
    })
    .then((lease) => {
      granted = true;
      return lease;
    });
  await assert.rejects(second, (error: unknown) => error instanceof seam.LeaseOutage && /library cannot be reached/.test(error.message));
  assert.equal(granted, false);
  await first.release();
});

test("1.5 · a capacity reader is read on every look: raising it grants a waiting ticket though no holder released", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  let capacity = 1;
  const readCapacity = async (): Promise<number> => capacity;
  await seam.takeLease({ db, key, capacity: readCapacity, holder: holder(1), alive: () => true });
  const g = gate();
  let granted = false;
  const second = seam.takeLease({ db, key, capacity: readCapacity, holder: holder(2), alive: () => true, sleep: g.sleep }).then((lease) => {
    granted = true;
    return lease;
  });
  await looks(g, 1);
  g.open();
  await looks(g, 2);
  assert.equal(granted, false, "capacity still 1 and the holder still holds: the waiter keeps waiting");

  capacity = 2;
  g.open();
  await second;
  assert.equal(granted, true);
});

test("1.4 · a look cut off midway on a pool that stays usable refuses with an error naming the outage, never granting, and leaves no ticket behind", async (t) => {
  const holding = await seam.leasesPool(await server(t));
  const waiting = new pg.Pool({ ...holding.options, max: 1 });
  waiting.on("error", () => undefined);
  let clientEnded = false;
  waiting.on("connect", (client) => {
    client.once("end", () => {
      clientEnded = true;
    });
  });
  t.after(() => waiting.end());
  const key = newKey();
  await seam.takeLease({ db: holding, key, capacity: 1, holder: holder(1), alive: () => true });
  const inLook = "SELECT pid FROM pg_stat_activity WHERE state = 'idle in transaction' AND datname = current_database()";
  let looksSeen = 0;
  const g = gate();
  let granted = false;
  const second = seam
    .takeLease({
      db: waiting,
      key,
      capacity: 1,
      holder: holder(2),
      alive: () => true,
      sleep: g.sleep,
      outside: async () => {
        looksSeen += 1;
        if (looksSeen === 2) {
          await holding.query(`SELECT pg_terminate_backend(pid) FROM (${inLook}) AS looking`);
          await waitUntil(async () => (await holding.query(inLook)).rowCount === 0, 10_000, "the look's backend gone");
          await waitUntil(() => clientEnded, 10_000, "the look's client seeing its connection end");
        }
        return 0;
      },
    })
    .then((lease) => {
      granted = true;
      return lease;
    });
  await looks(g, 1);
  g.open();
  await assert.rejects(second, (error: unknown) => error instanceof seam.LeaseOutage && /library cannot be reached/.test(error.message));
  assert.equal(granted, false);
  assert.deepEqual(await pidsOf(holding, key), [1], "the refused ticket was deleted; only the holder's remains");
  const again = await seam.takeLease({ db: waiting, key: newKey(), capacity: 1, holder: holder(3), alive: () => true });
  await again.release();
});

test("1.4 · a look that fails midway refuses with the reason and leaves no ticket and no open transaction holding the key", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const observer = await seam.leasesPool(await server(t));
  const key = newKey();
  await assert.rejects(
    seam.takeLease({ db, key, capacity: () => { throw new Error("capacity reader failed"); }, holder: holder(1), alive: () => true }),
    (error: unknown) => !(error instanceof seam.LeaseOutage) && (error as Error).message === "capacity reader failed",
  );
  assert.deepEqual(await pidsOf(observer, key), [], "the refused take left no ticket behind");
  const open = await observer.query("SELECT pid FROM pg_stat_activity WHERE state = 'idle in transaction' AND datname = current_database()");
  assert.equal(open.rowCount, 0, "no connection is left in a transaction holding the key's lock");
});

test("1.4 · many looks through one pooled client leave no listener behind on it", async (t) => {
  const base = await seam.leasesPool(await server(t));
  const db = new pg.Pool({ ...base.options, max: 1 });
  t.after(() => db.end());
  const warnings: string[] = [];
  const onWarning = (warning: Error): void => {
    warnings.push(warning.name);
  };
  process.on("warning", onWarning);
  t.after(() => process.off("warning", onWarning));
  const key = newKey();
  for (let take = 0; take < 15; take += 1) {
    await (await seam.takeLease({ db, key, capacity: 1, holder: holder(1), alive: () => true })).release();
  }
  await quietFor(() => warnings.length > 0, 200, "a warning");
  assert.deepEqual(warnings, []);
});
