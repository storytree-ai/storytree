import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { start } from "@storytree/local-postgres";
import pg from "pg";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import * as testLeftovers from "./test-leftovers.mjs";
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

function deafServerUnit(steps) {
  const root = folder(steps, "leftovers-unit-");
  const server = `process.title = "postgres"; process.on("SIGQUIT", () => {}); require("node:fs").writeFileSync(process.argv[1], process.pid + "\\n"); process.stdout.write("ready"); setInterval(() => {}, 1_000);`;
  writeFileSync(path.join(root, "server.test.mjs"), `import { spawn } from "node:child_process"; import { once } from "node:events"; import { mkdirSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import { test } from "node:test";
test("leaves a server that ignores its stop", async () => {
  const dataDir = path.join(tmpdir(), "db");
  mkdirSync(dataDir);
  writeFileSync(path.join(dataDir, "PG_VERSION"), "17\\n");
  const child = spawn(process.execPath, ["-e", ${JSON.stringify(server)}, path.join(dataDir, "postmaster.pid")], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  await once(child.stdout, "data");
  child.stdout.destroy();
  child.unref();
  writeFileSync("RECORD", JSON.stringify({ temp: tmpdir(), pid: child.pid }));
});`);
  return root;
}

test("4.20 · a real unit's end keeps its temp folder, and says why, while a server in it still runs after the stop", { timeout: 900_000, skip: process.platform !== "linux" && "platform:linux: the stand-in server is a node process the harness knows by its /proc name, which outlives the stop by ignoring SIGQUIT" }, async (t) => {
  const steps = cleanups(t);
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args.map(String).join(" ")));
  const root = deafServerUnit(steps);
  const run = runUnit({ root, files: ["server.test.mjs"], env: process.env, hold: true, testLimitMs: SLOW_START_MS, unitLimitMs: SLOW_START_MS });
  const seen = await untilRecord(root, run);
  steps.push(() => removeTemp(seen.temp));
  stopLater(steps, seen.pid);
  const result = await run;
  const dataDir = path.join(seen.temp, "db");

  assert.equal(result.code, 0, result.output);
  assert.equal(alive(seen.pid), true, `the stand-in server outlives the unit's end:\n${errors.join("\n")}`);
  assert.ok(errors.includes(`test harness: could not stop the Postgres (pid ${seen.pid}) on ${dataDir}`), `the unit's end tried to stop it:\n${errors.join("\n")}`);
  assert.equal(existsSync(seen.temp), true, `the unit's temp folder is kept while its server runs:\n${errors.join("\n")}`);
  assert.equal(postmaster(dataDir), seen.pid, "with the postmaster.pid a later run finds the server by");
  const kept = errors.filter((line) => line.startsWith(`test harness: kept ${seen.temp}: `));
  assert.equal(kept.length, 1, `one line says the folder was kept:\n${errors.join("\n")}`);
  assert.match(kept[0], STILL_RUNNING, "and that it was because the server still runs");
});

const SERVER = 999_999_999;
const OWNER = 999_999_998;
const UNREAD_SERVER = 999_999_997;
const UNREAD = /command line (could not be|was not) read|could not read .*command line/i;
const STILL_RUNNING = /still running|still runs|could not (be )?stop/i;
const NO_TASK = "INFO: No tasks are running which match the specified criteria.\r\n";

const failed = (message, code) => {
  throw Object.assign(new Error(message), { code });
};
const timedOut = (command) => failed(`spawnSync ${command} ETIMEDOUT`, "ETIMEDOUT");

function leftServer(dataDir, pid = SERVER) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "PG_VERSION"), "17\n");
  writeFileSync(path.join(dataDir, "postmaster.pid"), `${pid}\n${dataDir}\n`);
}

