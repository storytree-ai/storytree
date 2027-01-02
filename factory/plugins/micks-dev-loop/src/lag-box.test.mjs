import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { heavyLockOf, reach } from "./reach.mjs";
import { checkout as gitCheckout, removeTemp, storytree as checkout } from "./testing.mjs";
import { contractHealth } from "@storytree/contract-health";
import { workRecords } from "@storytree/work-records";

delete process.env.AGENT_POOL_CONFIG;
delete process.env.LANES_DIR;
const lagBox = await import("./lag-box.mjs");
const { actionStates, decide, lagVerdicts, makeCheckouts, openHistory, recordLagVerdicts, runBounded, runLimitMs, statusText } = lagBox;

const { waitUntil } = await reach(checkout, "@storytree/test-waits", ["@storytree/base-dev-loop"]);
const { connect } = await reach(checkout, "@storytree/library");
const { CATALOGUE } = await reach(checkout, "@storytree/map-renderer/actions");
const { dropTestDatabases } = await reach(checkout, "@storytree/local-postgres/testing");
const { leasesPool, queueOf } = await reach(checkout, "@storytree/leases", ["@storytree/session-management"]);

const leaseKey = (home) => `heavy-runs:${hostname()}:${home}`;
const runTick = (args, options) => lagBox.tick(args, { benchmark: async () => undefined, engines: async () => [], ...options });

function configureLeaseHome(home) {
  assert.ok(process.env.STORYTREE_TEST_PG_URL, "run through `pnpm test`, which provides the test Postgres");
  const url = new URL(process.env.STORYTREE_TEST_PG_URL);
  const PGPASSWORD = decodeURIComponent(url.password);
  url.password = "";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: url.href } }));
  return { PGPASSWORD };
}

async function leaseReader(t, home) {
  const server = await connect({ url: process.env.STORYTREE_TEST_PG_URL });
  const db = await leasesPool(server);
  const key = leaseKey(home);
  t.after(async () => {
    await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    await server.close();
  });
  return { db, key, tickets: () => queueOf(db, key) };
}

const ACTIONS = ["open-smallest-island", "open-largest-island", "close-panel"];
const LOG = Array.from({ length: 21 }, (_, n) => ({ commit: `m${n}`, subject: n === 0 ? "start" : `Merge pull request #${100 + n} from storytree-ai/branch-${n}` }));
const main = (n) => ({ commit: `m${n}`, parent: `m${n - 1}` });
const verdicts = (slower = [], { size = "standard" } = {}) => ACTIONS.map((name) => ({ name, size, verdict: slower.includes(name) ? "slower" : "same", against: 100, this: slower.includes(name) ? 300 : 100 }));
let seq = 0;
const done = (purpose, head, against, slower = [], actions = null) => ({ seq: ++seq, purpose, head, against, actions, state: "done", rows: verdicts(slower) });

const NAMES = CATALOGUE.map(({ name }) => name);
const catalogueRows = (slower = []) => NAMES.map((name) => ({ name, size: "standard", verdict: slower.includes(name) ? "slower" : "same", against: 100, this: slower.includes(name) ? 300 : 100 }));
const pausesIn = (box) => [path.join(box, "pool-stop"), path.join(box, "PAUSE2")];
const quietBox = (box) => ({ quiet: async () => undefined, sleep: async () => {}, pauses: pausesIn(box) });
const windowBox = (t, merges) => {
  const origin = gitCheckout(t);
  for (let n = 1; n <= merges; n += 1) {
    origin.write("next.txt", `merge ${n}\n`);
    origin.git("add", "-A");
    origin.git("commit", "-qm", `Merge pull request #${n} from storytree-ai/branch-${n}`);
  }
  const commits = origin.git("log", "--first-parent", "--format=%H", "HEAD").toString().trim().split("\n").reverse();
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  execFileSync("git", ["clone", "-q", "--", origin.root, path.join(box, "measure")]);
  t.after(() => removeTemp(box));
  return { commits, box, pauses: pausesIn(box) };
};
const lagHistory = async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  const history = await openHistory(storytree, `lag-box-${randomBytes(4).toString("hex")}`);
  t.after(async () => {
    await history.forget();
    await storytree.close();
  });
  return { storytree, history };
};
const measured = async (history, head, against, slower = []) => history.finish(await history.start({ purpose: "measure", head, against, actions: null }), { state: "done", rows: catalogueRows(slower) });
const noLibrary = (opened = []) => ({ openProject: async (project) => (opened.push(project), { close: async () => {} }) });
const seconds = (span) => (span === "infinity" ? Infinity : [...span.matchAll(/(?<!\d)(\d+(?:\.\d+)?)\s*(h|hr|hours?|min|m|minutes?|s|sec|seconds?)?(?![a-z])/g)].reduce((sum, [, n, unit = "s"]) => sum + Number(n) * (unit.startsWith("h") ? 3600 : unit.startsWith("m") ? 60 : 1), 0));

test("8.11 the box measures the newest main, one run at a time, the merges between skipped: ten merges while one run is going produce one further run, on the tenth, and a main whose measure ended NOT RUN three times in a row waits for main to move", () => {
  const history = [{ seq: 1, purpose: "measure", head: "m1", against: "m0", actions: null, state: "running" }];
  for (let n = 2; n <= 10; n += 1) assert.deepEqual(decide({ history, main: main(n), actions: ACTIONS, log: LOG }).comparisons, [], `merge m${n} lands while m1 is measured: nothing starts`);
  history[0] = { ...history[0], state: "done", rows: verdicts() };
  const next = decide({ history, main: main(10), actions: ACTIONS, log: LOG });
  assert.deepEqual(next.comparisons, [{ purpose: "measure", head: "m10", against: "m1", actions: null }], "one run, on the newest main, against the last commit within the margin; m2..m9 are skipped");
  history.push({ seq: 2, ...next.comparisons[0], state: "done", rows: verdicts() });
  assert.deepEqual(decide({ history, main: main(10), actions: ACTIONS, log: LOG }).comparisons, [], "main measured: nothing to run");
  assert.deepEqual(decide({ history: [], main: main(3), actions: ACTIONS, log: LOG }).comparisons, [{ purpose: "measure", head: "m3", against: "m2", actions: null }], "the first run compares main with its parent");
  const timedOut = [{ seq: 1, purpose: "measure", head: "m3", against: "m2", actions: null, state: "not-run", reason: "passed its limit" }];
  assert.deepEqual(decide({ history: timedOut, main: main(3), actions: ACTIONS, log: LOG }).comparisons, [{ purpose: "measure", head: "m3", against: "m2", actions: null }], "a measure that ended NOT RUN leaves main due: the next tick measures it again");
  timedOut.push({ ...timedOut[0], seq: 2 });
  assert.equal(decide({ history: timedOut, main: main(3), actions: ACTIONS, log: LOG }).comparisons.length, 1, "twice NOT RUN: tried once more");
  timedOut.push({ ...timedOut[0], seq: 3 });
  assert.deepEqual(decide({ history: timedOut, main: main(3), actions: ACTIONS, log: LOG }).comparisons, [], "three NOT RUN in a row on one main: it waits for main to move rather than loop");
  assert.equal(decide({ history: timedOut, main: main(4), actions: ACTIONS, log: LOG }).comparisons.length, 1, "main moves: measured again");
});

test("8.24 the box is busy while the heavy-run lease is held or a live run waits on it, with the lease's reason, and quiet once only a gone holder and a gone waiter are left", { timeout: 60_000 }, async (t) => {
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  const credentials = configureLeaseHome(box);
  const previous = { home: process.env.STORYTREE_HOME, password: process.env.PGPASSWORD };
  process.env.STORYTREE_HOME = box;
  process.env.PGPASSWORD = credentials.PGPASSWORD;
  const noRoom = path.join(box, "no-room-pool.json");
  writeFileSync(noRoom, JSON.stringify({ reserve: { cores: 100000, memory: "100000G" } }));
  const env = { ...process.env, STORYTREE_HOME: box, AGENT_POOL_CONFIG: noRoom, ...credentials };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const lanes = [];
  const lane = () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { acquireHeavyLock } from ${JSON.stringify(pathToFileURL(heavyLockOf().file).href)};
      const release = await acquireHeavyLock({ root: process.cwd(), what: 'a lane' });
      console.log('holding');
      process.stdin.once('data', async () => { await release(); process.exit(0); });
    `], { cwd: box, env, stdio: ["pipe", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    const closed = new Promise((resolve) => child.once("close", resolve));
    lanes.push({ child, closed });
    return { pid: child.pid, holding: () => output.includes("holding"), stop: () => child.stdin.end("stop\n"), kill: () => child.kill("SIGKILL"), closed };
  };
  t.after(async () => {
    for (const { child, closed } of lanes) { child.kill("SIGKILL"); await closed; }
    for (const [name, value] of [["STORYTREE_HOME", previous.home], ["PGPASSWORD", previous.password]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await removeTemp(box);
  });
  const { db, key, tickets } = await leaseReader(t, box);
  const busy = () => lagBox.boxBusy({ home: box, processes: async () => "", load: async () => ({ cores: 12, load1: 0 }) });
  const holder = (pid) => `held by no branch \\(pid ${pid}, [^)]*\\)`;

  assert.equal(await busy(), undefined, "no lease, no queue, no engine and no load: quiet");
  const first = lane();
  await waitUntil(first.holding, 20_000, "the first lane to hold the heavy-run lease");
  const second = lane();
  await waitUntil(async () => (await tickets()).length === 2, 20_000, "the second lane to queue");
  assert.match(await busy() ?? "", new RegExp(`^the heavy-run lock is ${holder(first.pid)}, and 1 run waits on it$`), "a lane holds the lease and another waits on it");

  first.stop();
  await waitUntil(second.holding, 20_000, "the waiting lane to take the lease");
  assert.match(await busy() ?? "", new RegExp(`^the heavy-run lock is ${holder(second.pid)}, and 0 runs wait on it$`), "the waiting lane now holds the lease");

  second.kill();
  await second.closed;
  assert.equal(await busy(), undefined, "the killed holder holds nothing back");
  await db.query("INSERT INTO lease_tickets (key, reason, machine, pid) VALUES ($1, 'live waiter', $2, $3)", [key, hostname(), process.pid]);
  assert.equal(await busy(), "the heavy-run lock is free, but 1 run waits on it", "a live run waits on a lease whose holder was killed");

  await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
  await db.query("INSERT INTO lease_tickets (key, reason, machine, pid) VALUES ($1, 'gone waiter', $2, $3)", [key, hostname(), second.pid]);
  assert.equal(await busy(), undefined, "only a gone holder and a gone waiter: quiet");
});

test("8.24 the box is busy while a headless agent engine runs, claude -p or --print or codex exec or e, behind node or not, naming how many and their pids; an interactive engine or another program holds nothing back", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-box-home-"));
  t.after(() => removeTemp(home));
  const busy = (rows) => lagBox.boxBusy({ home, processes: async () => `${rows.join("\n")}\n`, load: async () => ({ cores: 12, load1: 0 }) });
  const quiet = ["      1 /sbin/init splash", "    101 /usr/bin/claude", "    103 claude --resume 5f3a", "    105 /usr/local/bin/codex", "    107 codex resume", "    109 grep -p claude", "    113 vim codex exec", "    115 /usr/bin/node /home/user/code/storytree03/packages/agent-pool/src/launch.mjs"];
  assert.equal(await busy(quiet), undefined, "interactive engines and programs that only name an engine: quiet");
  const engines = ["   4141 /home/user/.local/bin/claude -p drive the lane", "   4343 claude --model opus --print", "   4545 /usr/bin/codex exec --json", "   4747 codex e hello", "   4949 /usr/bin/node /home/user/.npm-global/bin/claude -p go", "   5353 node /usr/lib/node_modules/@openai/codex/bin/codex exec go"];
  for (const engine of engines) {
    const pid = engine.trim().split(" ")[0];
    const reason = await busy([...quiet, engine]);
    assert.match(reason ?? "", new RegExp(`\\b${pid}\\b`), `${engine.trim()}: busy, naming its pid`);
    assert.match(reason, /\b1\b/, `${engine.trim()}: one engine`);
  }
  const all = await busy([...quiet, ...engines]);
  for (const pid of ["4141", "4343", "4545", "4747", "4949", "5353"]) assert.match(all ?? "", new RegExp(`\\b${pid}\\b`));
  assert.match(all, /\b6\b/, "six engines");
  for (const pid of ["101", "103", "105", "107", "109", "113", "115"]) assert.doesNotMatch(all, new RegExp(`\\b${pid}\\b`), `pid ${pid} is no headless engine`);
});

test("8.24 the box is busy while its 1-minute load is a quarter of its cores or more, and quiet below", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-box-home-"));
  t.after(() => removeTemp(home));
  const busy = (reading) => lagBox.boxBusy({ home, processes: async () => "", load: async () => reading });
  assert.equal(await busy({ cores: 12, load1: 2.99 }), undefined, "load 2.99 on 12 cores: quiet");
  const reason = await busy({ cores: 12, load1: 5 });
  assert.match(reason ?? "", /\b5(\.0+)?\b/, "load 5 on 12 cores: busy, saying the load");
  assert.match(reason, /\b12\b/, "and the cores");
  assert.notEqual(await busy({ cores: 12, load1: 3 }), undefined, "load 3 on 12 cores: a quarter, busy");
  assert.equal(await busy({ cores: 16, load1: 3.99 }), undefined, "load 3.99 on 16 cores: quiet");
  assert.notEqual(await busy({ cores: 16, load1: 4 }), undefined, "load 4 on 16 cores: busy");
});

test("8.24 a lag window reads quiet before its comparison and, while the box is busy, waits a minute and reads again, saying each distinct reason once in tick.log, and starts its run only once the box is quiet", async (t) => {
  const { commits, box, pauses } = windowBox(t, 1);
  const { storytree, history } = await lagHistory(t);
  const lock = "the heavy-run lock is held by a test's lane, and 0 runs wait on it";
  const engines = "2 headless agent engines running: pids 4141, 4343";
  const readings = [lock, lock, lock, engines, engines, undefined];
  const events = [];
  const said = [];
  await runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), owners: {}, quiet: async () => (events.push("quiet"), readings.shift()), sleep: async (ms) => events.push(`sleep ${ms}`), pauses, run: async () => (events.push("run"), { state: "not-run", reason: "a test's run" }) });
  assert.deepEqual(events, [...Array(5).fill(["quiet", "sleep 60000"]).flat(), "quiet", "run"], "five busy readings a minute apart, then the run");
  assert.equal(said.filter((line) => line.includes(lock)).length, 1, "the lock's reason said once");
  assert.equal(said.filter((line) => line.includes(engines)).length, 1, "the engines' reason said once");
  assert.equal((await history.read()).at(-1).head, commits[1], "the run it started measured main");
});

test("8.48 a lag window with nothing due says why, writes no pause, reads no quiet and runs nothing", async (t) => {
  const { commits, box, pauses } = windowBox(t, 1);
  const { storytree, history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  const said = [];
  const paused = [];
  const asked = [];
  let read = 0;
  await runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => (said.push(line), paused.push(...pauses.filter((file) => existsSync(file)))), owners: {}, quiet: async () => ((read += 1), undefined), sleep: async () => {}, pauses, run: async (comparison) => (asked.push(comparison), { state: "done", rows: catalogueRows() }) });
  assert.ok(said.includes(`lag:box: main (${commits[1].slice(0, 8)}) is measured`), said.join("\n"));
  assert.deepEqual({ asked, read, paused }, { asked: [], read: 0, paused: [] });
  assert.deepEqual(pauses.filter((file) => existsSync(file)), []);
});

test("8.48, 8.49 one lag window measures the newest main, gives its slower verdict a second run and halves the slowdown to the merge that caused it, reading quiet before each comparison, holding the box with its pauses throughout, and mints the verdicts once after", async (t) => {
  const name = `t-${randomBytes(4).toString("hex")}`;
  const { commits, box, pauses } = windowBox(t, 6);
  const { storytree, history } = await lagHistory(t);
  const lib = await storytree.openProject(name);
  try {
    const story = await lib.addStory({ title: "The forest" });
    const capability = await lib.addCapability({ story: story.id, title: "4 · Drill-down" });
    await lib.setProposed(capability.id, false);
    const contract = await lib.addContract({ capability: capability.id, title: "4.16 · Opening an island answers within 100 ms" });
    await measured(history, commits[1], commits[0]);
    const seed = (await history.read()).at(-1).seq;
    const [ours, owner] = pauses;
    writeFileSync(owner, "the owner's pause\n");
    const at = (commit) => commits.indexOf(commit);
    const events = [];
    const asked = [];
    const held = [];
    const said = [];
    await runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), project: name, owners: { [NAMES[0]]: contract.id }, quiet: async () => (events.push("quiet"), undefined), sleep: async () => events.push("sleep"), pauses, run: async (comparison) => {
      events.push("run");
      asked.push([comparison.purpose, at(comparison.head), at(comparison.against)]);
      held.push([existsSync(ours) && readFileSync(ours, "utf8").startsWith("lag:box window"), readFileSync(owner, "utf8")]);
      return { state: "done", rows: catalogueRows(at(comparison.head) >= 4 && at(comparison.against) < 4 ? NAMES : []) };
    } });
    assert.deepEqual(asked, [["measure", 6, 1], ["confirm", 6, 1], ["bisect", 3, 1], ["bisect", 4, 3], ["bisect", 4, 3]], "m6 slower against m1, its second run, then the halving: m3 the same, m4 slower against m3 twice");
    assert.deepEqual(events, Array(5).fill(["quiet", "run"]).flat(), "quiet read before each comparison");
    assert.deepEqual(held, Array(5).fill([true, "the owner's pause\n"]), "its pause there, the owner's untouched, while each run runs");
    assert.equal(existsSync(ours), false, "its pause is gone after the window");
    assert.equal(readFileSync(owner, "utf8"), "the owner's pause\n", "the owner's stands");
    const ran = (await history.read()).filter((row) => row.seq > seed).map((row) => row.seq);
    assert.equal(ran.length, 5);
    const verified = (await contractHealth(lib).health(contract.id)).verified;
    assert.equal(verified.state, "failing");
    assert.match(verified.note, new RegExp(`^${NAMES[0]} slower since ${commits[6].slice(0, 8)} against its baseline ${commits[1].slice(0, 8)}, pull request #4, evidence pnpm lag:box, run ${ran.join(", ")}, at commit `), "the window's every run is the verdict's evidence");
    assert.equal(said.filter((line) => line.startsWith("lag:box: recorded as a lag run")).length, 1, "minted once, after the window");
  } finally {
    await lib.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
});

