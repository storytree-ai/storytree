import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { attempted, judgeReleases, raisedSince, readWait, RELEASE_LIMIT_MS, RUNNER_ATTEMPTS, runnerFault, runnerReruns, waitHolding, watchReleases } from "./release-watch.mjs";
import { boxDefaults, HOME, main } from "./watch.mjs";

const at = Date.parse("2026-10-13T12:00:00Z");
const minutes = (n) => new Date(at + n * 60_000).toISOString();
const release = { tag: "v0.3.1355", sha: "c0", at: minutes(0) };
const mainRun = ({ id, sha, created, conclusion = "success", attempt = 1, status = "completed", job } = {}) =>
  ({ id, sha, created: minutes(created), updated: minutes(created + 15), status, conclusion, attempt, url: `https://ci/run/${id}`, job });
const attempt = ({ id, created, conclusion = "failure", attempt = 1, status = "completed", job = "package (macOS)" } = {}) =>
  ({ id, created: minutes(created), updated: minutes(created + 20), status, conclusion, attempt, url: `https://ci/run/${id}`, job });
const judge = ({ attempts = [], main = [], now = 30 } = {}) => judgeReleases({ release, attempts, main, now: at + now * 60_000 });

test("4.16 · a stopped release is rerun once, then judged an alarm; a quiet main is nothing", () => {
  assert.equal(attempted([{ name: "source", conclusion: "success", steps: 7 }, { name: "verify", conclusion: "skipped", steps: 0 }]), false);
  assert.equal(attempted([]), false);
  assert.equal(attempted([{ name: "source", conclusion: "success", steps: 7 }, { name: "verify (macos-latest)", conclusion: "failure", steps: 9 }]), true);

  assert.deepEqual(judge({ main: [mainRun({ id: 1, sha: "c0", created: -20 })], now: 600 }), { reruns: [], alarm: null });

  const main = [mainRun({ id: 2, sha: "c1", created: 5 }), mainRun({ id: 1, sha: "c0", created: -20 })];
  const once = judge({ attempts: [attempt({ id: 50, created: 25 })], main, now: 50 });
  assert.deepEqual(once.reruns.map((rerun) => rerun.run.id), [50]);
  assert.equal(once.alarm, null);
  assert.equal(judge({ attempts: [attempt({ id: 50, created: 25, attempt: 2, status: "in_progress", conclusion: null })], main, now: 200 }).alarm, null);

  const twice = judge({ attempts: [attempt({ id: 50, created: 25, attempt: 2 }), attempt({ id: 40, created: 10, attempt: 2, conclusion: "cancelled" })], main, now: 60 });
  assert.deepEqual(twice.reruns, []);
  assert.equal(twice.alarm.run.id, 50);
  assert.equal(twice.alarm.run.job, "package (macOS)");
  assert.match(twice.alarm.why, /two release attempts/);
  const fresh = attempt({ id: 60, created: 55, status: "in_progress", conclusion: null });
  assert.equal(judge({ attempts: [fresh, attempt({ id: 50, created: 25, attempt: 2 }), attempt({ id: 40, created: 10, attempt: 2 })], main, now: 60 }).alarm, null);

  assert.deepEqual(judge({ attempts: [attempt({ id: 30, created: -5 })], main: [mainRun({ id: 1, sha: "c0", created: -20 })] }).reruns, []);

  const quiet = [mainRun({ id: 1, sha: "c0", created: -20 })];
  const partial = (n, conclusion = "failure") => ({ ...attempt({ id: 31, created: -5, attempt: n, conclusion }), sha: "c0" });
  assert.deepEqual(judge({ attempts: [partial(1)], main: quiet }).reruns.map((rerun) => rerun.run.id), [31]);
  const behind = judge({ attempts: [partial(2)], main: quiet, now: 300 });
  assert.equal(behind.alarm.run.id, 31);
  assert.equal(behind.alarm.run.job, "package (macOS)");
  assert.match(behind.alarm.why, /v0\.3\.1355 published without one platform's new build/);
  assert.deepEqual(judge({ attempts: [partial(2, "success")], main: quiet, now: 300 }), { reruns: [], alarm: null });

  const red = (n) => [mainRun({ id: 3, sha: "c2", created: 10, conclusion: "failure", attempt: n, job: "test-unit (macOS)" }), mainRun({ id: 1, sha: "c0", created: -20 })];
  assert.deepEqual(judge({ main: red(1) }).reruns.map((rerun) => [rerun.what, rerun.run.id]), [["main", 3]]);
  const still = judge({ main: red(2) });
  assert.deepEqual(still.reruns, []);
  assert.equal(still.alarm.run.id, 3);
  assert.match(still.alarm.why, /main's CI/);

  const green = [mainRun({ id: 2, sha: "c1", created: 5 }), mainRun({ id: 1, sha: "c0", created: -20 })];
  const limit = RELEASE_LIMIT_MS / 60_000;
  assert.equal(judge({ main: green, now: 5 + 15 + limit - 1 }).alarm, null);
  const late = judge({ main: green, now: 5 + 15 + limit + 1 });
  assert.equal(late.alarm.run.id, 2);
  assert.match(late.alarm.why, /green on main .* in no published release/);
});

test("4.29 · a red only the runner caused (no runner took a job, the browser crashed at launch) is told apart from a code red and rerun, bounded", () => {
  const ran = (name, conclusion = "success") => ({ name, conclusion, steps: 9, runner: "GitHub Actions 7" });
  const unrun = { name: "verify on macOS", conclusion: "cancelled", steps: 0, runner: "" };
  const crashed = ran("verify on macOS", "failure");
  const follower = ran("verify", "failure");
  const crash = "verify on macOS\ttest\t2026-10-20T10:00:00Z browserType.launch: Target page, context or browser has been closed\n"
    + "verify on macOS\ttest\t2026-10-20T10:00:00Z <process did exit: exitCode=null, signal=SIGSEGV>";
  assert.match(runnerFault([ran("verify on Linux"), unrun, follower]), /verify on macOS: no runner took it/);
  assert.match(runnerFault([ran("verify on Linux"), crashed, follower], crash), /verify on macOS: the browser crashed at launch/);
  assert.equal(runnerFault([ran("verify on Linux"), crashed, follower], "verify on macOS\ttest\tAssertionError: 3.55 expected 2"), null);
  assert.equal(runnerFault([ran("verify on Windows", "failure"), unrun, follower], crash), null);
  assert.equal(runnerFault([{ ...unrun, steps: 4, runner: "GitHub Actions 3" }]), null, "a job the time limit cancelled ran");
  assert.equal(runnerFault([crashed], crash.replaceAll("verify on macOS", "verify on Linux")), null);
  assert.equal(runnerFault([ran("verify on Linux")]), null, "nothing red");

  const run = (id, attempt, jobs, log = "") => ({ id, attempt, status: "completed", jobs, log });
  assert.deepEqual(runnerReruns([run(5, 2, [unrun, follower])])?.runs.map((one) => one.id), [5]);
  assert.equal(runnerReruns([run(5, RUNNER_ATTEMPTS, [unrun, follower])]), null);
  assert.equal(runnerReruns([run(5, 1, [unrun]), run(6, 1, [ran("lint", "failure")])]), null);
  assert.equal(runnerReruns([]), null);

  const head = (attempt, fault) => [{ ...mainRun({ id: 3, sha: "c2", created: 10, conclusion: "failure", attempt, job: "verify on macOS" }), fault },
    mainRun({ id: 1, sha: "c0", created: -20 })];
  const again = judge({ main: head(2, "verify on macOS: no runner took it") });
  assert.deepEqual(again.reruns.map((rerun) => [rerun.what, rerun.run.id]), [["main", 3]]);
  assert.match(again.reruns[0].why, /no runner took it/);
  assert.equal(again.alarm, null);
  assert.deepEqual(judge({ main: head(2) }).reruns, []);
  const spent = judge({ main: head(RUNNER_ATTEMPTS, "verify on macOS: no runner took it") });
  assert.deepEqual(spent.reruns, []);
  assert.match(spent.alarm.why, /main's CI/);
});

async function box(t, { judged, release: latest = release } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lane-release-"));
  t.after(() => removeTemp(dir));
  const fixes = [], reruns = [], questions = [], lines = [], live = new Set(), open = new Set(), held = new Set();
  let room = true, outcome = judged;
  const options = {
    dir, limit: 2, now: () => at, say: (line) => lines.push(line), folders: { checkout: "/srv/shop", lanes: "/srv/lanes" },
    readReleases: async () => ({ release: latest, ...outcome }),
    rerun: async (run) => { reruns.push(run.id); },
    tail: async () => "Error: notarisation timed out",
    alive: async (pid) => live.has(pid),
    room: async () => room,
    questionOpen: async (id) => open.has(id),
    waitHolds: async (id) => held.has(id),
    raise: async (brief) => { questions.push(brief); open.add("question_r"); return "question_r"; },
    startFix: async (fix) => { fixes.push(fix); const pid = 2000 + fixes.length; live.add(pid); return { pid, log: `/lanes/release-fix-${fix.n}.log` }; },
    startedAs: async ({ name }) => {
      const i = fixes.findIndex((fix) => name === `release-fix-${fix.stamp}-${fix.n}`);
      return i < 0 ? undefined : { ...(live.has(2001 + i) ? { pid: 2001 + i } : {}), log: `/lanes/release-fix-${fixes[i].n}.log` };
    },
  };
  return { dir, fixes, reruns, questions, lines, live, open, held, options, set: (next) => { outcome = next; }, noRoom: () => { room = false; } };
}

const alarm = { why: "the last two release attempts both ended failed or cancelled", run: { id: 50, url: "https://ci/run/50", job: "package (macOS)" } };

test("4.17 · a release alarm starts one fix session per stop, quiet while it or its pull request or question is open, then asks the owner", async (t) => {
  const b = await box(t, { judged: { reruns: [{ what: "release", run: { id: 50 } }], alarm: null } });
  await watchReleases(b.options);
  assert.deepEqual(b.reruns, [50]);
  assert.equal(b.fixes.length, 0);

  b.set({ reruns: [], alarm });
  b.noRoom();
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 0, "no engine slot, no fix session");
  b.options.room = async () => true;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  assert.match(b.fixes[0].brief, /https:\/\/ci\/run\/50/);
  assert.match(b.fixes[0].brief, /package \(macOS\)/);
  assert.match(b.fixes[0].brief, /notarisation timed out/);
  assert.match(b.fixes[0].brief, /Work from \/srv\/shop and follow/, "it works from this machine's own checkout");
  const name = /session name "(Releases stopped since [^"]+)"/.exec(b.fixes[0].brief)[1];
  assert.ok(name.length <= 40, name);

  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  b.live.clear();
  const state = JSON.parse(await readFile(join(b.dir, "release.json"), "utf8"));
  await writeFile(join(b.dir, "release.json"), JSON.stringify({ ...state, pr: 77 }));
  await writeFile(join(b.dir, "77.json"), JSON.stringify({ pr: 77, increment: "increment_fix" }));
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);

  await rm(join(b.dir, "77.json"));
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  b.live.clear();
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  assert.equal(b.questions.length, 1);
  assert.match(b.questions[0].statement, /https:\/\/ci\/run\/50/);

  b.open.clear();
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 3);
  const next = await box(t, { judged: { reruns: [], alarm: null }, release: { ...release, tag: "v0.3.1356" } });
  await writeFile(join(next.dir, "release.json"), JSON.stringify({ stop: "v0.3.1355", fixes: [{ pid: 1 }], fixing: null }));
  await watchReleases(next.options);
  await assert.rejects(readFile(join(next.dir, "release.json"), "utf8"), { code: "ENOENT" });
});

