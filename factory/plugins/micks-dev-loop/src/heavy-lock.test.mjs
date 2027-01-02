import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import * as heavyLock from "./heavy-lock.mjs";
import { acquireHeavyLock, clearAbandonedHeavyLock, HOLDER_ENV, heavyLockBusy, runHeavyCommand } from "./heavy-lock.mjs";
import { reach } from "./reach.mjs";
import { storytree } from "./testing.mjs";

const { quietFor, removeTemp, scaled, waitUntil } = await reach(storytree, "@storytree/test-waits", ["@storytree/base-dev-loop"]);
const { killTree, laneFreeEnv } = await reach(storytree, "@storytree/base-dev-loop/unit-run");
const { connect } = await reach(storytree, "@storytree/library");
const { leasesPool, queueOf, takeLease } = await reach(storytree, "@storytree/leases", ["@storytree/session-management"]);

const testPostgres = () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  return url;
};

function configureLeaseHome(home, raw = testPostgres()) {
  const url = new URL(raw);
  const password = decodeURIComponent(url.password);
  url.password = "";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: url.href } }));
  return { PGPASSWORD: password };
}

const leaseKey = (home, machine = hostname()) => `heavy-runs:${machine}:${home}`;

async function leaseReader(t, home, machine) {
  const server = await connect({ url: testPostgres() });
  const db = await leasesPool(server);
  const key = leaseKey(home, machine);
  t.after(async () => {
    await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    await server.close();
  });
  return { db, key, tickets: () => queueOf(db, key) };
}

function leaseOpener() {
  return async () => {
    const server = await connect({ url: testPostgres() });
    return { db: await leasesPool(server), close: () => server.close() };
  };
}

function commandMachine(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "heavy-command-"));
  const children = [];
  t.after(async () => {
    for (const { child, done } of children) { killTree(child); await done.catch(() => {}); }
    await removeTemp(dir);
  });
  const noRoom = path.join(dir, "no-room-pool.json");
  writeFileSync(noRoom, JSON.stringify({ reserve: { cores: 100000, memory: "100000G" } }));
  const env = { ...process.env, STORYTREE_HOME: dir, AGENT_POOL_CONFIG: noRoom, ...configureLeaseHome(dir) };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const start = (args, extraEnv = {}, cwd = dir) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    const done = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", code => resolve({ code, output }));
    });
    children.push({ child, done });
    return { child, done, output: () => output };
  };
  const wrapper = (...args) => start([fileURLToPath(new URL("./heavy-lock.mjs", import.meta.url)), "--", ...args]);
  return { dir, env, start, wrapper };
}

function until(check) {
  return waitUntil(check, 20_000, `the command to reach ${check}`);
}

test("13.13 a full run holds the shared heavy-run lease; a second waits naming its branch, pid, checkout, start and the legacy lock to delete, and starts on release", { timeout: 60_000 }, async (t) => {
  const { dir, start, wrapper } = commandMachine(t);
  const { key, tickets } = await leaseReader(t, dir);
  const stopFile = path.join(dir, "stop-holder");
  const holder = start(["--input-type=module", "-e", `
    import { existsSync } from 'node:fs';
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    const release = await acquireHeavyLock({ root: process.cwd(), what: 'holder' });
    console.log('holding');
    const timer = setInterval(async () => { if (existsSync(${JSON.stringify(stopFile)})) { clearInterval(timer); await release(); } }, 25);
  `]);
  await until(() => holder.output().includes("holding"));
  const held = await tickets();
  assert.equal(held.length, 1, JSON.stringify(held));
  assert.equal(held[0].key, key);
  assert.equal(held[0].pid, holder.child.pid);
  assert.ok(held[0].heldAt, "the only ticket holds the lease");
  const capture = wrapper(process.execPath, "-e", "console.log('capture started')");
  await until(() => /waiting for/.test(capture.output()));
  assert.ok(capture.output().includes("no branch"), capture.output());
  assert.ok(capture.output().includes(`pid ${holder.child.pid}`), capture.output());
  assert.ok(capture.output().includes(dir), capture.output());
  assert.ok(capture.output().includes(`since ${held[0].since.toISOString()}`), capture.output());
  const waiting = capture.output().split("\n").find((line) => line.includes("heavy-run lock: waiting for"));
  assert.ok(waiting?.endsWith(`(${path.join(dir, "heavy-run.lock")})`), capture.output());
  assert.equal(waiting?.includes(key), false, capture.output());
  assert.doesNotMatch(capture.output(), /capture started/);
  writeFileSync(stopFile, "stop");
  assert.equal((await holder.done).code, 0, holder.output());
  const result = await capture.done;
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /capture started/);
  assert.deepEqual(await tickets(), []);
});

test("13.13 the lease a full run holds is the one of this machine and storytree home, where micks-agent-runner's test line counts the runs waiting behind it: the two waiters and not the holder, with STORYTREE_HOME set or not, and none once they have left", { timeout: 60_000 }, async (t) => {
  const { readTestLine } = await import("micks-agent-runner/test-line");
  const userHome = mkdtempSync(path.join(tmpdir(), "heavy-line-"));
  t.after(() => removeTemp(userHome));
  const home = path.join(userHome, ".storytree", "0.3");
  mkdirSync(home, { recursive: true });
  const { tickets } = await leaseReader(t, home);
  const leases = leaseOpener();
  let stop = false;
  const run = (extra) => acquireHeavyLock({ root: userHome, what: "a whole run", env: { STORYTREE_HOME: home }, leases, headroom: async () => ({ room: false }), pollMs: 20, log: () => {}, ...extra });
  const release = await run();
  const waiters = [run({ stopped: () => stop }), run({ stopped: () => stop })].map((waiter) => waiter.then((giveBack) => giveBack(), () => {}));
  try {
    await waitUntil(async () => (await tickets()).length === 3, 20_000, "the holder and two waiters queued on the lease of this machine and storytree home");
    assert.deepEqual(await readTestLine({ limit: 2, env: { STORYTREE_HOME: home }, home: "/another-home", leases }), { waiting: 2, limit: 2, holds: true });
    assert.deepEqual(await readTestLine({ limit: 3, env: {}, home: userHome, leases }), { waiting: 2, limit: 3, holds: false },
      "with no STORYTREE_HOME the home's .storytree/0.3 is the storytree home");
  } finally {
    stop = true;
    await Promise.all(waiters);
    await release();
  }
  assert.deepEqual(await readTestLine({ limit: 1, env: { STORYTREE_HOME: home }, leases }), { waiting: 0, limit: 1, holds: false });
});

const roomy = async () => ({ room: true, said: "free CPU 9.0 cores, free memory 12.0 GB, reserve 2 cores and 3.0 GB" });
const cramped = async () => ({ room: false, said: "free CPU 1.0 cores, free memory 2.0 GB, reserve 2 cores and 3.0 GB" });

async function headroomMachine(t, machine) {
  const { dir, env } = commandMachine(t);
  const reader = await leaseReader(t, dir, machine);
  const leases = leaseOpener();
  const checkout = (name, branch) => {
    const root = path.join(dir, name);
    mkdirSync(root);
    spawnSync("git", ["init", "-q", "-b", branch], { cwd: root });
    return root;
  };
  const run = (name, headroom, { roots = checkout(name, `branch-${name}`), waitMs = 10_000 } = {}) => {
    const lines = [];
    const taken = acquireHeavyLock({ root: roots, what: name, env: { ...env }, leases, machine, headroom, waitMs, pollMs: 25, log: (line) => lines.push(line) });
    taken.catch(() => {});
    return { lines, taken, root: roots };
  };
  const held = async () => (await reader.tickets()).filter(({ heldAt }) => heldAt !== undefined);
  return { dir, env, leases, reader, run, held };
}