test("8.48 a lag window whose next comparison is the one it just ran, a second run that read nothing for its action, runs it no more", async (t) => {
  const { commits, box, pauses } = windowBox(t, 2);
  const { storytree, history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  await measured(history, commits[2], commits[1], [NAMES[0]]);
  const asked = [];
  await runTick([], { box, home: box, open: (use) => use(history, storytree), log: () => {}, owners: {}, quiet: async () => undefined, sleep: async () => {}, pauses, run: async (comparison) => (asked.push(comparison), asked.length >= 3 ? { state: "not-run", reason: "the test's own stop" } : { state: "done", rows: [] }) });
  assert.deepEqual(asked, [{ purpose: "confirm", head: commits[2], against: commits[1], actions: [NAMES[0]] }]);
});

test("8.48 a lag window starts no comparison once six hours from its start have passed, or --window-minutes", async (t) => {
  const { commits, box, pauses } = windowBox(t, 3);
  const window = async (args) => {
    const { storytree, history } = await lagHistory(t);
    await measured(history, commits[1], commits[0]);
    let clock = Date.parse("2026-12-02T04:00:00.000Z");
    const asked = [];
    await runTick(args, { box, home: box, open: (use) => use(history, storytree), log: () => {}, now: () => new Date(clock), owners: {}, quiet: async () => undefined, sleep: async (ms) => { clock += ms; }, pauses, run: async (comparison) => {
      asked.push(comparison.purpose);
      clock += 200 * 60_000;
      return { state: "done", rows: catalogueRows(NAMES) };
    } });
    return asked;
  };
  assert.deepEqual(await window([]), ["measure", "confirm"], "runs of 200 minutes start at 0 and 200; the next would start at 400, past 360");
  assert.deepEqual(await window(["--window-minutes", "500"]), ["measure", "confirm", "bisect"], "a 500-minute window starts one at 400 too");
});

test("8.48 pnpm lag:box install's timer starts the window on Sunday and Wednesday at 04:00, and its service releases the window's pauses however it ends and gives the window time to finish", () => {
  const script = "/home/u/factory/plugins/micks-dev-loop/src/lag-box.mjs";
  const { service, timer } = lagBox.units({ runner: "/home/u/storytree-lanes/lag-box/runner", box: "/home/u/storytree-lanes/lag-box", pnpm: "/usr/bin/pnpm", path: "/usr/local/bin:/usr/bin:/bin", execPath: "/usr/bin/node", script });
  assert.deepEqual(timer.split("\n").filter((line) => line.startsWith("OnCalendar=")), ["OnCalendar=Sun,Wed *-*-* 04:00:00"]);
  const stopPost = service.split("\n").filter((line) => line.startsWith("ExecStopPost="));
  assert.equal(stopPost.length, 1, service);
  assert.ok(stopPost[0].includes("/usr/bin/node") && stopPost[0].endsWith(`${script} release`), stopPost[0]);
  const timeout = service.split("\n").filter((line) => line.startsWith("TimeoutStartSec="));
  assert.equal(timeout.length, 1, service);
  assert.ok(seconds(timeout[0].slice("TimeoutStartSec=".length)) >= 7 * 3600, timeout[0]);
});

test("8.60 pnpm lag:box install's service carries the given PATH in its order, without its node_modules, corepack and .claude/rm-guard folders", () => {
  const given = [
    "/home/u/.claude/rm-guard/3f9a1c0b7e2d",
    "/home/u/.local/bin",
    "/home/u/code/storytree/node_modules/.bin",
    "/home/u/.claude/local",
    "/usr/local/bin",
    "/home/u/.cache/node/corepack/v1/pnpm/10.0.0/bin",
    "/home/u/.claude/rm-guard/b81d44e09a5c",
    "/home/u/tools/rm-guard/bin",
    "/usr/bin",
    "/bin",
  ].join(":");
  const { service } = lagBox.units({ runner: "/home/u/storytree-lanes/lag-box/runner", box: "/home/u/storytree-lanes/lag-box", pnpm: "/usr/bin/pnpm", path: given, execPath: "/usr/bin/node", script: "/home/u/factory/plugins/micks-dev-loop/src/lag-box.mjs" });
  assert.deepEqual(service.split("\n").filter((line) => line.startsWith("Environment=PATH=")), ["Environment=PATH=/home/u/.local/bin:/home/u/.claude/local:/usr/local/bin:/home/u/tools/rm-guard/bin:/usr/bin:/bin"]);
});

test("8.60 the command pnpm lag:box install --dry-run prints a service unit carrying the installing shell's PATH in its order without its .claude/rm-guard folder", { skip: process.platform === "win32" ? "platform:posix: the fake loginctl and pnpm are shell scripts, and only the Mint box has systemd" : false }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "lag-box-service-path-"));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const bin = path.join(dir, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  for (const [name, script] of [["loginctl", "echo Linger=yes"], ["pnpm", "exit 0"]]) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  const ordinary = [bin, path.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin"];
  const env = { ...process.env, HOME: home, PATH: [path.join(home, ".claude", "rm-guard", "3f9a1c0b7e2d"), ...ordinary].join(path.delimiter) };
  const ran = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("lag-box.mjs", import.meta.url)), "install", "--dry-run"], { cwd: fileURLToPath(new URL("..", import.meta.url)), env, encoding: "utf8", timeout: 60_000 });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(ran.stdout.split("\n").filter((line) => line.startsWith("Environment=PATH=")), [`Environment=PATH=${ordinary.join(":")}`], ran.stdout);
});

test("8.49 a window's pauses are written only where none stands, each marked as the lag window's, and released only where its mark still is, twice over without harm: an owner's pause stands", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "lag-box-pauses-"));
  t.after(() => removeTemp(dir));
  const [pool, trials, owner] = ["pool-stop", "PAUSE2", "PAUSE-owner"].map((file) => path.join(dir, file));
  writeFileSync(owner, "the owner's pause\n");
  const wrote = await lagBox.holdBox([pool, trials, owner], { now: () => new Date("2026-12-02T04:00:00.000Z") });
  assert.deepEqual(wrote, [pool, trials]);
  for (const file of [pool, trials]) assert.match(readFileSync(file, "utf8"), /^lag:box window/);
  assert.equal(readFileSync(owner, "utf8"), "the owner's pause\n");
  await lagBox.releaseBox([pool, trials, owner]);
  assert.deepEqual([existsSync(pool), existsSync(trials)], [false, false]);
  assert.equal(readFileSync(owner, "utf8"), "the owner's pause\n");
  await lagBox.releaseBox([pool, trials, owner]);
  assert.equal(readFileSync(owner, "utf8"), "the owner's pause\n", "the service's release after the window's own removes nothing more");
});

test("8.49 the window's pauses are the pool's stop file beside the box, and the rebuild pilot's trial pause only for the real box while the pilot's folder is there", async (t) => {
  const lanes = mkdtempSync(path.join(tmpdir(), "lag-box-lanes-"));
  const experiments = mkdtempSync(path.join(tmpdir(), "lag-box-experiments-"));
  t.after(async () => {
    await removeTemp(lanes);
    await removeTemp(experiments);
  });
  const real = path.join(lanes, "lag-box");
  const trials = path.join(experiments, "library-rebuild-pilot", "PAUSE2");
  const pool = path.join(lanes, "pool-stop");
  assert.deepEqual(lagBox.boxPauses(real, { real, trials }), [pool], "the real box with no pilot folder: the pool's stop file alone");
  mkdirSync(path.dirname(trials), { recursive: true });
  assert.deepEqual(lagBox.boxPauses(real, { real, trials }), [pool, trials], "the real box with the pilot's folder: its trial pause too");
  const other = path.join(experiments, "elsewhere", "lag-box");
  assert.deepEqual(lagBox.boxPauses(other, { real, trials }), [path.join(experiments, "elsewhere", "pool-stop")], "another box, the pilot's folder there: the pool's stop file beside it alone");
});

test("8.48, 8.49 a lag window whose comparison ends NOT RUN, or whose run throws, starts no other, and the pause it wrote, there while its run ran, is gone after it, an owner's pause untouched", async (t) => {
  const { commits, box, pauses } = windowBox(t, 2);
  const { history } = await lagHistory(t);
  const [a, b] = NAMES;
  await measured(history, commits[1], commits[0], [b]);
  await measured(history, commits[2], commits[1], [a]);
  assert.equal(decide({ history: await history.read(), main: { commit: commits[2], parent: commits[1] }, actions: NAMES, log: commits.map((commit) => ({ commit, subject: "" })) }).comparisons.length, 2, "two second runs wait, against two baselines");
  const [ours, owner] = pauses;
  writeFileSync(owner, "the owner's pause\n");
  const window = async (end) => {
    const asked = [];
    const during = [];
    await runTick([], { box, home: box, open: (use) => use(history, noLibrary()), log: () => {}, owners: {}, quiet: async () => undefined, sleep: async () => {}, pauses, run: async (comparison) => {
      asked.push(comparison.purpose);
      during.push([existsSync(ours), readFileSync(owner, "utf8")]);
      return end();
    } });
    return { asked, during, after: [existsSync(ours), readFileSync(owner, "utf8")] };
  };
  const notRun = await window(() => ({ state: "not-run", reason: "a test's run" }));
  assert.deepEqual(notRun, { asked: ["confirm"], during: [[true, "the owner's pause\n"]], after: [false, "the owner's pause\n"] }, "NOT RUN: the second comparison does not start");
  const threw = await window(() => { throw new Error("a test's run broke"); });
  assert.deepEqual(threw, { asked: ["confirm"], during: [[true, "the owner's pause\n"]], after: [false, "the owner's pause\n"] }, "a run that throws ends the window too");
});

