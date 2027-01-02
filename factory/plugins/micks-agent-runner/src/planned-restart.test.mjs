import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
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
const LIMIT = START + 150 * 60;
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
  pgrep: `for pattern in "$@"; do :; done
found=1
while read -r pid; do
  if /usr/bin/tr '\\0' ' ' 2>/dev/null < "/proc/$pid/cmdline" | /bin/grep -Eq -- "$pattern"; then echo "$pid"; found=0; fi
done < "${dir}/pgrep.list"
exit $found`,
  date: `if [ "$*" = "+%s" ]; then /bin/cat "${dir}/clock"; else exec /bin/date "$@"; fi`,
  sleep: `echo $(( $(/bin/cat "${dir}/clock") + $1 )) > "${dir}/clock"
if [ -e "${dir}/host-stopped" ] && [ -e "${dir}/watch.pid.later" ]; then
  /bin/cat "${lanes}/planned-restart.log" > "${dir}/log.before-watcher"
  /bin/cat "${dir}/watch.pid.later" >> "${dir}/pgrep.list"
  /bin/mv "${dir}/watch.pid.later" "${lanes}/watch/watch.pid"
fi
/bin/sleep 0.05`,
  sync: ":",
});

async function box(t) {
  const dir = await mkdtemp(join(tmpdir(), "planned-restart-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin"), home = join(dir, "home"), lanes = join(home, "storytree-lanes");
  await mkdir(bin);
  await mkdir(join(lanes, "watch"), { recursive: true });
  await writeFile(join(lanes, "pool-stop"), "paused by Mick\n");
  await writeFile(join(dir, "clock"), `${START}\n`);
  await writeFile(join(dir, "ps.list"), "");
  await writeFile(join(dir, "pgrep.list"), "");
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
  const text = (path) => readFile(path, "utf8").catch(() => "");
  return {
    dir, lanes,
    log: () => text(join(lanes, "planned-restart.log")),
    logBeforeWatcher: () => text(join(dir, "log.before-watcher")),
    calls: async () => (await text(join(dir, "systemctl.calls"))).split("\n").filter(Boolean),
    clock: async () => Number(await text(join(dir, "clock"))),
    rebootedAt: async () => Number(await text(join(dir, "rebooted-at"))),
    async drain() {
      const run = spawn("/bin/bash", [script, "drain"], { env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, killSignal: "SIGKILL" });
      let output = "";
      run.stdout.on("data", (data) => { output += data; });
      run.stderr.on("data", (data) => { output += data; });
      const [code, signal] = await once(run, "close");
      return { code, signal, output };
    },
  };
}

async function standInProcess(t, dir, file, args) {
  const path = join(dir, file);
  await writeFile(path, "setTimeout(() => {}, 120_000);\n");
  const child = spawn(process.execPath, [path, ...args], { detached: true, stdio: "ignore" });
  t.after(() => { child.kill("SIGKILL"); });
  await once(child, "spawn");
  return child;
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
  assert.match((await b.log()).slice(before.length), /watcher/, "planned-restart.log says what the drain did to the watcher it found");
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

test("41.2 · a running fix session, even one a leftover watch.pid names, outlives the watcher the drain ends, and the drain skips the reboot at its limit and starts the host and timers again", { skip }, async (t) => {
  const b = await box(t);
  const session = await standInProcess(t, b.dir, "runner.mjs", ["run", "--name", "Fix PR #1, session 2", "--fix", "1:increment_x:fix-1-2"]);
  await writeFile(join(b.dir, "ps.list"), `${session.pid}\n`);
  await writeFile(join(b.lanes, "watch", "watch.pid"), `${session.pid}\n`);
  const watcher = await watcherStartedLater(t, b);
  const run = await b.drain();
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(await b.calls(), [user(`stop ${TIMERS}`), user(`stop ${HOST}`), user(`--no-block start ${TIMERS}`), user(`--no-block start ${HOST}`)],
    `${await b.log()}${run.output}`);
  assert.match(await b.log(), new RegExp(`not drained after 150 min \\(busy: ${session.pid}\\b[^)]*\\); restart skipped`));
  assert.ok(await b.clock() >= LIMIT, "the drain waited out its whole limit for the session");
  assert.equal(ended(session), false, "the drain left the fix session running");
  assert.match(await readFile(`/proc/${session.pid}/cmdline`, "utf8"), /runner\.mjs/, "and it is still a live process");
  await assertWatcherEnded(b, watcher);
});