test("13.1 a second whole run takes the lease while the first holds it when the machine's headroom says room, and says it was admitted on that headroom once", { timeout: 60_000 }, async (t) => {
  const { run, held, reader } = await headroomMachine(t, "headroom-room");
  const first = run("first", roomy);
  const releaseFirst = await first.taken;
  assert.deepEqual(first.lines.filter((line) => /admitted/.test(line)), [], "the first run on a free lock is admitted on nothing");
  const second = run("second", roomy);
  const releaseSecond = await second.taken;
  assert.equal((await held()).length, 2, JSON.stringify(await reader.tickets()));
  const admitted = second.lines.filter((line) => /a second whole run, admitted on the machine's headroom/.test(line));
  assert.equal(admitted.length, 1, second.lines.join("\n"));
  assert.ok(admitted[0].includes("free CPU 9.0 cores, free memory 12.0 GB, reserve 2 cores and 3.0 GB"), admitted[0]);
  assert.ok(admitted[0].startsWith("heavy-run lock: a second whole run, admitted on the machine's headroom ("), admitted[0]);
  assert.doesNotMatch(second.lines.join("\n"), /waiting for/);
  await releaseSecond();
  await releaseFirst();
  assert.deepEqual(await reader.tickets(), []);
});

test("13.1 a second whole run waits, queued and not holding, when the machine's headroom says no room, naming the first run's branch and checkout, and takes the lease once the first releases it", { timeout: 60_000 }, async (t) => {
  const { run, held, reader } = await headroomMachine(t, "headroom-none");
  const first = run("first", cramped);
  const releaseFirst = await first.taken;
  const second = run("second", cramped);
  await until(() => second.lines.some((line) => /waiting for/.test(line)));
  const [holder, waiter] = await reader.tickets();
  assert.equal(holder.heldAt !== undefined, true, "the first holds");
  assert.equal(waiter.heldAt, undefined, "the second is queued, not holding");
  assert.equal((await held()).length, 1);
  const waiting = second.lines.find((line) => /waiting for/.test(line));
  assert.ok(waiting.includes("branch-first"), waiting);
  assert.ok(waiting.includes(first.root), waiting);
  assert.ok(waiting.includes(`since ${holder.since.toISOString()}`), waiting);
  assert.doesNotMatch(second.lines.join("\n"), /admitted/);
  await releaseFirst();
  const releaseSecond = await second.taken;
  assert.deepEqual((await reader.tickets()).map(({ pid, heldAt }) => ({ pid, held: heldAt !== undefined })), [{ pid: process.pid, held: true }]);
  assert.doesNotMatch(second.lines.join("\n"), /admitted/, "it took the lock alone, not on headroom");
  await releaseSecond();
  assert.deepEqual(await reader.tickets(), []);
});

for (const [how, headroom] of [["throws at once", () => { throw new Error("no /proc"); }], ["rejects", async () => { throw new Error("no /proc"); }]]) {
  test(`13.1 a second whole run whose headroom reading ${how} counts as no room: it waits queued behind the first, never admitted, and takes the lease once the first releases it`, { timeout: 60_000 }, async (t) => {
    const { run, held, reader } = await headroomMachine(t, `headroom-${how.replace(/\W+/g, "-")}`);
    const first = run("first", cramped);
    const releaseFirst = await first.taken;
    const second = run("second", headroom);
    await until(() => second.lines.some((line) => /waiting for/.test(line)));
    const [holder, waiter] = await reader.tickets();
    assert.equal(holder.heldAt !== undefined, true, "the first holds");
    assert.equal(waiter.heldAt, undefined, "the second is queued, not holding");
    assert.equal((await held()).length, 1, JSON.stringify(await reader.tickets()));
    assert.doesNotMatch(second.lines.join("\n"), /admitted/);
    await releaseFirst();
    const releaseSecond = await second.taken;
    assert.equal((await held()).length, 1);
    assert.doesNotMatch(second.lines.join("\n"), /admitted/, "it took the lock alone, not on headroom");
    await releaseSecond();
    assert.deepEqual(await reader.tickets(), []);
  });
}

test("13.1 a third whole run waits while two hold even with room, and takes the lease when one of them releases it", { timeout: 60_000 }, async (t) => {
  const { run, held, reader } = await headroomMachine(t, "headroom-third");
  const releaseFirst = await run("first", roomy).taken;
  const releaseSecond = await run("second", roomy).taken;
  assert.equal((await held()).length, 2);
  const third = run("third", roomy);
  await until(() => third.lines.some((line) => /waiting for/.test(line)));
  assert.deepEqual((await reader.tickets()).map(({ heldAt }) => heldAt !== undefined), [true, true, false]);
  assert.equal((await held()).length, 2, "never more than two whole runs at once");
  await releaseFirst();
  const releaseThird = await third.taken;
  assert.equal((await held()).length, 2);
  assert.equal(third.lines.filter((line) => /a second whole run, admitted on the machine's headroom/.test(line)).length, 1, third.lines.join("\n"));
  await releaseSecond();
  await releaseThird();
  assert.deepEqual(await reader.tickets(), []);
});

test("13.1 the busy check names every holder when two whole runs hold the lock, each by branch and checkout", async (t) => {
  const { dir, env, leases, run } = await headroomMachine(t, "headroom-busy");
  const releaseFirst = await run("first", roomy).taken;
  const releaseSecond = await run("second", roomy).taken;
  const busy = await heavyLockBusy(dir, () => {}, leases, { env, machine: "headroom-busy" });
  assert.match(busy, /^the heavy-run lock is held by branch-first \(pid \d+, .*first, since \S+\) and branch-second \(pid \d+, .*second, since \S+\), and 0 runs wait on it$/, busy);
  await releaseSecond();
  assert.match(await heavyLockBusy(dir, () => {}, leases, { env, machine: "headroom-busy" }), /^the heavy-run lock is held by branch-first \(pid \d+, [^)]*\), and 0 runs wait on it$/);
  await releaseFirst();
});

test("13.1 a locked command preserves arguments, cwd and failure status and its nested acquisition inherits the hold", { timeout: 60_000 }, async (t) => {
  const { dir, wrapper } = commandMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const script = path.join(dir, "capture with spaces.mjs");
  const stop = path.join(dir, "stop-capture");
  writeFileSync(script, `
    import { existsSync } from 'node:fs';
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    const release = await acquireHeavyLock({ root: process.cwd(), what: 'nested', waitMs: 0 });
    console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
    await release();
    const timer = setInterval(() => { if (existsSync(${JSON.stringify(stop)})) { clearInterval(timer); process.exitCode = 7; } }, 25);
  `);
  const args = ["--", "two words", 'a"b', "$literal", "a;b"];
  const capture = wrapper(process.execPath, script, ...args);
  await until(() => capture.output().includes('"args"'));
  assert.deepEqual((await tickets()).map(({ heldAt }) => heldAt !== undefined), [true], "the wrapper holds one shared lease");
  writeFileSync(stop, "stop");
  const result = await capture.done;
  assert.equal(result.code, 7, result.output);
  assert.deepEqual(JSON.parse(result.output.trim().split("\n").at(-1)), { args, cwd: realpathSync(dir) });
  assert.deepEqual(await tickets(), []);
  const missing = await wrapper(path.join(dir, "missing-command")).done;
  assert.equal(missing.code, 1, missing.output);
  assert.match(missing.output, /ENOENT/);
  assert.deepEqual(await tickets(), []);
});

test("13.13 HOLDER_ENV carries only the granted ticket while it is held, so a nested full run takes no second ticket and releases nothing", async (t) => {
  const { dir, env } = commandMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const leases = leaseOpener();
  const release = await acquireHeavyLock({ root: dir, what: "outer", env, leases, log: () => {} });
  const [held] = await tickets();
  assert.ok(held?.heldAt, "the outer run holds a lease");
  assert.equal(env[HOLDER_ENV], held.ticket);
  const nested = await acquireHeavyLock({ root: dir, what: "nested", waitMs: 0, env, leases, log: () => {} });
  await nested();
  assert.equal(env[HOLDER_ENV], held.ticket);
  assert.deepEqual((await tickets()).map(({ ticket }) => ticket), [held.ticket]);
  await release();
  assert.equal(env[HOLDER_ENV], undefined);
  assert.deepEqual(await tickets(), []);
});

async function wholeRunInAnotherProcess(t, container = {}) {
  const { dir, env, start } = commandMachine(t);
  delete env.CLAUDE_CODE_REMOTE;
  Object.assign(env, container);
  const machine = heavyLock.machineLabel({ env, home: dir });
  const reader = await leaseReader(t, dir, machine);
  const stopFile = path.join(dir, "stop-holder");
  const holder = start(["--input-type=module", "-e", `
    import { existsSync } from 'node:fs';
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    const release = await acquireHeavyLock({ root: process.cwd(), what: 'holder' });
    console.log('under ' + JSON.stringify(process.env));
    let released = false;
    setInterval(async () => {
      if (released || !existsSync(${JSON.stringify(stopFile)})) return;
      released = true;
      await release();
      console.log('released');
    }, 25);
  `]);
  await until(() => /^under .*\n/m.test(holder.output()));
  const under = JSON.parse(holder.output().match(/^under (.*)$/m)[1]);
  const [held] = await reader.tickets();
  assert.ok(held?.heldAt, "the whole run holds the lease");
  assert.equal(under[HOLDER_ENV], held.ticket, "what it starts carries its ticket");
  return { dir, start, machine, reader, holder, stopFile, under, ticket: held.ticket };
}

const wholeRecords = (dir) => readdirSync(dir).filter((name) => name.startsWith("heavy-run.whole-")).sort();
const recordNames = (...tickets) => tickets.map((ticket) => `heavy-run.whole-${ticket}.json`).sort();

function startedAlone(env) {
  const alone = { ...env };
  delete alone[HOLDER_ENV];
  return alone;
}

async function freeLightSlots(dir, env) {
  const releases = [];
  const takeUntilRefused = async () => {
    for (;;) releases.push(await acquireHeavyLock({ root: dir, what: "probe", scope: "files", waitMs: 0, pollMs: 10, env: startedAlone(env), leases: leaseOpener(), log: () => {} }));
  };
  try {
    await assert.rejects(takeUntilRefused, /waiting for a light slot/);
    return releases.length;
  } finally {
    for (const release of releases) release();
  }
}

const nestedSurroundings = [
  { where: "", container: {}, handedOn: (under) => ({ ...under }) },
  { where: " in a cloud container, with the environment the test runner hands its tests,", container: { CLAUDE_CODE_REMOTE: "true" }, handedOn: laneFreeEnv },
];

for (const [[which, scope], { where, container, handedOn }] of [["a whole run", undefined], ["a run of named test files", "files"]].flatMap((run) => nestedSurroundings.map((surrounding) => [run, surrounding]))) {
  test(`13.26 · ${which} started under a whole run that still holds the lease${where} starts without opening the shared library, takes no ticket and no light slot, and releases nothing`, { timeout: 60_000 }, async (t) => {
    const { dir, reader, under, ticket } = await wholeRunInAnotherProcess(t, container);
    const queued = async () => (await reader.tickets()).map((entry) => entry.ticket);
    let opened = 0;
    const leases = async () => {
      opened += 1;
      throw new Error("the shared library was opened");
    };
    const env = handedOn(under);
    assert.equal(env[HOLDER_ENV], ticket, "the nested run carries the whole run's ticket");
    let release;
    await assert.doesNotReject(async () => {
      release = await acquireHeavyLock({ root: dir, what: "nested", scope, waitMs: 0, env, leases, log: () => {} });
    }, "the nested run starts though the library opener refuses every call");
    assert.equal(opened, 0, "the shared library was never opened");
    assert.deepEqual(await queued(), [ticket]);
    assert.equal(await freeLightSlots(dir, under), heavyLock.LIGHT_SLOTS);
    await release();
    assert.equal(env[HOLDER_ENV], ticket);
    assert.deepEqual(await queued(), [ticket]);
  });
}

test("13.26 · a run carrying the ticket of a whole run takes its own hold under another machine's label, and once that whole run has released the lease while its process lives on", { timeout: 60_000 }, async (t) => {
  const { dir, machine, reader, holder, stopFile, under, ticket } = await wholeRunInAnotherProcess(t);
  const elsewhere = await leaseReader(t, dir, `${machine}-elsewhere`);
  const run = (env, extra) => acquireHeavyLock({ root: dir, what: "later", waitMs: 0, pollMs: 10, env, leases: leaseOpener(), headroom: cramped, log: () => {}, ...extra });
  const held = async (queue) => (await queue.tickets()).filter((entry) => entry.heldAt !== undefined).map((entry) => entry.ticket);

  const foreign = { ...under };
  const releaseForeign = await run(foreign, { machine: `${machine}-elsewhere` });
  assert.notEqual(foreign[HOLDER_ENV], ticket);
  assert.deepEqual(await held(elsewhere), [foreign[HOLDER_ENV]]);
  await releaseForeign();

  writeFileSync(stopFile, "stop");
  await until(() => holder.output().includes("released"));
  assert.equal(holder.child.exitCode, null, "the released run's process lives on");
  assert.deepEqual(await reader.tickets(), []);
  const other = startedAlone(under);
  const releaseOther = await run(other);
  const late = { ...under };
  const releaseLate = await run(late, { headroom: roomy });
  assert.notEqual(late[HOLDER_ENV], ticket);
  assert.deepEqual(await held(reader), [other[HOLDER_ENV], late[HOLDER_ENV]]);
  await releaseLate();
  await releaseOther();
  assert.deepEqual(await reader.tickets(), []);

  const files = { ...under };
  const releaseFiles = await run(files, { scope: "files" });
  assert.notEqual(files[HOLDER_ENV], ticket);
  assert.equal(await freeLightSlots(dir, under), heavyLock.LIGHT_SLOTS - 1);
  releaseFiles();
});

test("13.26 · a run carrying the ticket of a whole run whose process was killed takes its own hold", { timeout: 60_000 }, async (t) => {
  const { dir, reader, holder, under, ticket } = await wholeRunInAnotherProcess(t);
  holder.child.kill("SIGKILL");
  await holder.done;
  const run = (env, scope) => acquireHeavyLock({ root: dir, what: "later", scope, waitMs: 0, pollMs: 10, env, leases: leaseOpener(), headroom: cramped, log: () => {} });

  const files = { ...under };
  const releaseFiles = await run(files, "files");
  assert.notEqual(files[HOLDER_ENV], ticket);
  assert.equal(await freeLightSlots(dir, under), heavyLock.LIGHT_SLOTS - 1);
  releaseFiles();

  const whole = { ...under };
  const releaseWhole = await run(whole);
  assert.notEqual(whole[HOLDER_ENV], ticket);
  assert.deepEqual((await reader.tickets()).map((entry) => ({ ticket: entry.ticket, pid: entry.pid, held: entry.heldAt !== undefined })), [{ ticket: whole[HOLDER_ENV], pid: process.pid, held: true }]);
  await releaseWhole();
  assert.deepEqual(await reader.tickets(), []);
});

test("13.26 · a run started under a whole run that still holds the lease, with no local record of its ticket, finds it held through the shared library, takes no ticket and no light slot, and releases nothing", { timeout: 60_000 }, async (t) => {
  const { dir, reader, under, ticket } = await wholeRunInAnotherProcess(t);
  const records = wholeRecords(dir);
  assert.deepEqual(records, recordNames(ticket));
  for (const name of records) unlinkSync(path.join(dir, name));
  const queued = async () => (await reader.tickets()).map((entry) => entry.ticket);
  for (const scope of [undefined, "files"]) {
    let opened = 0;
    const open = leaseOpener();
    const leases = async () => {
      opened += 1;
      return open();
    };
    const env = { ...under };
    const release = await acquireHeavyLock({ root: dir, what: "nested", scope, waitMs: 0, pollMs: 10, env, leases, headroom: roomy, log: () => {} });
    assert.equal(opened, 1, `scope ${scope}: the ticket was looked up in the shared library`);
    assert.equal(env[HOLDER_ENV], ticket, `scope ${scope}`);
    assert.deepEqual(await queued(), [ticket], `scope ${scope}`);
    assert.equal(await freeLightSlots(dir, under), heavyLock.LIGHT_SLOTS, `scope ${scope}`);
    await release();
    assert.equal(env[HOLDER_ENV], ticket, `scope ${scope}`);
    assert.deepEqual(await queued(), [ticket], `scope ${scope}`);
  }
});

test("13.26 · a whole run taking the lease leaves no local record of a killed whole run in the home, and keeps a live one's", { timeout: 60_000 }, async (t) => {
  const { dir, start, under, ticket } = await wholeRunInAnotherProcess(t);
  const killed = start(["--input-type=module", "-e", `
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    await acquireHeavyLock({ root: process.cwd(), what: 'killed', headroom: async () => ({ room: true }) });
    console.log('holding ' + process.env.${HOLDER_ENV});
    setInterval(() => {}, 1000);
  `]);
  await until(() => /^holding .*\n/m.test(killed.output()));
  const gone = killed.output().match(/^holding (.*)$/m)[1];
  killed.child.kill("SIGKILL");
  await killed.done;
  assert.deepEqual(wholeRecords(dir), recordNames(ticket, gone));

  const env = startedAlone(under);
  const release = await acquireHeavyLock({ root: dir, what: "later", waitMs: 10_000, pollMs: 10, env, leases: leaseOpener(), headroom: roomy, log: () => {} });
  assert.deepEqual(wholeRecords(dir), recordNames(ticket, env[HOLDER_ENV]));
  await release();
});

test("13.15 cancelling a waiting capture starts no command, removes its waiting ticket and leaves the current holder alone", { timeout: 60_000, skip: process.platform === "win32" && "platform:posix: Windows cannot send a catchable signal to another Node process" }, async (t) => {
  const { dir, start, wrapper } = commandMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const holder = start(["--input-type=module", "-e", `
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    await acquireHeavyLock({ root: process.cwd(), what: 'holder' });
    console.log('holding'); setInterval(() => {}, 1000);
  `]);
  await until(() => holder.output().includes("holding"));
  const [held] = await tickets();
  assert.ok(held?.heldAt, "the first process holds the lease");
  const capture = wrapper(process.execPath, "-e", "console.log('must not start')");
  await until(() => /waiting for/.test(capture.output()));
  assert.equal((await tickets()).length, 2);
  capture.child.kill("SIGINT");
  const result = await capture.done;
  assert.equal(result.code, 130, result.output);
  assert.doesNotMatch(result.output, /must not start/);
  assert.deepEqual((await tickets()).map(({ ticket }) => ticket), [held.ticket]);
});

test("13.1 cancelling a running capture stops its child tree before releasing the hold", { timeout: 60_000 }, async (t) => {
  const { dir, env } = commandMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const previous = process.env.STORYTREE_HOME;
  const previousHolder = process.env.STORYTREE_HEAVY_LOCK_HOLDER;
  const previousPassword = process.env.PGPASSWORD;
  process.env.STORYTREE_HOME = dir;
  process.env.PGPASSWORD = env.PGPASSWORD;
  delete process.env.STORYTREE_HEAVY_LOCK_HOLDER;
  const controller = new AbortController();
  const pids = [];
  t.after(() => {
    controller.abort();
    if (previous === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = previous;
    if (previousHolder !== undefined) process.env.STORYTREE_HEAVY_LOCK_HOLDER = previousHolder;
    if (previousPassword === undefined) delete process.env.PGPASSWORD;
    else process.env.PGPASSWORD = previousPassword;
    for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
  });
  writeFileSync(path.join(dir, "capture.mjs"), `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    writeFileSync('capture.pid', String(process.pid));
    spawn(process.execPath, ['browser.mjs'], { stdio: 'inherit' });
    setInterval(() => {}, 1000);
  `);
  writeFileSync(path.join(dir, "browser.mjs"), `
    import { writeFileSync } from 'node:fs';
    writeFileSync('browser.pid', String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const running = runHeavyCommand(process.execPath, ["capture.mjs"], { root: dir, signal: controller.signal });
  const pidIn = (file) => {
    const pid = Number(readFileSync(path.join(dir, file), "utf8"));
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  };
  for (const file of ["capture.pid", "browser.pid"]) {
    await until(() => existsSync(path.join(dir, file)) && pidIn(file) !== undefined);
    pids.push(pidIn(file));
  }
  assert.equal((await tickets()).filter(({ heldAt }) => heldAt !== undefined).length, 1, "the running capture holds the lease");
  controller.abort();
  assert.equal(await running, 130);
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await until(() => pids.every(pid => !alive(pid)));
  pids.length = 0;
  assert.deepEqual(await tickets(), []);
});

function queueMachine(t) {
  const { dir, env, start } = commandMachine(t);
  const order = path.join(dir, "order.log");
  const runner = path.join(dir, "runner.mjs");
  writeFileSync(runner, `
    import { appendFileSync, existsSync } from 'node:fs';
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    const [name, pollMs, waitMs] = process.argv.slice(2);
    let release;
    try {
      release = await acquireHeavyLock({ root: process.cwd(), what: name, pollMs: Number(pollMs), waitMs: Number(waitMs) });
    } catch (error) { console.log('gave up: ' + error.message); process.exit(3); }
    appendFileSync(${JSON.stringify(order)}, name + '\\n');
    console.log('holding ' + name);
    const timer = setInterval(async () => { if (existsSync('stop-' + name)) { clearInterval(timer); await release(); } }, 25);
  `);
  const run = (name, { pollMs = 25, waitMs = 60_000 } = {}) => start([runner, name, String(pollMs), String(waitMs)]);
  const admitted = () => (existsSync(order) ? readFileSync(order, "utf8").trim().split("\n") : []);
  const stop = (name) => writeFileSync(path.join(dir, `stop-${name}`), "");
  return { dir, env, run, admitted, stop };
}

test("13.14 two waiters take the lease in request order however often the later polls, whose waiting line changes when the holder changes", { timeout: 60_000 }, async (t) => {
  const { dir, run, admitted, stop } = queueMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const holder = run("holder");
  await until(() => holder.output().includes("holding holder"));
  const older = run("older", { pollMs: 1500 });
  await until(() => /waiting for/.test(older.output()));
  const later = run("later", { pollMs: 10 });
  await until(() => /waiting for/.test(later.output()));
  const queued = await tickets();
  assert.deepEqual(queued.map(({ pid }) => pid), [holder.child.pid, older.child.pid, later.child.pid]);
  assert.deepEqual(queued.map(({ heldAt }) => heldAt !== undefined), [true, false, false]);
  assert.ok(later.output().includes(`pid ${holder.child.pid}`), later.output());
  assert.equal(later.output().includes(`pid ${older.child.pid}`), false, later.output());
  stop("holder");
  await until(() => admitted().length === 2);
  assert.deepEqual(admitted(), ["holder", "older"]);
  await until(() => later.output().includes(`pid ${older.child.pid}`));
  stop("older");
  await until(() => admitted().length === 3);
  assert.deepEqual(admitted(), ["holder", "older", "later"]);
  stop("later");
  for (const child of [holder, older, later]) assert.equal((await child.done).code, 0, child.output());
  assert.deepEqual(await tickets(), []);
});

test("13.15 a killed holder and a killed waiter hold nothing back from a later run", { timeout: 60_000 }, async (t) => {
  const { dir, run, admitted, stop } = queueMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const holder = run("holder");
  await until(() => holder.output().includes("holding holder"));
  const killed = run("killed");
  await until(() => /waiting for/.test(killed.output()));
  assert.deepEqual((await tickets()).map(({ pid }) => pid), [holder.child.pid, killed.child.pid]);
  killed.child.kill("SIGKILL");
  await killed.done;
  const impatient = run("impatient", { waitMs: 0 });
  assert.equal((await impatient.done).code, 3, impatient.output());
  const late = run("late");
  await until(() => /waiting for/.test(late.output()));
  holder.child.kill("SIGKILL");
  await holder.done;
  await until(() => late.output().includes("holding late"));
  assert.deepEqual(admitted(), ["holder", "late"]);
  assert.deepEqual((await tickets()).map(({ pid, heldAt }) => ({ pid, held: heldAt !== undefined })), [{ pid: late.child.pid, held: true }]);
  stop("late");
  assert.equal((await late.done).code, 0, late.output());
  assert.deepEqual(await tickets(), []);
});

test("13.15, 13.1 a waiter that gives up says which legacy lock to delete and leaves the lease queue at once, and one interrupted in a process that lives on leaves it too", { timeout: 60_000 }, async (t) => {
  const { dir, env, run, stop } = queueMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const holder = run("holder");
  await until(() => holder.output().includes("holding holder"));
  const [held] = await tickets();
  assert.ok(held?.heldAt, "the first run holds the lease");
  const leases = leaseOpener();
  await assert.rejects(acquireHeavyLock({ root: dir, what: "impatient", env, leases, waitMs: 0, log: () => {} }), (error) => {
    assert.match(error.message, /gave up after .* waiting for the heavy-run lock/);
    assert.ok(error.message.includes(`; if it is not running, delete ${path.join(dir, "heavy-run.lock")}`), error.message);
    return true;
  });
  assert.deepEqual((await tickets()).map(({ ticket }) => ticket), [held.ticket], "the timed-out waiter left while this process stayed alive");
  await assert.rejects(acquireHeavyLock({ root: dir, what: "stopped", env, leases, pollMs: 10, stopped: () => true, log: () => {} }), /interrupted while waiting for the heavy-run lock/);
  assert.deepEqual((await tickets()).map(({ ticket }) => ticket), [held.ticket], "the interrupted waiter left while this process stayed alive");
  const late = run("late");
  await until(() => /waiting for/.test(late.output()));
  stop("holder");
  await until(() => late.output().includes("holding late"));
  stop("late");
  assert.equal((await holder.done).code, 0, holder.output());
  assert.equal((await late.done).code, 0, late.output());
});

test("13.15 clearing an abandoned lease removes one whose holder has gone and keeps a live holder's", async (t) => {
  const { dir, env } = commandMachine(t);
  const { db, key, tickets } = await leaseReader(t, dir);
  const previous = { home: process.env.STORYTREE_HOME, password: process.env.PGPASSWORD };
  process.env.STORYTREE_HOME = dir;
  process.env.PGPASSWORD = env.PGPASSWORD;
  t.after(() => {
    for (const [name, value] of [["STORYTREE_HOME", previous.home], ["PGPASSWORD", previous.password]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  await clearAbandonedHeavyLock(dir);
  assert.deepEqual(await tickets(), []);
  const gone = 2 ** 31 - 1;
  await takeLease({ db, key, capacity: 1, holder: { reason: "gone", machine: hostname(), pid: gone }, alive: () => true });
  assert.equal((await tickets()).length, 1);
  await clearAbandonedHeavyLock(dir);
  assert.deepEqual(await tickets(), []);
  const live = await takeLease({ db, key, capacity: 1, holder: { reason: "live", machine: hostname(), pid: process.pid } });
  await clearAbandonedHeavyLock(dir);
  assert.deepEqual((await tickets()).map(({ pid }) => pid), [process.pid]);
  await live.release();
});

test("13.1 the lease names its holder's branch, a detached HEAD as one, and its release ends the hold its children inherit", async (t) => {
  const { dir, env } = commandMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const previous = { home: process.env.STORYTREE_HOME, holder: process.env[HOLDER_ENV], password: process.env.PGPASSWORD };
  process.env.STORYTREE_HOME = dir;
  process.env.PGPASSWORD = env.PGPASSWORD;
  delete process.env[HOLDER_ENV];
  t.after(() => {
    for (const [name, value] of [["STORYTREE_HOME", previous.home], [HOLDER_ENV, previous.holder], ["PGPASSWORD", previous.password]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("checkout", "-q", "--detach");
  const release = await acquireHeavyLock({ root: repo, what: "detached", log: () => {} });
  const [holder] = await tickets();
  assert.ok(holder?.heldAt, "the detached checkout holds the lease");
  assert.match(holder.reason, /detached HEAD/);
  assert.match(holder.reason, /detached/);
  assert.equal(process.env[HOLDER_ENV], holder.ticket, "a child started now runs under this hold");
  await release();
  assert.equal(process.env[HOLDER_ENV], undefined, "released, no child inherits it");
  assert.deepEqual(await tickets(), []);
});

test("13.16 a full run with an unreachable shared library is refused naming the outage and never starts its command", { timeout: 60_000 }, async (t) => {
  const { dir, wrapper } = commandMachine(t);
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  configureLeaseHome(dir, `postgres://storytree@127.0.0.1:${port}/postgres`);
  const marker = path.join(dir, "unguarded-command-started");
  const result = await wrapper(process.execPath, "-e", `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'started')`).done;
  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, /The library cannot be reached/);
  assert.match(result.output, /no lease can be granted/);
  assert.equal(existsSync(marker), false, result.output);
});

function lightMachine(t) {
  const { dir, start } = commandMachine(t);
  const runner = path.join(dir, "light-runner.mjs");
  writeFileSync(runner, `
    import { existsSync } from 'node:fs';
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    const [name, scope] = process.argv.slice(2);
    const release = await acquireHeavyLock({ root: process.cwd(), what: name, pollMs: 25, ...(scope ? { scope } : {}) });
    console.log('holding ' + name);
    const timer = setInterval(async () => { if (existsSync('stop-' + name)) { clearInterval(timer); await release(); } }, 25);
  `);
  const run = (name, scope) => start([runner, name, ...(scope ? [scope] : [])]);
  const stop = (name) => writeFileSync(path.join(dir, `stop-${name}`), "");
  return { dir, run, stop };
}

test("13.8 a files run starts while a full run holds the lease and another queues, and a third files run waits for one of the two light slots", { timeout: 60_000 }, async (t) => {
  const { dir, run, stop } = lightMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const full = run("full");
  await until(() => full.output().includes("holding full"));
  const queued = run("queued");
  await until(() => /waiting for/.test(queued.output()));
  assert.deepEqual((await tickets()).map(({ pid }) => pid), [full.child.pid, queued.child.pid]);
  const one = run("one", "files");
  const two = run("two", "files");
  await until(() => one.output().includes("holding one") && two.output().includes("holding two"));
  const three = run("three", "files");
  await until(() => /waiting for/.test(three.output()));
  assert.doesNotMatch(three.output(), /holding three/);
  stop("one");
  await until(() => three.output().includes("holding three"));
  assert.doesNotMatch(queued.output(), /holding queued/, "the light runs took nothing from the full runs' queue");
  for (const name of ["two", "three", "full", "queued"]) stop(name);
  for (const child of [one, two, three, full, queued]) assert.equal((await child.done).code, 0, child.output());
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("heavy-run.light")), [], "every slot is let go");
  assert.deepEqual(await tickets(), []);
});

test("13.8 a light slot whose holder has gone is taken over", { timeout: 60_000 }, async (t) => {
  const { dir, run, stop } = lightMachine(t);
  const { tickets } = await leaseReader(t, dir);
  const full = run("full");
  await until(() => full.output().includes("holding full"));
  assert.deepEqual((await tickets()).map(({ pid }) => pid), [full.child.pid]);
  const gone = 2 ** 31 - 1;
  for (const slot of [1, 2]) writeFileSync(path.join(dir, `heavy-run.light-${slot}.lock`), JSON.stringify({ id: `ghost-${slot}`, pid: gone }));
  const light = run("light", "files");
  await until(() => light.output().includes("holding light"));
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("heavy-run.light")).sort(), ["heavy-run.light-1.lock", "heavy-run.light-2.lock"], "it took a gone holder's slot, of the two");
  for (const name of ["light", "full"]) stop(name);
  for (const child of [light, full]) assert.equal((await child.done).code, 0, child.output());
});