test("4.17 · an outside stop the fix session parks on an event wait keeps the alarm quiet, with no owner question, while the wait holds; a new release closes it", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm } });
  const told = [];
  b.options.storytree = async (args) => { told.push(args); return ""; };
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  assert.match(b.fixes[0].brief, /--for event --note/, "the brief routes an outside stop to an event wait");
  assert.match(b.fixes[0].brief, /release-fix --wait <increment>/);

  b.live.clear();
  const outs = [];
  assert.equal(await main(["release-fix", "--wait", "increment_outage"], { dir: b.dir, out: (line) => outs.push(line) }), 0, outs.join("\n"));
  assert.equal(JSON.parse(await readFile(join(b.dir, "release.json"), "utf8")).wait, "increment_outage");
  b.held.add("increment_outage");
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  assert.equal(b.questions.length, 0);

  b.held.clear();
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  assert.equal(b.fixes[1].n, 1);
  assert.ok(b.lines.some((line) => /increment_outage's wait no longer holds/.test(line)));

  b.live.clear();
  await main(["release-fix", "--wait", "increment_outage"], { dir: b.dir, out: () => {} });
  b.held.add("increment_outage");
  b.options.readReleases = async () => ({ release: { ...release, tag: "v0.3.1356" }, reruns: [], alarm: null });
  await watchReleases(b.options);
  const close = told.find((args) => args[2] === "close");
  assert.deepEqual(close.slice(0, 6), ["arc", "increment", "close", "increment_outage", "--disposition", "withdrawn"]);
  assert.match(close[7], /v0\.3\.1356 published/);
  await assert.rejects(readFile(join(b.dir, "release.json"), "utf8"), { code: "ENOENT" });

  const event = (checkBack) => ({ status: "proposal", waitsFor: [{ releaser: "event", note: "GitHub Actions recovers", checkBack }] });
  assert.equal(waitHolding(event("2026-10-14"), "2026-10-13"), true);
  assert.equal(waitHolding(event("2026-10-13"), "2026-10-13"), false, "from its check-back day it no longer holds");
  assert.equal(waitHolding({ status: "active", waitsFor: [{ releaser: "owner", note: "set the secret", why: "a signed build" }] }, "2026-10-13"), true);
  assert.equal(waitHolding({ ...event("2026-10-14"), status: "closed" }, "2026-10-13"), false);
  assert.equal(waitHolding({ status: "proposal" }, "2026-10-13"), false);
  const library = (fields) => async ([, , id, , field]) => { if (!(id in fields)) throw new Error(`no record "${id}"`); return `${fields[id][field] ?? ""}\n`; };
  const fields = { increment_outage: { status: "proposal", waitsFor: JSON.stringify(event("2026-10-14").waitsFor) }, increment_open: { status: "active" } };
  assert.equal(await readWait(library(fields), "increment_outage", "2026-10-13"), true);
  assert.equal(await readWait(library(fields), "increment_open", "2026-10-13"), false, "an open increment with no wait holds nothing");
  assert.equal(await readWait(library(fields), "increment_gone", "2026-10-13"), false);
  assert.equal(await readWait(async () => { throw new Error("no record"); }, "increment_gone", "2026-10-13"), false);

  const left = await box(t, { judged: { reruns: [], alarm } });
  assert.equal(await main(["release-fix", "--wait", "increment_outage"], { dir: left.dir, out: () => {} }), 1);
  await watchReleases(left.options);
  await main(["release-fix", "--pr", "77"], { dir: left.dir, out: () => {} });
  await main(["release-fix", "--question", "question_q"], { dir: left.dir, out: () => {} });
  const recorded = JSON.parse(await readFile(join(left.dir, "release.json"), "utf8"));
  assert.deepEqual([recorded.pr, recorded.question, recorded.wait], [77, "question_q", null]);
});

