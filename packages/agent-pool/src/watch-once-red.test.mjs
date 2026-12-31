import assert from "node:assert/strict";
import { execFile, spawn as spawnChild } from "node:child_process";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { boxDefaults, hand, HOME, lookOnGitHub, main, projectOf, readPull, recordVerdict, RESTART, scanSetup, watchOnce } from "./watch.mjs";
import { at, minutes, SESSION, box, pull, failed, passed, red, handOff, saved, job, ci, flaky, conflictOn, logged } from "./testing/watch-box.mjs";

const verifiedAt = (minute, extra = {}) => ({ ...passed, completedAt: minutes(minute), ...extra });
const ejectedAt = (minute, reason = "failed_checks") => ({ createdAt: minutes(minute), reason });
async function queueBox(t) {
  const b = await box(t);
  const queue = { ...b, enqueued: [], tried: [], refuse: false, shows: pull() };
  b.options.look = async (pr, record) => readPull(queue.shows, { since: record.fixes.at(-1)?.at ?? record.handedAt, now: b.options.now(), graceMs: 10 * 60_000 });
  b.options.enqueue = async (id, head) => {
    queue.tried.push(head);
    if (queue.refuse) throw new Error("not mergeable yet");
    queue.enqueued.push([id, head]);
  };
  queue.look = async (after = 0) => { b.tick(after * 60_000); await watchOnce(b.options); };
  await handOff(b);
  b.calls.length = 0;
  return queue;
}

test("4.21 · the watcher's status says when its look loop runs code other than the checkout's", async (t) => {
  const b = await box(t);
  const procs = { 7: "node /repo/packages/agent-pool/src/watch.mjs run", 8: "node /repo/packages/agent-pool/src/watch.mjs watch" };
  let checkout = "tree-a";
  const status = async (extra = {}) => {
    const outs = [];
    await main(["status"], { ...b.options, out: (line) => outs.push(line), pidFile: join(b.dir, "watch.pid"), loopPidFile: join(b.dir, "watch-loop.pid"),
      argsOf: async (pid) => procs[pid] ?? "", codeVersion: async () => checkout, ...extra });
    return outs.join("\n");
  };
  await writeFile(join(b.dir, "watch.pid"), "7\n");
  await writeFile(join(b.dir, "watch-loop.pid"), "8\n");
  assert.match(await status(), /look loop: running \(pid 8\).*unknown/, "a loop that recorded no version predates the check");

  const looping = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 8, argsOf: async (pid) => procs[pid] ?? "",
    codeVersion: async () => checkout, sleep: async () => { checkout = "tree-b"; } };
  b.looks = {};
  assert.equal(await main(["watch"], looping), RESTART);
  await writeFile(join(b.dir, "watch-loop.pid"), "8\n");
  checkout = "tree-a";
  assert.match(await status(), /look loop: running \(pid 8\) on the checkout's code \(tree-a\)/);
  checkout = "tree-b";
  assert.match(await status(), /look loop: running \(pid 8\) on stale code: tree-a, while the checkout has tree-b/);
  delete procs[8];
  assert.match(await status(), /look loop: not running/);
});

test("4.17 · a watch loop on a folder other than the box's own reads no releases, so it starts no release fix session", async (t) => {
  const b = await box(t);
  const home = await mkdtemp(join(tmpdir(), "lane-watch-box-"));
  t.after(() => removeTemp(home));
  await mkdir(join(home, ".storytree"), { recursive: true });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/lanes" }));
  await mkdir(join(home, "lanes"), { recursive: true });
  await writeFile(join(home, "lanes", "run-lane.sh"), "");
  let version = "tree-a";
  assert.equal(await main(["watch"], { ...b.options, home, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version, sleep: async () => { version = "tree-b"; } }), RESTART);
  assert.doesNotMatch(b.lines.join("\n"), /release/);
});

test("4.25 · each red the watcher handles writes one pr-red line as its fix session starts, with its conflict and failed checks, in the hand-off's own project", async (t) => {
  const b = await box(t);
  const where = [];
  b.options.storytree = async (args, project) => { b.calls.push(args); where.push(project); return ""; };
  const arm = { folder: "/arms/a", home: "/arms/a/.home" };
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: SESSION, project: arm, startWatcher: async () => {} });
  await handOff(b, 42, "increment_two");
  b.looks[41] = red;
  b.looks[42] = readPull(pull({ checks: [passed], mergeable: "CONFLICTING" }), { since: minutes(-60), now: at, graceMs: 0 });
  await watchOnce(b.options);
  await watchOnce(b.options);
  const reds = b.calls.map((args, i) => [args, where[i]]).filter(([[family, verb]]) => family === "workspace" && verb === "red");
  assert.deepEqual(reds, [
    [["workspace", "red", "41", "--increment", "increment_one", "--check", "verify on Windows", "--fix", "fix-41-1"], arm],
    [["workspace", "red", "42", "--increment", "increment_two", "--conflict", "--fix", "fix-42-1"], undefined],
  ], "one line per fix session started, none while it runs");
  assert.equal(b.fixes.length, 2);

  const top = await mkdtemp(join(tmpdir(), "lane-watch-project-"));
  t.after(() => removeTemp(top));
  for (const [folder, name, marker] of [["repo", "storytree", ".storytree.json"], ["arm", "arm-a", ".storytree/project.json"], ["both", "arm-b", ".storytree/project.json"]]) {
    await mkdir(join(top, folder, "deep"), { recursive: true });
    await mkdir(join(top, folder, ".storytree"), { recursive: true });
    await writeFile(join(top, folder, marker), JSON.stringify({ project: name }));
  }
  await writeFile(join(top, "both", ".storytree.json"), JSON.stringify({ project: "storytree" }));
  assert.deepEqual(await projectOf({ cwd: join(top, "arm", "deep"), repo: join(top, "repo"), home: "/h" }), { folder: join(top, "arm"), home: "/h" }, "a .storytree/project.json marker names the arm");
  assert.deepEqual(await projectOf({ cwd: join(top, "both", "deep"), repo: join(top, "repo"), home: "/h" }), { folder: join(top, "both"), home: "/h" }, "the new marker wins over a root .storytree.json beside it");
  assert.equal(await projectOf({ cwd: join(top, "repo", "deep"), repo: join(top, "repo"), home: "/h" }), undefined, "the watcher's own project needs no routing");
});

test("4.66 · the watcher keys each red it starts a fix session for, fix-<pr>-<n>, and hands that key to the fix session's runner; a review session's red and runner carry none", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  await recordVerdict({ dir: b.dir, pr: 41, kind: "fix", summary: "the cache test reads a stale key" });
  await watchOnce(b.options);
  const reds = b.calls.filter(([family, verb]) => family === "workspace" && verb === "red");
  const keyOf = (args) => (args.includes("--fix") ? args[args.indexOf("--fix") + 1] : undefined);
  assert.deepEqual(reds.map(keyOf), ["fix-41-1", "fix-41-2", undefined, "fix-41-4"], "fix, fix, review, fix: n counts every session, the review's none");
  assert.deepEqual(b.fixes.map((fix) => `fix-${fix.pr}-${fix.n}`), ["fix-41-1", "fix-41-2", "fix-41-4"], "the key is the file base startFix gets");
  assert.equal(b.reviews.length, 1);

  const dir = await mkdtemp(join(tmpdir(), "lane-watch-fixkey-"));
  t.after(() => removeTemp(dir));
  await mkdir(join(dir, "watch"));
  const started = [];
  const box2 = boxDefaults({ home: dir, env: { LANES_DIR: dir }, spawn: (command, args) => { started.push(args); return { pid: 4242, unref() {} }; } });
  await box2.startFix({ pr: 7, increment: "increment_one", n: 2, brief: "fix it" });
  await box2.startReview({ pr: 7, increment: "increment_one", n: 3, brief: "review it" });
  const runner = join(dirname(fileURLToPath(import.meta.url)), "runner.mjs");
  const [fixArgs, reviewArgs] = started.map((args) => args.slice(args.indexOf(runner) + 1).slice(0, 4));
  assert.deepEqual(fixArgs, ["run", "--fix", "7:increment_one:fix-7-2", join(dir, "watch", "fix-7-2-brief.md")], "the runner is handed the pull request, the increment and the key, before the brief file");
  assert.equal(reviewArgs[1], join(dir, "watch", "review-7-3-brief.md"), "a review session's runner is handed no fix key");
  assert.ok(!reviewArgs.includes("--fix"));
});

test("4.28 · every start of the watcher writes the one log its status names, the lanes folder's watch.runner.log", async (t) => {
  const b = await box(t);
  const lanes = await mkdtemp(join(tmpdir(), "lane-log-"));
  t.after(() => removeTemp(lanes));
  const started = [], outs = [];
  const options = { ...b.options, env: { ...process.env, LANES_DIR: lanes }, out: (line) => outs.push(line), pidFile: join(b.dir, "watch.pid"),
    loopPidFile: join(b.dir, "watch-loop.pid"), argsOf: async () => "", startWatcher: async (log) => { started.push(log); return 1; } };
  await main(["hand", "44", "increment_one", "--session", SESSION], options);
  await main(["status"], options);
  const log = join(lanes, "watch.runner.log");
  assert.deepEqual(started, [log], "a hand-over that starts the watcher sends its output to the log");
  assert.ok(outs.includes(`log: ${log}`), outs.join("\n"));
});

