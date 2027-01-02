import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

const script = fileURLToPath(new URL("../box/planned-restart/storytree-planned-restart", import.meta.url));
const skip = process.platform !== "linux" && "platform:linux: storytree-planned-restart is the Mint box's bash script";

const USER = userInfo().username;
const HOST = "storytree-host.service";
const TIMERS = "session-manager.timer stable-acceptance.timer factory-health.timer storytree-lag-box.timer";
const user = (command) => `--user --machine=${USER}@.host ${command}`;
const START = 1_000_000;
const minute = (minutes) => START + minutes * 60;
const LIMIT = minute(150);
const OURS = /^paused \S+ by planned-restart\n$/;
const MICK = "paused by Mick\n";
const LAG = "lag:box window since 2026-12-27T04:00:00.000Z\n";
const STOPPED = [user(`stop ${TIMERS}`), user(`stop ${HOST}`)];
const STARTED_AGAIN = [user(`--no-block start ${TIMERS}`), user(`--no-block start ${HOST}`)];
const PLAIN = ["sh", "awk", "cat", "tr", "grep", "rm", "touch", "kill"];

const standIns = (dir, lanes) => ({
  runuser: `[ "$1" = -u ] && [ "$2" = "${USER}" ] && [ "$3" = -- ] || exit 97
shift 3; exec "$@"`,
  systemctl: `printf '%s\\n' "$*" >> "${dir}/systemctl.calls"
case "$*" in
  reboot) /bin/cat "${dir}/clock" > "${dir}/rebooted-at" ;;
  *"stop ${HOST}") /bin/touch "${dir}/host-stopped" ;;
esac`,
  ps: `[ "$*" = "-u ${USER} -o pid=,args=" ] || { echo "stand-in ps: unexpected $*" >&2; exit 97; }
while read -r pid; do
  args=$(/usr/bin/tr '\\0' ' ' 2>/dev/null < "/proc/$pid/cmdline")
  [ -z "$args" ] || echo "$pid $args"
done < "${dir}/ps.list"`,
  date: `if [ "$*" = "+%s" ]; then /bin/cat "${dir}/clock"; else exec /bin/date "$@"; fi`,
  sleep: `echo $(( $(/bin/cat "${dir}/clock") + $1 )) > "${dir}/clock"
/bin/cat "${lanes}/pool-stop" > "${dir}/stop.mid-drain" 2>/dev/null
if [ -e "${dir}/ending" ]; then
  looks=$(( $(/bin/cat "${dir}/looks" 2>/dev/null || echo 0) + 1 ))
  echo $looks > "${dir}/looks"
  read -r pid at what < "${dir}/ending"
  if [ $looks = "$at" ]; then
    kill "$pid"
    while [ -n "$(/usr/bin/tr '\\0' ' ' 2>/dev/null < "/proc/$pid/cmdline")" ]; do /bin/sleep 0.01; done
    echo "$what gone" >> "${dir}/systemctl.calls"
  fi
fi
if [ -e "${dir}/host-stopped" ] && [ -e "${dir}/watch.pid.later" ]; then
  /bin/cat "${lanes}/planned-restart.log" > "${dir}/log.before-watcher"
  /bin/mv "${dir}/watch.pid.later" "${lanes}/watch/watch.pid"
fi
/bin/sleep 0.05`,
  sync: ":",
});

async function box(t, { stop = MICK } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "planned-restart-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin"), home = join(dir, "home"), lanes = join(home, "storytree-lanes");
  await mkdir(bin);
  await mkdir(join(lanes, "watch"), { recursive: true });
  if (stop !== null) await writeFile(join(lanes, "pool-stop"), stop);
  await writeFile(join(dir, "clock"), `${START}\n`);
  await writeFile(join(dir, "ps.list"), "");
  for (const tool of PLAIN) await symlink(`/usr/bin/${tool}`, join(bin, tool));
  const stands = standIns(dir, lanes);
  for (const [name, body] of Object.entries(stands)) {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(bin, name), 0o755);
  }
  const env = { PATH: bin, HOME: home, PLANNED_RESTART_HOME: home, PLANNED_RESTART_USER: USER, POLL_SEC: "600" };
  for (const name of Object.keys(stands)) {
    assert.equal(spawnSync("/bin/bash", ["-c", `command -v ${name}`], { env, encoding: "utf8" }).stdout.trim(), join(bin, name),
      `${name} must be the stand-in before the script may run`);
  }
  const read = (path) => readFile(path, "utf8").catch(() => null);
  const text = async (path) => await read(path) ?? "";
  function start(verb, more = {}) {
    const run = spawn("/bin/bash", [script, verb], { env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, killSignal: "SIGKILL" });
    t.after(() => { run.kill("SIGKILL"); });
    let output = "";
    run.stdout.on("data", (data) => { output += data; });
    run.stderr.on("data", (data) => { output += data; });
    return { run, done: once(run, "close").then(([code, signal]) => ({ code, signal, output })) };
  }
  return {
    dir, lanes,
    log: () => text(join(lanes, "planned-restart.log")),
    poolStop: () => read(join(lanes, "pool-stop")),
    marker: () => read(join(lanes, "planned-restart.resume")),
    stopMidDrain: () => text(join(dir, "stop.mid-drain")),
    hostStopped: () => existsSync(join(dir, "host-stopped")),
    logBeforeWatcher: () => text(join(dir, "log.before-watcher")),
    calls: async () => (await text(join(dir, "systemctl.calls"))).split("\n").filter(Boolean),
    clock: async () => Number(await text(join(dir, "clock"))),
    rebootedAt: async () => Number(await text(join(dir, "rebooted-at"))),
    start,
    drain: () => start("drain").done,
    resume: () => start("resume").done,
  };
}