test("8.50 a lag window that cannot get a quiet box within three hours, or --quiet-minutes, records NOT RUN with the reason, starts no comparison, mints no verdict and releases its pauses", async (t) => {
  const { commits, box, pauses } = windowBox(t, 2);
  const { history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  const busy = "the heavy-run lock is held by a test's lane, and 0 runs wait on it";
  const window = async (args) => {
    const start = Date.parse((await history.read())[0].ended) + 3_600_000;
    let clock = start;
    const asked = [];
    const opened = [];
    const held = [];
    const slept = [];
    await runTick(args, { box, home: box, open: (use) => use(history, noLibrary(opened)), log: () => {}, now: () => new Date(clock), owners: Object.fromEntries(NAMES.map((action) => [action, "contract_test"])), quiet: async () => (held.push(existsSync(pauses[0])), busy), sleep: async (ms) => { slept.push(ms); clock += ms; }, pauses, run: async (comparison) => (asked.push(comparison), { state: "done", rows: catalogueRows() }) });
    return { waited: clock - start, asked, opened, held, slept };
  };
  const waited = await window([]);
  assert.deepEqual(waited.asked, [], "no comparison starts");
  assert.ok(waited.waited >= 179 * 60_000 && waited.waited <= 180 * 60_000, `it waits three hours at most: ${waited.waited / 60_000} min`);
  assert.deepEqual(new Set(waited.slept), new Set([60_000]), "reading every minute");
  assert.ok(waited.held.length > 0 && waited.held.every(Boolean), "its pause holds the box while it waits");
  assert.equal(existsSync(pauses[0]), false, "and is released when it gives up");
  const last = (await history.read()).at(-1);
  assert.deepEqual([last.purpose, last.state, last.reason], ["tick", "not-run", `no quiet box: ${busy}`]);
  assert.deepEqual(waited.opened, [], "no verdict minted");
  const shorter = await window(["--quiet-minutes", "30"]);
  assert.deepEqual(shorter.asked, []);
  assert.ok(shorter.waited >= 29 * 60_000 && shorter.waited <= 30 * 60_000, `--quiet-minutes 30: ${shorter.waited / 60_000} min`);
});

test("8.50 after its first comparison a lag window waits for a quiet box until its six hours end, then records NOT RUN with the reason and releases its pauses", async (t) => {
  const { commits, box, pauses } = windowBox(t, 2);
  const { history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  const busy = "1 headless agent engine running: pid 4141";
  const start = Date.parse("2026-12-02T04:00:00.000Z");
  let clock = start;
  let quiet = true;
  const asked = [];
  await runTick([], { box, home: box, open: (use) => use(history, noLibrary()), log: () => {}, now: () => new Date(clock), owners: {}, quiet: async () => (quiet ? undefined : busy), sleep: async (ms) => { clock += ms; }, pauses, run: async (comparison) => {
    asked.push(comparison.purpose);
    quiet = false;
    return { state: "done", rows: catalogueRows(NAMES) };
  } });
  assert.deepEqual(asked, ["measure"], "its second run waits on a busy box and never starts");
  assert.ok(clock - start >= 359 * 60_000 && clock - start <= 360 * 60_000, `it waits to the window's end, past the first wait's three hours: ${(clock - start) / 60_000} min`);
  const last = (await history.read()).at(-1);
  assert.deepEqual([last.purpose, last.state, last.reason], ["tick", "not-run", `no quiet box: ${busy}`]);
  assert.equal(existsSync(pauses[0]), false, "its pause released");
});

const HELD = "1 headless agent engine running: pid 4141";
const dueWindow = async (t, { commits }) => {
  const { history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  return { history, opening: Date.parse((await history.read())[0].ended) + 3_600_000 };
};
async function waitFrom({ box, pauses, history, opening }, { args = [], quietAt = Infinity, clearedAt, running, onMinute = async () => {} } = {}) {
  let clock = opening;
  const started = [];
  const askedAt = new Set();
  const elapsed = () => (clock - opening) / 60_000;
  const askedBefore = async (at) => (askedAt.add(at.getTime()), elapsed() < clearedAt);
  await runTick(args, { box, home: box, open: (use) => use(history, noLibrary()), log: () => {}, now: () => new Date(clock), owners: {}, quiet: async () => (elapsed() >= quietAt ? undefined : HELD), sleep: async (ms) => { clock += ms; await onMinute(elapsed()); }, pauses, run: async () => (started.push(elapsed()), { state: "not-run", reason: "a test's run" }), ...(clearedAt === undefined ? {} : { askedBefore }), ...(running === undefined ? {} : { engines: async () => running(elapsed()) }) });
  return { waited: elapsed(), started, askedAt: [...askedAt] };
}

test("8.50 heavy runs asked for before a lag window opened do not use up its first wait: it gives up three hours, or --quiet-minutes, after the last reading that still found one, and never past its six hours, or --window-minutes", async (t) => {
  const made = windowBox(t, 2);
  const due = { ...made, ...await dueWindow(t, made) };
  const first = await waitFrom(due, { clearedAt: 100 });
  assert.deepEqual([first.waited, first.started], [279, []], "the last reading to find one was at minute 99");
  assert.deepEqual(first.askedAt, [due.opening], "asked about the window's opening time, not the time of the reading");
  assert.equal((await waitFrom(due, { clearedAt: 100, args: ["--quiet-minutes", "30"] })).waited, 129, "--quiet-minutes 30");
  assert.equal((await waitFrom(due, { clearedAt: 250 })).waited, 360, "three hours from minute 249 would pass the window's end");
  assert.equal((await waitFrom(due, { clearedAt: Infinity })).waited, 360, "runs that never clear");
  assert.equal((await waitFrom(due, { clearedAt: Infinity, args: ["--window-minutes", "240"] })).waited, 240, "--window-minutes 240");
  const last = (await due.history.read()).at(-1);
  assert.deepEqual([last.purpose, last.state, last.reason], ["tick", "not-run", `no quiet box: ${HELD}`]);
});

test("8.50 on the heavy-run lock, a run that held it or waited for it when the window opened extends the first wait, though it took the lock later; one asked for after the opening, or left by a gone process, moves nothing", { timeout: 60_000 }, async (t) => {
  const made = windowBox(t, 2);
  const { PGPASSWORD } = configureLeaseHome(made.box);
  const previous = { STORYTREE_HOME: process.env.STORYTREE_HOME, PGPASSWORD: process.env.PGPASSWORD };
  Object.assign(process.env, { STORYTREE_HOME: made.box, PGPASSWORD });
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const { db, key } = await leaseReader(t, made.box);
  const gone = 2 ** 31 - 1;
  const ask = async (pid, since, heldAt) => (await db.query("INSERT INTO lease_tickets (key, reason, machine, pid, since, held_at) VALUES ($1, 'a lane', $2, $3, $4, $5) RETURNING ticket", [key, hostname(), pid, new Date(since), heldAt === undefined ? null : new Date(heldAt)])).rows[0].ticket;
  const release = (ticket) => db.query("DELETE FROM lease_tickets WHERE ticket = $1", [ticket]);
  const args = ["--quiet-minutes", "30"];

  const due = { ...made, ...await dueWindow(t, made) };
  const holder = await ask(process.pid, due.opening - 5 * 60_000, due.opening - 4 * 60_000);
  const waiter = await ask(process.pid, due.opening);
  await ask(process.pid, due.opening + 1_000);
  await ask(gone, due.opening - 10 * 60_000);
  const earlier = await waitFrom(due, { args, onMinute: async (minute) => {
    if (minute === 10) {
      await release(holder);
      await db.query("UPDATE lease_tickets SET held_at = $2 WHERE ticket = $1", [waiter, new Date(due.opening + 10 * 60_000)]);
    }
    if (minute === 20) await release(waiter);
  } });
  assert.deepEqual([earlier.waited, earlier.started], [49, []], "the run that waited at the opening was last found at minute 19");

  await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
  await ask(process.pid, due.opening + 1_000);
  await ask(gone, due.opening - 10 * 60_000);
  assert.equal((await waitFrom(due, { args })).waited, 30, "only a later run and a gone one: the wait counts from the opening");
});

test("8.50 replaying the logged windows of 16, 22 and 23 December, whose earlier runs cleared 56, 107 and 73 minutes after opening and whose box went quiet at 208, 196 and 230, a comparison starts on each as the box goes quiet", async (t) => {
  const made = windowBox(t, 2);
  const started = [];
  for (const [clearedAt, quietAt] of [[56, 208], [107, 196], [73, 230]]) {
    started.push((await waitFrom({ ...made, ...await dueWindow(t, made) }, { clearedAt, quietAt })).started);
  }
  assert.deepEqual(started, [[208], [196], [230]]);
});

const lanesEnding = (...ends) => (minute) => ends.flatMap((end, n) => (minute <= end ? [String(5000 + n)] : []));
const joinedBy = (running, later) => (minute) => [...running(minute), ...(minute === 0 ? [] : later)];
const LATER = ["6001", "6002", "6003", "6004", "6005", "6006"];
async function windowOf(t, made, options) {
  const due = { ...made, ...await dueWindow(t, made) };
  const { waited, started } = await waitFrom(due, { clearedAt: 0, ...options });
  const { purpose, state, reason } = (await due.history.read()).at(-1);
  return { waited, started, purpose, state, reason, paused: made.pauses.filter((file) => existsSync(file)) };
}

test("8.63 · a lag window still waiting for its first quiet box two hours after it opened, with more than half of the engines that ran at its opening still running, records NOT RUN saying how many and releases its pauses then; at half or fewer, with none at the opening, or after its first comparison, it waits on; engines started since count for neither side", async (t) => {
  const made = windowBox(t, 2);
  const byEightFifty = { waited: 180, started: [], purpose: "tick", state: "not-run", reason: `no quiet box: ${HELD}`, paused: [] };

  const { reason, ...most } = await windowOf(t, made, { clearedAt: 100, running: joinedBy(lanesEnding(40, 110, Infinity, Infinity, Infinity), LATER) });
  assert.deepEqual(most, { waited: 120, started: [], purpose: "tick", state: "not-run", paused: [] }, "3 of 5 left at two hours, though heavy runs asked for before the opening would have held the window to minute 279");
  assert.match(reason, /^no quiet box: /);
  assert.match(reason, /\b3 of the 5\b.*\bstill run/, "how many of the opening engines still run, those started since in neither number");
  assert.ok(reason.includes(HELD), `what kept the box busy is kept: ${reason}`);

  assert.deepEqual(await windowOf(t, made, { running: lanesEnding(119, 119, 119, 119, Infinity, Infinity, Infinity, Infinity) }), byEightFifty, "exactly half left at two hours, all 8 still running a minute before");
  assert.deepEqual(await windowOf(t, made, { running: joinedBy(lanesEnding(100, 100, 100, Infinity, Infinity), LATER) }), byEightFifty, "2 of 5 left, beside six engines started since");
  assert.deepEqual(await windowOf(t, made, { running: joinedBy(lanesEnding(), LATER) }), byEightFifty, "none ran at the opening");

  const due = { ...made, ...await dueWindow(t, made) };
  let clock = due.opening;
  let quiet = true;
  const asked = [];
  await runTick([], { box: made.box, home: made.box, open: (use) => use(due.history, noLibrary()), log: () => {}, now: () => new Date(clock), owners: {}, quiet: async () => (quiet ? undefined : HELD), engines: async () => ["5000", "5001"], askedBefore: async () => false, sleep: async (ms) => { clock += ms; }, pauses: made.pauses, run: async (comparison) => {
    asked.push(comparison.purpose);
    quiet = false;
    return { state: "done", rows: catalogueRows(NAMES) };
  } });
  assert.deepEqual([asked, (clock - due.opening) / 60_000], [["measure"], 360], "after its first comparison the opening engines, all still running, do not end the wait");
  assert.equal((await due.history.read()).at(-1).reason, `no quiet box: ${HELD}`);
});

test("8.63 · replaying the opening lanes' end minutes of 29, 16, 22, 23, 17 and 24 December, only 29 December's window, 5 of its 8 left, ends at two hours; on each of the others a comparison starts as the box goes quiet", async (t) => {
  const made = windowBox(t, 2);
  const logged = [
    { ends: [30, 36, 113, 138, 250, 414, 600, 935], clearedAt: 56, quietAt: 936 },
    { ends: [58, 92, 95, 110, 119, 131, 168, 185, 207], clearedAt: 56, quietAt: 208 },
    { ends: [8, 21, 31, 50, 55, 66, 70, 73, 94, 119, 129, 140, 152, 190, 194], clearedAt: 107, quietAt: 196 },
    { ends: [3, 15, 45, 50, 67, 73, 100, 108, 169, 216], clearedAt: 73, quietAt: 230 },
    { ends: [0, 44, 61, 80, 178], clearedAt: 35, quietAt: 179 },
    { ends: [28, 75, 190], clearedAt: 24, quietAt: 191 },
  ];
  const windows = [];
  for (const { ends, clearedAt, quietAt } of logged) windows.push(await windowOf(t, made, { clearedAt, quietAt, running: lanesEnding(...ends) }));
  assert.deepEqual(windows.map(({ waited, started }) => [waited, started]), [[120, []], [208, [208]], [196, [196]], [230, [230]], [179, [179]], [191, [191]]]);
  assert.match(windows[0].reason, /^no quiet box: .*\b5 of the 8\b.*\bstill run/);
});

const VENV = "/home/u/storytree-experiments/slopcodebench/full-run/adapter/slop-code-bench/.venv/bin";
const BENCHMARK = `1287686 ${VENV}/python .venv/bin/slop-code run --agent ../harness/agent.yaml --environment configs/environments/docker.yaml`;
const LANES = [
  "    201 /home/u/.local/bin/claude -p Write the red tests: a benchmark's processes run as slop-code run from ~/storytree-experiments/slopcodebench",
  `    203 /usr/bin/node /home/u/.npm-global/bin/claude -p confirm ${VENV}/python .venv/bin/slop-code run with ps`,
  "    205 /usr/bin/codex exec slop-code run",
  "    207 claude -p uv run slop-code run",
];
const listing = (rows) => async () => `${rows.join("\n")}\n`;

test("8.63 · the engines a lag window counts are the ones the box is busy with: the pids of the headless agent engines, as strings, and none where only interactive engines and programs naming one run", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-box-home-"));
  t.after(() => removeTemp(home));
  const others = ["      1 /sbin/init splash", "    101 /usr/bin/claude", "    103 claude --resume 5f3a", "    107 codex resume", "    109 grep -p claude", "    115 /usr/bin/node /home/u/code/storytree03/packages/agent-pool/src/launch.mjs"];
  const processes = listing([...others, "   4141 /home/u/.local/bin/claude -p drive the lane", "   4545 /usr/bin/codex exec --json", "   4949 /usr/bin/node /home/u/.npm-global/bin/claude --print go"]);
  assert.deepEqual(await lagBox.runningEngines?.({ processes }), ["4141", "4545", "4949"]);
  assert.deepEqual(await lagBox.runningEngines?.({ processes: listing(others) }), []);
  assert.equal(await lagBox.boxBusy({ home, processes, load: async () => ({ cores: 12, load1: 0 }) }), "3 headless agent engines running: pids 4141, 4545, 4949");
});

test("8.63 · a lag window given no engines of its own reads them from the box's processes, as ps lists them, and gives up at two hours beside two that run on", { skip: process.platform === "win32" ? "platform:posix: the fake ps is a shell script, and only the Mint box lists processes" : false }, async (t) => {
  const made = windowBox(t, 2);
  const due = { ...made, ...await dueWindow(t, made) };
  const bin = mkdtempSync(path.join(tmpdir(), "lag-box-bin-"));
  writeFileSync(path.join(bin, "ps"), `#!/bin/sh\ncat <<'ROWS'\n    201 /home/u/.local/bin/claude -p a lane\n    205 /usr/bin/codex exec a lane\nROWS\n`);
  chmodSync(path.join(bin, "ps"), 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previous}`;
  t.after(async () => {
    process.env.PATH = previous;
    await removeTemp(bin);
  });
  let clock = due.opening;
  await lagBox.tick([], { box: made.box, home: made.box, open: (use) => use(due.history, noLibrary()), log: () => {}, now: () => new Date(clock), owners: {}, benchmark: async () => undefined, askedBefore: async () => false, quiet: async () => HELD, sleep: async (ms) => { clock += ms; }, pauses: made.pauses, run: async () => ({ state: "not-run", reason: "a test's run" }) });
  assert.equal((clock - due.opening) / 60_000, 120);
  assert.match((await due.history.read()).at(-1).reason, /^no quiet box: .*\b2 of the 2\b.*\bstill run/);
});

test("8.59 a benchmark is SlopCodeBench's slop-code run, run directly, by its Python or through uv, and is named with its processes' pids, alone or among lanes", async () => {
  const forms = [
    [1287686, BENCHMARK],
    [4101, `   4101 ${VENV}/slop-code run --agent agent.yaml`],
    [4103, "   4103 slop-code run"],
    [4105, "   4105 /usr/bin/python3.12 /home/u/bench/.venv/bin/slop-code run --model x"],
    [4107, "   4107 python3 .venv/bin/slop-code run"],
    [4109, "   4109 uv run slop-code run --agent agent.yaml"],
    [4111, "   4111 /home/u/.local/bin/uv run slop-code run"],
  ];
  for (const [pid, row] of forms) {
    const found = await lagBox.benchmarkRunning({ processes: listing([...LANES, row]) });
    assert.match(found ?? "", /SlopCodeBench/, `${row.trim()}: a benchmark, named`);
    assert.equal(found, `SlopCodeBench, pid ${pid}`, `${row.trim()}: the one process, named`);
    assert.match(found, new RegExp(`\\b${pid}\\b`), `${row.trim()}: naming its pid`);
    for (const lane of [201, 203, 205, 207]) assert.doesNotMatch(found, new RegExp(`\\b${lane}\\b`), `pid ${lane} is a lane's engine, not the benchmark`);
  }
  const all = await lagBox.benchmarkRunning({ processes: listing(forms.map(([, row]) => row)) });
  for (const [pid] of forms) assert.match(all ?? "", new RegExp(`\\b${pid}\\b`), `of several processes, pid ${pid} is named too`);
  assert.equal(all, "SlopCodeBench, pids 1287686, 4101, 4103, 4105, 4107, 4109, 4111");
});

test("8.59 an agent engine whose prompt names the command, and a program that only holds its words or is another slop-code command, are no benchmark", async () => {
  const rows = [
    ...LANES,
    "    209 grep -r slop-code run /home/u/storytree-experiments",
    `    211 ${VENV}/python .venv/bin/slop-code metrics outputs/run-1`,
    "    213 uv run pytest tests/slop-code",
    "    215 /usr/bin/python3 notes.py slop-code run",
    "    217 /usr/bin/slop-code-report run",
    "    219 vim /home/u/notes/slop-code run",
  ];
  for (const row of rows) assert.equal(await lagBox.benchmarkRunning({ processes: listing([row]) }), undefined, row.trim());
  assert.equal(await lagBox.benchmarkRunning({ processes: listing(rows) }), undefined, "all of them together");
  assert.equal(await lagBox.benchmarkRunning({ processes: listing([]) }), undefined, "no processes");
});

const unwritable = (box) => pausesIn(path.join(box, "no-such-folder"));
const ended = (ticking) => ticking.then(() => "ended", (error) => error.message);

test("8.59, 8.49 a lag window with work due that opens beside a running benchmark records NOT RUN naming it and ends at once, writing no pause, reading no quiet and starting no comparison; one with nothing due records nothing", async (t) => {
  const { commits, box } = windowBox(t, 2);
  const { history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  const events = [];
  const opened = [];
  const said = [];
  const window = () => ended(runTick([], { box, home: box, open: (use) => use(history, noLibrary(opened)), log: (line) => said.push(line), owners: Object.fromEntries(NAMES.map((action) => [action, "contract_test"])), benchmark: async () => "SlopCodeBench, pid 1287686", quiet: async () => void events.push("quiet"), sleep: async () => void events.push("sleep"), pauses: unwritable(box), run: async () => (events.push("run"), { state: "not-run", reason: "a test's run" }) }));
  assert.equal(await window(), "ended", "no pause is written at any moment: the pause files' folder is missing, so writing one would fail the window");
  assert.deepEqual({ events, opened }, { events: [], opened: [] }, "no quiet read, no wait, no comparison, no verdict minted");
  const last = (await history.read()).at(-1);
  assert.deepEqual([last.purpose, last.state, last.reason], ["tick", "not-run", "a benchmark is running: SlopCodeBench, pid 1287686"]);
  assert.equal(said.at(-1), "lag:box: a benchmark is running: SlopCodeBench, pid 1287686", "tick.log says why the window ended");

  await measured(history, commits[2], commits[1]);
  const before = await history.read();
  assert.equal(await window(), "ended");
  assert.deepEqual(await history.read(), before, "main is measured: a benchmark beside a window with nothing due records nothing");
});

test("8.59 a lag window given no benchmark of its own looks at the box's processes, as ps lists them, and ends beside SlopCodeBench", { skip: process.platform === "win32" ? "platform:posix: the fake ps is a shell script, and only the Mint box lists processes" : false }, async (t) => {
  const { commits, box } = windowBox(t, 2);
  const { history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  const bin = mkdtempSync(path.join(tmpdir(), "lag-box-bin-"));
  writeFileSync(path.join(bin, "ps"), `#!/bin/sh\ncat <<'ROWS'\n${[...LANES, BENCHMARK].join("\n")}\nROWS\n`);
  chmodSync(path.join(bin, "ps"), 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previous}`;
  t.after(async () => {
    process.env.PATH = previous;
    await removeTemp(bin);
  });
  const asked = [];
  const outcome = await ended(lagBox.tick([], { box, home: box, open: (use) => use(history, noLibrary()), log: () => {}, owners: {}, quiet: async () => undefined, sleep: async () => {}, pauses: unwritable(box), run: async (comparison) => (asked.push(comparison), { state: "not-run", reason: "a test's run" }) }));
  assert.equal(outcome, "ended", "no pause is written");
  assert.deepEqual(asked, []);
  const last = (await history.read()).at(-1);
  assert.deepEqual([last.purpose, last.state], ["tick", "not-run"]);
  assert.match(last.reason, /^a benchmark is running: .*SlopCodeBench.*\b1287686\b/);
});

test("8.59, 8.50 a lag window beside only lanes, one naming slop-code run in its prompt, finds no benchmark: it holds the box, waits for quiet and measures", async (t) => {
  const { commits, box, pauses } = windowBox(t, 2);
  const { history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  let rows = LANES;
  const processes = async () => listing(rows)();
  const looked = [];
  const held = [];
  const asked = [];
  await runTick([], { box, home: box, open: (use) => use(history, noLibrary()), log: () => {}, owners: {}, benchmark: async () => {
    const found = await lagBox.benchmarkRunning({ processes });
    looked.push(found);
    return found;
  }, quiet: () => lagBox.boxBusy({ home: box, processes, load: async () => ({ cores: 12, load1: 0 }) }), sleep: async () => { held.push(existsSync(pauses[0])); rows = []; }, pauses, run: async (comparison) => (asked.push(comparison.purpose), { state: "not-run", reason: "a test's run" }) });
  assert.deepEqual({ looked, held, asked }, { looked: [undefined], held: [true], asked: ["measure"] });
});

test("8.59 only a lag window's opening looks for a benchmark: one that starts after it does not end the window", async (t) => {
  const { commits, box, pauses } = windowBox(t, 3);
  const { history } = await lagHistory(t);
  await measured(history, commits[1], commits[0]);
  let looks = 0;
  const asked = [];
  await runTick([], { box, home: box, open: (use) => use(history, noLibrary()), log: () => {}, owners: {}, benchmark: async () => ((looks += 1) === 1 ? undefined : "SlopCodeBench, pid 1287686"), quiet: async () => undefined, sleep: async () => {}, pauses, run: async (comparison) => (asked.push(comparison.purpose), asked.length === 1 ? { state: "done", rows: catalogueRows(NAMES) } : { state: "not-run", reason: "the test's own stop" }) });
  assert.deepEqual({ looks, asked }, { looks: 1, asked: ["measure", "confirm"] });
});

const UNIT = "storytree-lag-box.service";
const START = ["--user", "start", "--no-block", UNIT];
const fakeSystemd = ({ state = "inactive", load = "loaded", refuses = {} } = {}) => {
  const calls = [];
  const systemctl = async (args) => {
    calls.push(args);
    const verb = args.find((arg) => !arg.startsWith("-"));
    if (refuses[verb] !== undefined) throw Object.assign(new Error(`Command failed: systemctl ${args.join(" ")}`), { stderr: `${refuses[verb]}\n` });
    if (verb === "start") return "";
    if (verb !== "show") throw new Error(`the test's systemd knows no ${args.join(" ")}`);
    const ours = args.includes("--user") && args.includes(UNIT);
    const all = { ActiveState: ours ? state : "inactive", LoadState: load };
    const wanted = args.flatMap((arg, at) => (arg === "-p" || arg === "--property" ? args[at + 1].split(",") : /^(-p|--property=)./.test(arg) ? arg.replace(/^(-p|--property=)/, "").split(",") : []));
    const shown = Object.entries(all).filter(([key]) => wanted.length === 0 || wanted.includes(key));
    return shown.map(([key, value]) => (args.includes("--value") ? `${value}\n` : `${key}=${value}\n`)).join("");
  };
  return { systemctl, calls, starts: () => calls.filter((args) => args.includes("start")) };
};

test("8.58 pnpm lag:box start asks systemd to start the lag window's service without waiting for it and says where to follow it, a window that failed before being no hindrance", async () => {
  for (const state of ["inactive", "failed"]) {
    const systemd = fakeSystemd({ state });
    const said = [];
    await lagBox.startWindow({ systemctl: systemd.systemctl, say: (line) => said.push(line) });
    assert.deepEqual(systemd.starts(), [START], `${state}: started once, not waited for`);
    assert.match(said.join("\n"), /lag-box[\\/]tick\.log/, `${state}: says where to follow it`);
  }
});

test("8.58 pnpm lag:box start leaves a window already going alone and says it is already going", async () => {
  const systemd = fakeSystemd({ state: "activating" });
  const said = [];
  await lagBox.startWindow({ systemctl: systemd.systemctl, say: (line) => said.push(line) });
  assert.deepEqual(systemd.starts(), []);
  assert.match(said.join("\n"), /already going/);
});

test("8.58 pnpm lag:box start on a box where the service cannot be started is refused with systemd's reason and the install command", async () => {
  const missing = `Failed to start ${UNIT}: Unit ${UNIT} not found.`;
  const noBus = "Failed to connect to bus: No medium found";
  for (const [reason, box] of [[missing, { load: "not-found", refuses: { start: missing } }], [noBus, { refuses: { show: noBus, start: noBus } }]]) {
    const said = [];
    await assert.rejects(async () => lagBox.startWindow({ systemctl: fakeSystemd(box).systemctl, say: (line) => said.push(line) }), (error) => {
      assert.ok(error.message.includes(reason), `${error.message}\nshould carry: ${reason}`);
      assert.match(error.message, /pnpm lag:box install/);
      return true;
    });
    assert.doesNotMatch(said.join("\n"), /tick\.log/, "nothing to follow is named for a window that did not start");
  }
});

test("8.58 the command pnpm lag:box start runs systemctl to start the service and prints where to follow it, and exits failing with systemd's reason and the install command when it cannot", { skip: process.platform === "win32" ? "platform:posix: the fake systemctl is a shell script, and only the Mint box has systemd" : false }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "lag-box-systemd-"));
  t.after(() => removeTemp(dir));
  const calls = path.join(dir, "calls");
  const run = (start) => {
    writeFileSync(calls, "");
    writeFileSync(path.join(dir, "systemctl"), `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in\n  *show*--value*|*--value*show*) echo inactive ;;\n  *show*) echo ActiveState=inactive ;;\n  *) ${start} ;;\nesac\n`);
    chmodSync(path.join(dir, "systemctl"), 0o755);
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, XDG_RUNTIME_DIR: dir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(dir, "no-bus")}` };
    const ran = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("lag-box.mjs", import.meta.url)), "start"], { cwd: fileURLToPath(new URL("..", import.meta.url)), env, encoding: "utf8", timeout: 60_000 });
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, calls: readFileSync(calls, "utf8").split("\n").filter(Boolean) };
  };

  const started = run("exit 0");
  assert.equal(started.status, 0, started.stderr);
  assert.deepEqual(started.calls.filter((line) => line.split(" ").includes("start")), [START.join(" ")]);
  assert.match(started.stdout, /lag-box\/tick\.log/);

  const refused = run(`echo 'Failed to start ${UNIT}: Unit ${UNIT} not found.' >&2; exit 5`);
  assert.equal(refused.status, 1, refused.stdout);
  assert.ok(refused.stderr.includes(`Unit ${UNIT} not found.`), refused.stderr);
  assert.match(refused.stderr, /pnpm lag:box install/);
});

test("8.12 pnpm lag:box keeps each action's baseline at the last commit it was within the margin: a slowdown counts once a second run agrees, the baseline does not move over it, and a re-baseline moves it with its reason", () => {
  seq = 0;
  const history = [done("measure", "m1", "m0")];
  history.push(done("measure", "m4", "m1", ["close-panel"]));
  let state = actionStates({ history, actions: ACTIONS, log: LOG });
  assert.equal(state["open-smallest-island"].baseline, "m4", "within the margin: the baseline moves to the commit measured");
  assert.equal(state["close-panel"].baseline, "m1", "slower once: the baseline stays");
  assert.equal(state["close-panel"].slowdown, undefined, "one run is not a slowdown");
  assert.equal(state["close-panel"].suspect, "m4");
  assert.deepEqual(decide({ history, main: main(4), actions: ACTIONS, log: LOG }).comparisons, [{ purpose: "confirm", head: "m4", against: "m1", actions: ["close-panel"] }], "a second run is asked for, though main has not moved");

  const once = [...history, done("confirm", "m4", "m1", [], ["close-panel"])];
  state = actionStates({ history: once, actions: ACTIONS, log: LOG });
  assert.equal(state["close-panel"].slowdown, undefined, "the second run disagrees: no slowdown");
  assert.equal(state["close-panel"].baseline, "m4");

  history.push(done("confirm", "m4", "m1", ["close-panel"], ["close-panel"]));
  state = actionStates({ history, actions: ACTIONS, log: LOG });
  assert.deepEqual({ ...state["close-panel"].slowdown, pr: undefined }, { baseline: "m1", at: "m4", lo: "m1", hi: "m4", beneath: "m1", culprit: undefined, between: ["m2", "m3"], pr: undefined }, "the second run agrees: a slowdown, the merges between it and its baseline to halve");
  history.push(done("measure", "m6", "m4", [], ["open-smallest-island", "open-largest-island"]), done("measure", "m6", "m1", ["close-panel"], ["close-panel"]));
  state = actionStates({ history, actions: ACTIONS, log: LOG });
  assert.equal(state["close-panel"].baseline, "m1", "still slower: the baseline does not move forward over the slowdown");
  assert.equal(state["open-largest-island"].baseline, "m6");
  assert.deepEqual(decide({ history: history.concat({ seq: 98, purpose: "bisect", head: "m3", against: "m1", actions: ["close-panel"], state: "done", rows: verdicts(["close-panel"]) }, { seq: 99, purpose: "bisect", head: "m3", against: "m1", actions: ["close-panel"], state: "done", rows: verdicts(["close-panel"]) }, { seq: 100, purpose: "bisect", head: "m2", against: "m1", actions: ["close-panel"], state: "done", rows: verdicts() }, ...[101, 102].map((one) => ({ seq: one, purpose: "bisect", head: "m3", against: "m2", actions: ["close-panel"], state: "done", rows: verdicts(["close-panel"]) }))), main: main(7), actions: ACTIONS, log: LOG }).comparisons,
    [{ purpose: "measure", head: "m7", against: "m6", actions: ["open-smallest-island", "open-largest-island"] }, { purpose: "measure", head: "m7", against: "m1", actions: ["close-panel"] }], "each action is measured against its own baseline");

  history.push({ seq: ++seq, purpose: "rebaseline", head: "m6", against: null, actions: ["close-panel"], state: "done", reason: "the panel's new shadow is worth 60 ms" });
  state = actionStates({ history, actions: ACTIONS, log: LOG });
  assert.equal(state["close-panel"].baseline, "m6", "a re-baseline moves it");
  assert.equal(state["close-panel"].slowdown, undefined);
  assert.equal(state["close-panel"].rebaselined.reason, "the panel's new shadow is worth 60 ms", "with its reason written down");
  history.push(done("measure", "m8", "m6", [], null));
  assert.equal(actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"].baseline, "m8", "back within the margin, the baseline moves on");
});

test("8.12 pnpm lag:box re-baselines an action whose baseline is not in main's history on main's parent, with that reason, and measures it this tick, though main is measured", () => {
  seq = 0;
  const history = [done("measure", "x1", "x0", [], ["open-smallest-island", "close-panel"]), done("measure", "m5", "m4", [], ["open-largest-island"]), done("measure", "m5", "x1", ["close-panel"], ["close-panel"])];
  const next = decide({ history, main: main(5), actions: ACTIONS, log: LOG });
  assert.deepEqual(next.rebaselines.map(({ action, head }) => [action, head]), [["open-smallest-island", "m4"], ["close-panel", "m4"]], "each action measured against a commit main does not hold gets main's parent");
  assert.match(next.rebaselines[0].reason, /baseline x1 is not in main's history/, "the reason names the lost commit");
  assert.equal(next.why, "main (m5) is measured; 2 action(s) re-baselined on m4", "tick.log says what it re-baselined");
  assert.deepEqual(next.comparisons, [{ purpose: "measure", head: "m5", against: "m4", actions: ["open-smallest-island", "close-panel"] }], "measured against it now, though main is measured; no second run against the lost baseline");
  const after = [...history, ...next.rebaselines.map(({ action, head, reason }) => ({ seq: ++seq, purpose: "rebaseline", head, against: null, actions: [action], state: "done", reason })), { seq: ++seq, ...next.comparisons[0], state: "done", rows: verdicts() }];
  const state = actionStates({ history: after, actions: ACTIONS, log: LOG });
  assert.deepEqual(ACTIONS.map((action) => state[action].baseline), ["m5", "m5", "m5"], "measured against a baseline that exists, each moves on");
  const settled = decide({ history: after, main: main(5), actions: ACTIONS, log: LOG });
  assert.deepEqual([settled.comparisons, settled.rebaselines], [[], []], "once re-baselined, nothing more to do");
  assert.equal(settled.why, "main (m5) is measured");
});

test("8.34 a lag window measures first the comparison whose actions were read longest ago, so a window that ends after its first comparison starves no action measured against an older baseline", () => {
  seq = 0;
  const history = [done("measure", "m1", "m0"), done("measure", "m4", "m1", ["close-panel"]), done("confirm", "m4", "m1", ["close-panel"], ["close-panel"]),
    done("bisect", "m3", "m1", ["close-panel"], ["close-panel"]), done("bisect", "m3", "m1", ["close-panel"], ["close-panel"]), done("bisect", "m2", "m1", [], ["close-panel"]),
    done("bisect", "m3", "m2", ["close-panel"], ["close-panel"]), done("bisect", "m3", "m2", ["close-panel"], ["close-panel"]),
    done("measure", "m6", "m4", [], ["open-smallest-island", "open-largest-island"]), done("measure", "m7", "m6", [], ["open-smallest-island", "open-largest-island"])];
  assert.deepEqual(decide({ history, main: main(8), actions: ACTIONS, log: LOG }).comparisons,
    [{ purpose: "measure", head: "m8", against: "m1", actions: ["close-panel"] }, { purpose: "measure", head: "m8", against: "m7", actions: ["open-smallest-island", "open-largest-island"] }],
    "close-panel, last read by its bisect, is measured against its baseline before the actions the last tick measured");
  history.push(done("measure", "m8", "m1", ["close-panel"], ["close-panel"]));
  assert.deepEqual(decide({ history, main: main(9), actions: ACTIONS, log: LOG }).comparisons.map(({ actions }) => actions),
    [["open-smallest-island", "open-largest-island"], ["close-panel"]], "once measured, it waits its turn behind the actions the tick before left out");
});

test("8.43 a lag window that ends after measuring main for some actions measures the rest at that main against their baselines next, and calls main measured only once each action has a measure at it or it ended NOT RUN three times", () => {
  seq = 0;
  const history = [done("measure", "m1", "m0"), done("measure", "m4", "m1", [], ["open-smallest-island", "open-largest-island"]), done("measure", "m6", "m1", [], ["close-panel"])];
  const next = decide({ history, main: main(6), actions: ACTIONS, log: LOG });
  assert.deepEqual(next.comparisons, [{ purpose: "measure", head: "m6", against: "m4", actions: ["open-smallest-island", "open-largest-island"] }], "only the actions not yet measured at m6, against their baseline");
  assert.equal(next.why, "main (m6) is measured for 1 of 3 action(s); measuring the rest");
  const failed = (n) => ({ seq: ++seq, ...next.comparisons[0], state: "not-run", reason: `passed its limit ${n}` });
  const tried = [...history, failed(1), failed(2)];
  assert.equal(decide({ history: tried, main: main(6), actions: ACTIONS, log: LOG }).comparisons.length, 1, "the rest ended NOT RUN twice: tried once more");
  tried.push(failed(3));
  assert.deepEqual(decide({ history: tried, main: main(6), actions: ACTIONS, log: LOG }).comparisons, [], "three NOT RUN in a row at m6: it waits for main to move");
  history.push(done("measure", "m6", "m4", [], ["open-smallest-island", "open-largest-island"]));
  const settled = decide({ history, main: main(6), actions: ACTIONS, log: LOG });
  assert.deepEqual([settled.comparisons, settled.why], [[], "main (m6) is measured"], "each action measured at m6: main is measured");
});

test("8.13 pnpm lag:box halves the merges between a slowdown's baseline and where it was seen, and names the pull request that slowed the action", () => {
  seq = 0;
  const history = [done("measure", "m8", "m7"), done("measure", "m16", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"])];
  const slowedBy = "m9";
  const isSlow = (commit) => Number(commit.slice(1)) >= Number(slowedBy.slice(1));
  const asked = [];
  const cleared = ["m8"];
  for (let step = 0; step < 10; step += 1) {
    const next = decide({ history, main: main(16), actions: ACTIONS, log: LOG }).comparisons;
    if (next.length === 0 || next[0].purpose !== "bisect") break;
    const [ask] = next;
    assert.ok(cleared.includes(ask.against), `every step is measured against the baseline or a commit that read the same: ${ask.head} against ${ask.against}`);
    if (!isSlow(ask.head)) cleared.push(ask.head);
    assert.deepEqual(ask.actions, ["close-panel"], "and only the slowed action");
    asked.push(ask.head);
    history.push(done("bisect", ask.head, ask.against, isSlow(ask.head) ? ["close-panel"] : [], ask.actions));
  }
  assert.ok(new Set(asked).size <= Math.ceil(Math.log2(8)) + 1, `halving, not one by one: ${asked.join(", ")}`);
  const { slowdown } = actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"];
  assert.equal(slowdown.culprit, "m9");
  assert.equal(slowdown.pr, 109, "the merge's pull request is named");
  assert.deepEqual(decide({ history, main: main(16), actions: ACTIONS, log: LOG }).comparisons, [], "named: the runner waits for the next merge");
});

test("8.13 pnpm lag:box confirms a slower bisect step with a second run of the same commit against the baseline before it names a culprit: a slower reading the second run does not repeat reads same", () => {
  seq = 0;
  const history = [done("measure", "m8", "m7"), done("measure", "m16", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"])];
  const ask = () => decide({ history, main: main(16), actions: ACTIONS, log: LOG }).comparisons;
  assert.deepEqual(ask(), [{ purpose: "bisect", head: "m12", against: "m8", actions: ["close-panel"] }]);
  history.push(done("bisect", "m12", "m8", ["close-panel"], ["close-panel"]));
  assert.equal(actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"].slowdown.hi, "m16", "one slower step does not move the halving");
  assert.deepEqual(ask(), [{ purpose: "bisect", head: "m12", against: "m8", actions: ["close-panel"] }], "the same commit is run again against the baseline");
  history.push(done("bisect", "m12", "m8", [], ["close-panel"]));
  const { slowdown } = actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"];
  assert.deepEqual([slowdown.lo, slowdown.hi, slowdown.culprit], ["m12", "m16", undefined], "unconfirmed, it reads same: no culprit, and the halving moves on past it");
  for (let step = 0; step < 10 && ask()[0]?.purpose === "bisect"; step += 1) {
    const [next] = ask();
    history.push(done("bisect", next.head, next.against, Number(next.head.slice(1)) >= 14 ? ["close-panel"] : [], next.actions));
  }
  assert.equal(actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"].slowdown.pr, 114, "the pull request that slowed it is named, not the noisy one");
});

test("8.13 pnpm lag:box names a pull request only from its own commit's slower reading that a second run agrees with: a suspect confirmed on a newer main is run again itself, and a slowdown no single commit repeats is dropped", () => {
  seq = 0;
  const history = [done("measure", "m8", "m7"), done("measure", "m12", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"])];
  const ask = () => decide({ history, main: main(16), actions: ACTIONS, log: LOG }).comparisons;
  const named = () => actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"].slowdown?.culprit;
  assert.deepEqual(ask(), [{ purpose: "bisect", head: "m12", against: "m8", actions: ["close-panel"] }], "the suspect's own commit is run again first");
  history.push(done("bisect", "m12", "m8", [], ["close-panel"]));
  assert.equal(named(), undefined, "its slower reading not repeated, m12 is not named");
  assert.deepEqual(ask(), [{ purpose: "bisect", head: "m16", against: "m8", actions: ["close-panel"] }], "then the commit the second run read slower");
  history.push(done("bisect", "m16", "m8", [], ["close-panel"]));
  const state = actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"];
  assert.deepEqual([state.slowdown, state.baseline], [undefined, "m8"], "no commit read slower twice: no slowdown, the baseline where it was");
  assert.deepEqual(ask(), [{ purpose: "measure", head: "m16", against: "m12", actions: ["open-smallest-island", "open-largest-island"] }], "and nothing is halved: only the actions its confirm left unread at m16 are measured");

  seq = 0;
  history.splice(0, history.length, done("measure", "m8", "m7"), done("measure", "m12", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"]), done("bisect", "m10", "m8", [], ["close-panel"]), done("bisect", "m11", "m8", [], ["close-panel"]));
  assert.equal(named(), undefined, "every step below it read same, but its own reading was never repeated");
  assert.match(statusText({ history, actions: ACTIONS, log: LOG }), /close-panel\s+baseline m8\s+SLOWER since m16: running m12, slower once, again/);
  assert.deepEqual(ask(), [{ purpose: "bisect", head: "m12", against: "m8", actions: ["close-panel"] }]);

  seq = 0;
  history.splice(0, history.length, done("measure", "m8", "m7"), done("measure", "m12", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"]));
  for (let step = 0; step < 10 && ask()[0]?.purpose === "bisect"; step += 1) {
    const [next] = ask();
    history.push(done("bisect", next.head, next.against, Number(next.head.slice(1)) >= 12 ? ["close-panel"] : [], next.actions));
  }
  assert.deepEqual([named(), actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"].slowdown.pr], ["m12", 112]);
});

const reading = (times) => ({ head, against }) => {
  const [mine, theirs] = [times(head), times(against)];
  return mine - theirs > 50 && mine - theirs > theirs * 0.2 ? ["close-panel"] : [];
};
const halveWith = (history, read) => {
  for (let step = 0; step < 20; step += 1) {
    const [ask] = decide({ history, main: main(16), actions: ACTIONS, log: LOG }).comparisons;
    if (ask?.purpose !== "bisect") return;
    history.push(done("bisect", ask.head, ask.against, read(ask), ask.actions));
  }
  assert.fail("the halving did not end");
};

test("8.13 pnpm lag:box judges each bisect step by the commits that bound it, measured side by side, so a baseline whose re-measure swings names no merge while the commits under test read flat", () => {
  seq = 0;
  const baseline = [425, 462, 358, 372, 386, 365];
  const commits = [471, 533, 464, 472, 539, 483];
  let b = 0;
  let c = 0;
  const times = (commit) => (commit === "m8" ? baseline[b++ % baseline.length] : commits[c++ % commits.length]);
  const history = [done("measure", "m8", "m7"), done("measure", "m16", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"])];
  const asked = [];
  halveWith(history, (ask) => (asked.push(`${ask.head} against ${ask.against}`), reading(times)(ask)));
  const { slowdown } = actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"];
  assert.equal(slowdown.culprit, undefined, `no merge is named from the baseline's swing: ${asked.join(", ")}`);
});