test("4.27 · each rerun the watcher starts is recorded as a ci-rerun line naming the repository, the run and the attempt it starts; a refused one is not", async (t) => {
  const run = (id, what) => ({ what, run: { id, attempt: 1, repo: "storytree-ai/storytree" }, why: `${what} run ${id} ended failure` });
  const b = await box(t, { judged: { reruns: [run(50, "release"), run(51, "main")], alarm: null } });
  const told = [];
  b.options.storytree = async (args) => { told.push(args); return ""; };
  await watchReleases(b.options);
  assert.deepEqual(told, [
    ["workspace", "rerun", "50", "--repo", "storytree-ai/storytree", "--attempt", "2", "--what", "release"],
    ["workspace", "rerun", "51", "--repo", "storytree-ai/storytree", "--attempt", "2", "--what", "main"],
  ]);

  told.length = 0;
  b.options.rerun = async () => { throw new Error("HTTP 403"); };
  await watchReleases(b.options);
  assert.deepEqual(told, [], "a rerun GitHub refused started nothing to record");
  assert.match(b.lines.at(-1), /the rerun was refused \(HTTP 403\)/);

  b.options.rerun = async () => {};
  b.options.storytree = async () => { throw new Error("library unreachable"); };
  await watchReleases(b.options);
  assert.ok(b.lines.some((line) => /run 51 .*rerun once/.test(line)));
  assert.ok(b.lines.some((line) => /recording the rerun of 51 failed \(library unreachable\)/.test(line)));
});

