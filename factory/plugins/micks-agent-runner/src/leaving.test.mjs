import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import * as launch from "./launch.mjs";
import { SIGNALED } from "./runner.mjs";
import { board, dispatching, ended, engineArgs, leftRecord, poolWork, records, said, settling, turn, within } from "./fixtures/leaving-box.mjs";
import { SCRIPT } from "./fixtures/leaving-dispatcher.mjs";
import { force, lane } from "./fixtures/leaving-lane.mjs";
import { ROOMY } from "./fixtures/readings.mjs";

const posix = { skip: process.platform === "win32" && "platform:posix: Windows has no SIGUSR2 to send a dispatcher" };

async function dispatcherProcess(t, engineScript) {
  const options = await lane(t);
  await force(options, "claude");
  const { home, lanesDir, cwd, env } = options;
  const engine = join(home, "claude");
  await writeFile(engine, `const fs = require("node:fs"), path = require("node:path");
const here = (name) => path.join(${JSON.stringify(home)}, name);
fs.writeFileSync(here("engine.pid"), String(process.pid));
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "session-leaving" }));
${engineScript(options)}`);
  const commands = { claude: [process.execPath, engine], codex: [process.execPath, engine] };
  const scene = join(home, "scene.json");
  await writeFile(scene, JSON.stringify({ home, lanesDir, cwd, env, commands }));
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), SCRIPT, scene], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output += data; });
  t.after(async () => {
    await writeFile(join(home, "stop"), "").catch(() => {});
    await writeFile(join(home, "go"), "").catch(() => {});
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  const read = (name) => readFile(join(home, name), "utf8").catch(() => "");
  const status = () => readFile(join(lanesDir, "pool.status"), "utf8").then((text) => text.trimEnd().split("\n"), () => []);
  const exit = async () => {
    await waitUntil(() => child.exitCode !== null || child.signalCode !== null, 10_000, "the dispatcher process to exit");
    return { code: child.exitCode, signal: child.signalCode };
  };
  return { child, home, lanesDir, read, status, exit, output: () => output };
}

test("3.70 · a dispatcher process sent SIGUSR2 while it releases the claims of a lane whose engine has exited finishes the release and writes the lane's end line before it exits 0, starting no lane after", posix, async (t) => {
  const run = await dispatcherProcess(t, ({ lanesDir }) => `fs.writeFileSync(${JSON.stringify(join(lanesDir, "pool-increment_one.report.md"))}, "done");`);
  await waitUntil(() => existsSync(join(run.home, "releasing")), 20_000, "the lane's release to begin");
  run.child.kill("SIGUSR2");
  const gone = () => run.child.exitCode !== null || run.child.signalCode !== null;
  await quietFor(gone, 60, "SIGUSR2 ending the dispatcher with its lane's release unfinished");
  await writeFile(join(run.home, "signalled"), "");
  await quietFor(async () => gone() || (await run.status()).some((line) => line.endsWith(" start increment_two")), 60, "the dispatcher ending, or starting a lane, with its release unfinished");
  await writeFile(join(run.home, "go"), "");
  assert.deepEqual(await run.exit(), { code: 0, signal: null }, run.output());
  assert.deepEqual((await run.read("released")).trim().split("\n").sort(), ["capability_one from session-leaving", "increment_one from session-leaving"]);
  const status = await run.status();
  const end = status.findIndex((line) => line.endsWith(" end increment_one exit 0"));
  assert.ok(end >= 0, status.join("\n"));
  assert.ok(ended(status) && end < status.length - 1, status.join("\n"));
  assert.equal(status.some((line) => line.endsWith(" start increment_two")), false, status.join("\n"));
  assert.deepEqual(await records(run.lanesDir), [], "the ended lane leaves no record");
});

test("3.70 · a dispatcher process sent SIGUSR2 while a lane's engine runs exits 0 without waiting for it, leaving the engine running, its record kept and its increment named in pool.status", posix, async (t) => {
  const run = await dispatcherProcess(t, () => `const until = Date.now() + 30000;
(function look() { if (!fs.existsSync(here("stop")) && Date.now() < until) setTimeout(look, 20); })();`);
  await waitUntil(async () => Number(await run.read("engine.pid")) > 0, 20_000, "the engine to start");
  const engine = Number(await run.read("engine.pid"));
  t.after(() => { try { process.kill(engine, "SIGKILL"); } catch {} });
  await waitUntil(async () => (await records(run.lanesDir))[0]?.pid, 2_000, "the lane's record").catch(() => {});
  run.child.kill("SIGUSR2");
  assert.deepEqual(await run.exit(), { code: 0, signal: null }, run.output());
  assert.doesNotThrow(() => process.kill(engine, 0), "the engine runs on");
  const [record, ...others] = await records(run.lanesDir);
  assert.equal(others.length, 0);
  assert.equal(record?.increment, "increment_one");
  assert.equal(record.pid, engine);
  const status = await run.status();
  assert.ok(ended(status), status.join("\n"));
  const started = status.findIndex((line) => line.endsWith(" start increment_one"));
  assert.ok(status.slice(started + 1).some((line) => line.includes("increment_one")), `the lane it leaves is named: ${status.join("\n")}`);
  assert.equal(status.some((line) => / end increment_one exit /.test(line)), false, status.join("\n"));
});

test("3.70 · LEAVE is SIGUSR2, and a dispatcher given no signal of its own leaves on the process's, listening only while it runs", async (t) => {
  const before = process.listeners("SIGUSR2");
  const { b, start } = await dispatching(t, { leaving: undefined });
  const run = start();
  await waitUntil(() => b.events.includes("sleep"), 3_000, "the dispatcher to pause");
  const added = process.listeners("SIGUSR2").filter((listener) => !before.includes(listener));
  assert.equal(added.length, 1);
  added[0]("SIGUSR2");
  assert.equal(await within(run, 3_000, "the dispatcher did not leave on SIGUSR2"), 0);
  assert.deepEqual(process.listeners("SIGUSR2"), before);
  assert.ok(ended(b.lines), b.lines.join("\n"));
  assert.equal(launch.LEAVE, "SIGUSR2");
});

test("3.70 · a dispatcher told to leave while it pauses wakes at once and exits 0, surveying no more", async (t) => {
  let surveys = 0, paused = false;
  const { b, leave, start, hold } = await dispatching(t, {
    survey: async () => { surveys += 1; return poolWork([]); },
    sleep: async (ms, { signal } = {}) => {
      paused = true;
      const pause = hold();
      signal?.addEventListener("abort", () => pause.release(0));
      await pause.promise;
    },
  });
  const run = start();
  await waitUntil(() => paused, 3_000, "the dispatcher to pause");
  leave();
  assert.equal(await within(run, 3_000, "the pause did not end when the dispatcher was told to leave"), 0);
  assert.equal(surveys, 1);
  assert.ok(ended(b.lines), b.lines.join("\n"));
});

test("3.70 · a lane waiting for a slot when the dispatcher is told to leave is never started, even once a slot frees", async (t) => {
  let prepared = 0, full = true;
  const ran = [];
  const stand = await dispatching(t, {
    survey: async () => poolWork(["increment_one", "increment_two"]),
    count: async () => (prepared && full && !stand.state.finishing ? 5 : 0),
    prepare: async () => { prepared += 1; },
    argsOf: async (pid) => (Number(pid) === 5151 ? engineArgs("increment_one") : ""),
    runLane: async (options) => {
      ran.push(options.increment);
      await options.track?.({ pid: 5151, log: options.log });
      return stand.hold().promise;
    },
  });
  const run = stand.start();
  await waitUntil(() => ran.length && stand.b.lines.some((line) => /waiting for room /.test(line)), 3_000, "the second lane to wait for room");
  const [first] = ran;
  const waiting = first === "increment_one" ? "increment_two" : "increment_one";
  stand.leave();
  assert.equal(await within(run, 3_000, "the dispatcher did not leave"), 0);
  full = false;
  await quietFor(() => ran.length > 1, 60, "the waiting lane starting once a slot freed");
  assert.deepEqual(ran, [first]);
  assert.equal(stand.b.lines.some((line) => line.endsWith(` start ${waiting}`)), false, stand.b.lines.join("\n"));
});

test("3.70 · a lane still rechecking the library when the dispatcher is told to leave is not started", async (t) => {
  let prepared = false, left = false;
  const gates = [], ran = [];
  const { b, leave, start, hold } = await dispatching(t, {
    prepare: async () => { prepared = true; },
    survey: async () => {
      if (prepared && !left) { const gate = hold(); gates.push(gate); await gate.promise; }
      return poolWork(["increment_recheck"]);
    },
    runLane: async (options) => { ran.push(options.increment); return 0; },
  });
  const run = start();
  await waitUntil(() => gates.length === 2, 3_000, "the lane to recheck and the dispatcher to survey again");
  left = true;
  leave();
  for (const gate of gates) gate.release(0);
  assert.equal(await within(run, 3_000, "the dispatcher did not leave"), 0);
  assert.deepEqual(ran, []);
  assert.ok(ended(b.lines), b.lines.join("\n"));
});

async function slowEnding(t, extra = {}) {
  const gates = [];
  const stand = await dispatching(t, {
    survey: async () => poolWork(["increment_slow"]),
    runLane: async (options) => {
      await options.track?.({ pid: 6161, log: options.log });
      await options.track?.({ pid: undefined });
      const ending = stand.hold();
      gates.push(ending);
      return ending.promise;
    },
    ...extra,
  });
  const run = stand.start();
  await waitUntil(() => gates.length, 3_000, "the lane's ending to begin");
  return { ...stand, run, gates };
}

test("3.70 · an ending that outlasts the bound is left: the dispatcher waits while the bound holds, exits 0 once it passes, and the lane's record is kept and named", async (t) => {
  const { b, bounds, leave, run } = await slowEnding(t, { leaveMs: 80 });
  const returned = settling(run);
  const from = b.lines.length;
  leave();
  await waitUntil(() => bounds.length, 3_000, "the dispatcher to wait for its bound");
  await turn();
  assert.equal(returned(), false, "it left before its bound passed");
  bounds[0].release();
  assert.equal(await within(run, 3_000, "the dispatcher did not leave the ending at its bound"), 0);
  assert.deepEqual((await records(b.lanesDir)).map((one) => one.increment), ["increment_slow"]);
  assert.ok(b.lines.slice(from).some((line) => line.includes("increment_slow")), b.lines.join("\n"));
  assert.ok(ended(b.lines), b.lines.join("\n"));
});

test("3.70 · with no bound given it is 3 minutes, and an ending that finishes inside it is waited for", async (t) => {
  const stand = await slowEnding(t);
  const returned = settling(stand.run);
  stand.leave();
  await waitUntil(() => stand.bounds.length, 3_000, "the dispatcher to wait for 3 minutes");
  await turn();
  assert.deepEqual(stand.bounds.map((one) => one.ms), [180_000]);
  assert.equal(returned(), false, "it left before its ending finished");
  stand.gates[0].release(0);
  assert.equal(await within(stand.run, 3_000, "the dispatcher did not leave once the ending was done"), 0);
  assert.ok(ended(stand.b.lines), stand.b.lines.join("\n"));
});

for (const [name, drain] of [
  ["pool-stop", ({ b }) => writeFileSync(join(b.lanesDir, "pool-stop"), "")],
  ["a restart on new code", ({ changeCode }) => changeCode()],
]) {
  test(`3.70 · a dispatcher already waiting for its lanes for ${name}, told to leave, stops waiting for a running engine and exits 0`, async (t) => {
    let version = "tree-a", up = false, draining = false, looks = 0;
    const stand = await dispatching(t, {
      survey: async () => poolWork(["increment_long"]),
      codeVersion: async () => { if (draining) looks += 1; return version; },
      argsOf: async (pid) => (Number(pid) === 7171 ? engineArgs("increment_long") : ""),
      runLane: async (options) => {
        await options.track?.({ pid: 7171, log: options.log });
        up = true;
        return stand.hold().promise;
      },
    });
    const run = stand.start();
    await waitUntil(() => up, 3_000, "the lane to start");
    const returned = settling(run);
    drain({ b: stand.b, changeCode: () => { version = "tree-b"; } });
    draining = true;
    await waitUntil(() => looks, 3_000, "the dispatcher to see why it is ending");
    await turn();
    assert.equal(returned(), false, "it did not wait for its lane");
    stand.leave();
    assert.equal(await within(run, 3_000, "the dispatcher went on waiting for a running engine"), 0);
    assert.ok(ended(stand.b.lines), stand.b.lines.join("\n"));
  });
}

test("3.70 · a lane the runner stops because the dispatcher is leaving has its claims released, with no failure or residue, and is said requeued; a signal with no leaving releases nothing (1.28)", async (t) => {
  const claims = [["increment", "increment_live", "session-live"], ["capability", "capability_live", "session-live"]];
  const lanes = async (stopped) => {
    const library = board(claims);
    let up = false;
    const stand = await dispatching(t, {
      survey: async () => poolWork(["increment_live"]), storytreeFor: library.storytreeFor, exited: library.exited,
      runLane: async (options) => {
        await writeFile(options.log, said("session-live"));
        await options.track?.({ pid: 8282, log: options.log });
        up = true;
        await stopped(stand);
        await options.track?.({ pid: undefined });
        return SIGNALED;
      },
    });
    const run = stand.start();
    await waitUntil(() => up, 3_000, "the lane to start");
    return { ...stand, library, run };
  };

  const signaled = await lanes(async ({ b }) => writeFile(join(b.lanesDir, "pool-stop"), ""));
  assert.equal(await within(signaled.run, 3_000, "the dispatcher did not stop"), 0);
  assert.deepEqual(signaled.library.released(), []);

  const left = await lanes(({ leaving }) => new Promise((done) => (leaving.aborted ? done() : leaving.addEventListener("abort", done))));
  left.leave();
  assert.equal(await within(left.run, 3_000, "the dispatcher did not leave"), 0);
  assert.deepEqual(left.library.released(), ["capability_live from session-live", "increment_live from session-live"]);
  assert.deepEqual(left.library.releases().map((call) => call.as), ["pool", "pool"]);
  assert.equal(left.library.calls.some(({ args }) => args[0] === "arc"), false, "no residue");
  assert.deepEqual(await records(left.b.lanesDir), []);
  const requeued = left.b.lines.findIndex((line) => /requeued.*increment_live|increment_live.*requeued/.test(line));
  assert.ok(requeued >= 0 && requeued < left.b.lines.length - 1 && ended(left.b.lines), left.b.lines.join("\n"));
});

test("3.70 · a lane whose claims are held before its engine ever starts has them released when the dispatcher leaves", async (t) => {
  const library = board([["increment", "increment_early", "session-early"]]);
  let claimed = false;
  const stand = await dispatching(t, {
    survey: async () => poolWork(["increment_early"]), storytreeFor: library.storytreeFor, exited: library.exited,
    runLane: async (options) => {
      await options.track?.({ session: "session-early" });
      claimed = true;
      await new Promise((done) => (stand.leaving.aborted ? done() : stand.leaving.addEventListener("abort", done)));
      return SIGNALED;
    },
  });
  const run = stand.start();
  await waitUntil(() => claimed, 3_000, "the lane to take its claims");
  stand.leave();
  assert.equal(await within(run, 3_000, "the dispatcher did not leave"), 0);
  assert.deepEqual(library.released(), ["increment_early from session-early"]);
  assert.deepEqual(await records(stand.b.lanesDir), []);
});

for (const code of [75, 78, 79]) {
  test(`3.70 · a lane whose runLane returns ${code} while the dispatcher is leaving has its session's claims released and its record removed`, async (t) => {
    const library = board([["increment", "increment_code", "session-code"], ["capability", "capability_code", "session-code"]]);
    let up = false;
    const stand = await dispatching(t, {
      survey: async () => poolWork(["increment_code"]), storytreeFor: library.storytreeFor, exited: library.exited,
      runLane: async (options) => {
        await writeFile(options.log, said("session-code"));
        await options.track?.({ pid: 8383, log: options.log });
        up = true;
        await new Promise((done) => (stand.leaving.aborted ? done() : stand.leaving.addEventListener("abort", done)));
        await options.track?.({ pid: undefined });
        return code;
      },
    });
    const run = stand.start();
    await waitUntil(() => up, 3_000, "the lane to start");
    await waitUntil(async () => (await records(stand.b.lanesDir)).length === 1, 3_000, "the lane's record");
    assert.deepEqual(library.released(), []);
    stand.leave();
    assert.equal(await within(run, 3_000, "the dispatcher did not leave"), 0);
    assert.deepEqual(library.released(), ["capability_code from session-code", "increment_code from session-code"]);
    assert.deepEqual(await records(stand.b.lanesDir), []);
  });
}

const FULL_POOL_AWAITS = [
  ["the pool policy's compiling", ({ stubs, leave }) => { stubs.policy = async () => { leave(); }; }],
  ["the ending of a lane left behind", ({ stubs, leave }) => {
    stubs.left = { increment: "increment_gone", project: "storytree", cwd: "/work/left", session: "session-gone" };
    stubs.storytreeFor = () => async () => { leave(); return ""; };
    stubs.exited = async () => {};
  }],
  ["the count of running engines", ({ stubs, leave }) => { stubs.count = async () => { leave(); return 5; }; }],
  ["the box's pace reading", ({ stubs, leave }) => {
    stubs.count = async () => 0;
    stubs.pace = async () => { leave(); return { hold: "pause", windows: ["load"], reason: "the box is busy" }; };
  }],
  ["whether the cloud wants one", ({ cloud, leave }) => { cloud.wants = async () => { leave(); return true; }; }],
  ["the pass's survey", ({ stubs, leave }) => { stubs.survey = async () => { leave(); return poolWork(["increment_cloud"]); }; }],
  ["the reading of the cloud lanes", ({ cloud, leave }) => { cloud.live = async () => { leave(); return []; }; }],
  ["the listing of running lanes", ({ stubs, leave }) => { stubs.lanes = async () => { leave(); return []; }; }],
  ["the reading of the box's room", ({ stubs, leave }) => { stubs.reading = async () => { leave(); return ROOMY; }; }],
  ["the reading of the test line", ({ stubs, leave }) => { stubs.testLine = async () => { leave(); return undefined; }; }],
  ["the collecting of cloud reports", ({ cloud, leave }) => { cloud.collect = async () => { leave(); }; }],
  ["the overflow's own survey, the pass's having failed", ({ stubs, leave }) => {
    let surveys = 0;
    stubs.survey = async () => {
      if (++surveys === 1) throw new Error("the library dropped the connection");
      leave();
      return poolWork(["increment_cloud"]);
    };
  }],
];

async function fullPool(t, arrange, during) {
  let fired = 0, stand;
  const stubs = { count: async () => 5, survey: async () => poolWork(["increment_cloud"]) };
  const cloud = { wants: async () => true, watching: async () => [], live: async () => [], overflow: async () => { fired += 1; stand.leave(); } };
  arrange({ stubs, cloud, leave: () => { if (during) stand.leave(); } });
  const { left, ...box } = stubs;
  stand = await dispatching(t, { ...box, cloud });
  if (left) await leftRecord(stand.b.lanesDir, left);
  assert.equal(await within(stand.start(), 3_000, "the dispatcher did not leave"), 0);
  return fired;
}

for (const [when, arrange] of FULL_POOL_AWAITS) {
  test(`3.70 · a dispatcher told to leave during ${when} in a full pool's pass fires no cloud lane`, async (t) => {
    assert.equal(await fullPool(t, arrange, false), 1, "that pass reaches the cloud overflow");
    assert.equal(await fullPool(t, arrange, true), 0);
  });
}

test("3.70 · a dispatcher told to leave while the process listing fails takes its lane's engine as running: it exits without waiting, keeping the record", async (t) => {
  let up = false;
  const stand = await dispatching(t, {
    survey: async () => poolWork(["increment_unlisted"]),
    argsOf: async (pid, options) => {
      if (Number(pid) === 7272 && options?.strict) throw new Error("the process listing failed");
      return "";
    },
    runLane: async (options) => {
      await options.track?.({ pid: 7272, log: options.log });
      up = true;
      return stand.hold().promise;
    },
  });
  const run = stand.start();
  await waitUntil(() => up, 3_000, "the lane to start");
  const from = stand.b.lines.length;
  stand.leave();
  assert.equal(await within(run, 3_000, "the dispatcher waited for an engine it could not list"), 0);
  assert.deepEqual((await records(stand.b.lanesDir)).map((one) => [one.increment, one.pid]), [["increment_unlisted", 7272]]);
  assert.ok(stand.b.lines.slice(from).some((line) => line.includes("increment_unlisted")), stand.b.lines.join("\n"));
  assert.ok(ended(stand.b.lines), stand.b.lines.join("\n"));
});

test("3.71 · argsOf asked strictly rejects when the process listing failed; otherwise it answers a pid's command line, or nothing for one not listed or gone", async () => {
  const failed = async () => { throw new Error("powershell.exe failed"); };
  const listed = async () => "123 1 claude -p Your increment\n4567 1 node server.js";
  await assert.rejects(Promise.resolve(launch.argsOf(123, { strict: true, platform: "win32", processes: failed })), /powershell\.exe failed/);
  assert.equal(await launch.argsOf(123, { platform: "win32", processes: failed }), "");
  assert.equal(await launch.argsOf(123, { strict: true, platform: "win32", processes: listed }), "claude -p Your increment");
  assert.equal(await launch.argsOf(999, { strict: true, platform: "win32", processes: listed }), "");
  assert.equal(await launch.argsOf(999_999_999, { strict: true, platform: "linux" }), "");
});

test("3.71 · on macOS, which has no /proc, argsOf reads ps's padded listing: a live pid's command line, nothing for one not listed, and strictly a rejection when the listing failed", async () => {
  const failed = async () => { throw new Error("ps failed"); };
  const listed = async () => "    1     0 /sbin/launchd\n  123     1 claude -p Your increment\n45678   123 node server.js\n";
  assert.equal(await launch.argsOf(123, { strict: true, platform: "darwin", processes: listed }), "claude -p Your increment");
  assert.equal(await launch.argsOf(45678, { strict: true, platform: "darwin", processes: listed }), "node server.js");
  assert.equal(await launch.argsOf(12, { strict: true, platform: "darwin", processes: listed }), "");
  await assert.rejects(Promise.resolve(launch.argsOf(123, { strict: true, platform: "darwin", processes: failed })), /ps failed/);
  assert.equal(await launch.argsOf(123, { platform: "darwin", processes: failed }), "");
});

test("3.71 · only the lane checks ask strictly: `stop` and a starting dispatcher still read a failed listing as no dispatcher", async (t) => {
  const out = [];
  const stand = await dispatching(t, { argsOf: async (_pid, options) => { if (options?.strict) throw new Error("the process listing failed"); return ""; } });
  await writeFile(join(stand.b.lanesDir, "pool.pid"), "99\n");
  assert.equal(await launch.main(["stop"], { ...stand.b, out: (line) => out.push(line) }), 0);
  assert.deepEqual(out, ["no dispatcher is running"]);
  const run = stand.start();
  await waitUntil(() => stand.b.events.includes("sleep"), 3_000, "the dispatcher to start and pause");
  stand.leave();
  assert.equal(await within(run, 3_000, "the dispatcher did not leave"), 0);
});

test("3.70 · the real launch.mjs run as `pool`, holding a handle open as a left lane's engine does, exits 0 by itself on SIGUSR2", posix, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-entry-"));
  t.after(() => removeTemp(home));
  const lanes = join(home, "lanes"), checkout = join(home, "checkout"), config = join(home, "agent-pool.json");
  await mkdir(lanes);
  await mkdir(checkout);
  await writeFile(config, JSON.stringify({ checkout, lanes }));
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(STORYTREE_|PG|INVOCATION_ID$|NODE_TEST_CONTEXT$)/.test(name)));
  const env = { ...inherited, HOME: home, USERPROFILE: home, STORYTREE_HOME: join(home, ".storytree"), AGENT_POOL_CONFIG: config };
  const hold = `data:text/javascript,${encodeURIComponent("setInterval(() => {}, 1000);")}`;
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "--import", hold, fileURLToPath(new URL("./launch.mjs", import.meta.url)), "pool"], { cwd: checkout, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output += data; });
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  t.after(() => { if (!gone()) child.kill("SIGKILL"); });
  const status = () => readFile(join(lanes, "pool.status"), "utf8").catch(() => "");
  await waitUntil(async () => gone() || /the library cannot be reached/.test(await status()), 30_000, "the dispatcher to start and pause with no library");
  assert.equal(gone(), false, output);
  child.kill("SIGUSR2");
  await waitUntil(gone, 10_000, "the dispatcher process to exit by itself");
  assert.deepEqual({ code: child.exitCode, signal: child.signalCode }, { code: 0, signal: null }, output);
  assert.match(await status(), / dispatcher ended\n$/);
});

test("3.70 · a stop during a free pool's survey that finds only an arc to plan saves no arc as planned and says no planning line", async (t) => {
  const arcs = [{ id: "arc_plan", state: "active", title: "Plan me", created: "2026-10-01T00:00:00Z", openQuestions: 0 }];
  const freePool = async (during) => {
    let planning = false;
    const stand = await dispatching(t, {
      survey: async () => { if (during) stand.leave(); return { ...poolWork([]), arcs }; },
      runLane: async () => { planning = true; stand.leave(); return 0; },
    });
    assert.equal(await within(stand.start(), 3_000, "the dispatcher did not leave"), 0);
    const saved = await readFile(join(stand.b.lanesDir, "pool-planned.json"), "utf8").catch(() => "");
    return { planning, saved, said: stand.b.lines.filter((line) => line.includes("planning arc_plan")) };
  };
  const going = await freePool(false);
  assert.ok(going.planning && going.saved.includes("arc_plan") && going.said.length === 1, "with no stop, that survey plans the arc");
  assert.deepEqual(await freePool(true), { planning: false, saved: "", said: [] });
});
