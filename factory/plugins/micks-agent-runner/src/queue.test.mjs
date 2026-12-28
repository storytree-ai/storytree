import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { LeaseOutage } from "@storytree/leases";
import { waitUntil } from "@storytree/test-waits";

import { leaseOpener, newKey, ticketsOf, unreachableLeases, unreachableLibrary } from "./fixtures/leases.mjs";
import { composeBrief, countEngines, holdRunner, processTable, reserveSlot, runningLanes } from "./queue.mjs";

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

function starter(leases, key, { pid, max, count, alive = () => true }) {
  const gates = [], waits = [];
  const one = { waits, pid, settled: false, sleeps: () => gates.length + one.woken, woken: 0,
    wake: () => { one.woken += gates.length; for (const go of gates.splice(0)) go(); } };
  one.done = reserveSlot({ leases, key, max, count, pid, alive, reason: `starter ${pid}`, onWait: (running) => waits.push(running),
    sleep: (ms) => { assert.equal(ms, 60_000); return new Promise((go) => gates.push(go)); } })
    .then((slot) => { one.settled = true; one.slot = slot; return slot; });
  return one;
}

const asleep = (one, looks) => waitUntil(() => one.sleeps() >= looks, 10_000, `starter ${one.pid} asleep after ${looks} look(s)`);

test("26.1 · the oldest waiting starter is let in first when room opens; a later one never is while it waits, and each says it waits once", async (t) => {
  const leases = leaseOpener(t), key = newKey();
  let engines = 1;
  const count = async () => engines;
  const oldest = starter(leases, key, { pid: 101, max: 1, count });
  await asleep(oldest, 1);
  const later = starter(leases, key, { pid: 102, max: 1, count });
  await asleep(later, 1);
  engines = 0;
  later.wake();
  await asleep(later, 2);
  assert.equal(later.settled, false, "the later starter looked first at the room that opened and was not let in");
  assert.equal(oldest.settled, false);
  oldest.wake();
  const first = await oldest.done;
  assert.equal(first.running, 0);
  assert.equal(later.settled, false);
  later.wake();
  await asleep(later, 3);
  assert.equal(later.settled, false, "the later starter still waits while the older one holds the only room");
  await first.release();
  later.wake();
  await (await later.done).release();
  assert.deepEqual(oldest.waits, [1]);
  assert.deepEqual(later.waits, [1], "said once though it looked three times");
});

test("26.2 · a dead starter's ticket is dropped: a slot it held is free, and a dead waiter holds no later starter back", async (t) => {
  const leases = leaseOpener(t);
  const heldKey = newKey();
  await reserveSlot({ leases, key: heldKey, max: 1, count: async () => 0, pid: 201, alive: () => true, reason: "held", onWait: () => assert.fail(), sleep: async () => assert.fail() });
  const freed = await reserveSlot({ leases, key: heldKey, max: 1, count: async () => 0, pid: 202, alive: (pid) => pid !== 201, reason: "next",
    onWait: () => assert.fail("a dead starter's slot held the next one"), sleep: async () => assert.fail() });
  assert.deepEqual(await ticketsOf(leases, heldKey), [202]);
  await freed.release();

  const queueKey = newKey();
  const owner = await reserveSlot({ leases, key: queueKey, max: 1, count: async () => 0, pid: 211, alive: () => true, reason: "owner", onWait: () => assert.fail(), sleep: async () => assert.fail() });
  const waiter = starter(leases, queueKey, { pid: 212, max: 1, count: async () => 0 });
  await asleep(waiter, 1);
  const behind = starter(leases, queueKey, { pid: 213, max: 1, count: async () => 0, alive: (pid) => pid !== 212 });
  await asleep(behind, 1);
  await owner.release();
  behind.wake();
  await (await behind.done).release();
  assert.deepEqual(await ticketsOf(leases, queueKey), [], "the dead waiter's ticket is gone too");
});

test("26.3 · two starters racing for room for one more engine start one engine between them, the room taken until its engine is counted", async (t) => {
  const leases = leaseOpener(t), key = newKey();
  let engines = 1, room = 1;
  const count = async () => { const seen = engines; await new Promise((go) => setImmediate(go)); return seen; };
  const max = async () => engines + room;
  const starters = [starter(leases, key, { pid: 301, max, count }), starter(leases, key, { pid: 302, max, count })];
  await waitUntil(() => starters.filter((one) => one.settled).length === 1 && starters.filter((one) => one.waits.length === 1).length === 1, 10_000, "one starter granted, the other waiting");
  const [winner, loser] = starters[0].settled ? starters : [starters[1], starters[0]];
  assert.deepEqual(loser.waits, [2], "the waiter counted the engine running and the other's reservation");
  engines = 2;
  room = 0;
  await winner.slot.release();
  loser.wake();
  await asleep(loser, 2);
  assert.equal(loser.settled, false, "the winner's engine is counted by the process table and the box's room is used up, so none is let in");
  engines = 1;
  room = 1;
  loser.wake();
  await loser.done;
  assert.deepEqual(loser.waits, [2], "said once");
  await loser.slot.release();
  assert.deepEqual(await ticketsOf(leases, key), [], "each released reservation leaves no ticket");
});

test("26.3 · releasing a reservation twice is safe and frees it once", async (t) => {
  const leases = leaseOpener(t), key = newKey();
  const slot = await reserveSlot({ leases, key, max: 1, count: async () => 0, reason: "once", onWait: () => assert.fail(), sleep: async () => assert.fail() });
  await slot.release();
  await slot.release();
  const next = await reserveSlot({ leases, key, max: 1, count: async () => 0, reason: "next", onWait: () => assert.fail(), sleep: async () => assert.fail() });
  assert.equal(next.running, 0);
  await next.release();
});

