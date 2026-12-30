import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { endUnitTemp, stopServersUnder, sweepLeftovers } from "./test-leftovers.mjs";

const DAY = 24 * 60 * 60 * 1000;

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

function deadPid() {
  return 2 ** 31 - 1;
}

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
  endUnitTemp(temp, { log: (message) => logged.push(message), host: fake.host });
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