test("4.41 · a release stop on a failed code-scanning or secret check asks the owner once, naming only the run and the check, and starts no fix session", async (t) => {
  const run = ({ ...mainRun({ id: 3, sha: "c2", created: 10, conclusion: "failure", attempt: 2, job: "secret-check" }), security: ["secret-check"] });
  const judged = judge({ main: [run, mainRun({ id: 1, sha: "c0", created: -20 })] });
  assert.deepEqual(judged.alarm.run.security, ["secret-check"]);

  const b = await box(t, { judged: { reruns: [], alarm: { why: "main's CI is still red", run: { id: 3, url: "https://ci/run/3", job: "secret-check", security: ["secret-check"] } } } });
  b.options.tail = async () => { throw new Error("no log is read for a security stop"); };
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 0);
  assert.equal(b.questions.length, 1);
  const text = Object.values(b.questions[0]).join(" ");
  assert.match(text, /secret-check/);
  assert.match(text, /\b3\b/);
  assert.doesNotMatch(text, /https?:/);
});

test("4.59 · a watcher killed while it starts a release fix session finds on restart whether it started, never starting it twice; a stop that ends closes its waited increment before it is forgotten", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm } });
  const start = b.options.startFix;
  b.options.startFix = async (fix) => { await start(fix); throw new Error("killed"); };
  await assert.rejects(watchReleases(b.options), /killed/);
  b.options.startFix = start;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, "the session it started is not started again");
  const state = JSON.parse(await readFile(join(b.dir, "release.json"), "utf8"));
  assert.deepEqual([state.fixing, state.fixes.length, state.fixes[0].run, state.starting], [{ pid: 2001 }, 1, 50, undefined]);
  assert.ok(b.lines.some((line) => /fix session 1 had started before the watcher stopped/.test(line)), b.lines.join("\n"));

  const c = await box(t, { judged: { reruns: [], alarm } });
  c.options.startFix = async () => { throw new Error("killed"); };
  await assert.rejects(watchReleases(c.options), /killed/);
  c.options.startFix = async (fix) => { c.fixes.push(fix); c.live.add(2001); return { pid: 2001, log: "/lanes/release-fix-1.log" }; };
  await watchReleases(c.options);
  assert.deepEqual(c.fixes.map((fix) => fix.n), [1], "it starts once the restart finds it never did");
  assert.ok(c.lines.some((line) => /fix session 1 never started before the watcher stopped/.test(line)), c.lines.join("\n"));

  const d = await box(t, { judged: { reruns: [], alarm: null }, release: { ...release, tag: "v0.3.1356" } });
  await writeFile(join(d.dir, "release.json"), JSON.stringify({ stop: "v0.3.1355", fixes: [], fixing: null, wait: "increment_outage" }));
  const kept = [];
  d.options.storytree = async (args) => { kept.push([args[2], await readFile(join(d.dir, "release.json"), "utf8").then(() => true, () => false)]); return ""; };
  await watchReleases(d.options);
  assert.deepEqual(kept, [["close", true]]);
  await assert.rejects(readFile(join(d.dir, "release.json"), "utf8"), { code: "ENOENT" });
});

