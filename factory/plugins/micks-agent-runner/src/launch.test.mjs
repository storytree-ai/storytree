import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";
import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import * as launch from "./launch.mjs";
import { LIVE_CONFIG, laneOnce, main, NOT_STARTED, planRules, poolRules, prepareCheckout, PUSH_URL, readPowerLine, runPool, startHold } from "./launch.mjs";
import { LOCAL_RUNNER, RUNNER } from "./pool-config.mjs";
import { codeVersion, localBrief, reserveSlot, withLockFile } from "./queue.mjs";
import { force } from "./fixtures/force-engine.mjs";
import { google, ledgerOf, objectName, uploaded, writeKey } from "./fixtures/google-bucket.mjs";
import { leaseOpener, newKey, queuedRuns, storytreeHomeOnTestLibrary, unreachableLeases } from "./fixtures/leases.mjs";
import { LONG_LINE, LONG_LINE_TEXT, NO_ROOM, NO_ROOM_TEXT, readingWith, ROOMY, ROOMY_TEXT, SHORT_LINE, SHORT_LINE_TEXT, TWO_ROOM, TWO_ROOM_TEXT } from "./fixtures/readings.mjs";
import { CLAIM_REFUSED, SIGNALED } from "./runner.mjs";
import { contextBrief, POOL_SESSION, readLaneContext } from "./feed.mjs";

const run = promisify(execFile);
const now = () => Date.parse("2026-10-08T04:00:00Z");
async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "lane-launch-"));
  t.after(() => removeTemp(path));
  return path;
}

const POOL_DEADLINE_MS = 60_000;

async function box(t, extra = {}) {
  const lanesDir = await folder(t);
  const events = [], lines = [], briefs = [];
  const counts = [5, 4];
  let tail = Promise.resolve();
  const deadline = setTimeout(() => { writeFile(join(lanesDir, "pool-stop"), "").catch(() => {}); }, POOL_DEADLINE_MS);
  deadline.unref();
  t.after(() => clearTimeout(deadline));
  return {
    env: { AGENT_POOL_CONFIG: join(lanesDir, "agent-pool.json") },
    machine: "test-machine", policy: async () => {},
    leases: leaseOpener(t), slotKey: newKey(),
    lanesDir, home: lanesDir, events, lines, briefs, repo: join(lanesDir, "repo"), codeRepo: join(lanesDir, "repo"), addDirs: ["/wt", lanesDir], pid: 4242, now,
    say: (line) => lines.push(line), argsOf: async () => "", maxLanes: async () => 5,
    pace: async () => undefined, testLine: async () => undefined, looked: async () => {}, reading: async () => ROOMY, briefPaths: undefined, laneRepo: undefined, projects: () => [{ name: "storytree" }],
    power: async () => "Online", refusals: async () => [],
    count: async () => { events.push("count"); return counts.length ? counts.shift() : 0; },
    lock: (fn) => { const run = tail.then(async () => { events.push("lock"); await fn(); events.push("unlock"); }); tail = run.catch(() => {}); return run; },
    prepare: async () => { events.push("prepare"); },
    sleep: async () => { events.push("sleep"); if (events.filter((one) => one === "sleep").length === 2) await writeFile(join(lanesDir, "pool-stop"), ""); },
    survey: async () => ({ increments: [], holds: { waits: {}, heldOn: {} }, claims: [] }),
    laneContext: async () => undefined,
    runLane: async (options) => {
      events.push("lane");
      briefs.push(await readFile(options.brief, "utf8"));
      assert.equal(options.cwd, join(lanesDir, "repo"));
      assert.deepEqual(options.addDirs, ["/wt", lanesDir]);
      options.say("engine codex Codex weekly allowance 77% used");
      return 0;
    },
    ...extra,
  };
}

test("3.5 · each lane waits for a slot and updates the checkout under the shared lock, then runs its brief through the lane runner", async (t) => {
  let locked = false, waited = false, tail = Promise.resolve();
  const b = await box(t, {
    survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n",
    lock: (fn) => { const run = tail.then(async () => { b.events.push("lock"); locked = true; await fn(); locked = false; b.events.push("unlock"); }); tail = run.catch(() => {}); return run; },
    count: async () => { if (!locked || waited || !/leases[\\/]src/.test(new Error().stack)) return 0; waited = true; return 5; },
    sleep: async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); },
  });
  await writeFile(join(b.lanesDir, "pool-notes-increment_one.md"), "Notes for one.\n");
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(b.events.filter((one) => one !== "sleep"), ["lock", "prepare", "unlock", "lane"]);
  assert.equal(b.briefs[0], "# Pool lane: increment_one\n\nYour increment: increment_one.\n\nNotes for one.\n\nPool rules.\n");
  assert.equal(await readFile(join(b.lanesDir, "pool-increment_one-brief.md"), "utf8"), b.briefs[0]);
  assert.equal((await readFile(join(b.lanesDir, "pool.pid"), "utf8")).trim(), "4242");
  const status = b.lines.join("\n");
  for (const line of [`waiting for room (5 engines running; ${ROOMY_TEXT}) before increment_one`, "start increment_one", "engine codex Codex weekly allowance 77% used",
    "end increment_one exit 0", "stopped by pool-stop", "dispatcher ended"]) assert.ok(status.includes(line), line);
  assert.equal(await main(["nonsense"], { ...b, out: () => {} }), 2);
  const slots = [];
  await realCap(b);
  assert.equal(await main(["slots"], { ...b, count: async () => 3, out: (line) => slots.push(line) }), 0);
  assert.deepEqual(slots, [`3 engines running, room for 30 more (${ROOMY_TEXT})`]);
});

test("3.5 · the prepared checkout is at origin/main, installed from its lockfile unchanged, and pushes over SSH, leaving fetches on the original origin", async (t) => {
  const dir = await folder(t);
  const origin = join(dir, "origin.git"), seed = join(dir, "seed"), repo = join(dir, "repo");
  const git = (cwd, ...args) => run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
  await git(dir, "init", "-q", "--bare", "-b", "main", origin);
  await mkdir(seed);
  await git(seed, "init", "-q", "-b", "main");
  await writeFile(join(seed, "a.txt"), "one\n");
  await git(seed, "add", "a.txt"); await git(seed, "commit", "-q", "-m", "one");
  await git(seed, "push", "-q", "--", origin, "main");
  await git(dir, "clone", "-q", "--", origin, repo);
  await writeFile(join(seed, "a.txt"), "two\n");
  await git(seed, "commit", "-q", "-am", "two"); await git(seed, "push", "-q", "--", origin, "main");
  const ran = [];
  let install;
  await prepareCheckout({ repo, exec: async (command, args, options) => {
    ran.push(command);
    if (command === "pnpm") install = args;
    return command === "git" ? git(options.cwd, ...args) : { stdout: "" };
  } });
  assert.deepEqual(ran, ["git", "git", "git", "git", "pnpm"]);
  assert.deepEqual(install, ["install", "--frozen-lockfile", "--silent"]);
  assert.equal((await readFile(join(repo, "a.txt"), "utf8")).trim(), "two");
  assert.equal((await git(repo, "config", "--get", "remote.origin.pushurl")).stdout.trim(), PUSH_URL);
  assert.equal((await git(repo, "config", "--get", "remote.origin.url")).stdout.trim(), origin);
});

test("3.5 · a checkout that already pushes to the repository over SSH, through the box's deploy key or the account's, keeps its push URL", async (t) => {
  const repo = await folder(t);
  const git = (...args) => run("git", args, { cwd: repo });
  await git("init", "-q");
  await git("remote", "add", "origin", "https://github.com/storytree-ai/storytree.git");
  const prepare = () => prepareCheckout({ repo, exec: async (command, args, options) => {
    if (command === "git" && args[0] === "config") return run(command, args, options);
    return { stdout: "" };
  } });
  for (const kept of ["git@github.com-storytree:storytree-ai/storytree.git", PUSH_URL]) {
    await git("config", "remote.origin.pushurl", kept);
    await prepare();
    assert.equal((await git("config", "--get", "remote.origin.pushurl")).stdout.trim(), kept);
  }
  await git("config", "remote.origin.pushurl", "https://github.com/storytree-ai/storytree.git");
  await prepare();
  assert.equal((await git("config", "--get", "remote.origin.pushurl")).stdout.trim(), PUSH_URL);
});

function poolWork(ids, extra = {}) {
  return {
    increments: ids.map((id, at) => ({ id, arc: `arc_${id}`, arcState: "active", title: id, body: extra.bodies?.[id] ?? "", status: "proposal", parked: `2026-10-0${at + 1}T00:00:00Z` })),
    holds: { waits: {}, heldOn: {} }, claims: extra.claims ?? [],
  };
}