const IDLE = "setTimeout(() => {}, 120_000);\n";

async function standIn(t, dir, args, argv0) {
  const child = spawn(process.execPath, args, { argv0, cwd: dir, detached: true, stdio: "ignore" });
  t.after(() => { child.kill("SIGKILL"); });
  await once(child, "spawn");
  return child;
}

async function standInProcess(t, dir, file, args) {
  const path = join(dir, file);
  await writeFile(path, IDLE);
  return standIn(t, dir, [path, ...args]);
}

async function listed(b, ...processes) {
  await writeFile(join(b.dir, "ps.list"), processes.map((child) => `${child.pid}\n`).join(""));
}

const lagTick = (t, b) => standInProcess(t, b.dir, "lag-box.mjs", ["tick"]);
const fixSession = (t, b) => standInProcess(t, b.dir, "runner.mjs", ["run", "--name", "Fix PR #1, session 2", "--fix", "1:increment_x:fix-1-2"]);

async function endsAtLook(b, child, what, look = 3) {
  await writeFile(join(b.dir, "ending"), `${child.pid} ${look} ${what}\n`);
}

async function watcherStartedLater(t, b) {
  const watcher = await standInProcess(t, b.dir, "watch.mjs", ["run"]);
  await writeFile(join(b.dir, "watch.pid.later"), `${watcher.pid}\n`);
  return watcher;
}

const ended = (child) => child.exitCode !== null || child.signalCode !== null;

async function assertWatcherEnded(b, watcher) {
  await waitUntil(() => ended(watcher), 2_000, `the drain to have ended the stand-in watcher ${watcher.pid}; it logged:\n${await b.log()}`);
  const before = await b.logBeforeWatcher();
  assert.match(before, /stopped storytree-host\.service/, "the watcher appeared only after the host was stopped");
  assert.equal(watcher.signalCode, "SIGTERM", "the watcher was sent TERM");
  assert.match((await b.log()).slice(before.length), new RegExp(`watcher \\(pid ${watcher.pid}\\)[^\n]*\\bTERM\\b`),
    "planned-restart.log names the watcher the drain found and says it was sent TERM");
}

test("41.1 · a watcher started after the drain stopped the service host is ended and logged, and the box reboots before the limit", { skip }, async (t) => {
  const b = await box(t);
  const watcher = await watcherStartedLater(t, b);
  const run = await b.drain();
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(await b.calls(), [user(`stop ${TIMERS}`), user(`stop ${HOST}`), "reboot"], `${await b.log()}${run.output}`);
  assert.ok(await b.rebootedAt() < LIMIT, `rebooted ${(await b.rebootedAt() - START) / 60} min into a 150 min limit`);
  await assertWatcherEnded(b, watcher);
});