test("4.62 · a watcher killed while it raises a release stop's owner question adopts on restart the question it raised, never raising it twice, and raises it when it never did", async (t) => {
  const stopped = { reruns: [], alarm: { ...alarm, run: { ...alarm.run, security: ["secret-check"] } } };
  const b = await box(t, { judged: stopped });
  const raise = b.options.raise;
  b.options.raise = async (brief) => { await raise(brief); throw new Error("killed"); };
  await assert.rejects(watchReleases(b.options), /killed/);
  const asking = JSON.parse(await readFile(join(b.dir, "release.json"), "utf8")).asking;
  assert.match(asking.title, /secret-check/);
  b.options.raise = raise;
  b.options.raised = async ({ title, since }) => (title === asking.title && since === asking.since ? "question_r" : undefined);
  await watchReleases(b.options);
  assert.equal(b.questions.length, 1, "the question it raised is not raised again");
  const state = JSON.parse(await readFile(join(b.dir, "release.json"), "utf8"));
  assert.deepEqual([state.question, state.asking], ["question_r", undefined]);
  assert.ok(b.lines.some((line) => /question_r had been raised before the watcher stopped/.test(line)), b.lines.join("\n"));

  const c = await box(t, { judged: stopped });
  c.options.raise = async () => { throw new Error("killed"); };
  await assert.rejects(watchReleases(c.options), /killed/);
  c.options.raise = async (brief) => { c.questions.push(brief); c.open.add("question_r"); return "question_r"; };
  c.options.raised = async () => undefined;
  await watchReleases(c.options);
  assert.equal(c.questions.length, 1, "it asks once the restart finds it never did");
  assert.equal(JSON.parse(await readFile(join(c.dir, "release.json"), "utf8")).question, "question_r");

  const records = { question_old: "2026-11-14T09:59:59.000Z", question_new: "2026-11-14T10:00:01.000Z" };
  const asked = [];
  const storytree = async (args) => {
    asked.push(args.join(" "));
    if (args[1] === "list") return args.includes("title=Releases stopped") ? "2 question records:\n  question_old  Releases stopped\n  question_new  Releases stopped\n" : "No question records match.\n";
    return `${args[2]}  [question]  schema 3\nCreated: ${records[args[2]]}\nUpdated: ${records[args[2]]}\n`;
  };
  assert.equal(await raisedSince(storytree, { title: "Releases stopped", since: "2026-11-14T10:00:00.000Z" }), "question_new");
  assert.ok(asked[0].includes("arc=arc_312aa103bfca"), asked[0]);
  assert.equal(await raisedSince(storytree, { title: "Releases stopped", since: "2026-11-14T10:00:02.000Z" }), undefined);
  assert.equal(await raisedSince(storytree, { title: "Another title", since: "2026-11-14T09:00:00.000Z" }), undefined);
});

