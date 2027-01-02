import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { boxDefaults, HOME, main, releasesOnGitHub } from "./watch.mjs";
import { attempted, judgeNightly, judgeReleases, NIGHTLIES, NIGHTLY_ARC, NIGHTLY_LIMIT_MS, raisedSince, RELEASE_ARC, RELEASE_LIMIT_MS, RUNNER_ATTEMPTS, runnerFault, runnerReruns, watchReleases } from "./release-watch.mjs";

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

test("19.1 · a release red whose macOS package job no runner took, and whose sign-mac and deliver jobs only failed to download its artifact, is the runner's; the same downloads with no such job beside them are the code's", () => {
  const unrun = { name: "package / package (macOS, macos-latest)", conclusion: "cancelled", steps: 0, runner: "" };
  const sign = { name: "package / sign-mac", conclusion: "failure", steps: 5, runner: "GitHub Actions 12" };
  const deliver = { name: "package / deliver (macOS, macos-latest)", conclusion: "failure", steps: 4, runner: "GitHub Actions 13" };
  const missing = (job, artifact) => `${job.name}\tDownload\t2026-12-03T10:00:00Z ##[error]Unable to download artifact(s): Artifact not found for name: ${artifact}`;
  const log = [missing(sign, "unsigned-macOS"), missing(deliver, "release-macOS")].join("\n");

  assert.match(runnerFault([unrun, sign, deliver], log), /package \/ package \(macOS, macos-latest\): no runner took it/);
  assert.equal(runnerFault([sign, deliver], log), null);
});

test("19.1 · a release red only the runner caused is rerun 15, 30 and 60 minutes after its second, third and fourth attempts end, with no release alarm before; past the release limit it is rerun no more and alarms as 4.16 says; a code red alarms at once, and main's CI alarm stands", () => {
  const fault = "package (macOS): no runner took it";
  const red = (n, ended, more = {}) => ({ ...attempt({ id: 50, created: 25, attempt: n }), updated: minutes(ended), fault, ...more });
  const earlier = attempt({ id: 40, created: 10, attempt: 2 });
  const green = [mainRun({ id: 2, sha: "c1", created: 5 }), mainRun({ id: 1, sha: "c0", created: -20 })];
  const look = (run, now, main = green) => judge({ attempts: [run, earlier], main, now });
  const rerun = (judged) => judged.reruns.map((one) => [one.what, one.run.id]);
  const nothing = { reruns: [], alarm: null };

  assert.deepEqual(rerun(look(red(1, 45), 46)), [["release", 50]]);
  for (const [n, gap] of [[2, 15], [3, 30], [4, 60]]) {
    assert.deepEqual(look(red(n, 45), 45 + gap - 1), nothing, `attempt ${n}, a minute before its gap of ${gap} has passed`);
    const due = look(red(n, 45), 45 + gap + 1);
    assert.deepEqual(rerun(due), [["release", 50]], `attempt ${n}, a minute after its gap of ${gap}`);
    assert.equal(due.alarm, null);
  }

  assert.deepEqual(rerun(look(red(3, 100), 139)), [["release", 50]], "a minute before the limit its rerun is still due");
  for (const run of [red(3, 100), red(4, 100)]) {
    const spent = look(run, 141);
    assert.deepEqual(spent.reruns, []);
    assert.equal(spent.alarm.run.id, 50);
    assert.match(spent.alarm.why, /two release attempts/);
  }
  const alone = judge({ attempts: [red(3, 100)], main: green, now: 141 });
  assert.deepEqual(alone.reruns, []);
  assert.equal(alone.alarm.run.id, 50);
  assert.match(alone.alarm.why, /c1 has been green on main since .* in no published release/);

  const quiet = [mainRun({ id: 1, sha: "c0", created: -20 })];
  assert.deepEqual(look(red(2, 120), 130, quiet), nothing);
  assert.deepEqual(rerun(look(red(2, 120), 136, quiet)), [["release", 50]]);
  assert.deepEqual(look(red(3, 120), 144, quiet), nothing);
  const late = look(red(3, 120), 146, quiet);
  assert.deepEqual(late.reruns, []);
  assert.match(late.alarm.why, /two release attempts/);

  const partial = (n, ended) => ({ ...red(n, ended), id: 31, created: minutes(-5), sha: "c0" });
  assert.deepEqual(judge({ attempts: [partial(2, 15)], main: quiet, now: 29 }), nothing);
  assert.deepEqual(rerun(judge({ attempts: [partial(2, 15)], main: quiet, now: 31 })), [["release", 31]]);
  const behind = judge({ attempts: [partial(3, 100)], main: quiet, now: 116 });
  assert.deepEqual(behind.reruns, []);
  assert.match(behind.alarm.why, /v0\.3\.1355 published without one platform's new build/);

  for (const none of [null, undefined]) {
    const code = look(red(2, 45, { fault: none }), 50);
    assert.deepEqual(code.reruns, []);
    assert.equal(code.alarm.run.id, 50);
    assert.match(code.alarm.why, /two release attempts/);
  }

  const redMain = [mainRun({ id: 3, sha: "c2", created: 10, conclusion: "failure", attempt: 2, job: "test-unit (macOS)" }), ...green];
  const main = look(red(2, 45), 50, redMain);
  assert.deepEqual(main.reruns, []);
  assert.equal(main.alarm.run.id, 3);
  assert.match(main.alarm.why, /main's CI is still red on c2/);
});

test("19.1 · the watcher reads the newest release attempt's jobs and failed log for the runner's fault: a job no runner took, or a browser crashed at launch, holds the alarm for its timed rerun; a code failure alarms at once", async () => {
  const gh = (id, { created, updated, conclusion = "failure", attempt = 1, sha = "c1" }) => ({ id, head_sha: sha, created_at: minutes(created), updated_at: minutes(updated),
    status: "completed", conclusion, run_attempt: attempt, html_url: `https://ci/run/${id}`, repository: { full_name: "storytree-ai/storytree" } });
  const releaseRuns = (n) => ({ workflow_runs: [gh(50, { created: 25, updated: 45, attempt: n }), gh(40, { created: 10, updated: 30, attempt: 2 })] });
  const pages = {
    "releases/latest": { tag_name: "v0.3.1355", target_commitish: "c0", published_at: minutes(0) },
    "release.yml/runs": releaseRuns(2),
    "ci.yml/runs": { workflow_runs: [gh(2, { created: 5, updated: 20, conclusion: "success" }), gh(1, { created: -20, updated: -5, conclusion: "success", sha: "c0" })] },
    "macos-nightly.yml/runs": { workflow_runs: [] },
    "week-behind-nightly.yml/runs": { workflow_runs: [] },
    "captures-nightly.yml/runs": { workflow_runs: [] },
  };
  const source = { name: "source", conclusion: "success", steps: 7, runner: "GitHub Actions 1" };
  const linux = { name: "package (Linux)", conclusion: "success", steps: 9, runner: "GitHub Actions 2" };
  const macFailed = { name: "package (macOS)", conclusion: "failure", steps: 9, runner: "GitHub Actions 3" };
  let newest = [source, linux, { name: "package (macOS)", conclusion: "cancelled", steps: 0, runner: "" }];
  let log = "";
  const read = {
    json: async (path) => pages[Object.keys(pages).find((key) => path.includes(key))],
    jobs: async (one) => (one.id === 50 ? newest : [source, linux, macFailed]),
    log: async (one) => (one.id === 50 ? log : "package (macOS)\tpackage\tError: notarisation failed"),
  };
  const look = (now) => releasesOnGitHub({ repo: "/srv/shop", now: () => at + now * 60_000, read });
  const rerun = (judged) => judged.reruns.map((one) => [one.what, one.run.id]);

  const waits = await look(50);
  assert.deepEqual([waits.reruns, waits.alarm], [[], null]);
  const due = await look(61);
  assert.deepEqual([rerun(due), due.alarm], [[["release", 50]], null]);

  pages["release.yml/runs"] = releaseRuns(4);
  newest = [source, linux, macFailed];
  log = "package (macOS)\tpackage\t2026-10-13T12:40:00Z browserType.launch: Target page, context or browser has been closed\n"
    + "package (macOS)\tpackage\t2026-10-13T12:40:00Z <process did exit: exitCode=null, signal=SIGSEGV>";
  const crashed = await look(100);
  assert.deepEqual([crashed.reruns, crashed.alarm], [[], null]);
  assert.deepEqual(rerun(await look(106)), [["release", 50]]);

  pages["release.yml/runs"] = releaseRuns(2);
  log = "package (macOS)\tpackage\tError: notarisation failed";
  const code = await look(50);
  assert.deepEqual(code.reruns, []);
  assert.equal(code.alarm.run.id, 50);
  assert.match(code.alarm.why, /two release attempts/);
});

test("19.3 · a published release attempt red only on macOS jobs no runner took, past the release limit with no green commit waiting, is a shortage with no alarm; a code red, a non-mac job no runner took, an attempt that published nothing and a commit left unreleased past the limit still alarm", async () => {
  const gh = (id, { created, updated, conclusion = "failure", attempt = 3, sha = "c0" }) => ({ id, head_sha: sha, created_at: minutes(created), updated_at: minutes(updated),
    status: "completed", conclusion, run_attempt: attempt, html_url: `https://ci/run/${id}`, repository: { full_name: "storytree-ai/storytree" } });
  const source = { name: "source", conclusion: "success", steps: 7, runner: "GitHub Actions 1" };
  const linux = { name: "package / package (Linux)", conclusion: "success", steps: 9, runner: "GitHub Actions 2" };
  const mac = { name: "package / package (macOS, macos-latest)", conclusion: "cancelled", steps: 0, runner: "" };
  const sign = { name: "package / sign-mac", conclusion: "failure", steps: 5, runner: "GitHub Actions 3" };
  const noArtifact = `${sign.name}\tDownload\t2026-10-13T12:00:00Z ##[error]Unable to download artifact(s): Artifact not found for name: unsigned-macOS`;
  const quiet = [gh(1, { created: -20, updated: -5, conclusion: "success", attempt: 1 })];
  const waiting = [gh(2, { created: 5, updated: 20, conclusion: "success", attempt: 1, sha: "c1" }), ...quiet];
  const look = async ({ runs, jobs, log = "", main = quiet }) => releasesOnGitHub({ repo: "/srv/shop", now: () => at + 150 * 60_000, read: {
    json: async (path) => {
      const pages = {
        "releases/latest": { tag_name: "v0.3.1355", target_commitish: "c0", published_at: minutes(0) },
        "release.yml/runs": { workflow_runs: runs },
        "ci.yml/runs": { workflow_runs: main },
        "macos-nightly.yml/runs": { workflow_runs: [] },
        "week-behind-nightly.yml/runs": { workflow_runs: [] },
        "captures-nightly.yml/runs": { workflow_runs: [] },
      };
      return pages[Object.keys(pages).find((key) => path.includes(key))];
    },
    jobs: async () => jobs,
    log: async () => log,
  } });
  const published = [gh(31, { created: -5, updated: 15 })];

  const shortage = await look({ runs: published, jobs: [source, linux, mac, sign], log: noArtifact });
  assert.equal(shortage.alarm, null);
  assert.deepEqual(shortage.reruns, []);
  assert.match(shortage.shortage, /package \/ package \(macOS, macos-latest\)/);

  const code = await look({ runs: published, jobs: [source, { ...linux, conclusion: "failure" }, mac], log: `${linux.name}\tpackage\tError: tests failed` });
  assert.equal(code.alarm.run.id, 31);
  assert.equal(code.shortage, undefined);

  const macCode = await look({ runs: published, jobs: [source, linux, { ...mac, conclusion: "failure", steps: 9, runner: "GitHub Actions 4" }], log: "package / package (macOS, macos-latest)\tpackage\tError: notarisation failed" });
  assert.equal(macCode.alarm.run.id, 31);
  assert.equal(macCode.shortage, undefined);

  const windows = await look({ runs: published, jobs: [source, linux, mac, { name: "package / package (Windows)", conclusion: "cancelled", steps: 0, runner: "" }] });
  assert.equal(windows.alarm.run.id, 31);
  assert.equal(windows.shortage, undefined);

  const unpublished = await look({ runs: [gh(50, { created: 25, updated: 45, sha: "c1" }), gh(40, { created: 10, updated: 30, sha: "c1" })], jobs: [source, linux, mac] });
  assert.equal(unpublished.alarm.run.id, 50);
  assert.equal(unpublished.shortage, undefined);

  const unreleased = await look({ runs: published, jobs: [source, linux, mac], main: waiting });
  assert.equal(unreleased.alarm.run.id, 31);
  assert.equal(unreleased.shortage, undefined);
});

test("19.3 · a look that finds GitHub's Mac runner shortage and no alarm starts no fix session, raises no question and logs the shortage", async (t) => {
  const reason = "package / deliver (macOS, macos-latest): no runner took it";
  const b = await box(t, { judged: { reruns: [], alarm: null, shortage: reason } });
  await watchReleases(b.options);
  assert.deepEqual(b.fixes, []);
  assert.deepEqual(b.questions, []);
  const said = b.lines.filter((line) => /Mac runner shortage/i.test(line));
  assert.equal(said.length, 1, b.lines.join("\n"));
  assert.ok(said[0].includes(reason), said[0]);
});

test("19.3 · a look that carries a shortage beside an alarm logs no shortage and still starts its fix session", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm, shortage: "package / deliver (macOS, macos-latest): no runner took it" } });
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  assert.deepEqual(b.lines.filter((line) => /Mac runner shortage/i.test(line)), []);
});