function windowsHost({ tasklist = (at, answer) => answer(), powershell = (at, answer) => answer(), taskkill, signal, goneAt = Infinity } = {}) {
  const fake = { living: true, clock: 0, calls: [], signals: [], reads: { tasklist: 0, "powershell.exe": 0 } };
  const there = (pid) => pid === SERVER && fake.living;
  const asked = (args, before) => Number(new RegExp(`${before}(\\d+)`).exec(args.join(" "))?.[1]);
  fake.host = {
    platform: "win32",
    now: () => fake.clock,
    pause: (ms) => {
      fake.clock += ms;
      if (fake.clock >= goneAt) fake.living = false;
    },
    kill: (pid, sent) => {
      if (pid === OWNER && sent === 0) return true;
      if (!there(pid)) failed("kill ESRCH", "ESRCH");
      if (sent === 0) return true;
      fake.signals.push(sent);
      if (signal !== undefined) return signal();
      fake.living = false;
      return true;
    },
    run: (command, args, options) => {
      if (command === "tasklist") {
        const pid = asked(args, "PID eq ");
        return tasklist(++fake.reads.tasklist, () => (there(pid) ? `"postgres.exe","${pid}"` : NO_TASK));
      }
      if (command === "powershell.exe") {
        const pid = asked(args, "ProcessId=");
        return powershell(++fake.reads["powershell.exe"], () => (there(pid) ? '"C:\\postgres\\bin\\postgres.exe"' : ""));
      }
      if (command !== "taskkill") failed(`spawnSync ${command} ENOENT`, "ENOENT");
      fake.calls.push({ command, args, options });
      if (taskkill !== undefined) return taskkill();
      if (!there(asked(args, "/pid "))) failed("Command failed: taskkill", undefined);
      fake.living = false;
      return Buffer.alloc(0);
    },
  };
  return fake;
}

function windowsPostgres(t, answers) {
  const root = folder(cleanups(t), "leftovers-windows-");
  const dataDir = path.join(root, "db");
  leftServer(dataDir);
  return Object.assign(windowsHost(answers), { root, dataDir });
}

function stopLogged(fake) {
  const logged = [];
  const stopped = stopServersUnder(fake.root, { log: (message) => logged.push(message), host: fake.host });
  return { stopped, logged };
}

const namesServer = (line, dataDir) => line.includes(dataDir) || line.includes(String(SERVER));

test("4.20 · stopping a leftover Windows Postgres gives taskkill a three-second timeout", (t) => {
  const fake = windowsPostgres(t);

  const { stopped } = stopLogged(fake);

  assert.deepEqual(stopped, [{ dataDir: fake.dataDir, pid: SERVER }]);
  assert.deepEqual(fake.calls, [{ command: "taskkill", args: ["/pid", String(SERVER), "/t", "/f"], options: { stdio: "ignore", timeout: 3_000 } }]);
});

test("4.20 · 4.21 · a leftover Windows Postgres still running after its taskkill timed out is killed by its pid, and is not logged as one that could not be stopped", (t) => {
  const fake = windowsPostgres(t, { taskkill: () => timedOut("taskkill") });

  const { stopped, logged } = stopLogged(fake);

  assert.deepEqual(stopped, [{ dataDir: fake.dataDir, pid: SERVER }]);
  assert.equal(fake.calls.length, 1, "taskkill is tried first, once");
  assert.deepEqual(fake.signals, ["SIGKILL"], `the server taskkill did not stop is killed by its pid:\n${logged.join("\n")}`);
  assert.equal(fake.living, false, "and is stopped");
  assert.deepEqual(logged.filter((line) => /could not stop/i.test(line)), [], "a server that is stopped is not said to be unstoppable");
});

for (const [how, answers, reason] of [
  ["its taskkill returned", { taskkill: () => Buffer.alloc(0) }, ""],
  ["its taskkill and its kill by pid both threw", { taskkill: () => timedOut("taskkill"), signal: () => failed("kill EPERM", "EPERM") }, ": kill EPERM"],
]) {
  test(`4.20 · 4.21 · a leftover Windows Postgres still running ten seconds after ${how} is logged as one that could not be stopped, with its pid and folder, and is not returned as stopped`, (t) => {
    const fake = windowsPostgres(t, answers);

    const { stopped, logged } = stopLogged(fake);

    assert.deepEqual(stopped, [], "a server that still runs was not stopped");
    assert.deepEqual(logged, [`could not stop the Postgres (pid ${SERVER}) on ${fake.dataDir}${reason}`]);
    assert.ok(fake.clock >= 10_000, `said only after waiting ten seconds, not ${fake.clock} ms`);
  });
}

test("4.20 · 4.21 · a leftover Windows Postgres that goes five seconds after its taskkill returned is not logged as one that could not be stopped", (t) => {
  const fake = windowsPostgres(t, { taskkill: () => Buffer.alloc(0), goneAt: 5_000 });

  const { stopped, logged } = stopLogged(fake);

  assert.deepEqual(stopped, [{ dataDir: fake.dataDir, pid: SERVER }]);
  assert.equal(fake.living, false, "the sweep waits until it has gone");
  assert.deepEqual(logged, []);
});