test("3.8 · the dispatcher fills free slots up to the cap and no further, never starts one increment twice, and retries a refused one only once its claim clears", async () => {
  const lines = [], started = [], ends = new Map();
  let engines = 1, looks = 0, stop = false;
  let claims = [];
  const code = await runPool({
    survey: async () => poolWork(["a", "b", "c", "d"], { claims }), maxLanes: async () => 3, count: async () => engines,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: (line) => lines.push(line),
    launch: (one, { engineUp }) => new Promise((done) => { started.push(one.id); engines += 1; engineUp(); ends.set(one.id, done); }),
    sleep: async () => {
      looks += 1;
      await new Promise((go) => setImmediate(go));
      if (looks === 2) {
        assert.deepEqual(started, ["a", "b"], "two free slots beside one engine: two started, no more");
        claims = [{ increment: "c", session: "other", holder: "live", since: "2026-10-08T03:00:00Z" }];
        engines -= 1; ends.get("a")(0);
      } else if (looks === 4) {
        assert.deepEqual(started, ["a", "b", "d"], "c is claimed by a live session, a already ran: d fills the freed slot");
        engines -= 1; ends.get("b")(0);
      } else if (looks === 6) {
        claims = [];
      } else if (looks === 8) {
        stop = true;
        for (const id of ["c", "d"]) { engines -= 1; ends.get(id)?.(0); }
      }
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(started, ["a", "b", "d", "c"], "c ran once its claim cleared");
  assert.ok(lines.some((line) => /nothing ready for 1 free slot/.test(line)));
  assert.match(lines.at(-1), /stopped by/);
});

test("3.8 · a refusal the dispatcher observes while no slot is free is said then, with that pass's time, once, and not again at the next free pass", async () => {
  const lines = [], ends = new Map();
  let engines = 0, looks = 0, stop = false, claims = [], at = now();
  const fullPassAt = now() + 5 * 60_000;
  const seen = [];
  const code = await runPool({
    survey: async () => poolWork(["c"], { claims }), maxLanes: async () => 1, count: async () => engines,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now: () => at, say: (line) => lines.push(line),
    launch: (one, { engineUp }) => new Promise((done) => { engines += 1; engineUp(); ends.set(one.id, done); }),
    sleep: async () => {
      looks += 1;
      await new Promise((go) => setImmediate(go));
      seen.push([...lines]);
      if (looks === 1) {
        engines = 1; ends.get("c")(0);
        claims = [{ increment: "c", session: "other", holder: "live", since: "2026-10-08T03:00:00Z" }];
        at = fullPassAt;
      } else if (looks === 2) {
        engines = 0;
        at = fullPassAt + 5 * 60_000;
      } else stop = true;
    },
  });
  assert.equal(code, 0);
  const refusal = `refused c: claimed by live session other; retried once that claim clears`;
  assert.deepEqual(seen[1].filter((line) => line.includes("refused")), [`2026-10-08T04:05:00Z ${refusal}`], "the full pass that read the claim said the refusal, with its own time");
  assert.deepEqual(lines.filter((line) => line.includes("refused")), [`2026-10-08T04:05:00Z ${refusal}`], "the next free pass did not say it again");
});

test("3.8 · a refusal the dispatcher first observes at a free-slot pass, with no full pass before it, is said at that pass with its time, and once", async () => {
  const lines = [], ends = new Map();
  let engines = 0, looks = 0, stop = false, claims = [], at = now();
  const freePassAt = now() + 5 * 60_000;
  const seen = [];
  const code = await runPool({
    survey: async () => poolWork(["c"], { claims }), maxLanes: async () => 1, count: async () => engines,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now: () => at, say: (line) => lines.push(line),
    launch: (one, { engineUp }) => new Promise((done) => { engines += 1; engineUp(); ends.set(one.id, done); }),
    sleep: async () => {
      looks += 1;
      await new Promise((go) => setImmediate(go));
      seen.push([...lines]);
      if (looks === 1) {
        engines = 0; ends.get("c")(0);
        claims = [{ increment: "c", session: "other", holder: "live", since: "2026-10-08T03:00:00Z" }];
        at = freePassAt;
      } else if (looks === 2) {
        at = freePassAt + 5 * 60_000;
      } else stop = true;
    },
  });
  assert.equal(code, 0);
  const refusal = `refused c: claimed by live session other; retried once that claim clears`;
  assert.deepEqual(seen[1].filter((line) => line.includes("refused")), [`2026-10-08T04:05:00Z ${refusal}`], "the free pass that read the claim said the refusal, with its own time");
  assert.deepEqual(lines.filter((line) => line.includes("refused")), [`2026-10-08T04:05:00Z ${refusal}`], "a later free pass did not say it again");
});

test("31.1 · the dispatcher reports {ready, free} to looked after a survey, with ready the queue's whole count (also when every slot is taken, then {ready, free: 0}), and only when the reading differs from the last: two identical nothing-ready looks give one call", async () => {
  const readings = [], started = [], heard = {};
  let engines = 0, looks = 0, stop = false, work = poolWork([]);
  const ends = new Map();
  const code = await runPool({
    survey: async () => work, maxLanes: async () => 3, count: async () => engines,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    looked: async (reading) => { readings.push(reading); },
    launch: (one, { engineUp }) => new Promise((done) => { started.push(one.id); engines += 1; engineUp(); ends.set(one.id, done); }),
    sleep: async () => {
      looks += 1;
      await new Promise((go) => setImmediate(go));
      heard[looks] = readings.length;
      if (looks === 2) {
        work = poolWork(["a", "b"]);
      } else if (looks === 4) {
        engines = 3;
      } else if (looks === 6) {
        stop = true;
        for (const id of ends.keys()) ends.get(id)(0);
      }
    },
  });
  assert.equal(code, 0);
  assert.deepEqual([heard[1], heard[2]], [1, 1], "the second, identical nothing-ready look reported nothing");
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(readings, [{ ready: 0, free: 3 }, { ready: 2, free: 3 }, { ready: 0, free: 1 }, { ready: 0, free: 0 }], "a look with two picks, one with the running two skipped, one with every slot taken (twice, said once)");
});

test("31.1 · the dispatcher reports {ready, free: 0} with the queue's count when the pace holds dispatch back, once for two held looks", async () => {
  const readings = [];
  let looks = 0, stop = false;
  const code = await runPool({
    survey: async () => poolWork(["a", "b"]), maxLanes: async () => 2, count: async () => 0,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {}, pace: async () => ({ hold: "pause", windows: ["week"], reason: "the week's budget is spent" }),
    looked: async (reading) => { readings.push(reading); }, launch: async () => 0,
    sleep: async () => {
      looks += 1;
      if (looks === 3) stop = true;
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(readings, [{ ready: 2, free: 0 }]);
});

test("31.1 · the dispatcher reports the queue's whole count beside the free slots, not the picks the slots cap: three ready with one free slot is {ready: 3, free: 1} with one started", async () => {
  const readings = [], started = [];
  let looks = 0, stop = false;
  const code = await runPool({
    survey: async () => poolWork(["a", "b", "c"]), maxLanes: async () => 3, count: async () => 2,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    looked: async (reading) => { readings.push(reading); },
    launch: async (one, { engineUp }) => { started.push(one.id); engineUp(); return 0; },
    sleep: async () => {
      looks += 1;
      if (looks === 1) stop = true;
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(started, ["a"]);
  assert.deepEqual(readings, [{ ready: 3, free: 1 }]);
});

test("31.1 · a full box with work queued reports the queue's count with no free slot, and a survey that fails then reports nothing", async () => {
  const readings = [], said = [];
  let looks = 0, stop = false, failing = false;
  const code = await runPool({
    survey: async () => { if (failing) throw new Error("the library is out of reach"); return poolWork(["a", "b", "c"]); },
    maxLanes: async () => 2, count: async () => 2,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: (line) => said.push(line), launch: async () => assert.fail("a full box starts nothing"),
    looked: async (reading) => { readings.push(reading); },
    sleep: async () => {
      looks += 1;
      if (looks === 1) failing = true;
      if (looks === 3) stop = true;
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(readings, [{ ready: 3, free: 0 }]);
});

test("31.1 · a full box with a cloud that wants overflow surveys once per look, and hands the cloud overflow that same survey", async () => {
  const surveys = [], offered = [];
  let looks = 0, stop = false;
  const code = await runPool({
    survey: async () => { const found = poolWork(["a"]); surveys.push(found); return found; }, maxLanes: async () => 1, count: async () => 1,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {}, launch: async () => assert.fail("a full box starts nothing"),
    cloud: { wants: async () => true, live: async () => [], watching: async () => [], overflow: async (found) => { offered.push(found); } },
    sleep: async () => {
      looks += 1;
      stop = true;
    },
  });
  assert.equal(code, 0);
  assert.equal(looks, 1);
  assert.equal(surveys.length, 1, "the full box's look surveyed once, the cloud overflow reusing it");
  assert.equal(offered.length, 1);
  assert.equal(offered[0], surveys[0], "the cloud overflow was handed the survey the look made");
});

test("31.1 · a looked that rejects or throws never stops the pool: it still looks again and stops with code 0 when told to", async () => {
  for (const failing of [async () => { throw new Error("the activity log is down"); }, () => { throw new Error("thrown at once"); }]) {
    let calls = 0, looks = 0, stop = false;
    const said = [];
    const code = await runPool({
      survey: async () => poolWork([]), maxLanes: async () => 1, count: async () => 0,
      stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: (line) => said.push(line), launch: async () => 0,
      looked: (reading) => { calls += 1; return failing(reading); },
      sleep: async () => {
        looks += 1;
        if (looks === 3) stop = true;
      },
    });
    assert.equal(code, 0);
    assert.ok(calls >= 1, "looked was called");
    assert.ok(looks >= 3, "the pool kept looking after the failed write");
    assert.ok(said.some((line) => / pool reading not recorded \((the activity log is down|thrown at once)\)$/.test(line)), said.join("\n"));
  }
});

test("31.1 · the dispatcher's main hears a given looked with the reading of each look: {ready: 0, free: 0} with five engines running, then {ready: 0, free: 1} with four and nothing to start", async (t) => {
  const b = await box(t), heard = [];
  b.looked = async (reading) => { heard.push(reading); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(heard, [{ ready: 0, free: 0 }, { ready: 0, free: 1 }]);
});

test("31.1 · by default the dispatcher writes a look's reading to storytree's activity log as one pool-looked line from the pool, and the unchanged look after it writes none", async (t) => {
  const { testServerUrl } = await import("@storytree/library/testing/pg");
  const { openActivityLog } = await import("@storytree/session-management");
  const b = await box(t, { count: async () => 0, maxLanes: async () => 37 });
  delete b.looked;
  storytreeHomeOnTestLibrary(t, b.lanesDir);
  const log = await openActivityLog(testServerUrl(), { machine: "launch-test" });
  t.after(() => log.close());
  const written = () => log.lines("storytree", { kinds: ["pool-looked"] });
  const before = (await written()).length;
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  assert.equal(b.events.filter((one) => one === "sleep").length, 2, "two looks");
  const added = (await written()).slice(before);
  assert.deepEqual(added.map(({ kind, session, harness, source, ready, free }) => ({ kind, session, harness, source, ready, free })),
    [{ kind: "pool-looked", session: POOL_SESSION, harness: "pool", source: "tool", ready: 0, free: 37 }], b.lines.join("\n"));
});

test("26.1 · a dispatcher lane asking for room after a command-line starter does not take the room they wait for first", async (t) => {
  const dir = await folder(t);
  const leases = leaseOpener(t), key = newKey();
  const gates = { cli: [], lane: [] };
  const sleeper = (name) => () => new Promise((go) => gates[name].push(go));
  const wake = (name) => gates[name].splice(0).forEach((go) => go());
  let engines = 1, tail = Promise.resolve();
  const count = async () => engines;
  const started = [], waits = [];
  const cli = reserveSlot({ leases, key, max: 1, count, reason: "command line", pid: process.pid, onWait: () => {}, sleep: sleeper("cli") });
  await waitUntil(() => gates.cli.length === 1, 10_000, "the command-line starter waiting");
  const lane = laneOnce({ increment: "increment_one", brief: { path: join(dir, "brief.md"), text: "brief" }, log: join(dir, "l.log"), err: join(dir, "l.err"), addDirs: [], repo: dir,
    maxLanes: async () => 1, count, reading: async () => NO_ROOM, leases, slotKey: key, lock: (fn) => { const run = tail.then(async () => fn()); tail = run.catch(() => {}); return run; }, prepare: async () => {}, sleep: sleeper("lane"), say: (line) => waits.push(line),
    runLane: async () => { started.push("lane"); return 0; } });
  await waitUntil(() => gates.lane.length === 1, 10_000, "the lane waiting");
  engines = 0;
  wake("lane");
  await waitUntil(() => gates.lane.length === 1, 10_000, "the lane looked again and waited");
  assert.deepEqual(started, [], "the freed slot was not given to the later lane");
  wake("cli");
  const first = await cli;
  assert.deepEqual(started, []);
  await first.release();
  wake("lane");
  assert.equal(await lane, 0);
  assert.deepEqual(started, ["lane"]);
  assert.equal(waits.filter((line) => /waiting for room \(1 engines running[^)]*\) before increment_one/.test(line)).length, 1, "said once");
});

test("30.3 · a dispatcher lane held for headroom says once that it waits for room, naming the engines running, the free CPU and free memory read and the reserve, and nothing more until it starts", async (t) => {
  const dir = await folder(t);
  const lines = [], started = [];
  let engines = 3, looks = 0, tail = Promise.resolve();
  const lane = await laneOnce({ increment: "increment_one", brief: { path: join(dir, "brief.md"), text: "brief" }, log: join(dir, "l.log"), err: join(dir, "l.err"), addDirs: [], repo: dir,
    maxLanes: async () => 3, count: async () => engines, reading: async () => NO_ROOM, leases: leaseOpener(t), slotKey: newKey(), now,
    lock: (fn) => { const run = tail.then(async () => fn()); tail = run.catch(() => {}); return run; }, prepare: async () => {},
    sleep: async () => { looks += 1; if (looks === 3) engines = 2; }, say: (line) => lines.push(line),
    runLane: async () => { started.push("lane"); return 0; } });
  assert.equal(lane, 0);
  assert.deepEqual(started, ["lane"], "it started once room opened");
  assert.equal(looks, 3, "it looked three times");
  const waiting = lines.filter((line) => /waiting/.test(line));
  assert.equal(waiting.length, 1, `said once: ${lines.join(" | ")}`);
  assert.match(waiting[0], new RegExp(`waiting for room \\(3 engines running; ${NO_ROOM_TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\) before increment_one`));
});

test("26.4 · with the library out of reach the dispatcher starts no lane, says it is not starting the increment and why, and keeps running", async (t) => {
  let tail = Promise.resolve();
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n", leases: unreachableLeases,
    runLane: async () => assert.fail("no engine starts outside the count"),
    sleep: async () => { b.events.push("sleep"); if (b.events.filter((one) => one === "sleep").length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); } });
  assert.equal(await main(["pool"], b), 0, "the dispatcher ran on until stopped");
  const status = b.lines.join("\n");
  assert.match(status, /not starting increment_one: .*library cannot be reached/i);
  assert.doesNotMatch(status, /start increment_one$/m);
  assert.match(status, /stopped by pool-stop/);
  assert.equal(await laneOnce({ increment: "increment_two", brief: { path: join(b.lanesDir, "two.md"), text: "x" }, log: "l", err: "e", addDirs: [], repo: b.lanesDir, maxLanes: async () => 5,
    count: async () => 0, leases: unreachableLeases, slotKey: newKey(), lock: (fn) => { const run = tail.then(async () => fn()); tail = run.catch(() => {}); return run; }, prepare: async () => assert.fail(), sleep: async () => assert.fail(),
    runLane: async () => assert.fail(), say: () => {} }), NOT_STARTED);
});

test("3.45 · the survey carries no body: `pool` reads a picked increment's body by id to choose its brief, leaves one whose body is unread for the next survey, and surveys the cloud lanes' increments by id", async (t) => {
  const asked = [], bodies = [];
  const b = await box(t, {
    survey: async (project, options) => {
      asked.push([project, options]);
      const work = poolWork(["increment_review", "increment_unread"]);
      return { ...work, increments: work.increments.map(({ body: _body, ...one }) => one) };
    },
    body: async (one) => {
      bodies.push(one.id);
      if (one.id === "increment_unread") throw new Error("connection reset");
      return "needs: read-only, blind";
    },
    cloud: { live: async () => [], wants: async () => false, overflow: async () => {}, watching: async () => ["increment_cloud"] },
    count: async () => 0, maxLanes: async () => 2,
  });
  const ran = [];
  b.runLane = async (options) => { ran.push(await readFile(options.brief, "utf8")); options.say("2026-10-08T04:00:00Z engine claude allowance used"); return 0; };
  let sleeps = 0;
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (++sleeps === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(ran.length, 1, "only the one whose body was read ran");
  assert.ok(ran[0].startsWith("# Pool lane: increment_review") && ran[0].includes(await poolRules("needs: read-only")) && /blind reviewer/.test(ran[0]), "its brief chosen by the body read by id");
  assert.ok(bodies.includes("increment_review") && bodies.includes("increment_unread"));
  assert.ok(b.lines.some((line) => /increment_unread not started: its body is unread \(connection reset\)/.test(line)), b.lines.join("\n"));
  assert.deepEqual(asked[0], ["storytree", { also: ["increment_cloud"] }], "the cloud lanes' increments are surveyed by id");

  asked.length = 0;
  sleeps = 0;
  b.cloud = { ...b.cloud, watching: async () => { throw new Error("ledger unreadable"); } };
  await rm(join(b.lanesDir, "pool-stop"));
  await rm(join(b.lanesDir, "pool.pid"), { force: true });
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(asked[0], ["storytree", { also: [] }]);
});

test("3.9 · `pool` starts each ready increment under the shared lock with the repository's pool brief, read-only work with the read-only rules", async (t) => {
  const b = await box(t, {
    survey: async () => poolWork(["increment_build", "increment_review"], { bodies: { increment_review: "needs: read-only, blind" } }),
    count: async () => 0, maxLanes: async () => 2,
  });
  const ran = [], followed = [];
  b.runLane = async (options) => { ran.push(await readFile(options.brief, "utf8")); followed.push(options.increment); options.say("2026-10-08T04:00:00Z engine claude allowance used"); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (ran.length >= 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const build = ran.find((brief) => brief.startsWith("# Pool lane: increment_build"));
  const review = ran.find((brief) => brief.startsWith("# Pool lane: increment_review"));
  assert.ok(build.includes(localBrief(await poolRules(""))) && /no write fence/i.test(build));
  assert.ok(review.includes(localBrief(await poolRules("needs: read-only"))) && /blind reviewer/.test(review));
  assert.ok(b.lines.some((line) => /start increment_build/.test(line)) && b.lines.some((line) => /end increment_review exit 0/.test(line)));
  assert.equal(b.events.filter((one) => one === "lock").length, 2);
  assert.deepEqual(followed.sort(), ["increment_build", "increment_review"], "the runner checks what each lane left for its increment");
  b.argsOf = async () => "node launch.mjs pool";
  await writeFile(join(b.lanesDir, "pool.pid"), "99\n");
  assert.equal(await main(["pool"], b), 1, "one dispatcher at a time");
});

test("3.22 · an increment that closes or is claimed between the survey and its lane's start starts no lane, and one claimed meanwhile starts once that claim clears", async (t) => {
  let closed = false, claims = [];
  const work = () => {
    const found = poolWork(["increment_closes", "increment_claimed"], { claims });
    if (closed) found.increments[0].status = "closed";
    return found;
  };
  const ran = [];
  const b = await box(t, {
    survey: async () => work(), count: async () => 0, maxLanes: async () => 2,
    prepare: async () => {
      if (closed) return;
      closed = true;
      claims = [{ increment: "increment_claimed", session: "other", holder: "live", since: "2026-10-08T03:59:00Z" }];
    },
    runLane: async (options) => { ran.push(options.increment); return 0; },
    sleep: async () => {
      await new Promise((go) => setImmediate(go));
      if (b.lines.some((line) => /not starting increment_claimed/.test(line))) claims = [];
      if (ran.length) await writeFile(join(b.lanesDir, "pool-stop"), "");
    },
  });
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(ran, ["increment_claimed"], "the closed one never starts; the claimed one starts once its claim clears, with no back-off");
  const status = b.lines.join("\n");
  assert.match(status, /not starting increment_closes: it is closed/);
  assert.match(status, /not starting increment_claimed: held by live session other/);
  assert.ok(!/start increment_closes/.test(status));
});

test("3.10 · the dispatcher restarts between sessions when its own code changes, and not otherwise", async () => {
  const lines = [], started = [], ends = new Map(), refreshed = [];
  let version = "tree-a", engines = 0;
  const code = await runPool({
    survey: async () => poolWork(["a", "b"]), maxLanes: async () => 1, count: async () => engines,
    codeVersion: async () => version, refresh: async () => { refreshed.push(version); },
    stopFile: "/lanes/pool-stop", exists: async () => false, now, say: (line) => lines.push(line),
    launch: (one, { engineUp }) => new Promise((done) => {
      started.push(one.id); engines += 1; engineUp();
      ends.set(one.id, () => { engines -= 1; lines.push(`ended ${one.id}`); done(0); });
    }),
    sleep: async () => { version = "tree-b"; setImmediate(() => ends.get("a")()); },
  });
  assert.equal(code, 3);
  assert.deepEqual(started, ["a"], "nothing new starts once the code changed; b waits for the restarted dispatcher");
  assert.deepEqual(lines.slice(-2).map((line) => line.replace(/^\S+Z /, "")), ["ended a", "dev loop code changed (tree-a → tree-b): restarting"],
    "the running session ends before the dispatcher does");

  version = "tree-a";
  const idle = await runPool({
    survey: async () => { throw new Error("record was written on schema version 3, which is newer than version 2"); },
    maxLanes: async () => 1, count: async () => 0, codeVersion: async () => version, refresh: async () => { refreshed.push("idle"); version = "tree-c"; },
    stopFile: "/lanes/pool-stop", exists: async () => false, now, say: () => {}, launch: async () => assert.fail("nothing launches"), sleep: async () => {},
  });
  assert.equal(idle, 3, "a failing survey brings the checkout up to date and restarts on the new code");
  assert.deepEqual(refreshed, ["idle"], "the checkout is refreshed only when no session starts");

  let stop = false;
  const steady = await runPool({
    survey: async () => poolWork([]), maxLanes: async () => 1, count: async () => 0, codeVersion: async () => "tree-a", refresh: async () => { refreshed.push("steady"); },
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {}, launch: async () => 0, sleep: async () => { stop = true; },
  });
  assert.equal(steady, 0, "unchanged code: no restart");
  assert.deepEqual(refreshed, ["idle", "steady"]);

  let tree = "tree-a", endSession;
  const slowStarted = [];
  const slow = await runPool({
    survey: async () => poolWork(["a", "b"]), maxLanes: async () => 1, count: async () => 0,
    codeVersion: () => {
      const seen = tree, end = endSession;
      if (!end) return Promise.resolve(seen);
      endSession = undefined;
      tree = "tree-b";
      end(0);
      return new Promise((go) => setImmediate(go)).then(() => seen);
    },
    stopFile: "/lanes/pool-stop", exists: async () => false, now, say: () => {},
    launch: (one) => { slowStarted.push(one.id); return new Promise((done) => { endSession = done; }); },
    sleep: async () => {},
  });
  assert.deepEqual({ slow, slowStarted }, { slow: 3, slowStarted: ["a"] }, "a version read from before the session ended never lets the next one start");
});

test("3.10 · its own code is the code it runs: a merge touching only other dev loop code leaves it starting work", async (t) => {
  const repo = await folder(t);
  const git = (...args) => run("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  const commit = async (path, text) => {
    await mkdir(join(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), text);
    await git("add", "-A");
    await git("commit", "-qm", path);
  };
  await git("init", "-q");
  await commit(`${RUNNER}/launch.mjs`, "pool v1");
  await commit("packages/dev-loop/src/test-runner.mjs", "tests v1");
  const config = join(await folder(t), "agent-pool.json");
  const dispatch = async (merge) => {
    const started = [];
    let stop = false;
    const code = await runPool({
      survey: async () => poolWork(["a", "b"]), maxLanes: async () => 1, count: async () => 0,
      codeVersion: () => codeVersion({ repo, config }), refresh: async () => {},
      stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
      launch: async (one) => { started.push(one.id); if (started.length === 1) await merge(); return 0; },
      sleep: async () => { if (started.length >= 2) stop = true; },
    });
    return { code, started };
  };
  const elsewhere = await dispatch(() => commit("packages/dev-loop/src/test-runner.mjs", "tests v2"));
  assert.deepEqual(elsewhere, { code: 0, started: ["a", "b"] }, "the test runner changed: no restart, and b starts after the merge");
  const own = await dispatch(() => commit(`${RUNNER}/launch.mjs`, "pool v2"));
  assert.deepEqual(own, { code: 3, started: ["a"] }, "the dispatcher's code changed: it restarts, starting nothing more");
  const configured = await dispatch(() => writeFile(config, "{\"sessions\": 4}"));
  assert.deepEqual(configured, { code: 3, started: ["a"] }, "the pool's configuration changed: it restarts to read it");

  const pooled = await box(t, { survey: async () => poolWork(["a", "b"]), count: async () => 0, maxLanes: async () => 1, rules: async () => "Pool rules.\n",
    repo, codeRepo: repo, configFile: config, runLane: async (options) => { pooled.briefs.push(await readFile(options.brief, "utf8")); await writeFile(config, "{\"sessions\": 4, \"addDirs\": [\"/wt\"]}"); return 0; } });
  pooled.sleep = async () => { await new Promise((go) => setImmediate(go)); if (pooled.briefs.length > 1) await writeFile(join(pooled.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], pooled), 3, "its configuration changed under it, past what it reads live (3.39): it restarts");
  assert.equal(pooled.briefs.length, 1, "starting nothing more");

  const checkout = await folder(t);
  const fromFactory = await box(t, { survey: async () => poolWork(["a", "b"]), count: async () => 0, maxLanes: async () => 1, rules: async () => "Pool rules.\n",
    repo: checkout, codeRepo: repo, configFile: join(checkout, "agent-pool.json"),
    runLane: async (options) => { fromFactory.briefs.push(await readFile(options.brief, "utf8")); await commit(`${RUNNER}/launch.mjs`, "pool v3"); return 0; } });
  fromFactory.sleep = async () => { await new Promise((go) => setImmediate(go)); if (fromFactory.briefs.length > 1) await writeFile(join(fromFactory.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], fromFactory), 3, "its code changed in the factory: it restarts");
  assert.equal(fromFactory.briefs.length, 1, "starting nothing more");
});

test("3.11 · with free slots and nothing ready, one planning session starts for a qualifying arc, never two at once", async (t) => {
  const arcs = [{ id: "arc_old", state: "active", title: "Old", created: "2026-10-01T00:00:00Z", openQuestions: 0 },
    { id: "arc_new", state: "active", title: "New", created: "2026-10-02T00:00:00Z", openQuestions: 0 }];
  const started = [], ends = new Map();
  let looks = 0, stop = false;
  const code = await runPool({
    survey: async () => ({ ...poolWork([]), arcs }), maxLanes: async () => 3, count: async () => 0,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    launch: (one, { engineUp }) => new Promise((done) => { started.push(`${one.plan ? "plan" : "build"}:${one.id}`); engineUp(); ends.set(one.id, done); }),
    sleep: async () => {
      looks += 1;
      await new Promise((go) => setImmediate(go));
      if (looks === 3) { assert.deepEqual(started, ["plan:arc_old"], "three free slots, one planning session"); ends.get("arc_old")(0); }
      else if (looks === 5) { assert.deepEqual(started, ["plan:arc_old", "plan:arc_new"], "each arc planned once"); ends.get("arc_new")(0); stop = true; }
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(started, ["plan:arc_old", "plan:arc_new"]);

  const b = await box(t, { survey: async () => ({ ...poolWork([]), arcs: [arcs[0]] }), count: async () => 0, maxLanes: async () => 1 });
  b.runLane = async (options) => { b.briefs.push(await readFile(options.brief, "utf8")); assert.equal(options.increment, undefined, "a planning lane is not checked for a push"); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.ok(b.briefs[0].startsWith("# Planning lane: arc_old\n\nYour arc: arc_old (Old)."));
  assert.ok(b.briefs[0].includes(await planRules()) && /never build/i.test(b.briefs[0]));
});

test("3.25 · a dispatcher configured machineOnly starts only work tagged to its machine and never a planning lane, even with an arc to plan (ADR-1179 D2)", async (t) => {
  const arcs = [{ id: "arc_old", state: "active", title: "Old", created: "2026-10-01T00:00:00Z", openQuestions: 0 }];
  const work = poolWork(["any", "mine"]);
  work.increments[1].machine = "laptop";
  const b = await box(t, { survey: async () => ({ ...work, here: "laptop", arcs }), count: async () => 0, maxLanes: async () => 2 });
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ machineOnly: true }));
  let looks = 0;
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (++looks === 3) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(b.briefs.map((brief) => brief.split("\n")[0]), ["# Pool lane: mine"], "the laptop's own work, and no planning lane for the arc");
});

test("3.14 · an arc it planned in a state it remembers is not planned again after a restart, and is once that state changes", async (t) => {
  const arc = { id: "arc_owner", state: "active", title: "Owner", created: "2026-10-01T00:00:00Z", openQuestions: 0 };
  const waiting = (ids) => ({ ...poolWork(ids), increments: poolWork(ids).increments.map((one) => ({ ...one, arc: arc.id })), arcs: [arc], holds: { waits: {}, heldOn: {}, waitsFor: Object.fromEntries(ids.map((id) => [id, [{ releaser: "event", note: "Apple renews the certificate", holds: true }]])) } });
  const restart = async (b, work) => {
    const started = [];
    b.survey = async () => work;
    b.runLane = async (options) => { started.push((await readFile(options.brief, "utf8")).split("\n")[0]); return 0; };
    let looks = 0;
    b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (++looks === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
    assert.equal(await main(["pool"], b), 0);
    await rm(join(b.lanesDir, "pool-stop"));
    return started;
  };
  const b = await box(t, { count: async () => 0, maxLanes: async () => 2 });
  assert.deepEqual(await restart(b, waiting(["cert"])), ["# Planning lane: arc_owner"]);
  assert.deepEqual(await restart(b, waiting(["cert"])), [], "restarted, with nothing changed on the arc: no second planning lane");
  assert.deepEqual(await restart(b, waiting(["cert", "next"])), ["# Planning lane: arc_owner"], "a newly parked increment changes it");
});

test("3.12 · an increment handed to the watcher is not offered while its hand-off stands, its fix session running or not", async (t) => {
  const b = await box(t, { survey: async () => poolWork(["increment_handed", "increment_fixing", "increment_free"]), count: async () => 0, maxLanes: async () => 3 });
  await mkdir(join(b.lanesDir, "watch"), { recursive: true });
  await writeFile(join(b.lanesDir, "watch", "41.json"), JSON.stringify({ pr: 41, increment: "increment_handed", fixes: [], fixing: null }));
  await writeFile(join(b.lanesDir, "watch", "42.json"), JSON.stringify({ pr: 42, increment: "increment_fixing", fixes: [{}], fixing: { pid: 7 } }));
  const started = [];
  b.runLane = async (options) => { started.push((await readFile(options.brief, "utf8")).split("\n")[0]); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(started, ["# Pool lane: increment_free"], "the handed-over increment and the one a fix session works are left to the watcher");
});

test("3.13 · with free slots and nothing ready the dispatcher looks again within minutes; full slots poll, and a failing survey backs off", async () => {
  const pauses = [];
  let looks = 0, stop = false, fail = false, engines = 0;
  await runPool({
    survey: async () => { if (fail) throw new Error("library down"); return poolWork([]); }, maxLanes: async () => 2, count: async () => engines,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {}, launch: async () => 0,
    sleep: async (ms) => {
      pauses.push(ms);
      looks += 1;
      if (looks === 1) engines = 2;
      else if (looks === 2) { engines = 0; fail = true; }
      else stop = true;
    },
  });
  assert.deepEqual(pauses, [2 * 60_000, 60_000, 15 * 60_000], "idle with free slots: two minutes; every slot busy: a minute without a survey; survey failed: fifteen");
});

async function realCap(b, fields = {}) {
  b.home = b.lanesDir;
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, ...fields }));
  delete b.maxLanes;
  return b;
}

test("30.1 · with no hand pin the dispatcher starts a lane whatever the engines already running while headroom lasts; a hand pin still bounds it", async (t) => {
  const free = await realCap(await box(t, { survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n", count: async () => 1000, reading: async () => TWO_ROOM }));
  assert.equal(await main(["pool"], free), 0);
  assert.equal(free.briefs.length, 1, `a thousand engines run, the box has room for two more and none is pinned: the lane starts\n${free.lines.join("\n")}`);

  const pinned = await realCap(await box(t, { survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n", count: async () => 1000, reading: async () => TWO_ROOM,
    runLane: async () => assert.fail("a hand pin of 1000 bounds the engines at 1000") }), { sessions: 1000 });
  assert.equal(await main(["pool"], pinned), 0);
  assert.deepEqual(pinned.briefs, [], "the pinned dispatcher starts none beside its thousand engines");
});

test("30.2 · the dispatcher starts as many lanes as the box has room for and no more, and one more as an ending engine gives its room back", async (t) => {
  let running = 0, stopping = false;
  let started = [];
  const ends = new Map();
  const b = await realCap(await box(t, { survey: async () => poolWork(["a", "b", "c", "d"]), rules: async () => "Pool rules.\n", count: async () => running,
    reading: async () => readingWith({ cores: 12, load: 5 + 2 * running, freeGiB: 100 }) }));
  b.runLane = async (options) => {
    running += 1;
    started.push(options.increment);
    options.onSpawn();
    options.say("2026-10-08T04:00:00Z engine codex Codex weekly allowance 77% used");
    await new Promise((end) => (stopping ? end() : ends.set(options.increment, end)));
    running -= 1;
    return 0;
  };
  let script;
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    script ??= (async () => {
      try {
        await waitUntil(() => started.length >= 2, 10_000, "two lanes started");
        await quietFor(() => started.length > 2, 300, "a third lane starting beside the first two");
        started = [...started].sort();
        assert.deepEqual(started, ["a", "b"], "7 cores free less the reserve's 2 is room for two");
        ends.get("a")();
        await waitUntil(() => started.length >= 3, 10_000, "one more lane started once an engine ended");
        await quietFor(() => started.length > 3, 300, "a fourth lane starting");
        started = [...started].sort();
        assert.deepEqual(started, ["a", "b", "c"], "one engine's end gave room for one more");
      } finally {
        stopping = true;
        for (const end of ends.values()) end();
        await writeFile(join(b.lanesDir, "pool-stop"), "");
      }
    })();
  };
  assert.equal(await main(["pool"], b), 0);
  await script;
});

test("30.2 · a box whose load and memory cannot be read holds nothing back: the dispatcher starts every ready lane", async (t) => {
  const b = await realCap(await box(t, { survey: async () => poolWork(["a", "b", "c"]), rules: async () => "Pool rules.\n", count: async () => 1000,
    reading: async () => ({ cores: 12, load1: NaN, load5: NaN, memAvailable: NaN }) }));
  assert.equal(await main(["pool"], b), 0);
  assert.equal(b.briefs.length, 3, `no /proc to read: all three ready lanes start\n${b.lines.join("\n")}`);
});

test("30.4 · with no room the dispatcher starts no lane and says once that it holds back dispatch with the box's reading, and once when room opens; its cloud overflow fires while it holds", async (t) => {
  let reading = NO_ROOM, sleeps = 0, held;
  const spilled = [];
  const cloud = { wants: async () => true, live: async () => [], watching: async () => [], overflow: async (found) => { spilled.push(found.increments.map((one) => one.id)); } };
  const b = await realCap(await box(t, { survey: async () => poolWork(["a"]), rules: async () => "Pool rules.\n", count: async () => 3, reading: async () => reading, cloud }));
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    sleeps += 1;
    if (sleeps === 4) { held = { started: b.briefs.length, spilled: spilled.length, lines: [...b.lines] }; reading = TWO_ROOM; }
    if (sleeps > 4 && b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(held.started, 0, "no lane starts while the box has no room");
  assert.deepEqual(spilled[0], ["a"], "the cloud overflow was offered the ready work while dispatch was held");
  assert.equal(held.lines.filter((line) => /holding back dispatch/.test(line)).length, 1, `said once over four looks: ${held.lines.join(" | ")}`);
  const hold = held.lines.find((line) => /holding back dispatch/.test(line));
  assert.ok(hold.includes("3 engines running") && hold.includes(NO_ROOM_TEXT), hold);
  assert.equal(b.briefs.length, 1, "the lane starts once room opens");
  const opened = b.lines.filter((line) => /room open/.test(line));
  assert.equal(opened.length, 1, `said once when room opens: ${b.lines.join(" | ")}`);
  assert.ok(opened[0].includes(TWO_ROOM_TEXT), opened[0]);
  assert.equal(b.lines.filter((line) => /holding back dispatch/.test(line)).length, 1, "the hold is not said again");
});

const unstamped = (lines) => lines.map((line) => line.replace(/^\S+ /, ""));
const HELD_SAID = `holding back dispatch for the test line: ${LONG_LINE_TEXT}`;
const LIFTED_SAID = `test line short again: ${SHORT_LINE_TEXT}`;
const unreadSaid = (why) => `test line unread (${why}): holding no lane back for it`;
const PLANNABLE = { id: "arc_plan", state: "active", title: "Plan me", created: "2026-10-01T00:00:00Z", openQuestions: 0 };

async function poolThroughLines(states, extra) {
  const lines = [], started = [], snapshots = [], ends = [];
  let at = 0, stop = false;
  const code = await runPool({
    survey: async () => poolWork([]), maxLanes: async () => 2, count: async () => 0, testLine: async () => states[at].line,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: (line) => lines.push(line),
    launch: (one, { engineUp }) => new Promise((done) => { started.push(one.id); engineUp(); ends.push(done); }),
    sleep: async () => {
      await new Promise((go) => setImmediate(go));
      snapshots.push([...started]);
      if (at < states.length - 1) at += 1;
      else { stop = true; for (const done of ends) done(0); }
    },
    ...extra(() => states[at]),
  });
  assert.equal(code, 0);
  return { lines: unstamped(lines), snapshots };
}

test("30.10 · while the test line holds, the dispatcher starts neither a build lane nor a planning lane and its cloud overflow fires for the ready work; a lane already running carries on, and each starts once the line is short", async () => {
  const started = [], offered = [], ends = [];
  let line = SHORT_LINE, ids = ["a"], looks = 0, stop = false, held;
  const cloud = { wants: async () => true, live: async () => [], watching: async () => [], overflow: async (found) => { offered.push(found.increments.map((one) => one.id)); } };
  assert.equal(await runPool({
    survey: async () => poolWork(ids), maxLanes: async () => 3, count: async () => 0, testLine: async () => line, cloud, idleMs: 0,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    launch: (one, { engineUp }) => new Promise((done) => { started.push(one.id); engineUp(); ends.push(done); }),
    sleep: async () => {
      looks += 1;
      await new Promise((go) => setImmediate(go));
      if (looks === 1) { line = LONG_LINE; ids = ["a", "b"]; }
      else if (looks === 4) { held = { started: [...started], offered: [...offered] }; line = SHORT_LINE; }
      else if (looks === 5) { stop = true; for (const done of ends) done(0); }
    },
  }), 0);
  assert.deepEqual(held.started, ["a"], "the line holds: b is not started beside the running a, though two slots are free");
  assert.deepEqual(held.offered[0], ["a", "b"], "the cloud overflow was offered the ready work while dispatch was held");
  assert.deepEqual(started, ["a", "b"], "b starts once the line is short");

  const plans = [];
  let planLine = LONG_LINE, planLooks = 0, planStop = false, plansHeld;
  assert.equal(await runPool({
    survey: async () => ({ ...poolWork([]), arcs: [PLANNABLE] }), maxLanes: async () => 3, count: async () => 0, testLine: async () => planLine,
    stopFile: "/lanes/pool-stop", exists: async () => planStop, now, say: () => {},
    launch: async (one, { engineUp }) => { plans.push([one.id, one.plan]); engineUp(); return 0; },
    sleep: async () => {
      const look = (planLooks += 1);
      await new Promise((go) => setImmediate(go));
      if (look === 3) { plansHeld = [...plans]; planLine = SHORT_LINE; }
      else if (look >= 4) planStop = true;
    },
  }), 0);
  assert.deepEqual(plansHeld, [], "no planning lane while the line holds");
  assert.deepEqual(plans, [["arc_plan", true]], "planned once the line is short");
});

async function boxOnItsOwnLine(t, { waiting, config }) {
  const home = await folder(t);
  storytreeHomeOnTestLibrary(t, home);
  const line = await queuedRuns(t, home, waiting);
  const b = await box(t, { rules: async () => "Pool rules.\n", count: async () => 0 });
  delete b.testLine;
  b.env.STORYTREE_HOME = home;
  const configure = (fields) => writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ machine: "another-machine", lanes: b.lanesDir, ...fields }));
  await configure(config);
  return { b, line, configure };
}

async function poolDriven(b, script) {
  let driven;
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    if (driven) return;
    driven = Promise.resolve().then(script).finally(() => writeFile(join(b.lanesDir, "pool-stop"), ""));
    driven.catch(() => {});
  };
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  await driven;
}

async function heldThenEased(b, ease) {
  const offered = [];
  let held;
  b.cloud = { wants: async () => true, live: async () => [], watching: async () => [], overflow: async (found) => { offered.push(found.increments.map((one) => one.id)); } };
  await poolDriven(b, async () => {
    await waitUntil(() => b.briefs.length || offered.length, 10_000, "a lane starting, or the ready work offered to the cloud");
    await quietFor(() => b.briefs.length, 300, "a lane starting while the set number of runs wait");
    held = { offered: [...offered], lines: unstamped(b.lines) };
    await ease();
    await waitUntil(() => b.briefs.length, 10_000, "the lane starting once the line no longer holds it");
  });
  return held;
}

test("30.10 · the dispatcher reads its own machine's heavy-run line: with the set number of runs waiting it starts no lane and fires the cloud, with one fewer it starts the lane; a machine-only dispatcher is not held", async (t) => {
  const { b, line } = await boxOnItsOwnLine(t, { waiting: 2, config: { testLine: 2 } });
  b.survey = async () => poolWork(["increment_one"]);
  const held = await heldThenEased(b, () => line.leave());
  assert.deepEqual(held.offered[0], ["increment_one"]);
  assert.ok(held.lines.includes("holding back dispatch for the test line: 2 whole test runs waiting, set length 2"), held.lines.join(" | "));
  assert.ok(unstamped(b.lines).includes("test line short again: 1 whole test run waiting, set length 2"), b.lines.join(" | "));
  assert.equal(b.briefs.length, 1, "one run waits, one fewer than the set length: the lane starts");

  const laptop = await boxOnItsOwnLine(t, { waiting: 2, config: { testLine: 2, machineOnly: true } });
  const tagged = poolWork(["increment_laptop"]);
  tagged.increments[0].machine = "laptop";
  laptop.b.survey = async () => ({ ...tagged, here: "laptop" });
  await poolDriven(laptop.b, () => waitUntil(() => laptop.b.briefs.length, 10_000, "a machine-only dispatcher's lane starting with the line at its set length"));
  assert.equal(laptop.b.briefs.length, 1, laptop.b.lines.join(" | "));
});

test("30.15 · the running dispatcher reads the set length again from its machine's file: raised past the runs waiting, a held lane starts", async (t) => {
  const { b, configure } = await boxOnItsOwnLine(t, { waiting: 2, config: { testLine: 2 } });
  b.survey = async () => poolWork(["increment_one"]);
  await heldThenEased(b, () => configure({ testLine: 3 }));
  assert.equal(b.briefs.length, 1, `started once the set length read three: ${b.lines.join(" | ")}`);
});

test("30.11 · a picked build lane whose test line grew long while it waited to start starts no engine, says why, and is started once the line is short", async (t) => {
  let line = SHORT_LINE, grown = false;
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n", count: async () => 0, testLine: async () => line,
    prepare: async () => { if (!grown) line = LONG_LINE; grown = true; } });
  await poolDriven(b, async () => {
    await waitUntil(() => b.lines.some((one) => one.includes("not starting increment_one")), 10_000, "the picked lane refused at its start");
    await quietFor(() => b.briefs.length, 300, "an engine starting while the line holds");
    line = SHORT_LINE;
    await waitUntil(() => b.briefs.length, 10_000, "the lane starting once the line is short");
  });
  const said = unstamped(b.lines);
  assert.ok(said.includes(`not starting increment_one: ${LONG_LINE_TEXT}`), said.join(" | "));
  assert.ok(said.indexOf("start increment_one") > said.indexOf(`not starting increment_one: ${LONG_LINE_TEXT}`), said.join(" | "));
  assert.equal(b.briefs.length, 1, "started once the line is short, with no back-off");
});

test("30.11 · a picked planning lane whose test line grew long while it waited to start starts no engine, and its arc is not remembered as planned", async (t) => {
  let line = SHORT_LINE;
  const b = await box(t, { survey: async () => ({ ...poolWork([]), arcs: [PLANNABLE] }), count: async () => 0, testLine: async () => line,
    prepare: async () => { line = LONG_LINE; } });
  await poolDriven(b, () => waitUntil(() => b.lines.some((one) => one.includes("not starting arc_plan")), 10_000, "the picked planning lane refused at its start"));
  assert.ok(unstamped(b.lines).includes(`not starting arc_plan: ${LONG_LINE_TEXT}`), b.lines.join(" | "));
  assert.equal(b.briefs.length, 0, "no planning engine while the line holds");

  await rm(join(b.lanesDir, "pool-stop"));
  await rm(join(b.lanesDir, "pool.pid"), { force: true });
  line = SHORT_LINE;
  b.prepare = async () => {};
  await poolDriven(b, () => waitUntil(() => b.briefs.length, 10_000, "the arc planned again after a restart"));
  assert.equal(b.briefs.length, 1, `the arc is offered again, even after a restart: ${b.lines.join(" | ")}`);
  assert.ok(b.briefs[0].startsWith("# Planning lane: arc_plan"), b.briefs[0]);
});

test("30.13 · the dispatcher handed a refusing, a failing or a silent lease record starts its lane and says once that the test line is unread", async (t) => {
  const { readTestLine } = await import("./test-line.mjs");
  const records = { refusing: unreachableLeases, failing: async () => { throw new Error("the lease tables are gone"); }, silent: () => new Promise(() => {}) };
  for (const [kind, leases] of Object.entries(records)) {
    let reads = 0;
    const b = await box(t, { survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n", count: async () => 0,
      testLine: () => { reads += 1; return readTestLine({ limit: 1, env: { STORYTREE_HOME: "/storytree-home" }, leases, timeoutMs: 20 }); } });
    await poolDriven(b, () => waitUntil(() => b.briefs.length && reads >= 5, 10_000, `${kind}: the lane starting and the line read again`));
    assert.equal(b.briefs.length, 1, `${kind}: the lane starts: ${b.lines.join(" | ")}`);
    const said = unstamped(b.lines).filter((one) => one.includes("test line"));
    assert.equal(said.length, 1, `${kind}: said once: ${said.join(" | ")}`);
    assert.match(said[0], /^test line unread \(.+\): holding no lane back for it$/, kind);
  }
});

test("30.13 · a test line that stops being readable lifts the hold already on, and is said once until the line is read again", async () => {
  const states = [LONG_LINE, { unread: "the lease tables are gone" }, { unread: "another why" }, SHORT_LINE, { unread: "the lease tables are gone" }, { unread: "the lease tables are gone" }]
    .map((line) => ({ line }));
  const { lines, snapshots } = await poolThroughLines(states, () => ({ survey: async () => poolWork(["a"]) }));
  assert.deepEqual(snapshots[0], [], "held while the line is long");
  assert.deepEqual(snapshots[1], ["a"], "the unread line holds nothing: a starts");
  assert.deepEqual(lines.filter((line) => line.includes("unread")), [unreadSaid("the lease tables are gone"), unreadSaid("the lease tables are gone")], lines.join(" | "));
});

test("30.14 · the dispatcher says once that the test line holds, with the runs waiting and the set length, and once when it lifts, apart from the room's lines and whatever the room's state", async () => {
  const open = true, full = false;
  const states = [[SHORT_LINE, open], [LONG_LINE, open], [LONG_LINE, open], [{ waiting: 12, limit: 8, holds: true }, open], [LONG_LINE, full], [SHORT_LINE, full],
    [LONG_LINE, full], [LONG_LINE, open], [SHORT_LINE, open], [SHORT_LINE, open]].map(([line, room]) => ({ line, room }));
  const { lines } = await poolThroughLines(states, (state) => ({
    maxLanes: async () => (state().room ? 2 : 0),
    room: async () => ({ room: state().room ? 2 : 0, said: state().room ? "open room" : "no room" }),
  }));
  assert.deepEqual(lines.filter((line) => /test line|holding back|room open/.test(line)), [
    HELD_SAID,
    "holding back dispatch: 0 engines running; no room",
    LIFTED_SAID,
    HELD_SAID,
    "room open: open room",
    LIFTED_SAID,
  ], lines.join(" | "));
});

test("30.8 · while the test line holds, `slots` and `ready` also say so, their room figures unchanged; a line that is short or unread leaves both as they read", async (t) => {
  const b = await realCap(await box(t, { count: async () => 2, reading: async () => TWO_ROOM, survey: async () => poolWork(["increment_free"]) }));
  const read = async (args, line) => {
    const out = [];
    assert.equal(await main(args, { ...b, testLine: async () => line, out: (one) => out.push(one) }), 0);
    return out;
  };
  const plain = `2 engines running, room for 2 more (${TWO_ROOM_TEXT})`;
  assert.deepEqual(await read(["slots"], LONG_LINE), [`${plain}; no new lanes: ${LONG_LINE_TEXT}`]);
  assert.deepEqual(await read(["slots"], SHORT_LINE), [plain]);
  assert.deepEqual(await read(["slots"], { unread: "boom" }), [plain]);

  const ready = async (line) => JSON.parse((await read(["ready", "x-twin-map-reads-on"], line)).join("\n"));
  const held = await ready(LONG_LINE);
  assert.deepEqual(held.testLine, { waiting: 9, limit: 8 });
  assert.deepEqual([held.running, held.cap, held.room, held.reading], [2, 4, 2, TWO_ROOM_TEXT]);
  for (const line of [SHORT_LINE, { unread: "boom" }]) assert.equal(Object.hasOwn(await ready(line), "testLine"), false, JSON.stringify(line));
});

test("30.8 · `slots` run by plain node reads its machine's own test line and says it holds", async (t) => {
  const home = await folder(t);
  storytreeHomeOnTestLibrary(t, home);
  await queuedRuns(t, home, 2);
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ machine: "another-machine", lanes: home, testLine: 2 }));
  const env = { ...process.env, AGENT_POOL_CONFIG: file };
  delete env.NODE_OPTIONS;
  const { stdout } = await run(process.execPath, [fileURLToPath(new URL("./launch.mjs", import.meta.url)), "slots"], { cwd: home, env });
  assert.match(stdout.trim(), /^\d+ engines running, room for .+\); no new lanes: 2 whole test runs waiting, set length 2$/);
});

test("30.8 · `slots` names the engines running and how many more the headroom has room for, with the free CPU, free memory and reserve", async (t) => {
  const b = await realCap(await box(t, { count: async () => 2, reading: async () => TWO_ROOM }));
  const slots = [];
  assert.equal(await main(["slots"], { ...b, out: (line) => slots.push(line) }), 0);
  assert.deepEqual(slots, [`2 engines running, room for 2 more (${TWO_ROOM_TEXT})`]);
});

test("30.8 · `ready` prints, as JSON, the engines running, the cap (the engines that may run now, a hand pin bounding it), the room and the reading, the lanes folder, the work the pool would start now, each with its arc's priority, and every arc it would plan with nothing ready, each with its state, for the project named", async (t) => {
  const b = await box(t, {
    count: async () => 2, reading: async () => TWO_ROOM,
    survey: async (project) => {
      const work = poolWork(["increment_ranked", "increment_held", "increment_free"], { claims: [{ holder: "live", increment: "increment_held", session: "s1", since: "2026-10-08T00:00:00Z" }] });
      work.increments[0].priority = 1;
      for (const one of work.increments) one.title = `${project}: ${one.id}`;
      work.arcs = [
        { id: "arc_later", state: "active", title: "Later", created: "2026-10-02T00:00:00Z", openQuestions: 0 },
        { id: "arc_increment_free", state: "active", title: "Has ready work", created: "2026-10-01T00:00:00Z", openQuestions: 0 },
        { id: "arc_asked", state: "active", title: "Waits on a question", created: "2026-10-01T00:00:00Z", openQuestions: 1 },
        { id: "arc_first", state: "active", title: "First", created: "2026-10-01T00:00:00Z", openQuestions: 0 },
      ];
      return work;
    },
  });
  await realCap(b);
  const out = [];
  b.out = (line) => out.push(line);
  assert.equal(await main(["ready", "x-twin-map-reads-on"], b), 0);
  assert.deepEqual(JSON.parse(out.join("\n")), {
    running: 2, cap: 4, room: 2, reading: TWO_ROOM_TEXT, lanesDir: b.lanesDir,
    ready: [
      { id: "increment_ranked", title: "x-twin-map-reads-on: increment_ranked", priority: 1 },
      { id: "increment_free", title: "x-twin-map-reads-on: increment_free" },
    ],
    plans: [
      { id: "arc_first", title: "First", state: "[0,[]]" },
      { id: "arc_later", title: "Later", state: "[0,[]]" },
    ],
  });

  const capOf = async (fields, night) => {
    await realCap(b, fields);
    if (night) await writeFile(join(b.lanesDir, "night-max-lanes"), night);
    out.length = 0;
    assert.equal(await main(["ready", "x-twin-map-reads-on"], b), 0);
    return JSON.parse(out.join("\n")).cap;
  };
  assert.equal(await capOf({ sessions: 3 }), 3, "a configured sessions count bounds the cap under the room's");
  assert.equal(await capOf({ sessions: 3 }, "1\n"), 1, "night-max-lanes overrides it live, below it");
  assert.equal(await capOf({ sessions: 3 }, "4\n"), 4, "and above it, to the room's");
});

test("3.21 · `ready --drained` also lists, after the arcs it would plan, every arc drained of its work (closed, no question open) with its state; plain `ready` never does", async (t) => {
  const asked = [];
  const b = await box(t, {
    maxLanes: async () => 4, count: async () => 0,
    survey: async (_project, options) => (asked.push(options), {
      ...poolWork([]),
      arcs: [
        { id: "arc_drained", state: "closed", title: "Drained", created: "2026-10-01T00:00:00Z", openQuestions: 0 },
        { id: "arc_parked", state: "parked", title: "Parked", created: "2026-10-01T00:00:00Z", openQuestions: 0 },
        { id: "arc_active", state: "active", title: "Active", created: "2026-10-02T00:00:00Z", openQuestions: 0 },
      ],
    }),
  });
  const plans = async (args) => {
    const out = [];
    b.out = (line) => out.push(line);
    assert.equal(await main(args, b), 0);
    return JSON.parse(out.join("\n")).plans;
  };
  assert.deepEqual(await plans(["ready", "x-twin-map-reads-on", "--drained"]), [
    { id: "arc_active", title: "Active", state: "[0,[]]" },
    { id: "arc_drained", title: "Drained", state: "[0,[]]" },
  ]);
  assert.deepEqual(await plans(["ready", "x-twin-map-reads-on"]), [{ id: "arc_active", title: "Active", state: "[0,[]]" }]);
  assert.deepEqual(asked, [{ closedTitles: true }, { closedTitles: false }], "only `--drained` asks the survey for closed arcs' titles");
});

test("3.26 · on Windows the checkout lock is a lock file: a second holder waits for the first, a dead holder's file does not block, and a failing holder lets it go", async (t) => {
  const path = join(await folder(t), "night-checkout.lock");
  const order = [], alive = new Set([1, 2]);
  let release, entered;
  const inside = new Promise((go) => { entered = go; });
  const first = withLockFile(path, () => new Promise((go) => { order.push("first"); release = go; entered(); }), { pid: 1, alive: (pid) => alive.has(pid) });
  await inside;
  assert.equal((await readFile(path, "utf8")).trim(), "1", "the lock file names its holder");
  await withLockFile(path, async () => { order.push("second"); }, { pid: 2, alive: (pid) => alive.has(pid),
    sleep: async () => { order.push("wait"); release(); await first; } });
  assert.deepEqual(order, ["first", "wait", "second"]);
  await assert.rejects(readFile(path, "utf8"), { code: "ENOENT" }, "the last holder removed it");
  await writeFile(path, "77\n");
  assert.equal(await withLockFile(path, async () => "ran", { pid: 3, alive: (pid) => pid !== 77, sleep: async () => assert.fail("a dead holder's lock blocked") }), "ran");
  await assert.rejects(withLockFile(path, async () => { throw new Error("prepare failed"); }, { pid: 3, alive: () => true }), /prepare failed/);
  await assert.rejects(readFile(path, "utf8"), { code: "ENOENT" }, "a failing holder lets it go");
});

test("3.26 · the lock file's own liveness check: a live holder, or one it may not signal, is waited on; a gone one's file is taken over", async (t) => {
  const path = join(await folder(t), "night-checkout.lock");
  const gone = 2 ** 31 - 1;
  for (const holder of [process.pid, process.platform === "win32" ? 4 : 1]) {
    await writeFile(path, `${holder}\n`);
    let waited = 0;
    const holding = withLockFile(path, async () => "ran", { pid: 3, sleep: async () => { waited += 1; await rm(path, { force: true }); } });
    assert.equal(await holding, "ran");
    assert.equal(waited, 1, `holder ${holder} is waited on`);
  }
  await writeFile(path, `${gone}\n`);
  assert.equal(await withLockFile(path, async () => "ran", { pid: 3, sleep: async () => assert.fail("a gone holder's lock blocked") }), "ran");
});

test("3.26 · a lock file Windows refuses with EPERM, as while a holder's file is being removed, is waited on and taken", async (t) => {
  const path = join(await folder(t), "lock");
  let refusals = 1, waited = 0;
  const write = async (...args) => {
    if (refusals-- > 0) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    return writeFile(...args);
  };
  assert.equal(await withLockFile(path, async () => "ran", { pid: 3, write, sleep: async () => { waited += 1; } }), "ran");
  assert.equal(waited, 1, "refused once, it waited once, then took the lock");
});

test("3.26 · on Windows the checkout's pnpm install runs through a shell, since pnpm is a .cmd there; git never does, and on Linux nothing does", async () => {
  for (const platform of ["win32", "linux"]) {
    const calls = [];
    await prepareCheckout({ repo: "/repo", platform, exec: async (command, args, options) => { calls.push({ command, shell: options.shell === true }); return { stdout: PUSH_URL }; } });
    assert.deepEqual(calls.filter((call) => call.shell).map((call) => call.command), platform === "win32" ? ["pnpm"] : [], platform);
    assert.ok(calls.some((call) => call.command === "pnpm"));
  }
});

test("3.27 · the start rule holds a lane back on battery and while the library or GitHub does not answer, naming each that refused; a machine with no battery is plugged in", async () => {
  const online = async () => [], offline = async () => ["the library (storytree library read): no answer", "GitHub (gh api rate_limit): gh: not logged in"];
  assert.equal((await startHold({ power: async () => "Offline", refusals: online })).reason, "on battery: a lane starts only while the machine is plugged in");
  assert.equal((await startHold({ power: async () => "Online", refusals: offline })).reason, "offline: the library (storytree library read): no answer; GitHub (gh api rate_limit): gh: not logged in");
  for (const line of ["Online", "Unknown", ""]) assert.equal(await startHold({ power: async () => line, refusals: online }), undefined, `power line ${line || "unread"}`);
  assert.equal(await startHold({ power: async () => { throw new Error("no powershell"); }, refusals: online }), undefined, "an unread power line holds nothing back");
  assert.equal((await startHold({ power: async () => "Offline", refusals: () => assert.fail("probed while on battery") })).windows[0], "power");
});

test("3.27 · on Windows the power line is read by one PowerShell command that loads Microsoft.PowerShell.Utility by its full path under $PSHOME before its Add-Type, and is answered trimmed", async () => {
  const ran = [];
  const line = await readPowerLine({ platform: "win32", exec: async (command, args) => { ran.push({ command, args }); return { stdout: "Offline\r\n" }; } });
  assert.equal(line, "Offline");
  assert.equal(ran.length, 1);
  assert.equal(ran[0].command, "powershell.exe");
  assert.deepEqual(ran[0].args.slice(0, -1), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.deepEqual(ran[0].args.at(-1).split(/;|\n/).map((statement) => statement.trim()).filter(Boolean), [
    "Import-Module ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')",
    "Add-Type -AssemblyName System.Windows.Forms",
    "[System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus",
  ]);
});

test("3.27 · a machine-only dispatcher on battery or offline starts nothing and says why once, then starts once plugged in and online; any other dispatcher never reads them", async (t) => {
  const work = poolWork(["mine"]);
  work.increments[0].machine = "laptop";
  let power = "Offline", online = false, looks = 0;
  const b = await box(t, { survey: async () => ({ ...work, here: "laptop" }), count: async () => 0, maxLanes: async () => 1,
    power: async () => power, refusals: async () => (online ? [] : ["GitHub (gh api rate_limit): no answer"]) });
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ machineOnly: true }));
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (looks === 2) power = "Online";
    if (looks === 3) online = true;
    if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(b.briefs.map((brief) => brief.split("\n")[0]), ["# Pool lane: mine"]);
  const holds = b.lines.filter((line) => /holding back dispatch/.test(line)).map((line) => line.replace(/^\S+ /, ""));
  assert.deepEqual(holds, ["holding back dispatch: on battery: a lane starts only while the machine is plugged in",
    "holding back dispatch: offline: GitHub (gh api rate_limit): no answer"], "each said once, though on battery for two looks");
  assert.ok(b.lines.findIndex((line) => /offline/.test(line)) < b.lines.findIndex((line) => /start mine/.test(line)));

  const shared = await box(t, { survey: async () => poolWork(["any"]), count: async () => 0, maxLanes: async () => 1,
    power: () => assert.fail("the shared pool read the power line"), refusals: () => assert.fail("the shared pool probed the network") });
  shared.sleep = async () => { await new Promise((go) => setImmediate(go)); if (shared.briefs.length) await writeFile(join(shared.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], shared), 0);
  assert.equal(shared.briefs.length, 1);
});

test("3.28 · a dispatcher configured with its own checkout and lanes folder briefs its lanes with those folders", async (t) => {
  const b = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0,
    rules: async () => "Work from {checkout}, never {checkout}-wt. Your report goes to {lanes}/pool-<increment>.report.md.\n" });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "C:/no-such-folder/storytree03", lanes: "~/.storytree/agent-pool" }));
  delete b.briefPaths;
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.ok(b.briefs[0].endsWith(`Work from C:/no-such-folder/storytree03, never C:/no-such-folder/storytree03-wt. Your report goes to ${join(b.lanesDir, ".storytree", "agent-pool")}/pool-<increment>.report.md.\n`), b.briefs[0]);
});

