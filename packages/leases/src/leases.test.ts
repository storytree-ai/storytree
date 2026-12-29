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
  const inLook = "SELECT pid FROM pg_stat_activity WHERE state = 'idle in transaction' AND application_name LIKE $1";
  const mine = [`storytree % ${process.pid}%`];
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
          await holding.query(`SELECT pg_terminate_backend(pid) FROM (${inLook}) AS looking`, mine);
          await waitUntil(async () => (await holding.query(inLook, mine)).rowCount === 0, 10_000, "the look's backend gone");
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
  const open = await observer.query("SELECT pid FROM pg_stat_activity WHERE state = 'idle in transaction' AND application_name LIKE $1", [`storytree % ${process.pid}%`]);
  assert.equal(open.rowCount, 0, "no connection is left in a transaction holding the key's lock");
});

test("1.4 · many looks through one pooled client leave no listener behind on it", async (t) => {
  const base = await seam.leasesPool(await server(t));
  const db = new pg.Pool({ ...base.options, max: 1 });
  t.after(() => db.end());
  const warnings: string[] = [];
  const onWarning = (warning: Error): void => {
    if (warning.name === "MaxListenersExceededWarning") warnings.push(warning.name);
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

type Ending = "released" | "refused" | "abandoned" | "reaped";

interface HistoryRow {
  ticket: number;
  key: string;
  session: string | null;
  reason: string;
  machine: string;
  pid: number;
  since: Date;
  held_at: Date | null;
  ended_at: Date;
  ending: Ending;
}

interface HistoryEntry {
  ticket: string;
  key: string;
  reason: string;
  machine: string;
  pid: number;
  session?: string;
  since: Date;
  heldAt?: Date;
  endedAt: Date;
  ending: Ending;
}

const history = leases as unknown as { historyOf(db: pg.Pool, key: string, since?: Date): Promise<HistoryEntry[]> };

const historyRows = async (db: pg.Pool, key: string): Promise<HistoryRow[]> =>
  (await db.query<HistoryRow>("SELECT ticket, key, session, reason, machine, pid, since, held_at, ended_at, ending FROM lease_history WHERE key = $1 ORDER BY ended_at, ticket", [key])).rows;
const summary = (rows: readonly HistoryRow[]): Array<[number, string, string | null, string, number, Ending]> =>
  rows.map((row) => [row.ticket, row.reason, row.session, row.machine, row.pid, row.ending]);

test("1.17 · a granted ticket released through its lease leaves one released history row with its key, reason, machine, process, session, when it queued, when it was granted and when it ended, and a standing ticket leaves none", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.takeLease({ db, key, capacity: 1, holder: holder(8101), alive: () => true });
  const w = waiter(db, key, { reason: "waits", machine: MACHINE, pid: 8102, session: "session-8102" });
  await looks(w.g, 1);
  await db.query("UPDATE lease_tickets SET since = since - interval '90 minutes' WHERE key = $1 AND pid = 8102", [key]);
  assert.deepEqual(await historyRows(db, key), [], "tickets that still stand are not history");

  await first.release();
  const afterFirst = await historyRows(db, key);
  assert.deepEqual(summary(afterFirst), [[Number(first.ticket), "test", null, MACHINE, 8101, "released"]]);
  assert.ok(afterFirst[0]!.held_at !== null && afterFirst[0]!.held_at >= afterFirst[0]!.since, "a ticket granted at once was held from when it queued");
  assert.ok(afterFirst[0]!.ended_at >= afterFirst[0]!.held_at, "it ended after it was granted");

  w.g.open();
  const lease = await w.lease;
  await lease.release();
  const rows = await historyRows(db, key);
  assert.deepEqual(summary(rows), [
    [Number(first.ticket), "test", null, MACHINE, 8101, "released"],
    [Number(lease.ticket), "waits", "session-8102", MACHINE, 8102, "released"],
  ]);
  assert.equal(rows[1]!.key, key);
  assert.ok(rows[1]!.held_at !== null && rows[1]!.held_at.getTime() - rows[1]!.since.getTime() >= 90 * 60_000, "the wait is held_at minus since, here the backdated hour and a half");
  assert.ok(rows[1]!.ended_at >= rows[1]!.held_at, "it ended after it was granted");
});

test("1.17 · releasing a ticket by its id leaves one released history row, and releasing it again leaves no second", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const taken = await seam.takeLease({ db, key, capacity: 1, holder: holder(8201), alive: () => true });
  await seam.releaseLease(db, taken.ticket);
  await seam.releaseLease(db, taken.ticket);
  assert.deepEqual(summary(await historyRows(db, key)), [[Number(taken.ticket), "test", null, MACHINE, 8201, "released"]]);
});

test("1.17 · releasing a hold by key and session leaves one released history row with that session, and a release that deletes nothing leaves none", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const held = await seam.holdLease({ db, key, holder: sessionHolder(8301, "session-a"), live: () => true });
  assert.ok(held.ok, JSON.stringify(held));

  assert.equal(await seam.releaseLease({ db, key, session: "session-b" }), false);
  assert.deepEqual(await historyRows(db, key), [], "another session's release ends nothing");
  assert.equal(await seam.releaseLease({ db, key, session: "session-a" }), true);
  assert.equal(await seam.releaseLease({ db, key, session: "session-a" }), false);
  const rows = await historyRows(db, key);
  assert.deepEqual(summary(rows), [[Number(held.held.ticket), "test", "session-a", MACHINE, 8301, "released"]]);
  assert.ok(rows[0]!.held_at !== null && rows[0]!.held_at >= rows[0]!.since && rows[0]!.ended_at >= rows[0]!.held_at);
});