test("8.13 pnpm lag:box says a slowdown crept in across its range, naming the range, when the range's ends differ past the margin but no adjacent pair of merges does", () => {
  seq = 0;
  const times = (commit) => 400 * 1.05 ** (Number(commit.slice(1)) - 8);
  const history = [done("measure", "m8", "m7"), done("measure", "m16", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"])];
  halveWith(history, reading(times));
  const { slowdown } = actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"];
  assert.equal(slowdown.culprit, undefined, "no merge is named");
  assert.deepEqual(slowdown.crept, { from: "m8", to: "m16", prs: [109, 116] }, "it crept in across the merges after its baseline up to where it was seen");
  assert.match(statusText({ history, actions: ACTIONS, log: LOG }), /close-panel\s+baseline m8\s+SLOWER since m16: crept in across 8 merge\(s\) after m8, #109-#116, none slower than its parent/);
  const minted = lagVerdicts({ history, actions: ACTIONS, log: LOG, owners: OWNERS, ran: [history.at(-1).seq] });
  assert.equal(minted.get("contract-close").note, "close-panel slower since m16 against its baseline m8, crept in across 8 merge(s) after m8, #109-#116, none slower than its parent", "the verdict names the range, not a merge");
  assert.deepEqual(decide({ history, main: main(16), actions: ACTIONS, log: LOG }).comparisons, [], "the range named: the runner waits for the next merge");
  const direct = LOG.map((entry) => ({ ...entry, subject: "a commit pushed to main" }));
  assert.match(statusText({ history, actions: ACTIONS, log: direct }), /SLOWER since m16: crept in across 8 merge\(s\) after m8, none slower than its parent/, "commits no pull request merged are named by the range alone");

  seq = 0;
  const stepped = (commit) => (Number(commit.slice(1)) >= 14 ? 600 : 400);
  history.splice(0, history.length, done("measure", "m8", "m7"), done("measure", "m16", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"]));
  halveWith(history, reading(stepped));
  const named = actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"].slowdown;
  assert.deepEqual([named.culprit, named.pr, named.crept], ["m14", 114, undefined]);
  const last = history.filter((run) => run.purpose === "bisect").at(-1);
  assert.equal(last.against, "m13", "named only once it read slower than its own parent");
});

test("8.14 pnpm lag:box keeps the history in the library's server and prints, per action, its last runs, its baseline and any standing slowdown with its pull request", async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const project = `lag-box-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  try {
    const history = await openHistory(storytree, project);
    const started = await history.start({ purpose: "measure", head: "m8", against: "m7", actions: null });
    assert.deepEqual((await history.read()).map((row) => [row.purpose, row.head, row.state]), [["measure", "m8", "running"]], "a run is written as it starts, so another tick sees it going");
    await history.finish(started, { state: "done", rows: verdicts() });
    for (const [purpose, head, against, slower, actions] of [["measure", "m16", "m8", ["close-panel"], null], ["confirm", "m16", "m8", ["close-panel"], ["close-panel"]], ...["m12", "m10", "m9"].flatMap((head) => Array(2).fill(["bisect", head, "m8", ["close-panel"], ["close-panel"]]))]) {
      await history.finish(await history.start({ purpose, head, against, actions }), { state: "done", rows: verdicts(slower) });
    }
    await history.rebaseline({ action: "open-largest-island", head: "m16", reason: "a larger seed" });
    const read = await history.read();
    assert.equal(read.length, 10);
    assert.ok(read.every((row, at) => at === 0 || row.seq > read[at - 1].seq), "oldest first");
    const text = statusText({ history: read, actions: ACTIONS, log: LOG });
    assert.match(text, /close-panel\s+baseline m8\s+SLOWER since m16: pull request #109 \(m9\)/);
    assert.match(text, /open-largest-island\s+baseline m16\s+re-baselined at m16: a larger seed/);
    assert.match(text, /open-smallest-island\s+baseline m16\s+within the margin/);
    assert.match(text, /m9 against m8\s+bisect\s+slower/, "the action's last runs");
    const other = await openHistory(storytree, `${project}-other`);
    assert.deepEqual(await other.read(), [], "a project reads only its own runs");
    await history.forget();
  } finally {
    await storytree.close();
  }
});

test("8.14 a lag-box tick that cannot measure records itself NOT RUN with its cause, once however often it repeats, and pnpm lag:box prints the last measuring run's age and the last failure", async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const project = `lag-box-${randomBytes(4).toString("hex")}`;
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  const storytree = await connect({ url });
  try {
    const history = await openHistory(storytree, project);
    await history.finish(await history.start({ purpose: "measure", head: "m8", against: "m7", actions: null }), { state: "done", rows: verdicts() });
    const open = (use) => use(history, storytree);
    let clock = Date.parse("2026-10-12T04:37:00.000Z");
    const failing = () => assert.rejects(runTick([], { box, home: box, open, log: () => {}, now: () => new Date((clock += 15 * 60_000)), ...quietBox(box) }), /no measuring checkout at /, "the tick still fails, so tick.log keeps saying why");
    await failing();
    const first = (await history.read()).at(-1);
    for (let n = 0; n < 2; n += 1) await failing();
    const read = await history.read();
    assert.deepEqual(read.map((row) => [row.purpose, row.state]), [["measure", "done"], ["tick", "not-run"]], "one NOT RUN row for a failure however many ticks repeat it");
    assert.match(read[1].reason, /no measuring checkout at .*: run pnpm lag:box install/);
    assert.deepEqual([first.started, read[1].ended], ["2026-10-12T04:52:00.000Z", "2026-10-12T05:22:00.000Z"], "the row's end moves to the latest tick that failed");
    assert.equal(read[1].started, first.started, "its start stays at the first");
    assert.deepEqual(decide({ history: read, main: main(9), actions: ACTIONS, log: LOG }).comparisons, [{ purpose: "measure", head: "m9", against: "m8", actions: null }], "a tick that did not measure does not stand in for a measuring run");
    const now = new Date(Date.parse(read[0].ended) + 3 * 86_400_000 + 3_600_000);
    const text = statusText({ history: read, actions: ACTIONS, log: LOG, now });
    assert.ok(text.includes(`NOT RUN ${read[1].started.slice(0, 16)} to ${read[1].ended.slice(0, 16)}  tick: no measuring checkout at `), text);
    assert.match(text, /last measured .* \(3 days ago\)/);
    assert.match(text, /last failure .*: tick: no measuring checkout at /);
    const failingSince = [read[0], { ...read[1], started: "2026-10-20T00:00:00.000Z", ended: "2026-10-23T00:00:00.000Z" }];
    assert.match(statusText({ history: failingSince, actions: ACTIONS, log: LOG, now: new Date(Date.parse(read[0].ended) + 10 * 86_400_000) }), /last measured .* \(10 days ago\)/, "a tick that did not measure is not the last measuring run");
    await history.forget();
  } finally {
    await storytree.close();
    await removeTemp(box);
  }
});

test("8.19 a lag-box tick that cannot measure, six days after the last measuring run, marks each budget contract it owns not re-run, once; within six days its verdict stands", async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  try {
    const history = await openHistory(storytree, name);
    const lib = await storytree.openProject(name);
    try {
      const story = await lib.addStory({ title: "The forest" });
      const capability = await lib.addCapability({ story: story.id, title: "4 · Drill-down" });
      await lib.setProposed(capability.id, false);
      const contract = await lib.addContract({ capability: capability.id, title: "4.16 · Opening an island answers within 100 ms" });
      await history.finish(await history.start({ purpose: "measure", head: "m8", against: "m7", actions: null }), { state: "done", rows: verdicts() });
      await recordLagVerdicts(lib, new Map([[contract.id, { state: "passing", note: "open-largest-island within the margin of its baseline m7" }]]), { commit: "m8", evidence: "pnpm lag:box, run 1" });
      const measured = Date.parse((await history.read())[0].ended);
      const owners = Object.fromEntries(ACTIONS.map((action) => [action, contract.id]));
      const said = [];
      const failingAt = (ms) => assert.rejects(runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), now: () => new Date(measured + ms), project: name, owners, ...quietBox(box) }), /no measuring checkout at /);
      const marked = () => said.filter((line) => line.includes("marked not re-run"));

      await failingAt(5 * 86_400_000);
      assert.equal((await contractHealth(lib).health(contract.id)).verified.state, "passing", "a tick that fails five days after the last measuring run leaves its verdict standing");
      await failingAt(6 * 86_400_000 - 60_000);
      assert.equal((await contractHealth(lib).health(contract.id)).verified.state, "passing", "and one a minute short of six days");

      await failingAt(6 * 86_400_000);
      const stale = (await contractHealth(lib).health(contract.id)).verified;
      assert.deepEqual({ state: stale.state, by: stale.by, was: stale.was?.state }, { state: "not-checked", by: "lag run", was: "passing" });
      assert.match(stale.note, /not re-run at commit m8: NOT RUN: not measured since .* \(6 days\): no measuring checkout at /);
      assert.equal((await contractHealth(lib).projectTree()).stories[0].capabilities[0].why?.reason, "not re-run", "the capability reaches the health worklist as not re-run");
      assert.deepEqual(marked(), ["lag:box: 1 lag verdict(s) not renewed for six days, marked not re-run"], "tick.log says what it marked");

      await failingAt(7 * 86_400_000);
      assert.equal((await contractHealth(lib).health(contract.id)).verified.at, stale.at, "a later failing tick does not write it again");
      assert.equal(marked().length, 1, "nor says it again");
    } finally {
      await lib.close();
    }
    await history.forget();
  } finally {
    await storytree.close();
    await removeTemp(box);
    await dropTestDatabases([`storytree_${name}`]);
  }
});

async function staleByWindows(t, { window: blocked, reason, opening = [] }) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const { commits, box, pauses } = windowBox(t, 2);
  const [m0, m1] = commits;
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  try {
    const history = await openHistory(storytree, name);
    const lib = await storytree.openProject(name);
    try {
      const story = await lib.addStory({ title: "The forest" });
      const capability = await lib.addCapability({ story: story.id, title: "4 · Drill-down" });
      await lib.setProposed(capability.id, false);
      const contract = await lib.addContract({ capability: capability.id, title: "4.16 · Opening an island answers within 100 ms" });
      await history.finish(await history.start({ purpose: "measure", head: m1, against: m0, actions: null }), { state: "done", rows: verdicts() });
      await recordLagVerdicts(lib, new Map([[contract.id, { state: "passing", note: "within the margin of its baseline" }]]), { commit: m1, evidence: "pnpm lag:box, run 1" });
      const measuredAt = Date.parse((await history.read())[0].ended);
      const said = [];
      let started = 0;
      const windowAt = async (ms) => {
        let clock = measuredAt + ms;
        await runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), now: () => new Date(clock), project: name, owners: Object.fromEntries(ACTIONS.map((action) => [action, contract.id])), sleep: async (wait) => { clock += wait; }, pauses, run: async () => ((started += 1), { state: "not-run", reason: "a test's run" }), ...blocked });
      };
      const marked = () => said.filter((line) => line.includes("marked not re-run"));
      const day = 86_400_000;

      for (const ms of [5 * day, ...opening]) {
        await windowAt(ms);
        assert.equal((await contractHealth(lib).health(contract.id)).verified.state, "passing", `a window that records its reason ${ms / day} days after the last measuring run opens leaves its verdict standing`);
      }

      await windowAt(6 * day);
      const stale = (await contractHealth(lib).health(contract.id)).verified;
      assert.deepEqual({ state: stale.state, by: stale.by, was: stale.was?.state }, { state: "not-checked", by: "lag run", was: "passing" });
      assert.match(stale.note, new RegExp(`not re-run at commit ${m1}: NOT RUN: not measured since .* \\(6 days\\): ${reason}`));
      assert.deepEqual(marked(), ["lag:box: 1 lag verdict(s) not renewed for six days, marked not re-run"], "tick.log says what it marked");

      await windowAt(7 * day);
      assert.equal((await contractHealth(lib).health(contract.id)).verified.at, stale.at, "a later such window does not write it again");
      assert.equal(marked().length, 1, "nor says it again");
      assert.equal(started, 0, "no window started a comparison");
    } finally {
      await lib.close();
    }
    await history.forget();
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
}

test("8.28 a lag window that got no quiet box, six days after the last measuring run, marks each budget contract it owns not re-run with that reason, once; within six days its verdict stands", async (t) => {
  const busy = "1 headless agent engine running, pid 4141";
  await staleByWindows(t, { window: { quiet: async () => busy }, reason: `no quiet box: ${busy}`, opening: [6 * 86_400_000 - 181 * 60_000] });
});

test("8.28, 8.59 a lag window ended by a running benchmark, six days after the last measuring run, marks each budget contract it owns not re-run with that reason, once; within six days its verdict stands", async (t) => {
  const running = "SlopCodeBench, pid 1287686";
  await staleByWindows(t, { window: { quiet: async () => undefined, benchmark: async () => running }, reason: `a benchmark is running: ${running}`, opening: [6 * 86_400_000 - 60_000] });
});

test("8.31 the bisect run that names the pull request behind a slowdown mints its contract failing again, the note naming that pull request; a bisect step that names nothing mints nothing", () => {
  seq = 0;
  const history = [done("measure", "m8", "m7"), done("measure", "m16", "m8", ["close-panel"]), done("confirm", "m16", "m8", ["close-panel"], ["close-panel"])];
  const minted = [];
  for (let step = 0; step < 10; step += 1) {
    const [ask] = decide({ history, main: main(16), actions: ACTIONS, log: LOG }).comparisons;
    if (ask?.purpose !== "bisect") break;
    const run = done("bisect", ask.head, ask.against, Number(ask.head.slice(1)) >= 9 ? ["close-panel"] : [], ask.actions);
    history.push(run);
    minted.push(lagVerdicts({ history, actions: ACTIONS, log: LOG, owners: OWNERS, ran: [run.seq] }));
  }
  assert.equal(actionStates({ history, actions: ACTIONS, log: LOG })["close-panel"].slowdown.pr, 109, "the halving named #109");
  assert.ok(minted.slice(0, -1).every((verdictsOf) => verdictsOf.size === 0), "the steps before the culprit mint nothing");
  const named = minted.at(-1);
  assert.deepEqual(states(named), { "contract-close": "failing" }, "only the slowed action's contract is minted");
  assert.equal(named.get("contract-close").note, "close-panel slower since m16 against its baseline m8, pull request #109");
});

test("8.31 a lag-box tick whose bisect names the pull request behind a slowdown adds one line naming it to each open increment linking the action's contract, and a later measure of the same slowdown adds it again to none", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const origin = gitCheckout(t);
  const merge = (n) => {
    origin.write("next.txt", `merge ${n}\n`);
    origin.git("add", "-A");
    origin.git("commit", "-qm", `Merge pull request #${n} from storytree-ai/branch`);
  };
  for (const n of [1, 2, 3]) merge(n);
  const [m0, m1, m2, m3] = origin.git("log", "--first-parent", "--format=%H", "HEAD").toString().trim().split("\n").reverse();
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  execFileSync("git", ["clone", "-q", "--", origin.root, path.join(box, "measure")]);
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  try {
    const history = await openHistory(storytree, name);
    const lib = await storytree.openProject(name);
    try {
      const story = await lib.addStory({ title: "The forest" });
      const capability = await lib.addCapability({ story: story.id, title: "4 · Drill-down" });
      await lib.setProposed(capability.id, false);
      const [contract, other] = [await lib.addContract({ capability: capability.id, title: "4.17 · Closing a panel answers within 100 ms" }), await lib.addContract({ capability: capability.id, title: "4.16 · Opening an island answers within 100 ms" })];
      const arc = await workRecords(lib).createArc({ title: "Lag", intent: "Undo slowdowns", endState: "None stands" });
      const park = (title, links) => workRecords(lib).addIncrement({ arc: arc.id, title, objective: "Closing a panel is quick again", body: "Parked from the lag run's failing note.", links });
      const [parked, unlinked, closed] = [await park("Find what slowed close-panel at #3", [contract.id]), await park("Something else", [other.id]), await park("An earlier try", [contract.id])];
      await workRecords(lib).closeIncrement(closed.id, { disposition: "withdrawn", note: "replaced" });
      const slower = [{ name: "close-panel", size: "standard", verdict: "slower", against: 100, this: 300 }];
      const record = async (purpose, head, against, rows, actions = null) => history.finish(await history.start({ purpose, head, against, actions }), { state: "done", rows });
      await record("measure", m1, m0, verdicts());
      await record("measure", m3, m1, slower);
      await record("confirm", m3, m1, slower, ["close-panel"]);
      await record("bisect", m2, m1, slower, ["close-panel"]);
      const said = [];
      const asked = [];
      const tickNow = () => runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), project: name, owners: { "close-panel": contract.id }, ...quietBox(box), run: async (comparison) => (asked.push(comparison), { state: "done", rows: slower }) });
      const body = async (increment) => (await lib.get(increment.id)).fields.body;

      await tickNow();
      assert.deepEqual(asked.map(({ purpose, head }) => [purpose, head]), [["bisect", m2]], "the tick runs m2's second bisect step");
      const verified = (await contractHealth(lib).health(contract.id)).verified;
      assert.equal(verified.state, "failing");
      assert.match(verified.note, new RegExp(`^close-panel slower since ${m3.slice(0, 8)} against its baseline ${m1.slice(0, 8)}, pull request #2,`));
      const named = (await history.read()).at(-1).seq;
      const line = `The lag run's bisect (run ${named}) names pull request #2 (${m2.slice(0, 8)}) as what slowed close-panel since ${m3.slice(0, 8)}.`;
      assert.equal(await body(parked), `Parked from the lag run's failing note.\n\n${line}`, "the open increment linking the contract is told");
      assert.equal(await body(unlinked), "Parked from the lag run's failing note.", "one linking another contract is not");
      assert.equal(await body(closed), "Parked from the lag run's failing note.", "nor a closed one");
      const told = () => said.filter((one) => one.includes("told which pull request"));
      assert.deepEqual(told(), ["lag:box: 1 open increment(s) told which pull request the bisect named"], "tick.log says how many it told");

      merge(4);
      await tickNow();
      assert.deepEqual(asked.at(-1).purpose, "measure", "main moved: the next tick measures it");
      assert.equal((await contractHealth(lib).health(contract.id)).verified.state, "failing", "the slowdown still stands");
      assert.equal(await body(parked), `Parked from the lag run's failing note.\n\n${line}`, "a later measure does not repeat the line");
      assert.equal(told().length, 1, "nor tick.log a second time");
    } finally {
      await lib.close();
    }
    await history.forget();
  } finally {
    await storytree.close();
    await removeTemp(box);
    await dropTestDatabases([`storytree_${name}`]);
  }
});

