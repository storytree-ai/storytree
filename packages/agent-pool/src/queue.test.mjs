import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { countEngines, holdRunner, processTable, reserveSlot, runningLanes, waitForSlot, WINDOWS_PROCESSES } from "./queue.mjs";
import * as queue from "./queue.mjs";

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "lane-queue-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("3.1 · each running lane's engine counts once: not its wrapper or native child, nor a process that only mentions an engine", async () => {
  const codex = "/home/m/.nvm/versions/node/v24.19.0/lib/node_modules/@openai/codex/vendor/x86_64-unknown-linux-musl/bin/codex";
  const table = [
    "  100     1 bash /home/m/lanes/launch-night.sh run L",
    "  101   100 bash /home/m/lanes/run-lane.sh /home/m/lanes/night-L-a-brief.md log err",
    "  102   101 node /home/m/.nvm/versions/node/v24.19.0/bin/codex exec # Overnight lane: track L, a",
    `  103   102 ${codex} exec # Overnight lane: track L, a`,
    `  104   103 ${codex.replace(/codex$/, "codex-code-mode-host")}`,
    "  200   199 node /home/m/code/storytree03/packages/agent-pool/src/runner.mjs run brief log err",
    "  201   200 /home/m/.local/bin/claude -p # Overnight lane: track B, b --model claude-model",
    "  202   201 /home/m/.local/bin/claude -p child of the same lane",
    "  300   299 codex exec Reply with the single word OK.",
    "  400   399 grep -E codex exec|claude -p",
    "  401   399 bash -c pgrep -fc 'codex exec|claude -p'",
    "  402   399 vim notes about codex exec",
    "  500     1 node /usr/bin/codex resume --last",
  ].join("\n");
  assert.equal(countEngines(table), 3, "Codex lane a, Claude lane b and the bare probe");
  assert.equal(countEngines(""), 0);

  const lines = [];
  let looks = 0, sleeps = 0;
  const counts = [5, 6, 4];
  const running = await waitForSlot({ max: 5, count: async () => counts[looks++], sleep: async (ms) => { assert.equal(ms, 60_000); sleeps++; }, onWait: (n) => lines.push(n) });
  assert.equal(running, 4);
  assert.equal(sleeps, 2);
  assert.deepEqual(lines, [5], "it says it waits once");
  assert.equal(await waitForSlot({ max: 5, count: async () => 0, sleep: () => assert.fail(), onWait: () => assert.fail() }), 0);
});

test("3.1 · a waiting runner reads the cap on every poll, so a raised cap starts it with no lane ending", async () => {
  let cap = 5, sleeps = 0;
  const running = await waitForSlot({ max: async () => cap, count: async () => 5, onWait: () => {},
    sleep: async () => { sleeps++; if (sleeps === 2) cap = 6; if (sleeps > 3) assert.fail("the raised cap was never read"); } });
  assert.equal(running, 5, "five still run: the raised cap, not a lane ending, freed the slot");
  assert.equal(sleeps, 2);
});

test("3.3 · one dispatcher at a time: a live one refuses a second, and a dead one's leftover pid does not block", async (t) => {
  const dir = await folder(t);
  const pidFile = join(dir, "pool.pid");
  const marks = [/launch\.mjs pool( |$)/];
  const processes = { 10: "node --import tsx packages/agent-pool/src/launch.mjs pool", 11: "node /repo/launch.mjs pool", 12: "node /repo/launch.mjs pools", 13: "vim" };
  const argsOf = async (pid) => processes[pid] ?? "";
  for (const [old, held] of [["10", false], ["11", false], ["12", true], ["13", true], ["99", true], ["", true]]) {
    await writeFile(pidFile, old);
    const result = await holdRunner({ pidFile, pid: 20, marks, argsOf });
    assert.equal(result.held, held, `pid file naming ${old || "nothing"}`);
    assert.equal((await readFile(pidFile, "utf8")).trim(), held ? "20" : old);
    if (!held) assert.equal(result.by, old);
  }
  await writeFile(pidFile, "20");
  assert.equal((await holdRunner({ pidFile, pid: 20, marks, argsOf: async () => processes[10] })).held, true, "its own pid is not another runner");
});