test("1.17 · a refusal-policy take that is not granted leaves one refused history row that was never held, and the standing holder leaves none", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.takeLease({ db, key, capacity: 1, holder: holder(8401), alive: () => true });
  const refused = await seam.takeLease({
    db,
    key,
    capacity: 1,
    policy: "refuse",
    holder: { reason: "turned-away", machine: MACHINE, pid: 8402, session: "session-8402" },
    alive: () => true,
  });
  assert.equal(refused, undefined);
  const rows = await historyRows(db, key);
  assert.deepEqual(summary(rows), [[rows[0]!.ticket, "turned-away", "session-8402", MACHINE, 8402, "refused"]]);
  assert.equal(rows[0]!.held_at, null, "a refused ticket was never granted");
  assert.ok(rows[0]!.ended_at >= rows[0]!.since);
  assert.notEqual(String(rows[0]!.ticket), first.ticket);
  await first.release();
});

test("1.17 · a queue-policy taker whose sleep throws leaves one abandoned history row that was never held", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.takeLease({ db, key, capacity: 1, holder: holder(8501), alive: () => true });
  const stop = new Error("the wait limit ran out");
  await assert.rejects(
    seam.takeLease({
      db,
      key,
      capacity: 1,
      holder: { reason: "gave-up", machine: MACHINE, pid: 8502, session: "session-8502" },
      alive: () => true,
      sleep: async () => { throw stop; },
    }),
    stop,
  );
  const rows = await historyRows(db, key);
  assert.deepEqual(summary(rows), [[rows[0]!.ticket, "gave-up", "session-8502", MACHINE, 8502, "abandoned"]]);
  assert.equal(rows[0]!.held_at, null);
  assert.ok(rows[0]!.ended_at >= rows[0]!.since);
  await first.release();
});

test("1.17 · a take that gives up on a look error after its ticket was queued leaves one abandoned history row, and one that failed before its ticket existed leaves none", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.takeLease({ db, key, capacity: 1, holder: holder(8601), alive: () => true });
  const g = gate();
  let reads = 0;
  const failing = seam.takeLease({
    db,
    key,
    capacity: () => {
      reads += 1;
      if (reads >= 2) throw new Error("capacity reader failed");
      return 1;
    },
    holder: { reason: "look-failed", machine: MACHINE, pid: 8602, session: "session-8602" },
    alive: () => true,
    sleep: g.sleep,
  });
  const outcome = assert.rejects(failing, /capacity reader failed/);
  await looks(g, 1);
  g.open();
  await outcome;
  const rows = await historyRows(db, key);
  assert.deepEqual(summary(rows), [[rows[0]!.ticket, "look-failed", "session-8602", MACHINE, 8602, "abandoned"]]);
  assert.equal(rows[0]!.held_at, null);

  const never = newKey();
  await assert.rejects(
    seam.takeLease({ db, key: never, capacity: () => { throw new Error("capacity reader failed"); }, holder: holder(8603), alive: () => true }),
    /capacity reader failed/,
  );
  assert.deepEqual(await historyRows(db, never), [], "a ticket that never stood is not history");
  await first.release();
});