test("3.35 · a dispatcher whose machine names a second project offers that project's ready work beside storytree's, in `ready` and its picks, and starts its lane in that project's checkout, briefed with it, its failures counted there", async (t) => {
  const website = await folder(t);
  const b = await box(t, {
    count: async () => 0, rules: async () => "Work from {checkout}.\n",
    survey: async (project) => {
      const work = poolWork(project === "storytree" ? ["increment_ours"] : ["increment_site"]);
      for (const one of work.increments) one.title = `${project}: ${one.id}`;
      return work;
    },
  });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir,
    projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const out = [];
  assert.equal(await main(["ready"], { ...b, out: (line) => out.push(line) }), 0);
  assert.deepEqual(JSON.parse(out.join("\n")).ready, [
    { id: "increment_ours", title: "storytree: increment_ours", project: "storytree" },
    { id: "increment_site", title: "storytree-website: increment_site", project: "storytree-website" },
  ]);
  const lanes = {};
  b.runLane = async (options) => { lanes[options.increment] = { cwd: options.cwd, project: options.project, brief: await readFile(options.brief, "utf8") }; b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length >= 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(lanes.increment_site.cwd, website, "the second project's lane starts in its checkout");
  assert.equal(lanes.increment_site.project, "storytree-website");
  assert.ok(lanes.increment_site.brief.includes(`Work from ${website},`), lanes.increment_site.brief);
  assert.equal(lanes.increment_ours.cwd, b.repo, "storytree's lane starts where it always has");
  assert.equal(lanes.increment_ours.project, "storytree");
  assert.ok(lanes.increment_ours.brief.endsWith("Work from /srv/storytree03.\n"), lanes.increment_ours.brief);
});

test("3.36 · a lane for a project other than storytree is briefed with that project's name, checkout, checks and review from the machine's pool config, and a storytree lane's brief is unchanged", async (t) => {
  const website = await folder(t);
  const b = await box(t, {
    count: async () => 0,
    survey: async (project) => poolWork({ storytree: ["increment_ours"], "storytree-website": ["increment_site", "increment_look"], shop: ["increment_bare"] }[project],
      { bodies: { increment_look: "needs: read-only" } }),
  });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, projects: [{ name: "storytree" },
    { name: "storytree-website", checkout: website, checks: ["pnpm install --frozen-lockfile", "pnpm typecheck"], review: "Run the site's own review." },
    { name: "shop", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const briefs = {};
  b.runLane = async (options) => { briefs[options.increment] = await readFile(options.brief, "utf8"); b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length >= 4) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const site = briefs.increment_site;
  assert.match(site, /^# Pool lane: increment_site\n\nYour increment: increment_site\.\n/);
  assert.match(site, /Rules for every pool lane of project storytree-website/);
  assert.ok(site.includes(`Work from ${website}, storytree-website's checkout`), "it works from its own checkout");
  assert.ok(site.includes("  - `pnpm install --frozen-lockfile`\n  - `pnpm typecheck`\n"), "its checks, in order, from its config");
  assert.ok(site.includes("**Review.** Run the site's own review."), "its review, from its config");
  assert.ok(site.includes(`hand it to the pool's watcher: \`node ${LOCAL_RUNNER}/watch.mjs handover <pr> <increment>\``), "the watcher is reached at this plugin's code on the machine");
  assert.ok(site.includes(`${b.lanesDir}/pool-<increment>.report.md`));
  assert.doesNotMatch(site, /pnpm gate|\{\w+\}/, "nothing of storytree's gate, and every slot filled");
  assert.match(briefs.increment_bare, /names no checks of its own/, "a project naming no checks is told so");
  assert.match(briefs.increment_bare, /names no review of its own/, "and no review");
  assert.equal(briefs.increment_ours, `# Pool lane: increment_ours\n\nYour increment: increment_ours.\n\n${localBrief(await poolRules(""), { checkout: "/srv/storytree03", lanes: b.lanesDir })}`,
    "storytree's lane keeps storytree's brief");
});

test("3.37 · another project's lane has that project's checkout brought to origin/main before it starts, pushing to its own repository over SSH, with no install; storytree's refresh is unchanged", async (t) => {
  const repo = await folder(t);
  const git = (...args) => run("git", args, { cwd: repo });
  await git("init", "-q");
  const ran = [];
  const prepare = () => prepareCheckout({ repo, project: "storytree-website", exec: async (command, args, options) => {
    ran.push([command, ...args]);
    if (command === "git" && args[0] === "config") return run(command, args, options);
    return { stdout: "" };
  } });
  const pushUrl = async () => (await git("config", "--get", "remote.origin.pushurl").catch(() => ({ stdout: "" }))).stdout.trim();
  await git("remote", "add", "origin", "https://github.com/storytree-ai/storytree-website");
  await prepare();
  assert.deepEqual(ran.slice(0, 2), [["git", "fetch", "-q", "origin"], ["git", "merge", "-q", "--ff-only", "origin/main"]], "fetched and brought to origin/main");
  assert.ok(!ran.some(([command]) => command === "pnpm"), "no install: its own checks install");
  assert.equal(await pushUrl(), "git@github.com:storytree-ai/storytree-website.git", "pushes go to its own repository over SSH");
  await git("config", "remote.origin.pushurl", PUSH_URL);
  await prepare();
  assert.equal(await pushUrl(), "git@github.com:storytree-ai/storytree-website.git");
  await git("config", "remote.origin.pushurl", "git@github.com-website:storytree-ai/storytree-website.git");
  await prepare();
  assert.equal(await pushUrl(), "git@github.com-website:storytree-ai/storytree-website.git");
  await git("config", "--unset", "remote.origin.pushurl");
  await git("config", "remote.origin.url", "git@github.com-website:storytree-ai/storytree-website.git");
  await prepare();
  assert.equal(await pushUrl(), "");

  const website = await folder(t);
  const b = await box(t, { count: async () => 0, maxLanes: async () => 1, rules: async () => "Work from {checkout}.\n",
    survey: async (project) => poolWork(project === "storytree" ? ["increment_ours"] : ["increment_site"]) });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const prepared = [];
  b.prepare = async (...args) => { prepared.push(args); };
  b.runLane = async (options) => { prepared.push(options.increment); b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length >= 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const before = (id) => prepared[prepared.indexOf(id) - 1];
  assert.deepEqual(before("increment_site"), [website, "storytree-website"], "the website's checkout, refreshed as the website's");
  assert.deepEqual(before("increment_ours"), [], "storytree's lane refreshes storytree's checkout, as it always has");
});

test("3.38 · another project's read-only, blind and planning lanes start in its checkout, briefed for its repository: the installed storytree command, and none of storytree's own roles or scripts", async (t) => {
  const website = await folder(t);
  const arcs = [{ id: "arc_plan", state: "active", title: "Plan me", created: "2026-10-01T00:00:00Z", openQuestions: 0 }];
  const b = await box(t, { count: async () => 0, maxLanes: async () => 2,
    survey: async (project) => project === "storytree" ? poolWork([])
      : { ...poolWork(["increment_look", "increment_eye"], { bodies: { increment_look: "needs: read-only", increment_eye: "needs: blind" } }), arcs } });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const lanes = {};
  b.runLane = async (options) => { lanes[options.increment ?? "plan"] = { cwd: options.cwd, project: options.project, brief: await readFile(options.brief, "utf8") }; b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length >= 3) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(Object.keys(lanes).sort(), ["increment_eye", "increment_look", "plan"]);
  for (const [id, lane] of Object.entries(lanes)) {
    assert.equal(lane.cwd, website, `${id} starts in the website's checkout`);
    assert.equal(lane.project, "storytree-website", id);
    assert.ok(lane.brief.includes("project storytree-website"), `${id} is briefed for its project`);
    assert.ok(lane.brief.includes("`storytree "), `${id} uses the installed command`);
    assert.doesNotMatch(lane.brief, /pnpm (-s )?storytree|\.claude\/agents|\{\w+\}/, `${id}: nothing of storytree's own repository, and every slot filled`);
  }
  assert.match(lanes.plan.brief, /^# Planning lane: arc_plan\n/);
  assert.match(lanes.increment_look.brief, /Rules for every read-only pool lane of project storytree-website/);
  assert.match(lanes.increment_eye.brief, /^# Pool lane: increment_eye\n\nYour increment: increment_eye\. You are a blind reviewer/);
});

test("3.39 · an edit to the machine file's projects or sessions reaches the running dispatcher at its next survey, with no restart; an edit to any other field still restarts it", async (t) => {
  const website = await folder(t);
  const b = await box(t, { count: async () => 0,
    survey: async (project) => poolWork(project === "storytree" ? ["increment_a", "increment_b", "increment_c"] : ["increment_site"]) });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  const configure = (fields) => writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, ...fields }));
  await configure({ sessions: 1, projects: [{ name: "storytree" }] });
  delete b.briefPaths; delete b.projects; delete b.maxLanes;
  const started = [];
  let running = 0, most = 0;
  b.runLane = async (options) => {
    started.push({ increment: options.increment, cwd: options.cwd });
    most = Math.max(most, ++running);
    if (started.length === 1) await configure({ sessions: 4, projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] });
    else await waitUntil(() => most >= 3, 30_000, "three lanes running at once");
    running--;
    b.briefs.push(options.brief);
    return 0;
  };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length >= 4) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(started.map((one) => one.increment).sort(), ["increment_a", "increment_b", "increment_c", "increment_site"], "the same dispatcher starts the new project's work");
  assert.equal(started.find((one) => one.increment === "increment_site").cwd, website, "in the project's own checkout");
  assert.ok(most >= 3, `the three after the edit ran at once, under the new cap of four (at most ${most} did)`);

  const broken = await box(t, { count: async () => 0, survey: async () => poolWork(["increment_a", "increment_b"]) });
  broken.home = broken.lanesDir;
  broken.env = { AGENT_POOL_CONFIG: join(broken.lanesDir, "agent-pool.json") };
  await writeFile(broken.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: broken.lanesDir, sessions: 1 }));
  delete broken.briefPaths; delete broken.projects; delete broken.maxLanes;
  broken.runLane = async (options) => { broken.briefs.push(options.increment); await writeFile(broken.env.AGENT_POOL_CONFIG, "{ not json"); return 0; };
  broken.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    if (broken.lines.some((line) => line.includes("library survey failed"))) await writeFile(join(broken.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], broken), 0, "the cap still reads: the dispatcher runs on");
  assert.deepEqual(broken.briefs, ["increment_a"], "one lane under the start's cap of one");
  assert.ok(broken.lines.some((line) => /library survey failed \(could not read the agent pool's configuration /.test(line)), broken.lines.join("\n"));


  const repo = await folder(t);
  await run("git", ["init", "-q"], { cwd: repo });
  await mkdir(join(repo, RUNNER), { recursive: true });
  await writeFile(join(repo, RUNNER, "launch.mjs"), "pool v1");
  await run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"], { cwd: repo });
  await run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "v1"], { cwd: repo });
  const version = () => codeVersion({ repo, config: b.env.AGENT_POOL_CONFIG, live: LIVE_CONFIG });
  const before = await version();
  await configure({ sessions: 2, projects: [{ name: "storytree" }] });
  assert.equal(await version(), before, "projects and sessions are read live");
  await configure({ sessions: 2, projects: [{ name: "storytree" }], addDirs: ["/wt"] });
  assert.notEqual(await version(), before, "any other field restarts it");
});