const published = mainRun({ id: 1, sha: "c0", created: -20 });
const redAttempt = (id, created, more) => ({ ...attempt({ id, created, attempt: 2 }), ...more });
const redMain = (id, sha, created) => mainRun({ id, sha, created, conclusion: "failure", attempt: 2 });
const twoReds = { attempts: [redAttempt(50, 25), redAttempt(40, 10)], main: [published] };

async function releaseFixRecorded(t, { world = twoReds, limit = 2, now = 40 } = {}) {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  let minute = now, look = world;
  const merged = new Map(), asked = [];
  Object.assign(b.options, {
    limit,
    now: () => at + minute * 60_000,
    readReleases: async () => ({ release, ...judge({ ...look, now: minute }) }),
    mergedAt: async (pr) => { asked.push(pr); return merged.get(pr); },
  });
  const record = async (pr) => {
    assert.equal(await main(["release-fix", "--pr", String(pr)], { dir: b.dir, home: b.dir, env: { LANES_DIR: b.dir }, now: b.options.now, out: () => {} }), 0);
    b.live.clear();
  };
  const lookAt = async (next, seen = look) => {
    minute = next;
    look = seen;
    b.lines.length = 0;
    await watchReleases(b.options);
  };
  const counts = () => [b.fixes.length, b.questions.length];
  await watchReleases(b.options);
  assert.deepEqual(counts(), [1, 0], b.lines.join("\n"));
  await record(88);
  return { ...b, merged, asked, record, lookAt, counts };
}

