import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { start } from "@storytree/local-postgres";
import pg from "pg";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { removeFolder, removeWhenFree, stopServersUnder, sweepLeftovers } from "./test-leftovers.mjs";
import { killTree, runUnit } from "./unit-run.mjs";

const localPostgres = pathToFileURL(fileURLToPath(import.meta.resolve("@storytree/local-postgres"))).href;
const DAY = 24 * 60 * 60 * 1000;
const SLOW_START_MS = 300_000;
const START_TRIES = 3;

function cleanups(t) {
  const steps = [];
  t.after(async () => {
    for (const step of steps.reverse()) await step();
  });
  return steps;
}

function folder(steps, prefix) {
  const made = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  steps.push(() => removeTemp(made));
  return made;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function postmaster(dataDir) {
  return Number(readFileSync(path.join(dataDir, "postmaster.pid"), "utf8").split("\n")[0]);
}

function deadPid() {
  return 2 ** 31 - 1;
}

function showFailedStart(t, dataDir, at, error) {
  const shown = [`starting a server on ${dataDir} failed on try ${at} of ${START_TRIES}: ${error?.message ?? error}`];
  for (const log of [`${dataDir}.log`, `${dataDir}.tools.log`]) {
    if (existsSync(log)) shown.push(`${log} ends:\n${readFileSync(log, "utf8").slice(-2000)}`);
  }
  t.diagnostic(shown.join("\n"));
}

async function startTried(t, dataDir, attempt) {
  for (let at = 1; ; at++) {
    try {
      return await attempt();
    } catch (error) {
      showFailedStart(t, dataDir, at, error);
      if (at === START_TRIES) throw error;
    }
  }
}

async function abandoned(t, dataDir) {
  mkdirSync(path.dirname(dataDir), { recursive: true });
  const script = path.join(path.dirname(dataDir), `${path.basename(dataDir)}.abandon.mjs`);
  writeFileSync(script, `import { start } from ${JSON.stringify(localPostgres)};
await start({ dataDir: ${JSON.stringify(dataDir)} });
process.exit(0);`);
  await startTried(t, dataDir, () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", script], { encoding: "utf8", cwd: fileURLToPath(new URL(".", import.meta.url)) });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });
  return postmaster(dataDir);
}

function goneOwner(dataDir) {
  const owner = `${dataDir}.owner.json`;
  writeFileSync(owner, JSON.stringify({ ...JSON.parse(readFileSync(owner, "utf8")), pid: deadPid() }));
}

function stopLater(steps, pid) {
  let gone = false;
  steps.push(() => {
    if (!gone && alive(pid)) process.kill(pid, "SIGKILL");
  });
  return () => (gone = !alive(pid));
}

function serverUnit(steps, ending) {
  const root = folder(steps, "leftovers-unit-");
  writeFileSync(path.join(root, "server.test.mjs"), `import { readFileSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import { test } from "node:test";
import { start } from ${JSON.stringify(localPostgres)};
test("starts a server and never stops it", async () => {
  const dataDir = path.join(tmpdir(), "db");
  await start({ dataDir });
  writeFileSync("RECORD", JSON.stringify({ temp: tmpdir(), pid: Number(readFileSync(path.join(dataDir, "postmaster.pid"), "utf8").split("\\n")[0]) }));
  ${ending}
});`);
  return root;
}

async function untilRecord(root, run) {
  const file = path.join(root, "RECORD");
  let ended;
  run.then((result) => (ended = result), (error) => (ended = { output: error.stack }));
  await waitUntil(() => {
    if (existsSync(file)) return true;
    if (ended !== undefined) assert.fail(`the unit ended (code ${ended.code}) before it wrote ${file}:\n${ended.output}`);
    return false;
  }, SLOW_START_MS, `the unit to write ${file} or end`);
  return JSON.parse(readFileSync(file, "utf8"));
}

async function untilStopped(t, stopped, what, logged) {
  try {
    await waitUntil(stopped, 10_000, what);
  } catch (error) {
    t.diagnostic(`the sweep's log when the wait gave up:\n${logged.join("\n")}`);
    throw error;
  }
}

async function untilGone(at, what) {
  await waitUntil(() => !existsSync(at), 120_000, what);
}

function showWindowsPostgres(t, at) {
  const listed = spawnSync("tasklist", ["/fi", "IMAGENAME eq postgres.exe", "/fo", "csv", "/nh"], { encoding: "utf8" });
  t.diagnostic(`live postgres.exe processes while ${at} is still held:\n${listed.stdout || listed.stderr || listed.error?.message || `tasklist exited ${listed.status}`}`);
}

test("4.20 · a unit's end stops every Postgres server running on a data folder in its temp folder, whether it passed, failed or was killed, before the folder is removed", { timeout: 900_000 }, async (t) => {
  const steps = cleanups(t);
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args.map(String).join(" ")));
  for (const [ending, kill] of [["", false], ["throw new Error('red');", false], ["await new Promise(() => {});", true]]) {
    const root = serverUnit(steps, ending);
    let child;
    const run = runUnit({ root, files: ["server.test.mjs"], env: process.env, hold: true, testLimitMs: SLOW_START_MS, unitLimitMs: SLOW_START_MS, onSpawn: (spawned) => (child = spawned) });
    const seen = await untilRecord(root, run);
    const stopped = stopLater(steps, seen.pid);
    if (kill) killTree(child);
    const result = await run;
    assert.equal(result.code === 0, ending === "", `the unit ${ending === "" ? "passed" : "did not pass"}:\n${result.output}`);
    await waitUntil(stopped, 1_000, `the server a unit left running (${ending || "pass"}) to be stopped when the unit ends`);
    const removed = !existsSync(seen.temp);
    if (!removed && process.platform === "win32") {
      showWindowsPostgres(t, seen.temp);
      assert.ok(errors.some((line) => line.startsWith("test harness: the unit's temp folder: ") && line.includes(`${path.basename(seen.temp)} is still held (`) && line.endsWith("); removing it once it lets go")), `the unit's temp folder (${ending || "pass"}) is removed or its background removal is pending:\n${errors.join("\n")}`);
    } else {
      assert.equal(removed, true, `the unit's temp folder (${ending || "pass"}) is removed with the data folder in it`);
    }
  }
});