test("8.15 pnpm lag:box stops a run that passes its limit, records why, and leaves the heavy-run lease free", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-box-home-"));
  const heavyLock = heavyLockOf().file;
  const { tickets } = await leaseReader(t, home);
  const started = path.join(home, "started");
  const previous = { home: process.env.STORYTREE_HOME, password: process.env.PGPASSWORD };
  try {
    const credentials = configureLeaseHome(home);
    process.env.STORYTREE_HOME = home;
    process.env.PGPASSWORD = credentials.PGPASSWORD;
    const env = { ...process.env, STORYTREE_HOME: home, ...credentials };
    const timers = [];
    const running = runBounded(process.execPath, [heavyLock, "--", process.execPath, "-e", `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(started)}, 'started'); setInterval(() => {}, 1000)`], { cwd: home, env, limitMs: 30 * 60_000, log: () => {}, setTimer: (fire) => timers.push(fire) });
    await waitUntil(() => existsSync(started), 10_000, "the run to start under the heavy-run lease");
    const held = await tickets();
    timers[0]();
    const result = await running;
    assert.equal(result.timedOut, true);
    assert.match(result.reason, /passed its limit of 30 min/);
    await waitUntil(async () => (await tickets()).length === 0, 10_000, "the lease to be released");
    assert.deepEqual(held.map(({ heldAt }) => heldAt !== undefined), [true], "the bounded run held the shared lease");
    const quick = await runBounded(process.execPath, ["-e", "process.exit(3)"], { cwd: home, env, limitMs: 60_000, log: () => {} });
    assert.deepEqual({ timedOut: quick.timedOut, code: quick.code }, { timedOut: false, code: 3 });
  } finally {
    for (const [name, value] of [["STORYTREE_HOME", previous.home], ["PGPASSWORD", previous.password]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await removeTemp(home);
  }
});

test("8.15 a run that passed its limit is recorded NOT RUN with its reason, and one that ended done keeps none", async (t) => {
  const { history } = await lagHistory(t);
  const stopped = await history.start({ purpose: "measure", head: "m8", against: "m7", actions: null });
  await history.finish(stopped, { state: "not-run", reason: "passed its limit of 30 min" });
  const finished = await history.start({ purpose: "measure", head: "m9", against: "m8", actions: null });
  await history.finish(finished, { state: "done", rows: verdicts() });
  assert.deepEqual((await history.read()).map((row) => [row.head, row.state, row.reason]), [["m8", "not-run", "passed its limit of 30 min"], ["m9", "done", undefined]]);
});

test("8.15 a lag-box tick bounds its run at 90 minutes unless --limit-minutes says otherwise, so a measure of the whole catalogue on both seeds, quiet and under news, fits", () => {
  assert.equal(runLimitMs(["tick"]), 90 * 60_000);
  assert.equal(runLimitMs(["--limit-minutes", "120"]), 120 * 60_000);
});

test("8.20 pnpm lag:box install makes each checkout locked, and locks one it finds there unlocked, so the session worktree reaper leaves it", async () => {
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "lag-box-install-")));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    const origin = path.join(temp, "origin.git");
    const repo = path.join(temp, "repo");
    const box = path.join(temp, "box");
    git(temp, "init", "-q", "--bare", "-b", "main", origin);
    git(temp, "clone", "-q", "--", origin, repo);
    git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "start");
    git(repo, "push", "-q", "origin", "HEAD:main");
    git(repo, "worktree", "add", "-q", "--detach", path.join(box, "measure"), "origin/main");
    const setUp = [];
    makeCheckouts({ repo, box, say: () => {}, setUp: (tree) => setUp.push(tree) });
    const real = (tree) => realpathSync.native(tree);
    const locked = git(repo, "worktree", "list", "--porcelain").split("\n\n").filter((block) => /^locked/m.test(block)).map((block) => real(block.split("\n")[0].slice("worktree ".length)));
    assert.deepEqual(locked.sort(), [real(path.join(box, "measure")), real(path.join(box, "runner"))]);
    assert.deepEqual(setUp, [path.join(box, "runner")], "only the new checkout is installed");
    makeCheckouts({ repo, box, say: () => {}, setUp: (tree) => setUp.push(tree) });
    assert.equal(setUp.length, 1, "a reinstall over locked checkouts changes nothing");
  } finally {
    await removeTemp(temp);
  }
});