for (const [unread, command, answer] of [
  ["PowerShell answers empty", "powershell.exe", () => ""],
  ["the PowerShell call fails", "powershell.exe", () => failed("Command failed: powershell.exe")],
  ["tasklist answers empty", "tasklist", () => ""],
  ["the tasklist call fails", "tasklist", () => failed("Command failed: tasklist")],
]) {
  test(`4.20 · 4.21 · a leftover Windows Postgres is still stopped when ${unread} once before it is read, and the unread try is logged`, (t) => {
    const read = (at, honest) => (at === 1 ? answer() : honest());
    const fake = windowsPostgres(t, command === "tasklist" ? { tasklist: read } : { powershell: read });

    const { stopped, logged } = stopLogged(fake);

    assert.deepEqual(stopped, [{ dataDir: fake.dataDir, pid: SERVER }], `the server read on the second try is stopped:\n${logged.join("\n")}`);
    assert.equal(fake.living, false, "and no longer runs");
    assert.equal(fake.reads[command], 2, "read once more, and no more once it answers");
    assert.equal(logged.length, 1, `the one unread try is logged:\n${logged.join("\n")}`);
    assert.ok(namesServer(logged[0], fake.dataDir) && /read/i.test(logged[0]), `the line names the server and says it was not read: ${logged[0]}`);
  });
}

test("4.20 · 4.21 · a leftover Windows process whose command line is never read is tried three times, never signalled, and logged as not stopped for that reason", (t) => {
  const fake = windowsPostgres(t, { powershell: () => "" });

  const { stopped, logged } = stopLogged(fake);

  assert.deepEqual(stopped, []);
  assert.deepEqual(fake.calls, [], "no taskkill on a pid whose command line was not read");
  assert.deepEqual(fake.signals, [], "and no signal");
  assert.equal(fake.reads["powershell.exe"], 3, "its command line is tried three times in all");
  assert.equal(logged.length, 4, `each unread try is logged, then that it was not stopped:\n${logged.join("\n")}`);
  for (const line of logged) assert.ok(namesServer(line, fake.dataDir) && /read/i.test(line), `each line names the server and the read: ${line}`);
  assert.match(logged.at(-1), /stop/i, "the last line says it was not stopped");
});

test("4.20 · 4.21 · a leftover Windows process that goes between the tasklist read and the command-line read is not stopped, not signalled and not logged", (t) => {
  const fake = windowsPostgres(t, {
    powershell: (at, honest) => {
      fake.living = false;
      return honest();
    },
  });

  const { stopped, logged } = stopLogged(fake);

  assert.deepEqual(fake.reads, { tasklist: 1, "powershell.exe": 1 }, "read once each, and not again once it has gone");
  assert.deepEqual(stopped, []);
  assert.deepEqual(fake.calls, [], "no taskkill on a pid that has gone");
  assert.deepEqual(fake.signals, [], "and no signal");
  assert.deepEqual(logged, [], "nothing is said of it, least of all that it was not stopped");
});

function endLogged(temp, fake) {
  const logged = [];
  testLeftovers.endUnitTemp(temp, { log: (message) => logged.push(message), host: fake.host });
  return logged;
}

function keptReason(logged, temp) {
  const kept = logged.filter((line) => line.startsWith("kept "));
  assert.equal(kept.length, 1, `one line says a folder was kept:\n${logged.join("\n")}`);
  const prefix = `kept ${temp}: `;
  assert.equal(kept[0].slice(0, prefix.length), prefix, "and names the temp folder");
  return kept[0].slice(prefix.length);
}

const recorded = (dataDir) => readFileSync(path.join(dataDir, "postmaster.pid"), "utf8");

test("4.20 · a unit's end keeps the temp folder of a live process whose command line is never read, never signals it, and says why once", (t) => {
  const fake = windowsPostgres(t, { powershell: () => "" });

  const logged = endLogged(fake.root, fake);

  assert.equal(existsSync(fake.root), true, `the temp folder is kept:\n${logged.join("\n")}`);
  assert.equal(recorded(fake.dataDir), `${SERVER}\n${fake.dataDir}\n`, "with the postmaster.pid a later run finds the server by");
  assert.deepEqual(fake.calls, [], "the unread pid gets no taskkill");
  assert.deepEqual(fake.signals, [], "and no signal");
  assert.match(keptReason(logged, fake.root), UNREAD, "because the command line was not read");
});