test("1.17 · a dead same-machine ticket dropped by takeLease leaves one reaped history row that was held, and the taker's standing ticket leaves none", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const dead = await seam.takeLease({
    db,
    key,
    capacity: 1,
    holder: { reason: "died-holding", machine: MACHINE, pid: 8701, session: "session-8701" },
    alive: () => true,
  });
  const taker = await seam.takeLease({ db, key, capacity: 1, holder: holder(8702), alive: (pid) => pid !== 8701 });
  const rows = await historyRows(db, key);
  assert.deepEqual(summary(rows), [[Number(dead.ticket), "died-holding", "session-8701", MACHINE, 8701, "reaped"]]);
  assert.ok(rows[0]!.held_at !== null && rows[0]!.held_at >= rows[0]!.since && rows[0]!.ended_at >= rows[0]!.held_at);
  await taker.release();
});

test("1.17 · a ticket gone by holdLease's liveness reader leaves one reaped history row, and the new holder's standing ticket leaves none", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const first = await seam.holdLease({ db, key, holder: sessionHolder(8801, "session-a"), live: () => true });
  assert.ok(first.ok, JSON.stringify(first));
  const second = await seam.holdLease({ db, key, holder: sessionHolder(8802, "session-b"), live: async () => false });
  assert.ok(second.ok, JSON.stringify(second));
  const rows = await historyRows(db, key);
  assert.deepEqual(summary(rows), [[Number(first.held.ticket), "test", "session-a", MACHINE, 8801, "reaped"]]);
  assert.ok(rows[0]!.held_at !== null && rows[0]!.ended_at >= rows[0]!.held_at);
  await seam.releaseLease(db, second.held.ticket);
});

test("1.18 · historyOf lists a key's ended tickets in the order they ended, from a time inclusive, as entries with their times and ending, and leaves out other keys", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const other = newKey();
  const ended = [8901, 8902, 8903].map((pid) => ({ pid, session: `session-${pid}` }));
  for (const { pid, session } of ended) {
    const held = await seam.holdLease({ db, key, holder: { ...holder(pid), reason: `r-${pid}`, session }, live: () => true });
    assert.ok(held.ok, JSON.stringify(held));
    await seam.releaseLease({ db, key, session });
  }
  const bystander = await seam.takeLease({ db, key: other, capacity: 1, holder: holder(8999), alive: () => true });
  await bystander.release();
  for (const [pid, at] of [[8901, "03:00"], [8902, "01:00"], [8903, "02:00"]] as const) {
    await db.query(
      "UPDATE lease_history SET since = $3::timestamptz - interval '2 hours', held_at = $3::timestamptz - interval '1 hour', ended_at = $3 WHERE key = $1 AND pid = $2",
      [key, pid, `2026-01-01T${at}:00Z`],
    );
  }

  const all = await history.historyOf(db, key);
  assert.deepEqual(all.map((entry) => entry.pid), [8902, 8903, 8901], "in the order they ended, not the order they queued");
  const middle = all[1]!;
  assert.equal(middle.ticket, String((await historyRows(db, key)).find((row) => row.pid === 8903)!.ticket));
  assert.equal(middle.key, key);
  assert.equal(middle.reason, "r-8903");
  assert.equal(middle.machine, MACHINE);
  assert.equal(middle.session, "session-8903");
  assert.equal(middle.ending, "released");
  assert.equal(middle.since.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(middle.heldAt?.toISOString(), "2026-01-01T01:00:00.000Z");
  assert.equal(middle.endedAt.toISOString(), "2026-01-01T02:00:00.000Z");

  const since = await history.historyOf(db, key, new Date("2026-01-01T02:00:00Z"));
  assert.deepEqual(since.map((entry) => entry.pid), [8903, 8901], "a ticket that ended at the time itself is listed");
  assert.deepEqual((await history.historyOf(db, key, new Date("2026-01-01T04:00:00Z"))), []);
});