test("3.28 · a dispatcher whose machine names its own brief folder briefs its lanes from the copy there, and from the base's where it holds none", async (t) => {
  const b = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0 });
  b.briefsDir = await folder(t);
  b.briefPaths = { checkout: "/srv/shop", lanes: "/srv/lanes" };
  await writeFile(join(b.briefsDir, "pool-brief.md"), "This machine's own rules:\r\nwork from {checkout}.\r\n");
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.ok(b.briefs[0].endsWith("This machine's own rules:\nwork from /srv/shop.\n"), b.briefs[0]);

  const base = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0 });
  base.briefsDir = await folder(t);
  base.briefPaths = { checkout: "/srv/shop", lanes: "/srv/lanes" };
  base.sleep = async () => { await new Promise((go) => setImmediate(go)); if (base.briefs.length) await writeFile(join(base.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], base), 0);
  assert.match(base.briefs[0], /Rules for every pool lane on the Mint box \(ADR-1511\)/, "a folder without the brief leaves this plugin's");
  assert.doesNotMatch(base.briefs[0], /\{checkout\}|\{lanes\}|\{runner\}/, "its folders are filled in");
});

test("3.28 · a dispatcher whose checkout is a linked worktree runs and briefs its lanes from the repository's main worktree, where make_workspace accepts them", async (t) => {
  const main_ = join(await folder(t), "main"), linked = join(await folder(t), "dispatcher");
  const git = (...args) => run("git", args, { cwd: main_ });
  await mkdir(main_);
  await git("init", "-q");
  await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "start");
  await git("worktree", "add", "-q", "-b", "laptop-dispatcher", linked);
  const b = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0, rules: async () => "Work from {checkout}.\n" });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: linked, lanes: b.lanesDir }));
  delete b.briefPaths; delete b.laneRepo;
  const cwds = [];
  b.runLane = async (options) => { cwds.push(options.cwd); b.briefs.push(await readFile(options.brief, "utf8")); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(realpathSync.native(cwds[0]), realpathSync.native(main_));
  assert.ok(b.briefs[0].endsWith(`Work from ${cwds[0]}.\n`), b.briefs[0]);
});