test("4.29 · a pull request red only on the runner is rerun with no fix session; a refused rerun falls to one on its second look", async (t) => {
  const b = await box(t);
  const reruns = [];
  let refuse = false;
  b.options.rerun = async (run) => { if (refuse) throw new Error("run 5 cannot be rerun"); reruns.push(run.id); };
  await handOff(b);
  const runner = { runs: [{ id: 5, attempt: 1, repo: "storytree-ai/storytree" }], why: "verify on macOS: no runner took it" };
  b.looks[41] = { ...red, why: "verify on macOS failed", runner };
  await watchOnce(b.options);
  assert.deepEqual(reruns, [5]);
  assert.equal(b.fixes.length, 0, "no model session for the runner's red");
  assert.match(b.lines.at(-1), /PR #41 .*runner.*no runner took it.*rerun/);
  b.looks[41] = { ...red, runner: { ...runner, runs: [{ ...runner.runs[0], attempt: 2 }] } };
  await watchOnce(b.options);
  assert.deepEqual(reruns, [5, 5]);
  refuse = true;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0, "a refused rerun is looked at again first: rerun-unrun.yml may have rerun it");
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "refused twice on one attempt: a fix session");
  b.looks[41] = red;
  b.live.clear();
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "a code red starts a fix session as before");
  assert.deepEqual(reruns, [5, 5]);
});

test("4.27 · each runner-only rerun the watcher starts on a handed-over pull request is recorded as a ci-rerun line naming the repository, the run and the attempt it starts; a refused one is not", async (t) => {
  const b = await box(t);
  let refuse = false;
  b.options.rerun = async () => { if (refuse) throw new Error("HTTP 403"); };
  await handOff(b);
  const runs = [{ id: 5, attempt: 1, repo: "storytree-ai/storytree" }, { id: 6, attempt: 2, repo: "storytree-ai/storytree" }];
  b.looks[41] = { ...red, runner: { runs, why: "verify on macOS: no runner took it" } };
  b.calls.length = 0;
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter((args) => args[1] === "rerun"), [
    ["workspace", "rerun", "5", "--repo", "storytree-ai/storytree", "--attempt", "2", "--what", "pr"],
    ["workspace", "rerun", "6", "--repo", "storytree-ai/storytree", "--attempt", "3", "--what", "pr"],
  ]);
  b.calls.length = 0;
  refuse = true;
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter((args) => args[1] === "rerun"), [], "a rerun GitHub refused started nothing to record");
});

test("4.31 · the watcher enqueues a stranded pull request at its head once, and after three refused tries on a head tries it once an hour, logging no further refusal, until the enqueue is taken", async (t) => {
  const b = await box(t);
  const enqueued = [], tried = [];
  let refuse = false;
  b.options.enqueue = async (id, head) => { tried.push(head); if (refuse) throw new Error("not mergeable yet"); enqueued.push([id, head]); };
  const look = async (after = 0) => { b.tick(after * 60_000); await watchOnce(b.options); };
  const triesOn = (head) => tried.filter((one) => one === head).length;
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1" };
  await look();
  assert.deepEqual(enqueued, [], "a pull request that is not stranded is not enqueued");
  b.looks[41] = { state: "pending", head: "h1", stranded: "PR_41" };
  await look();
  await look();
  assert.deepEqual(enqueued, [["PR_41", "h1"]], "enqueued once at its head");
  assert.match(b.lines.at(-1), /PR #41 .*merge queue/);
  assert.equal(b.fixes.length, 0);
  refuse = true;
  b.looks[41] = { state: "pending", head: "h2", stranded: "PR_41" };
  for (let i = 0; i < 3; i++) await look();
  assert.equal(triesOn("h2"), 3, "the first three tries run at each look");
  const refusals = b.lines.filter((line) => /refused/.test(line));
  assert.equal(b.lines.filter((line) => /refused/.test(line)).length, 3, "each of the three refusals is logged");
  for (const line of refusals.slice(0, 2)) assert.match(line, /; trying again next time$/);
  assert.match(refusals[2], /trying once an hour from now$/);
  const logged = b.lines.length;
  await look();
  assert.equal(triesOn("h2"), 3, "a fourth look at that same time adds none");
  await look(59);
  assert.equal(triesOn("h2"), 3, "no try inside the hour after the third refusal");
  await look(2);
  await look();
  assert.equal(triesOn("h2"), 4, "one try once an hour has passed");
  await look(59);
  assert.equal(triesOn("h2"), 4, "the hour runs from the last refusal");
  await look(2);
  assert.equal(triesOn("h2"), 5, "and again an hour after that");
  assert.equal(b.lines.length, logged, "a slow refusal adds no log line");
  refuse = false;
  await look(61);
  assert.deepEqual(enqueued, [["PR_41", "h1"], ["PR_41", "h2"]], "an enqueue then accepted");
  assert.match(b.lines.at(-1), /PR #41 .*enqueued at h2/);
  await look();
  await look(61);
  assert.equal(triesOn("h2"), 6, "an accepted enqueue is not repeated");
  refuse = true;
  b.looks[41] = { state: "pending", head: "h2b", stranded: "PR_41" };
  for (let i = 0; i < 3; i++) await look();
  refuse = false;
  b.looks[41] = { state: "pending", head: "h3", stranded: "PR_41" };
  await look();
  assert.deepEqual(enqueued.at(-1), ["PR_41", "h3"], "a new head is enqueued afresh");
});

test("4.31 · a head a hand-off record already marks refused, with no time of the last refusal, is tried at the next look and then once an hour", async (t) => {
  const b = await box(t);
  const enqueued = [], tried = [];
  let refuse = true;
  b.options.enqueue = async (id, head) => { tried.push(head); if (refuse) throw new Error("not mergeable yet"); enqueued.push([id, head]); };
  await handOff(b);
  await writeFile(join(b.dir, "41.json"), JSON.stringify({ ...await saved(b), enqueueRefused: { head: "h1", tries: 3 }, enqueued: { head: "h1", refused: true } }));
  b.looks[41] = { state: "pending", head: "h1", stranded: "PR_41" };
  const logged = b.lines.length;
  await watchOnce(b.options);
  assert.deepEqual(tried, ["h1"], "tried at the next look");
  await watchOnce(b.options);
  assert.deepEqual(tried, ["h1"], "not again inside the hour");
  assert.equal(b.lines.length, logged, "its refusal adds no log line");
  refuse = false;
  b.tick(61 * 60_000);
  await watchOnce(b.options);
  assert.deepEqual(enqueued, [["PR_41", "h1"]], "enqueued once an hour has passed");
});

test("4.34 · a red whose failing tests all lie outside the pull request's reach is refreshed from main, or rerun when main has nothing new, and counts nothing against its fix limit", async (t) => {
  const b = await box(t);
  const refreshed = [], reruns = [];
  let behind = true;
  b.options.refresh = async (pr, head) => { if (!behind) throw new Error("the branch is up to date with main"); refreshed.push([pr, head]); };
  b.options.rerun = async (one) => { reruns.push(one.id); };
  await handOff(b);
  b.looks[41] = flaky();
  await watchOnce(b.options);
  assert.deepEqual(refreshed, [[41, "h1"]]);
  assert.equal(b.fixes.length, 0, "no model session for a flake");
  assert.match(b.lines.at(-1), /PR #41 .*outside.*4\.17 · a browser draws.*not counted/);
  await watchOnce(b.options);
  assert.deepEqual(refreshed, [[41, "h1"]], "a look before the refresh's run has started does nothing again");
  behind = false;
  b.looks[41] = flaky({ head: "h2", tests: ["3.19 · a session times out"], units: ["packages/session-management"], run: 6 });
  await watchOnce(b.options);
  assert.deepEqual(reruns, [6], "main had nothing new, so its failed run is rerun");
  assert.ok(b.calls.some((args) => args[1] === "rerun" && args[2] === "6"), "the rerun is recorded as a ci-rerun line");
  b.looks[41] = { ...red, head: "h3" };
  for (let round = 0; round < 3; round++) { await watchOnce(b.options); b.live.clear(); }
  assert.equal(b.fixes.length, 2);
  assert.match(b.fixes[0].brief, /Fix session 1 of 2/, "the flakes before it counted nothing");
  assert.equal(b.reviews.length, 1, "a counted red past the limit is reviewed");
});

test("4.35 · a test that fails again on the same pull request counts, wherever it lies", async (t) => {
  const b = await box(t);
  b.options.refresh = async () => {};
  await handOff(b);
  b.looks[41] = flaky();
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0);
  b.looks[41] = flaky({ head: "h2", run: 7 });
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "the same test failed again: not random");
  assert.match(b.fixes[0].brief, /Fix session 1 of 2/);
  b.live.clear();
  b.looks[41] = flaky({ head: "h3", run: 8, tests: ["9.1 · another"], outside: false });
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "a red in reach counts as before");
});

