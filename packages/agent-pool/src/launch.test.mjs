import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";
import { removeTemp } from "@storytree/test-waits";

import { main, planRules, poolRules, prepareCheckout, PUSH_URL, runPool } from "./launch.mjs";
import * as launch from "./launch.mjs";
import { pickPool } from "./feed.mjs";
import { codeVersion } from "./queue.mjs";
import { versionsAfterEachEdit } from "./testing/code-repo.mjs";
import { box, folder, now, poolWork } from "./testing/launch-box.mjs";

const run = promisify(execFile);
test("3.5 · each lane waits for a slot and updates the checkout under the shared lock, then runs its brief through the lane runner", async (t) => {
  let locked = false, waited = false, tail = Promise.resolve();
  const b = await box(t, {
    survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n",
    lock: (fn) => { const run = tail.then(async () => { b.events.push("lock"); locked = true; await fn(); locked = false; b.events.push("unlock"); }); tail = run.catch(() => {}); return run; },
    count: async () => { if (!locked || waited || !new Error().stack.includes("reserveSlot")) return 0; waited = true; return 5; },
    sleep: async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); },
  });
  await writeFile(join(b.lanesDir, "pool-notes-increment_one.md"), "Notes for one.\n");
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(b.events.filter((one) => one !== "sleep"), ["lock", "prepare", "unlock", "lane"]);
  assert.equal(b.briefs[0], "# Pool lane: increment_one\n\nYour increment: increment_one.\n\nNotes for one.\n\nPool rules.\n");
  assert.equal(await readFile(join(b.lanesDir, "pool-increment_one-brief.md"), "utf8"), b.briefs[0]);
  assert.equal((await readFile(join(b.lanesDir, "pool.pid"), "utf8")).trim(), "4242");
  const status = b.lines.join("\n");
  for (const line of ["waiting for a slot (5 engines running) before increment_one", "start increment_one", "engine codex Codex weekly allowance 77% used",
    "end increment_one exit 0", "stopped by pool-stop", "dispatcher ended"]) assert.ok(status.includes(line), line);
  assert.equal(await main(["nonsense"], { ...b, out: () => {} }), 2);
  const slots = [];
  assert.equal(await main(["slots"], { ...b, count: async () => 3, out: (line) => slots.push(line) }), 0);
  assert.deepEqual(slots, ["3 engines running, cap 5"]);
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
    cloud: { wants: async () => true, live: async () => [], watching: async () => [], overflow: async (found, options) => { pickPool(found, { ...options, max: Infinity }); } },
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
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (ran.length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const build = ran.find((brief) => brief.startsWith("# Pool lane: increment_build"));
  const review = ran.find((brief) => brief.startsWith("# Pool lane: increment_review"));
  assert.ok(build.includes(await poolRules("")) && /no write fence/i.test(build));
  assert.ok(review.includes(await poolRules("needs: read-only")) && /blind reviewer/.test(review));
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
    sleep: async () => { version = "tree-b"; setTimeout(() => ends.get("a")(), 5); },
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
  await commit("packages/agent-pool/src/launch.mjs", "pool v1");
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
      sleep: async () => { if (started.length === 2) stop = true; },
    });
    return { code, started };
  };
  const elsewhere = await dispatch(() => commit("packages/dev-loop/src/test-runner.mjs", "tests v2"));
  assert.deepEqual(elsewhere, { code: 0, started: ["a", "b"] }, "the test runner changed: no restart, and b starts after the merge");
  const own = await dispatch(() => commit("packages/agent-pool/src/launch.mjs", "pool v2"));
  assert.deepEqual(own, { code: 3, started: ["a"] }, "the dispatcher's code changed: it restarts, starting nothing more");
  const configured = await dispatch(() => writeFile(config, "{\"sessions\": 4}"));
  assert.deepEqual(configured, { code: 3, started: ["a"] }, "the pool's configuration changed: it restarts to read it");

  const pooled = await box(t, { survey: async () => poolWork(["a", "b"]), count: async () => 0, maxLanes: async () => 1, rules: async () => "Pool rules.\n",
    repo, configFile: config, runLane: async (options) => { pooled.briefs.push(await readFile(options.brief, "utf8")); await writeFile(config, "{\"sessions\": 4, \"addDirs\": [\"/wt\"]}"); return 0; } });
  pooled.sleep = async () => { await new Promise((go) => setImmediate(go)); if (pooled.briefs.length > 1) await writeFile(join(pooled.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], pooled), 3, "its configuration changed under it, past what it reads live (3.39): it restarts");
  assert.equal(pooled.briefs.length, 1, "starting nothing more");
});