test("3.30 · `probe` names each of the library and GitHub that refuses from the checkout it is given (by default the folder it runs in) and exits 1; it exits 0 when both answer", async (t) => {
  const b = await box(t), out = [], asked = [];
  b.out = (line) => out.push(line);
  b.refusals = async (cwd) => { asked.push(cwd); return ["the library (storytree library read): storytree allows one folder per project per machine"]; };
  assert.equal(await main(["probe", "C:/code/clone"], b), 1);
  assert.deepEqual(out, ["refused: the library (storytree library read): storytree allows one folder per project per machine"]);
  b.refusals = async (cwd) => { asked.push(cwd); return []; };
  assert.equal(await main(["probe"], b), 0);
  assert.deepEqual(asked, ["C:/code/clone", process.cwd()]);
  assert.equal(out.at(-1), `the library and GitHub answer from ${process.cwd()}`);
  assert.equal(await main(["probes"], b), 2);
  assert.match(out.at(-1), /^usage: .*\| probe \[checkout\] \| stop \| cloud$/);
});

test("3.31 · `stop` ends the dispatcher pool.pid names, and leaves a pid that is no dispatcher, or none, alone", async (t) => {
  const b = await box(t), out = [], killed = [];
  Object.assign(b, { out: (line) => out.push(line), kill: (pid) => killed.push(pid) });
  assert.equal(await main(["stop"], b), 0, "no pool.pid");
  await writeFile(join(b.lanesDir, "pool.pid"), "777\n");
  b.argsOf = async (pid) => (pid === "777" ? "node --import tsx packages/agent-pool/src/launch.mjs pool" : "");
  assert.equal(await main(["stop"], b), 0);
  assert.deepEqual(killed, [777]);
  b.argsOf = async () => "notepad.exe";
  assert.equal(await main(["stop"], b), 0);
  assert.deepEqual(killed, [777], "a reused pid is not the dispatcher");
  assert.deepEqual(out, ["no dispatcher is running", "stopped dispatcher 777", "no dispatcher is running"]);
});