test("4.75 · after a flake retry, a failed check with no readable failing tests on that head still waits, and a conflict with main starts its fix session, the retry uncounted", async (t) => {
  const b = await box(t);
  b.options.refresh = async () => {};
  await handOff(b);
  b.looks[41] = flaky();
  await watchOnce(b.options);
  assert.equal((await saved(b)).fixes.at(-1).flake, true, "the head's red was retried as a flake");
  b.tick(10 * 60_000);
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0, "an unread red on the retried head waits for the retried run");
  b.looks[41] = conflictOn("h1");
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "a conflict on the retried head starts its fix session");
  assert.match(b.fixes[0].brief, /Fix session 1 of 3: [^]*it conflicts with main/);
});

test("4.75 · after a flake retry, a merge-queue removal dated before the retry still waits, and one dated after it on that head starts its fix session, the retry uncounted", async (t) => {
  const b = await box(t);
  b.options.refresh = async () => {};
  await handOff(b);
  b.tick(30 * 60_000);
  b.looks[41] = flaky();
  await watchOnce(b.options);
  const retried = (await saved(b)).fixes.at(-1);
  assert.deepEqual([retried.flake, retried.head, retried.at], [true, "h1", minutes(30)]);
  b.tick(40 * 60_000);
  const removedOn = (minute) => readPull(pull({ checks: [passed], removed: [{ createdAt: minutes(minute), reason: "failed_checks" }] }), { since: minutes(0), now: at + 70 * 60_000, graceMs: 10 * 60_000 });
  b.looks[41] = removedOn(20);
  assert.equal(b.looks[41].state, "red");
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0, "a removal from before the retry is the red the retry was made for");
  b.looks[41] = removedOn(50);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "a removal after the retry is a fresh queue red");
  assert.match(b.fixes[0].brief, /Fix session 1 of 2: [^]*the merge queue removed it \(failed_checks\)/);
});

const securityCheck = (name, run, completedAt) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion: "FAILURE", completedAt,
  detailsUrl: `https://github.com/storytree-ai/storytree/actions/runs/${run}/job/${run}0` });
const redChecks = (...checks) => readPull(pull({ checks: [passed, ...checks] }), { since: minutes(-60), now: at, graceMs: 10 * 60_000 });

test("4.78 · after a flake retry that merged main, a security check that finished no later than the retry waits on that head, and one that finished after it starts the security fix session, the retry uncounted", async (t) => {
  const b = await box(t);
  b.options.refresh = async () => {};
  await handOff(b);
  b.tick(30 * 60_000);
  b.looks[41] = flaky();
  await watchOnce(b.options);
  const retried = (await saved(b)).fixes.at(-1);
  assert.deepEqual([retried.flake, retried.head, retried.at], [true, "h1", minutes(30)]);
  b.tick(40 * 60_000);
  for (const finished of [minutes(20), "2026-10-10T12:30:00Z"]) {
    b.looks[41] = redChecks(securityCheck("CodeQL", 7, finished));
    await watchOnce(b.options);
    assert.equal(b.fixes.length, 0, `a check that finished ${finished}, no later than the merge of main, is covered by it, whatever its run`);
  }
  b.looks[41] = redChecks(securityCheck("CodeQL", 7, minutes(50)), securityCheck("secret-check", 8, minutes(20)));
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "the last of its security checks finished after the retry, so the retry does not cover the red");
  assert.match(b.fixes[0].brief, /Fix session 1 of 2: [^]*CodeQL, secret-check failed[^]*code-scanning\/alerts/);
  assert.equal((await saved(b)).fixes.at(-1).security, true);
});

test("4.78 · after a flake retry that reran failed runs, a security check that finished before it waits only when its own run was rerun: one of another run or naming no run, or one that finished after it, starts the security fix session", async (t) => {
  const retriedByRerun = async () => {
    const b = await box(t);
    const reruns = [];
    b.options.refresh = async () => { throw new Error("the branch is up to date with main"); };
    b.options.rerun = async (one) => { reruns.push(one.id); };
    await handOff(b);
    b.looks[41] = flaky();
    await watchOnce(b.options);
    assert.deepEqual(reruns, [5], "the retry reran run 5");
    b.tick(10 * 60_000);
    return b;
  };
  const own = await retriedByRerun();
  own.looks[41] = redChecks(securityCheck("CodeQL", 5, minutes(-5)));
  await watchOnce(own.options);
  assert.equal(own.fixes.length, 0, "the rerun replaces that check, so the red is the one the retry was made for");
  const uncovered = {
    "the rerun run's check finished again after the retry": [securityCheck("CodeQL", 5, minutes(5))],
    "a check of a run the retry did not rerun": [securityCheck("CodeQL", 7, minutes(-5))],
    "one of two checks is of a run the retry did not rerun": [securityCheck("CodeQL", 5, minutes(-5)), securityCheck("secret-check", 7, minutes(-6))],
    "a check that names no Actions run": [{ ...securityCheck("CodeQL", 5, minutes(-5)), detailsUrl: "https://github.com/storytree-ai/storytree/runs/5" }],
  };
  for (const [why, checks] of Object.entries(uncovered)) {
    const b = await retriedByRerun();
    b.looks[41] = redChecks(...checks);
    await watchOnce(b.options);
    assert.equal(b.fixes.length, 1, `${why}: the retry does not cover it`);
    assert.match(b.fixes[0].brief, /Fix session 1 of 2: [^]*code-scanning\/alerts/, why);
  }
});

test("4.78 · after a flake retry, a scan that analysed nothing on that head is rerun with no session while it has reruns left, and once they are spent starts an ordinary fix session, the retry uncounted", async (t) => {
  const b = await box(t);
  const reruns = [];
  b.options.refresh = async () => {};
  b.options.rerun = async (one) => { reruns.push(one.id); };
  await handOff(b);
  b.looks[41] = flaky();
  await watchOnce(b.options);
  b.tick(10 * 60_000);
  const scan = redChecks(securityCheck("Analyze (c-cpp)", 7, minutes(5)));
  const job = { name: "Analyze (c-cpp)", conclusion: "failure", steps: 4, failed: "Initialize CodeQL" };
  const runs = (attempt) => [{ id: 7, attempt, status: "completed", repo: "storytree-ai/storytree", jobs: [job] }];
  b.looks[41] = scanSetup(scan, runs(1), 0);
  await watchOnce(b.options);
  assert.deepEqual(reruns, [7], "the scan is rerun");
  assert.equal(b.fixes.length, 0, "with no model session");
  b.looks[41] = scanSetup(scan, runs(3), 0);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "its reruns are spent, and it finished after the retry");
  assert.match(b.fixes[0].brief, /Fix session 1 of 2: [^]*failed before analysing[^]*an infrastructure red/);
  assert.doesNotMatch(b.fixes[0].brief, /code-scanning\/alerts/, "not the security brief");
});