const listedPostgres = () => '"postgres.exe","42"';
const postmasterLine = () => '"C:\\postgres\\bin\\postgres.exe"';
const timedOut = (command) => {
  throw Object.assign(new Error(`spawnSync ${command} ETIMEDOUT`), { code: "ETIMEDOUT" });
};

function windowsPostgres(t, { tasklist = listedPostgres, powershell = postmasterLine, taskkill } = {}) {
  const steps = cleanups(t);
  const root = folder(steps, "leftovers-windows-");
  const dataDir = path.join(root, "db");
  mkdirSync(dataDir);
  writeFileSync(path.join(dataDir, "PG_VERSION"), "17\n");
  writeFileSync(path.join(dataDir, "postmaster.pid"), `42\n${dataDir}\n`);
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  const fake = { root, dataDir, living: true, calls: [], signals: [], reads: { tasklist: 0, "powershell.exe": 0 } };
  t.mock.method(process, "kill", (pid, signal) => {
    if (pid === 42 && signal === 0 && !fake.living) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    if (pid === 42 && signal !== 0) {
      fake.signals.push(signal);
      fake.living = false;
    }
    return true;
  });
  const original = childProcess.execFileSync;
  const mock = t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    if (command === "tasklist") return tasklist(++fake.reads.tasklist);
    if (command === "powershell.exe") return powershell(++fake.reads["powershell.exe"]);
    if (command !== "taskkill") return original(command, args, options);
    fake.calls.push({ command, args, options });
    if (taskkill !== undefined) return taskkill();
    fake.living = false;
    return Buffer.alloc(0);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  return fake;
}