test("3.8 · a dispatcher started while a lane an earlier one started still runs leaves that lane's increment alone until its engine ends, its claim not yet made", async (t) => {
  let lanes = ["increment_a"];
  const b = await box(t, { survey: async () => poolWork(["increment_a", "increment_b"]), count: async () => lanes.length, maxLanes: async () => 3, lanes: async () => lanes });
  const started = [];
  b.runLane = async (options) => { started.push(`${options.increment}${lanes.length ? " while increment_a's lane runs" : ""}`); options.say("2026-10-08T04:00:00Z engine claude allowance used"); return 0; };
  let looks = 0, seen = 0;
  b.sleep = async () => {
    looks += 1;
    await new Promise((go) => setImmediate(go));
    if (started.length && !seen) seen = looks;
    const since = seen ? looks - seen : 0;
    if (started.length === 1 && since > 5) lanes = [];
    if (started.length >= 2 || since > 60) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(started, ["increment_b while increment_a's lane runs", "increment_a"], "increment_a starts only once the earlier lane's engine ended");
});

test("3.8 · a lane stopped by a signal leaves the pool running and its increment surveyed and started again; a lane exiting 75 still ends the pool", async () => {
  const lines = [], started = [];
  let looks = 0, stop = false;
  const code = await runPool({
    survey: async () => poolWork(["a"]), maxLanes: async () => 1, count: async () => 0,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: (line) => lines.push(line),
    launch: async (one) => { started.push(one.id); return started.length === 1 ? SIGNALED : 0; },
    sleep: async () => { looks += 1; await new Promise((go) => setImmediate(go)); if (started.length >= 2 || looks > 20) stop = true; },
  });
  assert.equal(code, 0, "the pool ran on until its stop file");
  assert.deepEqual(started, ["a", "a"], "the signal-stopped increment was offered again at once, with no back-off");
  assert.ok(lines.some((line) => /stopped by a signal: requeued a/.test(line)), lines.join("\n"));

  const failing = await runPool({
    survey: async () => poolWork(["a", "b"]), maxLanes: async () => 1, count: async () => 0,
    stopFile: "/lanes/pool-stop", exists: async () => false, now, say: (line) => lines.push(line),
    launch: async () => 75, sleep: async () => { await new Promise((go) => setImmediate(go)); },
  });
  assert.equal(failing, 75);
  assert.match(lines.at(-1), /pool stopped: engine failing at once on a$/);
});

test("14.4 · a lane's brief labels a listed queue-time capability prediction, or shows the explicit none-needed reason, and either tells the taking session to claim what it actually needs including later discoveries", async () => {
  const taking = "The taking session claims what it actually needs, including capabilities discovered mid-work.";
  const records = (incrementFields) => ({
    increment_a: { fields: { title: "Inc", body: "Body.", arc: "arc_a", ...incrementFields } },
    arc_a: { fields: { title: "Arc", intent: "In.", endState: "End." } },
  });
  const briefOf = async (incrementFields) => {
    const library = { get: async (id) => records(incrementFields)[id], decisions: async () => [], arcMessages: async () => [] };
    const context = await readLaneContext(library, "increment_a");
    return { context, brief: contextBrief(context) };
  };

  const listed = await briefOf({ capabilities: ["capability_b", "capability_a"] });
  assert.deepEqual(listed.context.capabilities, ["capability_b", "capability_a"]);
  assert.match(listed.brief, /Queue-time capability prediction[^\n]*capability_b, capability_a/);
  assert.ok(listed.brief.includes(taking), listed.brief);

  const none = await briefOf({ noneNeeded: "Library research only" });
  assert.equal(none.context.noneNeeded, "Library research only");
  assert.match(none.brief, /Queue-time capability prediction[^\n]*none needed/i);
  assert.ok(none.brief.includes("Library research only"), none.brief);
  assert.ok(none.brief.includes(taking), none.brief);
});

test("14.4 · a build lane's brief carries its increment's body, its arc's intent and end state and the load-bearing decisions, and its runner is asked to start it claimed and named; a read-only lane's carries none of it", async (t) => {
  const contexts = [];
  const b = await box(t, {
    survey: async () => poolWork(["increment_build", "increment_look"], { bodies: { increment_look: "needs: read-only" } }), count: async () => 0, maxLanes: async () => 2,
    laneContext: async (one) => { contexts.push(one.id); return { id: one.id, title: "Build the thing for the lanes, all the way through", body: "The body: what to build.",
      arc: { id: "arc_x", title: "The arc", intent: "Why the arc is.", endState: "Where it ends." }, decisions: [{ number: 623, title: "Minimal viable TDD", gist: "A test earns its place." }] }; },
  });
  const ran = {};
  b.runLane = async (options) => { ran[options.increment] = { brief: await readFile(options.brief, "utf8"), lane: options.lane }; return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (Object.keys(ran).length >= 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const { brief, lane } = ran.increment_build;
  for (const said of ["**Increment** increment_build: Build the thing for the lanes, all the way through", "The body: what to build.", "**Arc** arc_x: The arc",
    "Intent: Why the arc is.", "End state: Where it ends.", "- ADR-0623 Minimal viable TDD: A test earns its place."]) assert.ok(brief.includes(said), said);
  assert.ok(brief.indexOf("The body") < brief.indexOf(localBrief(await poolRules("")).slice(0, 40)), "before the pool's rules");
  assert.deepEqual(lane, { name: "Build the thing for the lanes, all the…", increment: "increment_build" });
  assert.deepEqual(contexts, ["increment_build"], "a read-only lane's context is not read");
  assert.deepEqual(ran.increment_look.lane, { name: "increment_look", increment: "increment_look", worktree: false }, "a read-only lane is claimed without a worktree and named (14.5)");
  assert.ok(!ran.increment_look.brief.includes("**Arc**"));
  assert.doesNotMatch(await poolRules(""), /make your worktree with|Name your session \(|read the increment's body/i, "the pool brief no longer asks a build lane for its start");

  const unread = await box(t, { survey: async () => poolWork(["increment_build"]), count: async () => 0, maxLanes: async () => 1,
    laneContext: async () => { throw new Error("library away"); } });
  let started = 0;
  unread.runLane = async () => { started += 1; return 0; };
  unread.sleep = async () => { await new Promise((go) => setImmediate(go)); if (unread.lines.some((line) => /context is unread/.test(line))) await writeFile(join(unread.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], unread), 0);
  assert.equal(started, 0);
  assert.ok(unread.lines.some((line) => line.endsWith("increment_build not started: its context is unread (library away); the next survey offers it again")));
});

test("14.4 · a brief's context for an increment on no arc, with no load-bearing decisions, says so rather than leaving them out silently", () => {
  const brief = contextBrief({ id: "increment_a", title: "Inc", body: "Body.", decisions: [] });
  assert.ok(!brief.includes("**Arc**"));
  assert.ok(brief.endsWith("**Load-bearing decisions**, which every session calibrates to (read one whole with `pnpm storytree adr pull <number>`):\n- none"));
});

test("14.4 · a lane's context is its increment's title and body, its arc's title, intent and end state, and the accepted load-bearing decisions by number, each with its first sentence", async () => {
  const records = { increment_a: { fields: { title: "Inc", body: "Body.", arc: "arc_a" } }, arc_a: { fields: { title: "Arc", intent: "In.", endState: "End." } } };
  const decision = (number, loadBearing, status, text) => ({ status, record: { id: `decision_${number}`, fields: { number, title: `T${number}`, loadBearing, text } } });
  const library = { get: async (id) => records[id], arcMessages: async () => [], decisions: async () => [decision(745, true, "accepted", "Sessions start here. More words."), decision(623, true, "accepted", "A test earns its place:\nwrite the minimum."),
    decision(700, false, "accepted", "Not load-bearing."), decision(600, true, "superseded", "Overtaken.")] };
  assert.deepEqual(await readLaneContext(library, "increment_a"), { id: "increment_a", title: "Inc", body: "Body.", arc: { id: "arc_a", title: "Arc", intent: "In.", endState: "End." }, messages: { items: [], older: 0 },
    decisions: [{ id: "decision_623", number: 623, title: "T623", gist: "A test earns its place: write the minimum." }, { id: "decision_745", number: 745, title: "T745", gist: "Sessions start here." }] });
});

test("14.4 · a decision's first sentence ends at the first stop a space or the text's end follows, whatever its mark, and a text with no such stop gives its first line", async () => {
  const records = { increment_a: { fields: { title: "Inc", body: "Body." } } };
  const texts = ["No stop at all\nsecond line.gives none", "\n  Node.js v24.1 is pinned?\tThen more.", "Run it first! Then the rest.", "Spread   over\n  two lines."];
  const decisions = async () => texts.map((text, i) => ({ status: "accepted", record: { id: `decision_${i}`, fields: { number: i + 1, title: `T${i + 1}`, loadBearing: true, text } } }));
  const context = await readLaneContext({ get: async (id) => records[id], decisions }, "increment_a");
  assert.deepEqual(context.decisions.map((one) => one.gist), ["No stop at all", "Node.js v24.1 is pinned?", "Run it first!", "Spread over two lines."]);
});

test("14.4 · a lane's context carries its arc's rules and its increment's rules, each only when that record sets one, and no rules at all when neither does", async () => {
  const arcRule = "Cold rebuild: read nothing of 0.2's code.";
  const incrementRule = "Mail goes through the outbox only.";
  const contextOf = (arcFields, incrementFields) => readLaneContext({
    get: async (id) => ({ increment_a: { fields: { title: "Inc", body: "Body.", arc: "arc_a", ...incrementFields } }, arc_a: { fields: { title: "Arc", intent: "In.", endState: "End.", ...arcFields } } })[id],
    decisions: async () => [], arcMessages: async () => [],
  }, "increment_a");
  const base = { id: "increment_a", title: "Inc", body: "Body.", arc: { id: "arc_a", title: "Arc", intent: "In.", endState: "End." }, messages: { items: [], older: 0 }, decisions: [] };
  assert.deepEqual(await contextOf({ rules: arcRule }, { rules: incrementRule }), { ...base, rules: { arc: arcRule, increment: incrementRule } });
  assert.deepEqual(await contextOf({ rules: arcRule }, {}), { ...base, rules: { arc: arcRule } });
  assert.deepEqual(await contextOf({}, { rules: incrementRule }), { ...base, rules: { increment: incrementRule } });
  assert.deepEqual(await contextOf({}, {}), base);
});

test("14.4 · the brief of an increment whose arc sets a rule and which adds its own shows both, trimmed, under the Rules heading between its arc's End state and the load-bearing decisions; the arc's alone shows only the arc's; with neither there is no Rules heading", async () => {
  const records = (arcFields, incrementFields) => ({
    get: async (id) => ({ increment_a: { fields: { title: "Inc", body: "Body.", arc: "arc_a", ...incrementFields } }, arc_a: { fields: { title: "Arc", intent: "In.", endState: "End.", ...arcFields } } })[id],
    decisions: async () => [], arcMessages: async () => [],
  });
  const briefOf = async (arcFields, incrementFields) => contextBrief(await readLaneContext(records(arcFields, incrementFields), "increment_a"));
  const heading = "**Rules** this work follows, set on its arc and its increment (ADR-1414):";
  const decisions = "**Load-bearing decisions**, which every session calibrates to";
  const noMessages = [MESSAGES_HEADING, "- none", ""];

  const both = await briefOf({ rules: "  Cold rebuild: read nothing of 0.2's code.\n" }, { rules: "\nMail goes through the outbox only.  " });
  assert.ok(both.includes(["End state: End.", "", ...noMessages, heading, "", "Arc's rules: Cold rebuild: read nothing of 0.2's code.", "", "Increment's rules: Mail goes through the outbox only.", "", decisions].join("\n")), both);

  const arcOnly = await briefOf({ rules: "Cold rebuild: read nothing of 0.2's code." }, {});
  assert.ok(arcOnly.includes(["End state: End.", "", ...noMessages, heading, "", "Arc's rules: Cold rebuild: read nothing of 0.2's code.", "", decisions].join("\n")), arcOnly);
  assert.doesNotMatch(arcOnly, /Increment's rules/);

  const incrementOnly = await briefOf({}, { rules: "Mail goes through the outbox only." });
  assert.ok(incrementOnly.includes(["End state: End.", "", ...noMessages, heading, "", "Increment's rules: Mail goes through the outbox only.", "", decisions].join("\n")), incrementOnly);
  assert.doesNotMatch(incrementOnly, /Arc's rules/);

  const neither = await briefOf({}, {});
  assert.ok(neither.includes(["End state: End.", "", ...noMessages, decisions].join("\n")), neither);
  assert.doesNotMatch(neither, /\*\*Rules\*\*|rules:/);
});

const MESSAGES_HEADING = "**Messages** on its arc, newest first (ADR-1494 D1):";

const LEFT_OUT_RECORDS = {
  arc_a: { fields: { title: "Arc", intent: "In.", endState: "End." } },
  principle_slow: { fields: { title: "Slow growth" } },
  principle_red: { fields: { title: "Minimum test to red" } },
  principle_plain: { fields: { title: "Plain language first" } },
  principle_ref: { fields: { title: "Reference, don't restate" } },
};
const TEST_WRITER = { id: "agent_tw", type: "agent", fields: { title: "test-writer", rules: ["principle_red", "principle_ref"] } };
const ORCHESTRATOR = { id: "agent_so", type: "agent", fields: { title: "session-orchestrator", rules: ["principle_slow", "principle_red", "principle_plain"] } };
const BUILDER = { id: "agent_b", type: "agent", fields: { title: "builder", rules: ["principle_ref"] } };
const leftOutLibrary = (incrementFields, agents) => ({
  get: async (id) => ({ ...LEFT_OUT_RECORDS, increment_a: { fields: { title: "Inc", body: "Body.", arc: "arc_a", ...incrementFields } } })[id] ?? null,
  decisions: async () => [], arcMessages: async () => [],
  list: async (kind) => {
    if (agents === undefined) throw new Error("an increment leaving nothing out reads no agent roles");
    return kind === "agent" ? agents : [];
  },
});
const LEFT_OUT_BASE = { id: "increment_a", title: "Inc", body: "Body.", arc: { id: "arc_a", title: "Arc", intent: "In.", endState: "End." }, messages: { items: [], older: 0 }, decisions: [] };

test("14.7 · a lane's context for an increment leaving default rules out carries the session-orchestrator role's rules in its order without them, and each rule left out, in the increment's order, by id, title and the roles whose rules name it, sorted; with no session-orchestrator role it carries no role; an increment leaving none out reads no roles and gets the context it had", async () => {
  const agents = [TEST_WRITER, ORCHESTRATOR, BUILDER];
  const leftOut = [
    { id: "principle_ref", title: "Reference, don't restate", from: ["builder", "test-writer"] },
    { id: "principle_red", title: "Minimum test to red", from: ["session-orchestrator", "test-writer"] },
  ];
  assert.deepEqual(await readLaneContext(leftOutLibrary({ rules: "Mail goes through the outbox only.", leavesOut: ["principle_ref", "principle_red"] }, agents), "increment_a"), {
    ...LEFT_OUT_BASE,
    rules: {
      increment: "Mail goes through the outbox only.",
      role: { agent: "session-orchestrator", rules: [{ id: "principle_slow", title: "Slow growth" }, { id: "principle_plain", title: "Plain language first" }] },
      leftOut,
    },
  });
  assert.deepEqual(await readLaneContext(leftOutLibrary({ leavesOut: ["principle_ref", "principle_red"] }, [TEST_WRITER, BUILDER]), "increment_a"), {
    ...LEFT_OUT_BASE,
    rules: { leftOut: [leftOut[0], { ...leftOut[1], from: ["test-writer"] }] },
  });
  assert.deepEqual(await readLaneContext(leftOutLibrary({ leavesOut: [] }), "increment_a"), LEFT_OUT_BASE);
  assert.deepEqual(await readLaneContext(leftOutLibrary({ rules: "Mail goes through the outbox only." }), "increment_a"), { ...LEFT_OUT_BASE, rules: { increment: "Mail goes through the outbox only." } });
});

test("14.7 · the brief of an increment leaving default rules out lists, under the Rules heading after its own rules, the session-orchestrator role's rules without them, or none when it leaves out every one, then each rule left out by title, id and the roles whose rules name it, and names a left-out rule nowhere else; with no session-orchestrator role it lists only what is left out", async () => {
  const briefOf = async (incrementFields, agents) => contextBrief(await readLaneContext(leftOutLibrary(incrementFields, agents), "increment_a"));
  const heading = "**Rules** this work follows, set on its arc and its increment (ADR-1414):";
  const decisions = "**Load-bearing decisions**, which every session calibrates to";
  const noMessages = [MESSAGES_HEADING, "- none", ""];
  const roleLine = (said) => `Your role's rules on this work (session-orchestrator), in place of your role file's list (ADR-1414 D2): ${said}`;
  const leftOutHeading = "Left out by this increment, binding no agent on its work (ADR-1414 D2, D3):";

  const full = await briefOf({ rules: "Mail goes through the outbox only.", leavesOut: ["principle_ref", "principle_red"] }, [TEST_WRITER, ORCHESTRATOR, BUILDER]);
  assert.ok(full.includes([
    "End state: End.", "", ...noMessages, heading, "",
    "Increment's rules: Mail goes through the outbox only.", "",
    roleLine("Slow growth · Plain language first"), "",
    leftOutHeading,
    "- \"Reference, don't restate\" (principle_ref), from the rules of builder, test-writer",
    "- \"Minimum test to red\" (principle_red), from the rules of session-orchestrator, test-writer",
    "", decisions,
  ].join("\n")), full);
  for (const title of ["Reference, don't restate", "Minimum test to red"]) assert.equal(full.split(title).length, 2, `${title} is named once, as left out:\n${full}`);

  const every = await briefOf({ leavesOut: ["principle_plain", "principle_red", "principle_slow"] }, [TEST_WRITER, ORCHESTRATOR, BUILDER]);
  assert.ok(every.includes(["End state: End.", "", ...noMessages, heading, "", roleLine("none"), "", leftOutHeading].join("\n")), every);

  const roleless = await briefOf({ leavesOut: ["principle_red"] }, [TEST_WRITER, BUILDER]);
  assert.ok(roleless.includes(["End state: End.", "", ...noMessages, heading, "", leftOutHeading, "- \"Minimum test to red\" (principle_red), from the rules of test-writer", "", decisions].join("\n")), roleless);
  assert.doesNotMatch(roleless, /Your role's rules/);
});

const arcMessage = (id, type, createdAt, fields, project = "storytree") => ({ record: { id, type, createdAt, fields }, project });
const retiredQuestion = (id, createdAt) => arcMessage(id, "question", createdAt, { title: `Gone ${id}`, lifecycle: "retired", statement: "No longer asked." });
const messagesLibrary = (messages, { onArc = true, asked = [] } = {}) => ({
  get: async (id) => ({ increment_a: { fields: { title: "Inc", body: "Body.", ...(onArc ? { arc: "arc_a" } : {}) } }, arc_a: { fields: { title: "Arc", intent: "In.", endState: "End." } } })[id],
  decisions: async () => [],
  arcMessages: async (arcId) => { asked.push(arcId); return messages; },
});
const fyiAt = (id, day) => arcMessage(id, "fyi", `2026-12-${day}T09:00:00.000Z`, { title: `Title ${id}`, what: `What ${id}.` });

test("14.14 · a lane's context carries its arc's live messages newest first, at most ten, leaving out retired questions, and counts the older live ones it leaves out; an increment on no arc has no messages and asks for none", async () => {
  const oldestFirst = Array.from({ length: 14 }, (_, index) => {
    const id = `n${String(index + 1).padStart(2, "0")}`;
    const at = `2026-12-${String(index + 1).padStart(2, "0")}T09:00:00.000Z`;
    return id === "n05" || id === "n02" ? retiredQuestion(id, at) : arcMessage(id, "fyi", at, { title: `Title ${id}`, what: `What ${id}.` });
  });
  const asked = [];
  const context = await readLaneContext(messagesLibrary(oldestFirst, { asked }), "increment_a");
  assert.deepEqual(asked, ["arc_a"]);
  assert.deepEqual(context.messages.items.map((one) => one.id), ["n14", "n13", "n12", "n11", "n10", "n09", "n08", "n07", "n06", "n04"]);
  assert.equal(context.messages.older, 2, "n03 and n01 are older and live; the retired n02 is not counted");

  const nine = await readLaneContext(messagesLibrary(oldestFirst.slice(5)), "increment_a");
  assert.equal(nine.messages.items.length, 9, "n06 to n14");
  const exactly = await readLaneContext(messagesLibrary([...oldestFirst.slice(5), fyiAt("n15", "15")]), "increment_a");
  assert.deepEqual([exactly.messages.items.length, exactly.messages.older], [10, 0]);

  const none = await readLaneContext(messagesLibrary([]), "increment_a");
  assert.deepEqual(none.messages, { items: [], older: 0 });

  const noArcAsked = [];
  const noArc = await readLaneContext(messagesLibrary(oldestFirst, { onArc: false, asked: noArcAsked }), "increment_a");
  assert.ok(!("messages" in noArc), "no messages key");
  assert.deepEqual(noArcAsked, []);
});

test("14.14 · the brief of an increment on an arc puts the arc's messages under their own heading right after its End state and before its Rules, each by id, kind, date and its words: an FYI's title and what, a question's title, state, statement and answer, a note's text and the question it replies to; more than ten says how many older ones are left out and where to read them; none says none", async () => {
  const messages = [
    arcMessage("fyi_a", "fyi", "2026-12-01T23:59:00.000Z", { title: "Heads up", what: "The pipe moved." }),
    arcMessage("question_open", "question", "2026-12-02T10:00:00.000Z", { title: "Which way", lifecycle: "open", statement: "Left or right?" }),
    arcMessage("question_done", "question", "2026-12-03T10:00:00.000Z", { title: "Where", lifecycle: "settled", statement: "Here or there?", answer: "There." }),
    arcMessage("note_reply", "voice.note", "2026-12-04T10:00:00.000Z", { text: "Go left.", question: "question_open" }),
    arcMessage("note_plain", "feedback", "2026-12-05T10:00:00.000Z", { text: "Looks slow.", kind: "bug" }, "factory"),
    retiredQuestion("question_gone", "2026-12-06T10:00:00.000Z"),
  ];
  const withRules = (library) => ({ ...library, get: async (id) => (id === "arc_a" ? { fields: { title: "Arc", intent: "In.", endState: "End.", rules: "Arc rule." } } : library.get(id)) });
  const brief = contextBrief(await readLaneContext(withRules(messagesLibrary(messages)), "increment_a"));
  const rules = "**Rules** this work follows, set on its arc and its increment (ADR-1414):";
  assert.ok(brief.includes([
    "End state: End.", "", MESSAGES_HEADING,
    "- note_plain · feedback · 2026-12-05 · Looks slow.",
    "- note_reply · voice.note · 2026-12-04 · Replies to question_open: Go left.",
    "- question_done · question · 2026-12-03 · Where (settled): Here or there? Answer: There.",
    "- question_open · question · 2026-12-02 · Which way (open): Left or right?",
    "- fyi_a · fyi · 2026-12-01 · Heads up: The pipe moved.",
    "", rules,
  ].join("\n")), brief);
  assert.ok(!brief.includes("question_gone") && !/older/i.test(brief), "a retired question is left out and nothing older is said to be");

  const many = Array.from({ length: 13 }, (_, index) => fyiAt(`m${String(index + 1).padStart(2, "0")}`, String(index + 1).padStart(2, "0")));
  const busy = contextBrief(await readLaneContext(messagesLibrary(many), "increment_a"));
  const section = busy.slice(busy.indexOf(MESSAGES_HEADING), busy.indexOf("**Load-bearing decisions**"));
  assert.deepEqual(section.match(/^- m\d\d/gm), ["m13", "m12", "m11", "m10", "m09", "m08", "m07", "m06", "m05", "m04"].map((id) => `- ${id}`));
  assert.match(section, /^.*\b3\b.*older.*`pnpm storytree arc show arc_a`/m, section);
  assert.ok(section.indexOf("- m04") < section.search(/older/), "the count of older ones follows the messages shown");

  const quiet = contextBrief(await readLaneContext(messagesLibrary([]), "increment_a"));
  assert.ok(quiet.includes(["End state: End.", "", MESSAGES_HEADING, "- none", ""].join("\n")), quiet);
  assert.doesNotMatch(quiet, /older/i);

  const noArc = contextBrief(await readLaneContext(messagesLibrary(many, { onArc: false }), "increment_a"));
  assert.ok(!noArc.includes("Messages") && !noArc.includes("m13"), noArc);
});

const noteAt = (id, type, at, text) => arcMessage(id, type, at, { text });
const crowdedArc = () => [
  ...Array.from({ length: 12 }, (_, index) => fyiAt(`g${String(index + 1).padStart(2, "0")}`, String(index + 10))),
  noteAt("voice_old", "voice.note", "2026-12-01T09:00:00.000Z", "Owner: first word."),
  noteAt("feedback_mid", "feedback", "2026-12-11T12:00:00.000Z", "Looks slow."),
  noteAt("voice_new", "voice.note", "2026-12-16T12:00:00.000Z", "Owner: go left."),
  retiredQuestion("question_gone", "2026-12-25T09:00:00.000Z"),
];
const crowdedIds = ["g12", "g11", "g10", "g09", "g08", "voice_new", "g07", "g06", "g05", "g04", "g03", "feedback_mid", "voice_old"];

test("14.14 · every live voice and feedback note is kept however old, interleaved newest first with the newest ten FYIs and questions, and only the FYIs and questions left out are counted as older", async () => {
  const context = await readLaneContext(messagesLibrary(crowdedArc()), "increment_a");
  assert.deepEqual(context.messages.items.map((one) => one.id), crowdedIds);
  assert.equal(context.messages.older, 2, "g01 and g02 are the only FYIs or questions left out");

  const notesOnly = Array.from({ length: 12 }, (_, index) => noteAt(`note${String(index + 1).padStart(2, "0")}`, index % 2 ? "feedback" : "voice.note", `2026-12-${String(index + 1).padStart(2, "0")}T09:00:00.000Z`, `Word ${index + 1}.`));
  const all = await readLaneContext(messagesLibrary(notesOnly), "increment_a");
  assert.equal(all.messages.items.length, 12, "twelve notes are all shown");
  assert.equal(all.messages.older, 0);

  const questions = Array.from({ length: 11 }, (_, index) => arcMessage(`q${String(index + 1).padStart(2, "0")}`, "question", `2026-12-${String(index + 1).padStart(2, "0")}T09:00:00.000Z`, { title: `Ask ${index + 1}`, lifecycle: "open", statement: "Which?" }));
  const mixed = await readLaneContext(messagesLibrary([...questions, noteAt("voice_first", "voice.note", "2026-11-30T09:00:00.000Z", "Early word.")]), "increment_a");
  assert.deepEqual(mixed.messages.items.map((one) => one.id), [...questions.slice(1).reverse().map((one) => one.record.id), "voice_first"]);
  assert.equal(mixed.messages.older, 1, "only q01, a question, is left out");
});

test("14.14 · the brief of an arc with more than ten live messages lists every voice and feedback note among the newest ten FYIs and questions, newest first, and says only the FYIs and questions left out are older", async () => {
  const brief = contextBrief(await readLaneContext(messagesLibrary(crowdedArc()), "increment_a"));
  const section = brief.slice(brief.indexOf(MESSAGES_HEADING), brief.indexOf("**Load-bearing decisions**"));
  assert.deepEqual(section.match(/^- \S+/gm), crowdedIds.map((id) => `- ${id}`), section);
  assert.match(section, /^- voice_old · voice\.note · 2026-12-01 · Owner: first word\.$/m, section);
  assert.match(section, /^- feedback_mid · feedback · 2026-12-11 · Looks slow\.$/m, section);
  assert.match(section, /^2 older, not shown: read them with `pnpm storytree arc show arc_a`$/m, section);
  assert.ok(section.indexOf("- voice_old") < section.search(/older, not shown/), "the older count follows every message shown");
  assert.ok(!section.includes("question_gone") && !section.includes("- g01") && !section.includes("- g02"), section);
});

test("14.5 · a read-only or blind lane is started claimed without a worktree and named, its brief carrying no arc and asking for neither; a planning lane is started named after its arc", async (t) => {
  const b = await box(t, {
    survey: async () => { const work = poolWork(["increment_look", "increment_blind"], { bodies: { increment_look: "needs: read-only", increment_blind: "needs: blind" } });
      work.increments[0].title = "Read the evidence";
      return { ...work, arcs: [{ id: "arc_plan", state: "active", title: "Lanes start and end deterministically", created: "2026-10-01T00:00:00Z", openQuestions: 0 }] }; },
    count: async () => 0, maxLanes: async () => 3,
    laneContext: async (one) => { throw new Error(`${one.id}'s context read`); },
  });
  const ran = {};
  b.runLane = async (options) => { ran[options.increment ?? "plan"] = { brief: await readFile(options.brief, "utf8"), lane: options.lane }; return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (ran.increment_look && ran.increment_blind) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(ran.increment_look.lane, { name: "Read the evidence", increment: "increment_look", worktree: false }, "named after its title");
  assert.deepEqual(ran.increment_blind.lane, { name: "increment_blind", increment: "increment_blind", worktree: false });
  for (const one of ["increment_look", "increment_blind"]) assert.ok(!ran[one].brief.includes("**Arc**") && !ran[one].brief.includes("arc_increment"), `${one}'s brief carries no arc (ADR-0950)`);

  const plan = await box(t, { survey: async () => ({ ...poolWork([]), arcs: [{ id: "arc_plan", state: "active", title: "Lanes start and end deterministically", created: "2026-10-01T00:00:00Z", openQuestions: 0 }] }),
    count: async () => 0, maxLanes: async () => 1 });
  let planned;
  plan.runLane = async (options) => { planned = options.lane; return 0; };
  plan.sleep = async () => { await new Promise((go) => setImmediate(go)); if (planned) await writeFile(join(plan.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], plan), 0);
  assert.deepEqual(planned, { name: "Plan Lanes start and end deterministica…" }, "cut to 40 characters");

  for (const rules of [await poolRules("needs: read-only"), await poolRules("needs: blind"), await planRules()]) {
    assert.doesNotMatch(rules, /Claim the increment without a worktree|Name your session/, "no read-only, blind or planning brief asks for the start its runner takes");
  }
});

test("14.2 · a lane whose claim was refused at its start is read as never started: no back-off, and its increment is surveyed and started again", async (t) => {
  let tries = 0;
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), count: async () => 0, maxLanes: async () => 1 });
  b.runLane = async () => (++tries === 1 ? CLAIM_REFUSED : 0);
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (tries === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(tries, 2);
  assert.ok(b.lines.some((line) => line.endsWith(`end increment_one exit ${CLAIM_REFUSED}`)));
  assert.ok(!b.lines.some((line) => /pool stopped/.test(line)));
});

test("22.4 · a lane that exits 79, rate limited by Kimi, is read as never started: no back-off, the pool not stopped, and its increment surveyed and started again", async (t) => {
  let tries = 0, looks = 0;
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), count: async () => 0, maxLanes: async () => 1 });
  b.runLane = async () => (++tries === 1 ? 79 : 0);
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    if (b.lines.some((line) => line.endsWith("end increment_one exit 79"))) looks += 1;
    if (tries === 2 || looks > 500) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(tries, 2, "offered again at once");
  assert.ok(!b.lines.some((line) => /pool stopped/.test(line)), b.lines.join("\n"));
});

test("22.4 · while the override is kimi and kimi-backoff-until is in the future the pool holds dispatch back, naming the back-off's end, and starts the lane once it passes", async (t) => {
  let looks = 0, cleared;
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), count: async () => 0, maxLanes: async () => 1 });
  const marker = join(b.lanesDir, "kimi-backoff-until");
  await force(b, "kimi\n");
  await writeFile(marker, String(now() / 1000 + 3600));
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (looks === 3) { cleared = b.lines.length; await rm(marker); }
    if (b.briefs.length || looks > 20) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  const held = b.lines.findIndex((line) => /holding back dispatch: .*2026-10-08T05:00/.test(line));
  const started = b.lines.findIndex((line) => / start increment_one$/.test(line));
  assert.ok(held >= 0, b.lines.join("\n"));
  assert.ok(started >= cleared, `no lane starts while the back-off stands:\n${b.lines.join("\n")}`);
  assert.equal(b.briefs.length, 1);
});

test("22.8 · a bare engine-override file naming kimi in the lanes folder holds no dispatch back while kimi-backoff-until stands, as only the pool file's override does", async (t) => {
  let looks = 0;
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), count: async () => 0, maxLanes: async () => 1 });
  await writeFile(join(b.lanesDir, "engine-override"), "kimi\n");
  await writeFile(join(b.lanesDir, "kimi-backoff-until"), String(now() / 1000 + 3600));
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (b.briefs.length || looks > 20) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(b.briefs.length, 1, b.lines.join("\n"));
  assert.ok(!b.lines.some((line) => /holding back dispatch/.test(line)), b.lines.join("\n"));
});