for (const [how, answers] of [
  ["its taskkill returned", { taskkill: () => Buffer.alloc(0) }],
  ["its taskkill and its kill by pid both threw", { taskkill: () => timedOut("taskkill"), signal: () => failed("kill EPERM", "EPERM") }],
]) {
  test(`4.20 · a unit's end keeps the temp folder of a server still running after ${how}, and says why once`, (t) => {
    const fake = windowsPostgres(t, answers);

    const logged = endLogged(fake.root, fake);

    assert.equal(existsSync(fake.root), true, `the temp folder is kept:\n${logged.join("\n")}`);
    assert.equal(recorded(fake.dataDir), `${SERVER}\n${fake.dataDir}\n`, "with the postmaster.pid a later run finds the server by");
    assert.equal(fake.calls.length, 1, "the server was told to stop, once");
    const reason = keptReason(logged, fake.root);
    assert.match(reason, STILL_RUNNING, "because the server still runs");
    assert.doesNotMatch(reason, UNREAD, "and not because it was unread, since it was read");
  });
}

function addUnreadServer(fake) {
  const dataDir = path.join(fake.root, "unread");
  leftServer(dataDir, UNREAD_SERVER);
  const { kill, run } = fake.host;
  fake.host.kill = (pid, sent) => {
    if (pid !== UNREAD_SERVER) return kill(pid, sent);
    if (sent !== 0) fake.signals.push(sent);
    return true;
  };
  fake.host.run = (command, args, options) => {
    if (!args.join(" ").includes(String(UNREAD_SERVER))) return run(command, args, options);
    if (command === "tasklist") return `"postgres.exe","${UNREAD_SERVER}"`;
    if (command === "powershell.exe") return "";
    fake.calls.push({ command, args, options });
    return Buffer.alloc(0);
  };
  return dataDir;
}

for (const [first, answers] of [
  ["one that was stopped", {}],
  ["one still running after its stop", { taskkill: () => Buffer.alloc(0) }],
]) {
  test(`4.20 · a unit's end keeps a temp folder holding an unread server beside ${first}, and says so in one line`, (t) => {
    const fake = windowsPostgres(t, answers);
    const unread = addUnreadServer(fake);

    const logged = endLogged(fake.root, fake);

    assert.equal(existsSync(fake.root), true, `the temp folder is kept:\n${logged.join("\n")}`);
    assert.equal(recorded(unread), `${UNREAD_SERVER}\n${unread}\n`, "with the unread server's postmaster.pid");
    assert.deepEqual(fake.calls.map(({ args }) => args), [["/pid", String(SERVER), "/t", "/f"]], "only the server that was read is told to stop");
    keptReason(logged, fake.root);
  });
}

for (const [why, failing] of [
  ["its command line could not be read", (stuck) => ({ powershell: (at, honest) => (stuck() ? "" : honest()) })],
  ["it was still running after its stop", (stuck, stop) => ({ taskkill: () => (stuck() ? Buffer.alloc(0) : stop()) })],
]) {
  test(`4.20 · 4.21 · a temp folder a unit's end kept because ${why} is found by a later run's start, which stops the server and removes the folder`, (t) => {
    const temp = folder(cleanups(t), "leftovers-temp-");
    const used = path.join(temp, `st-unit-${deadPid()}-MmM444`);
    const dataDir = path.join(used, "db");
    leftServer(dataDir);
    let stuck = true;
    const fake = windowsHost(failing(() => stuck, () => {
      fake.living = false;
      return Buffer.alloc(0);
    }));
    const atEnd = endLogged(used, fake);
    assert.equal(existsSync(used), true, `the unit's end keeps the folder:\n${atEnd.join("\n")}`);
    assert.equal(fake.living, true, "with its server still running");

    stuck = false;
    const logged = [];
    const swept = sweepLeftovers({ tmp: temp, log: (message) => logged.push(message), host: fake.host });

    assert.deepEqual(swept, { stopped: [{ dataDir, pid: SERVER }], removed: [used] }, `the later run stops the server and removes its folder:\n${logged.join("\n")}`);
    assert.equal(fake.living, false, "the server no longer runs");
    assert.equal(existsSync(used), false, "and its folder is gone");
  });
}