async function box(t, { judged, release: latest = release } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lane-release-"));
  t.after(() => removeTemp(dir));
  const fixes = [], reruns = [], questions = [], lines = [], live = new Set(), open = new Set();
  let room = true, outcome = judged;
  const options = {
    dir, limit: 2, now: () => at, say: (line) => lines.push(line), folders: { checkout: "/srv/shop", lanes: "/srv/lanes" },
    readReleases: async () => ({ release: latest, ...outcome }),
    rerun: async (run) => { reruns.push(run.id); },
    tail: async () => "Error: notarisation timed out",
    alive: async (pid) => live.has(pid),
    room: async () => room,
    questionOpen: async (id) => open.has(id),
    raise: async (brief) => { questions.push(brief); open.add("question_r"); return "question_r"; },
    startFix: async (fix) => { fixes.push(fix); const pid = 2000 + fixes.length; live.add(pid); return { pid, log: `/lanes/release-fix-${fix.n}.log` }; },
    startedAs: async ({ name }) => {
      const i = fixes.findIndex((fix) => name === `release-fix-${fix.stamp}-${fix.n}`);
      return i < 0 ? undefined : { ...(live.has(2001 + i) ? { pid: 2001 + i } : {}), log: `/lanes/release-fix-${fixes[i].n}.log` };
    },
  };
  return { dir, fixes, reruns, questions, lines, live, open, options, set: (next) => { outcome = next; }, noRoom: () => { room = false; } };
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

test("13.1 · a red macOS nightly on main is rerun when only the runner failed it, else gets one fix session at a time, then the owner on its arc; a green one ends it", async (t) => {
  const nightly = ({ id = 70, conclusion = "failure", attempt = 1, status = "completed", fault } = {}) =>
    ({ ...mainRun({ id, sha: "c9", created: -400, conclusion, attempt, status, job: "verify on macOS" }), ...(fault ? { fault } : {}) });
  assert.deepEqual(judgeNightly([nightly({ conclusion: "success" }), nightly({ id: 69 })]), { reruns: [], alarm: null, green: true });
  assert.deepEqual(judgeNightly([nightly({ attempt: 2, status: "in_progress", conclusion: null })]), { reruns: [], alarm: null, green: false });
  assert.deepEqual(judgeNightly([]), { reruns: [], alarm: null, green: false });
  const runner = judgeNightly([nightly({ fault: "verify on macOS: no runner took it" })]);
  assert.deepEqual(runner.reruns.map((rerun) => [rerun.what, rerun.run.id]), [["main", 70]]);
  assert.equal(runner.alarm, null);
  for (const red of [nightly(), nightly({ conclusion: "timed_out" }), nightly({ conclusion: "startup_failure" }), nightly({ attempt: RUNNER_ATTEMPTS, fault: "verify on macOS: no runner took it" })]) {
    const judged = judgeNightly([red]);
    assert.deepEqual(judged.reruns, []);
    assert.equal(judged.alarm.run.id, 70);
    assert.equal(judged.alarm.run.job, "verify on macOS");
    assert.match(judged.alarm.why, /macOS nightly .*c9/);
  }

  const b = await box(t, { judged: { reruns: [], alarm: null, nightly: judgeNightly([nightly()]) } });
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  assert.match(b.fixes[0].brief, /https:\/\/ci\/run\/70/);
  assert.match(b.fixes[0].brief, /verify on macOS/);
  assert.match(b.fixes[0].brief, /c9/);
  assert.match(b.fixes[0].brief, new RegExp(NIGHTLY_ARC));
  assert.match(b.fixes[0].brief, /release-fix --pr <pr> --nightly/);
  const name = /session name "([^"]+)"/.exec(b.fixes[0].brief)[1];
  assert.ok(name.length <= 40, name);
  await assert.rejects(readFile(join(b.dir, "release.json"), "utf8"), { code: "ENOENT" }, "a red nightly is no release stop");

  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  b.live.clear();
  const outs = [];
  assert.equal(await main(["release-fix", "--pr", "88", "--nightly"], { dir: b.dir, out: (line) => outs.push(line) }), 0);
  assert.match(outs.at(-1), /Recorded 88 on the nightly stop/);
  assert.equal(JSON.parse(await readFile(join(b.dir, "nightly.json"), "utf8")).pr, 88);
  assert.equal(await main(["release-fix", "--pr", "88"], { dir: b.dir, out: (line) => outs.push(line) }), 1, "no release stop to record it on");
  assert.match(outs.at(-1), /No release stop is recorded/);
  await writeFile(join(b.dir, "88.json"), JSON.stringify({ pr: 88 }));
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);

  await rm(join(b.dir, "88.json"));
  b.options.readReleases = async () => ({ release: { ...release, tag: "v0.3.1356" }, reruns: [], alarm: null, nightly: judgeNightly([nightly()]) });
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  b.live.clear();
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  assert.equal(b.questions.length, 1);
  assert.equal(b.questions[0].arc, NIGHTLY_ARC);
  assert.match(b.questions[0].statement, /https:\/\/ci\/run\/70/);

  b.options.readReleases = async () => ({ release, reruns: [], alarm: null, nightly: judgeNightly([nightly({ id: 71, conclusion: "success" })]) });
  await watchReleases(b.options);
  await assert.rejects(readFile(join(b.dir, "nightly.json"), "utf8"), { code: "ENOENT" });
  assert.ok(b.lines.some((line) => /macOS nightly is green/.test(line)));

  const r = await box(t, { judged: { reruns: [], alarm: { ...alarm, run: { ...alarm.run } } } });
  r.options.limit = 0;
  await watchReleases(r.options);
  assert.equal(r.questions[0].arc, RELEASE_ARC);
});

test("13.1 · the watcher reads main's macOS nightly runs from GitHub beside main's CI, with whether only the runner failed its red head", async () => {
  const gh = (id, status, conclusion, attempt = 1) => ({ id, head_sha: "c9abcdef0", created_at: minutes(-400), updated_at: minutes(-380), status, conclusion,
    run_attempt: attempt, html_url: `https://ci/run/${id}`, repository: { full_name: "storytree-ai/storytree" } });
  const asked = [];
  const pages = {
    "releases/latest": { tag_name: "v0.3.1355", target_commitish: "c0", published_at: minutes(0) },
    "release.yml/runs": { workflow_runs: [] },
    "ci.yml/runs": { workflow_runs: [gh(1, "completed", "success")] },
    "macos-nightly.yml/runs": { workflow_runs: [gh(70, "completed", "failure"), gh(69, "completed", "success")] },
    "week-behind-nightly.yml/runs": { workflow_runs: [] },
    "captures-nightly.yml/runs": { workflow_runs: [] },
  };
  let nightlyJobs = [{ name: "verify on macOS", conclusion: "cancelled", steps: 0, runner: "" }];
  const read = {
    json: async (path) => { asked.push(path); return pages[Object.keys(pages).find((key) => path.includes(key))]; },
    jobs: async (one) => one.id === 70 ? nightlyJobs : [],
    log: async () => "",
  };
  const runner = await releasesOnGitHub({ repo: "/srv/shop", now: () => at, read });
  assert.ok(asked.some((path) => /actions\/workflows\/macos-nightly\.yml\/runs\?branch=main\b/.test(path)), asked.join(", "));
  assert.deepEqual(runner.nightly.reruns.map((rerun) => [rerun.what, rerun.run.id, rerun.run.repo]), [["main", 70, "storytree-ai/storytree"]]);
  assert.equal(runner.alarm, null, "main's CI is green");

  nightlyJobs = [{ name: "verify on macOS", conclusion: "failure", steps: 9, runner: "GitHub Actions 3" }];
  const code = await releasesOnGitHub({ repo: "/srv/shop", now: () => at, read });
  assert.deepEqual(code.nightly.reruns, []);
  assert.equal(code.nightly.alarm.run.job, "verify on macOS");
  assert.match(code.nightly.alarm.why, /c9abcdef/);

  const jobsAsked = [];
  pages["macos-nightly.yml/runs"] = { workflow_runs: [gh(71, "completed", "success"), gh(70, "completed", "failure")] };
  const green = await releasesOnGitHub({ repo: "/srv/shop", now: () => at, read: { ...read, jobs: async (one) => { jobsAsked.push(one.id); return []; } } });
  assert.equal(green.nightly.green, true);
  assert.deepEqual(jobsAsked, []);
});