test("3.50 · the dispatcher judges its cloud lanes by the claim history and body it is given, and reads each pick's plugins from the reader it is given", async (t) => {
  const report = "Fault.\n\nCloud lane report (2026-10-08). Built, not landed: red on CI.\nDetail.";
  const fired = new Date(now() - 60 * 60_000).toISOString();
  const config = { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" };
  const stopped = (b) => async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.events.filter((one) => one === "sleep").length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };

  const judged = await box(t, { survey: async () => poolWork(["x"]), cloudConfig: config, count: async () => 0 });
  judged.sleep = stopped(judged);
  await writeFile(join(judged.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [{ increment: "x", session: "session_x", at: fired, state: "live" }], fireErrors: 0 }));
  const asked = [], read = [];
  judged.history = async (lane) => { asked.push([lane.increment, lane.at]); return [{ session: "session_cloud", at: new Date(now() - 50 * 60_000).toISOString() }]; };
  judged.body = async (one) => { read.push(one.id); return report; };
  assert.equal(await main(["pool"], judged), 0);
  const [lane] = JSON.parse(await readFile(join(judged.lanesDir, "pool-cloud.json"), "utf8")).lanes;
  assert.deepEqual([lane.state, lane.claimed, lane.why], ["failed", "session_cloud", "ended without a hand-over: Cloud lane report (2026-10-08). Built, not landed: red on CI."]);
  assert.deepEqual(asked.slice(0, 1), [["x", fired]]);
  assert.ok(read.includes("x"), "the lane's body is read by id");

  const fetches = [];
  t.mock.method(globalThis, "fetch", async (url) => { fetches.push(url); throw new Error("no network in a test"); });
  const picks = await realCap(await box(t, { survey: async () => poolWork(["y"]), cloudConfig: config, count: async () => 0, reading: async () => NO_ROOM }));
  picks.sleep = stopped(picks);
  picks.secretsFile = join(picks.lanesDir, "secrets.json");
  await writeFile(picks.secretsFile, JSON.stringify({ CLOUD_TRIGGER_TOKEN: "sk-ant-oat01-x", CLOUD_TRIGGER_ID: "trig_01abc" }));
  const looked = [];
  picks.plugins = async (one) => { looked.push(one.id); return ["voice"]; };
  assert.equal(await main(["pool"], picks), 0);
  assert.deepEqual(looked.slice(0, 1), ["y"], "the given plugins reader answers for the pick");
  assert.deepEqual(fetches, [], "a pick naming a factory plugin is never fired");
});

test("3.50 · the dispatcher judges its cloud lanes by the beats reader it is given: a lane with no beat and no claim 10 minutes after its fire, fired after a beat was first seen, reads waiting", async (t) => {
  const config = { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" };
  const fired = new Date(now() - 60 * 60_000).toISOString();
  const b = await box(t, { survey: async () => poolWork(["x"]), cloudConfig: config, count: async () => 0 });
  b.sleep = async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.events.filter((one) => one === "sleep").length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  await writeFile(join(b.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [{ increment: "x", session: "session_x", at: fired, state: "live" }], fireErrors: 0, beatsSeen: new Date(now() - 90 * 60_000).toISOString() }));
  const asked = [];
  b.history = async () => [];
  b.body = async () => "";
  b.beats = async (lane) => { asked.push([lane.increment, lane.at]); return undefined; };
  assert.equal(await main(["pool"], b), 0);
  const [lane] = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8")).lanes;
  assert.deepEqual([lane.state, lane.why], ["waiting", undefined]);
  assert.deepEqual(asked.slice(0, 1), [["x", fired]], "the given beats reader is asked of the lane");
});

test("3.50 · with no beats reader given, the dispatcher reads each cloud lane's latest beat from its project's activity log by the lane's own increment: a lane with a beat still beats after it fails, one with none does not", async (t) => {
  const { dropTestDatabases, testServerUrl, uniqueProjectName } = await import("@storytree/library/testing/pg");
  const { openActivityLog } = await import("@storytree/session-management");
  const server = new URL(testServerUrl());
  const password = decodeURIComponent(server.password);
  server.password = "";
  const b = await box(t, { survey: async () => poolWork(["x", "y"]), cloudConfig: { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" }, count: async () => 0 });
  const previousHome = process.env.STORYTREE_HOME;
  t.after(() => {
    if (previousHome === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = previousHome;
  });
  process.env.STORYTREE_HOME = b.lanesDir;
  await Promise.all([
    writeFile(join(b.lanesDir, "settings.json"), JSON.stringify({ library: { location: "postgres", address: server.href } })),
    writeFile(join(b.lanesDir, "auth.json"), JSON.stringify({ postgres: { key: password } })),
  ]);
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl(), { machine: "launch-test" });
  try {
    await log.beats.beat(project, `${project}-session`, { lane: true, increment: "x" });
    await log.beats.beat(project, `${project}-other`, { lane: true, increment: "z" });
    await log.beats.beat(`${project}-else`, `${project}-elsewhere`, { lane: true, increment: "y" });
    const fired = new Date(now() - 60 * 60_000).toISOString();
    const lane = (increment) => ({ increment, session: `session_${increment}`, at: fired, state: "live", project });
    await writeFile(join(b.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [lane("x"), lane("y")], fireErrors: 0, beatsSeen: new Date(now() - 90 * 60_000).toISOString() }));
    b.sleep = async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.events.filter((one) => one === "sleep").length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
    b.history = async () => [{ session: "session_cloud", at: new Date(now() - 59 * 60_000).toISOString() }];
    b.body = async () => "";
    assert.equal(await main(["pool"], b), 0);
    const [x, y] = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8")).lanes;
    assert.deepEqual([x.state, x.why, x.beating], ["failed", "its claim was released with no hand-over", true], "the lane's beat, found by its increment in its project, is a beat that has not ended");
    assert.deepEqual([y.state, y.why, "beating" in y], ["failed", "its claim was released with no hand-over", false], "another project's beat for its increment is not its own");
  } finally {
    await log.close();
    await dropTestDatabases([`storytree_${project}`]);
  }
});

test("22.7 · under kimi-first the pool does not hold dispatch while kimi-backoff-until stands, so a lane starts at once", async (t) => {
  let looks = 0;
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), count: async () => 0, maxLanes: async () => 1 });
  await force(b, "Kimi-First\n");
  await writeFile(join(b.lanesDir, "kimi-backoff-until"), String(now() / 1000 + 3600));
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (b.briefs.length || looks > 20) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(b.briefs.length, 1, b.lines.join("\n"));
  assert.ok(!b.lines.some((line) => /holding back dispatch/.test(line)), b.lines.join("\n"));
  assert.ok(b.lines.some((line) => / start increment_one$/.test(line)), b.lines.join("\n"));
});

const alwaysOnPool = (b, engines) => writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ engines }));
const saying = (engine, rest = "from the test") => `2026-10-08T04:00:00Z engine ${engine} ${rest}`;

test("22.9 · the dispatcher starts engines.alwaysOn.lanes lanes on the always-on engine and every other lane with no engine named, a fixed split over the lanes it runs", async () => {
  const started = [], ends = new Map();
  let engines = 0, stop = false, looks = 0;
  const code = await runPool({
    survey: async () => poolWork(["a", "b", "c", "d", "e"]), maxLanes: async () => 5, count: async () => engines, alwaysOn: () => ({ engine: "kimi", lanes: 2 }),
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    launch: (one, { engineUp, engine, onEngine }) => new Promise((done) => { started.push([one.id, engine]); engines += 1; engineUp(); onEngine(engine ?? "codex"); ends.set(one.id, done); }),
    sleep: async () => { await new Promise((go) => setImmediate(go)); if (++looks === 2) { stop = true; for (const done of ends.values()) done(0); } },
  });
  assert.equal(code, 0);
  assert.deepEqual(started, [["a", "kimi"], ["b", "kimi"], ["c", undefined], ["d", undefined], ["e", undefined]]);
});

test("22.9 · a lane counts on the always-on engine from its start, before its runner says an engine line, so a round offering several ready increments names only lanes lanes that engine", async () => {
  const started = [], ends = new Map();
  let engines = 0, stop = false, looks = 0;
  const code = await runPool({
    survey: async () => poolWork(["a", "b", "c"]), maxLanes: async () => 3, count: async () => engines, alwaysOn: () => ({ engine: "kimi", lanes: 1 }),
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    launch: (one, { engineUp, engine }) => new Promise((done) => { started.push([one.id, engine]); engines += 1; engineUp(); ends.set(one.id, done); }),
    sleep: async () => { await new Promise((go) => setImmediate(go)); if (++looks === 2) { stop = true; for (const done of ends.values()) done(0); } },
  });
  assert.equal(code, 0);
  assert.deepEqual(started, [["a", "kimi"], ["b", undefined], ["c", undefined]]);
});