const namesServer = (line, dataDir) => line.includes(dataDir) || /\b42\b/.test(line);

test("4.20 · stopping a leftover Windows Postgres gives taskkill a three-second timeout", (t) => {
  const { root, dataDir, calls } = windowsPostgres(t);

  const stopped = stopServersUnder(root);

  assert.deepEqual(stopped, [{ dataDir, pid: 42 }]);
  assert.deepEqual(calls, [{ command: "taskkill", args: ["/pid", "42", "/t", "/f"], options: { stdio: "ignore", timeout: 3_000 } }]);
});

test("4.20 · 4.21 · a leftover Windows Postgres still running after its taskkill timed out is killed by its pid, and is not logged as one that could not be stopped", (t) => {
  const fake = windowsPostgres(t, { taskkill: () => timedOut("taskkill") });
  const logged = [];

  const stopped = stopServersUnder(fake.root, { log: (message) => logged.push(message) });

  assert.deepEqual(stopped, [{ dataDir: fake.dataDir, pid: 42 }]);
  assert.equal(fake.calls.length, 1, "taskkill is tried first, once");
  assert.deepEqual(fake.signals, ["SIGKILL"], `the server taskkill did not stop is killed by its pid:\n${logged.join("\n")}`);
  assert.equal(fake.living, false, "and is stopped");
  assert.deepEqual(logged.filter((line) => /could not stop/i.test(line)), [], "a server that is stopped is not said to be unstoppable");
});

for (const [unread, command, answer] of [
  ["PowerShell answers empty", "powershell.exe", () => ""],
  ["the PowerShell call times out", "powershell.exe", () => timedOut("powershell.exe")],
  ["tasklist answers empty", "tasklist", () => ""],
  ["the tasklist call times out", "tasklist", () => timedOut("tasklist")],
]) {
  test(`4.20 · 4.21 · a leftover Windows Postgres is still stopped when ${unread} once before it is read, and the unread try is logged`, (t) => {
    const good = command === "tasklist" ? listedPostgres : postmasterLine;
    const read = (at) => (at === 1 ? answer() : good());
    const fake = windowsPostgres(t, command === "tasklist" ? { tasklist: read } : { powershell: read });
    const logged = [];

    const stopped = stopServersUnder(fake.root, { log: (message) => logged.push(message) });

    assert.deepEqual(stopped, [{ dataDir: fake.dataDir, pid: 42 }], `the server read on the second try is stopped:\n${logged.join("\n")}`);
    assert.equal(fake.living, false, "and no longer runs");
    assert.equal(fake.reads[command], 2, "read once more, and no more once it answers");
    assert.equal(logged.length, 1, `the one unread try is logged:\n${logged.join("\n")}`);
    assert.ok(namesServer(logged[0], fake.dataDir) && /read/i.test(logged[0]), `the line names the server and says it was not read: ${logged[0]}`);
  });
}

test("4.20 · 4.21 · a leftover Windows process whose command line is never read is tried three times, never signalled, and logged as not stopped for that reason", (t) => {
  const fake = windowsPostgres(t, { powershell: () => "" });
  const logged = [];

  const stopped = stopServersUnder(fake.root, { log: (message) => logged.push(message) });

  assert.deepEqual(stopped, []);
  assert.deepEqual(fake.calls, [], "no taskkill on a pid whose command line was not read");
  assert.deepEqual(fake.signals, [], "and no signal");
  assert.equal(fake.reads["powershell.exe"], 3, "its command line is tried three times in all");
  assert.equal(logged.length, 4, `each unread try is logged, then that it was not stopped:\n${logged.join("\n")}`);
  for (const line of logged) assert.ok(namesServer(line, fake.dataDir) && /read/i.test(line), `each line names the server and the read: ${line}`);
  assert.match(logged.at(-1), /stop/i, "the last line says it was not stopped");
});