test("13.8 a files run waiting for a light slot gives up past its wait, and stops when interrupted, taking no slot", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "heavy-light-"));
  const saved = process.env.STORYTREE_HOME;
  const savedHolder = process.env[HOLDER_ENV];
  process.env.STORYTREE_HOME = home;
  delete process.env[HOLDER_ENV];
  t.after(async () => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    if (savedHolder === undefined) delete process.env[HOLDER_ENV];
    else process.env[HOLDER_ENV] = savedHolder;
    await removeTemp(home);
  });
  const slots = [1, 2].map((slot) => path.join(home, `heavy-run.light-${slot}.lock`));
  for (const [index, slot] of slots.entries()) writeFileSync(slot, JSON.stringify({ id: `live-${index}`, pid: process.pid }));
  const said = [];
  await assert.rejects(acquireHeavyLock({ root: home, what: "patient", scope: "files", waitMs: 0, log: (line) => said.push(line) }), /gave up after .* waiting for a light slot/);
  assert.match(said.join("\n"), /waiting for a light slot; all 2 are held/);
  await assert.rejects(acquireHeavyLock({ root: home, what: "stopped", scope: "files", pollMs: 10, stopped: () => true, log: () => {} }), /interrupted while waiting for a light slot/);
  assert.deepEqual(slots.map((slot) => JSON.parse(readFileSync(slot, "utf8")).id), ["live-0", "live-1"], "the live holders keep their slots");
});