test("4.36 · a pull request whose session cap is spent on flakes goes to the owner naming its flaky tests, each parked on or added to the one investigation of that test and none filed as friction, never back on its arc", async (t) => {
  const b = await box(t);
  b.options.cap = 3;
  b.options.refresh = async () => {};
  const storytree = b.options.storytree;
  b.options.storytree = async (args, at) => {
    await storytree(args, at);
    if (args[0] !== "health" || args[1] !== "investigate") return "";
    const test = args[args.indexOf("--test") + 1];
    return test === "1.2 · flaky" ? `"${test}" is not to be investigated: its arc was retired.` : `"${test}" is investigated by increment_${"f".repeat(12)}.`;
  };
  await handOff(b);
  const rounds = [
    { tests: ["1.0 · flaky"], units: ["packages/forest-world"] },
    { tests: ["1.1 · flaky", "1.2 · flaky"], units: ["packages/forest-world", "packages/library"], where: { "1.1 · flaky": "packages/library", "1.2 · flaky": "packages/forest-world" } },
    { tests: [], units: ["packages/session-management"] },
  ];
  for (const [round, { where, ...read }] of rounds.entries()) {
    const look = { ...flaky({ head: `h${round}`, run: round, ...read }), branch: "claude/increment-one" };
    if (where) look.failures.where = where;
    b.looks[41] = look;
    await watchOnce(b.options);
  }
  assert.equal(b.fixes.length, 0);
  b.looks[41] = { ...flaky({ head: "h9", run: 9, tests: ["1.9 · flaky"] }), branch: "claude/increment-one" };
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, , verb, id]) => verb === "edit" && id === "increment_one"), "not given back to its arc, where the pool would start it over");
  assert.ok(!b.calls.some(([noun]) => noun === "friction"), "no flaky test is filed as friction (ADR-1352)");
  const investigated = b.calls.filter(([noun, verb]) => noun === "health" && verb === "investigate");
  const flag = (call, name) => (call.includes(name) ? call[call.indexOf(name) + 1] : undefined);
  assert.deepEqual(investigated.map((call) => [flag(call, "--test"), flag(call, "--unit")]),
    [["1.0 · flaky", "packages/forest-world"], ["1.1 · flaky", "packages/library"], ["1.2 · flaky", "packages/forest-world"], ["packages/session-management", "packages/session-management"]],
    "each flaky test under the unit its run named it in, a job's one failing unit when no heading says; a unit that named no test as itself");
  for (const call of investigated) {
    assert.equal(flag(call, "--increment"), "increment_one", "it names the increment it is on, so the write knows its library (ADR-1348 D3)");
    assert.match(flag(call, "--evidence"), /PR #41/);
  }
  const wait = b.calls.find(([, , verb, , , waitFor]) => verb === "wait" && waitFor === "owner");
  assert.ok(wait, "an owner wait");
  assert.match(wait[7], /No review ran/);
  assert.ok(wait[7].includes(`1.1 · flaky (investigated by increment_${"f".repeat(12)})`), "the owner still hears of each flaky test, and where it is investigated");
  assert.ok(wait[7].includes("1.2 · flaky;") || wait[7].includes("1.2 · flaky."), "one whose investigation arc was retired is still named, with no investigation");
  assert.doesNotMatch(wait[7], /1\.2 · flaky \(investigated/);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
  assert.match(b.lines.at(-1), /PR #41.*waits on the owner/);
});

test("4.38 · a fix session on a branch behind main is told how many commits it lacks and their subjects; a branch up to date, or one the watcher cannot read, is told nothing and still fixed", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  const subjects = Array.from({ length: 14 }, (_, i) => `main commit ${i + 1}`);
  const asked = [];
  b.options.behind = async (head) => { asked.push(head); return { count: 14, subjects }; };
  await watchOnce(b.options);
  assert.deepEqual(asked, ["h1"], "read at the head it judged red");
  const [fix] = b.fixes;
  assert.match(fix.brief, /14 commits behind main/);
  assert.match(fix.brief, /main commit 14/);
  assert.doesNotMatch(fix.brief, /main commit 4\b/, "the subjects are capped at the newest ten");
  assert.match(fix.brief, /and 4 more/);

  b.live.clear();
  b.looks[41] = { ...red, head: "h2" };
  b.options.behind = async () => ({ count: 0, subjects: [] });
  await watchOnce(b.options);
  assert.doesNotMatch(b.fixes[1].brief, /behind main/, "up to date: nothing said");

  b.live.clear();
  b.looks[41] = { ...red, head: "h3" };
  b.options.behind = async () => { throw new Error("gh: not found"); };
  b.options.limit = 5;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 3, "a reading that fails never stops the fix session");
  assert.doesNotMatch(b.fixes[2].brief, /commits behind main/);
});

