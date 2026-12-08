import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { VerbRefusal, type DoorWords, type Verb, type VerbFamily, type VerbInputs, type VerbPlace } from "@storytree/library/verbs";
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
  policy?: "queue" | "refuse";
  reap?: boolean;
}

interface HoldOptions {
  db: pg.Pool;
  key: string;
  holder: Holder & { session: string };
  live: (entry: QueueEntry) => boolean | Promise<boolean>;
}

type HoldResult = { ok: true; held: QueueEntry } | { ok: false; holder: QueueEntry };

interface LeasesSeam {
  LEASES_DATABASE: string;
  LeaseOutage: new (...args: never[]) => Error;
  leasesPool(server: Pick<Storytree, "ownDatabase">): Promise<pg.Pool>;
  takeLease(options: TakeOptions & { policy: "refuse" }): Promise<Lease | undefined>;
  takeLease(options: TakeOptions): Promise<Lease>;
  holdLease(options: HoldOptions): Promise<HoldResult>;
  releaseLease(db: pg.Pool, ticket: string | number): Promise<void>;
  releaseLease(options: { db: pg.Pool; key: string; session: string }): Promise<boolean>;
}

const seam = leases as unknown as LeasesSeam;

interface QueueEntry {
  ticket: string;
  key: string;
  reason: string;
  machine: string;
  pid: number;
  session?: string;
  since: Date;
  heldAt?: Date;
  movedBy?: string;
  movedReason?: string;
}

interface Move {
  ticket: string;
  key: string;
  by: string;
  reason: string;
  at: Date;
}

interface MovesSeam {
  MoveRefused: new (...args: never[]) => Error;
  moveToFront(options: { db: pg.Pool; ticket: string | number; by: string; reason: string }): Promise<QueueEntry[]>;
  queueOf(db: pg.Pool, key?: string): Promise<QueueEntry[]>;
  movesOf(db: pg.Pool, key: string): Promise<Move[]>;
}

const moves = leases as unknown as MovesSeam;

const verbsModule: string = "./verbs.js";
async function leasesVerbs(): Promise<{ list: Verb<VerbInputs, VerbPlace>; move: Verb<VerbInputs, VerbPlace> }> {
  const loaded = (await import(verbsModule)) as { LEASES_FAMILIES: readonly VerbFamily<VerbPlace>[] };
  const family = loaded.LEASES_FAMILIES[0]!;
  const move = family.verbs.find((one) => "name" in one.command && one.command.name === "move")!;
  return { list: family.bare!, move };
}
const words: DoorWords = { door: "command", say: (step) => step.command ?? step.tool! };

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
const sessionHolder = (pid: number, session: string): Holder & { session: string } => ({ ...holder(pid), session });
const pidsOf = async (db: pg.Pool, key: string): Promise<number[]> =>
  (await db.query<{ pid: number }>("SELECT pid FROM lease_tickets WHERE key = $1 ORDER BY ticket", [key])).rows.map(({ pid }) => pid);
const looks = (g: ReturnType<typeof gate>, n: number) => waitUntil(() => g.calls() >= n, 10_000, `${n} look(s) that slept`);

test("1.10 · a full refusal-policy take returns undefined at once, reports the one place in use once and leaves no waiting ticket; once released, the same policy grants the free place", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.takeLease({ db, key, capacity: 1, holder: holder(5001), alive: () => true });
  const waits: number[] = [];
  const refused = await seam.takeLease({
    db,
    key,
    capacity: 1,
    policy: "refuse",
    holder: holder(5002),
    alive: () => true,
    sleep: async () => { throw new Error("a refusal-policy take waited"); },
    onWait: (inUse) => waits.push(inUse),
  });

  assert.equal(refused, undefined);
  assert.deepEqual(waits, [1]);
  assert.deepEqual(await pidsOf(db, key), [5001], "only the holder's ticket remains; the refusal inserted no waiter");

  await first.release();
  const free = await seam.takeLease({ db, key, capacity: 1, policy: "refuse", holder: holder(5002), alive: () => true });
  assert.ok(free, "a free place is granted under the refusal policy");
  assert.equal(free.inUse, 0);
  await free.release();
  assert.deepEqual(await pidsOf(db, key), []);
});