const holdSpan = 500;
const waitLimit = scaled(800);
const holdFor = (ms) => quietFor(() => false, ms, "a holder's span");

test("13.18 a heavy-run waiter whose queue keeps moving is admitted though the holders in front of it held longer than its wait together", { timeout: 60_000 }, async (t) => {
  const { run, held, reader } = await headroomMachine(t, "moving-queue");
  const first = run("first", cramped);
  const releaseFirst = await first.taken;
  const second = run("second", cramped);
  await until(() => second.lines.some((line) => /waiting for/.test(line)));
  const third = run("third", cramped, { waitMs: waitLimit });
  await until(() => third.lines.some((line) => /waiting for/.test(line)));
  await holdFor(holdSpan);
  await releaseFirst();
  const releaseSecond = await second.taken;
  await holdFor(holdSpan);
  await releaseSecond();
  const releaseThird = await third.taken;
  assert.equal((await held()).length, 1, JSON.stringify(await reader.tickets()));
  await releaseThird();
  assert.deepEqual(await reader.tickets(), []);
});

test("13.18 a heavy-run waiter behind a holder that never releases gives up after its wait, saying the queue had not moved, and leaves the queue", { timeout: 60_000 }, async (t) => {
  const { run, reader } = await headroomMachine(t, "stuck-queue");
  const first = run("first", cramped);
  const releaseFirst = await first.taken;
  const second = run("second", cramped, { waitMs: scaled(300) });
  await assert.rejects(second.taken, (error) => {
    assert.match(error.message, /gave up after .* waiting for the heavy-run lock/);
    assert.match(error.message, /queue had not moved/);
    return true;
  });
  assert.deepEqual((await reader.tickets()).map(({ heldAt }) => heldAt !== undefined), [true], "the waiter left the queue");
  await releaseFirst();
});