test("4.21 · a run's start keeps a gone run's temp folder whose server still runs after the stop, at any age, saying why, and a later run that can stop it removes the folder", (t) => {
  const temp = folder(cleanups(t), "leftovers-temp-");
  const used = path.join(temp, `st-unit-${deadPid()}-NnN555`);
  const dataDir = path.join(used, "db");
  leftServer(dataDir);
  const idle = path.join(temp, `st-unit-${deadPid()}-OoO666`);
  mkdirSync(idle);
  const old = new Date(Date.now() - 4 * DAY);
  utimesSync(used, old, old);
  let stuck = true;
  const fake = windowsHost({
    taskkill: () => {
      if (!stuck) fake.living = false;
      return Buffer.alloc(0);
    },
  });
  const sweep = () => {
    const logged = [];
    const swept = sweepLeftovers({ tmp: temp, log: (message) => logged.push(message), host: fake.host });
    return { swept, logged };
  };

  const first = sweep();

  assert.equal(existsSync(used), true, `the folder of the server still running is kept:\n${first.logged.join("\n")}`);
  assert.equal(recorded(dataDir), `${SERVER}\n${dataDir}\n`, "with the postmaster.pid a later run finds the server by");
  assert.deepEqual(first.swept, { stopped: [], removed: [idle] }, "it is reported neither stopped nor removed, while the gone run's folder with no server is removed");
  const reason = keptReason(first.logged, used);
  assert.match(reason, STILL_RUNNING, "because the server still runs");
  assert.doesNotMatch(reason, UNREAD, "and not because it was unread, since it was read");

  stuck = false;
  const later = sweep();

  assert.deepEqual(later.swept, { stopped: [{ dataDir, pid: SERVER }], removed: [used] }, `the later run stops the server and removes its folder:\n${later.logged.join("\n")}`);
  assert.equal(existsSync(used), false, "and its folder is gone");
  assert.deepEqual(later.logged.filter((line) => line.startsWith("kept ")), [], "which is no longer said to be kept");
});

test("4.22 · a run's start keeps an old scratch folder whose live server's owner is alive when the server's command line is not read on the first try", (t) => {
  const temp = folder(cleanups(t), "leftovers-temp-");
  const used = path.join(temp, "storytree-local-postgres-FFFFFF");
  const dataDir = path.join(used, "db");
  leftServer(dataDir);
  writeFileSync(`${dataDir}.owner.json`, JSON.stringify({ pid: OWNER }));
  const idle = path.join(temp, "storytree-cli-GGGGGG");
  mkdirSync(idle);
  const old = new Date(Date.now() - 4 * DAY);
  for (const at of [used, idle]) utimesSync(at, old, old);
  const fake = windowsHost({ powershell: (at, honest) => (at % 2 === 1 ? "" : honest()) });
  const logged = [];

  const swept = sweepLeftovers({ tmp: temp, log: (message) => logged.push(message), host: fake.host });

  assert.equal(existsSync(used), true, `the folder the live server uses is kept:\n${logged.join("\n")}`);
  assert.deepEqual(swept, { stopped: [], removed: [idle] }, "while the old folder with no server is removed");
  assert.deepEqual(fake.calls, [], "the server whose owner lives gets no taskkill");
  assert.deepEqual(fake.signals, [], "and no signal");
});

test("4.22 · a run's start keeps an old scratch folder whose live server's command line is never read, saying why, and removes it once a later run reads that pid as no Postgres server", (t) => {
  const temp = folder(cleanups(t), "leftovers-temp-");
  const used = path.join(temp, "storytree-local-postgres-HHHHHH");
  leftServer(path.join(used, "db"));
  const idle = path.join(temp, "storytree-cli-IIIIII");
  mkdirSync(idle);
  const old = new Date(Date.now() - 4 * DAY);
  for (const at of [used, idle]) utimesSync(at, old, old);
  let commandLine = "";
  const fake = windowsHost({ powershell: () => commandLine });
  const sweep = () => {
    const logged = [];
    const swept = sweepLeftovers({ tmp: temp, log: (message) => logged.push(message), host: fake.host });
    return { swept, logged };
  };
  const saysKept = (line) => line.includes(used) && /\b(kept|keeping)\b/i.test(line);

  const first = sweep();

  assert.equal(existsSync(used), true, `the folder whose live pid was never read is kept:\n${first.logged.join("\n")}`);
  assert.deepEqual(first.swept, { stopped: [], removed: [idle] }, "it is reported neither stopped nor removed, while the old folder with no server is removed");
  assert.deepEqual(fake.calls, [], "the unread pid gets no taskkill");
  assert.deepEqual(fake.signals, [], "and no signal");
  const kept = first.logged.filter(saysKept);
  assert.equal(kept.length, 1, `one line says the folder was kept:\n${first.logged.join("\n")}`);
  assert.match(kept[0], /command line (could not be|was not) read|could not read .*command line/i, "and that it was because the command line was not read");

  commandLine = '"C:\\postgres\\bin\\postgres.exe" "--forkbackend" "17"';
  const later = sweep();

  assert.equal(existsSync(used), false, `the folder goes once its pid is read as no Postgres server:\n${later.logged.join("\n")}`);
  assert.deepEqual(later.swept, { stopped: [], removed: [used] });
  assert.deepEqual(later.logged.filter(saysKept), [], "and it is no longer said to be kept");
  assert.deepEqual(fake.calls, [], "the pid that is no server gets no taskkill");
  assert.deepEqual(fake.signals, [], "and no signal");
});