test("3.26 · on Windows each lane's engine counts once from the process list, its paths quoted and its brief over many lines", () => {
  const listed = [
    { ProcessId: 100, ParentProcessId: 1, CommandLine: String.raw`"C:\Program Files\nodejs\node.exe" --import tsx packages/agent-pool/src/launch.mjs pool` },
    { ProcessId: 101, ParentProcessId: 100, CommandLine: String.raw`"C:\Users\m\.local\bin\claude.exe" -p "# Pool lane: a` + "\r\n\r\n" + `Your increment: a." --model claude-model` },
    { ProcessId: 102, ParentProcessId: 101, CommandLine: String.raw`"C:\Users\m\.local\bin\claude.exe" -p child of the same lane` },
    { ProcessId: 200, ParentProcessId: 1, CommandLine: String.raw`C:\nvm\node.exe C:\npm\node_modules\@openai\codex\bin\codex.js exec brief` },
    { ProcessId: 300, ParentProcessId: 1, CommandLine: 'powershell.exe -NoProfile -Command "claude -p"' },
    { ProcessId: 4, ParentProcessId: 0, CommandLine: null },
  ];
  const table = processTable(JSON.stringify(listed));
  assert.equal(countEngines(table), 2, "the Claude lane and the Codex lane, each once");
  assert.match(table, /^100 1 .*launch\.mjs pool$/m, "a runner's command line reads on one line, as holdRunner matches it");
  assert.equal(countEngines(processTable(JSON.stringify(listed[1]))), 1, "one process lists as one object, not a list");
  assert.equal(processTable(""), "");
});

test("3.32 · two engine starters racing for the last slot under the cap start one engine between them; a dead starter's reservation holds none", async (t) => {
  const dir = join(await folder(t), "engine-slots");
  let engines = 1;
  const count = async () => { const seen = engines; await new Promise((go) => setTimeout(go, 20)); return seen; };
  const started = [], waits = [];
  const starter = (pid) => reserveSlot({ dir, max: 2, count, pid, alive: () => true, onWait: (running) => waits.push({ pid, running }),
    sleep: async () => {
      started.push("slept"); engines = 2; await winner.release(); engines = 1;
      assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith(".slot")), [], "release frees the winner's slot");
    } })
    .then((slot) => { started.push(pid); return slot; });
  let winner;
  const first = starter(11), second = starter(12);
  winner = await Promise.race([first, second]);
  const loser = await (winner === await first ? second : first);
  assert.equal(started.length, 3, "the second starter took a slot only after waiting");
  assert.equal(started[1], "slept", "one starter waited while the other held the last slot");
  assert.deepEqual(waits.map((one) => one.running), [2], "the waiter counted the engine running and the other's reservation");
  await loser.release();
  assert.deepEqual(await readdir(dir), [], "each released slot, and the lock, are gone");
  await reserveSlot({ dir, max: 2, count: async () => 1, pid: 21, alive: () => true, onWait: () => {}, sleep: async () => {} });
  const freed = await reserveSlot({ dir, max: 2, count: async () => 1, pid: 22, alive: (pid) => pid !== 21, onWait: () => assert.fail("a dead starter's reservation held the slot"), sleep: async () => {} });
  assert.equal(freed.running, 1);
  assert.deepEqual((await readdir(dir)).map((name) => name.split("-")[0]), ["22"], "only the live starter's reservation is left");
});

test("3.8 · the increments whose lanes run on the machine are read from each engine's brief, once a lane, never from a process that only mentions one", () => {
  const table = [
    "  100     1 /home/m/.local/bin/claude -p # Pool lane: increment_7fe8b4e4567b  Your increment: increment_7fe8b4e4567b.  --- Rules for every pool lane",
    "  200     1 node /home/m/.nvm/versions/node/v24.19.0/bin/codex exec # Pool lane: increment_ec24bf955632  Your increment: increment_ec24bf955632. You are a blind reviewer",
    "  201   200 /home/m/codex/vendor/bin/codex exec # Pool lane: increment_ec24bf955632  Your increment: increment_ec24bf955632. You are a blind reviewer",
    "  300     1 /home/m/.local/bin/claude -p # Planning lane: arc_ba22a8a2871c  Your arc: arc_ba22a8a2871c (A title).",
    "  400   399 grep Your increment: increment_dcacc3d41eb8.",
  ].join("\n");
  assert.deepEqual(runningLanes(table), ["increment_7fe8b4e4567b", "increment_ec24bf955632"]);
  assert.deepEqual(runningLanes(""), []);
});

