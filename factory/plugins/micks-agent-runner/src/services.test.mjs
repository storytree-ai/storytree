import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { alive, keepRunning, laneEnv, outsideHost, poolService, stoppedOn75 } from "./services.mjs";

const WRAPPER = resolve(fileURLToPath(new URL("../box/gh", import.meta.url)));
const GITHUB_APP = fileURLToPath(new URL("./github-app.mjs", import.meta.url));

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "pool-services-"));
  t.after(() => removeTemp(path));
  return path;
}

function processes() {
  const live = new Set();
  let next = 100;
  return { live, start: () => { live.add(++next); return next; }, end: (pid) => live.delete(pid), isAlive: (pid) => live.has(pid) };
}

test("3.33 · the dispatcher's and watcher's service adopts the one already running, starts one when none runs and again after it ends, holds it while held says why, and on its stop leaves the one running", async () => {
  const stopping = new AbortController();
  const box = processes();
  const lines = [];
  let pidFile = 7, why = "pool-stop is there", turns = 0;
  box.live.add(7);
  const left = [];
  const sleep = async () => {
    turns += 1;
    if (turns === 1) box.end(7);
    if (turns === 3) why = undefined;
    if (turns === 5) box.end(101);
    if (turns === 8) stopping.abort();
  };
  await keepRunning({
    name: "dispatcher", stopping: stopping.signal, log: (line) => lines.push(line), sleep, isAlive: box.isAlive,
    running: async () => { const pid = pidFile; pidFile = undefined; return pid; },
    held: async () => why, start: async () => box.start(), leave: async (pid) => { left.push(pid); box.end(pid); },
  });
  assert.deepEqual(lines, [
    "the dispatcher is already running (pid 7): keeping it",
    "the dispatcher (pid 7) ended: starting it again in 60 s",
    "the dispatcher is left stopped: pool-stop is there",
    "started the dispatcher (pid 101)",
    "the dispatcher (pid 101) ended: starting it again in 60 s",
    "started the dispatcher (pid 102)",
    "stopped the dispatcher (pid 102)",
  ]);
  assert.deepEqual(left, [102], "only the running one is left on the stop");
});

test("3.33 · under systemd on Linux the service starts its process in a scope of its own, outside the host's unit; elsewhere as it is", () => {
  const node = ["/usr/bin/node", ["launch.mjs", "pool"]];
  assert.deepEqual(outsideHost(node, { env: { INVOCATION_ID: "abc" }, platform: "linux" }),
    ["systemd-run", ["--user", "--scope", "--quiet", "--collect", "/usr/bin/node", "launch.mjs", "pool"]]);
  assert.deepEqual(outsideHost(node, { env: {}, platform: "linux" }), node);
  assert.deepEqual(outsideHost(node, { env: { INVOCATION_ID: "abc" }, platform: "win32" }), node);
});

const FAKE_SYSTEMD_RUN = `#!/bin/sh
printf '%s\\n' "$@" >> "$(dirname "$0")/asked"
shift 4
exec "$@"
`;

const REPORTING_UNIT = `
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[3] + "/saw", JSON.stringify({ unit: process.env.INVOCATION_ID ?? null }));
setInterval(() => {}, 1000);
`;