test("4.21 · a run's start keeps a gone run's temp folder whose live process's command line is never read, saying why, and a later run that reads it as the server stops it and removes the folder", (t) => {
  const temp = folder(cleanups(t), "leftovers-temp-");
  const used = path.join(temp, `st-unit-${deadPid()}-JjJ111`);
  const dataDir = path.join(used, "db");
  leftServer(dataDir);
  const idle = path.join(temp, `st-unit-${deadPid()}-KkK222`);
  mkdirSync(idle);
  const old = new Date(Date.now() - 4 * DAY);
  utimesSync(used, old, old);
  let unreadable = true;
  const fake = windowsHost({ powershell: (at, honest) => (unreadable ? "" : honest()) });
  const sweep = () => {
    const logged = [];
    const swept = sweepLeftovers({ tmp: temp, log: (message) => logged.push(message), host: fake.host });
    return { swept, logged };
  };
  const saysKept = (line) => line.includes(used) && /\b(kept|keeping)\b/i.test(line);

  const first = sweep();

  assert.equal(existsSync(used), true, `the gone run's folder whose live pid was never read is kept:\n${first.logged.join("\n")}`);
  assert.deepEqual(first.swept, { stopped: [], removed: [idle] }, "it is reported neither stopped nor removed, while the gone run's folder with no server is removed at any age");
  assert.deepEqual(fake.calls, [], "the unread pid gets no taskkill");
  assert.deepEqual(fake.signals, [], "and no signal");
  const kept = first.logged.filter(saysKept);
  assert.equal(kept.length, 1, `one line says the folder was kept:\n${first.logged.join("\n")}`);
  assert.match(kept[0], /command line (could not be|was not) read|could not read .*command line/i, "and that it was because the command line was not read");

  unreadable = false;
  const later = sweep();

  assert.deepEqual(later.swept, { stopped: [{ dataDir, pid: SERVER }], removed: [used] }, `the later run stops the server and removes its folder:\n${later.logged.join("\n")}`);
  assert.deepEqual(fake.calls.map(({ args }) => args), [["/pid", String(SERVER), "/t", "/f"]], "with one taskkill on the server's pid");
  assert.equal(fake.living, false, "the server no longer runs");
  assert.equal(existsSync(used), false, "and its folder is gone");
  assert.deepEqual(later.logged.filter(saysKept), [], "which is no longer said to be kept");
});

test("4.21 · a run's start keeps a gone run's temp folder whose live server's command line is read on none of the stop's three tries, though a read after them would answer", (t) => {
  const temp = folder(cleanups(t), "leftovers-temp-");
  const used = path.join(temp, `st-unit-${deadPid()}-LlL333`);
  leftServer(path.join(used, "db"));
  const fake = windowsHost({ powershell: (at, honest) => (at <= 3 ? "" : honest()) });
  const logged = [];

  const swept = sweepLeftovers({ tmp: temp, log: (message) => logged.push(message), host: fake.host });

  assert.equal(existsSync(used), true, `the folder is not removed while its server still runs:\n${logged.join("\n")}`);
  assert.equal(fake.living, true, "the server is left running");
  assert.deepEqual(swept, { stopped: [], removed: [] }, "and is reported neither stopped nor removed");
  assert.deepEqual(fake.calls, [], "the unread pid gets no taskkill");
  assert.deepEqual(fake.signals, [], "and no signal");
  const kept = logged.filter((line) => line.includes(used) && /\b(kept|keeping)\b/i.test(line));
  assert.equal(kept.length, 1, `one line says the folder was kept:\n${logged.join("\n")}`);
  assert.match(kept[0], /command line (could not be|was not) read|could not read .*command line/i, "and that it was because the command line was not read");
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