test("41.2 · a fix session, which a leftover watch.pid names, and claude -p, claude --print, codex exec and codex e engines, direct or behind node, and a lag window's lag-box.mjs tick are each counted busy and outlive the watcher the drain ends, and the drain skips the reboot at 150 minutes, a tick beside sessions moving its limit no further, and starts the host and timers again", { skip }, async (t) => {
  const b = await box(t);
  for (const file of ["exec", "e"]) await writeFile(join(b.dir, file), IDLE);
  const session = await fixSession(t, b);
  const sessions = [
    session,
    await standIn(t, b.dir, ["-p", IDLE], "claude"),
    await standIn(t, b.dir, ["--print", IDLE], "claude"),
    await standIn(t, b.dir, ["exec"], "codex"),
    await standIn(t, b.dir, ["e"], "codex"),
    await standInProcess(t, b.dir, "claude.js", ["-p"]),
    await standInProcess(t, b.dir, "codex.js", ["exec"]),
    await lagTick(t, b),
  ];
  await listed(b, ...sessions);
  await writeFile(join(b.lanes, "watch", "watch.pid"), `${session.pid}\n`);
  const watcher = await watcherStartedLater(t, b);
  const run = await b.drain();
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(await b.calls(), [...STOPPED, ...STARTED_AGAIN], `${await b.log()}${run.output}`);
  const counted = /not drained after 150 min \(busy: ([^;]*); dispatcher alive: no\); restart skipped/.exec(await b.log());
  assert.deepEqual(counted?.[1].trim().split(" ").map(Number), sessions.map((child) => child.pid), await b.log());
  assert.equal(await b.clock(), LIMIT, "the drain skipped at 150 minutes, neither before nor after");
  assert.deepEqual(sessions.map(ended), sessions.map(() => false), "the drain left every session and the tick running");
  await assertWatcherEnded(b, watcher);
});

for (const { name, look, rebootedAt, moves } of [
  { name: "ends before 150 minutes, and the limit does not move", look: 3, rebootedAt: 40, moves: 0 },
  { name: "ends at minute 200, the drain having moved its limit once for the lag window and said so", look: 20, rebootedAt: 210, moves: 1 },
]) {
  test(`41.2 · a lag window's tick alone holds the reboot, lag-box.mjs run for anything else does not, and the box reboots two looks after a tick that ${name}`, { skip }, async (t) => {
    const b = await box(t);
    const tick = await lagTick(t, b);
    await listed(b, tick, await standInProcess(t, b.dir, "lag-box.mjs", ["status"]));
    await endsAtLook(b, tick, "lag tick", look);
    const run = await b.drain();
    assert.equal(run.code, 0, run.output);
    assert.deepEqual(await b.calls(), [...STOPPED, "lag tick gone", "reboot"], `${await b.log()}${run.output}`);
    assert.equal((await b.rebootedAt() - START) / 60, rebootedAt, "minutes into the drain at the reboot");
    const moved = (await b.log()).split("\n").filter((line) => /\b270 min/.test(line));
    assert.equal(moved.length, moves, await b.log());
    for (const line of moved) assert.match(line, /drain: [^\n]*lag(:box)? window/);
  });
}

test("41.2 · an interactive claude does not hold the reboot, and planned-restart.log names exactly the interactive ones as sessions the reboot ends, not a headless one that ran during the drain or any other process", { skip }, async (t) => {
  const b = await box(t);
  await writeFile(join(b.dir, "chat"), IDLE);
  const interactive = [
    await standIn(t, b.dir, ["chat"], "claude"),
    await standIn(t, b.dir, ["chat"], join(b.dir, "claude")),
  ];
  const headless = await standIn(t, b.dir, ["-p", IDLE], "claude");
  const others = [
    await standIn(t, b.dir, ["chat"], "codex"),
    await standIn(t, b.dir, ["chat"], "not-claude"),
    await standInProcess(t, b.dir, "claude-notes.mjs", ["claude"]),
  ];
  await listed(b, ...interactive, headless, ...others);
  await endsAtLook(b, headless, "claude -p");
  const run = await b.drain();
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(await b.calls(), [...STOPPED, "claude -p gone", "reboot"], `${await b.log()}${run.output}`);
  const named = [...(await b.log()).matchAll(/interactive claude sessions the reboot ends: ([^\n]*)/g)]
    .map((line) => line[1].trim().split(" ").map(Number));
  assert.deepEqual(named, [interactive.map((child) => child.pid)], await b.log());
});

async function drainToReboot(b) {
  const run = await b.drain();
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(await b.calls(), [...STOPPED, "reboot"], `${await b.log()}${run.output}`);
}

test("41.3 · with no pool-stop the drain writes its own and the marker, and both are there when it reboots", { skip }, async (t) => {
  const b = await box(t, { stop: null });
  await drainToReboot(b);
  assert.match(await b.poolStop() ?? "", OURS);
  assert.notEqual(await b.marker(), null);
});

test("41.3 · a lag window's pool-stop is replaced by the drain's own, with the marker, and the log says a lag window's pause was there", { skip }, async (t) => {
  const b = await box(t, { stop: LAG });
  await drainToReboot(b);
  assert.match(await b.poolStop() ?? "", OURS);
  assert.notEqual(await b.marker(), null);
  assert.match(await b.log(), /drain: [^\n]*lag(:box)? window/);
});

test("41.3 · a person's pool-stop stays as it was, with no marker", { skip }, async (t) => {
  const b = await box(t);
  await drainToReboot(b);
  assert.equal(await b.poolStop(), MICK);
  assert.equal(await b.marker(), null);
});