const OWNERS = { "open-smallest-island": "contract-open", "open-largest-island": "contract-open", "close-panel": "contract-close" };
const states = (verdictsOf) => Object.fromEntries([...verdictsOf].map(([contract, { state }]) => [contract, state]));

test("8.16 after each measuring run the box mints each budget contract's verdict: passing within the margin, nothing while a slower run waits for its second, failing once it agrees, not re-run when the action was NOT RUN; over a history with one noisy run no failing verdict is minted", () => {
  seq = 0;
  const history = [];
  const tick = (...runs) => {
    history.push(...runs);
    return lagVerdicts({ history, actions: ACTIONS, log: LOG, owners: OWNERS, ran: runs.map((run) => run.seq) });
  };
  const minted = [];
  const mint = (...runs) => {
    const verdictsOf = tick(...runs);
    minted.push(...verdictsOf.values());
    return verdictsOf;
  };
  assert.deepEqual(states(mint(done("measure", "m1", "m0"))), { "contract-open": "passing", "contract-close": "passing" });
  assert.deepEqual(states(mint(done("measure", "m4", "m1", ["close-panel"]))), { "contract-open": "passing" }, "one slower run: nothing minted for its contract until a second run says");
  assert.deepEqual(states(mint(done("confirm", "m4", "m1", [], ["close-panel"]))), { "contract-close": "passing" }, "the second run disagrees: the noisy run passes");
  assert.equal(minted.some(({ state }) => state === "failing"), false, "a history with one noisy run mints no failing verdict");

  const slower = mint(done("measure", "m6", "m4", ["open-largest-island"]));
  assert.deepEqual(states(slower), { "contract-close": "passing" }, "one island slower once: the shared contract waits");
  const failing = mint(done("confirm", "m6", "m4", ["open-largest-island"], ["open-largest-island"]));
  assert.deepEqual(states(failing), { "contract-open": "failing" }, "the second run agrees: the contract fails, though the other island is within");
  assert.match(failing.get("contract-open").note, /open-largest-island slower since m6 against its baseline m4/);

  const notRun = mint({ seq: ++seq, purpose: "measure", head: "m8", against: "m4", actions: null, state: "not-run", reason: "passed its limit of 30 min" });
  assert.deepEqual(states(notRun), { "contract-open": "failing", "contract-close": "not-checked" }, "a slowdown stands over a run that did not happen; a contract it did not measure is not re-run, never passed");
  assert.deepEqual({ skip: notRun.get("contract-close").skip, reason: notRun.get("contract-close").reason }, { skip: "other", reason: "NOT RUN: passed its limit of 30 min" });

  const added = [...ACTIONS, "open-app"];
  const firstRows = [...verdicts(), { name: "open-app", size: "standard", rounds: 0, notRun: "against: not measured" }];
  const first = { seq: ++seq, purpose: "measure", head: "m8", against: "m7", actions: null, state: "done", rows: firstRows };
  const withAdded = lagVerdicts({ history: [first], actions: added, log: LOG, owners: { ...OWNERS, "open-app": "contract-app" }, ran: [first.seq] });
  assert.equal(withAdded.has("contract-app"), false, "an action main's parent could not perform, with no baseline yet, waits: its contract's standing verdict holds");
  assert.equal(withAdded.get("contract-close").state, "passing", "the actions beside it are judged as usual");

  const bisect = tick(done("bisect", "m5", "m4", ["open-largest-island"], ["open-largest-island"]));
  assert.equal(bisect.size, 0, "halving names the pull request; it mints nothing");
  assert.deepEqual(states(tick(done("measure", "m9", "m4", [], ["open-smallest-island", "open-largest-island"]), done("measure", "m9", "m6", [], ["close-panel"]))), { "contract-open": "passing", "contract-close": "passing" }, "the fix: within the margin of the baseline again, it passes");
});