test("3.33 · the service starts its process in a scope of its own when the environment it was given, or its own where it was given none, says it runs under systemd, and directly when the given one does not, though its own does", { skip: process.platform !== "linux" && "platform:linux: only Linux starts a scope, and the stand-in systemd-run is a shell script" }, async (t) => {
  const { PATH, INVOCATION_ID } = process.env;
  const node = process.execPath;
  const own = (unit) => { if (unit === undefined) delete process.env.INVOCATION_ID; else process.env.INVOCATION_ID = unit; };
  t.after(() => { process.execPath = node; process.env.PATH = PATH; own(INVOCATION_ID); });

  async function started(ownUnit, given) {
    const dir = await folder(t);
    await writeFile(join(dir, "systemd-run"), FAKE_SYSTEMD_RUN, { mode: 0o755 });
    const script = join(dir, "watch.mjs");
    await writeFile(script, REPORTING_UNIT);
    process.env.PATH = [dir, PATH].join(delimiter);
    process.execPath = join(dir, "node");
    own(ownUnit);
    const stopping = new AbortController();
    const service = poolService("watcher", { lanesDir: dir, checkout: dir, command: [node, [script, "run", dir]], pollMs: 60_000, ...(given && { env: { ...process.env, INVOCATION_ID: given.unit } }) });
    const running = service.start({ stopping: stopping.signal, log: () => {} });
    try {
      const saw = await waitUntil(() => readFile(join(dir, "saw"), "utf8").catch(() => ""), 10_000, "the started command");
      const asked = await readFile(join(dir, "asked"), "utf8").catch(() => "");
      return { asked: asked.split("\n").filter(Boolean).map((arg) => arg.replaceAll(dir, "<dir>")), saw: JSON.parse(saw).unit };
    } finally {
      stopping.abort();
      await running;
    }
  }

  const scoped = ["--user", "--scope", "--quiet", "--collect", node, "<dir>/watch.mjs", "run", "<dir>"];
  assert.deepEqual({
    givenUnderSystemd: await started(undefined, { unit: "given" }),
    givenOutside: await started("own", { unit: undefined }),
    givenNone: await started("own", undefined),
  }, {
    givenUnderSystemd: { asked: scoped, saw: "given" },
    givenOutside: { asked: [], saw: null },
    givenNone: { asked: scoped, saw: "own" },
  });
});

const FAKE_DISPATCHER = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const lanes = process.argv[3];
writeFileSync(lanes + "/pool.pid", String(process.pid));
const lane = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "ignore" });
lane.unref();
writeFileSync(lanes + "/lane.pid", String(lane.pid));
process.on("SIGTERM", () => { try { process.kill(lane.pid, "SIGTERM"); } catch {} process.exit(0); });
setInterval(() => {}, 1000);
`;

test("3.33 · the service starts its process with node and ~/.local/bin first on PATH, the user's runtime dir named, and no agent session's id", () => {
  const env = laneEnv({ PATH: ["/usr/bin", "/bin"].join(delimiter), CLAUDE_CODE_SESSION_ID: "s" }, { home: "/home/me", nodeBin: "/n/bin", uid: 1000, exists: () => true, config: { machineOnly: true } });
  assert.equal(env.PATH, ["/n/bin", join("/home/me", ".local", "bin"), "/usr/bin", "/bin"].join(delimiter), "a service manager's bare PATH has no claude (~/.local/bin) and maybe no node");
  assert.equal(env.XDG_RUNTIME_DIR, "/run/user/1000");
  assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined, "what it starts belongs to no agent session");
  assert.equal(env.HOME, "/home/me", "a HOME the manager leaves unset is the user's");
  assert.equal(laneEnv({ HOME: "/h" }, { home: "/home/me", nodeBin: "/n/bin", config: { machineOnly: true } }).HOME, "/h");
});

test("20.3 · for a pool that is not machine-only the services start the dispatcher and the watcher with box/gh first on PATH and the App's credential helper for https://github.com, whatever the github field or STORYTREE_GITHUB_AS says; for a machine-only pool as before", () => {
  const base = { PATH: ["/usr/bin", "/bin"].join(delimiter), CLAUDE_CODE_SESSION_ID: "s" };
  const options = { home: "/home/me", nodeBin: "/n/bin", uid: 1000, exists: () => true };
  const before = { PATH: ["/n/bin", join("/home/me", ".local", "bin"), "/usr/bin", "/bin"].join(delimiter), HOME: "/home/me", XDG_RUNTIME_DIR: "/run/user/1000" };
  const withoutAs = ({ STORYTREE_GITHUB_AS: _as, ...env }) => env;

  for (const config of [{ machineOnly: false, github: "owner" }, { machineOnly: false, github: "app" }, { machineOnly: false }]) {
    for (const given of [base, { ...base, STORYTREE_GITHUB_AS: "owner" }, { ...base, STORYTREE_GITHUB_AS: "app" }]) {
      const app = laneEnv(given, { ...options, config });
      const what = `${JSON.stringify(config)}, STORYTREE_GITHUB_AS ${given.STORYTREE_GITHUB_AS ?? "unset"}`;
      assert.deepEqual(withoutAs({ ...app, GIT_CONFIG_VALUE_1: undefined }), {
        ...before, PATH: [WRAPPER, before.PATH].join(delimiter), GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: "",
        GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: undefined,
      }, what);
      assert.ok(app.GIT_CONFIG_VALUE_1.startsWith("!") && app.GIT_CONFIG_VALUE_1.includes(GITHUB_APP) && app.GIT_CONFIG_VALUE_1.includes("git-credential"), `${what}: ${app.GIT_CONFIG_VALUE_1}`);
    }
  }

  assert.deepEqual(laneEnv(base, { ...options, config: { machineOnly: true } }), before);
  assert.deepEqual(laneEnv({ ...base, STORYTREE_GITHUB_AS: "app" }, { ...options, config: { machineOnly: true, github: "app" } }), { ...before, STORYTREE_GITHUB_AS: "app" });
});

test("3.33 · stopping the dispatcher's service ends the dispatcher and leaves its running lane running", async (t) => {
  const lanesDir = await folder(t);
  const script = join(lanesDir, "launch.mjs");
  await writeFile(script, FAKE_DISPATCHER);
  const stopping = new AbortController();
  const lines = [];
  const service = poolService("dispatcher", { lanesDir, checkout: lanesDir, command: [process.execPath, [script, "pool", lanesDir]], pollMs: 50, env: { ...process.env, INVOCATION_ID: undefined } });
  const running = service.start({ stopping: stopping.signal, log: (line) => lines.push(line) });
  const lane = Number(await waitUntil(async () => (await readFile(join(lanesDir, "lane.pid"), "utf8").catch(() => "")), 10_000, "the fake lane's pid"));
  const dispatcherPid = Number(await readFile(join(lanesDir, "pool.pid"), "utf8"));
  t.after(() => { try { process.kill(lane); } catch {} });
  stopping.abort();
  await running;
  await waitUntil(() => !alive(dispatcherPid), 10_000, "the dispatcher to end");
  assert.equal(alive(lane), true, "the lane runs on after its dispatcher's service stopped");
  assert.match(lines.join("\n"), new RegExp(`stopped the dispatcher \\(pid ${dispatcherPid}\\)`));
  assert.match(await readFile(join(lanesDir, "pool.status"), "utf8"), new RegExp(`dispatcher ${dispatcherPid} stopped by its service; its running lanes run on`));
});

test("3.33 · the dispatcher's service holds the dispatcher once a run of its own ended on exit 75, and not for one that ended so before it started", async (t) => {
  const lanesDir = await folder(t);
  const status = join(lanesDir, "pool.status");
  await writeFile(status, "2026-11-03T00:00:00Z dispatcher started\n2026-11-03T00:01:00Z pool stopped: engine failing at once on increment_a\n2026-11-03T00:01:01Z dispatcher ended\n");
  const script = join(lanesDir, "launch.mjs");
  await writeFile(script, `import { appendFileSync, readFileSync } from "node:fs";