async function historyVerb(): Promise<Verb<VerbInputs, VerbPlace>> {
  const loaded = (await import(verbsModule)) as { LEASES_FAMILIES: readonly VerbFamily<VerbPlace>[] };
  return loaded.LEASES_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "history")!;
}

test("1.18 · `storytree leases history <key>` lists the key's ended tickets oldest first, one line each with ticket, reason, how long it waited and how it ended, only those ended at or after --since, and its data carries the rows", async (t) => {
  const storytree = await server(t);
  const db = await seam.leasesPool(storytree);
  const verbHistory = await historyVerb();
  assert.ok(verbHistory, "the leases family has a verb named history");
  const key = newKey();
  const held = await seam.holdLease({ db, key, holder: { reason: "holder", machine: MACHINE, pid: 61, session: "session-61" }, live: () => true });
  assert.ok(held.ok, JSON.stringify(held));
  const turnedAway = await seam.takeLease({ db, key, capacity: 1, policy: "refuse", holder: { reason: "turned-away", machine: MACHINE, pid: 63, session: "session-63" }, alive: () => true });
  assert.equal(turnedAway, undefined);
  await seam.releaseLease({ db, key, session: "session-61" });
  for (const pid of [62, 64]) {
    const lease = await seam.takeLease({ db, key, capacity: 1, holder: { reason: `done-${pid}`, machine: MACHINE, pid, session: `session-${pid}` }, alive: () => true });
    await lease.release();
  }
  for (const [pid, hoursAgo] of [[61, 5], [63, 4], [62, 3], [64, 1]] as const) {
    await db.query(
      `UPDATE lease_history SET ended_at = now() - make_interval(hours => $3),
         since = now() - make_interval(hours => $3) - interval '90 minutes',
         held_at = CASE WHEN held_at IS NULL THEN NULL ELSE now() - make_interval(hours => $3) - interval '30 minutes' END
       WHERE key = $1 AND pid = $2`,
      [key, pid, hoursAgo],
    );
  }

  const context = verbContext(storytree, "manager-session");
  const everything = await verbHistory.act({ key }, context, words);
  const lines = everything.text.split("\n");
  const at = (reason: string): number => lines.findIndex((line) => line.includes(reason));
  assert.deepEqual([at("holder"), at("turned-away"), at("done-62"), at("done-64")].map((n) => n >= 0), [true, true, true, true], everything.text);
  assert.ok(at("holder") < at("turned-away") && at("turned-away") < at("done-62") && at("done-62") < at("done-64"), `oldest first: ${everything.text}`);
  assert.match(lines[at("holder")]!, /waited 1h00m/);
  assert.match(lines[at("holder")]!, /released/);
  assert.match(lines[at("turned-away")]!, /refused/);
  assert.match(lines[at("done-62")]!, new RegExp(`ticket ${(await historyRows(db, key)).find((row) => row.pid === 62)!.ticket}\\b`));
  assert.match(lines[at("done-62")]!, /waited 1h00m/);
  const rows = (everything.data as { history: HistoryEntry[] }).history;
  assert.deepEqual(rows.map((row) => [row.pid, row.reason, row.session, row.machine, row.key, row.ending]), [
    [61, "holder", "session-61", MACHINE, key, "released"],
    [63, "turned-away", "session-63", MACHINE, key, "refused"],
    [62, "done-62", "session-62", MACHINE, key, "released"],
    [64, "done-64", "session-64", MACHINE, key, "released"],
  ]);
  assert.ok(rows[0]!.since instanceof Date && rows[0]!.heldAt instanceof Date && rows[0]!.endedAt instanceof Date);
  assert.equal(rows[1]!.heldAt, undefined, "a refused ticket was never held");
  assert.equal(rows[0]!.heldAt!.getTime() - rows[0]!.since.getTime(), 60 * 60_000, "its wait is held_at minus since");

  const recent = await verbHistory.act({ key, since: new Date(Date.now() - 3.5 * 3_600_000).toISOString() }, context, words);
  assert.deepEqual((recent.data as { history: HistoryEntry[] }).history.map((row) => row.pid), [62, 64]);
  assert.doesNotMatch(recent.text, /turned-away|holder/);
});