test("13.2 · a macOS nightly that has not run on main in 26 hours is said and started by the watcher, once, and is no red", async (t) => {
  const hours = (n) => at + n * 3600_000;
  const nightly = ({ id = 70, created = 0, conclusion = "success", status = "completed" } = {}) =>
    ({ ...mainRun({ id, sha: "c9", created, conclusion, status }), url: `https://ci/run/${id}` });
  assert.equal(judgeNightly([nightly()], { now: hours(25.9) }).start, undefined);
  assert.equal(judgeNightly([nightly({ status: "queued", conclusion: null })], { now: hours(25.9) }).start, undefined);
  const stale = judgeNightly([nightly({ conclusion: "failure" })], { now: at + NIGHTLY_LIMIT_MS + 60_000 });
  assert.match(stale.start.why, /run 70/);
  assert.match(stale.start.why, /2026-10-13 12:00Z/);
  assert.equal(stale.alarm.run.id, 70, "a red that has gone stale is still its own red");
  assert.match(judgeNightly([], { now: hours(1) }).start.why, /no macOS nightly run on main/);

  const b = await box(t, { judged: { reruns: [], alarm: null, nightly: judgeNightly([nightly()], { now: hours(27) }) } });
  const started = [];
  b.options.startNightly = async () => { started.push(1); };
  await watchReleases(b.options);
  assert.equal(started.length, 1);
  assert.ok(b.lines.some((line) => /run 70/.test(line) && /started one on main/.test(line)), b.lines.join(" | "));
  assert.equal(b.fixes.length, 0, "a missing nightly starts no fix session");
  assert.equal(b.questions.length, 0, "and asks no one");
  b.set({ reruns: [], alarm: null, nightly: judgeNightly([nightly({ id: 71, created: 27 * 60, status: "queued", conclusion: null }), nightly()], { now: hours(27.1) }) });
  await watchReleases(b.options);
  assert.equal(started.length, 1);

  b.set({ reruns: [], alarm: null, nightly: judgeNightly([nightly()], { now: hours(27) }) });
  b.options.startNightly = async () => { started.push(1); throw new Error("HTTP 403: Resource not accessible"); };
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(started.length, 3);
  assert.ok(b.lines.some((line) => /starting one was refused \(HTTP 403/.test(line)), b.lines.join(" | "));

  const read = {
    json: async (path) => ({ "releases/latest": { tag_name: "v0.3.1355", target_commitish: "c0", published_at: minutes(0) } })[path.replace(/^repos\/[^/]+\/[^/]+\//, "")] ?? { workflow_runs: [] },
    jobs: async () => [], log: async () => "",
  };
  assert.match((await releasesOnGitHub({ repo: "/srv/shop", now: () => at, read })).nightly.start.why, /no macOS nightly run on main/);
  const calls = [];
  const watcher = boxDefaults({ home: b.dir, env: { LANES_DIR: b.dir }, exec: async (...call) => { calls.push(call); return { stdout: "" }; } });
  await watcher.startNightly();
  assert.deepEqual(calls.map(([command, args]) => [command, ...args]), [["gh", "workflow", "run", "macos-nightly.yml", "--ref", "main", "-R", HOME]]);
});

test("4.59 · a watcher killed while it starts a release or nightly fix session finds on restart whether it started, never starting it twice", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm } });
  const start = b.options.startFix;
  b.options.startFix = async (fix) => { await start(fix); throw new Error("killed"); };
  await assert.rejects(watchReleases(b.options), /killed/);
  b.options.startFix = start;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, "the session it started is not started again");
  const state = JSON.parse(await readFile(join(b.dir, "release.json"), "utf8"));
  assert.deepEqual([state.fixing, state.fixes.length, state.fixes[0].run, state.starting], [{ pid: 2001 }, 1, 50, undefined]);
  assert.ok(b.lines.some((line) => /releases: fix session 1 had started before the watcher stopped/.test(line)), b.lines.join("\n"));

  const c = await box(t, { judged: { reruns: [], alarm } });
  c.options.startFix = async () => { throw new Error("killed"); };
  await assert.rejects(watchReleases(c.options), /killed/);
  c.options.startFix = async (fix) => { c.fixes.push(fix); c.live.add(2001); return { pid: 2001, log: "/lanes/release-fix-1.log" }; };
  await watchReleases(c.options);
  assert.deepEqual(c.fixes.map((fix) => fix.n), [1], "it starts once the restart finds it never did");
  assert.ok(c.lines.some((line) => /fix session 1 never started before the watcher stopped/.test(line)), c.lines.join("\n"));

  const nightly = { reruns: [], alarm: { why: "the macOS nightly run 70 on main's c9 ended failure", run: { id: 70, url: "https://ci/run/70", job: "verify" }, since: minutes(0) }, green: false };
  const d = await box(t, { judged: { reruns: [], alarm: null, nightly } });
  const startNight = d.options.startFix;
  d.options.startFix = async (fix) => { await startNight(fix); throw new Error("killed"); };
  await assert.rejects(watchReleases(d.options), /killed/);
  d.options.startFix = startNight;
  await watchReleases(d.options);
  assert.equal(d.fixes.length, 1);
  const night = JSON.parse(await readFile(join(d.dir, "nightly.json"), "utf8"));
  assert.deepEqual([night.fixing, night.fixes.map((fix) => fix.run), night.starting], [{ pid: 2001 }, [70], undefined]);
  assert.ok(d.lines.some((line) => /nightly fix session 1 had started before the watcher stopped/.test(line)), d.lines.join("\n"));
});

test("4.62 · a watcher killed while it raises a release or nightly stop's owner question adopts on restart the question it raised, never raising it twice, and raises it when it never did", async (t) => {
  const stopped = { reruns: [], alarm: { ...alarm, run: { ...alarm.run, security: ["secret-check"] } } };
  const b = await box(t, { judged: stopped });
  const raise = b.options.raise;
  b.options.raise = async (brief) => { await raise(brief); throw new Error("killed"); };
  await assert.rejects(watchReleases(b.options), /killed/);
  const asking = JSON.parse(await readFile(join(b.dir, "release.json"), "utf8")).asking;
  assert.match(asking.title, /secret-check/);
  b.options.raise = raise;
  b.options.raised = async ({ arc, title, since }) => (arc === RELEASE_ARC && title === asking.title && since === asking.since ? "question_r" : undefined);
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

  const nightly = { reruns: [], alarm: { why: "the macOS nightly run 70 on main's c9 ended failure", run: { id: 70, url: "https://ci/run/70", job: "verify", security: ["secret-check"] }, since: minutes(0) }, green: false };
  const d = await box(t, { judged: { reruns: [], alarm: null, nightly } });
  const raiseNight = d.options.raise;
  d.options.raise = async (brief) => { await raiseNight(brief); throw new Error("killed"); };
  await assert.rejects(watchReleases(d.options), /killed/);
  const night = JSON.parse(await readFile(join(d.dir, "nightly.json"), "utf8")).asking;
  d.options.raise = raiseNight;
  d.options.raised = async ({ arc, title, since }) => (arc === NIGHTLY_ARC && title === night.title && since === night.since ? "question_r" : undefined);
  await watchReleases(d.options);
  assert.equal(d.questions.length, 1);
  assert.equal(JSON.parse(await readFile(join(d.dir, "nightly.json"), "utf8")).question, "question_r");
  assert.ok(d.lines.some((line) => /nightly: question_r had been raised before the watcher stopped/.test(line)), d.lines.join("\n"));

  const records = { question_old: "2026-11-14T09:59:59.000Z", question_new: "2026-11-14T10:00:01.000Z" };
  const asked = [];
  const storytree = async (args) => {
    asked.push(args.join(" "));
    if (args[1] === "list") return args.includes("title=Releases stopped") ? "2 question records:\n  question_old  Releases stopped\n  question_new  Releases stopped\n" : "No question records match.\n";
    return `${args[2]}  [question]  schema 3\nCreated: ${records[args[2]]}\nUpdated: ${records[args[2]]}\n`;
  };
  assert.equal(await raisedSince(storytree, { arc: NIGHTLY_ARC, title: "Releases stopped", since: "2026-11-14T10:00:00.000Z" }), "question_new");
  assert.ok(asked[0].includes(`arc=${NIGHTLY_ARC}`), asked[0]);
  assert.equal(await raisedSince(storytree, { arc: RELEASE_ARC, title: "Releases stopped", since: "2026-11-14T10:00:02.000Z" }), undefined);
  assert.equal(await raisedSince(storytree, { arc: RELEASE_ARC, title: "Another title", since: "2026-11-14T09:00:00.000Z" }), undefined);
});

test("13.3 · the stop question after the fix sessions carries what failed, each session's tried, found and left, their logs, and the latest next step as its recommendation", async (t) => {
  const findings = (n) => ({ failed: `failed-${n}: notarise step timed out`, tried: `tried-${n}: bumped the timeout`, found: `found-${n}: apple queue is slow`, left: `left-${n}: branch fix-${n}`, next: `next-${n}: wait a day and rerun` });
  const nightly = { ...mainRun({ id: 70, sha: "c9", created: -400, conclusion: "failure", job: "verify on macOS" }) };
  const stop = async (judged, leaves) => {
    const b = await box(t, { judged });
    const paths = [];
    const start = b.options.startFix;
    b.options.startFix = async (fix) => {
      const path = /`([^`\n]+-findings\.json)`/.exec(fix.brief)?.[1];
      assert.ok(path, `session ${fix.n}'s brief names a findings file`);
      assert.ok(isAbsolute(path) && path.startsWith(`${b.dir}${sep}`), path);
      assert.match(fix.brief, /\bfailed\b.*\btried\b.*\bfound\b.*\bleft\b.*\bnext\b/s);
      paths.push(path);
      if (leaves[fix.n - 1]) await writeFile(path, JSON.stringify(findings(fix.n)));
      return start(fix);
    };
    for (let i = 0; i < 4; i++) { await watchReleases(b.options); b.live.clear(); }
    assert.equal(b.fixes.length, 2);
    assert.equal(b.questions.length, 1);
    assert.equal(new Set(paths).size, 2, "one findings file per session");
    return b.questions[0];
  };

  const both = await stop({ reruns: [], alarm }, [true, true]);
  assert.match(both.context, /failed-2: notarise step timed out/);
  for (const n of [1, 2]) {
    assert.match(both.context, new RegExp(`tried-${n}: bumped the timeout`));
    assert.match(both.context, new RegExp(`found-${n}: apple queue is slow`));
    assert.match(both.context, new RegExp(`left-${n}: branch fix-${n}`));
    assert.match(both.context, new RegExp(`/lanes/release-fix-${n}\\.log`));
    assert.ok(both.context.includes(`Fix session ${n}: tried tried-${n}: bumped the timeout; found found-${n}: apple queue is slow; left left-${n}: branch fix-${n}.`), both.context);
  }
  assert.ok(both.recommendation.startsWith("Non-binding, from fix session 2: next-2:"), both.recommendation);
  assert.ok(both.recommendation.includes("next-2: wait a day and rerun"), both.recommendation);
  assert.ok(!both.recommendation.includes("next-1"), both.recommendation);

  const first = await stop({ reruns: [], alarm }, [true, false]);
  assert.match(first.context, /failed-1: notarise step timed out/);
  assert.match(first.context, /left no findings/);
  assert.ok(first.context.includes("Fix session 2 left no findings."), first.context);
  assert.ok(first.context.includes("Fix session 1: tried tried-1: bumped the timeout;"), first.context);
  assert.ok(first.recommendation.startsWith("Non-binding, from fix session 1: next-1:"), first.recommendation);
  assert.ok(first.recommendation.includes("next-1: wait a day and rerun"), first.recommendation);

  const none = await stop({ reruns: [], alarm }, [false, false]);
  assert.match(none.context, /package \(macOS\)/);
  assert.match(none.context, /Error: notarisation timed out/);
  assert.match(none.recommendation, /none was named/i);
  assert.doesNotMatch(none.recommendation, /next-/);

  const night = await stop({ reruns: [], alarm: null, nightly: judgeNightly([nightly]) }, [true, true]);
  assert.equal(night.arc, NIGHTLY_ARC);
  assert.match(night.context, /found-2: apple queue is slow/);
  assert.ok(night.recommendation.includes("next-2: wait a day and rerun"), night.recommendation);
});

const holding = (capability, holder, reason = "other") => `  - capability ${capability}  Claude Code ${holder} (live, on claude/y), since 2026-10-10T11:00:00Z: ${reason}`;
const nightlyStop = { reruns: [], alarm: { why: "the macOS nightly run 70 on main's c9 ended failure", run: { id: 70, url: "https://ci/run/70", job: "verify on macOS" }, since: minutes(0) }, green: false };