const status = process.argv[3] + "/pool.status";
const runs = readFileSync(status, "utf8").split("dispatcher started").length - 1;
appendFileSync(status, "2026-11-03T00:02:00Z dispatcher started\\n" + (runs >= 2 ? "2026-11-03T00:03:00Z pool stopped: engine failing at once on increment_b\\n2026-11-03T00:03:01Z dispatcher ended\\n" : ""));
`);
  const stopping = new AbortController();
  const lines = [];
  const service = poolService("dispatcher", { lanesDir, checkout: lanesDir, command: [process.execPath, [script, "pool", lanesDir]], pollMs: 20, env: { ...process.env, INVOCATION_ID: undefined } });
  const running = service.start({ stopping: stopping.signal, log: (line) => lines.push(line) });
  await waitUntil(() => lines.some((line) => line.startsWith("the dispatcher is left stopped")), 10_000, "the dispatcher held on its exit 75");
  stopping.abort();
  await running;
  assert.equal(lines.filter((line) => line.startsWith("started the dispatcher")).length, 2, "the exit 75 from before its start held nothing; its own held the next start");
  assert.match(lines.at(-1), /left stopped: its last run ended on exit 75 \(pool stopped: engine failing at once on increment_b\); start it again with: storytree services restart agent-pool\/dispatcher/);
  assert.equal(stoppedOn75("2026-11-03T00:01:00Z pool stopped: engine failing at once on increment_a\n2026-11-03T00:02:00Z dispatcher started\n"), undefined, "an exit 75 before the dispatcher's last start holds nothing");
  assert.match(stoppedOn75("2026-11-03T00:02:00Z dispatcher started\n2026-11-03T00:03:00Z pool stopped: engine failing at once on increment_b\n2026-11-03T00:03:01Z dispatcher ended\n"), /increment_b$/);
});

test("3.33 · a pool stopped line the dispatcher wrote and kept dispatching after is no exit 75: stoppedOn75 finds none in a run that ended by pool-stop", () => {
  const incident = [
    "2026-11-03T00:02:00Z dispatcher started",
    "2026-11-03T00:03:00Z pool stopped: the library cannot be reached (connection refused)",
    "2026-11-03T00:04:00Z claimed increment_c",
    "2026-11-03T00:05:00Z stopped by pool-stop",
    "2026-11-03T00:05:01Z dispatcher ended",
    "",
  ].join("\n");
  assert.equal(stoppedOn75(incident), undefined);
});

test("3.33 · the dispatcher's service starts the dispatcher once pool-stop goes, though the run's status holds a pool stopped line it kept dispatching after", async (t) => {
  const lanesDir = await folder(t);
  const status = join(lanesDir, "pool.status");
  const stopFile = join(lanesDir, "pool-stop");
  await writeFile(status, "");
  await writeFile(stopFile, "");
  const script = join(lanesDir, "launch.mjs");
  await writeFile(script, `import { appendFileSync } from "node:fs";