test("1.18 · `storytree leases history` of a key with no ended ticket says so and carries no rows", async (t) => {
  const storytree = await server(t);
  const verbHistory = await historyVerb();
  assert.ok(verbHistory, "the leases family has a verb named history");
  const answer = await verbHistory.act({ key: newKey() }, verbContext(storytree, "manager-session"), words);
  assert.deepEqual((answer.data as { history: HistoryEntry[] }).history, []);
  assert.match(answer.text, /no ended ticket|No ended ticket/i);
});

test("1.18 · `storytree leases history <key>` says on a granted ticket's line how long it held, and on a never-granted ticket's line no held duration", async (t) => {
  const storytree = await server(t);
  const db = await seam.leasesPool(storytree);
  const verbHistory = await historyVerb();
  assert.ok(verbHistory, "the leases family has a verb named history");
  const key = newKey();
  const granted = await seam.takeLease({ db, key, capacity: 1, holder: { reason: "ran-long", machine: MACHINE, pid: 71, session: "session-71" }, alive: () => true });
  await granted.release();
  const held = await seam.holdLease({ db, key, holder: { reason: "occupying", machine: MACHINE, pid: 72, session: "session-72" }, live: () => true });
  assert.ok(held.ok, JSON.stringify(held));
  const turnedAway = await seam.takeLease({ db, key, capacity: 1, policy: "refuse", holder: { reason: "turned-away", machine: MACHINE, pid: 73, session: "session-73" }, alive: () => true });
  assert.equal(turnedAway, undefined);
  await seam.releaseLease({ db, key, session: "session-72" });
  await db.query(
    `UPDATE lease_history SET ended_at = now() - interval '1 hour',
       held_at = now() - interval '1 hour' - interval '125 minutes',
       since = now() - interval '1 hour' - interval '170 minutes'
     WHERE key = $1 AND pid = 71`,
    [key],
  );
  await db.query(
    `UPDATE lease_history SET ended_at = now() - interval '30 minutes', held_at = now() - interval '45 minutes', since = now() - interval '50 minutes'
     WHERE key = $1 AND pid = 72`,
    [key],
  );
  await db.query(`UPDATE lease_history SET ended_at = now() - interval '20 minutes', since = now() - interval '35 minutes' WHERE key = $1 AND pid = 73`, [key]);

  const answer = await verbHistory.act({ key }, verbContext(storytree, "manager-session"), words);
  const lines = answer.text.split("\n");
  const lineOf = (reason: string): string => lines.find((line) => line.includes(reason)) ?? `no line for ${reason} in ${answer.text}`;
  assert.match(lineOf("ran-long"), /waited 45m/);
  assert.match(lineOf("ran-long"), /held 2h05m/);
  assert.match(lineOf("occupying"), /waited 5m/);
  assert.match(lineOf("occupying"), /held 15m/);
  assert.match(lineOf("turned-away"), /refused/);
  assert.doesNotMatch(lineOf("turned-away"), /held/);
});

test("1.18 · `storytree leases history <key>` declares --since optional and, run without it, lists every ended ticket of the key however long ago it ended", async (t) => {
  const storytree = await server(t);
  const db = await seam.leasesPool(storytree);
  const verbHistory = await historyVerb();
  assert.ok(verbHistory, "the leases family has a verb named history");
  assert.equal((verbHistory.inputs.since as { optional?: true } | undefined)?.optional, true, "--since may be left out");
  assert.equal((verbHistory.inputs.key as { optional?: true } | undefined)?.optional, undefined, "the key is required");
  const key = newKey();
  for (const [pid, daysAgo] of [[81, 400], [82, 30], [83, 0]] as const) {
    const lease = await seam.takeLease({ db, key, capacity: 1, holder: { reason: `old-${pid}`, machine: MACHINE, pid, session: `session-${pid}` }, alive: () => true });
    await lease.release();
    await db.query(
      `UPDATE lease_history SET ended_at = now() - make_interval(days => $3), held_at = now() - make_interval(days => $3) - interval '1 minute', since = now() - make_interval(days => $3) - interval '2 minutes'
       WHERE key = $1 AND pid = $2`,
      [key, pid, daysAgo],
    );
  }
  const answer = await verbHistory.act({ key }, verbContext(storytree, "manager-session"), words);
  assert.deepEqual((answer.data as { history: HistoryEntry[] }).history.map((row) => row.pid), [81, 82, 83]);
});