async function claimBackoffs(t, nightly) {
  const file = nightly ? "nightly" : "release";
  const b = await box(t, { judged: nightly ? { reruns: [], alarm: null, nightly: nightlyStop } : { reruns: [], alarm } });
  let board = "No claims now.";
  b.options.storytree = async (args) => args[0] === "noticeboard" ? board : "";
  const logs = [`/lanes/${file}-backoff-1.log`, `/lanes/${file}-backoff-2.log`, `/lanes/${file}-counted-1.log`, `/lanes/${file}-counted-2.log`];
  const start = b.options.startFix;
  b.options.startFix = async (fix) => {
    const started = await start(fix);
    return { ...started, log: logs[b.fixes.length - 1] };
  };
  const refuse = async (capability, holder) => {
    const args = ["release-fix", "--refused", "--capability", capability, "--holder", holder, ...(nightly ? ["--nightly"] : [])];
    assert.equal(await main(args, { dir: b.dir, home: b.dir, env: { LANES_DIR: b.dir }, now: b.options.now, out: () => {} }), 0);
    b.live.clear();
  };

  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  await refuse("capability_shared", "bbbb-other");
  let state = JSON.parse(await readFile(join(b.dir, `${file}.json`), "utf8"));
  assert.deepEqual({ refused: state.fixes[0].refused, refusedAt: state.fixes[0].refusedAt, capability: state.fixes[0].capability, holder: state.fixes[0].holder },
    { refused: true, refusedAt: minutes(0), capability: "capability_shared", holder: "bbbb-other" });
  assert.match(b.fixes[0].brief, new RegExp(`release-fix --refused --capability <capability> --holder <session>${nightly ? " --nightly" : ""}`));

  board = `1 claim now:\n${holding("capability_shared", "bbbb-other")}`;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, "the latest back-off's holder still holds its contested capability");
  board = `2 claims now:\n${holding("capability_unrelated", "bbbb-other")}\n${holding("capability_shared", "cccc-other")}`;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, "another session holds the refused capability now, so no next fix starts");
  board = `1 claim now:\n${holding("capability_unrelated", "bbbb-other")}`;
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2, "no session holds the refused capability, though the recorded holder holds another, so one fix starts");
  assert.match(b.fixes[1].brief, /fix session 1 of 2/i);
  await refuse("capability_other", "dddd-other");
  state = JSON.parse(await readFile(join(b.dir, `${file}.json`), "utf8"));
  assert.deepEqual(state.fixes.slice(0, 2).map((fix) => ({ refused: fix.refused, refusedAt: fix.refusedAt, capability: fix.capability, holder: fix.holder })), [
    { refused: true, refusedAt: minutes(0), capability: "capability_shared", holder: "bbbb-other" },
    { refused: true, refusedAt: minutes(0), capability: "capability_other", holder: "dddd-other" },
  ]);

  board = `2 claims now:\n${holding("capability_shared", "cccc-other")}\n${holding("capability_unrelated", "dddd-other")}`;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 3, "only the latest back-off's capability holds the retry");
  assert.match(b.fixes[2].brief, /fix session 1 of 2/i);
  b.live.clear();
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 4);
  assert.match(b.fixes[3].brief, /fix session 2 of 2/i);
  assert.equal(b.questions.length, 0, "one counted fix remains until this one ends");
  b.live.clear();
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 4);
  assert.equal(b.questions.length, 1);

  const context = b.questions[0].context;
  const [counted, backedOff, extra] = context.split("Back-offs:");
  assert.equal(extra, undefined, context);
  assert.ok(backedOff, context);
  assert.match(counted, /started 2 fix sessions/);
  assert.ok(!counted.includes("Fix session 3"), counted);
  for (const log of logs.slice(0, 2)) {
    assert.ok(!counted.includes(log), counted);
    assert.ok(backedOff.includes(log), context);
  }
  for (const log of logs.slice(2)) {
    assert.ok(counted.includes(log), context);
    assert.ok(!backedOff.includes(log), context);
  }
  for (const piece of ["capability_shared", "bbbb-other", "capability_other", "dddd-other"]) assert.ok(backedOff.includes(piece), context);

  b.options.readReleases = nightly
    ? async () => ({ release, reruns: [], alarm: null, nightly: { reruns: [], alarm: null, green: true } })
    : async () => ({ release: { ...release, tag: "v0.3.1356" }, reruns: [], alarm: null });
  await watchReleases(b.options);
  await assert.rejects(readFile(join(b.dir, `${file}.json`), "utf8"), { code: "ENOENT" });
}

test("19.2 · release back-offs name each capability, holder and log apart from the counted fixes, wait while any session holds the refused capability and retry once none does, and a new release forgets the stop", async (t) => {
  await claimBackoffs(t, false);
});

test("19.2 · nightly back-offs name each capability, holder and log apart from the counted fixes, wait while any session holds the refused capability and retry once none does, and a green nightly forgets the stop", async (t) => {
  await claimBackoffs(t, true);
});

async function holderlessBackoff(t, nightly) {
  const file = nightly ? "nightly" : "release";
  const b = await box(t, { judged: nightly ? { reruns: [], alarm: null, nightly: nightlyStop } : { reruns: [], alarm } });
  let board = "No claims now.";
  b.options.storytree = async (args) => args[0] === "noticeboard" ? board : "";

  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  const args = ["release-fix", "--refused", "--capability", "capability_shared", ...(nightly ? ["--nightly"] : [])];
  assert.equal(await main(args, { dir: b.dir, home: b.dir, env: { LANES_DIR: b.dir }, now: b.options.now, out: () => {} }), 0);
  b.live.clear();
  const [recorded] = JSON.parse(await readFile(join(b.dir, `${file}.json`), "utf8")).fixes;
  assert.deepEqual([recorded.refused, recorded.capability, "holder" in recorded], [true, "capability_shared", false]);

  board = `1 claim now:\n${holding("capability_shared", "cccc-other")}`;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, "a session holds the refused capability, so no next fix starts");
  board = `1 claim now:\n${holding("capability_unrelated", "cccc-other")}`;
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2, "no session holds the refused capability, so one fix starts");
  assert.match(b.fixes[1].brief, /fix session 1 of 2/i);
}

test("19.2 · a release back-off recorded with a capability and no holder waits while any session holds it, then retries uncounted", async (t) => {
  await holderlessBackoff(t, false);
});

test("19.2 · a nightly back-off recorded with a capability and no holder waits while any session holds it, then retries uncounted", async (t) => {
  await holderlessBackoff(t, true);
});

test("19.2 · a claim on another capability does not hold the retry when its reason names the refused one or its id begins with the refused one", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm } });
  let board = "No claims now.";
  b.options.storytree = async (args) => args[0] === "noticeboard" ? board : "";

  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  assert.equal(await releaseFix(b, ["--refused", "--capability", "capability_shared", "--holder", "bbbb-other"]), 0);
  b.live.clear();

  board = `2 claims now:\n${holding("capability_unrelated", "cccc-other", "needed before capability_shared lands")}\n${holding("capability_shared_wide", "dddd-other")}`;
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2, `no session holds capability_shared, so one fix starts, with the board:\n${board}`);
  assert.match(b.fixes[1].brief, /fix session 1 of 2/i);
});

test("19.2 · a refused release fix with no stop says so and fails, and one on a stop with no fixes leaves its fixes empty", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  const lines = [];
  const out = (line) => lines.push(line);
  assert.equal(await main(["release-fix", "--refused"], { dir: b.dir, out }), 1);
  assert.deepEqual(lines, ["No release stop is recorded: nothing to attach the refusal to."]);

  await writeFile(join(b.dir, "release.json"), JSON.stringify({ stop: release.tag, fixes: [] }));
  lines.length = 0;
  assert.equal(await main(["release-fix", "--refused", "--capability", "capability_shared", "--holder", "bbbb-other"], { dir: b.dir, now: b.options.now, out }), 0);
  assert.deepEqual(lines, ["Recorded the claim refusal on the release stop: it does not count against the fix limit."]);
  assert.deepEqual(JSON.parse(await readFile(join(b.dir, "release.json"), "utf8")).fixes, []);
});

const nightlyRun = ({ id = 70, created = -400, conclusion = "failure", status = "completed" } = {}) =>
  mainRun({ id, sha: "c9", created, conclusion, status, job: "verify on macOS" });
const nightlyLook = (runs, options) => ({ reruns: [], alarm: null, nightly: judgeNightly(runs, options) });
const overAge = { now: at + 27 * 3600_000 };

async function recordNightlyFix(b, pr) {
  assert.equal(await main(["release-fix", "--pr", String(pr), "--nightly"], { dir: b.dir, home: b.dir, env: { LANES_DIR: b.dir }, now: b.options.now, out: () => {} }), 0);
  b.live.clear();
}

async function nightlyFixRecorded(t, { limit = 2 } = {}) {
  const b = await box(t, { judged: nightlyLook([nightlyRun()]) });
  const started = [], asked = [], merged = new Map();
  Object.assign(b.options, {
    limit,
    startNightly: async () => { started.push(1); },
    mergedAt: async (pr) => { asked.push(pr); return merged.get(pr); },
  });
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1);
  await recordNightlyFix(b, 88);
  return { ...b, started, asked, merged };
}

const counts = (b) => ({ nightlies: b.started.length, fixSessions: b.fixes.length, questions: b.questions.length });

test("13.4 · a nightly fix that merged after the red run was created starts one nightly on main and says so, with no second one, fix session or question while no newer nightly has ended; a green one ends the stop", async (t) => {
  const b = await nightlyFixRecorded(t, { limit: 1 });
  await writeFile(join(b.dir, "88.json"), JSON.stringify({ pr: 88 }));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 0, fixSessions: 1, questions: 0 }, "quiet while the pull request is handed over");

  await rm(join(b.dir, "88.json"));
  b.merged.set(88, minutes(-390));
  b.lines.length = 0;
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 }, b.lines.join("\n"));
  assert.deepEqual([...new Set(b.asked)], [88]);
  assert.ok(b.lines.some((line) => /\bstart/i.test(line) && /\bmain\b/.test(line)), b.lines.join("\n"));

  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 }, "later looks that still see the old red");
  b.set(nightlyLook([nightlyRun({ id: 71, created: -90, status: "in_progress", conclusion: null }), nightlyRun()]));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 }, "while the proving nightly runs");

  b.set(nightlyLook([nightlyRun({ id: 71, created: -90, conclusion: "success" }), nightlyRun()]));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 });
  await assert.rejects(readFile(join(b.dir, "nightly.json"), "utf8"), { code: "ENOENT" });
});

test("13.4 · a nightly created after the merge that ends red starts the next fix session, whose own merge is proved by one nightly too, and past the fix limit the question", async (t) => {
  const b = await nightlyFixRecorded(t, { limit: 2 });
  b.merged.set(88, minutes(-100));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 });

  const proof = nightlyRun({ id: 71, created: -90 });
  b.set(nightlyLook([proof, nightlyRun()]));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 2, questions: 0 });
  assert.match(b.fixes[1].brief, /https:\/\/ci\/run\/71/);

  await recordNightlyFix(b, 89);
  b.merged.set(89, minutes(-30));
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 2, fixSessions: 2, questions: 0 });

  b.set(nightlyLook([nightlyRun({ id: 72, created: -20 }), proof, nightlyRun()]));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 2, fixSessions: 2, questions: 1 });
  assert.equal(b.questions[0].arc, NIGHTLY_ARC);
  assert.match(b.questions[0].statement, /https:\/\/ci\/run\/72/);
});