test("8.16, 12.11 pnpm lag:box writes each verdict to its contract's verified column as a lag run, with the commit and the evidence; a failing one makes its capability read unhealthy, failing, and a NOT RUN after it reads not re-run", async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  try {
    const lib = await storytree.openProject(name);
    try {
      const story = await lib.addStory({ title: "The forest" });
      const capability = await lib.addCapability({ story: story.id, title: "4 · Drill-down" });
      await lib.setProposed(capability.id, false);
      const contract = await lib.addContract({ capability: capability.id, title: "4.16 · Opening an island answers within 100 ms" });
      const why = async () => (await contractHealth(lib).projectTree()).stories[0].capabilities[0].why?.reason;

      await recordLagVerdicts(lib, new Map([[contract.id, { state: "passing", note: "open-largest-island within the margin of its baseline m1" }]]), { commit: "m4", evidence: "pnpm lag:box, run 2" });
      const passing = (await contractHealth(lib).health(contract.id)).verified;
      assert.deepEqual({ state: passing.state, by: passing.by, source: passing.source, note: passing.note }, { state: "passing", by: "lag run", source: "local", note: "open-largest-island within the margin of its baseline m1, evidence pnpm lag:box, run 2, at commit m4" });
      assert.equal(await why(), undefined, "healthy");

      await recordLagVerdicts(lib, new Map([[contract.id, { state: "failing", note: "open-largest-island slower since m6 against its baseline m4" }]]), { commit: "m6", evidence: "pnpm lag:box, run 4" });
      assert.equal((await contractHealth(lib).health(contract.id)).verified.state, "failing");
      assert.equal(await why(), "failing", "the capability reads unhealthy, failing, so the health worklist offers it");
      assert.deepEqual((await contractHealth(lib).healthWorklist()).map((item) => item.capability), [capability.id]);

      await recordLagVerdicts(lib, new Map([[contract.id, { state: "not-checked", skip: "other", reason: "NOT RUN: passed its limit of 30 min" }]]), { commit: "m8", evidence: "pnpm lag:box, run 5" });
      const notRun = (await contractHealth(lib).health(contract.id)).verified;
      assert.deepEqual({ state: notRun.state, by: notRun.by, was: notRun.was?.state }, { state: "not-checked", by: "lag run", was: "failing" });
      assert.equal(await why(), "not re-run");
    } finally {
      await lib.close();
    }
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
});

test("8.32 pnpm lag:box folds an action's news rows into its verdict and prints each beside its size as +news", () => {
  const rows = (newsSlower) => [...verdicts(), ...verdicts(newsSlower).map((row) => ({ ...row, news: true }))];
  const history = [{ seq: 1, purpose: "measure", head: "m1", against: "m0", actions: null, state: "done", rows: rows([]) },
    { seq: 2, purpose: "measure", head: "m2", against: "m1", actions: null, state: "done", rows: rows(["close-panel"]) }];
  const text = statusText({ history, actions: ACTIONS, log: LOG });
  assert.match(text, /m2 against m1\s+measure\s+slower\s+standard 100 -> 100 ms, standard\+news 100 -> 300 ms/, "slower under news alone is slower");
  assert.match(text, /close-panel\s+baseline m1\s+slower once at m2/);
});

test("8.45 a lag-box tick whose run ended done writes one measure reading per lag-box reader at the measured head from this side's standard-size quiet run, value in ms, the head's commit time, machine mint and the action's rounds; none for an action NOT RUN, missing or without the quantity, a news or large row, another recorder's reader, or a run not done", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const { measureReadingsPool } = await reach(checkout, "@storytree/code-measures");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const [A, B, C, D] = CATALOGUE.map((action) => action.name);
  const lagBox = (measure, action, quantity, version = 1) => ({ measure, version, recordedBy: "lag box", action, quantity });
  const readers = (list) => `export const LAG_MEASURE_READERS = ${JSON.stringify(list)};\n`;
  const manifest = (dir, story) => JSON.stringify({ name: `@t/${dir}`, story, type: "module", exports: { "./lag-measures": "./src/lag-measures.mjs" }, storytree: { measures: [{ from: "./lag-measures", export: "LAG_MEASURE_READERS" }] } });
  const origin = gitCheckout(t, {
    "packages/lag-0/package.json": manifest("lag-0", undefined),
    "packages/lag-0/src/lag-measures.mjs": readers([lagBox("measure_845000000001", A, "response-p50")]),
    "packages/lag-a/package.json": manifest("lag-a", "story_845aaaaaaaaa"),
    "packages/lag-a/src/lag-measures.mjs": readers([
      lagBox("measure_845a00000001", A, "response-p50"),
      lagBox("measure_845a00000002", A, "response-worst"),
      lagBox("measure_845a00000003", A, "longest-frame"),
      lagBox("measure_845a00000004", A, "settled-p50"),
      lagBox("measure_845a00000005", A, "settled-worst"),
    ]),
    "packages/lag-b/package.json": manifest("lag-b", "story_845bbbbbbbbb"),
    "packages/lag-b/src/lag-measures.mjs": `${readers([
      lagBox("measure_845b00000001", B, "response-p50"),
      lagBox("measure_845b00000002", B, "longest-frame", 2),
      lagBox("measure_845b00000003", B, "settled-worst"),
      lagBox("measure_845b00000004", C, "longest-frame"),
      lagBox("measure_845b00000005", D, "response-p50"),
      { measure: "measure_845b00000006", version: 1, recordedBy: "code measures", action: A, quantity: "response-p50" },
      lagBox("measure_845b00000008", A, "turn-p95"),
    ]).replace("];\n", "")}, { measure: "measure_845b00000007", version: 1, read: () => 1 }];\n`,
  });
  origin.write("next.txt", "a merge\n");
  origin.git("add", "-A");
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "Merge pull request #2 from storytree-ai/branch"], { cwd: origin.root, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_DATE: "2026-10-28T01:00:00Z", GIT_COMMITTER_DATE: "2026-11-02T08:30:00Z" } });
  const head = origin.git("rev-parse", "HEAD").toString().trim();
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  execFileSync("git", ["clone", "-q", "--", origin.root, path.join(box, "measure")]);
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  const db = await measureReadingsPool(storytree);
  t.after(async () => {
    await db.query("DELETE FROM measure_readings WHERE project = $1", [name]);
    await db.query("DELETE FROM measure_recordings WHERE project = $1", [name]);
    await storytree.close();
    await removeTemp(box);
  });
  const history = await openHistory(storytree, name);
  const verdict = { response: "within", smooth: "within", settled: "within" };
  const judged = [
    { name: A, size: "standard", news: true, rounds: 3, response: { median: 900, worst: 950 }, longestFrame: 990, settled: { median: 910, worst: 999 }, ipc: 4, verdict },
    { name: A, size: "large", rounds: 2, response: { median: 700, worst: 750 }, longestFrame: 790, settled: { median: 710, worst: 799 }, ipc: 4, verdict },
    { name: A, size: "standard", rounds: 5, response: { median: 42.5, worst: 88.25 }, longestFrame: 120.75, settled: { median: 210.5, worst: 455 }, ipc: 4, verdict },
    { name: B, size: "standard", rounds: 4, longestFrame: 33.5, settled: { median: 64, worst: 97.25 }, ipc: 2, verdict: { ...verdict, response: "n/a" } },
    { name: C, size: "standard", rounds: 0, notRun: "a Library note is not in view" },
    { name: D, size: "standard", news: true, rounds: 3, response: { median: 50, worst: 60 }, longestFrame: 70, settled: { median: 80, worst: 90 }, ipc: 1, verdict },
  ];
  const rows = CATALOGUE.map(({ name: action }) => ({ name: action, size: "standard", verdict: "same", against: 100, this: 100 }));
  const said = [];
  const tickWith = (result) => runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), project: name, owners: {}, ...quietBox(box), run: async () => result });
  const written = async () => (await db.query(
    "SELECT story, measure, version, value, unit, commit, committed, machine, runs, spread FROM measure_readings WHERE project = $1 ORDER BY measure",
    [name],
  )).rows.map((row) => ({ ...row, committed: row.committed.toISOString() }));

  await tickWith({ state: "not-run", reason: "a test's run", rows, judged });
  assert.deepEqual(await written(), [], "a run that did not end done writes nothing");

  await tickWith({ state: "done", rows, judged });
  const at = { commit: head, committed: "2026-11-02T08:30:00.000Z", machine: "mint", unit: "ms", spread: null };
  const a = { story: "story_845aaaaaaaaa", version: 1, runs: 5, ...at };
  const b = { story: "story_845bbbbbbbbb", runs: 4, ...at };
  assert.deepEqual(await written(), [
    { ...a, measure: "measure_845a00000001", value: 42.5 },
    { ...a, measure: "measure_845a00000002", value: 88.25 },
    { ...a, measure: "measure_845a00000003", value: 120.75 },
    { ...a, measure: "measure_845a00000004", value: 210.5 },
    { ...a, measure: "measure_845a00000005", value: 455 },
    { ...b, measure: "measure_845b00000002", version: 2, value: 33.5 },
    { ...b, measure: "measure_845b00000003", version: 1, value: 97.25 },
  ], "one row per lag-box reader whose action and quantity the standard-size quiet run gave; none for B's absent response, a quantity no judged action has, C NOT RUN, D under news alone, a reader in a package naming no story, another recorder's reader or one recorded by none");
});