test("4.41 · a code-scanning red starts a fix session that reads its alerts signed in, with no log or alert text in its brief or the watcher's log, and leaves the owner a retro of a friction report, an Oxlint rule of storytree's local lint plugin queued on storytree's linter arc with its capability prediction and no landed wait, and an FYI naming the pull request with its repository, with no question", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.calls.length = 0;
  b.looks[41] = { state: "red", head: "h1", why: "CodeQL failed", logs: [], checks: ["CodeQL"], security: ["CodeQL"] };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
  assert.ok(!b.calls.some((args) => args[0] === "question"), "the watcher raises no question itself");
  const { brief } = b.fixes[0];
  assert.match(brief, /code-scanning\/alerts\?ref=refs\/pull\/41\/merge/);
  assert.match(brief, /no alert text/);
  assert.match(brief, /friction new/);
  assert.match(brief, /fyi new/, "the retro is an FYI to the owner");
  assert.match(brief, /\bqueue\w*\b[^]{0,200}arc_7605fd815da9/, "the local check for the pattern is queued on the linter arc");
  assert.match(brief, /\brule\s+in\s+storytree's\s+local\s+lint\s+plugin\b/, "the queued check is a rule in storytree's local lint plugin");
  assert.match(brief, /\brun\s+by\s+Oxlint\b/, "the queued check's rule is run by Oxlint");
  const queueOf = (text) => text.match(/`[^`]*\barc increment new\b[^`]*`/)?.[0] ?? "";
  assert.match(queueOf(brief), /\s--capabilities\s/, "the queue command carries the check's capability prediction");
  assert.doesNotMatch(brief, /increment_131b79872a3f/, "no wait on an increment that has landed");
  assert.doesNotMatch(brief, /open question|holding nothing/, "the retro raises no question");
  assert.doesNotMatch(brief, /--log-failed|check:secrets/);
  assert.doesNotMatch([brief, ...b.lines].join("\n"), /https?:\/\/ci/);
  assert.equal((await saved(b)).fixes[0].security, true);
  b.live.clear();
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2, "a security session that gave no verdict is followed by the next fix session while red");

  const theirs = await box(t);
  await handOff(theirs);
  await writeFile(join(theirs.dir, "41.json"), JSON.stringify({ ...(await saved(theirs)), project: { folder: "/srv/site", name: "website", repo: "storytree-ai/storytree-website" } }));
  theirs.looks[41] = b.looks[41];
  await watchOnce(theirs.options);
  assert.match(theirs.fixes[0].brief, /repos\/storytree-ai\/storytree-website\/code-scanning\/alerts/);
  assert.match(queueOf(theirs.fixes[0].brief), /\s--project storytree\s/, "another project's fix session queues the check in storytree's own library");
  const fyiAbout = (text) => text.match(/fyi new[^`]*?--about "([^"]*)"/)?.[1];
  assert.deepEqual([fyiAbout(brief), fyiAbout(theirs.fixes[0].brief)], ["storytree-ai/storytree#41", "storytree-ai/storytree-website#41"], "each FYI command names its pull request with its repository: storytree's own, then the other project's");
});

test("4.71 · the security fix brief has the session's alert FYI name the reason broken", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "red", head: "h1", why: "CodeQL failed", logs: [], checks: ["CodeQL"], security: ["CodeQL"] };
  await watchOnce(b.options);
  const command = /`[^`]*\bfyi new\b[^`]*`/.exec(b.fixes[0].brief)?.[0];
  assert.ok(command, b.fixes[0].brief);
  assert.match(command, / --reason broken\b/);
});

test("4.41 · a secret-check red's fix session reshapes a plain fixture without the exemptions list, and one that may be a real credential ends as one owner question naming only the pull request and the check", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "red", head: "h1", why: "secret-check failed", logs: [], checks: ["secret-check"], security: ["secret-check"] };
  await watchOnce(b.options);
  const { brief } = b.fixes[0];
  assert.match(brief, /pnpm check:secrets/);
  assert.match(brief, /never by editing \.github\/secret-check-exemptions\.txt/);
  assert.match(brief, /naming only PR #41 and the check secret-check/);
  assert.match(brief, /verdict 41 owner --summary "a secret-check hit may be a real credential" --question <question>/);
  assert.doesNotMatch(brief, /code-scanning\/alerts/);
  await assert.rejects(recordVerdict({ dir: b.dir, pr: 41, kind: "fix", summary: "x" }), /no review session/, "a security fix session gives only the owner's verdict");
  await recordVerdict({ dir: b.dir, pr: 41, kind: "owner", summary: "a secret-check hit may be a real credential", question: "question_key" });
  b.live.clear();
  b.calls.length = 0;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "no other session once it is the owner's");
  assert.deepEqual(b.calls.find(([, , verb]) => verb === "unwait"), ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 waits on the owner's answer to question_key"]);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");

  const closed = await box(t);
  await handOff(closed);
  await writeFile(join(closed.dir, "41.json"), JSON.stringify({ ...(await saved(closed)), closed: true }));
  closed.looks[41] = b.looks[41];
  await watchOnce(closed.options);
  assert.match(closed.fixes[0].brief, /Raise one question on increment_one's arc,\s+naming only PR #41/);
});

test("4.56 · the watcher reruns a code-scanning red that analysed nothing with no fix session, and its spent red starts an ordinary fix session, not a security one", async (t) => {
  const b = await box(t);
  const reruns = [];
  b.options.rerun = async (run) => { reruns.push(run.id); };
  await handOff(b);
  const scan = { state: "red", head: "h1", why: "Analyze (c-cpp) failed", logs: [], checks: ["Analyze (c-cpp)"], security: ["Analyze (c-cpp)"], runs: [7] };
  const job = { name: "Analyze (c-cpp)", conclusion: "failure", steps: 4, failed: "Initialize CodeQL" };
  const runs = (attempt) => [{ id: 7, attempt, status: "completed", repo: "storytree-ai/storytree", jobs: [job] }];
  b.looks[41] = scanSetup(scan, runs(1), 0);
  await watchOnce(b.options);
  assert.deepEqual(reruns, [7]);
  assert.equal(b.fixes.length, 0, "no model session for a scan that analysed nothing");
  b.looks[41] = scanSetup(scan, runs(3), 0);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
  assert.doesNotMatch(b.fixes[0].brief, /code-scanning\/alerts/, "not the security brief");
  assert.equal((await saved(b)).fixes[0].security, undefined);
});

test("4.46 · a saturated box holds new pull request and release fix sessions, said once with its reading; an unread box holds nothing back", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  const saturated = { hold: "pause", windows: ["cpu"], reason: "box saturated: CPU load 30.0 on 16 cores" };
  const releaseFixes = [];
  const readings = [saturated, saturated, new Error("no /proc here")];
  let version = "tree-a", sleeps = 0, reading;
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version,
    pace: async () => { if (reading instanceof Error) throw reading; return reading; },
    readReleases: async () => ({ release: { tag: "v0.3.1", at: minutes(-600) }, reruns: [],
      alarm: { why: "the last two release attempts both ended failed or cancelled", run: { id: 50, url: "https://ci/run/50" } } }),
    tail: async () => "", raise: async () => "question_r", questionOpen: async () => true,
    startReleaseFix: async (fix) => { releaseFixes.push(fix); return { pid: 3000 + releaseFixes.length, log: "/lanes/release-fix.log" }; },
    sleep: async () => { sleeps++; reading = readings[sleeps]; if (sleeps === 2) version = "tree-b"; } };
  reading = readings[0];
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(b.fixes.length, 0, "no pull request fix session on a saturated box");
  assert.equal(releaseFixes.length, 0, "and no release fix session");
  const held = b.lines.filter((line) => line.includes("CPU load 30.0 on 16 cores"));
  assert.equal(held.length, 1, `the hold is said once, with its reading: ${b.lines.join(" | ")}`);
  assert.match(held[0], /holding back fix sessions: box saturated/);

  version = "tree-b"; sleeps = 2; reading = readings[2];
  watching.sleep = async () => { version = "tree-c"; };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(b.fixes.length, 1, "the red pull request's fix session starts");
  assert.equal(releaseFixes.length, 1, "and the release's");
  assert.equal(b.lines.filter((line) => /box readings unread \(no \/proc here\)/.test(line)).length, 1);
});

test("4.57 · the watcher starts every fix, review and release fix session's lane runner under storytree's TypeScript loader, in its project's folder, so the runner's exit recorder loads session-management", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-runner-"));
  t.after(() => removeTemp(dir));
  await mkdir(join(dir, "watch"));
  const started = [];
  const spawn = (command, args, options) => { started.push({ command, args, cwd: options.cwd }); return { pid: 4242, unref() {} }; };
  const box = boxDefaults({ home: dir, env: { LANES_DIR: dir }, spawn });
  await box.startFix({ pr: 7, n: 1, brief: "fix it", project: { folder: "/srv/shop" } });
  await box.startReview({ pr: 7, n: 1, brief: "review it" });
  await box.startReleaseFix({ n: 1, brief: "fix the release" });
  const runner = join(dirname(fileURLToPath(import.meta.url)), "runner.mjs");
  assert.deepEqual(started.map(({ args, cwd }) => [args.indexOf(runner) >= 0, args[args.indexOf(runner) + 1], cwd]),
    [[true, "run", "/srv/shop"], [true, "run", box.repo], [true, "run", box.repo]]);
  const probe = join(dir, "runner-probe.mjs");
  await writeFile(probe, `const { openActivityLog } = await import(${JSON.stringify(import.meta.resolve("@storytree/session-management"))});\nconsole.log(typeof openActivityLog);\n`);
  const { NODE_OPTIONS: _options, ...env } = process.env;
  for (const { command, args } of started) {
    const { stdout } = await promisify(execFile)(command, args.map((arg) => (arg === runner ? probe : arg)), { cwd: dir, env });
    assert.equal(stdout.trim(), "function");
  }
});

test("4.58 · the box finds a session it started by the runner log the start opened since then, and none it never started or one an older hand-off left", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-started-"));
  t.after(() => removeTemp(dir));
  await mkdir(join(dir, "watch"));
  const spawn = () => ({ pid: 4242, unref() {} });
  const box = boxDefaults({ home: dir, env: { LANES_DIR: dir }, spawn });
  const since = new Date(Date.now() - 1000).toISOString();
  await box.startFix({ pr: 7, n: 1, brief: "fix it" });
  await box.startReleaseFix({ n: 1, stamp: 99, brief: "fix the release" });
  assert.deepEqual(await box.startedAs({ name: "fix-7-1", since }), { log: join(dir, "watch", "fix-7-1.log") }, "started, and no longer running");
  assert.deepEqual(await box.startedAs({ name: "release-fix-99-1", since }), { log: join(dir, "watch", "release-fix-99-1.log") });
  assert.equal(await box.startedAs({ name: "fix-7-2", since }), undefined, "never started");
  const running = boxDefaults({ home: dir, env: { LANES_DIR: dir }, spawn: (command, args, options) => {
    const child = spawnChild(process.execPath, ["-e", "setTimeout(() => {}, 60_000)", "--", ...args], { ...options, cwd: dir });
    t.after(() => child.kill());
    return child;
  } });
  await running.startFix({ pr: 9, n: 1, brief: "fix the other" });
  const { pid } = await running.startFix({ pr: 8, n: 1, brief: "fix it" });
  const found = await waitUntil(async () => { const one = await running.startedAs({ name: "fix-8-1", since }); return one?.pid ? one : undefined; },
    10_000, "the running session's runner in the process table");
  assert.deepEqual(found, { pid, log: join(dir, "watch", "fix-8-1.log") });
  assert.equal(await box.startedAs({ name: "fix-7-1", since: new Date(Date.now() + 60_000).toISOString() }), undefined, "an older hand-off's log");
});

test("4.61 · the watcher reads a red pull request's state just before it starts a fix or review session, and starts none once it merged or closed or its state is unread", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  const asked = [];
  let state = "MERGED";
  b.options.stateOf = async (pr) => { asked.push(pr); if (state instanceof Error) throw state; return state; };
  await watchOnce(b.options);
  assert.deepEqual(asked, [41]);
  assert.equal(b.fixes.length, 0, "merged while it was looked at: no fix session");
  assert.ok(!b.calls.some((args) => args[1] === "red"), "and no red recorded for it");
  for (const one of ["CLOSED", new Error("gh: timed out")]) {
    state = one;
    await watchOnce(b.options);
    assert.equal(b.fixes.length, 0, `${one}: no fix session`);
  }
  state = "OPEN";
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "open: its fix session starts");
  assert.match(b.fixes[0].brief, /Before every push, read `gh pr view 41 --json state`: once it is not OPEN/);

  b.live.clear();
  b.looks[41] = { ...red, head: "h2" };
  await watchOnce(b.options);
  b.live.clear();
  b.looks[41] = { ...red, head: "h3" };
  state = "MERGED";
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 2);
  assert.equal(b.reviews.length, 0, "past its fix sessions, a merged one gets no review session either");
  state = "OPEN";
  await watchOnce(b.options);
  assert.equal(b.reviews.length, 1);
});

test("4.64 · a hand-off whose pull request reads have failed for an hour since the first failure gets one owner wait on its open increment naming the pull request, its repository and the error's first line; a closed one gets none, and a later read clears it", async (t) => {
  const web = { folder: "/srv/web", home: "/h", name: "reward-access-website", repo: "storytree-ai/reward-access-website", checks: ["pnpm test"] };
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  await hand({ ...b.options, pr: 7, increment: "increment_web", session: SESSION, branch: "claude/web", project: web, startWatcher: async () => {} });
  await handOff(b, 43, "increment_shut");
  await writeFile(join(b.dir, "43.json"), JSON.stringify({ ...(await saved(b, 43)), closed: true }));
  for (const pr of [41, 7, 43]) b.looks[pr] = { state: "pending", head: "h1" };
  b.calls.length = 0;
  const owner = (verb) => b.calls.filter((args) => args[2] === verb && args[4] === "--for" && args[5] === "owner");
  const lookAfter = async (ms) => { b.tick(ms); await watchOnce(b.options); };

  await lookAfter(2 * 60 * 60_000);
  assert.deepEqual(owner("unwait"), [], "a read with no owner wait of its own standing clears none");

  let reading = false;
  b.options.look = async (pr) => { if (!reading) throw new Error("HTTP 502: Bad Gateway\nretry later"); return b.looks[pr]; };
  await lookAfter(0);
  await lookAfter(30 * 60_000);
  await lookAfter(29 * 60_000);
  assert.deepEqual(owner("wait"), [], "59 minutes of failed reads, though handed over hours ago, set no owner wait");

  const said = (from, pr, increment, pattern) => b.lines.slice(from).filter((line) => line.includes(`PR #${pr}`) && line.includes(increment) && pattern.test(line));
  const waiting = /^(?!.*no longer).*waits on the owner/;
  let from = b.lines.length;
  await lookAfter(60_000);
  assert.equal(said(from, 41, "increment_one", waiting).length, 1, b.lines.slice(from).join("\n"));
  assert.equal(said(from, 7, "increment_web", waiting).length, 1, b.lines.slice(from).join("\n"));
  assert.deepEqual(said(from, 43, "increment_shut", /waits on the owner/), []);
  const waits = owner("wait");
  assert.deepEqual(waits.map((args) => args.slice(0, 7)).sort(), [
    ["arc", "increment", "wait", "increment_one", "--for", "owner", "--note"],
    ["arc", "increment", "wait", "increment_web", "--for", "owner", "--note"],
  ], "an hour of failed reads sets one owner wait on each open increment, none on the closed one");
  const note = (increment) => waits.find((args) => args[3] === increment)[7];
  for (const fact of ["PR #41", "storytree-ai/storytree", "HTTP 502: Bad Gateway"]) assert.ok(note("increment_one").includes(fact), `${fact} in: ${note("increment_one")}`);
  for (const fact of ["PR #7", "storytree-ai/reward-access-website", "HTTP 502: Bad Gateway"]) assert.ok(note("increment_web").includes(fact), `${fact} in: ${note("increment_web")}`);

  await lookAfter(10 * 60_000);
  assert.equal(owner("wait").length, 2, "a further failed read sets no second wait");
  assert.deepEqual(owner("unwait"), []);

  reading = true;
  from = b.lines.length;
  await lookAfter(60_000);
  assert.equal(said(from, 41, "increment_one", /no longer waits on the owner/).length, 1, b.lines.slice(from).join("\n"));
  assert.equal(said(from, 7, "increment_web", /no longer waits on the owner/).length, 1, b.lines.slice(from).join("\n"));
  assert.deepEqual(owner("unwait").map((args) => args.slice(0, 6)).sort(), [
    ["arc", "increment", "unwait", "increment_one", "--for", "owner"],
    ["arc", "increment", "unwait", "increment_web", "--for", "owner"],
  ], "a later read clears each wait it set");

  reading = false;
  await lookAfter(60_000);
  assert.equal(owner("wait").length, 2, "a failed read after a good one starts its hour again");
});

test("4.64 · an owner wait or its clearing that storytree refuses on an unreadable hand-off is tried again at the next look, and not after it lands", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  b.calls.length = 0;
  const refuse = new Set();
  b.options.storytree = async (args) => {
    b.calls.push(args);
    if (refuse.delete(args[2])) throw new Error("the library is unreachable");
    return "";
  };
  const owner = (verb) => b.calls.filter((args) => args[2] === verb && args[3] === "increment_one" && args[4] === "--for" && args[5] === "owner");
  const lookAfter = async (ms) => { b.tick(ms); await watchOnce(b.options); };
  let reading = false;
  b.options.look = async () => { if (!reading) throw new Error("HTTP 502: Bad Gateway"); return { state: "pending", head: "h1" }; };

  await lookAfter(0);
  const saysRefused = (from, verb) => b.lines.slice(from).filter((line) => verb.test(line) && line.includes("refused") && line.includes("the library is unreachable") && /again/.test(line));
  refuse.add("wait");
  let from = b.lines.length;
  await lookAfter(60 * 60_000);
  assert.equal(owner("wait").length, 1, "the wait is tried once the hour is up, and refused");
  assert.equal(saysRefused(from, /\bwait\b/).length, 1, b.lines.slice(from).join("\n"));
  await lookAfter(60_000);
  assert.equal(owner("wait").length, 2, "the refused wait is tried again at the next look");
  await lookAfter(60_000);
  assert.equal(owner("wait").length, 2, "once it lands it is not tried again");

  reading = true;
  refuse.add("unwait");
  from = b.lines.length;
  await lookAfter(60_000);
  assert.equal(owner("unwait").length, 1, "the clearing is tried at the first good read, and refused");
  assert.equal(saysRefused(from, /\bunwait\b/).length, 1, b.lines.slice(from).join("\n"));
  await lookAfter(60_000);
  assert.equal(owner("unwait").length, 2, "the refused clearing is tried again at the next good read");
  await lookAfter(60_000);
  assert.equal(owner("unwait").length, 2, "once it lands it is not tried again");
});