test("13.4 · a red nightly over 26 hours old whose fix has merged starts one nightly in all, not one for its age and another for the merge", async (t) => {
  const b = await nightlyFixRecorded(t);
  b.merged.set(88, minutes(-100));
  b.set(nightlyLook([nightlyRun()], overAge));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 }, b.lines.join("\n"));
  b.set(nightlyLook([nightlyRun()]));
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 }, "the one its age started is the merge's proof");
});

test("13.4 · a merge GitHub cannot be asked about, or a nightly it refuses to start, is said and tried again at the next look, with no fix session or question meanwhile", async (t) => {
  const b = await nightlyFixRecorded(t, { limit: 1 });
  const { mergedAt, startNightly } = b.options;
  const said = async (pattern) => {
    b.lines.length = 0;
    await watchReleases(b.options);
    assert.deepEqual(counts(b), { nightlies: 0, fixSessions: 1, questions: 0 }, b.lines.join("\n"));
    assert.ok(b.lines.some((line) => pattern.test(line)), b.lines.join("\n"));
  };
  b.merged.set(88, minutes(-100));
  b.options.mergedAt = async () => { throw new Error("HTTP 502: Bad Gateway"); };
  await said(/HTTP 502: Bad Gateway/);
  await said(/HTTP 502: Bad Gateway/);
  b.options.mergedAt = mergedAt;
  b.options.startNightly = async () => { throw new Error("HTTP 403: Resource not accessible"); };
  await said(/HTTP 403: Resource not accessible/);
  await said(/HTTP 403: Resource not accessible/);
  b.options.startNightly = startNightly;
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.deepEqual(counts(b), { nightlies: 1, fixSessions: 1, questions: 0 });

  const old = await nightlyFixRecorded(t, { limit: 1 });
  const start = old.options.startNightly;
  old.merged.set(88, minutes(-100));
  old.set(nightlyLook([nightlyRun()], overAge));
  old.options.startNightly = async () => { throw new Error("HTTP 403: Resource not accessible"); };
  await watchReleases(old.options);
  assert.deepEqual(counts(old), { nightlies: 0, fixSessions: 1, questions: 0 }, old.lines.join("\n"));
  old.options.startNightly = start;
  old.set(nightlyLook([nightlyRun()]));
  await watchReleases(old.options);
  await watchReleases(old.options);
  assert.deepEqual(counts(old), { nightlies: 1, fixSessions: 1, questions: 0 }, "a refused start for its age proves nothing");
});

test("13.4 · a nightly fix pull request that did not merge, or merged before the red run was created, starts the next fix session with no nightly", async (t) => {
  for (const [merged, what] of [[undefined, "not merged"], [minutes(-401), "merged before the red run was created"]]) {
    const b = await nightlyFixRecorded(t);
    b.merged.set(88, merged);
    await watchReleases(b.options);
    assert.deepEqual(counts(b), { nightlies: 0, fixSessions: 2, questions: 0 }, what);
    assert.deepEqual([...new Set(b.asked)], [88], what);
  }
});

test("13.4 · the watcher reads when a fix pull request merged from GitHub: the time it merged, nothing when it has not, and an error when GitHub cannot be asked", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  const calls = [];
  let answer = async () => ({ stdout: JSON.stringify({ number: 88, state: "closed", merged_at: "2026-10-13T10:20:00Z" }) });
  const watcher = boxDefaults({ home: b.dir, env: { LANES_DIR: b.dir }, exec: async (...call) => { calls.push(call); return answer(); } });
  assert.equal(typeof watcher.mergedAt, "function", "the box gives the watcher a way to ask when a pull request merged");
  assert.equal(await watcher.mergedAt(88), "2026-10-13T10:20:00Z");
  assert.deepEqual(calls.map(([command, args]) => [command, ...args]), [["gh", "api", `repos/${HOME}/pulls/88`]]);
  answer = async () => ({ stdout: JSON.stringify({ number: 88, state: "closed", merged_at: null }) });
  assert.equal(await watcher.mergedAt(88), undefined);
  answer = async () => { throw new Error("HTTP 502: Bad Gateway"); };
  await assert.rejects(watcher.mergedAt(88), /HTTP 502: Bad Gateway/);
});

const WEEK_ARC = "arc_c1d6a5bcc2ae";
const nightlyJob = (name, more = {}) => ({ name, conclusion: "failure", steps: 9, runner: "GitHub Actions 3", ...more });
const ghNightly = ({ id, created = -400, conclusion = "failure", status = "completed", attempt = 1 }) => ({ id, head_sha: "c9abcdef0",
  created_at: minutes(created), updated_at: minutes(created + 20), status, conclusion: status === "completed" ? conclusion : null,
  run_attempt: attempt, html_url: `https://ci/run/${id}`, repository: { full_name: "storytree-ai/storytree" } });
const weekLine = (text) => `the real app, a week behind\tOpen the real app a week behind\t2026-12-29T16:51:30.5726703Z check-week-behind: ${text}`;

function threeNightlies(b) {
  const hub = { now: at, mac: [ghNightly({ id: 70, conclusion: "success" })], week: [ghNightly({ id: 80 })], captures: [ghNightly({ id: 90, conclusion: "success" })], jobs: {}, logs: {}, asked: [] };
  const read = {
    json: async (path) => {
      hub.asked.push(path);
      if (path.endsWith("releases/latest")) return { tag_name: release.tag, target_commitish: release.sha, published_at: release.at };
      if (path.includes("/macos-nightly.yml/runs")) return { workflow_runs: hub.mac };
      if (path.includes("/week-behind-nightly.yml/runs")) return { workflow_runs: hub.week };
      if (path.includes("/captures-nightly.yml/runs")) return { workflow_runs: hub.captures };
      return { workflow_runs: [] };
    },
    jobs: async (one) => hub.jobs[one.id] ?? [nightlyJob(one.id < 80 ? "verify on macOS" : "the real app, a week behind")],
    log: async (one) => hub.logs[one.id] ?? "",
  };
  hub.look = () => releasesOnGitHub({ repo: "/srv/shop", now: () => hub.now, read });
  b.options.readReleases = hub.look;
  return hub;
}

async function weekBox(t) {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  return { b, hub: threeNightlies(b) };
}

const releaseFix = (b, args, out = () => {}) => main(["release-fix", ...args], { dir: b.dir, home: b.dir, env: { LANES_DIR: b.dir }, now: b.options.now, out });
const stopRecord = async (b, stop) => JSON.parse(await readFile(join(b.dir, `${stop}.json`), "utf8"));
const noRecord = (b, stop) => assert.rejects(readFile(join(b.dir, `${stop}.json`), "utf8"), { code: "ENOENT" }, `${stop}.json`);

test("13.5 · a red week-behind nightly on main is rerun when only the runner failed it, else gets one fix session at a time on a stop of its own, then the owner on its arc", async (t) => {
  const { b, hub } = await weekBox(t);
  hub.jobs[80] = [nightlyJob("the real app, a week behind", { conclusion: "cancelled", steps: 0, runner: "" })];
  await watchReleases(b.options);
  assert.ok(hub.asked.some((path) => /actions\/workflows\/week-behind-nightly\.yml\/runs\?branch=main&per_page=5$/.test(path)), hub.asked.join(", "));
  assert.deepEqual(b.reruns, [80]);
  assert.equal(b.fixes.length, 0, "a runner fault is rerun, not fixed");

  delete hub.jobs[80];
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, b.lines.join("\n"));
  assert.deepEqual(b.reruns, [80], "a code red is not rerun");
  const brief = b.fixes[0].brief;
  for (const said of ["https://ci/run/80", "the real app, a week behind", "c9abcdef", WEEK_ARC, "week-behind nightly",
    "release-fix --pr <pr> --nightly week-behind", "release-fix --question <question> --nightly week-behind"]) assert.ok(brief.includes(said), `${said}\n${brief}`);
  assert.doesNotMatch(brief, /macOS|arc_cc24a908a339/);
  const name = /session name "([^"]+)"/.exec(brief)[1];
  assert.match(name, /week-behind/i);
  assert.ok(name.length <= 40, `${name} is ${name.length} characters`);
  await noRecord(b, "nightly");
  await noRecord(b, "release");
  assert.equal((await stopRecord(b, "week-behind")).fixes.length, 1);

  b.live.clear();
  assert.equal(await releaseFix(b, ["--pr", "88", "--nightly", "week-behind"]), 0);
  await writeFile(join(b.dir, "88.json"), JSON.stringify({ pr: 88 }));
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, "none while its pull request is handed over");
  await rm(join(b.dir, "88.json"));
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  b.live.clear();
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  assert.equal(b.questions.length, 1);
  assert.equal(b.questions[0].arc, WEEK_ARC);
  assert.match(b.questions[0].title, /week-behind/i);
  assert.match(b.questions[0].statement, /https:\/\/ci\/run\/80/);
  assert.doesNotMatch(JSON.stringify(b.questions[0]), /macOS/);
});

test("13.5 · a green week-behind nightly ends its own stop and no other, and a green macOS nightly only its own", async (t) => {
  const { b, hub } = await weekBox(t);
  const red = { mac: ghNightly({ id: 70 }), week: ghNightly({ id: 80 }) };
  const green = { mac: ghNightly({ id: 71, created: -300, conclusion: "success" }), week: ghNightly({ id: 81, created: -300, conclusion: "success" }) };
  hub.mac = [red.mac];
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2, `each red nightly has its own fix session\n${b.lines.join("\n")}`);
  assert.deepEqual([(await stopRecord(b, "nightly")).fixes[0].run, (await stopRecord(b, "week-behind")).fixes[0].run], [70, 80]);

  hub.week = [green.week, red.week];
  await watchReleases(b.options);
  await noRecord(b, "week-behind");
  assert.equal((await stopRecord(b, "nightly")).fixes.length, 1);
  assert.ok(b.lines.some((line) => /week-behind nightly is green/.test(line)), b.lines.join("\n"));
  assert.ok(!b.lines.some((line) => /macOS nightly is green/.test(line)), b.lines.join("\n"));

  hub.week = [red.week];
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 3);
  hub.mac = [green.mac, red.mac];
  await watchReleases(b.options);
  await noRecord(b, "nightly");
  assert.equal((await stopRecord(b, "week-behind")).fixes.length, 1);
});