const WINDOWS_LIST = JSON.stringify([
  { ProcessId: 100, ParentProcessId: 1, CommandLine: String.raw`"C:\Users\m\.local\bin\claude.exe" -p "# Pool lane: a` + "\r\n" + `Your increment: a."` },
  { ProcessId: 4, ParentProcessId: 0, CommandLine: null },
]);

test("3.26 · readProcesses reads the one `pid ppid args` table: on Windows through the PowerShell listing, elsewhere through ps, from the platform it is given or else this one", async () => {
  assert.equal(typeof queue.readProcesses, "function", "queue.mjs exports readProcesses({ run, platform })");
  const calls = [];
  const fake = (stdout) => async (...call) => { calls.push(call); return { stdout }; };
  const windows = await queue.readProcesses({ run: fake(WINDOWS_LIST), platform: "win32" });
  assert.deepEqual(calls[0].slice(0, 2), WINDOWS_PROCESSES, "Windows runs the PowerShell listing");
  assert.equal(windows, processTable(WINDOWS_LIST));
  assert.equal(windows, `100 1 "C:\\Users\\m\\.local\\bin\\claude.exe" -p "# Pool lane: a Your increment: a."`);
  assert.ok(calls[0][2].maxBuffer >= 16 * 1024 * 1024, "a process table of a busy box fits the buffer");
  const table = "  100     1 /home/m/.local/bin/claude -p # Pool lane: a\n  101   100 sleep 1\n";
  calls.length = 0;
  assert.equal(await queue.readProcesses({ run: fake(table), platform: "linux" }), table, "elsewhere the ps table comes back as it is");
  assert.deepEqual(calls[0].slice(0, 2), ["ps", ["-eo", "pid=,ppid=,args="]]);
  assert.ok(calls[0][2].maxBuffer >= 16 * 1024 * 1024);
  calls.length = 0;
  await queue.readProcesses({ run: fake(process.platform === "win32" ? WINDOWS_LIST : table) });
  assert.deepEqual(calls[0].slice(0, 2), process.platform === "win32" ? WINDOWS_PROCESSES : ["ps", ["-eo", "pid=,ppid=,args="]], "the platform defaults to this process's");
});

test("3.26 · only queue.mjs reads the process table: no other source file runs ps itself or the Windows listing, so every reader takes the Windows path", async () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const sources = (await readdir(dir)).filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs") && name !== "queue.mjs");
  const reading = [];
  for (const name of sources) {
    const text = await readFile(join(dir, name), "utf8");
    if (/run\(\s*"ps"|"ps",\s*\[|WINDOWS_PROCESSES/.test(text)) reading.push(name);
  }
  assert.deepEqual(reading, [], "these read the process table themselves instead of through readProcesses");
});

test("3.5 · isoStamp is the ISO instant without milliseconds, ending Z, and fileStamp the same instant as YYYYMMDDTHHMMSSZ", () => {
  assert.equal(typeof queue.isoStamp, "function", "queue.mjs exports isoStamp(ms)");
  assert.equal(typeof queue.fileStamp, "function", "queue.mjs exports fileStamp(ms)");
  const ms = Date.parse("2026-12-17T12:34:56.789Z");
  assert.equal(queue.isoStamp(ms), "2026-12-17T12:34:56Z");
  assert.equal(queue.fileStamp(ms), "20261217T123456Z");
  assert.equal(queue.isoStamp(Date.parse("2026-01-02T03:04:05.001Z")), "2026-01-02T03:04:05Z");
  assert.equal(queue.fileStamp(Date.parse("2026-01-02T03:04:05.001Z")), "20260102T030405Z");
});