test("26.4 · a library that cannot be reached, at the opener or at a later look, refuses the slot naming the outage and takes none", async (t) => {
  const reasons = [];
  const refuse = (error) => assert.rejects(error, (thrown) => thrown instanceof LeaseOutage && /library cannot be reached/.test(thrown.message) && reasons.push(thrown.message) > 0);
  await refuse(reserveSlot({ leases: unreachableLibrary, key: newKey(), max: 1, count: async () => 0, reason: "r", onWait: () => assert.fail(), sleep: async () => assert.fail() }));
  await refuse(reserveSlot({ leases: unreachableLeases, key: newKey(), max: 1, count: async () => 0, reason: "r", onWait: () => assert.fail(), sleep: async () => assert.fail() }));

  const real = leaseOpener(t), key = newKey();
  let opened;
  const leases = async () => { opened = await real(); return opened; };
  const holding = await reserveSlot({ leases: real, key, max: 1, count: async () => 0, pid: 401, alive: () => true, reason: "holding", onWait: () => assert.fail(), sleep: async () => assert.fail() });
  let granted = false;
  await refuse(reserveSlot({ leases, key, max: 1, count: async () => 0, pid: 402, alive: () => true, reason: "waiting", onWait: () => {}, sleep: async () => { await opened.close(); } })
    .then((slot) => { granted = true; return slot; }));
  assert.equal(granted, false);
  await holding.release();
  assert.equal(reasons.length, 3);
});

test("26.5 · room that opens frees a waiting starter though no engine ended, whether the box's headroom grows or a hand pin is raised", async (t) => {
  const leases = leaseOpener(t);
  let room = 0, pin = 3;
  const growing = starter(leases, newKey(), { pid: 501, max: async () => Math.min(pin, 2 + room), count: async () => 2 });
  await asleep(growing, 1);
  growing.wake();
  await asleep(growing, 2);
  assert.equal(growing.settled, false);
  room = 1;
  growing.wake();
  const slot = await growing.done;
  assert.equal(slot.running, 2, "two engines still run: the room that opened, not an engine ending, let it in");
  assert.deepEqual(growing.waits, [2]);
  await slot.release();

  room = 5;
  pin = 2;
  const pinned = starter(leases, newKey(), { pid: 502, max: async () => Math.min(pin, 2 + room), count: async () => 2 });
  await asleep(pinned, 1);
  pinned.wake();
  await asleep(pinned, 2);
  assert.equal(pinned.settled, false, "room beyond a hand pin lets none in");
  pin = 3;
  pinned.wake();
  await (await pinned.done).release();
  assert.deepEqual(pinned.waits, [2]);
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

test("22.9 · each running lane counts once on its engine, a claude engine whose last --model is Kimi's configured model counted as kimi", async () => {
  const { engineLanes } = await import("./queue.mjs");
  const codex = "/home/m/.nvm/lib/node_modules/@openai/codex/vendor/bin/codex";
  const table = [
    "  100     1 node /home/m/.nvm/bin/codex exec # Pool lane: increment_a",
    `  101   100 ${codex} exec # Pool lane: increment_a`,
    "  200   199 /home/m/.local/bin/claude -p # Pool lane: increment_b --model claude-opus-5-5 --permission-mode bypassPermissions",
    "  201   200 /home/m/.local/bin/claude -p child of the same lane --model claude-opus-5-5",
    "  300   299 /home/m/.local/bin/claude -p # Pool lane: increment_c --model k3.1-pro --permission-mode bypassPermissions",
    "  301   300 /home/m/.local/bin/claude -p # Pool lane: increment_c --model k3.1-pro --permission-mode bypassPermissions",
    "  400   399 /home/m/.local/bin/claude -p # Pool lane: increment_d --model k3.1-pro --add-dir /w --model claude-opus-5-5",
    "  500   499 /home/m/.local/bin/claude -p # Pool lane: increment_e --model claude-opus-5-5 --add-dir /w --model k3.1-pro",
    "  600   599 /home/m/.local/bin/claude -p # Pool lane: increment_f --model k3.1-pro-2 --permission-mode bypassPermissions",
    "  700   699 /home/m/.local/bin/claude -p # Pool lane: increment_g",
    "  800   799 grep -E codex exec|claude -p --model k3.1-pro",
    "  801   799 vim notes about claude -p --model k3.1-pro",
  ].join("\n");
  assert.deepEqual(engineLanes(table, { kimiModel: "k3.1-pro" }), { codex: 1, claude: 4, kimi: 2 });
  assert.deepEqual(engineLanes(table, { kimiModel: "k3.1-pro-2" }), { codex: 1, claude: 5, kimi: 1 });
  assert.deepEqual(engineLanes(table, { kimiModel: "kimi-k3[1m]" }), { codex: 1, claude: 6, kimi: 0 });
  assert.deepEqual(engineLanes("", { kimiModel: "k3.1-pro" }), { codex: 0, claude: 0, kimi: 0 });
  const lanes = engineLanes(table, { kimiModel: "k3.1-pro" });
  assert.equal(lanes.codex + lanes.claude + lanes.kimi, countEngines(table), "each lane counted on exactly one engine");
});

test("3.5 · a lane's brief drops only the newlines its notes end with, keeping their own lines and spaces, before one blank line and the rules", () => {
  const brief = (notes) => composeBrief({ title: "Pool lane: increment_one", intro: "Your increment: increment_one.", notes, common: "Pool rules.\n" });
  assert.equal(brief("First.\n\nSecond.  \n\n\n"), "# Pool lane: increment_one\n\nYour increment: increment_one.\n\nFirst.\n\nSecond.  \n\nPool rules.\n");
});