test("1.11 · a same-machine ticket with reaping disabled survives dead process liveness and still refuses another taker; releaseLease deletes its journaled ticket id and frees the place", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.takeLease({ db, key, capacity: 1, reap: false, holder: holder(6001), alive: () => true });
  const refused = await seam.takeLease({
    db,
    key,
    capacity: 1,
    policy: "refuse",
    reap: false,
    holder: holder(6002),
    alive: (pid) => pid !== 6001,
    sleep: async () => { throw new Error("a refusal-policy take waited"); },
  });

  assert.equal(refused, undefined, "the dead process reading does not reap a manual-liveness holder");
  assert.deepEqual(await pidsOf(db, key), [6001]);

  await seam.releaseLease(db, first.ticket);
  assert.deepEqual(await pidsOf(db, key), [], "a later caller can release the ticket by its id");
  const freed = await seam.takeLease({ db, key, capacity: 1, policy: "refuse", holder: holder(6002), alive: () => true });
  assert.ok(freed, "the explicitly released place is grantable");
  await freed.release();
});

test("1.12 · a one-place hold grants its first caller, returns the same ticket and original since to that session again, and refuses another live session with the standing holder without inserting its ticket", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.holdLease({ db, key, holder: sessionHolder(7001, "session-a"), live: () => true });
  assert.ok(first.ok, JSON.stringify(first));
  const [standing] = await moves.queueOf(db, key);
  assert.ok(standing, "the first hold has a queue entry");
  assert.deepEqual(
    { ticket: first.held.ticket, session: first.held.session, since: first.held.since },
    { ticket: standing.ticket, session: standing.session, since: standing.since },
  );
  assert.ok(standing.heldAt instanceof Date, "the only place is held");

  const again = await seam.holdLease({ db, key, holder: sessionHolder(7001, "session-a"), live: () => true });
  assert.ok(again.ok, JSON.stringify(again));
  assert.equal(again.held.ticket, first.held.ticket);
  assert.equal(again.held.since.getTime(), first.held.since.getTime(), "the same hold keeps its original since");

  const refused = await seam.holdLease({ db, key, holder: sessionHolder(7002, "session-b"), live: () => true });
  assert.ok(!refused.ok, JSON.stringify(refused));
  assert.deepEqual(
    { ticket: refused.holder.ticket, session: refused.holder.session, since: refused.holder.since },
    { ticket: first.held.ticket, session: "session-a", since: first.held.since },
  );
  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => [entry.session, entry.ticket]), [["session-a", first.held.ticket]], "the refusal inserted no ticket");
  await seam.releaseLease(db, first.held.ticket);
});

test("1.12 · two holds racing behind the key's advisory transaction produce exactly one holder and leave only its ticket", async (t) => {
  const observer = await seam.leasesPool(await server(t));
  const key = newKey();
  await observer.query("INSERT INTO lease_tickets (key, session, reason, machine, pid, held_at) VALUES ($1, 'stale', 'test', 'unknown', 0, now())", [key]);
  const pools = ["race-a", "race-b"].map((name) => new pg.Pool({ ...observer.options, max: 1, application_name: `hold-${name}` }));
  for (const pool of pools) t.after(() => pool.end());
  const staleReads = new Set<string>();
  const blockedOnKey = async (name: string): Promise<boolean> =>
    (await observer.query<{ blocked: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%pg_advisory_xact_lock%') AS blocked",
      [`hold-${name}`],
    )).rows[0]!.blocked;
  const attempt = (index: number) => seam.holdLease({
    db: pools[index]!,
    key,
    holder: sessionHolder(7401 + index, `race-${index === 0 ? "a" : "b"}`),
    live: async (entry) => {
      if (entry.session !== "stale") return true;
      const name = `race-${index === 0 ? "a" : "b"}`;
      const other = `race-${index === 0 ? "b" : "a"}`;
      staleReads.add(name);
      if (staleReads.size < 2) await waitUntil(async () => staleReads.size === 2 || await blockedOnKey(other), 10_000, "the other racer either read the stale ticket or waited on the key lock");
      return false;
    },
  });

  const answers = await Promise.all([attempt(0), attempt(1)]);
  const winners = answers.flatMap((answer) => answer.ok ? [answer] : []);
  assert.equal(winners.length, 1, JSON.stringify(answers));
  const standing = await moves.queueOf(observer, key);
  assert.deepEqual(standing.map((entry) => ({ session: entry.session, ticket: entry.ticket })), [{ session: winners[0]!.held.session, ticket: winners[0]!.held.ticket }]);
  await seam.releaseLease(observer, winners[0]!.held.ticket);
});