test("41.3 · the drain stops the service host only once the dispatcher has gone", { skip }, async (t) => {
  const b = await box(t);
  const dispatcher = await standInProcess(t, b.dir, "launch.mjs", ["pool"]);
  await writeFile(join(b.lanes, "pool.pid"), `${dispatcher.pid}\n`);
  await endsAtLook(b, dispatcher, "dispatcher");
  const run = await b.drain();
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(await b.calls(), [user(`stop ${TIMERS}`), "dispatcher gone", user(`stop ${HOST}`), "reboot"], `${await b.log()}${run.output}`);
});

for (const { name, stop, marker, left } of [
  { name: "removes the drain's own pool-stop and the marker", stop: "paused 2027-01-03T04:30:00+13:00 by planned-restart\n", marker: true, left: null },
  { name: "leaves a person's pool-stop and removes the marker", stop: MICK, marker: true, left: MICK },
  { name: "leaves a lag window's pool-stop and removes the marker", stop: LAG, marker: true, left: LAG },
  { name: "with no marker leaves even a pool-stop the drain wrote", stop: "paused 2027-01-03T04:30:00+13:00 by planned-restart\n", marker: false },
]) {
  test(`41.4 · resume ${name}`, { skip }, async (t) => {
    const b = await box(t, { stop });
    if (marker) await writeFile(join(b.lanes, "planned-restart.resume"), "");
    const run = await b.resume();
    assert.equal(run.code, 0, run.output);
    assert.equal(await b.poolStop(), marker ? left : stop, await b.log());
    assert.equal(await b.marker(), null);
    assert.deepEqual(await b.calls(), []);
  });
}

async function assertGivenBack(b, { tookOver, midDrain, left }) {
  assert.match(midDrain, tookOver ? OURS : new RegExp(`^${MICK}$`), `pool-stop while the drain waited; it logged:\n${await b.log()}`);
  assert.equal(await b.poolStop(), left, await b.log());
  assert.equal(await b.marker(), null);
}

for (const { name, signal, stop, tick, left } of [
  { name: "on TERM, removes its own pool-stop and marker, a lag tick it took no pause from running or not", signal: "SIGTERM", stop: null, tick: true, left: null },
  { name: "on INT, leaves a person's pool-stop", signal: "SIGINT", stop: MICK, tick: false, left: MICK },
  { name: "on TERM, writes back the line of a lag window still running whose pause it took over", signal: "SIGTERM", stop: LAG, tick: true, left: LAG },
]) {
  test(`41.5 · a drain interrupted ${name}, starts the timers and service host again and does not reboot`, { skip }, async (t) => {
    const b = await box(t, { stop });
    const processes = [await fixSession(t, b), ...tick ? [await lagTick(t, b)] : []];
    await listed(b, ...processes);
    const drain = b.start("drain", { POLL_SEC: "1" });
    await waitUntil(b.hostStopped, 30_000, "the drain to be waiting, the service host stopped");
    const midDrain = await b.poolStop() ?? "";
    drain.run.kill(signal);
    const run = await drain.done;
    assert.equal(run.code, 1, run.output);
    assert.deepEqual(await b.calls(), [...STOPPED, ...STARTED_AGAIN], `${await b.log()}${run.output}`);
    await assertGivenBack(b, { tookOver: stop !== MICK, midDrain, left });
  });
}

for (const { name, tickEnds, limit, left } of [
  { name: "at 270 minutes, not before, writes back the exact line of the lag window whose pause it took over, its tick still running and the only thing busy", tickEnds: false, limit: 270, left: LAG },
  { name: "at 150 minutes, a session still running, removes pool-stop when the tick of the lag window whose pause it took over has gone", tickEnds: true, limit: 150, left: null },
]) {
  test(`41.5 · a drain that skips the restart ${name}, and starts the timers and service host again`, { skip }, async (t) => {
    const b = await box(t, { stop: LAG });
    const tick = await lagTick(t, b);
    await listed(b, ...tickEnds ? [await fixSession(t, b)] : [], tick);
    if (tickEnds) await endsAtLook(b, tick, "lag tick");
    const run = await b.drain();
    assert.equal(run.code, 0, run.output);
    assert.deepEqual(await b.calls(), [...STOPPED, ...tickEnds ? ["lag tick gone"] : [], ...STARTED_AGAIN], `${await b.log()}${run.output}`);
    assert.equal((await b.clock() - START) / 60, limit, `minutes into the drain at the skip; it logged:\n${await b.log()}`);
    assert.match(await b.log(), new RegExp(`not drained after ${limit} min [^\n]*restart skipped`));
    await assertGivenBack(b, { tookOver: true, midDrain: await b.stopMidDrain(), left });
  });
}