test("1.18 · `storytree leases history <key> --since <not a time>` is refused as a VerbRefusal saying --since is not a time", async (t) => {
  const storytree = await server(t);
  const verbHistory = await historyVerb();
  assert.ok(verbHistory, "the leases family has a verb named history");
  await assert.rejects(
    verbHistory.act({ key: newKey(), since: "last tuesday-ish" }, verbContext(storytree, "manager-session"), words),
    (error: unknown) => error instanceof VerbRefusal && error.message === "--since last tuesday-ish is not a time",
  );
});

test("1.17 · a release whose delete fails rejects with that error, leaves the ticket standing with no history row, and leaves no transaction open", async (t) => {
  const observer = await seam.leasesPool(await server(t));
  const real = new pg.Pool({ ...observer.options, max: 1, application_name: "release-delete-fails" });
  t.after(() => real.end());
  const key = newKey();
  const lease = await seam.takeLease({ db: real, key, capacity: 1, holder: holder(8701), alive: () => true });
  const failure = new Error("the delete failed");
  const failing = {
    query: (sql: unknown, ...rest: unknown[]) =>
      typeof sql === "string" && sql.startsWith("DELETE") ? Promise.reject(failure) : (real.query as (...args: unknown[]) => unknown)(sql, ...rest),
  } as unknown as pg.Pool;

  await assert.rejects(seam.releaseLease(failing, lease.ticket), (error: unknown) => error === failure);
  await assert.rejects(seam.releaseLease({ db: failing, key, session: "session-8701" }), (error: unknown) => error === failure);

  assert.deepEqual((await moves.queueOf(observer, key)).map((entry) => String(entry.ticket)), [String(lease.ticket)], "the failed release left the ticket standing");
  assert.deepEqual(await historyRows(observer, key), [], "a release that did not delete is not history");
  const open = await observer.query("SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'release-delete-fails' AND state = 'idle in transaction'");
  assert.equal(open.rowCount, 0, "the failed release's transaction was rolled back");
  await seam.releaseLease(real, lease.ticket);
  assert.deepEqual(summary(await historyRows(observer, key)), [[Number(lease.ticket), "test", null, MACHINE, 8701, "released"]]);
});

interface MoveTarget {
  session: string;
  reason: string;
  machine: string;
  pid: number;
}

const expiry = leases as unknown as {
  expireLease(options: { db: pg.Pool; key: string; session: string; ending: Ending | "moved" }): Promise<boolean>;
  moveLease(options: { db: pg.Pool; key: string; from: string; to: MoveTarget; by: string; reason: string }): Promise<boolean>;
};

function racers(t: TestContext, observer: pg.Pool, names: readonly string[]): pg.Pool[] {
  return names.map((name) => {
    const pool = new pg.Pool({ ...observer.options, max: 1, application_name: `lease-race-${name}` });
    t.after(() => pool.end());
    return pool;
  });
}

const target = (session: string, pid: number): MoveTarget => ({ session, reason: `handed to ${session}`, machine: MACHINE, pid });