appendFileSync(process.argv[3] + "/pool.status", "2026-11-03T00:09:00Z dispatcher started\\n");
`);
  const stopping = new AbortController();
  t.after(() => stopping.abort());
  const lines = [];
  const service = poolService("dispatcher", { lanesDir, checkout: lanesDir, command: [process.execPath, [script, "pool", lanesDir]], pollMs: 20, env: { ...process.env, INVOCATION_ID: undefined } });
  const running = service.start({ stopping: stopping.signal, log: (line) => lines.push(line) });
  await waitUntil(() => lines.some((line) => /left stopped: pool-stop is there/.test(line)), 10_000, "the dispatcher held for pool-stop");
  await appendFile(status, [
    "2026-11-03T00:02:00Z dispatcher started",
    "2026-11-03T00:03:00Z pool stopped: the library cannot be reached (connection refused)",
    "2026-11-03T00:05:00Z stopped by pool-stop",
    "2026-11-03T00:05:01Z dispatcher ended",
    "",
  ].join("\n"));
  await rm(stopFile);
  await waitUntil(() => lines.some((line) => line.startsWith("started the dispatcher")), 3_000, "the dispatcher started once pool-stop went");
  stopping.abort();
  await running;
  assert.equal(lines.some((line) => /exit 75/.test(line)), false, lines.join("\n"));
});

const FAKE_WATCHER = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const lanes = process.argv[3];
const loop = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
const fix = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "ignore" });
fix.unref();
writeFileSync(lanes + "/pids", JSON.stringify({ run: process.pid, loop: loop.pid, fix: fix.pid }));
setInterval(() => {}, 1000);
`;

test("3.33 · stopping the watcher's service ends the watcher and its look loop, and leaves a fix session it started running", { skip: process.platform === "win32" && "platform:posix: the watcher runs on a POSIX pool machine; Windows ends no process group" }, async (t) => {
  const lanesDir = await folder(t);
  const script = join(lanesDir, "watch.mjs");
  await writeFile(script, FAKE_WATCHER);
  const stopping = new AbortController();
  const service = poolService("watcher", { lanesDir, checkout: lanesDir, command: [process.execPath, [script, "run", lanesDir]], pollMs: 50, env: { ...process.env, INVOCATION_ID: undefined } });
  const running = service.start({ stopping: stopping.signal, log: () => {} });
  const pids = JSON.parse(await waitUntil(async () => (await readFile(join(lanesDir, "pids"), "utf8").catch(() => "")), 10_000, "the fake watcher's pids"));
  t.after(() => { for (const pid of Object.values(pids)) { try { process.kill(pid); } catch {} } });
  stopping.abort();
  await running;
  await waitUntil(() => !alive(pids.run) && !alive(pids.loop), 10_000, "the watcher and its look loop to end");
  assert.equal(alive(pids.fix), true, "the fix session runs on after the watcher's service stopped");
});