test("3.10 · an edit to any of the watcher's modules the pool's code lists changes the dispatcher's code version, so it restarts", async (t) => {
  const edits = await versionsAfterEachEdit(t, ["watch.mjs", "watch-github.mjs", "watch-handoffs.mjs", "watch-briefs.mjs", "watch-once.mjs"], (repo) => codeVersion({ repo }));
  for (const { name, before, after } of edits) {
    assert.ok(before, `${name}: the pool's code is read`);
    assert.notEqual(after, before, `${name}: editing it changes the version`);
  }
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

test("3.17 · the dispatcher's cap is the configured session count, which the lanes folder's night-max-lanes overrides live", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-pool-config-"));
  t.after(() => removeTemp(home));
  const config = join(home, "agent-pool.json"), lanes = join(home, "lanes");
  await mkdir(lanes);
  await writeFile(config, JSON.stringify({ lanes, sessions: 3 }));
  const slots = [];
  const box = { home, env: { AGENT_POOL_CONFIG: config }, count: async () => 1, out: (line) => slots.push(line) };
  assert.equal(await main(["slots"], box), 0);
  await writeFile(join(lanes, "night-max-lanes"), "7\n");
  assert.equal(await main(["slots"], box), 0);
  assert.deepEqual(slots, ["1 engines running, cap 3", "1 engines running, cap 7"]);
});

test("3.19 · `ready` prints, as JSON, the engines running, the cap, the lanes folder, the work the pool would start now, each with its arc's priority, and every arc it would plan with nothing ready, each with its state, for the project named", async (t) => {
  const b = await box(t, {
    maxLanes: async () => 4, count: async () => 2,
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
  const out = [];
  b.out = (line) => out.push(line);
  assert.equal(await main(["ready", "x-twin-map-reads-on"], b), 0);
  assert.deepEqual(JSON.parse(out.join("\n")), {
    running: 2, cap: 4, lanesDir: b.lanesDir,
    ready: [
      { id: "increment_ranked", title: "x-twin-map-reads-on: increment_ranked", priority: 1 },
      { id: "increment_free", title: "x-twin-map-reads-on: increment_free" },
    ],
    plans: [
      { id: "arc_first", title: "First", state: "[0,[]]" },
      { id: "arc_later", title: "Later", state: "[0,[]]" },
    ],
  });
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

test("3.54 · the dispatcher compiles the pool policy before each survey, and while the library cannot be reached it starts no lane and no cloud lane, says why once per outage, and resumes when it answers", async () => {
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

test("3.54 · a dispatcher with every slot full starts no cloud lane while the library cannot be reached, and starts one once it answers", async () => {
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

test("3.54 · `pool` runs the policy step it is given before it surveys: an unreachable library starts no lane and says why in the pool's status", async (t) => {
  const b = await box(t, { survey: async () => poolWork(["increment_one"]), count: async () => 0, maxLanes: async () => 2 });
  b.policy = async () => { b.events.push("policy"); throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(b.events.includes("lane"), false, "no lane ran");
  assert.ok(b.lines.some((line) => /pool stopped: the library cannot be reached \(connect ECONNREFUSED 127\.0\.0\.1:5432\).*\(ADR-1455 D2\)/.test(line)), b.lines.join("\n"));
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

test("3.5 · a pool lane's log and error files are named for its start's compact UTC stamp, YYYYMMDDTHHMMSSZ", async (t) => {
  const logs = [];
  const b = await box(t, {
    survey: async () => poolWork(["increment_one"]), rules: async () => "Pool rules.\n",
    now: () => Date.parse("2026-12-17T12:34:56.789Z"),
    runLane: async (options) => { logs.push([options.log, options.err]); return 0; },
    count: async () => 0,
    sleep: async () => { await new Promise((go) => setImmediate(go)); if (logs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); },
  });
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(logs, [[join(b.lanesDir, "pool-increment_one-20261217T123456Z.log"), join(b.lanesDir, "pool-increment_one-20261217T123456Z.err")]]);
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