test("4.77 · a release fix that merged after the alarm's run was created is waited for: no fix session, no question and no rerun, said once across looks, until a new release ends the stop", async (t) => {
  for (const limit of [2, 1]) {
    const f = await releaseFixRecorded(t, { limit });
    await writeFile(join(f.dir, "88.json"), JSON.stringify({ pr: 88 }));
    await f.lookAt(50);
    assert.deepEqual([f.counts(), f.asked], [[1, 0], []], "quiet, asking nothing, while the pull request is handed over");

    await rm(join(f.dir, "88.json"));
    f.merged.set(88, minutes(60));
    const said = [];
    for (const now of [70, 90, 120]) {
      await f.lookAt(now);
      assert.deepEqual(f.counts(), [1, 0], `limit ${limit}, look at minute ${now}: ${f.lines.join("\n")}`);
      said.push(...f.lines);
    }
    assert.equal(said.length, 1, said.join("\n"));
    assert.match(said[0], /#88\b/);
    assert.match(said[0], /\bwait/i);
    assert.deepEqual(f.reruns, [], "it starts nothing itself");

    f.options.readReleases = async () => ({ release: { ...release, tag: "v0.3.1356" }, reruns: [], alarm: null });
    await f.lookAt(130);
    await assert.rejects(readFile(join(f.dir, "release.json"), "utf8"), { code: "ENOENT" });
  }
});

test("4.77 · whichever release alarm stands, a run it names from before the merge starts no fix session, and the first main CI run or release attempt it names from after the merge starts one", async (t) => {
  const unreleased = [mainRun({ id: 2, sha: "c1", created: 5 }), published];
  const alarms = [
    { what: "main's CI still red", now: 40, merge: 60, before: { main: [redMain(3, "c2", 10), published] }, old: 3,
      after: { main: [redMain(4, "c3", 65), redMain(3, "c2", 10), published] }, next: 4, later: 80 },
    { what: "the last two release attempts failed", now: 40, merge: 60, before: twoReds, old: 50,
      after: { attempts: [redAttempt(60, 65), redAttempt(50, 25)], main: [published] }, next: 60, later: 90 },
    { what: "published without one platform", now: 40, merge: 60, before: { attempts: [redAttempt(31, -5, { sha: "c0" })], main: [published] }, old: 31,
      after: { attempts: [redAttempt(33, 65, { sha: "c0" })], main: [published] }, next: 33, later: 90 },
    { what: "a green commit in no release", now: 150, merge: 160, before: { main: unreleased }, old: 2,
      after: { attempts: [redAttempt(60, 165)], main: unreleased }, next: 60, later: 190 },
  ];
  for (const { what, now, merge, before, old, after, next, later } of alarms) {
    assert.equal(judge({ ...before, now }).alarm?.run.id, old, what);
    assert.equal(judge({ ...after, now: later }).alarm?.run.id, next, what);
    const f = await releaseFixRecorded(t, { world: before, now });
    f.merged.set(88, minutes(merge));
    await f.lookAt(merge + 10);
    assert.deepEqual(f.counts(), [1, 0], `${what}, run ${old} from before the merge: ${f.lines.join("\n")}`);
    await f.lookAt(later, after);
    assert.deepEqual(f.counts(), [2, 0], `${what}, run ${next} from after the merge: ${f.lines.join("\n")}`);
    assert.match(f.fixes[1].brief, new RegExp(`https://ci/run/${next}\\b`), what);
  }
});

test("4.77 · once 2 hours have passed since the merge the same old run starts the next fix session, whose own merge is waited for too, and past the fix limit the question", async (t) => {
  const f = await releaseFixRecorded(t, { limit: 2 });
  f.merged.set(88, minutes(60));
  for (const now of [150, 179]) {
    await f.lookAt(now);
    assert.deepEqual(f.counts(), [1, 0], `minute ${now}, under 2 hours since the merge: ${f.lines.join("\n")}`);
  }
  await f.lookAt(181);
  assert.deepEqual(f.counts(), [2, 0], f.lines.join("\n"));
  assert.match(f.fixes[1].brief, /https:\/\/ci\/run\/50\b/);

  await f.record(89);
  f.merged.set(89, minutes(200));
  await f.lookAt(210);
  assert.deepEqual(f.counts(), [2, 0], f.lines.join("\n"));
  assert.ok(f.lines.some((line) => /#89\b/.test(line)), f.lines.join("\n"));
  await f.lookAt(319);
  assert.deepEqual(f.counts(), [2, 0], f.lines.join("\n"));
  await f.lookAt(321);
  assert.deepEqual(f.counts(), [2, 1], f.lines.join("\n"));
  assert.match(f.questions[0].statement, /https:\/\/ci\/run\/50\b/);
});

test("4.77 · a release fix whose merge GitHub cannot be asked about is said and asked again at each look, with no fix session or question meanwhile", async (t) => {
  const f = await releaseFixRecorded(t, { limit: 1 });
  const { mergedAt } = f.options;
  let failed = 0;
  f.options.mergedAt = async () => { failed++; throw new Error("HTTP 502: Bad Gateway"); };
  for (const now of [70, 75]) {
    await f.lookAt(now);
    assert.deepEqual(f.counts(), [1, 0], `minute ${now}: ${f.lines.join("\n")}`);
    assert.ok(f.lines.some((line) => /HTTP 502: Bad Gateway/.test(line)), f.lines.join("\n"));
  }
  assert.equal(failed, 2);

  f.options.mergedAt = mergedAt;
  f.merged.set(88, minutes(60));
  await f.lookAt(80);
  assert.deepEqual([f.counts(), f.asked], [[1, 0], [88]], f.lines.join("\n"));
  await f.lookAt(90, { attempts: [redAttempt(60, 65), redAttempt(50, 25)], main: [published] });
  assert.deepEqual(f.counts(), [1, 1], f.lines.join("\n"));
});

test("4.77 · a release fix pull request that did not merge, or merged before the alarm's run was created, is asked about and holds nothing: the next fix session starts at that look", async (t) => {
  for (const [merged, what] of [[undefined, "not merged"], [minutes(20), "merged before run 50 was created"]]) {
    const f = await releaseFixRecorded(t);
    f.merged.set(88, merged);
    await f.lookAt(70);
    assert.deepEqual(f.counts(), [2, 0], `${what}: ${f.lines.join("\n")}`);
    assert.deepEqual(f.asked, [88], what);
  }
});

test("4.77 · the watcher reads when a release fix pull request merged from GitHub: the time it merged, nothing when it has not, and an error when GitHub cannot be asked", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  const calls = [];
  let answer = async () => ({ stdout: JSON.stringify({ number: 88, state: "closed", merged_at: "2026-10-13T13:00:00Z" }) });
  const watcher = boxDefaults({ home: b.dir, env: { LANES_DIR: b.dir }, exec: async (...call) => { calls.push(call); return answer(); } });
  assert.equal(typeof watcher.mergedAt, "function", "the box gives the watcher a way to ask when a pull request merged");
  assert.equal(await watcher.mergedAt(88), "2026-10-13T13:00:00Z");
  assert.deepEqual(calls.map(([command, args]) => [command, ...args]), [["gh", "api", `repos/${HOME}/pulls/88`]]);
  for (const state of ["closed", "open"]) {
    answer = async () => ({ stdout: JSON.stringify({ number: 88, state, merged_at: null }) });
    assert.equal(await watcher.mergedAt(88), undefined, state);
  }
  answer = async () => { throw new Error("HTTP 502: Bad Gateway"); };
  await assert.rejects(watcher.mergedAt(88), /HTTP 502: Bad Gateway/);
});