async function lightHome(t) {
  const home = mkdtempSync(path.join(tmpdir(), "heavy-light-"));
  t.after(() => removeTemp(home));
  const slots = [1, 2].map((slot) => path.join(home, `heavy-run.light-${slot}.lock`));
  for (const [index, slot] of slots.entries()) writeFileSync(slot, JSON.stringify({ id: `live-${index}`, pid: process.pid }));
  return { home, slots, env: { STORYTREE_HOME: home } };
}

test("13.18 a light-slot waiter whose slots keep changing holder is admitted though they were held longer than its wait together", { timeout: 60_000 }, async (t) => {
  const { home, slots, env } = await lightHome(t);
  const lines = [];
  const taken = acquireHeavyLock({ root: home, what: "patient", scope: "files", env, waitMs: waitLimit, pollMs: 25, log: (line) => lines.push(line) });
  taken.catch(() => {});
  await until(() => lines.some((line) => /waiting for a light slot/.test(line)));
  await holdFor(holdSpan);
  const draft = path.join(home, "draft.json");
  writeFileSync(draft, JSON.stringify({ id: "live-2", pid: process.pid }));
  renameSync(draft, slots[0]);
  await holdFor(holdSpan);
  unlinkSync(slots[0]);
  const release = await taken;
  assert.equal(JSON.parse(readFileSync(slots[0], "utf8")).what, "patient");
  release();
  assert.equal(existsSync(slots[0]), false);
  assert.equal(JSON.parse(readFileSync(slots[1], "utf8")).id, "live-1", "the other holder keeps its slot");
});

test("13.18 a light-slot waiter whose slots never change holder gives up after its wait, saying the queue had not moved, and takes no slot", { timeout: 60_000 }, async (t) => {
  const { home, slots, env } = await lightHome(t);
  await assert.rejects(acquireHeavyLock({ root: home, what: "patient", scope: "files", env, waitMs: scaled(300), pollMs: 25, log: () => {} }), (error) => {
    assert.match(error.message, /gave up after .* waiting for a light slot of the heavy-run lock/);
    assert.match(error.message, /queue had not moved/);
    return true;
  });
  assert.deepEqual(slots.map((slot) => JSON.parse(readFileSync(slot, "utf8")).id), ["live-0", "live-1"]);
});

async function separateFullHolder(t, what = "lag-measure") {
  const machine = commandMachine(t);
  const reader = await leaseReader(t, machine.dir);
  const stopFile = path.join(machine.dir, "stop-full-holder");
  const holder = machine.start(["--input-type=module", "-e", `
    import { existsSync } from 'node:fs';
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    const release = await acquireHeavyLock({ root: process.cwd(), what: ${JSON.stringify(what)}, log: () => {} });
    console.log('holding');
    const timer = setInterval(async () => { if (existsSync(${JSON.stringify(stopFile)})) { clearInterval(timer); await release(); } }, 25);
  `]);
  await until(() => holder.output().includes("holding"));
  const [held] = await reader.tickets();
  assert.ok(held?.heldAt, holder.output());
  assert.equal(held.pid, holder.child.pid);
  const leave = async () => {
    writeFileSync(stopFile, "stop");
    assert.equal((await finished(holder)).code, 0, holder.output());
  };
  return { ...machine, holder, held, leave, tickets: reader.tickets };
}

const OLD_FACTORY = fileURLToPath(new URL("./testing/old-factory/", import.meta.url));

function oldFactory(at) {
  mkdirSync(at, { recursive: true });
  const root = realpathSync(at);
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  };
  const link = (file, target) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    symlinkSync(realpathSync(target), path.join(root, file), "junction");
  };
  for (const [file, fixture] of [["scripts/test.mjs", "test.mjs.txt"], ["package.json", "package.json.txt"], ["pnpm-workspace.yaml", "pnpm-workspace.yaml.txt"]]) write(file, readFileSync(path.join(OLD_FACTORY, fixture)));
  write("plugins/micks-dev-loop/src/heavy-lock.mjs", `export * from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};\n`);
  link("storytree", storytree);
  link("node_modules/tsx", path.join(storytree, "node_modules", "tsx"));
  link("node_modules/@storytree/local-postgres", path.join(storytree, "packages", "local-postgres"));
  return root;
}