test("13.6 · a week-behind nightly that has not run on main in 26 hours, or ever, is said and started by the watcher, once, and is no red", async (t) => {
  const { b, hub } = await weekBox(t);
  const calls = [];
  let refused = false;
  b.options.startNightly = boxDefaults({ home: b.dir, env: { LANES_DIR: b.dir }, exec: async (command, args) => {
    calls.push([command, ...args]);
    if (refused) throw new Error("HTTP 403: Resource not accessible");
    return { stdout: "" };
  } }).startNightly;
  const start = ["gh", "workflow", "run", "week-behind-nightly.yml", "--ref", "main", "-R", HOME];

  hub.week = [];
  await watchReleases(b.options);
  assert.deepEqual(calls, [start], b.lines.join("\n"));
  assert.ok(b.lines.some((line) => /no week-behind nightly run on main: started one on main/.test(line)), b.lines.join("\n"));

  const hours = (n) => at + n * 3600_000;
  const last = ghNightly({ id: 80, created: 0, conclusion: "success" });
  hub.week = [last];
  hub.mac = [ghNightly({ id: 70, created: 24 * 60, conclusion: "success" })];
  hub.captures = [ghNightly({ id: 90, created: 24 * 60, conclusion: "success" })];
  hub.now = hours(25.9);
  await watchReleases(b.options);
  assert.equal(calls.length, 1, "not yet 26 hours old");
  hub.now = hours(27);
  b.lines.length = 0;
  await watchReleases(b.options);
  assert.deepEqual(calls, [start, start]);
  assert.ok(b.lines.some((line) => /week-behind nightly, run 80, began 2026-10-13 12:00Z.*started one on main/.test(line)), b.lines.join("\n"));
  hub.week = [ghNightly({ id: 81, created: 27 * 60, status: "queued" }), last];
  hub.now = hours(27.1);
  await watchReleases(b.options);
  assert.equal(calls.length, 2, "the one it started is main's newest, so no second");

  hub.week = [last];
  refused = true;
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.deepEqual(calls.slice(2), [start, start], "a refused start is tried again");
  assert.ok(b.lines.some((line) => /starting one was refused \(HTTP 403/.test(line)), b.lines.join("\n"));
  assert.deepEqual([b.fixes.length, b.questions.length], [0, 0], "a missing nightly is no red");
});

test("13.4 · a week-behind fix merged after its red run began is proved by one week-behind nightly on main before another fix session", async (t) => {
  const { b, hub } = await weekBox(t);
  const started = [];
  b.options.startNightly = async (nightly) => { started.push(nightly?.workflow ?? "macos-nightly.yml"); };
  b.options.mergedAt = async (pr) => (pr === 88 ? minutes(-390) : undefined);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, b.lines.join("\n"));
  b.live.clear();
  assert.equal(await releaseFix(b, ["--pr", "88", "--nightly", "week-behind"]), 0);

  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.deepEqual(started, ["week-behind-nightly.yml"], b.lines.join("\n"));
  assert.deepEqual([b.fixes.length, b.questions.length], [1, 0]);

  hub.week = [ghNightly({ id: 81, created: -90 }), ...hub.week];
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  assert.match(b.fixes[1].brief, /https:\/\/ci\/run\/81/);
  assert.equal(started.length, 1);
});

test("13.3 · the week-behind stop's question carries what each of its fix sessions found, and the latest next step, on its own arc", async (t) => {
  const { b } = await weekBox(t);
  const startFix = b.options.startFix;
  b.options.startFix = async (fix) => {
    const path = /`([^`\n]+week-behind-fix-[^`\n]+-findings\.json)`/.exec(fix.brief)?.[1];
    assert.ok(path?.startsWith(`${b.dir}${sep}`), fix.brief);
    await writeFile(path, JSON.stringify({ failed: `failed-${fix.n}`, tried: `tried-${fix.n}`, found: `found-${fix.n}`, left: `left-${fix.n}`, next: `next-${fix.n}` }));
    return startFix(fix);
  };
  for (let i = 0; i < 4; i++) { await watchReleases(b.options); b.live.clear(); }
  assert.equal(b.fixes.length, 2, b.lines.join("\n"));
  assert.equal(b.questions.length, 1);
  const [question] = b.questions;
  assert.equal(question.arc, WEEK_ARC);
  assert.match(question.context, /What failed: failed-2\./);
  for (const n of [1, 2]) assert.ok(question.context.includes(`Fix session ${n}: tried tried-${n}; found found-${n}; left left-${n}.`), question.context);
  assert.equal(question.recommendation, "Non-binding, from fix session 2: next-2");
});

test("13.7 · a week-behind fix brief and owner question quote the check's verdict lines from the failing log, or the brief says the run ended before one, and says how a fix is proved", async (t) => {
  const verdicts = [
    "did not finish loading: the new story and the new session never showed within 180 s",
    "error: the page said: Something went wrong",
    "error: the app logged: Error: the reading was refused",
    "memory: the app's processes peaked at 1947 MB together, over the limit of 1640 MB",
    "never behind: the first start kept no reading far enough back, so the second had nothing to catch up",
    "no memory reading: the app's processes were never read, so their peak is unknown",
  ];
  const progress = ["the first opening kept its reading up to line 12; the log now ends at line 20453",
    "the second opening, a week behind, peaked at 1947 MB", "failed; what it saw is in /home/runner/work/_temp/week-behind"];
  const logOf = (lines) => ["the real app, a week behind\tOpen the real app a week behind\t2026-12-29T16:49:02.1Z ##[group]Run xvfb-run -a node --import tsx apps/desktop/check-week-behind.mjs",
    ...[...progress.slice(0, 2), ...lines, progress[2]].map(weekLine)].join("\n");

  const { b, hub } = await weekBox(t);
  b.options.limit = 1;
  hub.logs[80] = logOf(verdicts);
  assert.deepEqual((await hub.look())["week-behind"]?.alarm?.run.failed, verdicts);
  await watchReleases(b.options);
  b.live.clear();
  await watchReleases(b.options);
  assert.deepEqual([b.fixes.length, b.questions.length], [1, 1], b.lines.join("\n"));
  for (const line of verdicts) {
    assert.ok(b.fixes[0].brief.includes(line), `the brief quotes "${line}"\n${b.fixes[0].brief}`);
    assert.ok(b.questions[0].statement.includes(line), `the question quotes "${line}"\n${b.questions[0].statement}`);
  }
  for (const line of progress) assert.ok(!`${b.fixes[0].brief}${b.questions[0].statement}`.includes(line), line);

  hub.logs[80] = logOf([verdicts[3]]);
  hub.week = [ghNightly({ id: 80, attempt: RUNNER_ATTEMPTS })];
  assert.deepEqual((await hub.look())["week-behind"]?.alarm?.run.failed, [verdicts[3]], "a red past the runner's reruns is read too");

  const early = await weekBox(t);
  early.hub.logs[80] = "the real app, a week behind\tRun pnpm install --frozen-lockfile\t2026-12-29T16:49:02.1Z ERR_PNPM_FETCH_502";
  assert.deepEqual((await early.hub.look())["week-behind"]?.alarm?.run.failed, []);
  await watchReleases(early.b.options);
  assert.equal(early.b.fixes.length, 1);
  const brief = early.b.fixes[0].brief.replace(/\s+/g, " ");
  assert.match(brief, /ended before [^.]*verdict/i);
  for (const says of [/\bapp\b[^.]*\ba week behind\b[^.]*\bnot finish loading\b[^.]*\berror\b[^.]*\btoo much memory\b/i,
    /gh workflow run week-behind-nightly\.yml --ref <(your )?branch>/,
    /memory limit/i, /without new readings from GitHub's runner/i, /\bsource\b/i,
    /(the reason|why) [^.]*(not pass|fail)/i, /\b(options|choose)\b/i]) assert.match(brief, says);
});

test("13.7 · when the failing run's log cannot be read, the week-behind brief and question say so and not that the run ended before a verdict, and a later look that reads it carries the verdict lines", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  b.options.limit = 1;
  const verdict = "memory: the app's processes peaked at 1947 MB together, over the limit of 1640 MB";
  const job = { id: 1, name: "the real app, a week behind", conclusion: "failure", runner_name: "GitHub Actions 4",
    steps: [{ name: "Open the real app a week behind", conclusion: "failure" }] };
  let readable = false;
  const gh = async (args) => {
    if (args[0] === "run" && args[1] === "view") {
      if (!readable) throw new Error("HTTP 502: Bad Gateway");
      return { stdout: weekLine(verdict) };
    }
    const path = args[1];
    const said = path.endsWith("releases/latest") ? { tag_name: release.tag, target_commitish: release.sha, published_at: release.at }
      : path.includes("/actions/runs/9101/jobs") ? { jobs: [job] }
        : path.includes("/week-behind-nightly.yml/runs") ? { workflow_runs: [ghNightly({ id: 9101 })] } : { workflow_runs: [] };
    return { stdout: JSON.stringify(said) };
  };
  const look = () => releasesOnGitHub({ repo: join(b.dir, "no-checkout"), now: () => at, gh });
  assert.equal((await look())["week-behind"]?.alarm?.run.failed, null, "the log was not read");

  b.options.readReleases = look;
  await watchReleases(b.options);
  b.live.clear();
  await watchReleases(b.options);
  assert.deepEqual([b.fixes.length, b.questions.length], [1, 1], b.lines.join("\n"));
  for (const text of [b.fixes[0].brief, b.questions[0].statement].map((said) => said.replace(/\s+/g, " "))) {
    assert.match(text, /\blog\b[^.]*could not be read|could not read [^.]*\blog\b/i);
    assert.doesNotMatch(text, /ended before [^.]*verdict/i);
  }

  readable = true;
  assert.deepEqual((await look())["week-behind"]?.alarm?.run.failed, [verdict], "a failed read is not remembered");
});

test("19.2 · --nightly alone records on the macOS stop and a name after it on that nightly's, and a name no nightly has is refused and recorded nowhere", async (t) => {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  const stops = ["release", "nightly", "week-behind", "captures"];
  for (const stop of stops) await writeFile(join(b.dir, `${stop}.json`), JSON.stringify({ stop, fixes: [{ pid: 1 }] }));
  const lines = [];
  const out = (line) => lines.push(line);
  const all = () => Promise.all(stops.map((stop) => stopRecord(b, stop)));
  const claim = ["--capability", "capability_shared", "--holder", "bbbb-other"];

  assert.equal(await releaseFix(b, ["--pr", "88", "--nightly", "week-behind"], out), 0);
  assert.equal(await releaseFix(b, ["--question", "question_q", "--nightly", "week-behind"], out), 0);
  assert.equal(await releaseFix(b, ["--refused", "--nightly", "week-behind", ...claim], out), 0);
  let [releaseStop, mac, week] = await all();
  assert.deepEqual([week.pr, week.question, week.fixes[0].refused, week.fixes[0].capability, week.fixes[0].holder],
    [88, "question_q", true, "capability_shared", "bbbb-other"], lines.join("\n"));
  assert.deepEqual([releaseStop, mac], [{ stop: "release", fixes: [{ pid: 1 }] }, { stop: "nightly", fixes: [{ pid: 1 }] }]);

  assert.equal(await releaseFix(b, ["--refused", "--nightly", ...claim], out), 0);
  assert.equal((await stopRecord(b, "nightly")).fixes[0].refused, true, "another flag after --nightly is no name");

  const others = await all();
  assert.equal(await releaseFix(b, ["--pr", "91", "--nightly", "captures"], out), 0, lines.join("\n"));
  assert.equal(await releaseFix(b, ["--question", "question_c", "--nightly", "captures"], out), 0, lines.join("\n"));
  assert.equal(await releaseFix(b, ["--refused", "--nightly", "captures", ...claim], out), 0, lines.join("\n"));
  const captures = await stopRecord(b, "captures");
  assert.deepEqual([captures.pr, captures.question, captures.fixes[0].refused, captures.fixes[0].capability, captures.fixes[0].holder],
    [91, "question_c", true, "capability_shared", "bbbb-other"], lines.join("\n"));
  assert.deepEqual((await all()).slice(0, 3), others.slice(0, 3), "--nightly captures records on no other stop");

  const before = await all();
  for (const args of [["--pr", "90", "--nightly", "windows"], ["--question", "question_z", "--nightly", "windows"], ["--refused", "--nightly", "windows", ...claim]]) {
    lines.length = 0;
    assert.equal(await releaseFix(b, args, out), 2, `${args.join(" ")}: ${lines.join("\n")}`);
    assert.match(lines.join("\n"), /"windows"/);
    assert.deepEqual(await all(), before, args.join(" "));
  }

  const { b: weekly } = await weekBox(t);
  await watchReleases(weekly.options);
  assert.equal(weekly.fixes.length, 1, weekly.lines.join("\n"));
  assert.ok(weekly.fixes[0].brief.includes("release-fix --refused --capability <capability> --holder <session> --nightly week-behind"), weekly.fixes[0].brief);
});