test("1.13 · an async liveness reader drops a standing ticket whose session is gone and grants the new holder, while a ticket it reads as live still refuses another session", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.holdLease({ db, key, holder: sessionHolder(7101, "session-a"), live: () => true });
  assert.ok(first.ok, JSON.stringify(first));

  const checked: string[] = [];
  const second = await seam.holdLease({
    db,
    key,
    holder: sessionHolder(7102, "session-b"),
    live: async (entry) => {
      checked.push(entry.session!);
      await Promise.resolve();
      return false;
    },
  });
  assert.ok(second.ok, JSON.stringify(second));
  assert.notEqual(second.held.ticket, first.held.ticket);
  assert.deepEqual(checked, ["session-a"]);
  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => [entry.session, entry.ticket]), [["session-b", second.held.ticket]], "the ended holder's ticket was deleted");

  const third = await seam.holdLease({ db, key, holder: sessionHolder(7103, "session-c"), live: async () => true });
  assert.ok(!third.ok, JSON.stringify(third));
  assert.equal(third.holder.ticket, second.held.ticket);
  assert.equal(third.holder.session, "session-b");
  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => entry.ticket), [second.held.ticket], "the live holder's ticket remains alone");
  await seam.releaseLease(db, second.held.ticket);
});

test("1.14 · releasing by key and session deletes only that session's ticket for that key, reports whether one was deleted, and cannot release another session's hold", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const otherKey = newKey();
  const held = await seam.holdLease({ db, key, holder: sessionHolder(7201, "session-a"), live: () => true });
  assert.ok(held.ok, JSON.stringify(held));
  const other = await seam.holdLease({ db, key: otherKey, holder: sessionHolder(7201, "session-a"), live: () => true });
  assert.ok(other.ok, JSON.stringify(other));

  assert.equal(await seam.releaseLease({ db, key, session: "session-b" }), false, "another session releases nothing");
  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => entry.ticket), [held.held.ticket]);
  assert.equal(await seam.releaseLease({ db, key, session: "session-a" }), true);
  assert.deepEqual(await moves.queueOf(db, key), []);
  assert.deepEqual((await moves.queueOf(db, otherKey)).map((entry) => entry.ticket), [other.held.ticket], "the same session's hold on another key remains");
  assert.equal(await seam.releaseLease({ db, key, session: "session-a" }), false, "a second release reports no deleted ticket");
  await seam.releaseLease(db, other.held.ticket);
});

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