test("13.10 the factory's test run of named files starts while a live run holds the lease, and work it starts that takes the lock runs under its slot", { timeout: 60_000 }, async (t) => {
  const { dir, env: homeEnv, held, tickets } = await separateFullHolder(t);
  const file = path.join(dir, "one.test.mjs");
  writeFileSync(file, `
    import { test } from 'node:test';
    import { acquireHeavyLock } from ${JSON.stringify(new URL("./heavy-lock.mjs", import.meta.url).href)};
    test('one', async () => { await (await acquireHeavyLock({ root: process.cwd(), what: 'lag:reads', waitMs: 0, log: () => {} }))(); });
  `);
  const env = { ...homeEnv, STORYTREE_TEST_PG_URL: "postgres://unused" };
  delete env[HOLDER_ENV];
  delete env.NODE_TEST_CONTEXT;
  const factory = oldFactory(path.join(dir, "factory"));
  const child = spawn(process.execPath, ["--import", "tsx", path.join(factory, "scripts", "test.mjs"), file], { cwd: factory, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const done = new Promise((resolve) => child.once("close", resolve));
  t.after(() => { killTree(child); return done; });
  await waitUntil(() => child.exitCode !== null || /waiting for/.test(output), 30_000, "the run to end or wait");
  assert.doesNotMatch(output, /waiting for/);
  assert.equal(await done, 0, output);
  assert.match(output, /^✔ one \(/m, output);
  assert.match(output, /^\S+ tests 1$/m, output);
  assert.match(output, /^\S+ pass 1$/m, output);
  assert.match(output, /^\S+ fail 0$/m, output);
  assert.deepEqual(await tickets(), [held], "the measure keeps its lease");
});

test("13.12 a test run naming a folder and a test file inside it starts while a live run holds the lease, runs only that file and leaves the holder's lease", { timeout: 60_000 }, async (t) => {
  const { dir, env: homeEnv, held, tickets } = await separateFullHolder(t);
  const folder = path.join(dir, "plugin");
  mkdirSync(folder);
  const named = path.join(folder, "named.test.mjs");
  writeFileSync(named, "import { test } from 'node:test';\ntest('named', () => {});\n");
  writeFileSync(path.join(folder, "other.test.mjs"), "import { test } from 'node:test';\ntest('other', () => {});\n");
  const env = { ...homeEnv, STORYTREE_TEST_PG_URL: "postgres://unused" };
  delete env[HOLDER_ENV];
  delete env.NODE_TEST_CONTEXT;
  const factory = oldFactory(path.join(dir, "factory"));
  const child = spawn(process.execPath, ["--import", "tsx", path.join(factory, "scripts", "test.mjs"), folder, named], { cwd: factory, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const done = new Promise((resolve) => child.once("close", resolve));
  t.after(() => { killTree(child); return done; });
  await waitUntil(() => child.exitCode !== null || /waiting for/.test(output), 30_000, "the run to end or wait");
  assert.doesNotMatch(output, /waiting for/);
  assert.equal(await done, 0, output);
  assert.match(output, /^✔ named \(/m, output);
  assert.doesNotMatch(output, /^. other \(/m, output);
  assert.match(output, /^\S+ tests 1$/m, output);
  assert.deepEqual(await tickets(), [held], "the holder keeps its lease");
});

test("13.12 a test run naming a folder and a test file outside it takes the whole lease, waits behind a live holder and runs nothing", { timeout: 60_000 }, async (t) => {
  const { dir, env: homeEnv, holder, tickets } = await separateFullHolder(t);
  const folder = path.join(dir, "plugin");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "inside.test.mjs"), "import { test } from 'node:test';\ntest('inside', () => {});\n");
  const outside = path.join(dir, "outside.test.mjs");
  writeFileSync(outside, "import { test } from 'node:test';\ntest('outside', () => {});\n");
  const env = { ...homeEnv, STORYTREE_TEST_PG_URL: "postgres://unused" };
  delete env[HOLDER_ENV];
  delete env.NODE_TEST_CONTEXT;
  const factory = oldFactory(path.join(dir, "factory"));
  const child = spawn(process.execPath, ["--import", "tsx", path.join(factory, "scripts", "test.mjs"), folder, outside], { cwd: factory, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const done = new Promise((resolve) => child.once("close", resolve));
  t.after(() => { killTree(child); return done; });
  await waitUntil(() => child.exitCode !== null || /waiting for/.test(output), 30_000, "the run to end or wait");
  assert.equal(child.exitCode, null, output);
  assert.match(output, /waiting for/, output);
  assert.ok(output.includes(`pid ${holder.child.pid}`), output);
  assert.doesNotMatch(output, /light slot/, output);
  assert.doesNotMatch(output, /^. (inside|outside) \(/m, output);
  assert.deepEqual((await tickets()).map(({ pid }) => pid), [holder.child.pid, child.pid], "the live holder and this full-run waiter hold the only tickets");
});

test("13.19 a factory test run that starts its own test Postgres takes its worktree's run slot, so a second waits naming the first's pid and what it runs and starts once the first ends, and a run given a server's url takes none", { timeout: 240_000 }, async (t) => {
  const machine = commandMachine(t);
  const { start } = machine;
  const dir = realpathSync(machine.dir);
  oldFactory(dir);
  mkdirSync(path.join(dir, "tests"));
  const started = path.join(dir, "started");
  const finish = path.join(dir, "finish");
  const waits = path.join(dir, "tests", "waits.test.mjs");
  writeFileSync(waits, `import { existsSync, writeFileSync } from "node:fs";
import { test } from "node:test";
test("waits for its finish mark", async () => {
  writeFileSync(${JSON.stringify(started)}, "");
  while (!existsSync(${JSON.stringify(finish)})) await new Promise((resolve) => setTimeout(resolve, 100));
});
`);
  const quick = path.join(dir, "tests", "quick.test.mjs");
  writeFileSync(quick, `import { test } from "node:test";\ntest("passes", () => {});\n`);
  const own = { STORYTREE_TEST_PG_URL: undefined, STORYTREE_TEST_PG_ADMIN_URL: undefined, NODE_TEST_CONTEXT: undefined };
  const run = (file, extra = {}) => start(["--import", "tsx", path.join(dir, "scripts", "test.mjs"), file], { ...own, ...extra });

  const first = run(waits);
  await waitUntil(() => existsSync(started) || first.child.exitCode !== null, 120_000, "the first run to start its test");
  assert.equal(first.child.exitCode, null, first.output());
  const slot = path.join(dir, ".pgtest", "run.json");
  assert.ok(existsSync(slot), `the first run holds its worktree's run slot\n${first.output()}`);
  const held = JSON.parse(readFileSync(slot, "utf8"));
  assert.equal(held.pid, first.child.pid);
  assert.match(held.what, /tests\/waits\.test\.mjs/);

  const elsewhere = await run(quick, { STORYTREE_TEST_PG_URL: "postgres://unused" }).done;
  assert.equal(elsewhere.code, 0, elsewhere.output);
  assert.equal(JSON.parse(readFileSync(slot, "utf8")).pid, first.child.pid, "a run given a server's url leaves the first's slot");

  const second = run(quick);
  await waitUntil(() => /waiting for another pnpm test/.test(second.output()) || second.child.exitCode !== null, 60_000, "the second run to say it waits");
  assert.equal(second.child.exitCode, null, second.output());
  assert.match(second.output(), new RegExp(`waiting for another pnpm test \\(pid ${first.child.pid}, files: tests/waits\\.test\\.mjs, started [^)]+\\) in this worktree`), second.output());
  assert.doesNotMatch(second.output(), /test Postgres:/, "the waiting run starts no Postgres while the first holds the worktree");

  writeFileSync(finish, "");
  assert.equal((await first.done).code, 0, first.output());
  const ended = await second.done;
  assert.equal(ended.code, 0, ended.output);
  assert.equal(existsSync(slot), false, "each run let the worktree go");
});

test("13.19 a factory test run naming a folder records the folder among its units in its worktree's run slot", { timeout: 240_000 }, async (t) => {
  const { dir, start } = commandMachine(t);
  oldFactory(dir);
  const folder = path.join(dir, "tests");
  mkdirSync(folder);
  const started = path.join(dir, "started");
  const finish = path.join(dir, "finish");
  writeFileSync(path.join(folder, "waits.test.mjs"), `import { existsSync, writeFileSync } from "node:fs";
import { test } from "node:test";
test("waits for its finish mark", async () => {
  writeFileSync(${JSON.stringify(started)}, "");
  while (!existsSync(${JSON.stringify(finish)})) await new Promise((resolve) => setTimeout(resolve, 100));
});
`);
  const run = start(["--import", "tsx", path.join(dir, "scripts", "test.mjs"), folder], { STORYTREE_TEST_PG_URL: undefined, STORYTREE_TEST_PG_ADMIN_URL: undefined, NODE_TEST_CONTEXT: undefined });
  await waitUntil(() => existsSync(started) || run.child.exitCode !== null, 120_000, "the run to start its test");
  assert.equal(run.child.exitCode, null, run.output());
  const held = JSON.parse(readFileSync(path.join(dir, ".pgtest", "run.json"), "utf8"));
  assert.equal(held.what, `units: ${folder}`);
  writeFileSync(finish, "");
  assert.equal((await run.done).code, 0, run.output());
});

async function pluginMachine(t) {
  const machine = await separateFullHolder(t);
  const root = realpathSync(machine.dir);
  oldFactory(root);
  const write = (file, content) => {
    const at = path.join(root, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, content);
  };
  const writeTests = (file, ...names) => write(file, `import { test } from "node:test";\n${names.map((name) => `test(${JSON.stringify(name)}, () => {});\n`).join("")}`);
  const plugin = path.join(root, "plugins", "fake");
  const run = (cwd, ...args) => machine.start(["--import", "tsx", path.join(root, "scripts", "test.mjs"), ...args],
    { STORYTREE_TEST_PG_URL: "postgres://unused", NODE_TEST_CONTEXT: undefined, INIT_CWD: root }, cwd);
  return { ...machine, root, plugin, writeTests, run };
}

const testsRun = (output) => [...output.matchAll(/^[✔✖] (.+?) \(\d/gm)].map(([, name]) => name).sort();

function within(run, check, what) {
  return waitUntil(check, 20_000, what).catch((error) => {
    const said = `${error.message}\nthe run's exit code is ${run.child.exitCode}, its output:\n${run.output()}`;
    run.child.stdout.destroy();
    run.child.stderr.destroy();
    assert.fail(said);
  });
}

async function finished(run) {
  let closed = false;
  run.done.finally(() => { closed = true; }).catch(() => {});
  await within(run, () => closed, "the run to end");
  return run.done;
}

async function unqueued(run) {
  await within(run, () => run.child.exitCode !== null || /waiting for/.test(run.output()), "the run to end or wait");
  assert.doesNotMatch(run.output(), /waiting for/);
  return finished(run);
}

const namesFolder = (folder) => new RegExp(`${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\\\/]?\\.?[\\w-])`);

test("13.21 the factory's test run reads a path from the folder the run works in, the plugin's own, else from the factory root, and runs what it names there alone", { timeout: 180_000 }, async (t) => {
  const { root, plugin, writeTests, run, held, leave, tickets } = await pluginMachine(t);
  writeTests("plugins/fake/src/named.test.mjs", "named");
  writeTests("plugins/fake/src/shared.test.mjs", "shared, the plugin's");
  writeTests("src/shared.test.mjs", "shared, the root's");

  for (const [file, expected] of [
    ["src/named.test.mjs", "named"],
    ["src/shared.test.mjs", "shared, the plugin's"],
    ["plugins/fake/src/named.test.mjs", "named"],
  ]) {
    const ended = await unqueued(run(plugin, "plugins/fake", file));
    assert.equal(ended.code, 0, `${file} from ${plugin} under ${root}\n${ended.output}`);
    assert.deepEqual(testsRun(ended.output), [expected], `${file}\n${ended.output}`);
  }
  assert.deepEqual(await tickets(), [held], "the holder keeps its lease");

  await leave();
  const folder = await finished(run(plugin, "src"));
  assert.equal(folder.code, 0, folder.output);
  assert.deepEqual(testsRun(folder.output), ["named", "shared, the plugin's"], folder.output);
});

test("13.21 a path found in neither the folder the run works in nor the factory root is refused before the lock, naming the path and both folders, and runs nothing", { timeout: 60_000 }, async (t) => {
  const { root, plugin, writeTests, run, held, tickets } = await pluginMachine(t);
  writeTests("plugins/fake/src/named.test.mjs", "named");

  const ended = await unqueued(run(plugin, "plugins/fake", "src/gone.test.mjs"));
  assert.notEqual(ended.code, 0, ended.output);
  assert.ok(ended.output.includes("src/gone.test.mjs"), ended.output);
  assert.match(ended.output, namesFolder(plugin), "names the folder the run works in");
  assert.match(ended.output, namesFolder(root), "names the factory root");
  assert.deepEqual(testsRun(ended.output), [], ended.output);
  assert.deepEqual(await tickets(), [held]);
});

test("13.22 --test-name-pattern=<pattern> runs only the tests whose name matches, of a named file under a light slot and, with no path, of every plugin under the whole lease", { timeout: 120_000 }, async (t) => {
  const { root, writeTests, run, held, leave, tickets } = await pluginMachine(t);
  writeTests("plugins/fake/src/named.test.mjs", "the door=open case", "the door=shut case");
  writeTests("plugins/other/src/other.test.mjs", "another door=open case", "another door=shut case");

  const one = await unqueued(run(root, "plugins/fake", "--", "plugins/fake/src/named.test.mjs", "--test-name-pattern=door=open"));
  assert.equal(one.code, 0, one.output);
  assert.deepEqual(testsRun(one.output), ["the door=open case"], one.output);
  assert.deepEqual(await tickets(), [held], "the holder keeps its lease");

  const every = run(root, "--test-name-pattern=door=open");
  await within(every, () => every.child.exitCode !== null || /waiting for/.test(every.output()), "the run to end or wait");
  assert.equal(every.child.exitCode, null, every.output());
  assert.match(every.output(), /waiting for/);
  assert.doesNotMatch(every.output(), /light slot/);
  await leave();
  const ended = await finished(every);
  assert.equal(ended.code, 0, ended.output);
  assert.deepEqual(testsRun(ended.output), ["another door=open case", "the door=open case"], ended.output);
});

test("13.22 any other option, or --test-name-pattern without =, is refused before the lock, naming --test-name-pattern=<pattern>, and runs nothing", { timeout: 120_000 }, async (t) => {
  const { root, writeTests, run, held, tickets } = await pluginMachine(t);
  writeTests("plugins/fake/src/named.test.mjs", "named");

  for (const options of [["--test-name-pattern", "named"], ["--test-skip-pattern=named"], ["--watch"], ["-t"]]) {
    const ended = await unqueued(run(root, "plugins/fake", ...options));
    assert.notEqual(ended.code, 0, ended.output);
    assert.ok(ended.output.includes("--test-name-pattern=<pattern>"), `${options.join(" ")}\n${ended.output}`);
    assert.deepEqual(testsRun(ended.output), [], ended.output);
  }
  assert.deepEqual(await tickets(), [held]);
});

test("13.23 --against-main is refused before the lock, naming storytree quality kill <increment> <test file> with its break as the way to save a red before any review, a hit's number taking the increment's place once one is raised, and runs nothing", { timeout: 60_000 }, async (t) => {
  const { root, writeTests, run, held, tickets } = await pluginMachine(t);
  writeTests("plugins/fake/src/named.test.mjs", "named");

  const ended = await unqueued(run(root, "plugins/fake", "--against-main"));
  assert.notEqual(ended.code, 0, ended.output);
  assert.match(ended.output, /storytree quality kill <increment> <test file> --file <[^>\n]+> --from <[^>\n]+> --to <[^>\n]+>/);
  assert.match(ended.output, /before any review/);
  assert.match(ended.output, /; once a review raises the test's red-run hit, the hit's number takes the increment's place\./);
  assert.deepEqual(testsRun(ended.output), [], ended.output);
  assert.deepEqual(await tickets(), [held]);
});

test("13.11 the factory's test run starts its tests with none of the lane runner's git, storytree, engine or gh-wrapper variables, keeping the rest of PATH, STORYTREE_HOME, the test server's URL and its hold", { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "heavy-factory-env-"));
  t.after(() => removeTemp(dir));
  const seenFile = path.join(dir, "seen.json");
  const file = path.join(dir, "env.test.mjs");
  writeFileSync(file, `
    import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
    import path from 'node:path';
    import { test } from 'node:test';
    test('env', () => {
      const home = process.env.STORYTREE_HOME;
      const slots = readdirSync(home).filter((name) => name.startsWith('heavy-run.light')).map((name) => JSON.parse(readFileSync(path.join(home, name), 'utf8')).id);
      writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({ env: process.env, slots }));
    });
  `);
  const factory = oldFactory(path.join(dir, "factory"));
  const wrapper = path.join(factory, "plugins", "micks-agent-runner", "box", "gh");
  const sharedWrapper = path.join(dir, "other-factory", "plugins", "micks-agent-runner", "box", "gh");
  const lane = {
    GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "!lane-helper", GIT_CONFIG_KEY_1: "credential.useHttpPath", GIT_CONFIG_VALUE_1: "true",
    GIT_AUTHOR_NAME: "lane[bot]", GIT_AUTHOR_EMAIL: "lane@example.com", GIT_COMMITTER_NAME: "lane[bot]", GIT_COMMITTER_EMAIL: "lane@example.com",
    STORYTREE_GITHUB_AS: "app", STORYTREE_LANE_RUN: "run-1", STORYTREE_SESSION_FILE: path.join(dir, "session.json"), STORYTREE_SESSION_ID: "session-1", STORYTREE_FACTORY: factory,
    CLAUDE_CODE_SESSION_ID: "claude-1", CLAUDE_CODE_OAUTH_TOKEN: "token-1", CLAUDECODE: "1", CODEX_THREAD_ID: "codex-1",
    KIMI_API_KEY: "fake-kimi-key", ANTHROPIC_BASE_URL: "https://kimi.invalid/anthropic", ANTHROPIC_API_KEY: "fake-anthropic-key", ANTHROPIC_MODEL: "fake-model",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "fake-opus", ANTHROPIC_DEFAULT_SONNET_MODEL: "fake-sonnet", ANTHROPIC_DEFAULT_HAIKU_MODEL: "fake-haiku",
  };
  const env = { ...process.env, STORYTREE_HOME: dir, STORYTREE_TEST_PG_URL: "postgres://unused", ...lane };
  delete env[HOLDER_ENV];
  delete env.NODE_TEST_CONTEXT;
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const rest = (env[pathKey] ?? "").split(path.delimiter).filter((entry) => !entry.endsWith(path.join("micks-agent-runner", "box", "gh")));
  env[pathKey] = [sharedWrapper, wrapper, ...rest].join(path.delimiter);
  const child = spawn(process.execPath, ["--import", "tsx", path.join(factory, "scripts", "test.mjs"), file], { cwd: factory, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const done = new Promise((resolve) => child.once("close", resolve));
  t.after(() => { killTree(child); return done; });
  assert.equal(await done, 0, output);
  const { env: seen, slots } = JSON.parse(readFileSync(seenFile, "utf8"));
  assert.deepEqual(Object.keys(lane).filter((name) => name in seen), [], "no lane runner variable reaches the test");
  const seenPath = seen[Object.keys(seen).find((name) => name.toUpperCase() === "PATH")].split(path.delimiter);
  assert.equal(seenPath.includes(wrapper), false, "the gh wrapper is off PATH");
  assert.equal(seenPath.includes(sharedWrapper), false, "another factory's gh wrapper, a lane's shared clone's, is off PATH too");
  assert.deepEqual(seenPath, rest, "the rest of PATH is kept, in order");
  assert.equal(seen.STORYTREE_HOME, dir);
  assert.equal(seen.STORYTREE_TEST_PG_URL, "postgres://unused");
  assert.equal(slots.length, 1);
  assert.equal(seen[HOLDER_ENV], slots[0], "the test runs under the run's light slot");
});

test("13.11 a test the factory's test run starts passes the same with the engines' KIMI_ and ANTHROPIC_ variables set as without them", { timeout: 120_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "heavy-factory-engine-"));
  t.after(() => removeTemp(dir));
  const file = path.join(dir, "engine.test.mjs");
  writeFileSync(file, `
    import assert from 'node:assert/strict';
    import { test } from 'node:test';
    test('no engine variable', () => {
      assert.deepEqual(Object.keys(process.env).filter((name) => /^(KIMI_|ANTHROPIC_)/.test(name)), []);
    });
  `);
  const factory = oldFactory(path.join(dir, "factory"));
  const engine = {
    KIMI_API_KEY: "fake-kimi-key", ANTHROPIC_BASE_URL: "https://kimi.invalid/anthropic", ANTHROPIC_API_KEY: "fake-anthropic-key", ANTHROPIC_MODEL: "fake-model",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "fake-opus", ANTHROPIC_DEFAULT_SONNET_MODEL: "fake-sonnet", ANTHROPIC_DEFAULT_HAIKU_MODEL: "fake-haiku",
  };
  const runWith = async (extra) => {
    const env = { ...process.env, STORYTREE_HOME: dir, STORYTREE_TEST_PG_URL: "postgres://unused" };
    for (const name of Object.keys(env)) if (/^(KIMI_|ANTHROPIC_)/.test(name)) delete env[name];
    delete env[HOLDER_ENV];
    delete env.NODE_TEST_CONTEXT;
    Object.assign(env, extra);
    const child = spawn(process.execPath, ["--import", "tsx", path.join(factory, "scripts", "test.mjs"), file], { cwd: factory, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const done = new Promise((resolve) => child.once("close", resolve));
    t.after(() => { killTree(child); return done; });
    return { code: await done, output };
  };
  const without = await runWith({});
  const withEngine = await runWith(engine);
  assert.equal(without.code, 0, without.output);
  assert.equal(withEngine.code, 0, withEngine.output);
});

function containerHome(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "heavy-container-"));
  t.after(() => removeTemp(dir));
  return dir;
}

const cloud = { CLAUDE_CODE_REMOTE: "true" };

test("13.17 two cloud containers both named vm get different labels starting vm-, each the same on every call in its home, and so different lease keys", (t) => {
  const [homeA, homeB] = [containerHome(t), containerHome(t)];
  const labelA = heavyLock.machineLabel({ env: cloud, home: homeA, name: "vm" });
  const labelB = heavyLock.machineLabel({ env: cloud, home: homeB, name: "vm" });
  assert.match(labelA, /^vm-.+/);
  assert.match(labelB, /^vm-.+/);
  assert.notEqual(labelA, labelB);
  assert.equal(heavyLock.machineLabel({ env: cloud, home: homeA, name: "vm" }), labelA);
  assert.equal(heavyLock.machineLabel({ env: cloud, home: homeB, name: "vm" }), labelB);
  assert.notEqual(leaseKey(homeA, labelA), leaseKey(homeA, labelB));
});

test("13.17 · in a home that already holds a container-id file, a run without CLAUDE_CODE_REMOTE gets the same hostname-id label as a run with it set, and leaves the id file as it was", (t) => {
  const home = containerHome(t);
  const file = path.join(home, "container-id");
  writeFileSync(file, "0011223344556677\n");
  assert.equal(heavyLock.machineLabel({ env: {}, home, name: "vm" }), "vm-0011223344556677");
  assert.equal(heavyLock.machineLabel({ env: cloud, home, name: "vm" }), "vm-0011223344556677");
  assert.equal(readFileSync(file, "utf8"), "0011223344556677\n");
});

test("13.17 a run under one container's label takes the lease while a live holder has the same home under the other's, each ticket names its own label, and a busy check sees only its own", async (t) => {
  const { dir, env } = commandMachine(t);
  const [labelA, labelB] = ["vm-aaaa1111", "vm-bbbb2222"];
  const readerA = await leaseReader(t, dir, labelA);
  const readerB = await leaseReader(t, dir, labelB);
  const leases = leaseOpener();
  const releaseA = await acquireHeavyLock({ root: dir, what: "container A", env: { ...env }, leases, machine: labelA, log: () => {} });
  const releaseB = await acquireHeavyLock({ root: dir, what: "container B", env: { ...env }, leases, machine: labelB, waitMs: 0, log: () => {} });
  const [heldA, heldB] = [await readerA.tickets(), await readerB.tickets()];
  assert.deepEqual(heldA.map(({ machine, heldAt }) => ({ machine, held: heldAt !== undefined })), [{ machine: labelA, held: true }]);
  assert.deepEqual(heldB.map(({ machine, heldAt }) => ({ machine, held: heldAt !== undefined })), [{ machine: labelB, held: true }]);
  assert.match(await heavyLockBusy(dir, () => {}, leases, { env, machine: labelA }), /the heavy-run lock is held by .*, and 0 runs wait on it/);
  assert.equal(await heavyLockBusy(dir, () => {}, leases, { env, machine: "vm-cccc3333" }), undefined);
  await releaseB();
  await releaseA();
  assert.deepEqual(await readerA.tickets(), []);
});

test("13.17 clearing under one container's label drops its own gone ticket, keeps a foreign label's gone ticket in its key, and leaves the other container's own key alone", async (t) => {
  const { dir, env } = commandMachine(t);
  const [labelA, labelB] = ["vm-aaaa1111", "vm-bbbb2222"];
  const readerA = await leaseReader(t, dir, labelA);
  const readerB = await leaseReader(t, dir, labelB);
  const leases = leaseOpener();
  const gone = 2 ** 31 - 1;
  const plant = (reader, machine) => takeLease({ db: reader.db, key: reader.key, capacity: 3, holder: { reason: machine, machine, pid: gone }, alive: () => true });
  await plant(readerA, labelA);
  await plant(readerA, labelB);
  await plant(readerB, labelB);
  await clearAbandonedHeavyLock(dir, leases, { env, machine: labelA });
  assert.deepEqual((await readerA.tickets()).map(({ machine }) => machine), [labelB]);
  assert.deepEqual((await readerB.tickets()).map(({ machine }) => machine), [labelB]);
  await clearAbandonedHeavyLock(dir, leases, { env, machine: labelB });
  assert.deepEqual((await readerA.tickets()).map(({ machine }) => machine), [labelB]);
  assert.deepEqual(await readerB.tickets(), []);
});

test("13.17 a run in a cloud container with no label given keys its lease and names its holder by hostname-id from the container-id file in its home", async (t) => {
  const { dir, env } = commandMachine(t);
  const cloudEnv = { ...env, ...cloud };
  const release = await acquireHeavyLock({ root: dir, what: "cloud run", env: cloudEnv, leases: leaseOpener(), log: () => {} });
  const label = `${hostname()}-${readFileSync(path.join(dir, "container-id"), "utf8").trim()}`;
  const { tickets } = await leaseReader(t, dir, label);
  const held = await tickets();
  assert.deepEqual(held.map(({ key, machine }) => ({ key, machine })), [{ key: leaseKey(dir, label), machine: label }]);
  assert.equal(heavyLock.machineLabel({ env: cloudEnv, home: dir }), label);
  await release();
});

test("13.17 on a machine that is not a cloud container the label is the hostname, no container-id file is made, the lease key and holder carry the hostname and a gone holder under it is dropped", async (t) => {
  const { dir, env } = commandMachine(t);
  const { db, key, tickets } = await leaseReader(t, dir);
  const leases = leaseOpener();
  for (const remote of [undefined, "false"]) {
    const plain = { ...env };
    if (remote === undefined) delete plain.CLAUDE_CODE_REMOTE;
    else plain.CLAUDE_CODE_REMOTE = remote;
    assert.equal(heavyLock.machineLabel({ env: plain, home: dir }), hostname());
  }
  const plain = { ...env, CLAUDE_CODE_REMOTE: "false" };
  const release = await acquireHeavyLock({ root: dir, what: "plain run", env: plain, leases, log: () => {} });
  assert.deepEqual((await tickets()).map((entry) => ({ key: entry.key, machine: entry.machine })), [{ key, machine: hostname() }]);
  await release();
  const gone = 2 ** 31 - 1;
  await takeLease({ db, key, capacity: 1, holder: { reason: "gone", machine: hostname(), pid: gone }, alive: () => true });
  await clearAbandonedHeavyLock(dir, leases, { env: plain });
  assert.deepEqual(await tickets(), []);
  assert.equal(existsSync(path.join(dir, "container-id")), false);
});
