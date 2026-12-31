import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import { waitUntil } from "@storytree/test-waits";

import * as launch from "./launch.mjs";
import { SIGNALED } from "./runner.mjs";
import { board, dispatching, ended, engineArgs, poolWork, records, said, within } from "./fixtures/leaving-box.mjs";
import { SCRIPT } from "./fixtures/leaving-dispatcher.mjs";
import { force, lane } from "./fixtures/leaving-lane.mjs";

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
  await wait(60);
  assert.deepEqual([run.child.exitCode, run.child.signalCode], [null, null], `SIGUSR2 ended the dispatcher with its lane's release unfinished ${run.output()}`);
  await writeFile(join(run.home, "signalled"), "");
  await wait(60);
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
  await wait(60);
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
  await waitUntil(() => gates.length, 3_000, "the lane to recheck");
  await wait(40);
  left = true;
  leave();
  for (const gate of gates) gate.release(0);
  await wait(60);
  assert.deepEqual(ran, []);
  assert.equal(await within(run, 3_000, "the dispatcher did not leave"), 0);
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

test("3.70 · an ending that outlasts the bound is left: the dispatcher exits 0 at the bound, not before, and the lane's record is kept and named", async (t) => {
  const { b, leave, run } = await slowEnding(t, { leaveMs: 80 });
  const from = b.lines.length;
  leave();
  await assert.rejects(within(run, 20, "still within the bound"), /still within the bound/);
  assert.equal(await within(run, 3_000, "the dispatcher did not leave the ending at its bound"), 0);
  assert.deepEqual((await records(b.lanesDir)).map((one) => one.increment), ["increment_slow"]);
  assert.ok(b.lines.slice(from).some((line) => line.includes("increment_slow")), b.lines.join("\n"));
  assert.ok(ended(b.lines), b.lines.join("\n"));
});

test("3.70 · with no bound given, an ending in progress is waited for rather than left at once", async (t) => {
  const stand = await slowEnding(t);
  stand.leave();
  await assert.rejects(within(stand.run, 100, "still finishing"), /still finishing/);
  stand.gates[0].release(0);
  assert.equal(await within(stand.run, 3_000, "the dispatcher did not leave once the ending was done"), 0);
  assert.ok(ended(stand.b.lines), stand.b.lines.join("\n"));
});

for (const [name, drain] of [
  ["pool-stop", async ({ b }) => writeFile(join(b.lanesDir, "pool-stop"), "")],
  ["a restart on new code", async ({ changeCode }) => changeCode()],
]) {
  test(`3.70 · a dispatcher already waiting for its lanes for ${name}, told to leave, stops waiting for a running engine and exits 0`, async (t) => {
    let version = "tree-a", up = false;
    const stand = await dispatching(t, {
      survey: async () => poolWork(["increment_long"]),
      codeVersion: async () => version,
      argsOf: async (pid) => (Number(pid) === 7171 ? engineArgs("increment_long") : ""),
      runLane: async (options) => {
        await options.track?.({ pid: 7171, log: options.log });
        up = true;
        return stand.hold().promise;
      },
    });
    const run = stand.start();
    await waitUntil(() => up, 3_000, "the lane to start");
    await drain({ b: stand.b, changeCode: () => { version = "tree-b"; } });
    await assert.rejects(within(run, 60, "still waiting for its lane"), /still waiting for its lane/);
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