test("8.45 a lag-box tick whose measure readings cannot be written says why in tick.log and still mints its verdicts", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const [A] = CATALOGUE.map((action) => action.name);
  const origin = gitCheckout(t, {
    "packages/lag-bad/package.json": JSON.stringify({ name: "@t/lag-bad", story: "story_845ccccccccc", type: "module", exports: { ".": "./src/index.mjs" }, storytree: { measures: [{ from: "./nowhere", export: "LAG_MEASURE_READERS" }] } }),
  });
  origin.write("next.txt", "a merge\n");
  origin.git("add", "-A");
  origin.git("commit", "-qm", "Merge pull request #2 from storytree-ai/branch");
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  execFileSync("git", ["clone", "-q", "--", origin.root, path.join(box, "measure")]);
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  t.after(async () => {
    await storytree.close();
    await removeTemp(box);
    await dropTestDatabases([`storytree_${name}`]);
  });
  const history = await openHistory(storytree, name);
  const lib = await storytree.openProject(name);
  t.after(() => lib.close());
  const story = await lib.addStory({ title: "The forest" });
  const capability = await lib.addCapability({ story: story.id, title: "4 · Drill-down" });
  await lib.setProposed(capability.id, false);
  const contract = await lib.addContract({ capability: capability.id, title: "4.16 · Opening an island answers within 100 ms" });
  const rows = CATALOGUE.map(({ name: action }) => ({ name: action, size: "standard", verdict: "same", against: 100, this: 100 }));
  const judged = [{ name: A, size: "standard", rounds: 5, response: { median: 42.5, worst: 88.25 }, longestFrame: 120.75, settled: { median: 210.5, worst: 455 }, ipc: 4, verdict: { response: "within", smooth: "within", settled: "within" } }];
  const said = [];

  await runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), project: name, owners: { [A]: contract.id }, ...quietBox(box), run: async () => ({ state: "done", rows, judged }) });

  assert.match(said.find((line) => line.includes("measure readings")) ?? "", /^lag:box: measure readings not written: .*packages\/lag-bad/, "tick.log says the readings were not written, and why");
  assert.equal((await contractHealth(lib).health(contract.id)).verified.state, "passing", "the tick still mints the action's verdict");
  await history.forget();
});

test("8.51 a lag-box tick whose run ended done writes the stutter reader's reading: the actions whose longest frame ran over 50 ms in this run and in the latest earlier done run that kept theirs, named in tick.log; never an app-open action, a news or large row, a NOT RUN action, an action over once, or a run not done", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (!url) throw new Error("STORYTREE_TEST_PG_URL is not set; run through pnpm test");
  const { measureReadingsPool } = await reach(checkout, "@storytree/code-measures");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const [A, B, C, D] = CATALOGUE.map((action) => action.name);
  const APP = CATALOGUE.find((action) => action.perform.some((step) => step.kind === "start")).name;
  const origin = gitCheckout(t, {
    "packages/lag-s/package.json": JSON.stringify({ name: "@t/lag-s", story: "story_851sssssssss", type: "module", exports: { "./lag-measures": "./src/lag-measures.mjs" }, storytree: { measures: [{ from: "./lag-measures", export: "LAG_MEASURE_READERS" }] } }),
    "packages/lag-s/src/lag-measures.mjs": `export const LAG_MEASURE_READERS = ${JSON.stringify([
      { measure: "measure_851s00000001", version: 3, recordedBy: "lag box", quantity: "stutter" },
      { measure: "measure_851s00000002", version: 1, recordedBy: "code measures", quantity: "stutter" },
    ])};\n`,
  });
  const merge = (n) => {
    origin.write("next.txt", `merge ${n}\n`);
    origin.git("add", "-A");
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", `Merge pull request #${n} from storytree-ai/branch-${n}`], { cwd: origin.root, stdio: "pipe", env: { ...process.env, GIT_COMMITTER_DATE: `2026-11-0${n}T08:30:00Z` } });
    return origin.git("rev-parse", "HEAD").toString().trim();
  };
  const box = mkdtempSync(path.join(tmpdir(), "lag-box-box-"));
  const h1 = merge(1);
  execFileSync("git", ["clone", "-q", "--", origin.root, path.join(box, "measure")]);
  const storytree = await connect({ url, connectTimeoutMs: 10_000 });
  const db = await measureReadingsPool(storytree);
  const history = await openHistory(storytree, name);
  t.after(async () => {
    await db.query("DELETE FROM measure_readings WHERE project = $1", [name]);
    await db.query("DELETE FROM measure_recordings WHERE project = $1", [name]);
    await history.forget();
    await storytree.close();
    await removeTemp(box);
  });
  const verdict = { response: "within", smooth: "within", settled: "within" };
  const frame = (action, longestFrame, extra = {}) => ({ name: action, size: "standard", rounds: 3, response: { median: 10, worst: 20 }, longestFrame, settled: { median: 10, worst: 20 }, ipc: 1, verdict, ...extra });
  const rows = CATALOGUE.map(({ name: action }) => ({ name: action, size: "standard", verdict: "same", against: 100, this: 100 }));
  const said = [];
  const tickWith = async (result) => {
    said.length = 0;
    await runTick([], { box, home: box, open: (use) => use(history, storytree), log: (line) => said.push(line), project: name, owners: {}, ...quietBox(box), run: async () => result });
    return said.join("\n");
  };
  const at = async (head) => (await db.query("SELECT story, measure, version, value, unit, commit, committed, machine, runs, spread FROM measure_readings WHERE project = $1 AND commit = $2 ORDER BY measure", [name, head])).rows.map((row) => ({ ...row, committed: row.committed.toISOString() }));
  const reading = (head, n, value, runs) => ({ story: "story_851sssssssss", measure: "measure_851s00000001", version: 3, value, unit: "actions", commit: head, committed: `2026-11-0${n}T08:30:00.000Z`, machine: "mint", runs, spread: null });
  const names = (text) => [A, B, C, D, APP].filter((action) => new RegExp(`\\b${action}\\b`).test(text));

  const first = await tickWith({ state: "done", rows, judged: [frame(A, 60), frame(B, 80), frame(C, 900, { news: true }), frame(C, 40), frame(D, 70), frame(APP, 400)] });
  assert.deepEqual(await at(h1), [reading(h1, 1, 0, 4)], "no earlier run kept any longest frame: none counted, four actions judged, the app-open action left out, the news row not read, no reading for another recorder's reader");
  assert.match(first, /none stuttered twice/);
  assert.deepEqual(names(first), []);

  const h2 = merge(2);
  const second = await tickWith({ state: "done", rows, judged: [frame(A, 55), frame(B, 90), frame(C, 120), frame(D, 900, { size: "large" }), frame(D, 50), frame(APP, 500)] });
  assert.deepEqual(await at(h2), [reading(h2, 2, 2, 4)], "A and B ran over 50 ms in both runs; C only now, D at exactly 50 now, the app-open action never, D's large row not read");
  assert.deepEqual(names(second), [A, B]);
  assert.doesNotMatch(second, /none stuttered twice/);

  const h3 = merge(3);
  const stopped = await tickWith({ state: "not-run", reason: "a test's run", rows, judged: [frame(A, 10), frame(B, 10), frame(C, 10), frame(D, 10)] });
  assert.deepEqual(await at(h3), [], "a run that did not end done writes nothing");
  assert.deepEqual(names(stopped), []);
  const third = await tickWith({ state: "done", rows, judged: [frame(A, 70), { name: B, size: "standard", rounds: 0, notRun: "a Library note is not in view" }, frame(C, 80)] });
  assert.deepEqual(await at(h3), [reading(h3, 3, 2, 2)], "A and C are compared with the done run before, not with the run that did not end done; B NOT RUN is not judged");
  assert.deepEqual(names(third), [A, C]);

  const h4 = merge(4);
  const fourth = await tickWith({ state: "done", rows, judged: [frame(A, 20), frame(B, 60), frame(C, 20), frame(D, 90)] });
  assert.deepEqual(await at(h4), [reading(h4, 4, 1, 4)], "B is compared with the latest run that kept its longest frame, past the run it was NOT RUN in; D with that run's 50 ms, not the older run's 70");
  assert.deepEqual(names(fourth), [B]);
});

test("8.53 a lag window whose run ended with no comparison puts each failed read of a page that never came ready, and its error, in its NOT RUN reason; without one its reason is the exit and the time alone", (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "lag-box-out-"));
  t.after(() => removeTemp(out));
  const bare = "lag:desktop exited 1 with no comparison, after 12 min";
  assert.equal(lagBox.noComparison({ code: 1, took: "12 min", out }), bare);
  const folder = path.join(out, "standard", "against");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "not-ready.json"), JSON.stringify({
    reason: "page.waitForFunction: Timeout 180000ms exceeded",
    failed: [{ channel: "projectTree", error: "NewerSchemaError: record schema 5 is newer than this code's 4" }, { channel: "holds", error: "RangeError: holds are gone" }],
  }));
  const reason = lagBox.noComparison({ code: 1, took: "12 min", out });
  assert.ok(reason.startsWith(bare), reason);
  assert.ok(reason.includes(path.join("standard", "against")), reason);
  assert.ok(reason.includes("projectTree (NewerSchemaError: record schema 5 is newer than this code's 4)"), reason);
  assert.ok(reason.includes("holds (RangeError: holds are gone)"), reason);
});

test("8.57 · the lag box's last window is the last run that has ended, with its state, reason and end: a run still going and a re-baseline are passed over, a later done run replaces a NOT RUN, and a comparison that ended NOT RUN is a window's end too", async (t) => {
  const { history } = await lagHistory(t);
  const last = () => lagBox.lastWindow(history);
  const comparison = { purpose: "measure", head: "m2", against: "m1", actions: null };

  assert.equal(await last(), undefined, "no run yet");
  await history.finish(await history.start(comparison), { state: "done", rows: [], reason: "took 40 min" });
  await history.failed("no quiet box: a test's lane", new Date("2026-12-23T20:00:00.000Z"));
  const notRun = { state: "not-run", reason: "no quiet box: a test's lane", ended: "2026-12-23T20:00:00.000Z" };
  assert.deepEqual(await last(), notRun);
  await history.rebaseline({ action: "close-panel", head: "m2", reason: "a larger seed" });
  const going = await history.start(comparison);
  assert.deepEqual(await last(), notRun, "neither a re-baseline nor a run still going is a window's end");
  await history.finish(going, { state: "done", rows: [], reason: "took 41 min" });
  assert.deepEqual(await last(), { state: "done", reason: "took 41 min", ended: (await history.read()).at(-1).ended });
  await history.finish(await history.start(comparison), { state: "not-run", reason: "lag:desktop exited 1 with no comparison, after 40 min" });
  assert.deepEqual(await last(), { state: "not-run", reason: "lag:desktop exited 1 with no comparison, after 40 min", ended: (await history.read()).at(-1).ended });
});

test("8.57 · lag-box.mjs last-window, as pool health runs it from the pool's checkout, answers from the library's history: an empty history is nothing, a NOT RUN there is the concern, and a library it cannot reach, or a checkout it cannot run from, is the unread line with exit 0", async (t) => {
  const { main: poolHealth } = await import("micks-agent-runner/health");
  const home = mkdtempSync(path.join(tmpdir(), "pool-health-lag-"));
  t.after(() => removeTemp(home));
  const password = configureLeaseHome(home);
  const config = path.join(home, "agent-pool.json");
  writeFileSync(config, "{}");
  assert.ok(process.env.STORYTREE_TEST_PG_URL, "run through `pnpm test`, which provides the test Postgres");
  const storytree = await connect({ url: process.env.STORYTREE_TEST_PG_URL, connectTimeoutMs: 10_000 });
  const history = await openHistory(storytree);
  let empty = false;
  t.after(async () => {
    if (empty) await history.forget();
    await storytree.close();
  });
  assert.deepEqual(await history.read(), [], "the test Postgres holds no run of the default project");
  empty = true;

  const now = Date.parse("2026-10-21T12:00:00Z");
  const lanesDir = path.join(home, "lanes");
  mkdirSync(path.join(lanesDir, "watch"), { recursive: true });
  writeFileSync(path.join(lanesDir, "pool.pid"), "100\n");
  writeFileSync(path.join(lanesDir, "watch", "watch.pid"), "200\n");
  writeFileSync(path.join(lanesDir, "pool.status"), "2026-10-21T02:00:00Z dispatcher started\n");
  const lines = [];
  const running = { 100: "node launch.mjs pool", 200: "node watch.mjs run" };
  const b = {
    lanesDir, credentials: path.join(lanesDir, "no-credentials.json"), now: () => now, out: (line) => lines.push(line),
    argsOf: async (pid) => running[pid] ?? "", count: async () => 2, lanes: async () => [], pin: async () => undefined,
    reading: async () => ({ cores: 12, load1: 5, load5: 5, memAvailable: 10 * 1024 ** 3 }), testLine: async () => undefined, serviceOn: async () => false, credentialEnds: async () => [],
    lagBox: async () => `LoadState=loaded\nActiveState=inactive\nResult=success\nInactiveEnterTimestamp=@${(now - 5 * 60_000) / 1000}\n`,
  };
  const read = async () => {
    lines.length = 0;
    const code = await poolHealth(["--all"], { ...b, home, env: { ...process.env, ...password, STORYTREE_HOME: home, AGENT_POOL_CONFIG: config } });
    return { code, said: lines.filter((line) => line.startsWith("concern: ") || line.includes("last window")) };
  };

  assert.deepEqual(await read(), { code: 0, said: [] }, "no run yet");
  await history.failed("no quiet box: a test's lane", new Date(now - 200 * 60_000));
  assert.deepEqual(await read(), { code: 1, said: ["concern: the lag box's last window ended NOT RUN 3h20m ago: no quiet box: a test's lane"] });

  mkdirSync(path.join(home, "no-checkout"));
  writeFileSync(config, JSON.stringify({ checkout: path.join(home, "no-checkout") }));
  const elsewhere = await read();
  assert.equal(elsewhere.code, 0, lines.join("\n"));
  assert.equal(elsewhere.said.length, 1, lines.join("\n"));
  assert.ok(elsewhere.said[0].startsWith("lag box: its last window could not be read ("), elsewhere.said[0]);

  writeFileSync(config, "{}");
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: "postgres://nobody@127.0.0.1:1/postgres" } }));
  const unreachable = await read();
  assert.equal(unreachable.code, 0, lines.join("\n"));
  assert.equal(unreachable.said.length, 1, lines.join("\n"));
  assert.match(unreachable.said[0], /^lag box: its last window could not be read \(.*could not reach the library.*\)$/);
});