test("1.15 · a queue-policy taker whose sleep throws to stop waiting rejects with that same error, leaves no ticket, and a later ticket then takes the freed place", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const alive = (): boolean => true;
  const first = await seam.takeLease({ db, key, capacity: 1, holder: holder(7001), alive });

  const stop = new Error("the wait limit ran out");
  let stopWaiting: () => void = () => undefined;
  let slept = 0;
  const stopped = seam.takeLease({
    db,
    key,
    capacity: 1,
    holder: holder(7002),
    alive,
    sleep: () => {
      slept += 1;
      return new Promise<void>((_, reject) => { stopWaiting = () => reject(stop); });
    },
  });
  const outcome = stopped.then(() => undefined, (error: unknown) => error);
  await waitUntil(() => slept >= 1, 10_000, "the taker asleep");
  const gateLater = gate();
  const later = seam.takeLease({ db, key, capacity: 1, holder: holder(7003), alive, sleep: gateLater.sleep });
  await looks(gateLater, 1);
  assert.deepEqual(await pidsOf(db, key), [7001, 7002, 7003], "both takers hold tickets while they wait");

  await first.release();
  stopWaiting();
  const error = await outcome;
  assert.equal(error, stop, "the sleep's own error reaches the caller, not wrapped in a LeaseOutage");
  assert.deepEqual(await pidsOf(db, key), [7003], "the taker that stopped waiting left the queue while its process lives");

  gateLater.open();
  const lease = await later;
  assert.equal(lease.inUse, 0);
  assert.deepEqual(await pidsOf(db, key), [7003]);
  await lease.release();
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

test("1.2 · with no liveness reader given, a ticket whose process exists but may not be signalled keeps its place", { skip: process.platform === "win32" ? "platform:win32: Windows has no process that exists yet refuses a signal" : process.getuid?.() === 0 ? "privilege: root may signal any process, so no pid refuses it" : false }, async (t) => {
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

test("1.4 · a one-place hold on an unreachable library rejects with LeaseOutage naming the outage, never reports a hold and leaves no ticket", async (t) => {
  const db = new pg.Pool({ connectionString: "postgres://127.0.0.1:1/x" });
  db.on("error", () => undefined);
  t.after(() => db.end());
  const observer = await seam.leasesPool(await server(t));
  const key = newKey();
  let held = false;
  await assert.rejects(
    Promise.resolve()
      .then(() => seam.holdLease({ db, key, holder: sessionHolder(7301, "session-a"), live: () => true }))
      .then((answer) => {
        held = answer.ok;
        return answer;
      }),
    (error: unknown) => error instanceof seam.LeaseOutage && /library cannot be reached/.test(error.message),
  );
  assert.equal(held, false);
  assert.deepEqual(await moves.queueOf(observer, key), [], "the outage left no ticket");
});

test("1.4 · a liveness reader's named non-outage error rejects unchanged, reports no new hold, and rolls back without stranding a ticket or an open transaction", async (t) => {
  const observer = await seam.leasesPool(await server(t));
  const db = new pg.Pool({ ...observer.options, max: 1, application_name: "hold-liveness-error" });
  t.after(() => db.end());
  const key = newKey();
  const standing = await seam.holdLease({ db, key, holder: sessionHolder(7501, "session-a"), live: () => true });
  assert.ok(standing.ok, JSON.stringify(standing));
  const failure = new Error("session liveness store failed");
  let held = false;
  await assert.rejects(
    Promise.resolve()
      .then(() => seam.holdLease({
        db,
        key,
        holder: sessionHolder(7502, "session-b"),
        live: () => { throw failure; },
      }))
      .then((answer) => {
        held = answer.ok;
        return answer;
      }),
    (error: unknown) => error === failure && !(error instanceof seam.LeaseOutage),
  );
  assert.equal(held, false);
  assert.deepEqual((await moves.queueOf(observer, key)).map((entry) => [entry.session, entry.ticket]), [["session-a", standing.held.ticket]], "the failed attempt inserted no ticket and kept the standing hold");
  const open = await observer.query("SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'hold-liveness-error' AND state = 'idle in transaction'");
  assert.equal(open.rowCount, 0, "the failed hold's transaction was rolled back");
  await seam.releaseLease(db, standing.held.ticket);
});

test("1.4 · a hold whose connected transaction loses its backend during an async liveness read rejects with LeaseOutage and leaves the standing holder untouched", async (t) => {
  const observer = await seam.leasesPool(await server(t));
  const db = new pg.Pool({ ...observer.options, max: 1, application_name: "hold-outage-midway" });
  db.on("error", () => undefined);
  let clientEnded = false;
  db.on("connect", (client) => {
    client.once("end", () => {
      clientEnded = true;
    });
  });
  t.after(() => db.end());
  const key = newKey();
  const standing = await seam.holdLease({ db: observer, key, holder: sessionHolder(7551, "session-a"), live: () => true });
  assert.ok(standing.ok, JSON.stringify(standing));
  const inLook = "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'hold-outage-midway' AND state = 'idle in transaction'";
  let held = false;
  await assert.rejects(
    Promise.resolve()
      .then(() => seam.holdLease({
        db,
        key,
        holder: sessionHolder(7552, "session-b"),
        live: async () => {
          await waitUntil(async () => (await observer.query(inLook)).rowCount === 1, 10_000, "the hold's connected backend waiting inside its transaction");
          await observer.query(`SELECT pg_terminate_backend(pid) FROM (${inLook}) AS looking`);
          await waitUntil(() => clientEnded, 10_000, "the hold's client seeing its connection end");
          return true;
        },
      }))
      .then((answer) => {
        held = answer.ok;
        return answer;
      }),
    (error: unknown) => error instanceof seam.LeaseOutage && /library cannot be reached/.test(error.message),
  );
  assert.equal(held, false);
  assert.deepEqual((await moves.queueOf(observer, key)).map((entry) => [entry.session, entry.ticket]), [["session-a", standing.held.ticket]], "the requester inserted no ticket and the original holder kept its ticket");
  await seam.releaseLease(observer, standing.held.ticket);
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

test("1.4 · many one-place holds through one max-1 pool return the reused client's error listener count to its baseline after every release", async (t) => {
  const base = await seam.leasesPool(await server(t));
  const db = new pg.Pool({ ...base.options, max: 1 });
  t.after(() => db.end());
  let client: pg.PoolClient | undefined;
  let baseline = 0;
  db.on("connect", (connected) => {
    client = connected;
    baseline = connected.listenerCount("error");
  });
  const key = newKey();
  for (let hold = 0; hold < 15; hold += 1) {
    const held = await seam.holdLease({ db, key, holder: sessionHolder(7601, "session-a"), live: () => true });
    assert.ok(held.ok, JSON.stringify(held));
    await seam.releaseLease(db, held.held.ticket);
    assert.ok(client, "the hold connected its pooled client");
    assert.equal(client.listenerCount("error"), baseline, `hold ${hold + 1} returned the client's error listener count to ${baseline}`);
  }
});

function waiter(db: pg.Pool, key: string, who: Holder, capacity = 1) {
  const g = gate();
  let granted = false;
  const lease = seam.takeLease({ db, key, capacity, holder: who, alive: () => true, sleep: g.sleep }).then((taken) => {
    granted = true;
    return taken;
  });
  return { g, lease, granted: (): boolean => granted };
}
const ticketOf = async (db: pg.Pool, key: string, pid: number): Promise<string> =>
  String((await db.query<{ ticket: number }>("SELECT ticket FROM lease_tickets WHERE key = $1 AND pid = $2", [key, pid])).rows[0]!.ticket);
const heldPids = async (db: pg.Pool, key: string): Promise<number[]> =>
  (await db.query<{ pid: number }>("SELECT pid FROM lease_tickets WHERE key = $1 AND held_at IS NOT NULL ORDER BY ticket", [key])).rows.map(({ pid }) => pid);
const ticketsOf = async (db: pg.Pool, key: string): Promise<string[]> => (await moves.queueOf(db, key)).map((entry) => entry.ticket);

test("1.6 · a waiting ticket moved to the front is granted the next freed place ahead of the tickets that waited before it, and no holder loses its place", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const a1 = await seam.takeLease({ db, key, capacity: 2, holder: holder(1), alive: () => true });
  const a2 = await seam.takeLease({ db, key, capacity: 2, holder: holder(2), alive: () => true });
  const b = waiter(db, key, holder(3), 2);
  await looks(b.g, 1);
  const c = waiter(db, key, holder(4), 2);
  await looks(c.g, 1);
  const ticketB = await ticketOf(db, key, 3);
  const ticketC = await ticketOf(db, key, 4);

  const after = await moves.moveToFront({ db, ticket: ticketC, by: "manager", reason: "its review blocks the others" });
  assert.deepEqual(after.map((entry) => entry.ticket), [a1.ticket, a2.ticket, ticketC, ticketB], "the move returns the queue: holders, then the moved ticket, then the older waiter");
  assert.deepEqual(await heldPids(db, key), [1, 2], "the move took no place from a holder");

  await a1.release();
  b.g.open();
  await looks(b.g, 2);
  assert.equal(b.granted(), false, "the older waiter looked at the freed place and was not granted, the moved ticket being ahead of it");
  c.g.open();
  const leaseC = await c.lease;
  assert.equal(leaseC.ticket, ticketC, "the moved ticket got the freed place");

  b.g.open();
  await looks(b.g, 3);
  assert.equal(b.granted(), false, "the older waiter still waits while the places are in use");
  await leaseC.release();
  b.g.open();
  await (await b.lease).release();
  await a2.release();
});

test("1.6 · a ticket moved to the front again after another was moved ahead of it is first among the waiters and gets the next freed place, whatever the holder's own place", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const a = await seam.takeLease({ db, key, capacity: 1, holder: holder(1), alive: () => true });
  const c = waiter(db, key, holder(2));
  await looks(c.g, 1);
  const d = waiter(db, key, holder(3));
  await looks(d.g, 1);
  const ticketC = await ticketOf(db, key, 2);
  const ticketD = await ticketOf(db, key, 3);

  await moves.moveToFront({ db, ticket: ticketD, by: "manager", reason: "first" });
  await moves.moveToFront({ db, ticket: ticketC, by: "manager", reason: "second" });
  assert.deepEqual(await ticketsOf(db, key), [a.ticket, ticketC, ticketD], "the ticket moved last is first");
  await moves.moveToFront({ db, ticket: ticketD, by: "manager", reason: "third" });
  assert.deepEqual(await ticketsOf(db, key), [a.ticket, ticketD, ticketC], "the ticket moved last is first, though it was moved before");

  await a.release();
  c.g.open();
  await looks(c.g, 2);
  assert.equal(c.granted(), false, "the other waiter looked at the freed place and was not granted");
  d.g.open();
  const leaseD = await d.lease;
  assert.equal(leaseD.ticket, ticketD, "the ticket moved last got the freed place");
  await leaseD.release();
  c.g.open();
  await (await c.lease).release();
});

test("1.7 · each move is recorded with the ticket, who moved it and why, kept after the ticket is gone, and the listing shows the moved ticket first among the waiters with who moved it and why", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const a = await seam.takeLease({ db, key, capacity: 1, holder: holder(1), alive: () => true });
  const b = waiter(db, key, holder(2));
  await looks(b.g, 1);
  const c = waiter(db, key, holder(3));
  await looks(c.g, 1);
  const ticketB = await ticketOf(db, key, 2);
  const ticketC = await ticketOf(db, key, 3);
  assert.deepEqual(await moves.movesOf(db, key), [], "no move before any is made");

  await moves.moveToFront({ db, ticket: ticketC, by: "manager-1", reason: "unblocks the review" });
  const first = await moves.queueOf(db, key);
  assert.deepEqual(first.map((entry) => entry.ticket), [a.ticket, ticketC, ticketB], "the moved ticket is first among the waiters");
  assert.deepEqual(first.map((entry) => [entry.movedBy, entry.movedReason]), [[undefined, undefined], ["manager-1", "unblocks the review"], [undefined, undefined]], "only the moved ticket says who moved it and why");
  const recorded = await moves.movesOf(db, key);
  assert.deepEqual(recorded.map(({ ticket, key: moved, by, reason }) => ({ ticket, key: moved, by, reason })), [{ ticket: ticketC, key, by: "manager-1", reason: "unblocks the review" }]);
  assert.ok(recorded[0]!.at instanceof Date, "the move says when it was made");

  await moves.moveToFront({ db, ticket: ticketB, by: "manager-2", reason: "changed my mind" });
  const second = await moves.queueOf(db, key);
  assert.deepEqual(second.map((entry) => entry.ticket), [a.ticket, ticketB, ticketC], "the later move puts its ticket first");
  assert.deepEqual([second[1]!.movedBy, second[1]!.movedReason], ["manager-2", "changed my mind"]);

  await a.release();
  b.g.open();
  const leaseB = await b.lease;
  await leaseB.release();
  c.g.open();
  await (await c.lease).release();
  assert.deepEqual(await moves.queueOf(db, key), [], "every ticket is gone");
  assert.deepEqual((await moves.movesOf(db, key)).map(({ ticket, by, reason }) => ({ ticket, by, reason })), [
    { ticket: ticketC, by: "manager-1", reason: "unblocks the review" },
    { ticket: ticketB, by: "manager-2", reason: "changed my mind" },
  ], "both moves are kept, oldest first, after their tickets are gone");
});

test("1.8 · a move of a holding ticket, of a ticket no longer in the queue, or without a reason is refused saying which, and records and changes nothing", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const a = await seam.takeLease({ db, key, capacity: 1, holder: holder(1), alive: () => true });
  const b = waiter(db, key, holder(2));
  await looks(b.g, 1);
  const ticketB = await ticketOf(db, key, 2);
  const goneKey = newKey();
  const gone = await seam.takeLease({ db, key: goneKey, capacity: 1, holder: holder(3), alive: () => true });
  await gone.release();
  const before = await ticketsOf(db, key);
  const refused = (message: RegExp, elsewhere: RegExp[]) => (error: unknown): boolean =>
    error instanceof moves.MoveRefused && message.test(error.message) && elsewhere.every((other) => !other.test(error.message));

  await assert.rejects(moves.moveToFront({ db, ticket: a.ticket, by: "manager", reason: "jump the queue" }), refused(/already holds a place/, [/no longer in the queue/]));
  await assert.rejects(moves.moveToFront({ db, ticket: gone.ticket, by: "manager", reason: "jump the queue" }), refused(/no longer in the queue/, [/already holds a place/]));
  await assert.rejects(moves.moveToFront({ db, ticket: ticketB, by: "manager", reason: "" }), refused(/reason/, [/already holds a place/, /no longer in the queue/]));
  await assert.rejects(moves.moveToFront({ db, ticket: ticketB, by: "manager", reason: "   " }), refused(/reason/, [/already holds a place/, /no longer in the queue/]));

  assert.deepEqual(await moves.movesOf(db, key), [], "a refused move records nothing");
  assert.deepEqual(await moves.movesOf(db, goneKey), [], "a refused move of a gone ticket records nothing");
  assert.deepEqual(await ticketsOf(db, key), before, "the queue is as it was");
  assert.deepEqual(await heldPids(db, key), [1], "the holder still holds");
  await a.release();
  b.g.open();
  await (await b.lease).release();
});

test("1.9 · the queue lists each key's live tickets holders first, then waiters in the order they are served, with reason, machine, process, session and since, and lists every key grouped when none is named", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const other = newKey();
  const who = (pid: number, machine: string, session?: string): Holder => ({ reason: `why-${pid}`, machine, pid, ...(session === undefined ? {} : { session }) });
  const h1 = await seam.takeLease({ db, key, capacity: 2, holder: who(11, "mint", "session-11"), alive: () => true });
  const h2 = await seam.takeLease({ db, key, capacity: 2, holder: who(12, "box-2"), alive: () => true });
  const w1 = waiter(db, key, who(13, "mint", "session-13"), 2);
  await looks(w1.g, 1);
  const w2 = waiter(db, key, who(14, "box-2", "session-14"), 2);
  await looks(w2.g, 1);
  const o1 = await seam.takeLease({ db, key: other, capacity: 1, holder: who(21, "mint"), alive: () => true });
  const o2 = waiter(db, other, who(22, "mint"));
  await looks(o2.g, 1);

  const listed = await moves.queueOf(db, key);
  assert.deepEqual(listed.map((entry) => entry.ticket), [h1.ticket, h2.ticket, await ticketOf(db, key, 13), await ticketOf(db, key, 14)], "holders first, then the waiters oldest first");
  assert.deepEqual(
    listed.map(({ key: listedKey, reason, machine, pid, session }) => ({ key: listedKey, reason, machine, pid, session })),
    [
      { key, reason: "why-11", machine: "mint", pid: 11, session: "session-11" },
      { key, reason: "why-12", machine: "box-2", pid: 12, session: undefined },
      { key, reason: "why-13", machine: "mint", pid: 13, session: "session-13" },
      { key, reason: "why-14", machine: "box-2", pid: 14, session: "session-14" },
    ],
  );
  assert.deepEqual(listed.map((entry) => entry.since instanceof Date), [true, true, true, true], "each ticket says since when");
  assert.deepEqual(listed.map((entry) => entry.heldAt instanceof Date), [true, true, false, false], "a holder says since when it held; a waiter does not");

  const everything = await moves.queueOf(db);
  const runs = everything.map((entry) => entry.key).filter((one) => one === key || one === other).filter((one, index, all) => index === 0 || all[index - 1] !== one);
  assert.equal(runs.length, 2, "each key's tickets are together, one run per key");
  assert.deepEqual([...runs].sort(), [key, other].sort());
  assert.deepEqual(everything.filter((entry) => entry.key === key).map((entry) => entry.ticket), listed.map((entry) => entry.ticket), "within a key, the same order");
  assert.deepEqual((await moves.queueOf(db, other)).map((entry) => entry.key), [other, other], "naming a key lists only that key");

  await h1.release();
  await h2.release();
  w1.g.open();
  w2.g.open();
  await (await w1.lease).release();
  await (await w2.lease).release();
  await o1.release();
  o2.g.open();
  await (await o2.lease).release();
});