const FIX_BRIEF = (dir) => join(dir, "watch", "fix-7-1-brief.md");
const RUNNER_LINE = (dir) => `/usr/bin/node --import tsx /repo/packages/agent-pool/src/runner.mjs run --fix 7:increment_one:fix-7-1 ${FIX_BRIEF(dir)} log err`;
const processList = (dir, platform) => (platform === "win32"
  ? JSON.stringify([{ ProcessId: 4242, ParentProcessId: 1, CommandLine: RUNNER_LINE(dir) }, { ProcessId: 9, ParentProcessId: 1, CommandLine: "vim notes" }])
  : `    9     1 vim notes\n 4242     1 ${RUNNER_LINE(dir)}\n`);

for (const platform of ["linux", "win32"]) {
  test(`4.58 · the box finds a running fix session in the process table it reads through its own exec, on ${platform}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "lane-watch-table-"));
    t.after(() => removeTemp(dir));
    await mkdir(join(dir, "watch"));
    await writeFile(join(dir, "watch", "fix-7-1.runner.log"), "");
    const calls = [];
    const exec = async (...call) => { calls.push(call); return { stdout: processList(dir, platform) }; };
    const door = boxDefaults({ home: dir, env: { LANES_DIR: dir }, platform, exec });
    const found = await door.startedAs({ name: "fix-7-1", since: new Date(Date.now() - 60_000).toISOString() });
    assert.deepEqual(calls.map(([command]) => command), [platform === "win32" ? "powershell.exe" : "ps"], "the table is read once, through exec");
    assert.deepEqual(found, { pid: 4242, log: join(dir, "watch", "fix-7-1.log") });
  });

  test(`4.46 · the watcher's room reads the engines running from the process table through its own exec, on ${platform}, and has none at the cap`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "lane-watch-room-"));
    t.after(() => removeTemp(dir));
    await writeFile(join(dir, "night-max-lanes"), "1\n");
    const lane = platform === "win32"
      ? JSON.stringify([{ ProcessId: 77, ParentProcessId: 1, CommandLine: "/usr/local/bin/claude -p # Pool lane: increment_one" }])
      : "   77     1 /usr/local/bin/claude -p # Pool lane: increment_one\n";
    const empty = platform === "win32" ? "[]" : "";
    const calls = [];
    let table = lane;
    const exec = async (...call) => { calls.push(call); return { stdout: table }; };
    const door = boxDefaults({ home: dir, env: { LANES_DIR: dir }, platform, exec });
    assert.equal(await door.room(), false, "one engine running at a cap of one leaves no room");
    assert.equal(calls.length, 1, "the table was read through exec");
    assert.equal(calls[0][0], platform === "win32" ? "powershell.exe" : "ps");
    table = empty;
    assert.equal(await door.room(), true, "no engine running leaves room");
  });
}

test("4.10 · the watch loop's own lines are stamped with the ISO instant without milliseconds, ending Z", async (t) => {
  const b = await box(t);
  const home = await mkdtemp(join(tmpdir(), "lane-watch-stamp-"));
  t.after(() => removeTemp(home));
  await mkdir(join(home, ".storytree"), { recursive: true });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/lanes" }));
  await mkdir(join(home, "lanes"), { recursive: true });
  await writeFile(join(home, "lanes", "run-lane.sh"), "");
  let version = "tree-a";
  assert.equal(await main(["watch"], { ...b.options, home, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    now: () => Date.parse("2026-12-17T12:34:56.789Z"), codeVersion: async () => version, sleep: async () => { version = "tree-b"; } }), RESTART);
  assert.ok(b.lines.includes("2026-12-17T12:34:56Z dev loop code changed (tree-a → tree-b): restarting"), b.lines.join("\n"));
});

const unwaited = (queue) => queue.calls.filter((args) => args[2] === "unwait");
const removedGreen = (change = {}) => pull({ checks: [verifiedAt(-60)], removed: [ejectedAt(5)], ...change });

test("4.76 · the watcher puts a green pull request the merge queue removed back at its head once, though it had enqueued that head before and no engine slot is free, with no session and its event wait kept", async (t) => {
  const queue = await queueBox(t);
  queue.noRoom();
  queue.shows = pull({ checks: [verifiedAt(-60)] });
  await queue.look();
  assert.deepEqual(queue.enqueued, [["PR_41", "h1"]], "a stranded head is enqueued");
  queue.shows = pull({ checks: [verifiedAt(-60)], removed: [ejectedAt(5)] });
  await queue.look(20);
  assert.deepEqual(queue.enqueued, [["PR_41", "h1"], ["PR_41", "h1"]], "put back after its removal");
  await queue.look(1);
  assert.equal(queue.enqueued.length, 2, "once");
  assert.equal(queue.fixes.length, 0);
  assert.deepEqual(unwaited(queue), [], "the increment still waits for the landing");
});