test("4.21 · a run's start stops any Postgres server in Temp left by a run that has gone, and removes that run's temp folders", { timeout: 300_000 }, async (t) => {
  const steps = cleanups(t);
  const temp = folder(steps, "leftovers-temp-");
  const deadRun = path.join(temp, `st-unit-${deadPid()}-AbC123`);
  const orphan = await abandoned(t, path.join(deadRun, "db"));
  const orphanStopped = stopLater(steps, orphan);
  const legacy = path.join(temp, "storytree-local-postgres-Xy9876");
  const stale = await abandoned(t, path.join(legacy, "stale"));
  const staleStopped = stopLater(steps, stale);
  goneOwner(path.join(legacy, "stale"));
  const ownedDir = path.join(legacy, "owned");
  const owned = await startTried(t, ownedDir, () => start({ dataDir: ownedDir }));
  steps.push(() => owned.stop());
  const liveRun = path.join(temp, `st-unit-${process.pid}-LiVe99`);
  mkdirSync(liveRun);

  const logged = [];
  const swept = sweepLeftovers({ tmp: temp, log: (message) => logged.push(message) });

  await untilStopped(t, orphanStopped, "the server in a gone run's unit folder to be stopped", logged);
  const removed = !existsSync(deadRun);
  if (!removed && process.platform === "win32") {
    showWindowsPostgres(t, deadRun);
    assert.ok(logged.some((line) => line.startsWith(`${deadRun} is still held (`) && line.endsWith("); removing it once it lets go")), `the gone run's unit folder is removed or its background removal is pending:\n${logged.join("\n")}`);
  } else {
    assert.equal(removed, true, "the gone run's unit folder is removed when the sweep returns");
    assert.ok(swept.removed.includes(deadRun), "the sweep says it removed the gone run's unit folder");
  }
  await untilStopped(t, staleStopped, "a server in a storytree scratch folder whose owner has gone to be stopped", logged);
  assert.equal(alive(postmaster(owned.dataDir)), true, "a server whose owner lives is left running");
  assert.equal(existsSync(liveRun), true, "a live run's unit folder is left alone");
});

test("4.20 · 4.21 · a folder whose files stay held for a while after its server stops is still removed, and one held past the budget fails with the reason", async (t) => {
  const steps = cleanups(t);
  const at = folder(steps, "leftovers-held-");
  writeFileSync(path.join(at, "file"), "x");
  let clock = 0;
  const time = { now: () => clock, pause: (ms) => (clock += ms) };
  const codes = ["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"];
  let tries = 0;
  removeFolder(at, {
    ...time,
    rm: (target) => {
      if (clock < 2_000) throw Object.assign(new Error(`${codes[tries % codes.length]}: held`), { code: codes[tries++ % codes.length] });
      rmSync(target, { recursive: true, force: true });
    },
  });
  assert.equal(existsSync(at), false, "removed once the hold lets go");
  assert.ok(tries > codes.length, "retried through every held code");
  clock = 0;
  assert.throws(() => removeFolder(at, { ...time, rm: () => { throw Object.assign(new Error("EPERM: still held"), { code: "EPERM" }); } }), /still held/);
  assert.ok(clock >= 10_000, "after retrying for the whole ten-second budget");
});