test("1.19 · two actors expiring one lease at once: exactly one is answered true, the other false, and the key's history holds one ended row for that ticket with the winner's ending", async (t) => {
  const observer = await seam.leasesPool(await server(t));
  const [one, other] = racers(t, observer, ["expire-a", "expire-b"]) as [pg.Pool, pg.Pool];
  for (let round = 0; round < 8; round += 1) {
    const key = newKey();
    const held = await seam.holdLease({ db: observer, key, holder: sessionHolder(9001, "session-a"), live: () => true });
    assert.ok(held.ok, JSON.stringify(held));
    const endings = round % 2 === 0 ? (["reaped", "released"] as const) : (["released", "reaped"] as const);
    const answers = await Promise.all([
      expiry.expireLease({ db: one, key, session: "session-a", ending: endings[0] }),
      expiry.expireLease({ db: other, key, session: "session-a", ending: endings[1] }),
    ]);
    assert.deepEqual([...answers].sort(), [false, true], `round ${round}: ${JSON.stringify(answers)}`);
    assert.deepEqual(await moves.queueOf(observer, key), [], `round ${round}: the lease is freed`);
    const rows = await historyRows(observer, key);
    assert.deepEqual(summary(rows), [[Number(held.held.ticket), "test", "session-a", MACHINE, 9001, endings[answers.indexOf(true)]!]], `round ${round}: one ended row, with the winner's ending`);
  }
});

test("1.19 · expiring a key for a session that holds no ticket on it answers false and deletes nothing, leaving another session's ticket and the same session's ticket on another key standing", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const elsewhere = newKey();
  const held = await seam.holdLease({ db, key, holder: sessionHolder(9101, "session-a"), live: () => true });
  const same = await seam.holdLease({ db, key: elsewhere, holder: sessionHolder(9101, "session-b"), live: () => true });
  assert.ok(held.ok && same.ok, JSON.stringify([held, same]));

  assert.equal(await expiry.expireLease({ db, key, session: "session-b", ending: "reaped" }), false);
  assert.equal(await expiry.expireLease({ db, key: newKey(), session: "session-a", ending: "reaped" }), false);
  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => [entry.session, entry.ticket]), [["session-a", held.held.ticket]]);
  assert.deepEqual((await moves.queueOf(db, elsewhere)).map((entry) => [entry.session, entry.ticket]), [["session-b", same.held.ticket]]);
  assert.deepEqual(await historyRows(db, key), []);
  assert.deepEqual(await historyRows(db, elsewhere), []);

  assert.equal(await expiry.expireLease({ db, key, session: "session-a", ending: "abandoned" }), true);
  assert.equal(await expiry.expireLease({ db, key, session: "session-a", ending: "abandoned" }), false, "a second expiry finds nothing to free");
  assert.deepEqual(summary(await historyRows(db, key)), [[Number(held.held.ticket), "test", "session-a", MACHINE, 9101, "abandoned"]]);
});

test("1.20 · moveLease ends the from-session's ticket as moved and leaves the to-session holding the place with its own holder details, answering true", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const held = await seam.holdLease({ db, key, holder: sessionHolder(9201, "session-a"), live: () => true });
  assert.ok(held.ok, JSON.stringify(held));

  const answer = await expiry.moveLease({ db, key, from: "session-a", to: { session: "session-b", reason: "carrying the pull request", machine: "laptop", pid: 9202 }, by: "watcher", reason: "pull request opened" });
  assert.equal(answer, true);
  const [now, ...rest] = await moves.queueOf(db, key);
  assert.deepEqual(rest, [], "one holder after the move");
  assert.ok(now !== undefined && now.heldAt instanceof Date, "the to-session holds the place");
  assert.deepEqual({ session: now.session, reason: now.reason, machine: now.machine, pid: now.pid }, { session: "session-b", reason: "carrying the pull request", machine: "laptop", pid: 9202 });
  assert.notEqual(now.ticket, held.held.ticket, "the to-session's ticket is its own");
  assert.deepEqual(summary(await historyRows(db, key)), [[Number(held.held.ticket), "test", "session-a", MACHINE, 9201, "moved"]], "only the from-ticket ended, and it says moved");
});

test("1.20 · a move whose from-session holds no ticket on the key answers false and changes nothing: the standing holder stays, the to-session gets no ticket and no history row is written", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const held = await seam.holdLease({ db, key, holder: sessionHolder(9301, "session-a"), live: () => true });
  assert.ok(held.ok, JSON.stringify(held));

  assert.equal(await expiry.moveLease({ db, key, from: "session-x", to: target("session-b", 9302), by: "watcher", reason: "not the holder" }), false);
  assert.equal(await expiry.moveLease({ db, key: newKey(), from: "session-a", to: target("session-b", 9302), by: "watcher", reason: "another key" }), false);
  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => [entry.session, entry.ticket]), [["session-a", held.held.ticket]]);
  assert.deepEqual(await historyRows(db, key), []);
});