test("22.9 · a lane that falls off the always-on engine frees its place, so the next lane started is offered the engine again, and no other is while a lane holds it", async () => {
  const started = [], held = new Map();
  const ids = ["a"];
  let engines = 0, stop = false, looks = 0;
  const code = await runPool({
    survey: async () => poolWork(ids), maxLanes: async () => 5, count: async () => engines, alwaysOn: () => ({ engine: "kimi", lanes: 1 }),
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    launch: (one, { engineUp, engine, onEngine }) => new Promise((done) => { started.push([one.id, engine]); engines += 1; engineUp(); onEngine(engine ?? "codex"); held.set(one.id, { done, onEngine }); }),
    sleep: async () => {
      await new Promise((go) => setImmediate(go));
      looks += 1;
      if (looks === 1) ids.push("b");
      if (looks === 2) { held.get("a").onEngine("claude"); ids.push("c"); }
      if (looks === 3) ids.push("d");
      if (looks === 4) { stop = true; for (const { done } of held.values()) done(0); }
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(started, [["a", "kimi"], ["b", undefined], ["c", "kimi"], ["d", undefined]]);
});

test("22.9 · the always-on setting is read at each start: a lane starts on the engine it names only once it is named, and with none named every lane starts as before", async () => {
  const started = [], ends = new Map();
  const ids = ["a"];
  let engines = 0, stop = false, looks = 0, named;
  const code = await runPool({
    survey: async () => poolWork(ids), maxLanes: async () => 5, count: async () => engines, alwaysOn: () => named,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: () => {},
    launch: (one, { engineUp, engine, onEngine }) => new Promise((done) => { started.push([one.id, engine]); engines += 1; engineUp(); onEngine(engine ?? "codex"); ends.set(one.id, done); }),
    sleep: async () => {
      await new Promise((go) => setImmediate(go));
      looks += 1;
      if (looks === 1) { named = { engine: "claude", lanes: 1 }; ids.push("b"); }
      if (looks === 2) { stop = true; for (const done of ends.values()) done(0); }
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(started, [["a", undefined], ["b", "claude"]]);
});

test("22.9 · the pool names its lanes the always-on engine from the box's configuration read afresh at each start, and none when that engine is inactive", async (t) => {
  const got = [];
  const ids = ["one"];
  const b = await box(t, { survey: async () => poolWork(ids), count: async () => 0, maxLanes: async () => 5 });
  await alwaysOnPool(b, { codex: { model: "c" }, claude: { model: "x" }, kimi: { model: "k" } });
  b.runLane = async (options) => { got.push(options.engine); return 0; };
  let looks = 0, queueing = false;
  const configs = [{ alwaysOn: { engine: "kimi", lanes: 1 }, kimi: { model: "k" } }, { alwaysOn: { engine: "kimi", lanes: 1 } }, { alwaysOn: { engine: "kimi", lanes: 1 }, kimi: { model: "k", active: false } }];
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (!queueing && got.length === ids.length && got.length <= configs.length) {
      queueing = true;
      await alwaysOnPool(b, { codex: { model: "c" }, claude: { model: "x" }, ...configs[got.length - 1] });
      ids.push(`lane${ids.length}`);
      queueing = false;
    }
    if (got.length >= 4 || looks > 400) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  assert.deepEqual(got, [undefined, "kimi", undefined, undefined], "no always-on, kimi always-on, kimi left out of the set, kimi marked off");
});

test("22.9 · a lane the runner says now runs on another engine stops counting on the always-on engine, so the pool offers the next lane that engine", async (t) => {
  const got = [];
  const ids = ["one"];
  let release, looks = 0;
  const gate = new Promise((go) => { release = go; });
  const b = await box(t, { survey: async () => poolWork(ids), count: async () => 0, maxLanes: async () => 5 });
  await alwaysOnPool(b, { codex: { model: "c" }, claude: { model: "x" }, kimi: { model: "k" }, alwaysOn: { engine: "kimi", lanes: 1 } });
  b.runLane = async (options) => {
    got.push(options.engine);
    if (got.length > 1) return 0;
    options.say(saying("kimi", "always-on by engines.alwaysOn"));
    options.say(saying("claude", "falls back from kimi: Kimi Code's back-off stands until 2026-10-08T05:00Z"));
    await gate;
    return 0;
  };
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (got.length === 1 && ids.length === 1 && b.lines.some((line) => / engine claude falls back/.test(line))) ids.push("two");
    if (got.length >= 2 || looks > 400) { release(); await writeFile(join(b.lanesDir, "pool-stop"), ""); }
  };
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  assert.deepEqual(got, ["kimi", "kimi"], "the first held kimi until it said claude; the second was offered it again");
});

test("22.9 · an engine exit line the runner says is not the engine its lane runs now: the next lane is not offered the always-on engine while the lane holds it", async (t) => {
  const got = [];
  const ids = ["one"];
  let release, looks = 0;
  const gate = new Promise((go) => { release = go; });
  const b = await box(t, { survey: async () => poolWork(ids), count: async () => 0, maxLanes: async () => 5 });
  await alwaysOnPool(b, { codex: { model: "c" }, claude: { model: "x" }, kimi: { model: "k" }, alwaysOn: { engine: "kimi", lanes: 1 } });
  b.runLane = async (options) => {
    got.push(options.engine);
    if (got.length > 1) return 0;
    options.say(saying("kimi", "always-on by engines.alwaysOn"));
    options.say(saying("claude", "exit 1"));
    await gate;
    return 0;
  };
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (got.length === 1 && ids.length === 1 && b.lines.some((line) => / engine claude exit 1$/.test(line))) ids.push("two");
    if (got.length >= 2 || looks > 400) { release(); await writeFile(join(b.lanesDir, "pool-stop"), ""); }
  };
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  assert.deepEqual(got, ["kimi", undefined]);
});

test("28.1 · the dispatcher compiles the pool policy before each survey, and while the library cannot be reached it starts no lane and no cloud lane, says why once per outage, and resumes when it answers", async () => {
  const events = [], lines = [], pauses = [];
  const reason = "connect ECONNREFUSED 127.0.0.1:5432";
  const script = [true, true, false, true, false];
  let turns = 0;
  const cloud = {
    wants: async () => true, live: async () => [], watching: async () => [],
    overflow: async () => { events.push("cloud"); },
  };
  const code = await runPool({
    policy: async () => {
      const down = script[turns++] ?? false;
      events.push(down ? "down" : "up");
      if (down) throw new Error(reason);
    },
    survey: async () => { events.push("survey"); return poolWork(["a"]); }, maxLanes: async () => 2, count: async () => 0,
    launch: async (one) => { events.push(`launch ${one.id}`); return 0; }, cloud,
    stopFile: "/lanes/pool-stop", exists: async () => turns >= 5 || pauses.length >= 12, now, say: (line) => lines.push(line), pollMs: 1234,
    sleep: async (ms) => { pauses.push(ms); await new Promise((go) => setImmediate(go)); },
  });
  assert.equal(code, 0);
  assert.deepEqual(events.slice(0, 3), ["down", "down", "up"], "the policy step runs before every survey");
  let outage = false;
  for (const event of events) {
    if (event === "down") outage = true;
    else if (event === "up") outage = false;
    else assert.equal(outage, false, `${event} happened while the library could not be reached: ${events.join(", ")}`);
  }
  assert.equal(events.filter((event) => event === "launch a").length, 1, "dispatching resumed once the library answered");
  assert.deepEqual(pauses.slice(0, 2), [1234, 1234], "each stopped turn waits the poll interval");
  const said = lines.filter((line) => /pool stopped/.test(line));
  assert.equal(said.length, 2, `one line for each of two outages, not one for each of three failed turns: ${lines.join("\n")}`);
  for (const line of said) {
    assert.match(line, /pool stopped: the library cannot be reached \(connect ECONNREFUSED 127\.0\.0\.1:5432\)/);
    assert.match(line, /\(ADR-1455 D2\)\s*$/);
  }
});

test("28.1 · the lane-start recheck awaits the policy step: a new outage writes the marker, says why once and starts no lane", async (t) => {
  const { policyStep } = await import("@storytree/agent-pool/kinds");
  const events = [];
  const reason = "connect ECONNREFUSED 127.0.0.1:5432";
  let surveyed = false;
  const b = await box(t, {
    count: async () => 0,
    survey: async () => { surveyed = true; events.push("survey"); return poolWork(["increment_recheck"]); },
    rules: async () => "Pool rules.\n",
    sleep: () => new Promise(() => {}),
    runLane: async () => { events.push("lane"); await writeFile(join(b.lanesDir, "pool-stop"), ""); return 0; },
  });
  b.policy = policyStep({
    read: async () => {
      if (!surveyed) { events.push("policy up"); return undefined; }
      events.push("policy down");
      await writeFile(join(b.lanesDir, "pool-stop"), "");
      throw new Error(reason);
    },
    file: b.env.AGENT_POOL_CONFIG, lanesDir: b.lanesDir,
  });
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  assert.equal(events.at(-1), "policy down", `the recheck's policy failure prevents its survey and the lane start: ${events.join(", ")}`);
  assert.equal(events.filter((event) => event === "survey").length, 1, "the recheck does not survey after its policy fails");
  assert.equal(events.includes("lane"), false, "no lane starts on the recheck's policy failure");
  assert.equal(await readFile(join(b.lanesDir, "pool-library-unreachable"), "utf8"), `${reason}\n`);
  const outages = b.lines.filter((line) => line.includes("pool stopped: the library cannot be reached"));
  assert.equal(outages.length, 1, b.lines.join("\n"));
  assert.match(outages[0], /pool stopped: the library cannot be reached \(connect ECONNREFUSED 127\.0\.0\.1:5432\)/);
  assert.match(outages[0], /\(ADR-1455 D2\)\s*$/);
});

test("28.1 · a dispatcher with every slot full starts no cloud lane while the library cannot be reached, and starts one once it answers", async () => {
  const run = async (down) => {
    const spilled = [];
    let turns = 0;
    await runPool({
      policy: async () => { if (down) throw new Error("library down"); },
      survey: async () => poolWork(["a"]), maxLanes: async () => 1, count: async () => 1, launch: async () => 0,
      cloud: { wants: async () => true, live: async () => [], watching: async () => [], overflow: async () => { spilled.push("a"); } },
      stopFile: "/lanes/pool-stop", exists: async () => turns >= 3, now, say: () => {},
      sleep: async () => { turns += 1; await new Promise((go) => setImmediate(go)); },
    });
    return spilled;
  };
  assert.deepEqual(await run(false), ["a"], "with the library answering, a full pool spills to the cloud");
  assert.deepEqual(await run(true), [], "with the library unreachable, nothing spills");
});

test("28.1 · `pool` defaults to the base policy step for this host when the machine file names none, and a real library failure leaves the base outage marker", async (t) => {
  const { connect, useStoryKinds } = await import("@storytree/library");
  const { testServerUrl, withTestClient } = await import("@storytree/library/testing/pg");
  const { setLibrary } = await import("@storytree/project-and-caller");
  const { poolPolicyKinds, seedPolicy } = await import("@storytree/agent-pool/kinds");
  t.after(useStoryKinds(poolPolicyKinds));
  const home = await folder(t);
  const savedHome = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(() => { if (savedHome === undefined) delete process.env.STORYTREE_HOME; else process.env.STORYTREE_HOME = savedHome; });
  const address = new URL(testServerUrl());
  const savedPassword = process.env.PGPASSWORD;
  process.env.PGPASSWORD = decodeURIComponent(address.password);
  t.after(() => { if (savedPassword === undefined) delete process.env.PGPASSWORD; else process.env.PGPASSWORD = savedPassword; });
  address.password = "";
  setLibrary(["postgres", address.href], home);
  const clearLibrary = () => withTestClient((client) => client.query("DROP DATABASE IF EXISTS storytree_storytree WITH (FORCE)"));
  await clearLibrary();
  t.after(clearLibrary);
  const machine = hostname();
  const cloud = { enabled: true, cap: 4, trigger: "night" };
  const engines = { codex: { model: "gpt-6-astra" }, switchAt: 95 };
  const source = join(home, "source.json");
  await writeFile(source, JSON.stringify({ machine, cloud, engines }));
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject("storytree");
    try { await seedPolicy(library, { machine, file: source, said: "seeded from this host's file", by: "owner:mick", writer: {} }); }
    finally { await library.close(); }
  } finally { await storytree.close(); }

  let seen;
  const b = await box(t, {
    count: async () => 0,
    survey: async () => { seen = JSON.parse(await readFile(file, "utf8")); return poolWork([]); },
  });
  delete b.machine;
  delete b.policy;
  const file = b.env.AGENT_POOL_CONFIG;
  await writeFile(file, JSON.stringify({ sessions: 7, cloud: { enabled: false, cap: 9 } }));
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  assert.deepEqual(seen, { sessions: 7, cloud, engines }, "the survey sees this host's policy compiled, with the file's other fields kept");

  setLibrary(["postgres", "postgres://storytree@127.0.0.1:1/storytree_storytree"], home);
  await rm(join(b.lanesDir, "pool-stop"), { force: true });
  b.lines.length = 0;
  assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
  assert.equal(await readFile(join(b.lanesDir, "pool-library-unreachable"), "utf8"), "Storytree could not reach the library at postgres://storytree@127.0.0.1:1/storytree_storytree. Check the host and port, that the server is running, and that this network can reach it, then try again.\n");
  assert.equal(b.lines.filter((line) => line.includes("pool stopped: the library cannot be reached")).length, 1, b.lines.join("\n"));
});

test("14.15 · a lane's context lists the live contracts its increment links, by id and title in link order, leaving out a retired one and a link that is no contract", async () => {
  const records = {
    increment_a: { fields: { title: "Inc", body: "Body.", arc: "arc_a", links: ["contract_two", "decision_x", "contract_gone", "contract_one"] } },
    arc_a: { fields: { title: "Arc", intent: "In.", endState: "End." } },
    contract_one: { fields: { title: "2.73 · The first contract" } },
    contract_two: { fields: { title: "8.75 · The second contract" } },
    decision_x: { fields: { title: "A decision" } },
  };
  const library = { get: async (id) => records[id], decisions: async () => [], arcMessages: async () => [] };
  const context = await readLaneContext(library, "increment_a");
  assert.deepEqual(context.contracts, [{ id: "contract_two", title: "8.75 · The second contract" }, { id: "contract_one", title: "2.73 · The first contract" }]);
});

test("14.15 · a lane's brief lists each linked contract by id and title under its own heading after the queue-time prediction, saying to change one rather than plan a duplicate; an increment linking none carries no such heading", async () => {
  const records = (links) => ({
    increment_a: { fields: { title: "Inc", body: "Body.", arc: "arc_a", capabilities: ["capability_a"], links } },
    arc_a: { fields: { title: "Arc", intent: "In.", endState: "End." } },
    contract_one: { fields: { title: "2.73 · The first contract" } },
    contract_two: { fields: { title: "8.75 · The second contract" } },
    decision_x: { fields: { title: "A decision" } },
  });
  const briefOf = async (links) => contextBrief(await readLaneContext({ get: async (id) => records(links)[id], decisions: async () => [], arcMessages: async () => [] }, "increment_a"));

  const linked = await briefOf(["contract_one", "decision_x", "contract_gone", "contract_two"]);
  const heading = /\*\*[^*\n]*contracts[^*\n]*\*\*/i.exec(linked);
  assert.ok(heading, linked);
  const section = linked.slice(heading.index, linked.indexOf("**Arc**"));
  assert.match(section, /contract_one[^\n]*2\.73 · The first contract/, section);
  assert.match(section, /contract_two[^\n]*8\.75 · The second contract/, section);
  assert.match(section, /duplicate/i, section);
  assert.ok(linked.indexOf("contract_one") < linked.indexOf("contract_two"), "link order");
  assert.ok(linked.includes("Queue-time capability prediction"), linked);
  assert.ok(linked.indexOf("Queue-time capability prediction") < heading.index, "after the queue-time prediction");
  assert.ok(heading.index < linked.indexOf("**Arc**"), "before the arc");
  assert.ok(!linked.includes("contract_gone") && !linked.includes("A decision") && !linked.includes("decision_x"), linked);

  for (const links of [[], ["decision_x", "contract_gone"], undefined]) {
    const none = await briefOf(links);
    assert.doesNotMatch(none, /\*\*[^*\n]*contracts[^*\n]*\*\*/i, none);
    assert.ok(!none.includes("contract_"), none);
  }
});

test("14.16 · the build lane's rules make the plan review the first step, before the test writer is spawned and before the green change's code and test review: append what it will build, spawn a fresh plan reviewer on the plan slice, answer each hit, review again while a plan finding stands, past the bound the panel or the owner; the read-only rules carry none", async () => {
  const rules = await poolRules("");
  const steps = [
    ["appends to its increment what it will build", /append[^.\n]*will build/i],
    ["each function or job and where: story node, package, capability", /story node[^.\n]*package[^.\n]*capabilit/i],
    ["spawns a fresh plan-reviewer", /spawn[^.\n]*fresh[^.\n]*`plan-reviewer`/i],
    ["on quality brief --slice plan", /quality brief <increment> --slice plan/],
    ["answers each plan hit by edit_plan", /edit_plan/],
    ["or a rejection with a reason", /reject[^.\n]*reason/i],
    ["or the owner's question", /owner's question|question[^.\n]*owner/i],
    ["reviews again while quality standing lists a plan finding", /quality standing[^.\n]*plan finding|plan finding[^.\n]*quality standing/i],
    ["past the plan slice's bound the panel or the owner", /bound[^.\n]*panel[^.\n]*owner|panel[^.\n]*bound[^.\n]*owner/i],
    ["only then spawns the test-writer", /spawn[^.\n]*`test-writer`/i],
    ["the code and test review comes after", /Review every green change before the gate/],
  ];
  let at = -1;
  for (const [what, pattern] of steps) {
    const found = pattern.exec(rules.slice(at + 1));
    assert.ok(found, `the build lane's rules lack the step: ${what}`);
    at += 1 + found.index;
  }

  const readOnly = await poolRules("needs: read-only");
  assert.doesNotMatch(readOnly, /plan-reviewer|--slice plan/, "the read-only rules carry no plan review");
});

test("14.18 · a pool lane's brief names the home folder of the machine it runs on, and the rules versioned in the plugin hold no home folder", async () => {
  const rules = await poolRules("");
  const folders = { checkout: "/srv/made-up-checkout/storytree03", lanes: "/srv/made-up-lanes" };
  const home = "/srv/made-up-home";
  const filled = localBrief(rules, { ...folders, home });
  const told = [...filled.matchAll(/git -C ([^ `]+)([^`]*)/g)].filter(([, , rest]) => !rest.startsWith(" worktree add")).map(([, path]) => path);
  const factory = `${home}/.storytree/your-factory`;

  assert.deepEqual(told, [`${home}/…`, factory, factory, factory, factory]);
  assert.ok(filled.includes(`from ${folders.checkout}, run the \`import_plugin_plan\` tool`), "the storytree checkout is this machine's checkout");
  assert.ok(!filled.includes(`${home}/code/storytree03`), "the checkout is not assumed to sit under the home folder");
  assert.deepEqual(filled.match(/\{(?:home|checkout|lanes|runner)\}/g), null);
  assert.equal(localBrief(rules, folders), localBrief(rules, { ...folders, home: homedir() }));

  const source = new URL("./", import.meta.url);
  const versioned = (await readdir(source)).filter((name) => /^pool-brief.*\.md$/.test(name)).sort();
  assert.ok(versioned.includes("pool-brief.md"), versioned.join(", "));
  const held = [];
  for (const name of versioned) {
    for (const [path] of (await readFile(new URL(name, source), "utf8")).matchAll(/\/(?:home|Users)\/[\w.-]+/g)) held.push(`${name}: ${path}`);
  }
  assert.deepEqual(held, []);
});

test("14.21 · a pool lane's rules say a change to a plugin in factory/plugins lands by a pull request, and every rule of theirs that sends a lane to the factory clone names voice as whose it is", async () => {
  const rules = (await poolRules("")).split(/\n(?=- )/);
  assert.ok(rules.some((rule) => rule.includes("factory/plugins") && /storytree/i.test(rule) && /pull request/i.test(rule)), `no rule says how a change to factory/plugins lands:\n${rules.join("\n")}`);
  const clone = rules.filter((rule) => /workspace factory|your-factory|push origin HEAD:main/.test(rule));
  assert.ok(clone.length > 0, "voice still lands from the factory clone");
  assert.deepEqual(clone.filter((rule) => !/\bvoice\b/i.test(rule)).map((rule) => rule.split("\n")[0].slice(0, 90)), []);
});

test("14.21 · every pool brief versioned in the plugin names its own file at factory/plugins/micks-agent-runner/src/, and none sends a change to it to the factory repository or the factory-lane rule", async () => {
  const source = new URL("./", import.meta.url);
  const versioned = (await readdir(source)).filter((name) => /^pool-brief.*\.md$/.test(name)).sort();
  assert.ok(versioned.includes("pool-brief.md"), versioned.join(", "));
  const wrong = [];
  for (const name of versioned) {
    const text = await readFile(new URL(name, source), "utf8");
    if (!text.includes(`factory/plugins/micks-agent-runner/src/${name}`)) wrong.push(`${name}: does not name itself at factory/plugins/micks-agent-runner/src/`);
    if (/storytree-factory \(plugins\/micks-agent-runner|change it there, by the factory-lane rule/.test(text)) wrong.push(`${name}: sends its change to the factory repository`);
  }
  assert.deepEqual(wrong, []);
});

test("3.5 · githubRepository gives every row of the shared GitHub remotes table its owner/name answer, or none", () => {
  for (const row of GITHUB_REMOTES) {
    const said = JSON.stringify(row.remote.slice(0, 80));
    const started = performance.now();
    const read = launch.githubRepository(row.remote);
    const took = performance.now() - started;
    assert.equal(read, row.repository === undefined ? undefined : `${row.repository.owner}/${row.repository.name}`, said);
    if (row.withinMs !== undefined) assert.ok(took < row.withinMs, `${said} took ${took}ms, over ${row.withinMs}ms`);
  }
});

const LAST_BEAT = new Date(now() - 5 * 60_000).toISOString();
const WENT_SILENT = `went silent at ${LAST_BEAT}, holding its claim`;

async function silentCloudLane(t) {
  const claims = [{ increment: "x", session: "session_cloud", holder: "live", since: new Date(now() - 50 * 60_000).toISOString() }];
  const b = await box(t, { survey: async () => poolWork(["x"], { claims }), cloudConfig: { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" }, count: async () => 0 });
  b.history = async () => [];
  b.beats = async () => ({ session: "session_cloud", at: LAST_BEAT });
  await writeFile(join(b.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [{ increment: "x", session: "session_x", at: new Date(now() - 60 * 60_000).toISOString(), state: "live" }], fireErrors: 0 }));
  const judged = async () => {
    assert.equal(await main(["pool"], b), 0);
    const [lane] = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8")).lanes;
    return [lane.state, lane.why];
  };
  return { b, judged };
}

test("3.50 · the dispatcher judges a silent cloud lane by the route reader it is given, asked since the lane's last beat", async (t) => {
  for (const [route, expected] of [["dropped", ["live", undefined]], ["up", ["failed", WENT_SILENT]]]) {
    const { b, judged } = await silentCloudLane(t);
    const asked = [];
    b.route = async (since) => { asked.push(since); return route; };
    assert.deepEqual(await judged(), expected, route);
    assert.deepEqual(asked.slice(0, 1), [LAST_BEAT]);
  }
});

test("3.50 · with no route reader given, the dispatcher reads the tunnel's journal with journalctl: a silent lane is kept when it shows all four connections lost since its last beat, and failed when it shows them registered", { skip: process.platform === "win32" && "platform:win32: the stand-in journalctl is a shell script" }, async (t) => {
  const bin = await folder(t);
  const journal = join(bin, "journal");
  await writeFile(join(bin, "journalctl"), `#!/bin/sh\nfor named in "-u storytree-cloudflared" "--since" "-o short-iso-precise"; do\n  case " $* " in *" $named "*) ;; *) exit 1 ;; esac\ndone\ncat "${journal}"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = `${bin}${delimiter}${path}`;
  const shows = (time, said) => writeFile(journal, [0, 1, 2, 3].map((index) => `2026-10-08T${time}.00000${index}+00:00 box cloudflared[1]: ${said} connIndex=${index}\n`).join(""));

  await shows("03:56:00", "2026-10-08T03:56:00Z ERR Connection terminated");
  assert.deepEqual(await (await silentCloudLane(t)).judged(), ["live", undefined], "all four lost");
  await shows("03:50:00", "2026-10-08T03:50:00Z INF Registered tunnel connection");
  assert.deepEqual(await (await silentCloudLane(t)).judged(), ["failed", WENT_SILENT], "all four registered");
});

test("37.1 · `pool` writes a fired increment's report from the bucket into that increment's body in the storytree project, and notes it recorded", async (t) => {
  const { connect } = await import("@storytree/library");
  const { testServerUrl } = await import("@storytree/library/testing/pg");
  const b = await box(t, { count: async () => 0 });
  storytreeHomeOnTestLibrary(t, b.lanesDir);
  await mkdir(join(b.lanesDir, ".storytree", "lane-reports"), { recursive: true });
  await writeKey(join(b.lanesDir, ".storytree", "lane-reports"));
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject("storytree");
    try {
      const arc = await workRecords(library).createArc({ title: "Cut-off lanes", intent: "An intent", endState: "An end state" });
      const fired = await workRecords(library).addIncrement({ arc: arc.id, title: "Fired to the cloud", objective: "Do it", body: "The steps.", noneNeeded: "a stand-in increment of this test" });
      await writeFile(join(b.lanesDir, "pool-cloud.json"), ledgerOf([fired.id]).text);
      const name = objectName(fired.id);
      t.mock.method(globalThis, "fetch", google({ [name]: uploaded(fired.id, { doing: "zz-left-in-the-bucket" }) }).fetch);

      assert.equal(await main(["pool"], b), 0, b.lines.join("\n"));
      const body = (await library.get(fired.id)).fields.body;
      assert.ok(body.startsWith("The steps.\n") && body.includes("zz-left-in-the-bucket"), `the report follows the increment's body:\n${body}\n${b.lines.join("\n")}`);
      const ledger = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8"));
      assert.deepEqual(ledger.reports.objects[name], { recorded: new Date(now()).toISOString() });
      assert.equal(ledger.reports.state, "working");
    } finally { await library.close(); }
  } finally { await storytree.close(); }
});