test("4.20 · a folder still held past the budget is removed in the background once the hold lets go, and an error that is no hold gives up with the reason", async (t) => {
  const steps = cleanups(t);
  const at = folder(steps, "leftovers-late-");
  writeFileSync(path.join(at, "file"), "x");
  let clock = 0;
  const time = { now: () => clock, pause: (ms) => (clock += ms), retryMs: 1 };
  const fail = (code) => {
    throw Object.assign(new Error(`${code}: no`), { code });
  };
  let held = true;
  let retries = 0;
  const logged = [];
  const removed = removeWhenFree(at, {
    ...time,
    log: (message) => logged.push(message),
    rm: (target) => {
      if (clock >= 10_000) retries++;
      if (held) fail("EPERM");
      rmSync(target, { recursive: true, force: true });
    },
  });
  assert.equal(existsSync(at), true, "still there while the hold lasts");
  assert.match(logged.join("\n"), /still held/, "and the wait is said");
  await waitUntil(() => retries >= 3, 10_000, "the folder to be tried again while it stays held");
  held = false;
  await untilGone(at, "the folder to be removed once its hold lets go");
  assert.equal(await removed, true);

  const said = [];
  assert.equal(await removeWhenFree(at, { ...time, log: (message) => said.push(message), rm: () => fail("EIO") }), false, "an error that is no hold gives up at once");
  let tries = 0;
  assert.equal(await removeWhenFree(at, { ...time, log: (message) => said.push(message), rm: () => fail(++tries < 200 ? "EBUSY" : "EIO") }), false, "and so does one that comes after a hold");
  assert.equal(said.filter((message) => /could not remove .*EIO/.test(message)).length, 2, "each with the reason");
});

test("4.20 · 4.21 · a data folder's stale postmaster.pid whose pid is now another server's backend stops nothing", { timeout: 120_000 }, async (t) => {
  const steps = cleanups(t);
  const live = await start({ dataDir: path.join(folder(steps, "leftovers-live-"), "db") });
  steps.push(() => live.stop());
  const client = new pg.Client({ connectionString: live.url });
  await client.connect();
  steps.push(() => client.end().catch(() => {}));
  const backend = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  const stale = path.join(folder(steps, "leftovers-stale-"), "db");
  mkdirSync(stale, { recursive: true });
  writeFileSync(path.join(stale, "PG_VERSION"), "17\n");
  writeFileSync(path.join(stale, "postmaster.pid"), `${backend}\n${stale}\n`);

  const stopped = stopServersUnder(path.dirname(stale));

  assert.deepEqual(stopped, [], "the pid is not that folder's server");
  assert.equal(alive(backend), true, "the live server's backend is left running");
  assert.deepEqual((await client.query("SELECT 1 AS one")).rows, [{ one: 1 }], "and the live server still answers it");
});

test("4.22 · a run's start removes storytree scratch folders in Temp older than three days, keeping a newer one and one a live server still uses", { timeout: 120_000 }, async (t) => {
  const steps = cleanups(t);
  const temp = folder(steps, "leftovers-temp-");
  const old = new Date(Date.now() - 4 * DAY);
  const made = (name, date) => {
    const at = path.join(temp, name);
    mkdirSync(path.join(at, "inside"), { recursive: true });
    writeFileSync(path.join(at, "inside", "file"), "x");
    if (date !== undefined) utimesSync(at, date, date);
    return at;
  };
  const stale = [made("storytree-link-AAAAAA", old), made("storytree-cli-bin-BBBBBB", old), made("st-unit-CCCCCC", old)];
  const fresh = made("storytree-cli-DDDDDD", new Date(Date.now() - 1 * DAY));
  const notScratch = made("storytree-captures", old);
  const used = path.join(temp, "storytree-local-postgres-EEEEEE");
  const server = await start({ dataDir: path.join(used, "db") });
  steps.push(() => server.stop());
  utimesSync(used, old, old);

  const swept = sweepLeftovers({ tmp: temp });

  for (const at of stale) assert.equal(existsSync(at), false, `${path.basename(at)} is swept`);
  assert.deepEqual([...swept.removed].sort(), [...stale].sort(), "the sweep says it removed the three stale folders and none it kept");
  assert.equal(existsSync(fresh), true, "a folder younger than three days is kept");
  assert.equal(existsSync(notScratch), true, "a folder not named as scratch is kept");
  assert.equal(existsSync(used), true, "a folder a live server uses is kept");
  assert.equal(alive(postmaster(server.dataDir)), true, "and its server left running");
});