test("1.20 · two actors moving one lease to different sessions at once: exactly one is answered true, one holder stands after, and the from-ticket has one moved history row", async (t) => {
  const observer = await seam.leasesPool(await server(t));
  const [one, other] = racers(t, observer, ["move-a", "move-b"]) as [pg.Pool, pg.Pool];
  for (let round = 0; round < 8; round += 1) {
    const key = newKey();
    const held = await seam.holdLease({ db: observer, key, holder: sessionHolder(9401, "session-a"), live: () => true });
    assert.ok(held.ok, JSON.stringify(held));
    const answers = await Promise.all([
      expiry.moveLease({ db: one, key, from: "session-a", to: target("session-b", 9402), by: "watcher", reason: "first" }),
      expiry.moveLease({ db: other, key, from: "session-a", to: target("session-c", 9403), by: "manager", reason: "second" }),
    ]);
    assert.deepEqual([...answers].sort(), [false, true], `round ${round}: ${JSON.stringify(answers)}`);
    assert.deepEqual((await moves.queueOf(observer, key)).map((entry) => entry.session), [answers[0] ? "session-b" : "session-c"], `round ${round}: one holder, the winner's`);
    assert.deepEqual(summary(await historyRows(observer, key)), [[Number(held.held.ticket), "test", "session-a", MACHINE, 9401, "moved"]], `round ${round}: one moved row`);
  }
});

test("1.20 · a move and an expiry of one lease at once: exactly one is answered true, and the lease is moved or freed once, never both and never two holders", async (t) => {
  const observer = await seam.leasesPool(await server(t));
  const [mover, expirer] = racers(t, observer, ["mix-move", "mix-expire"]) as [pg.Pool, pg.Pool];
  for (let round = 0; round < 8; round += 1) {
    const key = newKey();
    const held = await seam.holdLease({ db: observer, key, holder: sessionHolder(9501, "session-a"), live: () => true });
    assert.ok(held.ok, JSON.stringify(held));
    const [moved, expired] = await Promise.all([
      expiry.moveLease({ db: mover, key, from: "session-a", to: target("session-b", 9502), by: "watcher", reason: "carry it" }),
      expiry.expireLease({ db: expirer, key, session: "session-a", ending: "reaped" }),
    ]);
    assert.notEqual(moved, expired, `round ${round}: exactly one acted (${moved}, ${expired})`);
    assert.deepEqual((await moves.queueOf(observer, key)).map((entry) => entry.session), moved ? ["session-b"] : [], `round ${round}`);
    assert.deepEqual(summary(await historyRows(observer, key)), [[Number(held.held.ticket), "test", "session-a", MACHINE, 9501, moved ? "moved" : "reaped"]], `round ${round}`);
  }
});

test("1.20 · moving a lease to a session that already holds a ticket on the key leaves exactly one ticket for that session and ends the from-ticket as moved", async (t) => {
  const db = await seam.leasesPool(await server(t));
  const key = newKey();
  const from = await seam.takeLease({ db, key, capacity: 2, holder: { ...holder(9601), session: "session-a" }, alive: () => true });
  await seam.takeLease({ db, key, capacity: 2, holder: { ...holder(9602), session: "session-b" }, alive: () => true });
  assert.deepEqual((await moves.queueOf(db, key)).map((entry) => entry.session), ["session-a", "session-b"]);

  await expiry.moveLease({ db, key, from: "session-a", to: target("session-b", 9603), by: "watcher", reason: "carry it" });

  const standing = await moves.queueOf(db, key);
  assert.deepEqual(standing.map((entry) => entry.session), ["session-b"], `one ticket for session-b and none for session-a: ${JSON.stringify(standing)}`);
  assert.ok(standing[0]!.heldAt instanceof Date, "session-b holds the place");
  const ended = (await historyRows(db, key)).find((row) => String(row.ticket) === from.ticket);
  assert.equal(ended?.ending, "moved", "the from-ticket ended as moved");
});