const OWN_NOTES_ARC = "arc_505293b9310c";
const shard = (n, more = {}) => nightlyJob(`captures, shard ${n} of 6`, { failed: `Run pnpm captures:run --shard=${n}/6`, ...more });
const shardLine = (n, text) => `captures, shard ${n} of 6\tRun pnpm captures:run --shard=${n}/6\t2026-12-29T12:58:36.3389994Z ${text}`;
const shardLog = (n, failures) => [
  "passed packages/map-renderer/testing/view/gate-ring/capture.mjs (12 s)",
  ...failures.map(([script]) => `failed ${script} (31 s)`),
  `${failures.length} of 7 capture runs failed:`,
  ...failures.map(([script, error]) => `  ${script}: ${error}`),
  " ELIFECYCLE  Command failed with exit code 1.",
  "##[error]Process completed with exit code 1.",
].map((text) => shardLine(n, text)).join("\n");
const CRASH = "browserType.launch: Target page, context or browser has been closed (signal=SIGSEGV)";
const crash = (name) => [`packages/map-renderer/testing/view/${name}/capture.mjs`, CRASH];
const broken = ["packages/map-renderer/testing/view/sheet-navigation/proof.mjs", "TypeError: Cannot read properties of undefined (reading 'length')"];

test("13.8 · a red captures shard is rerun when no runner took it or every capture it names is a browser crashed at launch, a bounded number of times, and a crash beside any other failure, or a red naming no capture, is not", async (t) => {
  const look = async (jobs, log = "", attempt = 1) => {
    const { hub } = await weekBox(t);
    hub.captures = [ghNightly({ id: 90, attempt })];
    hub.jobs[90] = jobs;
    hub.logs[90] = log;
    const judged = (await hub.look()).captures;
    assert.ok(hub.asked.some((path) => /actions\/workflows\/captures-nightly\.yml\/runs\?branch=main&per_page=5$/.test(path)), hub.asked.join(", "));
    return { reruns: judged?.reruns.map((rerun) => rerun.run.id), alarm: judged?.alarm?.run.id };
  };
  const rerun = { reruns: [90], alarm: undefined };
  const code = { reruns: [], alarm: 90 };
  const green = shard(1, { conclusion: "success" });
  const unrun = shard(4, { conclusion: "cancelled", steps: 0, runner: "", failed: undefined });

  assert.deepEqual(await look([green, unrun]), rerun, "no runner took the shard");
  const crashes = [shardLog(5, [crash("chart-lanes"), crash("gate-ring")]), shardLog(6, [crash("sea-lanes")])].join("\n");
  assert.deepEqual(await look([green, shard(5), shard(6)], crashes), rerun, "every capture named is a crash at launch");
  for (const [what, failures] of [
    ["a crash named before a failure", [crash("sea-lanes"), broken]],
    ["a crash named after a failure", [broken, crash("sea-lanes")]],
    ["a launch that failed with no crash", [crash("sea-lanes"), [broken[0], "browserType.launch: Executable doesn't exist at /opt/chrome"]]],
  ]) assert.deepEqual(await look([green, shard(6)], shardLog(6, failures)), code, what);
  assert.deepEqual(await look([shard(5), shard(6)], [shardLog(5, [crash("chart-lanes")]), shardLog(6, [broken])].join("\n")), code, "a crash in one shard, a failure in another");
  const install = "captures, shard 2 of 6\tRun pnpm install --frozen-lockfile\t2026-12-29T12:51:30.0000000Z ERR_PNPM_FETCH_502";
  assert.deepEqual(await look([green, shard(2, { failed: "Run pnpm install --frozen-lockfile" })], install), code, "a red shard that names no capture");
  assert.deepEqual(await look([shard(6)], shardLog(6, [crash("sea-lanes")]), RUNNER_ATTEMPTS), code, "past the runner's reruns");
});

test("13.8 · a red captures nightly gets one fix session at a time on a stop of its own, then the owner on the own-notes arc", async (t) => {
  const { b, hub } = await weekBox(t);
  hub.week = [ghNightly({ id: 80, conclusion: "success" })];
  hub.captures = [ghNightly({ id: 90 })];
  hub.jobs[90] = [shard(6)];
  hub.logs[90] = shardLog(6, [broken]);
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, b.lines.join("\n"));
  assert.deepEqual(b.reruns, [], "a code red is not rerun");
  const brief = b.fixes[0].brief;
  for (const said of ["https://ci/run/90", "captures, shard 6 of 6", "c9abcdef", OWN_NOTES_ARC, "captures nightly",
    "release-fix --pr <pr> --nightly captures", "release-fix --question <question> --nightly captures",
    "release-fix --refused --capability <capability> --holder <session> --nightly captures"]) assert.ok(brief.includes(said), `${said}\n${brief}`);
  assert.doesNotMatch(brief, /macOS|week-behind|arc_cc24a908a339|arc_c1d6a5bcc2ae/);
  const name = /session name "([^"]+)"/.exec(brief)[1];
  assert.match(name, /captures/i);
  assert.ok(name.length <= 40, `${name} is ${name.length} characters`);
  for (const stop of ["release", "nightly", "week-behind"]) await noRecord(b, stop);
  assert.equal((await stopRecord(b, "captures")).fixes.length, 1);

  b.live.clear();
  assert.equal(await releaseFix(b, ["--pr", "88", "--nightly", "captures"]), 0);
  await writeFile(join(b.dir, "88.json"), JSON.stringify({ pr: 88 }));
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, "none while its pull request is handed over");
  await rm(join(b.dir, "88.json"));
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  b.live.clear();
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  assert.equal(b.questions.length, 1);
  assert.equal(b.questions[0].arc, OWN_NOTES_ARC);
  assert.match(b.questions[0].title, /captures nightly/i);
  assert.match(b.questions[0].statement, /https:\/\/ci\/run\/90/);
  assert.doesNotMatch(JSON.stringify(b.questions[0]), /macOS|week-behind/);
});

test("13.8 · a green captures nightly ends its own stop and no other, and no other nightly's green ends it", async (t) => {
  const { b, hub } = await weekBox(t);
  const red = { mac: ghNightly({ id: 70 }), week: ghNightly({ id: 80 }), captures: ghNightly({ id: 90 }) };
  const green = (id) => ghNightly({ id, created: -300, conclusion: "success" });
  hub.mac = [red.mac];
  hub.captures = [red.captures];
  hub.jobs[90] = [shard(6)];
  hub.logs[90] = shardLog(6, [broken]);
  const fixed = async () => Object.fromEntries(await Promise.all(["nightly", "week-behind", "captures"].map(async (stop) =>
    [stop, await stopRecord(b, stop).then((record) => record.fixes.map((fix) => fix.run), () => null)])));
  await watchReleases(b.options);
  assert.deepEqual(await fixed(), { nightly: [70], "week-behind": [80], captures: [90] }, b.lines.join("\n"));

  hub.captures = [green(91), red.captures];
  await watchReleases(b.options);
  assert.deepEqual(await fixed(), { nightly: [70], "week-behind": [80], captures: null });
  assert.ok(b.lines.some((line) => /captures nightly is green/.test(line)), b.lines.join("\n"));
  assert.ok(!b.lines.some((line) => /(macOS|week-behind) nightly is green/.test(line)), b.lines.join("\n"));

  hub.captures = [red.captures];
  await watchReleases(b.options);
  hub.mac = [green(71), red.mac];
  hub.week = [green(81), red.week];
  await watchReleases(b.options);
  assert.deepEqual(await fixed(), { nightly: null, "week-behind": null, captures: [90] }, b.lines.join("\n"));
});

test("13.4 · a captures fix merged after its red run began is proved by one captures nightly on main before another fix session", async (t) => {
  const { b, hub } = await weekBox(t);
  hub.week = [ghNightly({ id: 80, conclusion: "success" })];
  hub.captures = [ghNightly({ id: 90 })];
  hub.jobs[90] = hub.jobs[91] = [shard(6)];
  hub.logs[90] = hub.logs[91] = shardLog(6, [broken]);
  const started = [];
  b.options.startNightly = async (nightly) => { started.push(nightly?.workflow ?? "macos-nightly.yml"); };
  b.options.mergedAt = async (pr) => (pr === 88 ? minutes(-390) : undefined);
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, b.lines.join("\n"));
  b.live.clear();
  assert.equal(await releaseFix(b, ["--pr", "88", "--nightly", "captures"]), 0);

  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.deepEqual(started, ["captures-nightly.yml"], b.lines.join("\n"));
  assert.deepEqual([b.fixes.length, b.questions.length], [1, 0]);

  hub.captures = [ghNightly({ id: 91, created: -90 }), ...hub.captures];
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 2);
  assert.match(b.fixes[1].brief, /https:\/\/ci\/run\/91/);
  assert.equal(started.length, 1);
});