test("4.76 · for ten minutes after a put-back the watcher waits for GitHub to show it queued, then gives a pull request still out its usual queue red", async (t) => {
  const queue = await queueBox(t);
  queue.shows = removedGreen();
  await queue.look(20);
  await queue.look(9);
  assert.equal(queue.fixes.length, 0, "nine minutes on: still waiting");
  await queue.look(2);
  assert.equal(queue.fixes.length, 1);
  assert.match(queue.fixes[0].brief, /Fix session 1 of 2: [^]*the merge queue removed it \(failed_checks\)/);
  assert.equal(queue.enqueued.length, 1, "not put back a second time");
  assert.equal(unwaited(queue).length, 1);
});

test("4.76 · a second removal on a head already put back starts a fix session, the put-back uncounted, even when verify ran again between them, and a new head is put back afresh", async (t) => {
  for (const verified of [-60, 30]) {
    const queue = await queueBox(t);
    queue.shows = removedGreen();
    await queue.look(20);
    queue.shows = removedGreen({ queued: true });
    await queue.look(10);
    queue.shows = removedGreen({ checks: [verifiedAt(verified)], removed: [ejectedAt(5), ejectedAt(40)] });
    await queue.look(30);
    assert.equal(queue.fixes.length, 1, `verify finished at ${verified}: the second removal gets a fix session`);
    assert.match(queue.fixes[0].brief, /Fix session 1 of 2: /);
    assert.deepEqual(queue.enqueued, [["PR_41", "h1"]], `verify finished at ${verified}: and no second put-back`);
    queue.live.clear();
    queue.shows = removedGreen({ head: "h2", checks: [verifiedAt(70)], removed: [ejectedAt(5), ejectedAt(40), ejectedAt(80)] });
    await queue.look(40);
    assert.deepEqual(queue.enqueued, [["PR_41", "h1"], ["PR_41", "h2"]], "a new head is put back");
    assert.equal(queue.fixes.length, 1);
  }
});

test("4.76 · a pull request whose fix sessions are spent is still put back, and only one still out ten minutes later gets the review", async (t) => {
  const queue = await queueBox(t);
  for (const head of ["h1", "h2"]) {
    queue.shows = pull({ head, checks: [verifiedAt(-60), failed] });
    await queue.look();
    queue.live.clear();
  }
  queue.shows = removedGreen({ head: "h3" });
  await queue.look(20);
  assert.deepEqual(queue.enqueued, [["PR_41", "h3"]]);
  assert.deepEqual([queue.fixes.length, queue.reviews.length], [2, 0], "the put-back starts no session");
  await queue.look(11);
  assert.deepEqual([queue.fixes.length, queue.reviews.length], [2, 1]);
});

test("4.76 · a refused put-back is tried again at the next look, and the third refusal on a head starts the usual handling at that same look, the head not put back again", async (t) => {
  const queue = await queueBox(t);
  queue.refuse = true;
  queue.shows = removedGreen();
  await queue.look(20);
  assert.deepEqual([queue.tried.length, queue.fixes.length], [1, 0], "refusal 1: no session yet");
  await queue.look(1);
  assert.deepEqual([queue.tried.length, queue.fixes.length], [2, 0], "refusal 2: no session yet");
  await queue.look(1);
  assert.deepEqual([queue.tried.length, queue.fixes.length], [3, 1], "the third refusal's own look starts the fix session");
  queue.live.clear();
  queue.shows = removedGreen({ checks: [verifiedAt(25)], removed: [ejectedAt(5), ejectedAt(30)] });
  await queue.look(23);
  assert.deepEqual([queue.tried.length, queue.fixes.length], [3, 2], "its next removal gets a fix session, not another put-back");
});