test("1.9 · a waiter moved ahead and granted while an older ticket still waits is listed as a holder before it", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const a = await seam.takeLease({ db, key, capacity: 1, holder: holder(1), alive: () => true });
  const b = waiter(db, key, holder(2));
  await looks(b.g, 1);
  const c = waiter(db, key, holder(3));
  await looks(c.g, 1);
  const ticketB = await ticketOf(db, key, 2);
  await moves.moveToFront({ db, ticket: await ticketOf(db, key, 3), by: "manager", reason: "first" });
  await a.release();
  c.g.open();
  const leaseC = await c.lease;

  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => entry.ticket), [leaseC.ticket, ticketB], "the newer ticket holds, so it is listed before the older one that waits");
  await leaseC.release();
  b.g.open();
  await (await b.lease).release();
});

function verbContext(storytree: Storytree, session: string): never {
  return { folder: process.cwd(), project: "storytree", session, library: undefined, server: storytree } as never;
}

test("1.9 · `storytree leases <key>` says each ticket on its own line, holders first, then waiters with the moved one first, with reason, machine, process, session and how long it held or waited, and who moved it and why", async (t) => {
  const storytree = await server(t);
  const db = await seam.leasesPool(storytree);
  const { list, move } = await leasesVerbs();
  const key = newKey();
  const who = (pid: number, reason: string, session: string): Holder => ({ reason, machine: MACHINE, pid, session });
  const held = await seam.takeLease({ db, key, capacity: 1, holder: who(31, "holds-the-slot", "session-31"), alive: () => true });
  const w1 = waiter(db, key, who(32, "waits-first", "session-32"));
  await looks(w1.g, 1);
  const w2 = waiter(db, key, who(33, "waits-second", "session-33"));
  await looks(w2.g, 1);
  await db.query("UPDATE lease_tickets SET since = now() - interval '90 minutes', held_at = CASE WHEN held_at IS NULL THEN NULL ELSE now() - interval '90 minutes' END WHERE key = $1 AND pid IN (31, 32)", [key]);
  await move.act({ ticket: await ticketOf(db, key, 33), reason: "the review is blocked" }, verbContext(storytree, "manager-session"), words);

  const lines = (await list.act({ key }, verbContext(storytree, "manager-session"), words)).text.split("\n");
  const at = (reason: string): number => lines.findIndex((line) => line.includes(reason));
  const [holds, second, first] = [at("holds-the-slot"), at("waits-second"), at("waits-first")];
  assert.ok(holds >= 0 && second > holds && first > second, `holder, then the moved waiter, then the older waiter, in this order: ${lines.join(" | ")}`);
  assert.match(lines[holds]!, /mint/);
  assert.match(lines[holds]!, /process 31\b/);
  assert.match(lines[holds]!, /session-31/);
  assert.match(lines[holds]!, /held 1h30m/);
  assert.match(lines[first]!, /session-32/);
  assert.match(lines[first]!, /process 32\b/);
  assert.match(lines[first]!, /waited 1h30m/);
  assert.match(lines[second]!, /session-33/);
  assert.match(lines[second]!, /moved by manager-session/);
  assert.match(lines[second]!, /the review is blocked/);
  assert.doesNotMatch(lines[first]!, /moved by/);

  await held.release();
  w2.g.open();
  await (await w2.lease).release();
  w1.g.open();
  await (await w1.lease).release();
});

test("1.8 · `storytree leases move` of a ticket that already holds a place is refused with the reason, as a verb refusal", async (t) => {
  const storytree = await server(t);
  const db = await seam.leasesPool(storytree);
  const { move } = await leasesVerbs();
  const key = newKey();
  const held = await seam.takeLease({ db, key, capacity: 1, holder: holder(41), alive: () => true });
  await assert.rejects(
    move.act({ ticket: held.ticket, reason: "jump the queue" }, verbContext(storytree, "manager-session"), words),
    (error: unknown) => error instanceof VerbRefusal && /already holds a place/.test(error.message),
  );
  assert.deepEqual(await moves.movesOf(db, key), []);
  await held.release();
});