test("13.9 · a captures nightly that has not run on main in 30 hours, or ever, is said and started by the watcher, once, and is no red", async (t) => {
  const { b, hub } = await weekBox(t);
  hub.week = [ghNightly({ id: 80, conclusion: "success" })];
  const calls = [];
  let refused = false;
  b.options.startNightly = boxDefaults({ home: b.dir, env: { LANES_DIR: b.dir }, exec: async (command, args) => {
    calls.push([command, ...args]);
    if (refused) throw new Error("HTTP 403: Resource not accessible");
    return { stdout: "" };
  } }).startNightly;
  const start = ["gh", "workflow", "run", "captures-nightly.yml", "--ref", "main", "-R", HOME];

  hub.captures = [];
  await watchReleases(b.options);
  assert.deepEqual(calls, [start], b.lines.join("\n"));
  assert.ok(b.lines.some((line) => /no captures nightly run on main: started one on main/.test(line)), b.lines.join("\n"));

  const hours = (n) => at + n * 3600_000;
  const last = ghNightly({ id: 90, created: 0, conclusion: "success" });
  const others = () => {
    const created = (hub.now - at) / 60_000 - 60;
    hub.mac = [ghNightly({ id: 70, created, conclusion: "success" })];
    hub.week = [ghNightly({ id: 80, created, conclusion: "success" })];
  };
  hub.captures = [last];
  for (const age of [27, 29.9]) {
    hub.now = hours(age);
    others();
    await watchReleases(b.options);
    assert.equal(calls.length, 1, `not yet 30 hours old at ${age}`);
  }
  hub.now = hours(30.1);
  others();
  b.lines.length = 0;
  await watchReleases(b.options);
  assert.deepEqual(calls, [start, start]);
  assert.ok(b.lines.some((line) => /captures nightly, run 90, began 2026-10-13 12:00Z, over 30 hours ago: started one on main/.test(line)), b.lines.join("\n"));
  hub.captures = [ghNightly({ id: 91, created: 30 * 60, status: "queued" }), last];
  hub.now = hours(30.2);
  others();
  await watchReleases(b.options);
  assert.equal(calls.length, 2, "the one it started is main's newest, so no second");

  hub.captures = [last];
  refused = true;
  await watchReleases(b.options);
  await watchReleases(b.options);
  assert.deepEqual(calls.slice(2), [start, start], "a refused start is tried again");
  assert.ok(b.lines.some((line) => /captures nightly.*starting one was refused \(HTTP 403/.test(line)), b.lines.join("\n"));
  assert.deepEqual([b.fixes.length, b.questions.length], [0, 0], "a missing nightly is no red");
});

test("13.10 · a captures fix brief and owner question name every failed capture of every red shard, and a shard naming none with how it ended and at which step, and the brief says how a fix is proved", async (t) => {
  const two = [["packages/app/testing/view/updates-at-rest/capture.mjs", "Error: no road on The library"],
    ["packages/arc-surface/testing/at-rest/capture.mjs", "timed out after 900 s"]];
  const five = [crash("chart-lanes")];
  const named = [[2, two], [5, five], [6, [broken]]].flatMap(([n, failures]) => failures.map(([script, error]) => `captures, shard ${n} of 6: ${script}: ${error}`));

  const { b, hub } = await weekBox(t);
  b.options.limit = 1;
  hub.week = [ghNightly({ id: 80, conclusion: "success" })];
  hub.captures = [ghNightly({ id: 90 })];
  hub.jobs[90] = [shard(1, { conclusion: "success" }), shard(2), shard(3, { conclusion: "cancelled", failed: undefined }),
    shard(4, { failed: "Run pnpm install --frozen-lockfile" }), shard(5), shard(6)];
  hub.logs[90] = [shardLog(2, two), "captures, shard 4 of 6\tRun pnpm install --frozen-lockfile\t2026-12-29T12:51:30.0000000Z ERR_PNPM_FETCH_502",
    shardLog(5, five), shardLog(6, [broken])].join("\n");

  await watchReleases(b.options);
  b.live.clear();
  await watchReleases(b.options);
  assert.deepEqual([b.fixes.length, b.questions.length], [1, 1], b.lines.join("\n"));
  for (const [what, text] of [["brief", b.fixes[0].brief], ["question", b.questions[0].statement]]) {
    for (const line of named) assert.ok(text.includes(line), `the ${what} quotes "${line}"\n${text}`);
    const about = (n) => text.split("\n").filter((line) => line.includes(`captures, shard ${n} of 6`)).join("\n");
    assert.match(about(3), /\bcancelled\b/, `the ${what} says how shard 3 ended\n${text}`);
    assert.match(about(4), /\bfail(ure|ed)\b/, `the ${what} says how shard 4 ended\n${text}`);
    assert.match(about(4), /Run pnpm install --frozen-lockfile/, `the ${what} says which step shard 4 failed at\n${text}`);
    assert.doesNotMatch(text, /captures, shard 1 of 6|passed packages|ELIFECYCLE|Process completed|\d of 7 capture runs failed/, what);
  }

  const brief = b.fixes[0].brief.replace(/\s+/g, " ");
  for (const says of [
    /\b(every|each)\b[^.]*\bbuild\b[^.]*\bscripts?\b/i,
    /\bfirst error\b/i,
    /checks out main\b[^.]*\bbranch\b[^.]*\bproves? nothing\b/i,
    /packages\/repo-checks\/src\/capture-runs\/capture-runs\.json/,
    /no storytree can be reached/i,
    /STORYTREE_HOME\b[^.]*\bnew\b[^.]*\bempty\b[^.]*\bfolder\b/,
    /\bempty value\b[^.]*\bunset\b[^.]*\breal library\b/i,
    /\b(no|never)\b.{0,60}\bcapture\b.{0,200}\b(without asking|unless .{0,60}\bowner\b)/i,
    /\barc that owns what failed\b[^.]*\bnew arc\b/i,
    /(the reason|why) [^.]*(not pass|fail)/i,
    /\b(options|choose)\b/i,
  ]) assert.match(brief, says);
  assert.doesNotMatch(brief, /--ref <(your )?branch>/);
  assert.doesNotMatch(brief, /arc_505293b9310c when none does/);
});

const published = mainRun({ id: 1, sha: "c0", created: -20 });
const redAttempt = (id, created, more) => ({ ...attempt({ id, created, attempt: 2 }), ...more });
const redMain = (id, sha, created) => mainRun({ id, sha, created, conclusion: "failure", attempt: 2 });
const twoReds = { attempts: [redAttempt(50, 25), redAttempt(40, 10)], main: [published] };

async function releaseFixRecorded(t, { world = twoReds, limit = 2, now = 40 } = {}) {
  const b = await box(t, { judged: { reruns: [], alarm: null } });
  let minute = now, look = world;
  const merged = new Map(), asked = [], nightlies = [];
  Object.assign(b.options, {
    limit,
    now: () => at + minute * 60_000,
    readReleases: async () => ({ release, ...judge({ ...look, now: minute }) }),
    mergedAt: async (pr) => { asked.push(pr); return merged.get(pr); },
    startNightly: async () => { nightlies.push(1); },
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
  return { ...b, merged, asked, nightlies, record, lookAt, counts };
}

test("19.4 · a release fix that merged after the alarm's run was created is waited for: no fix session, no question and no rerun and no nightly, said once across looks, until a new release ends the stop", async (t) => {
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
    assert.deepEqual([f.reruns, f.nightlies], [[], []], "it starts nothing itself");

    f.options.readReleases = async () => ({ release: { ...release, tag: "v0.3.1356" }, reruns: [], alarm: null });
    await f.lookAt(130);
    await assert.rejects(readFile(join(f.dir, "release.json"), "utf8"), { code: "ENOENT" });
  }
});

test("19.4 · whichever release alarm stands, a run it names from before the merge starts no fix session, and the first main CI run or release attempt it names from after the merge starts one", async (t) => {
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

test("19.4 · once 2 hours have passed since the merge the same old run starts the next fix session, whose own merge is waited for too, and past the fix limit the question", async (t) => {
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

test("19.4 · a release fix whose merge GitHub cannot be asked about is said and asked again at each look, with no fix session or question meanwhile", async (t) => {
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

test("19.4 · a release fix pull request that did not merge, or merged before the alarm's run was created, is asked about and holds nothing: the next fix session starts at that look", async (t) => {
  for (const [merged, what] of [[undefined, "not merged"], [minutes(20), "merged before run 50 was created"]]) {
    const f = await releaseFixRecorded(t);
    f.merged.set(88, merged);
    await f.lookAt(70);
    assert.deepEqual(f.counts(), [2, 0], `${what}: ${f.lines.join("\n")}`);
    assert.deepEqual(f.asked, [88], what);
    assert.deepEqual(f.nightlies, [], what);
  }
});

const rerunRepo = "storytree-ai/shop";
const oneLine = (brief) => brief.replace(/\s+/g, " ");

async function briefStarted(t, judged) {
  const b = await box(t, { judged });
  await watchReleases(b.options);
  assert.equal(b.fixes.length, 1, b.lines.join("\n"));
  return b.fixes[0].brief;
}

function namesNoEarlierAttempt(brief, run, what) {
  const said = oneLine(brief);
  assert.ok(said.includes(`gh run view ${run} --log-failed`), `${what}: the brief reads run ${run}\n${brief}`);
  assert.doesNotMatch(said, /latest attempt|earlier attempts?|\/attempts\/|actions\/jobs\/|\battempts? \d/i, what);
}

function pointsAtEarlierAttempts(brief, run, earlier, what) {
  const said = oneLine(brief);
  assert.ok(said.includes(`gh run view ${run} --log-failed`), `${what}: the brief reads run ${run}\n${brief}`);
  assert.match(said, /\bonly\b[^.]*\blatest attempt\b|\blatest attempt\b[^.]*\bonly\b/i, `${what}: that command reads only the latest attempt\n${brief}`);
  assert.match(said, earlier, `${what}: the brief says which earlier attempts there are\n${brief}`);
  for (const command of [`gh api repos/${rerunRepo}/actions/runs/${run}/attempts/<n>/jobs`, `gh api repos/${rerunRepo}/actions/jobs/<job>/logs`]) {
    assert.ok(said.includes(command), `${what}: the brief gives \`${command}\`\n${brief}`);
  }
}

const onlyTheFirst = /\battempt 1\b/i;
const firstToThird = /\battempts 1(?: to | through | ?[-–] ?)3\b|\battempts 1, 2,? and 3\b/i;

test("13.11 · every listed nightly's fix brief on a rerun run says the log command reads only the latest attempt, says which earlier attempts there are and gives the commands that read an attempt's jobs and a job's log with the run's repository and number; on a first attempt it names none", async (t) => {
  const id = 53130414364;
  for (const nightly of NIGHTLIES) {
    const briefAt = (n) => {
      const red = { ...mainRun({ id, sha: "c9", created: -400, conclusion: "failure", attempt: n, job: "verify on macOS" }), repo: rerunRepo };
      return briefStarted(t, { reruns: [], alarm: null, [nightly.key]: judgeNightly([red], { nightly }) });
    };
    namesNoEarlierAttempt(await briefAt(1), id, `${nightly.name}, attempt 1`);
    pointsAtEarlierAttempts(await briefAt(2), id, onlyTheFirst, `${nightly.name}, attempt 2`);
    pointsAtEarlierAttempts(await briefAt(4), id, firstToThird, `${nightly.name}, attempt 4`);
  }
});

test("19.5 · a release fix brief, on a release attempt or main's CI run past its first attempt, says the log command reads only the latest attempt, says which earlier attempts there are and gives the commands that read an attempt's jobs and a job's log with the run's repository and number; on a first attempt it names none", async (t) => {
  const limit = RELEASE_LIMIT_MS / 60_000;
  const published = mainRun({ id: 1, sha: "c0", created: -20 });
  const green = (n) => [{ ...mainRun({ id: 53130414002, sha: "c1", created: 5, attempt: n }), repo: rerunRepo }, published];
  const red = (id, created, n, more) => ({ ...attempt({ id, created, attempt: n }), repo: rerunRepo, ...more });
  const redMain = (n) => [{ ...mainRun({ id: 53130414003, sha: "c2", created: 10, conclusion: "failure", attempt: n }), repo: rerunRepo }, published];
  const release50 = (n) => judge({ attempts: [red(53130414050, 25, n), red(53130414040, 10, 2)], main: [published], now: 60 });
  const briefFor = (judged, run) => {
    assert.equal(judged.alarm?.run.id, run, "the alarm names the run the case is about");
    return briefStarted(t, judged);
  };

  const running = red(53130414060, 55, 1, { status: "in_progress", conclusion: null });
  const unreleased = judge({ attempts: [running, red(53130414050, 25, 1)], main: green(1), now: 5 + 15 + limit + 1 });
  namesNoEarlierAttempt(await briefFor(unreleased, 53130414050), 53130414050, "release attempt on its first attempt");
  const waiting = judge({ main: green(1), now: 5 + 15 + limit + 1 });
  namesNoEarlierAttempt(await briefFor(waiting, 53130414002), 53130414002, "main's CI run on its first attempt");

  pointsAtEarlierAttempts(await briefFor(release50(2), 53130414050), 53130414050, onlyTheFirst, "release attempt 2");
  pointsAtEarlierAttempts(await briefFor(release50(4), 53130414050), 53130414050, firstToThird, "release attempt 4");
  pointsAtEarlierAttempts(await briefFor(judge({ main: redMain(2) }), 53130414003), 53130414003, onlyTheFirst, "main's CI run at attempt 2");
  pointsAtEarlierAttempts(await briefFor(judge({ main: redMain(4) }), 53130414003), 53130414003, firstToThird, "main's CI run at attempt 4");
});