test("4.76 · each refused put-back is logged, the first two as to be tried again and the third as giving up on the head", async (t) => {
  const queue = await queueBox(t);
  queue.refuse = true;
  queue.shows = removedGreen();
  await queue.look(20);
  await queue.look(1);
  await queue.look(1);
  const said = queue.lines.filter((line) => /put-back was refused/.test(line));
  assert.equal(said.length, 3, queue.lines.join("\n"));
  for (const line of said.slice(0, 2)) assert.match(line, /PR #41 .*\(not mergeable yet\); trying again next time$/);
  assert.match(said[2], /PR #41 .*\(not mergeable yet\), 3 times on this head: giving up on putting it back$/);
});

test("4.76 · refused put-backs are counted on each head afresh", async (t) => {
  const queue = await queueBox(t);
  queue.refuse = true;
  queue.shows = removedGreen();
  await queue.look(20);
  await queue.look(1);
  queue.shows = removedGreen({ head: "h2", checks: [verifiedAt(22)], removed: [ejectedAt(5), ejectedAt(25)] });
  await queue.look(19);
  await queue.look(1);
  assert.deepEqual([queue.tried, queue.fixes.length], [["h1", "h1", "h2", "h2"], 0]);
  await queue.look(1);
  assert.deepEqual([queue.tried.length, queue.fixes.length], [5, 1]);
});

test("4.76 · a put-back accepted after a refusal starts the ten-minute wait, not a session", async (t) => {
  const queue = await queueBox(t);
  queue.refuse = true;
  queue.shows = removedGreen();
  await queue.look(20);
  queue.refuse = false;
  await queue.look(20);
  assert.deepEqual(queue.enqueued, [["PR_41", "h1"]]);
  await queue.look(9);
  assert.deepEqual([queue.tried.length, queue.fixes.length], [2, 0], "the ten minutes run from the accepted put-back");
  await queue.look(2);
  assert.deepEqual([queue.tried.length, queue.fixes.length], [2, 1]);
});

for (const [what, change, said] of [
  ["a failed check", { checks: [verifiedAt(-60), failed] }, /verify on Windows failed/],
  ["a conflict with main", { mergeable: "CONFLICTING" }, /it conflicts with main/],
]) {
  test(`4.76 · ${what} on the head within ten minutes of a put-back gets its fix session at once`, async (t) => {
    const queue = await queueBox(t);
    queue.shows = removedGreen();
    await queue.look(20);
    assert.deepEqual([queue.enqueued, queue.fixes.length], [[["PR_41", "h1"]], 0]);
    queue.shows = removedGreen(change);
    await queue.look(5);
    assert.equal(queue.fixes.length, 1);
    assert.match(queue.fixes[0].brief, said);
  });
}

for (const [what, change] of [
  ["a check still runs", { checks: [verifiedAt(-60), { ...passed, name: "verify on Windows", status: "IN_PROGRESS", conclusion: null }] }],
  ["a commit status is still pending", { checks: [verifiedAt(-60), { __typename: "StatusContext", context: "deploy", state: "PENDING" }] }],
  ["mergeability is not yet known", { mergeable: "UNKNOWN" }],
]) {
  test(`4.76 · a removed pull request is waited on with no session while ${what}, and put back once that has settled`, async (t) => {
    const queue = await queueBox(t);
    queue.shows = removedGreen(change);
    await queue.look(20);
    assert.deepEqual([queue.enqueued, queue.fixes.length, unwaited(queue)], [[], 0, []]);
    queue.shows = removedGreen();
    await queue.look(5);
    assert.deepEqual([queue.enqueued, queue.fixes.length], [[["PR_41", "h1"]], 0]);
  });
}

test("4.76 · a removal made after a flake retry on the same head is put back once before any fix session, neither the retry nor the put-back counted", async (t) => {
  const queue = await queueBox(t);
  queue.options.refresh = async () => {};
  const read = queue.options.look;
  queue.options.look = async () => flaky();
  await queue.look(30);
  assert.equal((await saved(queue)).fixes.at(-1).flake, true, "the head's red was retried as a flake");
  queue.options.look = read;
  queue.shows = pull({ checks: [verifiedAt(45)], removed: [ejectedAt(50)] });
  await queue.look(40);
  assert.deepEqual([queue.enqueued, queue.fixes.length], [[["PR_41", "h1"]], 0]);
  await queue.look(11);
  assert.equal(queue.fixes.length, 1);
  assert.match(queue.fixes[0].brief, /Fix session 1 of 2: /);
});

const removedOn = (minute, reason) => readPull(pull({ checks: [passed], removed: [ejectedAt(minute, reason)] }), { since: minutes(-60), now: at, graceMs: 10 * 60_000 });
const queueRed = (minute, security, checks = security) => ({ at: minutes(minute), commit: `queue${minute}`, parents: ["main", "h1"], checks: [...checks, "verify on Linux"], tests: [],
  ...(security ? { security } : {}) });
async function fixFor(t, look) {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = look;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "one fix session");
  return { brief: b.fixes[0].brief, security: (await saved(b)).fixes[0].security };
}
function assertReproducesScan(brief) {
  const step = /\n- Code scanning \([^]*?(?=\n- |$)/.exec(brief)?.[0];
  assert.ok(step, `no code-scanning step:\n${brief}`);
  assert.match(step, /refus|\b403\b/i, "when GitHub refuses the session the alert");
  assert.match(step, /\bnone\b|\bempty\b|\bno (?:open )?alerts?\b/i, "or lists none on the pull request's ref");
  assert.match(step, /\bcurl\b[^|`]*\s(?:-[A-KM-Za-z]*L|--location\b)/, "the download follows GitHub's redirect");
  assert.match(step, /https:\/\/github\.com\/github\/codeql-action\/releases\/latest\/download\/codeql-bundle-linux64\.tar\.gz[^|`]*\|\s*tar\b/);
  assert.match(step, /\bdatabase\s+create\b/);
  assert.match(step, /--language[= ]+javascript-typescript\b/);
  assert.match(step, /--build-mode[= ]+none\b/);
  assert.match(step, /--source-root[= ]+\S/);
  assert.match(step, /\bdatabase\s+analyze\b/);
  assert.match(step, /javascript-code-scanning\.qls\b/);
  assert.match(step, /--format[= ]+csv\b/);
  assert.match(step, /--output[= ]+["']?(?:\/|~|\$|<)/, "the results are not written to a path inside the folder the session works in");
  assert.match(step, /outside\s+the\s+worktree/);
}
const NO_SCAN = /codeql-bundle|\bdatabase\s+(?:create|analyze)\b|javascript-code-scanning/;

test("4.79 · a pull request the merge queue removed on failed security checks starts a fix session on the security brief, naming them and how to reproduce a code-scanning alert, recorded as a security one, though the session starts a look after the queue red was read", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.noRoom();
  b.looks[41] = { ...removedOn(-20), queueReds: [queueRed(-20, ["CodeQL verdict", "secret-check"])] };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0);
  b.options.room = async () => true;
  b.looks[41] = removedOn(-20);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
  const { brief } = b.fixes[0];
  assert.match(brief, /security check \(CodeQL verdict, secret-check\)/);
  assert.match(brief, /no alert text/);
  assert.match(brief, /code-scanning\/alerts\?ref=refs\/pull\/41\/merge/);
  assert.match(brief, /pnpm check:secrets/);
  assert.doesNotMatch(brief, /--log-failed/, "not the ordinary brief's failing log");
  assertReproducesScan(brief);
  assert.equal((await saved(b)).fixes[0].security, true);
});

test("4.79 · only the failed security checks of the removal the red is for count: an earlier removal's, checks that could not be read and a removal with no security check left get the ordinary brief", async (t) => {
  const mine = await fixFor(t, { ...removedOn(-20), queueReds: [queueRed(-40, ["secret-check"]), queueRed(-20, ["CodeQL"])] });
  assert.match(mine.brief, /security check \(CodeQL\)/);
  assert.doesNotMatch(mine.brief, /check:secrets/, "the earlier removal's secret check is not this red's");
  assert.equal(mine.security, true);

  for (const [what, look] of Object.entries({
    "the security check failed on an earlier removal only": { ...removedOn(-20), queueReds: [queueRed(-40, ["CodeQL"]), queueRed(-20, [], [])] },
    "this removal is one no queue commit is read for": { ...removedOn(-20, "branch_protection_failure"), queueReds: [queueRed(-40, ["CodeQL"])] },
    "this removal's failed checks could not be read": { ...removedOn(-20), queueReds: [{ ...queueRed(-20, undefined, []), checks: [] }] },
    "its only code-scanning check analysed nothing": { ...removedOn(-20), queueReds: [queueRed(-20, [], ["CodeQL analyze (c-cpp)"])] },
  })) {
    const { brief, security } = await fixFor(t, look);
    assert.match(brief, /gh run view <run> --log-failed/, what);
    assert.doesNotMatch(brief, /security check \(|code-scanning\/alerts/, what);
    assert.doesNotMatch(brief, NO_SCAN, what);
    assert.equal(security, undefined, what);
  }
});

test("4.79 · a pull request's own code-scanning red is told how to reproduce the alert too, and a red of the secret check alone, its own or the queue's, is told no scan", async (t) => {
  const own = (check) => ({ state: "red", head: "h1", why: `${check} failed`, logs: [], checks: [check], security: [check] });
  assertReproducesScan((await fixFor(t, own("CodeQL"))).brief);
  for (const look of [own("secret-check"), { ...removedOn(-20), queueReds: [queueRed(-20, ["secret-check"])] }]) {
    const { brief } = await fixFor(t, look);
    assert.match(brief, /pnpm check:secrets/);
    assert.doesNotMatch(brief, NO_SCAN);
  }
});

const QUEUE_TEST = "9.9 · queue-test-marker, a test the queue saw fail";
const QUEUE_LOG = logged("=== packages/agent-pool ===", "src/alert.ts:41 queue-log-marker", `✖ ${QUEUE_TEST} (9ms)`, "  FAIL    packages/agent-pool — 3 s");
const QUEUE_TEXT = /queue-(?:log|test)-marker/;
function queueGh(removals) {
  const api = `repos/${HOME}`;
  const removed = removals.map(({ commit, minute }) => ({ createdAt: minutes(minute), reason: "FAILED_CHECKS", beforeCommit: { oid: commit, parents: { nodes: [{ oid: "main" }, { oid: "h1" }] } } }));
  const routes = {};
  for (const { commit, run, jobs } of removals) {
    if (!jobs) continue;
    routes[`${api}/commits/${commit}/check-runs?per_page=100`] = { check_runs: jobs.map(([name], i) => ({ name, conclusion: "failure", details_url: `https://github.com/${HOME}/actions/runs/${run}/job/${run}${i}` })) };
    routes[`${api}/actions/runs/${run}`] = { id: run, run_attempt: 1, status: "completed", repository: { full_name: HOME } };
    routes[`${api}/actions/runs/${run}/jobs?filter=latest&per_page=100`] = { jobs: jobs.map(([name, step], i) => ({ id: Number(`${run}${i}`), name, conclusion: "failure", runner_name: "linux-1",
      steps: [{ name: "Set up job", conclusion: step === "Set up job" ? "failure" : "success" }, { name: step, conclusion: "failure" }] })) };
  }
  return async (args) => {
    if (args[1] === "graphql") return { stdout: JSON.stringify({ data: { repository: { pullRequest: pull({ checks: [passed], removed }) } } }) };
    if (/\/actions\/jobs\/\d+\/logs$/.test(args[1])) return { stdout: QUEUE_LOG };
    if (!(args[1] in routes)) throw new Error(`no route ${args.join(" ")}`);
    return { stdout: JSON.stringify(routes[args[1]]) };
  };
}

test("4.79 · the watcher's read of a merge-queue removal names its failed security jobs, a code-scanning job that failed at a setup step left out, and the fix session it starts is a security one naming those, or an ordinary one when none is left", async (t) => {
  const unread = { commit: "q790", minute: -50, run: 7900 };
  const setupOnly = { commit: "q791", minute: -40, run: 7901, jobs: [
    ["CodeQL analyze (c-cpp)", "Initialize CodeQL"], ["CodeQL verdict", "CodeQL analysed"], ["Analyze (actions)", "Run actions/checkout@v5"], ["verify on Linux", "test"]] };
  const mixed = { commit: "q792", minute: -30, run: 7902, jobs: [
    ["CodeQL analyze (javascript-typescript)", "Initialize CodeQL"], ["CodeQL analyze (python)", "Set up job"], ["CodeQL verdict", "Judge new alerts"],
    ["Analyze (actions)", "Perform CodeQL Analysis"], ["secret-check", "Run actions/checkout@v5"], ["verify on Linux", "test"]] };
  const read = (gh) => (pr) => lookOnGitHub(pr, { repo: join(tmpdir(), "no-checkout-4-79"), since: minutes(-60), now: () => at, gh });

  const session = async (removals) => {
    const b = await box(t);
    await handOff(b);
    b.options.look = read(queueGh(removals));
    await watchOnce(b.options);
    assert.equal(b.fixes.length, 1);
    const [{ brief }] = b.fixes;
    assert.doesNotMatch(brief, QUEUE_TEXT, "the brief holds no text of the queue's failure");
    assert.doesNotMatch(b.lines.join("\n"), QUEUE_TEXT, "nor do the watcher's log lines");
    return { brief, security: (await saved(b)).fixes[0].security };
  };
  const real = await session([mixed]);
  const named = /security check \((.*?)\)\. /.exec(real.brief)?.[1];
  for (const name of ["Analyze (actions)", "CodeQL verdict", "secret-check"]) assert.ok(named?.includes(name), `${name} is named: ${real.brief}`);
  assert.doesNotMatch(named, /javascript-typescript|python|verify/);
  assert.equal(real.security, true);

  const look = await read(queueGh([unread, setupOnly, mixed]))(41);
  assert.deepEqual(look.queueReds?.map((one) => [one.commit, [...one.security ?? []].sort()]), [
    ["q790", []],
    ["q791", []],
    ["q792", ["Analyze (actions)", "CodeQL verdict", "secret-check"]],
  ]);
  assert.deepEqual(look.queueReds[2].tests, [QUEUE_TEST], "the queue's failing test is read, so there is text to keep out");

  const setup = await session([setupOnly]);
  assert.match(setup.brief, /--log-failed/);
  assert.doesNotMatch(setup.brief, /security check \(|code-scanning\/alerts/);
  assert.equal(setup.security, undefined);
});
